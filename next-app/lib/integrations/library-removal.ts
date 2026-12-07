/**
 * Le corps de POST /library/removals et de /library/removals/requests : le titre (ou la saison)
 * qu'Onyx va supprimer de son disque. Pur : scripts/verify-library-removal.ts.
 */
export interface LibraryRemoval {
  tmdbId: number
  mediaType: 'movie' | 'tv'
  season?: number
}

/** null : parametres absents ou impossibles. Une saison n'a de sens que pour une serie. */
export function parseLibraryRemoval(body: unknown): LibraryRemoval | null {
  if (typeof body !== 'object' || body === null) return null
  const { tmdbId: rawId, mediaType, season: rawSeason } = body as Record<string, unknown>
  const tmdbId = Number(rawId)
  if (!Number.isInteger(tmdbId) || tmdbId <= 0) return null
  if (mediaType !== 'movie' && mediaType !== 'tv') return null
  if (rawSeason === undefined || rawSeason === null) return { tmdbId, mediaType }
  const season = Number(rawSeason)
  if (mediaType !== 'tv' || !Number.isInteger(season) || season < 0) return null
  return { tmdbId, mediaType, season }
}
