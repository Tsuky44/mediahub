import { NextResponse } from 'next/server'
import { and, desc, eq, inArray, isNull, lt, or } from 'drizzle-orm'
import { db } from '@/lib/db/drizzle'
import { mediaRequests } from '@/lib/db/schema'
import { apiError, arrivalOf, authenticate, availabilityOf, parseMediaType, requestPoster, serializeRequest, transferOf } from '@/lib/integrations/player-v1'
import { notifyOnyx } from '@/lib/integrations/onyx-webhook'
import { createMediaRequest, type CreateMediaRequestBody } from '@/lib/services/media-requests'
import { requesterNameOf } from '@/lib/services/request-owner'

export const dynamic = 'force-dynamic'

const DEFAULT_LIMIT = 50
const MAX_LIMIT = 100

/**
 * Les demandes du compte presente (`ownsRequest`, cote requete) : celles de son compte MediaHub, et
 * celles faites sous son nom sans compte. Undefined quand rien ne le designe.
 */
function ownedBy(userId: number | null, name: string | null | undefined) {
  const known = requesterNameOf(name)
  const byName = known ? and(isNull(mediaRequests.userId), eq(mediaRequests.requesterName, known)) : undefined
  if (userId === null) return byName
  return byName ? or(eq(mediaRequests.userId, userId), byName) : eq(mediaRequests.userId, userId)
}

/**
 * Liste des demandes, la plus recente d'abord.
 * ?scope=mine (defaut) | all, ?limit, ?before=<id> (page suivante), ?status=pending,...
 */
export async function GET(request: Request) {
  const auth = await authenticate(request)
  if (!auth.ok) return auth.response

  const params = new URL(request.url).searchParams
  const scope = params.get('scope') === 'all' ? 'all' : 'mine'
  const limit = Math.min(MAX_LIMIT, Math.max(1, Number.parseInt(params.get('limit') || '', 10) || DEFAULT_LIMIT))
  const before = Number.parseInt(params.get('before') || '', 10)

  if (scope === 'all') {
    if (auth.ability.cannot('read', 'MediaRequest')) return apiError(403, 'Forbidden')
  } else if (auth.ability.cannot('read', 'MediaRequest') && auth.ability.cannot('create', 'MediaRequest')) {
    return apiError(403, 'Forbidden')
  }

  const conditions = []
  if (scope === 'mine') {
    const own = ownedBy(auth.userId, auth.user.name)
    if (!own) return NextResponse.json({ requests: [], nextBefore: null })
    conditions.push(own)
  }
  if (Number.isInteger(before) && before > 0) conditions.push(lt(mediaRequests.id, before))
  const mediaType = parseMediaType(params.get('type'))
  if (mediaType) conditions.push(eq(mediaRequests.mediaType, mediaType))

  const rows = await db.select().from(mediaRequests)
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(mediaRequests.id))
    .limit(limit + 1)

  const page = rows.slice(0, limit)
  // Les affiches manquantes partent avant les disponibilites : celles qui arrivent pendant leur
  // lecture sont deja dans cette reponse, sans qu'elle attende les autres.
  page.forEach(requestPoster)
  const requests = await Promise.all(page.map(async (row) => {
    const availability = row.status < 4 ? await availabilityOf(row) : null
    const [transfer, arrived] = await Promise.all([transferOf(row, availability), arrivalOf(row)])
    return serializeRequest(row, { availability, transfer, arrived, withRequester: scope === 'all' })
  }))

  return NextResponse.json({
    requests,
    nextBefore: rows.length > limit ? page[page.length - 1].id : null,
  })
}

/**
 * Cree une demande : { tmdbId, mediaType, title?, posterPath?, seasons?, episodeGroupId? } (meme logique
 * que POST /api/request). `episodeGroupId` (series) : l'ordre dans lequel `seasons` sont numerotees,
 * un groupe d'episodes TMDB ou `""` pour la diffusion ; absent, l'ordre retenu pour la serie.
 */
export async function POST(request: Request) {
  const auth = await authenticate(request)
  if (!auth.ok) return auth.response
  if (auth.ability.cannot('create', 'MediaRequest')) return apiError(403, 'Forbidden')

  const body = await request.json().catch(() => null) as Partial<CreateMediaRequestBody> | null
  const tmdbId = Number(body?.tmdbId)
  const mediaType = parseMediaType(body?.mediaType)
  if (!body || !Number.isInteger(tmdbId) || tmdbId <= 0 || !mediaType) return apiError(400, 'Missing parameters')

  const result = await createMediaRequest(auth.user, {
    tmdbId,
    mediaType,
    title: body.title,
    posterPath: body.posterPath,
    seasons: body.seasons,
    episodeGroupId: body.episodeGroupId,
  })

  if (result.status !== 200) {
    const message = (result.body as { error?: string } | null)?.error || 'Request failed'
    return apiError(result.status, message)
  }

  // Si rien de neuf n'a ete cree (saison deja demandee), on rend les lignes existantes.
  const rows = result.requestIds.length
    ? await db.select().from(mediaRequests).where(inArray(mediaRequests.id, result.requestIds))
    : await db.select().from(mediaRequests)
        .where(and(eq(mediaRequests.tmdbId, String(tmdbId)), eq(mediaRequests.mediaType, mediaType)))
        .orderBy(desc(mediaRequests.id))
        .limit(20)

  const serialized = rows.map((row) => serializeRequest(row, { withRequester: true }))
  for (const item of serialized.filter((row) => result.requestIds.includes(row.id))) {
    notifyOnyx('request.created', { request: item, requesterId: auth.userId })
  }

  return NextResponse.json({
    success: true,
    created: result.requestIds.length > 0,
    message: (result.body as { message?: string } | null)?.message ?? null,
    requests: serialized.map(({ requester: _requester, ...rest }) => rest),
  }, { status: result.requestIds.length > 0 ? 201 : 200 })
}
