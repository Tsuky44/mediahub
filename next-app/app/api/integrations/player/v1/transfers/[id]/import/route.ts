import { NextResponse } from 'next/server'
import { apiError, authenticate, canRetryImport, parseId } from '@/lib/integrations/player-v1'
import { getSorraaService, SorraaError } from '@/lib/services/sorraa'
import { logAction } from '@/lib/audit'
import { logger } from '@/lib/logger'

export const dynamic = 'force-dynamic'

/**
 * Relance l'import d'une release dont l'import a echoue (ou n'est pas prevu). `:id` est celui
 * de la release dans `transfers` de GET /progress/:tmdbId, c'est-a-dire le grab de sorraa.
 *
 * sorraa remet l'import en file et repond tout de suite ; l'import tourne ensuite a son tour et
 * le suivi le montre. Reserve a qui gere les telechargements (`can.retryImport` du ping).
 * Radarr et Sonarr ne passent pas par ici : `503` quand sorraa n'est pas regle.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticate(request)
  if (!auth.ok) return auth.response
  if (!canRetryImport(auth.ability)) return apiError(403, 'Forbidden')

  const grabId = parseId((await params).id)
  if (!grabId) return apiError(400, 'Invalid id')

  const sorraa = await getSorraaService()
  if (!sorraa) return apiError(503, 'Le gestionnaire de téléchargement ne relance pas les imports.')

  try {
    const outcome = await sorraa.retryImport(grabId)
    if (!outcome.done) {
      logger.warn(`[PlayerV1] Import non relance pour le grab ${grabId} : ${outcome.problem ?? 'sans raison donnee'}`)
      return apiError(409, 'L’import ne peut pas être relancé : le téléchargement n’est plus là, ou son import est déjà en route.', 'conflict')
    }
  } catch (e) {
    if (e instanceof SorraaError) {
      logger.warn(`[PlayerV1] sorraa refuse de relancer l'import du grab ${grabId} : ${e.message}`)
      return apiError(e.status === 404 ? 404 : 503, e.status === 404 ? 'Le téléchargement est introuvable.' : 'Le gestionnaire de téléchargement ne répond pas.')
    }
    throw e
  }

  await logAction(auth.userId, 'MEDIA_IMPORT_RETRY', 'Downloads', String(grabId), { via: 'player-api' })
  return NextResponse.json({ success: true })
}
