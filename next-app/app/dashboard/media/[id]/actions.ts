'use server'

import { getMediaServerUserId, getTmdbServiceForUser, getUserMediaServer, withLinkedAccounts } from '@/lib/auth'
import { getCurrentUser } from '@/lib/auth'
import { db } from '@/lib/db/drizzle'
import { users } from '@/lib/db/schema'
import { eq } from 'drizzle-orm'
import { createMediaRequest } from '@/lib/services/media-requests'
import { logger } from '@/lib/logger'
import { episodesOfGroupSeason, type TmdbEpisodeGroupDetail } from '@/lib/episode-order/rule'


/**
 * Episodes d'une saison, avec ce qui en est vu sur le serveur media. `groupId` : la saison est celle
 * d'un groupe d'episodes TMDB (lib/episode-order), ses episodes renumerotes dans l'ordre du groupe.
 */
export async function getSeasonDetails(tvId: number, seasonNumber: number, groupId?: string) {
  try {
    const tmdbService = await getTmdbServiceForUser()
    if (!tmdbService) return null

    const tmdbData = groupId
      ? await seasonOfGroup(tmdbService, groupId, seasonNumber)
      : await tmdbService.getSeasonDetails(tvId, seasonNumber)
    if (!tmdbData) return null

    // Fetch user info for filtering
    const user = await getCurrentUser()
    const mediaService = await getUserMediaServer()

    let embyUserId: string | undefined = undefined
    if (user && user.email) {
        const [row] = await db.select().from(users).where(eq(users.email, user.email)).limit(1)
        const dbUser = await withLinkedAccounts(row)
        const mediaUserId = getMediaServerUserId(dbUser, mediaService?.flavor)
        if (mediaUserId) {
            embyUserId = mediaUserId
        }
    }

    // Fetch Emby data to check played status
    let embyEpisodes: { IndexNumber?: number; UserData?: { Played?: boolean; PlayedPercentage?: number } }[] = []
    if (embyUserId && mediaService) {
         const embySeries = await mediaService.getItemByTmdbId(embyUserId, tvId, 'Series')
         if (embySeries) {
             embyEpisodes = await mediaService.getEpisodes(embyUserId, embySeries.Id, seasonNumber)
         }
    }

    // Merge everything into TMDB episodes
    if (tmdbData.episodes) {
        tmdbData.episodes = tmdbData.episodes.map((ep: { episode_number?: number; [key: string]: unknown }) => {
            const embyEp = embyEpisodes.find((e: { IndexNumber?: number }) => e.IndexNumber === ep.episode_number)
            
            return {
                ...ep,
                userData: {
                    played: embyEp?.UserData?.Played || false,
                    playedPercentage: embyEp?.UserData?.PlayedPercentage
                }
            }
        })
    }

    return tmdbData
  } catch (e) {
    logger.error('Error fetching season details:', e)
    return null
  }
}

/** Une saison d'un groupe d'episodes, sous la forme d'une saison TMDB (`episodes`). */
async function seasonOfGroup(
  tmdbService: NonNullable<Awaited<ReturnType<typeof getTmdbServiceForUser>>>,
  groupId: string,
  seasonNumber: number,
) {
  try {
    const group = await tmdbService.getEpisodeGroup(groupId) as TmdbEpisodeGroupDetail | null
    if (!group?.groups) return null
    return { season_number: seasonNumber, episodes: episodesOfGroupSeason(group, seasonNumber) }
  } catch (e) {
    logger.error(`Failed to fetch episode group ${groupId}`, e)
    return null
  }
}

async function requestSeasons(tvId: number, title: string, seasonNumbers: number[]) {
    try {
        const user = await getCurrentUser()
        if (!user) return { success: false, message: 'Unauthorized' }

        // Passe par le gestionnaire choisi dans les parametres (Radarr/Sonarr ou sorraa)
        const result = await createMediaRequest(user as Parameters<typeof createMediaRequest>[0], {
            tmdbId: tvId,
            mediaType: 'tv',
            title,
            seasons: seasonNumbers,
        })
        if (result.status !== 200) {
            const error = (result.body as { error?: string } | null)?.error
            return { success: false, message: error || 'Erreur serveur' }
        }
        return { success: true, message: (result.body as { message?: string } | null)?.message }
    } catch (e) {
        logger.error('Error requesting seasons:', e)
        return { success: false, message: (e as Error).message || 'Erreur serveur' }
    }
}

export async function requestSeason(tvId: number, seasonNumber: number, title: string) {
    return requestSeasons(tvId, title, [seasonNumber])
}

export async function requestSelectedSeasons(tvId: number, title: string, seasonNumbers: number[]) {
    if (seasonNumbers.length === 0) {
        return { success: false, message: 'No seasons selected' }
    }
    return requestSeasons(tvId, title, seasonNumbers)
}

export async function requestAllSeasons(tvId: number, title: string, seasonNumbers: number[]) {
    return requestSelectedSeasons(tvId, title, seasonNumbers)
}
