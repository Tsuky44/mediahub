import 'server-only'
import { defineAbilityFor } from '@/lib/ability'
import { getCurrentUser, getPlaybackPlatform, getTmdbServiceForUser } from '@/lib/auth'
import type { PlaybackPlatform } from '@/lib/playback-platform'
import { getSetting } from '@/lib/settings'
import { getMediaAvailability } from '@/lib/services/media-status'
import { resolveEpisodeOrder, type EpisodeOrder } from '@/lib/episode-order'
import { isInWatchLater } from '../../watch-later-actions'
import { getSubscriptionStatus } from '../subscribe-actions'
import { normalizeCredits } from '../_utils/credits-normalize'
import { deriveMediaMeta } from '../_utils/media-derivations'
import { seasonsOfOrder } from '../_utils/ordered-seasons'
import { fetchMediaEmbyProgress } from './media-emby-progress'
import type {
  MediaDerivedMeta,
  MediaEmbyProgress,
  MediaType,
  NormalizedCredits,
} from '../_types/media-page'
import type { Season } from '../_types/season'

/** Ce qui vient de Radarr/Sonarr, des listes et d'Emby : plus lent, affiché dès qu'il arrive */
export interface MediaPageExtras {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  availability: any
  isWatchLaterItem: boolean
  isSubscribed: boolean
  progress: MediaEmbyProgress
  requestAllSeasonsEnabled: boolean
  /** Plateforme de connexion (bouton « Lire dans … ») */
  platform: PlaybackPlatform
  /** Série : le découpage en saisons retenu (lib/episode-order) ; null pour un film */
  episodeOrder: EpisodeOrder | null
  /** Série : les saisons de cet ordre, à montrer et à demander ; vide pour un film */
  seasons: Season[]
}

export interface MediaPageData {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  details: any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  user: any
  ability: ReturnType<typeof defineAbilityFor>
  credits: NormalizedCredits
  meta: MediaDerivedMeta
  /** En attente : la fiche s'affiche avec TMDB seul, boutons et saisons suivent (Suspense) */
  extras: Promise<MediaPageExtras>
}

export type MediaPageDataResult =
  | { kind: 'access-denied' }
  | { kind: 'not-found' }
  | { kind: 'ok'; data: MediaPageData }

/**
 * Charge la fiche en deux temps : détails TMDB et droits (attendus, la fiche s'affiche avec), puis
 * disponibilité, listes, réglages et progression Emby, renvoyés en promesse : la page les attend
 * dans ses blocs Suspense (boutons, saisons) sans retarder le reste.
 */
export async function loadMediaPageData(params: {
  tmdbId: number
  mediaType: MediaType
  externalId: string
}): Promise<MediaPageDataResult> {
  const { tmdbId, mediaType, externalId } = params

  const [tmdbService, user] = await Promise.all([getTmdbServiceForUser(), getCurrentUser()])
  if (!tmdbService) return { kind: 'not-found' }

  // Tout ce qui ne dépend pas des détails TMDB part en même temps qu'eux (disponibilité
  // Radarr/Sonarr, listes, réglages) : la fiche attend le plus lent, pas leur somme.
  // Promesses sans attente si la fiche n'existe pas : leurs erreurs sont absorbées ici.
  const quiet = <T,>(p: Promise<T>) => (p.catch(() => {}), p)
  const early = {
    availability: quiet(getMediaAvailability(tmdbId, mediaType, true)),
    isWatchLaterItem: quiet(isInWatchLater(externalId, mediaType)),
    isSubscribed: quiet(getSubscriptionStatus(externalId, mediaType)),
    requestAllSeasons: quiet(getSetting('request_all_seasons_enabled')),
    platform: quiet(getPlaybackPlatform()),
  }

  const details = await tmdbService.getDetails(tmdbId, mediaType)
  if (!details) return { kind: 'not-found' }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ability = defineAbilityFor(user as any)

  if (
    ability.cannot('read', 'Media') &&
    ability.cannot('read', 'Library')
  ) {
    return { kind: 'access-denied' }
  }

  const credits = normalizeCredits(details, mediaType)
  const meta = deriveMediaMeta(details, credits)

  const extras: Promise<MediaPageExtras> = Promise.all([
    early.availability,
    early.isWatchLaterItem,
    early.isSubscribed,
    early.platform.then((platform) =>
      fetchMediaEmbyProgress({
        userEmail: user?.email,
        tmdbId,
        mediaType,
        details,
        platform: platform.id,
      })
    ),
    early.requestAllSeasons,
    early.platform,
    // Série : saisons de l'ordre retenu (celui de sorraa s'il a la série), lu après sa disponibilité
    mediaType === 'tv'
      ? early.availability.then((availability) => resolveEpisodeOrder(tmdbId, { availability }))
      : null,
  ]).then(
    ([availability, isWatchLaterItem, isSubscribed, progress, requestAllSeasons, platform, order]) => ({
      availability,
      isWatchLaterItem,
      isSubscribed,
      progress,
      requestAllSeasonsEnabled: requestAllSeasons === 'true',
      platform,
      episodeOrder: order?.order ?? null,
      seasons: mediaType === 'tv' ? seasonsOfOrder(details.seasons ?? [], order?.group) : [],
    })
  )
  // Attendue par les blocs Suspense de la page ; une erreur y remonte, sans rejet orphelin ici
  extras.catch(() => {})

  return {
    kind: 'ok',
    data: { details, user, ability, credits, meta, extras },
  }
}
