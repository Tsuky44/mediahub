import { db } from '@/lib/db/drizzle'
import { mediaRequests } from '@/lib/db/schema'
import { logger } from '@/lib/logger'
import { createPosterFiller, posterColumns, rowsWithoutPoster, usablePosterPath } from '@/lib/services/poster-filler'
import { getTmdbService } from '@/lib/services/tmdb'

/** Un seul pour le processus : la borne d'appels vaut pour toutes les listes lues en même temps. */
const filler = createPosterFiller({
  lookup: async ({ mediaType, tmdbId }) => (await (await getTmdbService())?.getPosterPath(tmdbId, mediaType)) ?? null,
  save: async ({ mediaType, tmdbId }, poster) => {
    await db.update(mediaRequests).set(posterColumns(poster)).where(rowsWithoutPoster(mediaType, String(tmdbId)))
  },
  onError: ({ mediaType, tmdbId }, error) => logger.warn(`[Posters] ${mediaType} ${tmdbId} :`, error),
})

/**
 * L'affiche d'une demande : celle de la ligne, sinon celle que TMDB a déjà donnée pour le titre.
 * Sans l'une ni l'autre, le titre part en file et la lecture suivante l'aura : rien n'attend ici.
 */
export function posterOf(row: { mediaType: string; tmdbId: string }, stored: unknown): string | null {
  const poster = usablePosterPath(stored)
  if (poster) return poster
  const tmdbId = Number.parseInt(row.tmdbId, 10)
  if (!Number.isInteger(tmdbId) || tmdbId <= 0) return null
  if (row.mediaType !== 'movie' && row.mediaType !== 'tv') return null
  return filler.request({ mediaType: row.mediaType, tmdbId })
}
