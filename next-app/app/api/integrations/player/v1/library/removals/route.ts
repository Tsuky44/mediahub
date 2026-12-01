import { NextResponse } from 'next/server'
import { apiError, authenticate } from '@/lib/integrations/player-v1'
import { parseLibraryRemoval } from '@/lib/integrations/library-removal'
import { forgetMedia, ForgetError } from '@/lib/services/media-forget'
import { logAction } from '@/lib/audit'

export const dynamic = 'force-dynamic'

/**
 * Onyx va supprimer un titre (ou une saison) de son disque : { tmdbId, mediaType, season? }.
 * MediaHub le retire de sorraa ou de Radarr/Sonarr, qui en efface les fichiers (sorraa sans
 * corbeille), et supprime ses demandes. Onyx n'efface ce qui reste qu'apres un 200 : un 502 veut
 * dire que le gestionnaire le suit encore et le retelechargerait. Pour garder le suivi, voir
 * ./requests.
 */
export async function POST(request: Request) {
  const auth = await authenticate(request)
  if (!auth.ok) return auth.response
  if (auth.ability.cannot('delete_media', 'Stats') && auth.user.role !== 'admin') return apiError(403, 'Forbidden')

  const removal = parseLibraryRemoval(await request.json().catch(() => null))
  if (!removal) return apiError(400, 'Missing parameters')

  try {
    const outcome = await forgetMedia({ ...removal, deleteFiles: true })
    await logAction(auth.userId, 'STORAGE_DELETE', 'Media', String(removal.tmdbId), {
      via: 'player-api', mediaType: removal.mediaType, season: removal.season, ...outcome,
    })
    return NextResponse.json(outcome)
  } catch (e) {
    if (e instanceof ForgetError) return apiError(502, e.message, 'manager_failed')
    throw e
  }
}
