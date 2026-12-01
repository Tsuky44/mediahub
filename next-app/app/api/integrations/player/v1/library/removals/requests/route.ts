import { NextResponse } from 'next/server'
import { apiError, authenticate } from '@/lib/integrations/player-v1'
import { parseLibraryRemoval } from '@/lib/integrations/library-removal'
import { forgetMedia } from '@/lib/services/media-forget'
import { logAction } from '@/lib/audit'

export const dynamic = 'force-dynamic'

/**
 * Comme POST /library/removals quand la case « Arreter le suivi » est decochee : seules les demandes
 * partent, sorraa ou Radarr/Sonarr garde le titre, comme dans le gestionnaire de stockage de
 * MediaHub. Onyx efface lui-meme les fichiers, et a verifie avant qu'il le peut.
 *
 * Une route a part et non un champ de plus : un MediaHub qui ne la connait pas repond 404, la ou il
 * ignorerait le champ et retirerait le titre du gestionnaire contre l'avis de l'administrateur.
 */
export async function POST(request: Request) {
  const auth = await authenticate(request)
  if (!auth.ok) return auth.response
  if (auth.ability.cannot('delete_media', 'Stats') && auth.user.role !== 'admin') return apiError(403, 'Forbidden')

  const removal = parseLibraryRemoval(await request.json().catch(() => null))
  if (!removal) return apiError(400, 'Missing parameters')

  const outcome = await forgetMedia({ ...removal, deleteFiles: false, skipManager: true })
  await logAction(auth.userId, 'STORAGE_DELETE', 'Media', String(removal.tmdbId), {
    via: 'player-api', mediaType: removal.mediaType, season: removal.season, keepTracking: true, ...outcome,
  })
  return NextResponse.json(outcome)
}
