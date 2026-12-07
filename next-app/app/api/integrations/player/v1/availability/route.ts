import { NextResponse } from 'next/server'
import { apiError, authenticate, parseId, parseMediaType, serializeAvailability } from '@/lib/integrations/player-v1'
import { requestedKey, withRequested } from '@/lib/integrations/requested-availability'
import { requestedFor } from '@/lib/integrations/requested-titles'
import { getMediaAvailability, type MediaAvailability } from '@/lib/services/media-status'
import { getDownloadManager } from '@/lib/download-managers'
import type { SorraaDownloadManager } from '@/lib/download-managers/sorraa'

export const dynamic = 'force-dynamic'

const MAX_ITEMS = 100

const UNREACHABLE: MediaAvailability = { status: 'unknown', available: false, unreachable: true }

/** Disponibilite de plusieurs titres d'un coup : { items: [{ tmdbId, mediaType }] }. */
export async function POST(request: Request) {
  const auth = await authenticate(request)
  if (!auth.ok) return auth.response
  if (auth.ability.cannot('read', 'Media')) return apiError(403, 'Forbidden')

  const body = await request.json().catch(() => null) as { items?: Array<{ tmdbId?: unknown; mediaType?: unknown }> } | null
  if (!body || !Array.isArray(body.items) || body.items.length > MAX_ITEMS) return apiError(400, 'Invalid body')

  // sorraa : un seul appel pour tout le lot, les lectures suivantes passent par le cache
  const valid = body.items.flatMap((item) => {
    const tmdbId = parseId(String(item?.tmdbId))
    const mediaType = parseMediaType(item?.mediaType)
    return tmdbId && mediaType ? [{ tmdbId, mediaType }] : []
  })
  for (const mediaType of ['movie', 'tv'] as const) {
    const manager = await getDownloadManager(mediaType)
    if (manager.kind === 'sorraa') {
      await (manager as SorraaDownloadManager).prefetchAvailability(valid.filter((v) => v.mediaType === mediaType)).catch(() => undefined)
    }
  }

  // Ce qui est demande de ces titres : une requete pour tout le lot, jamais une par carte
  const requested = await requestedFor(request, valid)
  const results = await Promise.all(valid.map(async ({ tmdbId, mediaType }) => {
    const availability = await getMediaAvailability(tmdbId, mediaType).catch(() => UNREACHABLE)
    return {
      tmdbId,
      mediaType,
      ...serializeAvailability(withRequested(availability, requested.get(requestedKey(mediaType, tmdbId)))),
    }
  }))

  return NextResponse.json({ results })
}
