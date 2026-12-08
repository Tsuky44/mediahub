import { NextResponse } from 'next/server'
import { eq } from 'drizzle-orm'
import { db } from '@/lib/db/drizzle'
import { mediaRequests } from '@/lib/db/schema'
import { defineAbilityFor } from '@/lib/ability'
import { authenticatePlayerIntegration, type PlayerIntegrationUser } from '@/lib/integrations/player-integration-auth'
import { getMediaAvailability, toPlayerStatus, type MediaAvailability } from '@/lib/services/media-status'
import { posterOf } from '@/lib/services/request-posters'
import { notifyOnyx } from '@/lib/integrations/onyx-webhook'
import { getManagerKind } from '@/lib/download-managers'
import { SorraaDownloadManager } from '@/lib/download-managers/sorraa'
import { FINISHED_FOR_MS, type ArrivalSummary, type TransferSummary } from '@/lib/download-managers/transfer'
import { requestWaitingMessage, type RequestedAvailability } from '@/lib/integrations/requested-availability'
import { toApiEpisodeOrder, type EpisodeOrder } from '@/lib/episode-order/rule'

/** Statuts numeriques de media_requests ; 6 (refusee) est propre a l'API v1. */
export const REQUEST_DECLINED = 6

export type RequestStatusName = 'pending' | 'approved' | 'processing' | 'partial' | 'available' | 'declined'

export function requestStatusName(status: number): RequestStatusName {
  switch (status) {
    case 2: return 'approved'
    case 3: return 'processing'
    case 4: return 'partial'
    case 5: return 'available'
    case REQUEST_DECLINED: return 'declined'
    default: return 'pending'
  }
}

function defaultCode(status: number) {
  if (status === 401) return 'unauthorized'
  if (status === 403) return 'forbidden'
  if (status === 404) return 'not_found'
  if (status === 400) return 'bad_request'
  if (status === 503) return 'unavailable'
  return 'error'
}

const FRENCH_ERRORS: Record<string, string> = {
  Unauthorized: 'Clé d’intégration invalide.',
  Forbidden: 'Vous n’avez pas le droit de faire cela.',
  'Forbidden: Insufficient permissions': 'Vous n’avez pas le droit de faire cela.',
  'Request not found': 'Demande introuvable.',
  'Invalid id': 'Identifiant invalide.',
  'Invalid media': 'Média invalide.',
  'Invalid body': 'Requête invalide.',
  'Missing parameters': 'Paramètres manquants.',
  'action must be approve or decline': 'L’action doit être approve ou decline.',
  'Request already processed': 'La demande est déjà traitée.',
  'Radarr not configured': 'Radarr n’est pas configuré sur MediaHub.',
  'Sonarr or TMDB not configured': 'Sonarr ou TMDB n’est pas configuré sur MediaHub.',
  'Could not find TVDB ID for this series': 'Série introuvable (identifiant TVDB manquant).',
  'Series not found in Sonarr lookup': 'Série introuvable dans Sonarr.',
}

const FRENCH_BY_STATUS: Record<number, string> = {
  400: 'Requête invalide.',
  401: 'Clé d’intégration invalide.',
  403: 'Vous n’avez pas le droit de faire cela.',
  404: 'Introuvable.',
  409: 'Conflit avec l’état actuel.',
  503: 'Service indisponible sur MediaHub.',
}

/** Erreur JSON { error, code } ; le message est toujours en français, prêt à afficher. */
export function apiError(status: number, error: string, code?: string) {
  const message = FRENCH_ERRORS[error] ?? (/[éèàêç]|(Pas|Aucun|Le |La |Les )/.test(error) ? error : FRENCH_BY_STATUS[status] ?? 'Une erreur est survenue sur MediaHub.')
  return NextResponse.json({ error: message, code: code ?? defaultCode(status) }, { status })
}

export type AuthResult =
  | { ok: true; user: PlayerIntegrationUser; ability: ReturnType<typeof defineAbilityFor>; userId: number | null }
  | { ok: false; response: NextResponse }

/** Cle d'integration + utilisateur (X-Player-Username). userId vaut null si le compte n'existe pas dans MediaHub. */
export async function authenticate(request: Request): Promise<AuthResult> {
  const user = await authenticatePlayerIntegration(request)
  if (!user) return { ok: false, response: apiError(401, 'Unauthorized') }
  const id = Number.parseInt(user.id, 10)
  return { ok: true, user, ability: defineAbilityFor(user), userId: Number.isInteger(id) && id > 0 ? id : null }
}

/** Meme regle que les server actions de la fiche : interactive_search sur Media ou Downloads, ou la gestion des telechargements. */
export function canInteractiveSearch(ability: ReturnType<typeof defineAbilityFor>): boolean {
  return ability.can('interactive_search', 'Media')
    || ability.can('interactive_search', 'Downloads')
    || ability.can('manage', 'Media')
    || ability.can('manage', 'Downloads')
}

/** Relancer un import echoue touche au gestionnaire de telechargement : a qui le gere. */
export function canRetryImport(ability: ReturnType<typeof defineAbilityFor>): boolean {
  return ability.can('manage', 'Downloads') || ability.can('manage', 'Media')
}

export function parseId(raw: string): number | null {
  const id = Number.parseInt(raw, 10)
  return Number.isInteger(id) && id > 0 ? id : null
}

export function parseMediaType(raw: unknown): 'movie' | 'tv' | null {
  return raw === 'movie' || raw === 'tv' ? raw : null
}

export type RequestRow = typeof mediaRequests.$inferSelect

function parseMetadata(row: RequestRow): { posterPath?: string | null; seasons?: number[] } {
  try {
    return row.metadata ? JSON.parse(row.metadata) : {}
  } catch {
    return {}
  }
}

/** L'affiche de la demande ; absente de la ligne, elle se complete depuis TMDB sans faire attendre. */
export function requestPoster(row: RequestRow): string | null {
  return posterOf(row, parseMetadata(row).posterPath)
}

export interface WaitingInfo {
  message: string
  releaseDate: string | null
  /** Prochaine recherche prevue (sorraa) ; null quand on attend une sortie */
  nextAttemptAt?: string | null
}

/** Pourquoi rien ne se telecharge encore : le media n'est pas sorti. */
export function waitingFrom(availability: MediaAvailability | null): WaitingInfo | null {
  if (availability?.waiting) {
    return { message: availability.waiting.message, releaseDate: null, nextAttemptAt: availability.waiting.nextAttemptAt ?? null }
  }
  if (availability?.status !== 'unreleased') return null
  const date = availability.releaseDate ?? null
  return {
    message: date
      ? `Pas encore sorti, le téléchargement démarrera après sa sortie (${date.slice(0, 10)}).`
      : 'Pas encore sorti, le téléchargement démarrera après sa sortie.',
    releaseDate: date,
  }
}

export interface SerializeOptions {
  availability?: MediaAvailability | null
  /** Le suivi resume du titre (`transferOf`) ; absent : `transfer` vaut null. */
  transfer?: TransferSummary | null
  /** Ce qui vient d'arriver du titre (`arrivalOf`) ; absent : `arrived` vaut null. */
  arrived?: ArrivalSummary | null
  withRequester?: boolean
}

/** Statut d'une demande servie en entier (media_requests.status). */
const REQUEST_AVAILABLE = 5

/**
 * Ou en est le titre d'une demande sur le parcours demande, telechargement, import, disponible :
 * l'etape, son etat et son avancement, lus dans la file de sorraa (un appel pour toute une liste,
 * 1,5 s au plus). null hors sorraa, pour une demande deja servie, ou quand rien n'est en route.
 */
export async function transferOf(row: RequestRow, availability: MediaAvailability | null): Promise<TransferSummary | null> {
  if (row.status >= 4 || (row.mediaType !== 'movie' && row.mediaType !== 'tv')) return null
  const mediaId = (availability?.details as { mediaId?: unknown } | undefined)?.mediaId
  if (typeof mediaId !== 'number') return null
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 1500) })
  try {
    if ((await getManagerKind(row.mediaType)) !== 'sorraa') return null
    const summaries = await Promise.race([new SorraaDownloadManager().getTransferSummaries(), timeout])
    return summaries?.get(mediaId) ?? null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Ce qui vient d'arriver du titre d'une demande servie : combien de releases, quand, et le temps
 * mis (le recap de la fiche, `finished` de GET /progress/:tmdbId). Sans lui, la carte de « Mes
 * demandes » perdait son parcours et ses durees a l'instant ou le titre arrivait.
 *
 * null hors sorraa, pour une demande encore en route, et pour une demande servie depuis plus de
 * dix heures : passe ce delai sorraa n'est plus interroge, la liste ne lui coute rien de plus.
 */
export async function arrivalOf(row: RequestRow, now: number = Date.now()): Promise<ArrivalSummary | null> {
  if (row.status !== REQUEST_AVAILABLE || (row.mediaType !== 'movie' && row.mediaType !== 'tv')) return null
  if (now - row.updatedAt.getTime() > FINISHED_FOR_MS) return null
  const tmdbId = Number.parseInt(row.tmdbId, 10)
  if (!Number.isInteger(tmdbId)) return null
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 1500) })
  try {
    if ((await getManagerKind(row.mediaType)) !== 'sorraa') return null
    return await Promise.race([new SorraaDownloadManager().getArrivalSummary(tmdbId, row.mediaType), timeout])
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** Ce qui est arrive de ce qui se telecharge, de 0 a 100 : entier une fois a l'import. */
function progressOf(options: SerializeOptions): number | null {
  const transfer = options.transfer
  if (transfer) return transfer.step === 'download' ? transfer.progress : 100
  const share = options.availability?.progress
  return share === undefined ? null : Math.round(share * 1000) / 10
}

/**
 * La raison d'attente d'une ligne : une demande que le gestionnaire ne suit pas le dit, sauf quand
 * quelque chose est en route pour le titre (une autre saison) ; sinon la raison du gestionnaire.
 *
 * `nextAttemptAt` est pose meme vide : absent, il voudrait dire « attend sa sortie ».
 */
function requestWaiting(row: RequestRow, seasons: number[], options: SerializeOptions): WaitingInfo | null {
  if (row.status >= 4) return null
  const availability = options.availability ?? null
  const message = options.transfer ? null : requestWaitingMessage({ status: row.status, mediaType: row.mediaType, seasons }, availability)
  return message ? { message, releaseDate: null, nextAttemptAt: null } : waitingFrom(availability)
}

export function serializeRequest(row: RequestRow, options: SerializeOptions = {}) {
  const meta = parseMetadata(row)
  const waiting = requestWaiting(row, meta.seasons ?? [], options)
  return {
    id: row.id,
    mediaType: row.mediaType,
    tmdbId: Number.parseInt(row.tmdbId, 10),
    title: row.title,
    posterPath: requestPoster(row),
    seasons: (meta.seasons ?? []).slice().sort((a, b) => a - b),
    status: requestStatusName(row.status),
    statusCode: row.status,
    requestedAt: row.requestedAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    // Pourcentage 0-100 du telechargement en cours (sorraa) ; null sinon. Lu dans le suivi quand il
    // existe : la disponibilite, elle, est gardee 60 s et laissait le pourcentage en retard.
    progress: row.status >= 4 ? null : progressOf(options),
    // Etape en cours (download ou import), son etat et son avancement (sorraa) ; null sinon
    transfer: row.status >= 4 ? null : options.transfer ?? null,
    // Ce qui vient d'arriver (sorraa) : compte, heure et temps mis, dix heures durant ; null sinon
    arrived: row.status === REQUEST_AVAILABLE ? options.arrived ?? null : null,
    awaitingRelease: waiting !== null && waiting.nextAttemptAt === undefined,
    waiting,
    note: row.status === REQUEST_DECLINED ? row.notes : null,
    ...(options.withRequester ? { requester: row.requesterName ?? null } : {}),
  }
}

/** Disponibilite d'une demande, en 1,5 s au plus (sinon null). */
export async function availabilityOf(row: RequestRow): Promise<MediaAvailability | null> {
  const tmdbId = Number.parseInt(row.tmdbId, 10)
  if (!Number.isInteger(tmdbId) || (row.mediaType !== 'movie' && row.mediaType !== 'tv')) return null
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 1500) })
  try {
    return await Promise.race([getMediaAvailability(tmdbId, row.mediaType), timeout])
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * La disponibilite d'un titre, completee au besoin par ce qui en est demande (`withRequested`).
 * `episodeOrder` : le decoupage en saisons de la serie (`null` pour un film), dans lequel `seasons`
 * sont numerotees ; la cle n'est rendue que s'il est passe (GET /availability/:tmdbId).
 */
export function serializeAvailability(availability: RequestedAvailability, episodeOrder?: EpisodeOrder | null) {
  return {
    status: toPlayerStatus(availability.status),
    available: availability.available,
    awaitingRelease: availability.status === 'unreleased' && !availability.waiting,
    waiting: waitingFrom(availability),
    expectedReleaseDate: availability.releaseDate ?? null,
    // D'ou vient « en attente » quand le gestionnaire ne suit pas le titre ; null quand il le suit
    requestState: availability.requestState ?? null,
    seasons: (availability.seasons ?? []).map((season) => ({
      seasonNumber: season.seasonNumber,
      status: toPlayerStatus(season.status),
      available: season.available,
      totalEpisodes: season.totalEpisodes ?? null,
      requestState: season.requestState ?? null,
    })),
    ...(episodeOrder !== undefined ? { episodeOrder: episodeOrder ? toApiEpisodeOrder(episodeOrder) : null } : {}),
  }
}

/** Prevenir Onyx qu'une ou plusieurs demandes ont change d'etat. */
export async function emitRequestStatus(ids: number[], previousStatus?: number) {
  for (const id of ids) {
    const row = await db.query.mediaRequests.findFirst({ where: eq(mediaRequests.id, id) })
    if (!row) continue
    notifyOnyx('request.status_changed', {
      request: serializeRequest(row, { withRequester: true }),
      previousStatus: previousStatus !== undefined ? requestStatusName(previousStatus) : null,
      requesterId: row.userId,
    })
  }
}
