import { LRUCache } from 'lru-cache'
import { and, eq, sql } from 'drizzle-orm'
import { mediaRequests } from '@/lib/db/schema'
import { MS } from '@/lib/constants'

/**
 * Les affiches manquantes des demandes : ce qui est affichable, ce qui se relit chez TMDB, et ce
 * qui s'écrit dans la ligne. Aucune base ni réseau ici (voir request-posters.ts) : le tout se
 * rejoue dans scripts/verify-posters.ts.
 */

/** Une image de TMDB en adresse complète : seul son chemin compte, la taille est au lecteur. */
const TMDB_IMAGE = /^https?:\/\/image\.tmdb\.org\/t\/p\/[^/]+(\/[^/?#]+)/i

/**
 * L'affiche telle que le lecteur sait la montrer : un chemin TMDB (`/abc.jpg`) ou une adresse
 * complète d'un autre hôte. null pour le reste : les chemins de Radarr et Sonarr
 * (`/MediaCover/12/poster.jpg`) commencent par « / » comme ceux de TMDB et partaient tels quels
 * vers Onyx, qui en faisait une adresse TMDB morte ; « null » et « undefined » sont déjà sortis de
 * la base en toutes lettres.
 */
export function usablePosterPath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const value = raw.trim()
  if (!value || value === 'null' || value === 'undefined' || /mediacover/i.test(value)) return null
  const tmdb = TMDB_IMAGE.exec(value)
  if (tmdb) return tmdb[1]
  if (/^https?:\/\//i.test(value)) return value
  return /^\/[^/]+\.(jpe?g|png|webp|svg)$/i.test(value) ? value : null
}

/** L'affiche enregistrée. Absente, vide, en toutes lettres ou d'un *arr : elle se remplace. */
const storedPoster = sql`json_extract(${mediaRequests.metadata}, '$.posterPath')`

/**
 * Les lignes d'un titre à compléter. Le CASE garde json_extract loin d'un texte qui n'est pas du
 * JSON : SQLite lèverait une erreur et aucune ligne du titre ne serait complétée.
 */
export function rowsWithoutPoster(mediaType: string, tmdbId: string) {
  return and(
    eq(mediaRequests.mediaType, mediaType),
    eq(mediaRequests.tmdbId, tmdbId),
    sql`CASE
      WHEN ${mediaRequests.metadata} IS NULL THEN 1
      WHEN NOT json_valid(${mediaRequests.metadata}) THEN 0
      ELSE coalesce(${storedPoster}, '') IN ('', 'null', 'undefined') OR ${storedPoster} LIKE '%mediacover%'
    END`,
  )
}

/**
 * Pose l'affiche dans `metadata` sans relire la ligne : une écriture faite entre-temps (saisons,
 * reprise d'une demande) n'est pas écrasée. `updatedAt` garde sa valeur : son $onUpdateFn le
 * ferait passer à maintenant, et Onyx y lit l'heure d'arrivée d'une demande servie.
 */
export function posterColumns(poster: string) {
  return {
    metadata: sql`json_set(coalesce(${mediaRequests.metadata}, '{}'), '$.posterPath', ${poster})`,
    updatedAt: sql`${mediaRequests.updatedAt}`,
  }
}

export interface PosterTitle {
  mediaType: 'movie' | 'tv'
  tmdbId: number
}

export interface PosterFillerOptions {
  /** Le chemin de l'affiche chez TMDB ; null quand il n'en a pas, ou ne répond pas. */
  lookup: (title: PosterTitle) => Promise<string | null>
  /** Enregistre l'affiche dans les lignes du titre. */
  save: (title: PosterTitle, poster: string) => Promise<void>
  /** Un échec se dit une fois par titre et par essai : il ne doit ni casser la liste, ni se taire. */
  onError?: (title: PosterTitle, error: unknown) => void
  /** Appels TMDB en même temps, toutes listes confondues. */
  concurrency?: number
  /** Titres en attente au plus : le reste se redemande à la lecture suivante. */
  maxQueued?: number
  /** Combien de temps un titre resté sans affiche n'est pas redemandé. */
  retryMs?: number
  /** Combien de temps une affiche trouvée se garde en mémoire. */
  keepMs?: number
}

const keyOf = (title: PosterTitle) => `${title.mediaType}:${title.tmdbId}`

/**
 * Complète les affiches manquantes sans jamais faire attendre. Onyx relit la liste toutes les
 * cinq secondes : `request` ne rend que ce qui est déjà su et met le reste en file, quelques
 * appels à la fois, un seul par titre. L'affiche arrive à la lecture suivante, puis vit dans la
 * ligne.
 */
export function createPosterFiller(options: PosterFillerOptions) {
  const concurrency = options.concurrency ?? 3
  const maxQueued = options.maxQueued ?? 300
  const found = new LRUCache<string, string>({ max: 5000, ttl: options.keepMs ?? 7 * MS.DAY })
  const missing = new LRUCache<string, true>({ max: 5000, ttl: options.retryMs ?? MS.HOUR })
  const queued = new Map<string, PosterTitle>()
  const running = new Set<string>()

  async function fill(key: string, title: PosterTitle) {
    try {
      const poster = usablePosterPath(await options.lookup(title))
      if (!poster) {
        missing.set(key, true)
        return
      }
      // Retenue avant d'être écrite : une base verrouillée n'enlève pas l'affiche à l'écran.
      found.set(key, poster)
      await options.save(title, poster)
    } catch (error) {
      if (!found.has(key)) missing.set(key, true)
      options.onError?.(title, error)
    }
  }

  function pump() {
    for (const [key, title] of queued) {
      if (running.size >= concurrency) return
      queued.delete(key)
      running.add(key)
      void fill(key, title).finally(() => {
        running.delete(key)
        pump()
      })
    }
  }

  return {
    /** L'affiche connue du titre, sinon null, et le titre part en file. Ne fait jamais attendre. */
    request(title: PosterTitle): string | null {
      const key = keyOf(title)
      const known = found.get(key)
      if (known) return known
      if (missing.has(key) || running.has(key) || queued.has(key) || queued.size >= maxQueued) return null
      queued.set(key, title)
      pump()
      return null
    },
    /** Plus rien en cours ni en attente (scripts de vérification). */
    idle: () => running.size === 0 && queued.size === 0,
  }
}
