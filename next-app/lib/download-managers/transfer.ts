import type { SorraaGrab, SorraaUnit } from '@/lib/services/sorraa'

/**
 * Le suivi d'une release, du client de telechargement a la bibliotheque.
 *
 * sorraa sait de chaque release (« grab ») ou elle en est : en file dans le client, en
 * telechargement, en attente d'import, en cours de copie. Avant ce fichier, MediaHub fondait
 * toutes les releases d'un titre en un seul pourcentage et ne gardait qu'un tiers des champs.
 * Ici chaque release garde tout, et se range sur le parcours a quatre etapes que montrent
 * MediaHub et Onyx : demande, telechargement, import, disponible.
 *
 * Aucun import de valeur : ce module sert aussi aux composants client et aux scripts de
 * verification. Le contrat est celui de `transfers` dans GET /progress/:tmdbId (API v1).
 */

/** Ou en est une release, plus fin que le statut de sorraa (meme decoupage que son interface). */
export type TransferStage =
  | 'sent'
  | 'queued'
  | 'downloading'
  | 'stalled'
  | 'paused'
  | 'import_waiting'
  | 'importing'
  | 'import_retrying'
  | 'import_unplanned'
  | 'import_failed'
  | 'failed'
  | 'missing'

/** L'etape du parcours ou se trouve la release : « demande » est franchie, « disponible » la retire de la liste. */
export type TransferStep = 'download' | 'import'

/** L'etat de cette etape : elle avance, elle attend son tour, elle est bloquee, elle a echoue. */
export type TransferState = 'active' | 'waiting' | 'stuck' | 'failed'

export interface TransferDownload {
  /** 0 a 100. */
  progress: number
  /** Octets. */
  size: number
  sizeLeft: number
  /** Octets par seconde. */
  speed: number
  etaSeconds: number | null
  client: string | null
  /** metadata, checking, allocating, moving, error ; null quand le statut dit tout. */
  clientDetail: string | null
  indexer: string | null
  protocol: string | null
  seeds: number | null
  swarmSeeds: number | null
  peers: number | null
  /** Part de la release que les pairs connectes detiennent ; sous 1, il en manque. */
  availability: number | null
  grabbedAt: string | null
  statusSince: string | null
  lastActivityAt: string | null
}

export interface TransferImport {
  /** running, waiting, retrying ; null quand aucun import n'est prevu. */
  state: 'running' | 'waiting' | 'retrying' | null
  /** preparing, copying, flushing, finishing ; null quand l'import ne tourne pas. */
  step: string | null
  /** 0 a 100, en octets places. */
  progress: number
  files: number
  filesDone: number
  bytes: number
  bytesDone: number
  /** Le fichier en cours de copie. */
  current: string | null
  /** 0 a 100 du fichier en cours ; null quand aucun n'est en cours. */
  currentProgress: number | null
  speed: number | null
  etaSeconds: number | null
  /** Depuis combien de secondes rien ne s'ecrit. */
  idleSeconds: number | null
  attempts: number
  nextTryAt: string | null
  lastError: string | null
  /** Le code de l'echec (path_not_found, no_room...), a cote de `message`. */
  failure: string | null
}

export interface Transfer {
  id: number
  releaseName: string
  /** La saison et l'episode vises ; null pour un film ou un titre entier. */
  season: number | null
  episode: number | null
  stage: TransferStage
  step: TransferStep
  state: TransferState
  /** 0 a 100 : l'avancement de l'etape en cours (telechargement ou import). */
  progress: number
  /** Pourquoi la release a echoue ou disparu. */
  message: string | null
  download: TransferDownload
  import: TransferImport | null
}

/** Le suivi d'un titre resume en une etape, pour une ligne de liste (`transfer` d'une demande). */
export interface TransferSummary {
  step: TransferStep
  state: TransferState
  progress: number
  /** Combien de releases sont en route. */
  count: number
}

/** Le temps mis a chaque etape par une release arrivee, en secondes. */
export interface TransferRecap {
  /** De la demande a la prise d'une release ; null sans demande connue avant la prise. */
  waitSeconds: number | null
  /** De la prise a la fin du telechargement ; null quand cette fin n'a pas ete vue passer. */
  downloadSeconds: number | null
  /** De la fin du telechargement a l'arrivee dans la bibliotheque ; null de meme. */
  importSeconds: number | null
  /** Telechargement et import ensemble, de la prise a l'arrivee : toujours connu. */
  transferSeconds: number
  /** De la demande (a defaut, de la prise) a l'arrivee. */
  totalSeconds: number
}

/**
 * Une release arrivee dans la bibliotheque depuis peu (`finished` de GET /progress/:tmdbId) : elle
 * reste montree FINISHED_FOR_MS, les quatre etapes franchies, avec le temps mis a chacune.
 */
export interface FinishedTransfer {
  id: number
  releaseName: string
  season: number | null
  episode: number | null
  /** Octets. */
  size: number
  /** Combien de fichiers l'import a places. */
  files: number
  client: string | null
  indexer: string | null
  protocol: string | null
  requestedAt: string | null
  grabbedAt: string | null
  downloadedAt: string | null
  importedAt: string
  recap: TransferRecap
}

/**
 * Ce qui est arrive d'un titre depuis peu, resume pour une ligne de liste (`arrived` d'une demande
 * servie). La fiche detaille chaque release dans `finished` ; la liste n'en garde que le compte,
 * l'heure et le temps mis, pour que le recap ne s'efface pas de « Mes demandes » a l'arrivee.
 */
export interface ArrivalSummary {
  /** Combien de releases sont arrivees depuis moins de FINISHED_FOR_MS. */
  count: number
  /** L'arrivee la plus recente. */
  importedAt: string
  /**
   * Le temps mis : celui de la release quand il n'y en a qu'une. A plusieurs, de la premiere prise
   * a la derniere arrivee ; telechargement et import, qui se chevauchent, ne sont plus separes.
   */
  recap: TransferRecap
}

/** Une release arrivee reste montree dix heures. */
export const FINISHED_FOR_MS = 10 * 60 * 60 * 1000

const ACTIVE = new Set(['sent', 'queued', 'downloading', 'paused', 'stalled'])
const FAILED = new Set(['failed', 'missing'])

/** Au-dela, un echec n'est plus une nouvelle : la demande dit deja qu'elle attend. */
export const RECENT_FAILURE_MS = 24 * 60 * 60 * 1000

/** Un dixieme de pour cent, borne a 0-100. */
export function percent(share: number): number {
  if (!Number.isFinite(share)) return 0
  return Math.min(Math.max(Math.round(share * 1000) / 10, 0), 100)
}

/** L'etape fine d'une release ; null pour ce qui n'est plus en route (importee, statut inconnu). */
export function stageOfGrab(grab: Pick<SorraaGrab, 'status' | 'importJob'>): TransferStage | null {
  const job = grab.importJob?.state
  switch (grab.status) {
    case 'sent':
    case 'queued':
    case 'downloading':
    case 'stalled':
    case 'paused':
    case 'failed':
    case 'missing':
      return grab.status
    case 'completed':
    case 'import_failed':
      if (job === 'running') return 'importing'
      if (job === 'waiting') return 'import_waiting'
      if (job === 'retrying') return 'import_retrying'
      return grab.status === 'completed' ? 'import_unplanned' : 'import_failed'
    default:
      return null
  }
}

const PLACE: Record<TransferStage, { step: TransferStep; state: TransferState }> = {
  sent: { step: 'download', state: 'waiting' },
  queued: { step: 'download', state: 'waiting' },
  downloading: { step: 'download', state: 'active' },
  stalled: { step: 'download', state: 'stuck' },
  paused: { step: 'download', state: 'stuck' },
  failed: { step: 'download', state: 'failed' },
  missing: { step: 'download', state: 'failed' },
  import_waiting: { step: 'import', state: 'waiting' },
  importing: { step: 'import', state: 'active' },
  import_retrying: { step: 'import', state: 'stuck' },
  import_unplanned: { step: 'import', state: 'stuck' },
  import_failed: { step: 'import', state: 'failed' },
}

/** Une release de sorraa sur le parcours ; null si elle n'est plus en route. */
export function transferFromGrab(grab: SorraaGrab, unit?: Pick<SorraaUnit, 'seasonNumber' | 'episodeNumber'>): Transfer | null {
  const stage = stageOfGrab(grab)
  if (!stage) return null
  const { step, state } = PLACE[stage]
  const downloaded = percent(grab.progress)
  const p = grab.importProgress
  const job = grab.importJob
  const imported = p && p.bytes > 0 ? percent(p.bytesDone / p.bytes) : 0

  return {
    id: grab.id,
    releaseName: grab.releaseName,
    season: unit?.seasonNumber ?? null,
    episode: unit?.episodeNumber ?? null,
    stage,
    step,
    state,
    progress: step === 'import' ? imported : downloaded,
    message: grab.message?.trim() || null,
    download: {
      progress: step === 'import' ? 100 : downloaded,
      size: grab.size ?? 0,
      sizeLeft: step === 'import' ? 0 : grab.sizeLeft || 0,
      speed: stage === 'downloading' ? grab.speed || 0 : 0,
      etaSeconds: stage === 'downloading' ? grab.etaSeconds ?? null : null,
      client: grab.downloadClient || null,
      clientDetail: grab.clientDetail || null,
      indexer: grab.indexer || null,
      protocol: grab.protocol || null,
      seeds: grab.seeds ?? null,
      swarmSeeds: grab.swarmSeeds ?? null,
      peers: grab.peers ?? null,
      availability: grab.availability ?? null,
      grabbedAt: grab.grabbedAt ?? null,
      statusSince: grab.statusSince ?? null,
      lastActivityAt: grab.lastActivityAt ?? null,
    },
    import: step === 'import'
      ? {
          state: job?.state ?? null,
          step: p?.step ?? null,
          progress: imported,
          files: p?.files ?? 0,
          filesDone: p?.filesDone ?? 0,
          bytes: p?.bytes ?? 0,
          bytesDone: p?.bytesDone ?? 0,
          current: p?.current || null,
          currentProgress: p?.currentBytes ? percent((p.currentBytesDone ?? 0) / p.currentBytes) : null,
          speed: p?.speed ?? null,
          etaSeconds: p?.etaSeconds ?? null,
          idleSeconds: p?.idleSeconds ?? null,
          attempts: job?.attempts ?? 0,
          nextTryAt: job?.nextTryAt ?? null,
          lastError: job?.lastError?.trim() || null,
          failure: grab.importFailure || null,
        }
      : null,
  }
}

/** L'ordre de la file de sorraa : le plus pres de la bibliotheque d'abord. */
const ORDER: TransferStage[] = [
  'importing', 'import_waiting', 'import_retrying', 'import_unplanned', 'import_failed',
  'downloading', 'sent', 'queued', 'stalled', 'paused', 'failed', 'missing',
]

function sinceOf(grab: SorraaGrab): number {
  const at = Date.parse(grab.statusSince ?? grab.updatedAt ?? grab.grabbedAt ?? '')
  return Number.isNaN(at) ? 0 : at
}

/**
 * Les releases d'un titre a montrer, a partir de ses grabs (les plus recents d'abord, comme
 * sorraa les rend) : tout ce qui est dans la file, plus un echec de telechargement de moins de
 * 24 h tant que rien de plus recent n'a ete pris pour le meme film, saison ou episode. Sans cela
 * la barre disparaissait sans un mot quand un telechargement echouait. Un import echoue ne se
 * montre plus une fois qu'une release plus recente a ete importee pour la meme chose.
 */
export function transfersFromGrabs(grabs: SorraaGrab[], units: SorraaUnit[] = [], now: number = Date.now()): Transfer[] {
  const unitById = new Map(units.map((u) => [u.id, u]))
  const seen = new Set<number>()
  const served = new Set<number>()
  const out: Transfer[] = []
  for (const grab of grabs) {
    const unitKey = grab.unitId ?? 0
    const latestOfUnit = !seen.has(unitKey)
    seen.add(unitKey)
    if (grab.status === 'imported') served.add(unitKey)
    if (grab.status === 'import_failed' && !grab.importJob && served.has(unitKey)) continue
    if (FAILED.has(grab.status) && !(latestOfUnit && now - sinceOf(grab) <= RECENT_FAILURE_MS)) continue
    const transfer = transferFromGrab(grab, grab.unitId ? unitById.get(grab.unitId) : undefined)
    if (transfer) out.push(transfer)
  }
  return out
    .map((transfer, index) => ({ transfer, index }))
    .sort((a, b) =>
      ORDER.indexOf(a.transfer.stage) - ORDER.indexOf(b.transfer.stage)
      || (a.transfer.season ?? 0) - (b.transfer.season ?? 0)
      || (a.transfer.episode ?? 0) - (b.transfer.episode ?? 0)
      || a.index - b.index)
    .map(({ transfer }) => transfer)
}

const timeOf = (value: string | undefined | null): number | null => {
  const at = Date.parse(value ?? '')
  return Number.isNaN(at) ? null : at
}
const isoOf = (at: number | null): string | null => (at === null ? null : new Date(at).toISOString())
const secondsBetween = (from: number, to: number): number => Math.max(Math.round((to - from) / 1000), 0)

/**
 * Note quand un telechargement s'est termine. sorraa garde cette heure mais ne la rend pas : tant
 * qu'un telechargement termine attend ou subit son import, son statut `completed` date de sa fin.
 * Vu passer a ce moment-la, il laisse ici de quoi separer plus tard le temps du telechargement de
 * celui de l'import. Les heures de plus de `keepFor` sont oubliees.
 */
export function noteDownloaded(grabs: SorraaGrab[], seen: Map<number, number>, now: number, keepFor: number = FINISHED_FOR_MS * 2): void {
  for (const [id, at] of seen) {
    if (now - at > keepFor) seen.delete(id)
  }
  for (const grab of grabs) {
    if (grab.status !== 'completed' || seen.has(grab.id)) continue
    const at = timeOf(grab.statusSince)
    if (at !== null) seen.set(grab.id, at)
  }
}

export interface FinishedOptions {
  now?: number
  /** Les fins de telechargement vues passer (`noteDownloaded`), par grab. */
  downloadedAt?: ReadonlyMap<number, number>
  /** La demande la plus recente faite avant `before` pour cette saison (null : film ou titre entier). */
  requestedAt?: (season: number | null, before: number) => number | null
}

/**
 * Les releases arrivees depuis moins de FINISHED_FOR_MS, a partir des grabs d'un titre (les plus
 * recents d'abord). Seule la derniere prise pour un film, une saison ou un episode compte : une
 * release en route par-dessus (une mise a niveau) la remplace a l'ecran.
 */
export function finishedFromGrabs(grabs: SorraaGrab[], units: SorraaUnit[] = [], options: FinishedOptions = {}): FinishedTransfer[] {
  const now = options.now ?? Date.now()
  const unitById = new Map(units.map((u) => [u.id, u]))
  const seen = new Set<number>()
  const out: FinishedTransfer[] = []
  for (const grab of grabs) {
    const unitKey = grab.unitId ?? 0
    if (seen.has(unitKey)) continue
    seen.add(unitKey)
    if (grab.status !== 'imported') continue
    const importedAt = timeOf(grab.statusSince) ?? timeOf(grab.updatedAt)
    if (importedAt === null || now - importedAt > FINISHED_FOR_MS || importedAt > now + 60_000) continue

    const unit = grab.unitId ? unitById.get(grab.unitId) : undefined
    const season = unit?.seasonNumber ?? null
    const grabbedAt = timeOf(grab.grabbedAt)
    const start = grabbedAt ?? importedAt
    const noted = timeOf(grab.downloadedAt) ?? options.downloadedAt?.get(grab.id) ?? null
    const downloadedAt = noted !== null && noted >= start && noted <= importedAt ? noted : null
    const requested = options.requestedAt?.(season, start) ?? null
    const requestedAt = requested !== null && requested <= start ? requested : null

    out.push({
      id: grab.id,
      releaseName: grab.releaseName,
      season,
      episode: unit?.episodeNumber ?? null,
      size: grab.size ?? 0,
      files: grab.importProgress?.files ?? 0,
      client: grab.downloadClient || null,
      indexer: grab.indexer || null,
      protocol: grab.protocol || null,
      requestedAt: isoOf(requestedAt),
      grabbedAt: isoOf(grabbedAt),
      downloadedAt: isoOf(downloadedAt),
      importedAt: new Date(importedAt).toISOString(),
      recap: {
        waitSeconds: requestedAt === null ? null : secondsBetween(requestedAt, start),
        downloadSeconds: downloadedAt === null ? null : secondsBetween(start, downloadedAt),
        importSeconds: downloadedAt === null ? null : secondsBetween(downloadedAt, importedAt),
        transferSeconds: secondsBetween(start, importedAt),
        totalSeconds: secondsBetween(requestedAt ?? start, importedAt),
      },
    })
  }
  return out.sort((a, b) =>
    (a.season ?? 0) - (b.season ?? 0)
    || (a.episode ?? 0) - (b.episode ?? 0)
    || Date.parse(b.importedAt) - Date.parse(a.importedAt))
}

/**
 * Les releases arrivees d'un titre (`finishedFromGrabs`) en un seul recap, pour une ligne de liste.
 * Une seule release garde le sien, etape par etape. A plusieurs (les episodes d'une saison), les
 * telechargements et les imports se chevauchent : le recap va de la premiere prise a la derniere
 * arrivee, sans les separer, et l'attente court de la demande la plus ancienne a cette prise.
 */
export function summariseFinished(finished: FinishedTransfer[]): ArrivalSummary | null {
  if (finished.length === 0) return null
  if (finished.length === 1) {
    return { count: 1, importedAt: finished[0].importedAt, recap: finished[0].recap }
  }
  let requested: number | null = null
  let start = Infinity
  let end = -Infinity
  for (const item of finished) {
    const importedAt = Date.parse(item.importedAt)
    const asked = timeOf(item.requestedAt)
    if (asked !== null && (requested === null || asked < requested)) requested = asked
    start = Math.min(start, importedAt - item.recap.transferSeconds * 1000)
    end = Math.max(end, importedAt)
  }
  const from = requested !== null && requested <= start ? requested : null
  return {
    count: finished.length,
    importedAt: new Date(end).toISOString(),
    recap: {
      waitSeconds: from === null ? null : secondsBetween(from, start),
      downloadSeconds: null,
      importSeconds: null,
      transferSeconds: secondsBetween(start, end),
      totalSeconds: secondsBetween(from ?? start, end),
    },
  }
}

/** Vrai tant que la release est encore chez le client de telechargement. */
export const isDownloadPhase = (grab: Pick<SorraaGrab, 'status'>) => ACTIVE.has(grab.status)

/** sorraa suit de pres vingt telechargements au plus, une minute chacun (ses `maxWatched` et `WatchFor`). */
export const MAX_WATCHED = 20
/** Le suivi rapproche d'un telechargement se redemande au plus toutes les vingt secondes. */
export const WATCH_RENEW_MS = 20_000
/** Au-dela, un telechargement qu'on ne voit plus passer est oublie. */
export const WATCH_FORGET_MS = 5 * 60_000

/**
 * Les telechargements a confier maintenant au suivi rapproche de sorraa : ceux qui sont encore
 * chez le client et dont le suivi n'a pas ete demande depuis WATCH_RENEW_MS. Ceux qui n'avancent
 * pas d'eux-memes (file, pause, sans source) passent d'abord : sorraa ne les relit sinon que
 * toutes les deux minutes, contre dix secondes pour ceux qui telechargent.
 */
export function dueForWatch(grabs: SorraaGrab[], watchedAt: ReadonlyMap<number, number>, now: number): SorraaGrab[] {
  const slow = (grab: SorraaGrab) => (grab.status === 'downloading' || grab.status === 'sent' ? 0 : 1)
  return grabs
    .filter((grab) => isDownloadPhase(grab) && now - (watchedAt.get(grab.id) ?? 0) >= WATCH_RENEW_MS)
    .sort((a, b) => slow(b) - slow(a))
    .slice(0, MAX_WATCHED)
}

function stateOf(transfers: Transfer[]): TransferState {
  if (transfers.some((t) => t.state === 'active')) return 'active'
  if (transfers.some((t) => t.state === 'waiting')) return 'waiting'
  if (transfers.some((t) => t.state === 'stuck')) return 'stuck'
  return 'failed'
}

/**
 * Le suivi d'un titre en une seule etape : tant qu'une release se telecharge, le titre en est au
 * telechargement (celles qui attendent leur import comptent pour entieres, la barre ne recule
 * pas) ; ensuite a l'import. Un echec ne l'emporte que s'il ne reste rien d'autre.
 */
export function summariseTransfers(transfers: Transfer[]): TransferSummary | null {
  if (transfers.length === 0) return null
  const live = transfers.filter((t) => t.state !== 'failed')
  const pool = live.length > 0 ? live : transfers
  const downloading = pool.filter((t) => t.step === 'download')

  if (downloading.length > 0) {
    let total = 0
    let done = 0
    for (const t of pool) {
      const size = Math.max(t.download.size, 1)
      total += size
      done += size * (t.download.progress / 100)
    }
    return { step: 'download', state: stateOf(downloading), progress: percent(done / total), count: pool.length }
  }

  let bytes = 0
  let bytesDone = 0
  for (const t of pool) {
    const size = Math.max(t.import?.bytes || t.download.size, 1)
    bytes += size
    bytesDone += Math.min(t.import?.bytesDone ?? 0, size)
  }
  return { step: 'import', state: stateOf(pool), progress: percent(bytesDone / bytes), count: pool.length }
}
