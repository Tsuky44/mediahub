/**
 * Webhook sorraa : memes statuts et notifications que Radarr/Sonarr.
 * Evenements : grabbed, imported, upgraded, renamed, download_failed, import_failed,
 * request_changed, deleted, health_degraded, health_restored, test.
 * imported / upgraded / renamed sont relayes a Onyx en `media.imported` (lib/integrations/sorraa-onyx.ts).
 * Authentification : signature HMAC-SHA256 (X-Sorraa-Signature), secret `webhook_sorraa_secret`.
 */
import { NextRequest, NextResponse } from 'next/server'
import { and, eq, like, ne } from 'drizzle-orm'
import { db } from '@/lib/db/drizzle'
import { mediaRequests } from '@/lib/db/schema'
import { dispatch } from '@/lib/notifications-v2/dispatcher'
import { NOTIFICATION_EVENTS } from '@/lib/notifications-v2/types'
import { notifyOnyx } from '@/lib/integrations/onyx-webhook'
import { emitRequestStatus } from '@/lib/integrations/player-v1'
import { verifySorraaDelivery } from '@/lib/webhooks/verify-sorraa'
import { arrivalCacheKey, mergeRequests, SorraaDownloadManager, stateToRequestStatus } from '@/lib/download-managers/sorraa'
import { getSorraaService, type SorraaRequestState } from '@/lib/services/sorraa'
import {
  onyxImportedFromImport,
  onyxImportedFromRenames,
  resolveRenames,
  resolveSorraaPath,
  type SorraaPathResolver,
  type SorraaWebhookPayload,
} from '@/lib/integrations/sorraa-onyx'
import { logger } from '@/lib/logger'
import { forget } from '@/lib/cache'
import { logAction } from '@/lib/audit'
import { rememberEpisodeOrder } from '@/lib/episode-order'

export const dynamic = 'force-dynamic'

/** Met a jour media_requests depuis les etats de sorraa. */
async function syncRequestStatuses(payload: SorraaWebhookPayload, mediaType: 'movie' | 'tv', tmdbId: string) {
  if (!payload.requests?.length) return
  const merged = mergeRequests(payload.requests)
  // Un fichier qui disparait peut faire redescendre une demande (request_changed seulement)
  const canDowngrade = payload.event === 'request_changed'
  const changedIds: number[] = []

  const apply = async (state: SorraaRequestState, seasonNumber?: number) => {
    const newStatus = stateToRequestStatus(state)
    const where = and(
      eq(mediaRequests.tmdbId, tmdbId),
      eq(mediaRequests.mediaType, mediaType),
      ne(mediaRequests.status, newStatus),
      ne(mediaRequests.status, 6), // refusee
      ne(mediaRequests.status, 1), // pas encore envoyee a sorraa
      ...(seasonNumber !== undefined ? [like(mediaRequests.metadata, `%"seasons":[${seasonNumber}]%`)] : [])
    )
    const rows = await db.select({ id: mediaRequests.id, status: mediaRequests.status }).from(mediaRequests).where(where)
    // Hors request_changed, une demande deja plus avancee ne recule jamais
    const ids = rows.filter((r) => canDowngrade || r.status < newStatus).map((r) => r.id)
    for (const id of ids) {
      await db.update(mediaRequests).set({ status: newStatus, updatedAt: new Date() }).where(eq(mediaRequests.id, id))
      changedIds.push(id)
    }
  }

  if (mediaType === 'tv' && merged.seasons.size > 0) {
    for (const [seasonNumber, state] of merged.seasons) await apply(state, seasonNumber)
  } else {
    await apply(merged.state)
  }
  await emitRequestStatus(changedIds)
}

/** Resolution des chemins relatifs par l'API sorraa (relatif inchange si sorraa n'est pas configure). */
const resolveWithSorraa: SorraaPathResolver = async (mediaId, relativePath) => {
  const sorraa = await getSorraaService()
  return sorraa ? sorraa.resolveAbsolutePath(mediaId, relativePath) : relativePath
}

export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text()
    const verdict = await verifySorraaDelivery(req.headers, rawBody)
    if (!verdict.ok) {
      logger.warn(`[SorraaWebhook] Livraison refusee : ${verdict.reason}`)
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    let payload: SorraaWebhookPayload
    try { payload = JSON.parse(rawBody) } catch { return NextResponse.json({ error: 'Invalid body' }, { status: 400 }) }
    const { event, media } = payload
    logger.info(`[SorraaWebhook] Evenement ${event}`)

    if (event === 'test' || event.startsWith('health_') || !media?.tmdbId) {
      if (event.startsWith('health_')) logger.warn(`[SorraaWebhook] ${event}: ${payload.message ?? ''}`)
      return NextResponse.json({ success: true })
    }

    const mediaType: 'movie' | 'tv' = media.kind === 'series' ? 'tv' : 'movie'
    const tmdbId = String(media.tmdbId)
    const season = payload.unit?.season

    // L'ordre que suit la serie chez sorraa fait foi : MediaHub le retient (lib/episode-order)
    if (mediaType === 'tv' && typeof media.episodeGroupId === 'string') {
      await rememberEpisodeOrder(media.tmdbId, media.episodeGroupId, 'manager').catch((e) => {
        logger.warn('[SorraaWebhook] Ordre des episodes non retenu:', (e as Error).message)
      })
    }

    // sorraa vient de dire que quelque chose a bouge pour ce titre : le statut garde 60 s
    // (getMediaAvailability) est perime. Sans cela Onyx, prevenu juste apres, relisait encore
    // « en cours » pour un film deja importe.
    forget(`media_availability_${mediaType}_${tmdbId}`)
    // De meme pour le resume de ce qui est arrive, que la liste des demandes garde 30 s : relu
    // tout de suite, sans etre attendu, il est pret quand Onyx, prevenu du nouveau statut, relit
    // ses demandes.
    forget(arrivalCacheKey(mediaType, tmdbId))
    if (event === 'imported' || event === 'upgraded' || event === 'request_changed') {
      new SorraaDownloadManager().getArrivalSummary(media.tmdbId, mediaType).catch((e) => {
        logger.warn('[SorraaWebhook] Resume d’arrivee illisible:', (e as Error).message)
      })
    }

    // sorraa oublie tout d'un titre qu'on lui retire, et son /events avec : cette trace est la seule
    // qui dise au rapprochement des demandes que quelqu'un l'a retire expres, et de ne pas le renvoyer.
    if (event === 'deleted') {
      await logAction(null, 'SORRAA_MEDIA_DELETED', 'Media', tmdbId, { mediaType, title: media.title, season, message: payload.message })
    }

    // Un renommage deplace un fichier deja la : les demandes n'ont rien a apprendre de lui
    if (event !== 'renamed') await syncRequestStatuses(payload, mediaType, tmdbId)

    if (event === 'imported' || event === 'upgraded' || event === 'renamed') {
      const onError = (e: unknown) => logger.warn('[SorraaWebhook] Chemin absolu introuvable, chemin relatif transmis:', e)
      if (event === 'renamed') {
        // Une passe de renommage peut deplacer toute une serie : un evenement Onyx par tranche de 100
        const moved = await resolveRenames(payload, resolveWithSorraa, onError)
        for (const data of onyxImportedFromRenames(payload, moved)) notifyOnyx('media.imported', data)
      } else {
        const path = await resolveSorraaPath(media.id, payload.absolutePath, payload.path, resolveWithSorraa, onError)
        notifyOnyx('media.imported', onyxImportedFromImport(payload, path))
      }
      // MEDIA_AVAILABLE : laisse a l'AvailabilityPoller (dedup, saisons groupees, verification Emby)
      return NextResponse.json({ success: true })
    }

    const v2Event =
      event === 'grabbed' ? NOTIFICATION_EVENTS.MEDIA_GRABBED
      : event === 'download_failed' || event === 'import_failed' ? NOTIFICATION_EVENTS.MEDIA_FAILED
      : null
    if (!v2Event) return NextResponse.json({ success: true })

    const rows = await db.query.mediaRequests.findMany({
      where: and(
        eq(mediaRequests.tmdbId, tmdbId),
        eq(mediaRequests.mediaType, mediaType),
        ...(mediaType === 'tv' && season !== undefined ? [like(mediaRequests.metadata, `%"seasons":[${season}]%`)] : [])
      ),
      with: { user: true },
      limit: 1,
    })
    const user = rows[0]?.user as (Record<string, unknown> & { id: number }) | undefined
    const requester = user ? {
      id: user.id,
      name: (user.name as string | null) || undefined,
      email: (user.email as string | null) || undefined,
      whatsappNumber: user.whatsappNumber as string | undefined,
    } : undefined

    let posterPath: string | undefined
    let overview: string | undefined
    try {
      const { getTmdbService } = await import('@/lib/services/tmdb')
      const tmdbService = await getTmdbService()
      const info = tmdbService ? await tmdbService.getDetails(media.tmdbId, mediaType) : null
      posterPath = info?.poster_path || undefined
      overview = info?.overview || undefined
    } catch (e) {
      logger.warn('[SorraaWebhook] Echec de lecture TMDB:', e)
    }

    const result = await dispatch(v2Event, {
      correlationId: `sorraa-${event}-${payload.id}-${tmdbId}`,
      media: {
        tmdbId,
        mediaType,
        title: media.title,
        overview,
        posterPath,
        seasonNumber: mediaType === 'tv' ? season : undefined,
      },
      requester,
      download: event === 'grabbed' ? { quality: payload.quality, releaseName: payload.release } : undefined,
      failure: v2Event === NOTIFICATION_EVENTS.MEDIA_FAILED
        ? { reason: payload.message || 'Échec du téléchargement', stage: event === 'import_failed' ? 'import' : 'download' }
        : undefined,
    })
    if (!result.success && !result.wasDuplicate) logger.error(`[SorraaWebhook] Echec de dispatch: ${result.error}`)

    return NextResponse.json({ success: true })
  } catch (error) {
    logger.error('[SorraaWebhook] Error:', (error as Error).message)
    return NextResponse.json({ error: (error as Error).message }, { status: 500 })
  }
}
