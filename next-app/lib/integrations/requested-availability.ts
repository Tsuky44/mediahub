/**
 * Ce que l'API joueur dit d'un titre demande que le gestionnaire ne suit pas.
 *
 * Une demande faite du temps de Radarr, jamais reprise par sorraa, restait « approuvee » dans « Mes
 * demandes » pendant que la fiche du meme titre proposait « Demander » : la liste lit
 * media_requests, la disponibilite ne lisait que le gestionnaire. Ici, et nulle part ailleurs, les
 * deux se rejoignent. Fonctions pures, sans base ni reseau : scripts/verify-requested.ts.
 */
import type { MediaAvailability, MediaStatus } from '@/lib/services/media-status'

/**
 * Pourquoi un titre (ou une saison) est en attente alors que le gestionnaire ne le suit pas :
 * - `not_sent` : la demande n'est pas partie chez le gestionnaire, la redemander l'y envoie ;
 * - `unconfirmed` : le gestionnaire n'a pas repondu, on ne sait rien de plus que la demande ;
 * - `awaiting_approval` : la demande attend une decision.
 */
export type RequestState = 'not_sent' | 'unconfirmed' | 'awaiting_approval'

const MESSAGES: Record<RequestState, string> = {
  not_sent: 'Cette demande n’est pas encore partie au téléchargement.',
  unconfirmed: 'Le gestionnaire de téléchargement ne répond pas : on ne sait pas où en est cette demande.',
  awaiting_approval: 'Cette demande attend d’être approuvée.',
}

/** Les colonnes de media_requests qui disent ce qui est demande. */
export interface RequestedRow {
  tmdbId: string
  mediaType: string
  status: number
  metadata: string | null
}

type Step = 'approved' | 'awaiting_approval'

/** Ce qui est demande d'un titre et pas encore servi. */
export interface RequestedTitle {
  /** La demande la plus avancee du titre, toutes saisons confondues. */
  step: Step
  /** Une ligne sans saison (film, import Jellyseerr) ne vaut que pour le titre. */
  seasons: Map<number, Step>
}

/**
 * Statuts de media_requests encore attendus : 1 en attente, 2 approuvee, 3 en cours. Une demande
 * servie (4, 5) dont le titre a disparu depuis se redemande ; refusee (6), aussi.
 */
export const AWAITED_STATUSES = [1, 2, 3]

const stepOf = (status: number): Step => (status === 1 ? 'awaiting_approval' : 'approved')
const furthest = (a: Step | undefined, b: Step): Step => (a === 'approved' ? a : b)

/** Le lecteur annonce ce qu'il sait lire (`X-Player-Features`, separe par des virgules). */
export const readsRequestState = (features: string | null): boolean =>
  (features ?? '').split(',').some((feature) => feature.trim() === 'request-state')

/** Un film et une serie peuvent porter le meme identifiant TMDB. */
export const requestedKey = (mediaType: string, tmdbId: number | string) => `${mediaType}:${tmdbId}`

function seasonsOf(metadata: string | null): number[] {
  try {
    const seasons = metadata ? (JSON.parse(metadata) as { seasons?: unknown } | null)?.seasons : undefined
    return Array.isArray(seasons) ? seasons.filter((s): s is number => Number.isInteger(s)) : []
  } catch {
    return [] // metadonnees illisibles : la demande compte pour le titre entier
  }
}

/** Les lignes d'un lot de titres, resumees par titre (`requestedKey`). */
export function summariseRequested(rows: RequestedRow[]): Map<string, RequestedTitle> {
  const titles = new Map<string, RequestedTitle>()
  for (const row of rows) {
    if (!AWAITED_STATUSES.includes(row.status)) continue
    const step = stepOf(row.status)
    const key = requestedKey(row.mediaType, row.tmdbId)
    const title = titles.get(key) ?? { step, seasons: new Map<number, Step>() }
    title.step = furthest(title.step, step)
    for (const season of seasonsOf(row.metadata)) title.seasons.set(season, furthest(title.seasons.get(season), step))
    titles.set(key, title)
  }
  return titles
}

type SeasonAvailability = NonNullable<MediaAvailability['seasons']>[number]

/** La disponibilite du gestionnaire, completee par ce que les demandes en savent. */
export interface RequestedAvailability extends MediaAvailability {
  requestState?: RequestState
  seasons?: Array<SeasonAvailability & { requestState?: RequestState }>
}

const PENDING: MediaStatus = 'pending'

/**
 * Un titre (ou une saison) demande que le gestionnaire ne suit pas est en attente, avec sa raison.
 * Ce que le gestionnaire suit garde son statut, et ce que personne n'a demande reste demandable.
 */
export function withRequested(availability: MediaAvailability, requested: RequestedTitle | undefined): RequestedAvailability {
  if (!requested) return availability
  const stateOf = (step: Step): RequestState => {
    if (step === 'awaiting_approval') return step
    return availability.unreachable ? 'unconfirmed' : 'not_sent'
  }

  const known = new Set((availability.seasons ?? []).map((s) => s.seasonNumber))
  const seasons: NonNullable<RequestedAvailability['seasons']> = (availability.seasons ?? []).map((season) => {
    const step = requested.seasons.get(season.seasonNumber)
    if (!step || season.status !== 'unknown') return season
    return { ...season, status: PENDING, requestState: stateOf(step) }
  })
  for (const [seasonNumber, step] of requested.seasons) {
    if (!known.has(seasonNumber)) seasons.push({ seasonNumber, status: PENDING, available: false, requestState: stateOf(step) })
  }
  seasons.sort((a, b) => a.seasonNumber - b.seasonNumber)
  const withSeasons = seasons.length > 0 ? { ...availability, seasons } : availability
  // Tout ce que le gestionnaire suit est la, mais une saison demandee ne l'est pas : « partielle »,
  // comme si elle etait suivie.
  if (availability.status === 'available' && seasons.some((s) => s.requestState)) return { ...withSeasons, status: 'partial' }
  if (availability.status !== 'unknown') return withSeasons

  const requestState = stateOf(requested.step)
  return { ...withSeasons, status: PENDING, requestState, waiting: { message: MESSAGES[requestState] } }
}

/**
 * La raison d'attente d'une ligne de demande que le gestionnaire ne suit pas : la carte de « Mes
 * demandes » dit la meme chose que la fiche. Une ligne qui attend une decision n'en a pas, son
 * statut le dit deja ; et une disponibilite qu'on n'a pas eu le temps de lire (null) ne prouve rien.
 */
export function requestWaitingMessage(
  row: { status: number; mediaType: string; seasons: number[] },
  availability: MediaAvailability | null
): string | null {
  if (!availability || (row.status !== 2 && row.status !== 3)) return null
  const followed = row.mediaType === 'tv' && row.seasons.length > 0
    ? row.seasons.some((n) => (availability.seasons?.find((s) => s.seasonNumber === n)?.status ?? 'unknown') !== 'unknown')
    : availability.status !== 'unknown'
  if (followed) return null
  return MESSAGES[availability.unreachable ? 'unconfirmed' : 'not_sent']
}
