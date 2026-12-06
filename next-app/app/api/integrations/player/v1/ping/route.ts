import { NextResponse } from 'next/server'
import { authenticate, canInteractiveSearch, canRetryImport } from '@/lib/integrations/player-v1'
import { getOnyxWebhookTarget, PLAYER_API_VERSION } from '@/lib/integrations/onyx-webhook'
import { VersionService } from '@/lib/services/version'
import { getSetting } from '@/lib/settings'

export const dynamic = 'force-dynamic'

const FEATURES = [
  'catalog',
  'media-detail',
  'availability',
  'availability-batch',
  'requests-create',
  'my-requests',
  // Un compte sans homonyme ici retrouve ses demandes par le nom qu'il presente
  'my-requests-by-name',
  'all-requests',
  'request-detail',
  'request-feed',
  'request-moderation',
  'request-delete',
  'interactive-search',
  'import-retry',
  // POST /library/removals, et /library/removals/requests qui garde le suivi du gestionnaire
  'library-removals',
  'removal-keep-tracking',
  'webhook-events',
]

/** Verifie la cle d'integration et rend ce que MediaHub sait du compte presente. */
export async function GET(request: Request) {
  const auth = await authenticate(request)
  if (!auth.ok) return auth.response

  const { user, ability, userId } = auth
  // Le reglage « Forcer la demande de toutes les saisons » : le lecteur s'en
  // sert pour proposer, ou non, le choix des saisons au moment de demander.
  const requestAllSeasons = (await getSetting('request_all_seasons_enabled')) === 'true'
  return NextResponse.json({
    status: 'ok',
    service: 'mediahub',
    version: VersionService.getCurrentVersion(),
    apiVersion: PLAYER_API_VERSION,
    features: FEATURES,
    webhookConfigured: (await getOnyxWebhookTarget()) !== null,
    requestAllSeasons,
    user: {
      linked: userId !== null,
      id: userId,
      name: user.name,
      role: user.role,
      can: {
        read: ability.can('read', 'Media'),
        request: ability.can('create', 'MediaRequest'),
        readAllRequests: ability.can('read', 'MediaRequest'),
        moderate: ability.can('update', 'MediaRequest'),
        delete: ability.can('delete', 'MediaRequest'),
        interactiveSearch: canInteractiveSearch(ability),
        // Relancer un import echoue (POST /transfers/:id/import)
        retryImport: canRetryImport(ability),
        // Retirer un titre (POST /library/removals) : la meme regle que la route
        deleteMedia: ability.can('delete_media', 'Stats') || user.role === 'admin',
      },
    },
  })
}
