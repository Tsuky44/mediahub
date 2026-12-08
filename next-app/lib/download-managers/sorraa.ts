import { getSorraaService, SorraaError, toSorraaKind, type SorraaAvailability, type SorraaGrab, type SorraaRequest, type SorraaRequestState, type SorraaUnit } from '@/lib/services/sorraa'
import { cache, remember } from '@/lib/cache'
import { dueForWatch, finishedFromGrabs, noteDownloaded, summariseFinished, summariseTransfers, transfersFromGrabs, WATCH_FORGET_MS, type ArrivalSummary, type FinishedTransfer, type TransferSummary } from './transfer'
import { requestTimesFor } from './request-times'
import type { DownloadStatus, ImportInfo } from '@/app/dashboard/media/[id]/download-status-actions'
import type { MediaAvailability, MediaStatus } from '@/lib/services/media-status'
import type { AddRequestInput, AddRequestOutcome, DownloadManager } from './types'

const RANK: Record<SorraaRequestState, number> = { pending: 0, processing: 1, partial: 2, available: 3 }

/** Statut local (media_requests.status) : 2 approuvee, 3 en cours, 4 partielle, 5 disponible. */
export function stateToRequestStatus(state: SorraaRequestState): number {
  switch (state) {
    case 'available': return 5
    case 'partial': return 4
    case 'processing': return 3
    default: return 2
  }
}

const best = (a: SorraaRequestState, b: SorraaRequestState) => (RANK[b] > RANK[a] ? b : a)

/** Fusionne les demandes d'un meme titre (une par demandeur) : le meilleur etat gagne. */
export function mergeRequests(requests: Pick<SorraaRequest, 'state' | 'seasons'>[]): {
  state: SorraaRequestState
  seasons: Map<number, SorraaRequestState>
} {
  let state: SorraaRequestState = 'pending'
  const seasons = new Map<number, SorraaRequestState>()
  requests.forEach((r, i) => {
    state = i === 0 ? r.state : best(state, r.state)
    for (const s of r.seasons ?? []) seasons.set(s.number, seasons.has(s.number) ? best(seasons.get(s.number)!, s.state) : s.state)
  })
  return { state, seasons }
}

function toMediaStatus(state: SorraaRequestState): MediaStatus {
  return state === 'available' ? 'available' : state
}

export class SorraaDownloadManager implements DownloadManager {
  readonly kind = 'sorraa' as const

  async addRequest({ tmdbId, mediaType, seasons, episodeGroupId, requester }: AddRequestInput): Promise<AddRequestOutcome> {
    const sorraa = await getSorraaService()
    if (!sorraa) return { ok: false, status: 503, error: 'sorraa not configured' }
    try {
      const { request, existing } = await sorraa.createRequest({
        kind: toSorraaKind(mediaType),
        tmdbId,
        ...(mediaType === 'tv' && seasons && seasons.length > 0 ? { seasons } : {}),
        ...(mediaType === 'tv' && episodeGroupId !== undefined ? { episodeGroupId } : {}),
        requester: { name: requester.name || 'MediaHub', ref: requester.id },
      })
      return {
        ok: true,
        message: existing ? 'Already requested' : undefined,
        data: request,
        externalId: `sorraa:${request.id}`,
        allSeasons: request.seasons?.map((s) => s.number),
        existing,
      }
    } catch (e) {
      if (e instanceof SorraaError) {
        const status = e.status === 404 ? 404 : e.status === 400 ? 400 : 503
        return { ok: false, status, error: `sorraa : ${e.message}` }
      }
      throw e
    }
  }

  async getAvailability(tmdbId: number, mediaType: 'movie' | 'tv'): Promise<MediaAvailability> {
    const sorraa = await getSorraaService()
    if (!sorraa) return { status: 'unknown', available: false }
    const kind = toSorraaKind(mediaType)
    try {
      return availabilityFromSorraa(await sorraa.getAvailability(kind, tmdbId), mediaType)
    } catch (e) {
      // sorraa plus ancien, sans /availability : on lit les demandes
      if (!(e instanceof SorraaError) || e.status !== 404) throw e
    }
    const requests = await sorraa.listRequests({ kind, tmdbId })
    if (requests.length === 0) return { status: 'unknown', available: false }
    const merged = mergeRequests(requests)
    const waitingRequest = requests.find((r) => r.waiting)
    return availabilityFromSorraa(
      {
        inLibrary: true,
        state: merged.state,
        seasons: [...merged.seasons.entries()].map(([number, state]) => ({ number, state })),
        progress: maxOf(requests.map((r) => r.progress)),
        etaSeconds: maxOf(requests.map((r) => r.etaSeconds)),
        waiting: waitingRequest?.waiting,
      },
      mediaType
    )
  }

  /** Remplit le cache de statuts d'un lot de titres avec un seul appel a sorraa. */
  async prefetchAvailability(items: Array<{ tmdbId: number; mediaType: 'movie' | 'tv' }>): Promise<void> {
    const sorraa = await getSorraaService()
    if (!sorraa || items.length === 0) return
    for (let i = 0; i < items.length; i += 100) {
      const chunk = items.slice(i, i + 100)
      try {
        const results = await sorraa.queryAvailability(chunk.map((it) => ({ kind: toSorraaKind(it.mediaType), tmdbId: it.tmdbId })))
        chunk.forEach((it, idx) => {
          if (results[idx]) cache.set(`media_availability_${it.mediaType}_${it.tmdbId}`, availabilityFromSorraa(results[idx], it.mediaType), 60 * 1000)
        })
      } catch (e) {
        if (!(e instanceof SorraaError)) throw e // ancien sorraa : lecture titre par titre
      }
    }
  }

  /**
   * Etat du telechargement pour la barre de progression et la fenetre de statut : une entree
   * par release (`transfers`), et le resume d'avant pour les clients qui ne lisent que lui.
   */
  async getDownloadStatus(tmdbId: number, mediaType: 'movie' | 'tv', title?: string): Promise<DownloadStatus | null> {
    const sorraa = await getSorraaService()
    if (!sorraa) return null
    const availability = await sorraa.getAvailability(toSorraaKind(mediaType), tmdbId).catch(() => null)
    if (!availability?.inLibrary) return null

    const all = availability.mediaId ? await sorraa.listGrabs(availability.mediaId).catch(() => []) : []
    keepWatching(sorraa, all)
    noteDownloaded(all, downloadedAt, Date.now())
    const units = availability.mediaId && mediaType === 'tv' && all.some((g) => g.unitId)
      ? await unitsOf(sorraa, availability.mediaId)
      : []
    const transfers = transfersFromGrabs(all, units)
    const imports = importsFromGrabs(all)
    const mediaTitle = title || availability.title || ''
    const finished = await finishedOf(all, units, tmdbId, mediaType)

    if (transfers.length === 0) {
      if (finished.length > 0) {
        return {
          isDownloading: false,
          progress: 100,
          timeleft: '',
          status: 'Downloaded',
          title: mediaTitle,
          releaseTitle: finished[0].releaseName,
          size: '',
          sizeLeft: '',
          finished,
        }
      }
      // sorraa dit qu'un telechargement est en route mais ses grabs n'ont pas pu etre lus.
      if (availability.progress === undefined) return null
      return {
        isDownloading: true,
        progress: Math.round(availability.progress * 1000) / 10,
        timeleft: availability.etaSeconds !== undefined ? formatDuration(availability.etaSeconds) : '',
        status: 'Downloading',
        title: mediaTitle,
        size: '',
        sizeLeft: '',
      }
    }

    // Le resume ne compte que ce qui est encore chez le client : un telechargement termine qui
    // attend son import donnait une barre « 100 % » sans titre ni vitesse.
    const downloading = transfers.filter((t) => t.step === 'download' && t.state !== 'failed')
    const size = downloading.reduce((sum, t) => sum + t.download.size, 0)
    const sizeLeft = downloading.reduce((sum, t) => sum + t.download.sizeLeft, 0)
    const speed = downloading.reduce((sum, t) => sum + t.download.speed, 0)
    const eta = Math.max(0, ...downloading.map((t) => t.download.etaSeconds ?? 0))
    const weight = downloading.reduce((sum, t) => sum + Math.max(t.download.size, 1), 0)
    const done = downloading.reduce((sum, t) => sum + Math.max(t.download.size, 1) * t.download.progress, 0)
    const isDownloading = downloading.length > 0

    return {
      isDownloading,
      progress: isDownloading ? Math.round((done / weight) * 10) / 10 : 100,
      timeleft: eta > 0 ? formatDuration(eta) : '',
      status: isDownloading ? 'Downloading' : transfers.every((t) => t.state === 'failed') ? 'Failed' : 'Importing',
      title: mediaTitle,
      releaseTitle: (downloading[0] ?? transfers[0]).releaseName,
      size: size ? formatBytes(size) : '',
      sizeLeft: sizeLeft ? formatBytes(sizeLeft) : '',
      speed: speed ? `${formatBytes(speed)}/s` : undefined,
      ...(imports.length > 0 ? { imports } : {}),
      transfers,
      ...(finished.length > 0 ? { finished } : {}),
    }
  }

  /**
   * Le suivi resume de chaque titre en route, par identifiant de media sorraa : un seul appel
   * pour toute une liste de demandes, garde 3 secondes.
   */
  async getTransferSummaries(): Promise<Map<number, TransferSummary>> {
    const sorraa = await getSorraaService()
    if (!sorraa) return new Map()
    return remember('sorraa_transfer_summaries', 3000, async () => {
      const queue = await sorraa.listQueueGrabs()
      keepWatching(sorraa, queue)
      noteDownloaded(queue, downloadedAt, Date.now())
      const byMedia = new Map<number, SorraaGrab[]>()
      for (const grab of queue) {
        byMedia.set(grab.mediaId, [...(byMedia.get(grab.mediaId) ?? []), grab])
      }
      const summaries = new Map<number, TransferSummary>()
      for (const [mediaId, grabs] of byMedia) {
        const summary = summariseTransfers(transfersFromGrabs(grabs))
        if (summary) summaries.set(mediaId, summary)
      }
      return summaries
    })
  }

  /**
   * Ce qui est arrive d'un titre depuis moins de dix heures, resume pour une ligne de liste : les
   * memes releases et le meme recap que `finished` de la fiche. Garde 30 secondes ; le webhook de
   * sorraa l'oublie des qu'il annonce du neuf pour le titre (`arrivalCacheKey`).
   */
  async getArrivalSummary(tmdbId: number, mediaType: 'movie' | 'tv'): Promise<ArrivalSummary | null> {
    const sorraa = await getSorraaService()
    if (!sorraa) return null
    return remember(arrivalCacheKey(mediaType, tmdbId), 30_000, async () => {
      const availability = await sorraa.getAvailability(toSorraaKind(mediaType), tmdbId)
      if (!availability.inLibrary || !availability.mediaId) return null
      const all = await sorraa.listGrabs(availability.mediaId)
      noteDownloaded(all, downloadedAt, Date.now())
      const units = mediaType === 'tv' && all.some((g) => g.unitId) ? await unitsOf(sorraa, availability.mediaId) : []
      return summariseFinished(await finishedOf(all, units, tmdbId, mediaType))
    })
  }
}

/** La cle sous laquelle le resume d'arrivee d'un titre est garde (`getArrivalSummary`). */
export const arrivalCacheKey = (mediaType: 'movie' | 'tv', tmdbId: number | string) => `sorraa_arrival_${mediaType}_${tmdbId}`

type Sorraa = NonNullable<Awaited<ReturnType<typeof getSorraaService>>>

/** Quand chaque telechargement a ete confie pour la derniere fois au suivi rapproche de sorraa. */
const watchedAt = new Map<number, number>()

/**
 * Quand chaque telechargement s'est termine, note au passage (`noteDownloaded`). En memoire : un
 * redemarrage de MediaHub l'oublie, et le recap d'une release arrivee ne dit alors plus que le
 * temps du telechargement et de l'import ensemble.
 */
const downloadedAt = new Map<number, number>()

/**
 * Tant que quelqu'un regarde (la fiche de MediaHub, Onyx, une liste de demandes), sorraa suit de
 * pres ce qui est encore chez le client de telechargement. Sinon il ne relit un telechargement en
 * file, en pause ou sans source que toutes les deux minutes : un film qui demarrait sans source
 * restait affiche « bloque, 0 % » jusqu'a la fin, alors qu'il etait arrive.
 *
 * Le suivi dure une minute chez sorraa et se renouvelle ici toutes les vingt secondes au plus par
 * telechargement. L'appel part sans etre attendu : c'est la lecture suivante qui en profite.
 */
function keepWatching(sorraa: Sorraa, grabs: SorraaGrab[], now: number = Date.now()): void {
  for (const [id, at] of watchedAt) {
    if (now - at > WATCH_FORGET_MS) watchedAt.delete(id)
  }
  for (const grab of dueForWatch(grabs, watchedAt, now)) {
    watchedAt.set(grab.id, now)
    sorraa.watchGrab(grab.id).catch(() => {
      // Echec sans consequence : le prochain sondage redemandera le suivi.
      watchedAt.delete(grab.id)
    })
  }
}

/**
 * Ce qui est arrive depuis peu, avec le temps mis a chaque etape : la fiche et la liste des
 * demandes lisent le meme. La demande n'est cherchee en base que s'il y a quelque chose a raconter.
 */
async function finishedOf(all: SorraaGrab[], units: SorraaUnit[], tmdbId: number, mediaType: 'movie' | 'tv'): Promise<FinishedTransfer[]> {
  const finished = finishedFromGrabs(all, units, { downloadedAt })
  if (finished.length === 0) return finished
  const requestedAt = await requestTimesFor(tmdbId, mediaType).catch(() => undefined)
  return requestedAt ? finishedFromGrabs(all, units, { downloadedAt, requestedAt }) : finished
}

/** Les unites d'un titre changent rarement : dix minutes, pour ne pas les relire a chaque sondage. */
async function unitsOf(sorraa: Sorraa, mediaId: number): Promise<SorraaUnit[]> {
  return remember(`sorraa_units_${mediaId}`, 10 * 60 * 1000, () => sorraa.getMediaUnits(mediaId)).catch(() => [])
}

/** Les imports a montrer : un telechargement termine dont l'import tourne ou a echoue. */
export function importsFromGrabs(grabs: SorraaGrab[]): ImportInfo[] {
  return grabs
    .filter((g) => g.importProgress !== undefined && (g.status === 'completed' || g.status === 'import_failed'))
    .map((g) => {
      const p = g.importProgress!
      return {
        releaseName: g.releaseName,
        progress: p.bytes > 0 ? Math.min(Math.round((p.bytesDone / p.bytes) * 1000) / 10, 100) : 0,
        files: p.files,
        filesDone: p.filesDone,
        size: formatBytes(p.bytes),
        sizeDone: formatBytes(p.bytesDone),
        sizeLeft: formatBytes(Math.max(p.bytes - p.bytesDone, 0)),
        current: p.current,
        failed: g.status === 'import_failed',
        message: g.status === 'import_failed' ? g.message : undefined,
      }
    })
}

function maxOf(values: Array<number | undefined>): number | undefined {
  const defined = values.filter((v): v is number => typeof v === 'number')
  return defined.length ? Math.max(...defined) : undefined
}

function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const parts = []
  if (h > 0) parts.push(`${h}h`)
  if (m > 0) parts.push(`${m}m`)
  return parts.length ? parts.join(' ') : `${seconds}s`
}

function formatBytes(bytes: number): string {
  // Zero octet : le logarithme n'existe pas, et la carte d'un import qui n'avait encore rien
  // copie affichait « NaN undefined ».
  if (!(bytes > 0)) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  return `${parseFloat((bytes / Math.pow(1024, i)).toFixed(2))} ${units[i]}`
}

type SeasonLike = { number: number; state: SorraaRequestState; episodesHeld?: number; episodesReleased?: number; episodesTotal?: number; monitored?: boolean }

/** sorraa liste toutes les saisons du titre : celles qu'il ne suit pas et ne detient pas n'ont jamais ete demandees. */
const isFollowed = (s: SeasonLike) => s.monitored !== false || (s.episodesHeld ?? 0) > 0

/** /availability de sorraa vers le statut commun de MediaHub. */
export function availabilityFromSorraa(entry: SorraaAvailability, mediaType: 'movie' | 'tv'): MediaAvailability {
  if (!entry.inLibrary || entry.state === 'absent') return { status: 'unknown', available: false }

  const waiting = entry.waiting
    ? { message: entry.waiting.reason, nextAttemptAt: entry.waiting.nextAttemptAt }
    : undefined
  const extra = { details: entry, waiting, progress: entry.progress, etaSeconds: entry.etaSeconds }
  const seasonStatus = (s: SeasonLike): MediaStatus => {
    if (!isFollowed(s)) return 'unknown'
    return s.state === 'pending' && s.episodesReleased === 0 && (s.episodesTotal ?? 0) > 0 ? 'unreleased' : toMediaStatus(s.state)
  }

  if (mediaType === 'movie') {
    // Un film est la saison 0 d'un episode
    const movie = entry.seasons?.[0]
    const status = movie ? seasonStatus(movie) : toMediaStatus(entry.state as SorraaRequestState)
    return { status, available: status === 'available', ...extra }
  }

  const seasons = (entry.seasons ?? [])
    .slice()
    .sort((a, b) => a.number - b.number)
    .map((s: SeasonLike) => ({
      seasonNumber: s.number,
      status: seasonStatus(s),
      available: s.state === 'available' || s.state === 'partial',
      totalEpisodes: s.episodesTotal,
    }))
  const followed = seasons.filter((s) => s.status !== 'unknown')
  const regular = followed.filter((s) => s.seasonNumber > 0)
  const scope = regular.length > 0 ? regular : followed
  let status: MediaStatus
  if (seasons.length > 0 && scope.length === 0) status = 'unknown'
  else if (scope.length === 0) status = toMediaStatus(entry.state as SorraaRequestState)
  else if (scope.every((s) => s.status === 'available')) status = 'available'
  else if (scope.some((s) => s.available)) status = 'partial'
  else if (scope.some((s) => s.status === 'processing')) status = 'processing'
  else if (scope.every((s) => s.status === 'unreleased' || s.status === 'unknown')) status = 'unreleased'
  else status = 'pending'

  return { status, available: status === 'available' || status === 'partial', seasons, ...extra }
}
