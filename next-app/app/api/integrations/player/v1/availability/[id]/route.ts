import { NextResponse } from 'next/server'
import { apiError, authenticate, parseId, parseMediaType, serializeAvailability } from '@/lib/integrations/player-v1'
import { requestedKey, withRequested } from '@/lib/integrations/requested-availability'
import { requestedFor } from '@/lib/integrations/requested-titles'
import { getMediaAvailability } from '@/lib/services/media-status'
import { resolveEpisodeOrder } from '@/lib/episode-order'

export const dynamic = 'force-dynamic'

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticate(request)
  if (!auth.ok) return auth.response
  if (auth.ability.cannot('read', 'Media')) return apiError(403, 'Forbidden')

  const tmdbId = parseId((await params).id)
  const mediaType = parseMediaType(new URL(request.url).searchParams.get('type'))
  if (!tmdbId || !mediaType) return apiError(400, 'Invalid media')

  const [availability, requested] = await Promise.all([
    getMediaAvailability(tmdbId, mediaType),
    requestedFor(request, [{ tmdbId }]),
  ])
  // Le decoupage en saisons de la serie : celui de sorraa s'il l'a, sinon celui que MediaHub retient
  const episodeOrder = mediaType === 'tv' ? (await resolveEpisodeOrder(tmdbId, { availability })).order : null
  return NextResponse.json(serializeAvailability(withRequested(availability, requested.get(requestedKey(mediaType, tmdbId))), episodeOrder))
}
