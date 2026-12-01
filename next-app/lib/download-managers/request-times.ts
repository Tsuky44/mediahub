import { and, eq, ne } from 'drizzle-orm'
import { db } from '@/lib/db/drizzle'
import { mediaRequests } from '@/lib/db/schema'

/** Statut d'une demande refusee (lib/integrations/player-v1.ts) : elle n'a rien fait telecharger. */
const DECLINED = 6

/**
 * Quand un titre a ete demande dans MediaHub : le debut du parcours d'une release, pour dire
 * combien de temps elle a attendu avant d'etre prise.
 *
 * Rend de quoi trouver, pour une saison (null : un film, ou le titre entier), la demande la plus
 * recente faite avant un instant donne. Une serie a une ligne par saison ; une release dont la
 * saison n'a pas de ligne retombe sur les demandes du titre.
 */
export async function requestTimesFor(tmdbId: number, mediaType: 'movie' | 'tv'): Promise<(season: number | null, before: number) => number | null> {
  const rows = await db
    .select({ requestedAt: mediaRequests.requestedAt, metadata: mediaRequests.metadata })
    .from(mediaRequests)
    .where(and(eq(mediaRequests.tmdbId, String(tmdbId)), eq(mediaRequests.mediaType, mediaType), ne(mediaRequests.status, DECLINED)))

  const all: number[] = []
  const bySeason = new Map<number, number[]>()
  for (const row of rows) {
    const at = row.requestedAt.getTime()
    all.push(at)
    let seasons: unknown
    try {
      seasons = row.metadata ? (JSON.parse(row.metadata) as { seasons?: unknown }).seasons : undefined
    } catch {
      seasons = undefined // metadonnees illisibles : la demande compte pour le titre entier
    }
    if (!Array.isArray(seasons)) continue
    for (const season of seasons) {
      if (typeof season === 'number') bySeason.set(season, [...(bySeason.get(season) ?? []), at])
    }
  }

  const latestBefore = (times: number[], before: number): number | null => {
    const earlier = times.filter((at) => at <= before)
    return earlier.length ? Math.max(...earlier) : null
  }
  return (season, before) => {
    const own = season === null ? null : latestBefore(bySeason.get(season) ?? [], before)
    return own ?? latestBefore(all, before)
  }
}
