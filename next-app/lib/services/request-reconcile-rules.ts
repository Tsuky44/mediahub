/**
 * Le rapprochement des demandes : la decision seule, sans base ni reseau (verifiee par
 * scripts/verify-request-reconcile.ts). Les effets sont dans request-reconcile.ts.
 *
 * Deux regles priment sur tout le reste. Une panne n'est jamais une absence : ce qui n'est pas dit
 * explicitement vaut « on ne sait pas », et on ne fait rien. Et une erreur doit toujours pencher du
 * cote ou rien ne se supprime et ou rien ne se retelecharge.
 */

export type MediaType = 'movie' | 'tv'

const MINUTE = 60_000
const HOUR = 60 * MINUTE

/** Les garde-fous chiffres. */
export const LIMITS = {
  /** Une observation se confirme sur ce nombre de passes... */
  passes: 3,
  /** ... et sur cette duree au moins. */
  confirmMs: 30 * MINUTE,
  /** Deux passes plus proches que cela comptent pour une (redemarrages en rafale). */
  minSpacingMs: 5 * MINUTE,
  /** Au-dela de ce trou entre deux passes, la confirmation repart de zero. */
  maxGapMs: 2 * HOUR,
  /** Une passe qui voudrait supprimer davantage ne supprime rien (reglage `request_reconcile_max_deletions`). */
  maxDeletions: 10,
  /** De meme au-dela de cette part des demandes arrivees, avec un plancher pour les petites bases. */
  maxShare: 0.2,
  minShareCount: 3,
  /** Titres que le gestionnaire ne connait pas, tous : a partir d'ici on croit sa base vide. */
  emptyManagerFrom: 5,
  /** Titres renvoyes par passe. */
  resendsPerPass: 2,
  /** Demandes passees disponibles par passe. */
  availablePerPass: 20,
  /** Essais de renvoi d'une demande, et attente apres chaque echec. */
  maxAttempts: 4,
  backoffMs: [HOUR, 6 * HOUR, 24 * HOUR],
} as const

export interface ReconcileRow {
  id: number
  mediaType: MediaType
  tmdbId: number
  title: string
  status: number
  /** Saisons de la ligne (serie) ; vide pour un film ou quand la ligne n'en dit aucune. */
  seasons: number[]
  userId: number | null
  requesterName: string | null
  requestedAt: number
}

export interface ManagerSeason {
  number: number
  held: number
  state: string
  /** `undefined` : sorraa ne l'a pas dit, ce qui ne vaut pas « non ». */
  monitored: boolean | undefined
}

export interface ManagerTitle {
  absent: boolean
  seasons: ManagerSeason[]
}

export interface OnyxHoldings {
  /** Fichiers par film demande. */
  movies: Map<number, number>
  /** Episodes par saison de chaque serie demandee. */
  shows: Map<number, Map<number, number>>
  unidentified: { movies: string[]; shows: string[] }
}

export interface World {
  now: number
  /** Types de media confies a sorraa. Radarr et Sonarr sont laisses de cote (voir `classify`). */
  managed: Record<MediaType, boolean>
  /** Ce que sorraa dit de chaque titre demande, par `titleKey`. */
  manager: Map<string, ManagerTitle>
  /** null : Onyx n'est pas relie. Relie mais muet, la passe n'arrive pas jusqu'ici. */
  onyx: OnyxHoldings | null
  /** Demandes (id) dont MediaHub garde un indice d'arrivee ou de retrait, et lequel. */
  evidence: Map<number, string>
  /** Plafond de suppressions regle par l'administrateur ; null : les valeurs par defaut. */
  maxDeletions: number | null
}

export type PendingKind = 'gone' | 'never' | 'present'

export interface RowMemory {
  /** Vue detenue (sorraa ou Onyx) : la preuve d'arrivee que le statut seul ne donne pas. */
  seen?: number
  /**
   * Une autre demande du meme titre etait arrivee. Retenu, parce que cette autre demande disparait :
   * sans cela, supprimer une serie faisait repartir, une demi-heure plus tard, sa saison jamais venue.
   */
  sibling?: number
  /** Observation en cours de confirmation. */
  pending?: { kind: PendingKind; since: number; passes: number; last: number }
  tries?: { count: number; next: number }
  /** Plus de renvoi automatique pour cette demande, et pourquoi. */
  done?: 'resent' | 'existing' | 'refused' | 'gave_up'
}

export interface ReconcileState {
  version: 1
  rows: Record<string, RowMemory>
  /** Depuis quand le plafond bloque les suppressions. */
  blockedSince?: number
}

export const emptyState = (): ReconcileState => ({ version: 1, rows: {} })

export const titleKey = (mediaType: MediaType, tmdbId: number) => `${mediaType}:${tmdbId}`

/** Statuts de media_requests : 2 approuvee, 3 en cours, 4 partielle, 5 disponible. 1 et 6 ne se touchent jamais. */
const PARTIAL = 4
const AVAILABLE = 5
const isWaiting = (status: number) => status === 2 || status === 3
const isArrived = (status: number) => status === PARTIAL || status === AVAILABLE
export const isConcerned = (status: number) => isWaiting(status) || isArrived(status)

// --- lire les reponses sans rien supposer ---------------------------------------------------

export class UnreadableAnswer extends Error {}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0

const MANAGER_STATES = new Set(['absent', 'pending', 'processing', 'partial', 'available'])

/** La reponse de sorraa a un lot : une entree par titre, dans l'ordre, chacune entiere. Sinon rien. */
export function parseManagerBatch(raw: unknown, asked: Array<{ mediaType: MediaType; tmdbId: number }>): Map<string, ManagerTitle> {
  if (!Array.isArray(raw) || raw.length !== asked.length) throw new UnreadableAnswer('sorraa : nombre de titres inattendu')
  const out = new Map<string, ManagerTitle>()
  asked.forEach((ask, i) => {
    const item: unknown = raw[i]
    const ref = isRecord(item) ? item.ref : undefined
    const kind = ask.mediaType === 'tv' ? 'series' : 'movie'
    if (!isRecord(item) || !isRecord(ref) || ref.kind !== kind || ref.tmdbId !== ask.tmdbId) {
      throw new UnreadableAnswer('sorraa : titre rendu different du titre demande')
    }
    if (typeof item.inLibrary !== 'boolean' || typeof item.state !== 'string' || !MANAGER_STATES.has(item.state)) {
      throw new UnreadableAnswer('sorraa : etat illisible')
    }
    if (item.inLibrary === (item.state === 'absent')) throw new UnreadableAnswer('sorraa : etat contradictoire')
    if (!item.inLibrary) {
      out.set(titleKey(ask.mediaType, ask.tmdbId), { absent: true, seasons: [] })
      return
    }
    if (!Array.isArray(item.seasons)) throw new UnreadableAnswer('sorraa : saisons absentes')
    const seasons = item.seasons.map((s: unknown): ManagerSeason => {
      if (!isRecord(s) || !isCount(s.number) || !isCount(s.episodesHeld) || typeof s.state !== 'string') {
        throw new UnreadableAnswer('sorraa : saison illisible')
      }
      return { number: s.number, held: s.episodesHeld, state: s.state, monitored: typeof s.monitored === 'boolean' ? s.monitored : undefined }
    })
    out.set(titleKey(ask.mediaType, ask.tmdbId), { absent: false, seasons })
  })
  return out
}

/** La reponse d'Onyx (contract/mediahub/onyx_integration_holdings.json) : chaque titre demande y est, une fois. */
export function parseHoldings(raw: unknown, asked: { movies: number[]; shows: number[] }): OnyxHoldings {
  const bad = (what: string): never => { throw new UnreadableAnswer(`Onyx : ${what}`) }
  if (!isRecord(raw) || !Array.isArray(raw.movies) || !Array.isArray(raw.shows)) return bad('reponse illisible')
  const movies = new Map<number, number>()
  for (const m of raw.movies as unknown[]) {
    if (!isRecord(m) || !isCount(m.tmdb_id) || !isCount(m.files) || movies.has(m.tmdb_id)) return bad('film illisible')
    movies.set(m.tmdb_id, m.files)
  }
  const shows = new Map<number, Map<number, number>>()
  for (const s of raw.shows as unknown[]) {
    if (!isRecord(s) || !isCount(s.tmdb_id) || !Array.isArray(s.seasons) || shows.has(s.tmdb_id)) return bad('serie illisible')
    const seasons = new Map<number, number>()
    for (const season of s.seasons as unknown[]) {
      if (!isRecord(season) || !isCount(season.season_number) || !isCount(season.episodes)) return bad('saison illisible')
      seasons.set(season.season_number, season.episodes)
    }
    shows.set(s.tmdb_id, seasons)
  }
  const same = (got: Map<number, unknown>, want: number[]) => got.size === want.length && want.every((id) => got.has(id))
  if (!same(movies, asked.movies) || !same(shows, asked.shows)) return bad('titres rendus differents des titres demandes')

  const names = (v: unknown): v is string[] => Array.isArray(v) && v.every((t) => typeof t === 'string')
  const unidentified = raw.unidentified
  if (!isRecord(unidentified) || !names(unidentified.movies) || !names(unidentified.shows)) return bad('titres non identifies illisibles')
  const totals = raw.totals
  if (!isRecord(totals) || !isCount(totals.movies) || !isCount(totals.episodes)) return bad('totaux illisibles')
  // Une bibliotheque vide n'est pas une bibliotheque ou rien de ce qu'on cherche ne se trouve.
  if (totals.movies + totals.episodes === 0) return bad('bibliotheque vide')
  return { movies, shows, unidentified: { movies: unidentified.movies, shows: unidentified.shows } }
}

// --- ce que chacun dit d'une demande ----------------------------------------------------------

/** `unfollowed` : connu, rien de detenu, et plus suivi, explicitement. `unknown` : on ne peut pas conclure. */
type ManagerView = 'absent' | 'held' | 'partial' | 'followed' | 'unfollowed' | 'unknown'
type OnyxView = 'unlinked' | 'held' | 'none' | 'unknown'

function seasonView(season: ManagerSeason | undefined): ManagerView {
  if (!season) return 'unknown'
  if (season.held > 0) return season.state === 'available' ? 'held' : 'partial'
  if (season.state !== 'pending') return 'followed' // un telechargement est en route
  if (season.monitored === undefined) return 'unknown'
  return season.monitored ? 'followed' : 'unfollowed'
}

function managerView(row: ReconcileRow, title: ManagerTitle): ManagerView {
  if (title.absent) return 'absent'
  // Un film est la saison 0 d'un episode.
  const wanted = row.mediaType === 'movie' ? [0] : row.seasons
  if (wanted.length === 0) return 'unknown'
  const views = wanted.map((n) => seasonView(title.seasons.find((s) => s.number === n)))
  const some = (v: ManagerView) => views.includes(v)
  if (views.every((v) => v === 'held')) return 'held'
  if (some('held') || some('partial')) return 'partial'
  if (some('followed')) return 'followed'
  return views.every((v) => v === 'unfollowed') ? 'unfollowed' : 'unknown'
}

const normalise = (title: string) => title.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')

/** Un fichier qu'Onyx n'a pas identifie pourrait etre ce titre : on compare large, quitte a s'abstenir. */
export function couldBe(title: string, unidentified: string[]): boolean {
  const wanted = normalise(title)
  if (!wanted) return true
  return unidentified.some((other) => {
    const name = normalise(other)
    return name !== '' && (name.includes(wanted) || wanted.includes(name))
  })
}

function onyxView(row: ReconcileRow, onyx: OnyxHoldings | null): OnyxView {
  if (!onyx) return 'unlinked'
  if (row.mediaType === 'movie') {
    const files = onyx.movies.get(row.tmdbId)
    if (files === undefined) return 'unknown'
    if (files > 0) return 'held'
    return couldBe(row.title, onyx.unidentified.movies) ? 'unknown' : 'none'
  }
  const seasons = onyx.shows.get(row.tmdbId)
  if (!seasons) return 'unknown'
  const heldEpisodes = [...seasons.entries()].filter(([, episodes]) => episodes > 0).map(([n]) => n)
  if (heldEpisodes.length === 0) return couldBe(row.title, onyx.unidentified.shows) ? 'unknown' : 'none'
  if (row.seasons.length === 0 || row.seasons.some((n) => heldEpisodes.includes(n))) return 'held'
  // Onyx range en saison 0 un episode dont il n'a pas lu la saison : c'est peut-etre celle-la.
  return heldEpisodes.includes(0) ? 'unknown' : 'none'
}

export type Verdict =
  | { kind: 'present'; target: number; source: 'sorraa' | 'onyx' }
  | { kind: 'gone' }
  | { kind: 'never' }
  /** On n'y touche pas, et pourquoi (compte dans le journal). */
  | { kind: 'keep'; why: string; held?: boolean }

/**
 * Ce que vaut une demande a cet instant. `siblingArrived` : une autre demande du meme titre est
 * arrivee un jour.
 *
 * Radarr et Sonarr sont laisses de cote : leur lecture (`getArrAvailability`) rend `unknown` aussi
 * bien pour un titre absent que pour un service muet, une cle refusee ou un identifiant TVDB
 * introuvable. L'absence ne s'y etablit pas.
 */
export function classify(row: ReconcileRow, world: World, memory: RowMemory, siblingArrived: boolean): Verdict {
  const keep = (why: string): Verdict => ({ kind: 'keep', why })
  if (!isConcerned(row.status)) return keep('en attente ou refusée')
  if (!world.managed[row.mediaType]) return keep('gestionnaire Radarr/Sonarr')
  const title = world.manager.get(titleKey(row.mediaType, row.tmdbId))
  if (!title) return keep('sorraa n’a pas répondu pour ce titre')

  const manager = managerView(row, title)
  const onyx = onyxView(row, world.onyx)
  const present = (target: number, source: 'sorraa' | 'onyx'): Verdict =>
    target > row.status ? { kind: 'present', target, source } : { kind: 'keep', why: 'présente', held: true }

  if (manager === 'held') return present(AVAILABLE, 'sorraa')
  if (manager === 'partial') return present(PARTIAL, 'sorraa')
  if (manager === 'followed') return keep('suivie par sorraa')
  // Onyx ne dit pas combien d'episodes compte la saison : il ne peut affirmer qu'une arrivee partielle.
  if (onyx === 'held') return present(row.mediaType === 'movie' ? AVAILABLE : PARTIAL, 'onyx')
  if (manager === 'unknown') return keep('sorraa ne permet pas de conclure')
  if (onyx === 'unknown') return keep('Onyx ne permet pas de conclure')

  if (isArrived(row.status)) {
    if (onyx === 'unlinked') return keep('arrivée, mais Onyx n’est pas relié')
    // Le statut d'une serie est pose pour le titre entier par la liste des demandes et par la
    // synchronisation (`fetchUserRequests`, `MediaSyncService`) : la saison 5 jamais arrivee passe
    // « partielle » parce que la saison 1 est la. Saison par saison, il faut l'avoir vue.
    if (manager === 'unfollowed' && row.mediaType === 'tv' && !memory.seen) return keep('saison jamais vue arrivée')
    return { kind: 'gone' }
  }

  if (manager === 'unfollowed') return keep('connue de sorraa, plus suivie')
  if (memory.done) return keep(memory.done === 'resent' ? 'déjà renvoyée' : 'renvoi abandonné')
  if (memory.seen) return keep('déjà vue arrivée')
  const evidence = world.evidence.get(row.id)
  if (evidence) return keep(`indice d’arrivée ou de retrait : ${evidence}`)
  if (siblingArrived) return keep('le titre est déjà arrivé pour une autre demande')
  if (row.mediaType === 'tv' && row.seasons.length === 0) return keep('série sans saison précisée')
  return { kind: 'never' }
}

// --- la passe entiere -------------------------------------------------------------------------

export interface ResendCall {
  requester: { userId: number | null; name: string | null }
  rows: ReconcileRow[]
  seasons: number[]
}

/** Un titre a renvoyer : un appel par demandeur, dont les saisons partent ensemble. */
export interface ResendTitle {
  mediaType: MediaType
  tmdbId: number
  title: string
  seasons: number[]
  calls: ResendCall[]
}

export interface Plan {
  state: ReconcileState
  available: Array<{ row: ReconcileRow; target: number; source: 'sorraa' | 'onyx' }>
  remove: ReconcileRow[]
  resend: ResendTitle[]
  /** Pourquoi la passe ne supprime rien (plafond), ou ne fait rien du tout (base vide). */
  blocked: { why: 'too_many' | 'empty_manager'; count: number; limit: number; rows: ReconcileRow[] } | null
  /** Demandes laissees telles quelles, par raison. */
  kept: Record<string, number>
  /** Demandes observees comme parties ou jamais arrivees, encore en confirmation. */
  confirming: { gone: number; never: number; present: number }
}

/** Ajoute une observation a la confirmation en cours ; elle repart de zero si elle change ou s'interrompt. */
export function observe(previous: RowMemory['pending'], kind: PendingKind, now: number): NonNullable<RowMemory['pending']> {
  const fresh = { kind, since: now, passes: 1, last: now }
  if (!previous || previous.kind !== kind) return fresh
  const gap = now - previous.last
  if (gap < 0 || gap > LIMITS.maxGapMs) return fresh
  if (gap < LIMITS.minSpacingMs) return previous
  return { ...previous, passes: previous.passes + 1, last: now }
}

export const isConfirmed = (pending: RowMemory['pending'], now: number) =>
  !!pending && pending.passes >= LIMITS.passes && now - pending.since >= LIMITS.confirmMs

/** Combien une passe peut supprimer : le plafond regle, sinon dix et un cinquieme des demandes arrivees. */
export function deletionLimit(arrivedCount: number, setting: number | null): number {
  if (setting !== null) return setting
  return Math.min(LIMITS.maxDeletions, Math.max(LIMITS.minShareCount, Math.floor(arrivedCount * LIMITS.maxShare)))
}

export function decide(rows: ReconcileRow[], world: World, previous: ReconcileState): Plan {
  const plan: Plan = {
    state: { version: 1, rows: {}, ...(previous.blockedSince !== undefined ? { blockedSince: previous.blockedSince } : {}) },
    available: [], remove: [], resend: [], blocked: null, kept: {}, confirming: { gone: 0, never: 0, present: 0 },
  }
  // La memoire d'une demande disparue part avec elle.
  for (const row of rows) {
    const memory = previous.rows[row.id]
    if (memory) plan.state.rows[row.id] = { ...memory }
  }

  const asked = [...world.manager.values()]
  if (asked.length >= LIMITS.emptyManagerFrom && asked.every((t) => t.absent)) {
    for (const memory of Object.values(plan.state.rows)) delete memory.pending
    plan.blocked = { why: 'empty_manager', count: asked.length, limit: 0, rows: [] }
    return plan
  }

  const arrivedTitles = new Set(rows.filter((r) => isArrived(r.status) || previous.rows[r.id]?.seen).map((r) => titleKey(r.mediaType, r.tmdbId)))
  const gone: ReconcileRow[] = []
  const never: ReconcileRow[] = []
  const present: Plan['available'] = []
  const memoryOf = (row: ReconcileRow) => (plan.state.rows[row.id] ??= {})

  for (const row of rows) {
    if (isWaiting(row.status) && arrivedTitles.has(titleKey(row.mediaType, row.tmdbId))) memoryOf(row).sibling ??= world.now
    const memory = plan.state.rows[row.id] ?? {}
    const verdict = classify(row, world, memory, memory.sibling !== undefined)
    if (verdict.kind === 'keep') {
      plan.kept[verdict.why] = (plan.kept[verdict.why] ?? 0) + 1
      if (verdict.held) memoryOf(row).seen ??= world.now
      if (plan.state.rows[row.id]) delete plan.state.rows[row.id].pending
      continue
    }
    const kept = memoryOf(row)
    if (verdict.kind === 'present') kept.seen ??= world.now
    kept.pending = observe(kept.pending, verdict.kind, world.now)
    if (verdict.kind === 'gone') gone.push(row)
    else if (verdict.kind === 'never') never.push(row)
    else present.push({ row, target: verdict.target, source: verdict.source })
  }

  const confirmed = (row: ReconcileRow) => isConfirmed(plan.state.rows[row.id]?.pending, world.now)
  const oldestFirst = (a: ReconcileRow, b: ReconcileRow) => a.requestedAt - b.requestedAt || a.id - b.id

  // Le plafond se juge sur tout ce qui semble parti, pas sur ce qui est confirme : une base videe ne
  // doit pas passer par petits paquets. Et une passe bloquee remet les confirmations a zero, pour
  // qu'un disque remonte aux trois quarts ne laisse pas le dernier quart deja confirme.
  const limit = deletionLimit(rows.filter((r) => isArrived(r.status) && world.managed[r.mediaType]).length, world.maxDeletions)
  if (gone.length > limit) {
    for (const row of gone) delete plan.state.rows[row.id].pending
    plan.blocked = { why: 'too_many', count: gone.length, limit, rows: gone.slice().sort(oldestFirst) }
    plan.state.blockedSince ??= world.now
  } else {
    delete plan.state.blockedSince
    plan.remove = gone.filter(confirmed).sort(oldestFirst)
  }

  plan.available = present.filter((p) => confirmed(p.row)).sort((a, b) => oldestFirst(a.row, b.row)).slice(0, LIMITS.availablePerPass)
  plan.resend = resendTitles(never, plan.state, world.now, confirmed, oldestFirst)
  plan.confirming = {
    gone: plan.blocked ? 0 : gone.length - plan.remove.length,
    never: never.filter((r) => !confirmed(r)).length,
    present: present.filter((p) => !confirmed(p.row)).length,
  }
  return plan
}

/**
 * Les titres a renvoyer a cette passe. Un titre part entier : des que sorraa connait la serie, une
 * saison restee en arriere y est « connue, plus suivie » et ne serait plus jamais renvoyee.
 */
function resendTitles(
  never: ReconcileRow[],
  state: ReconcileState,
  now: number,
  confirmed: (row: ReconcileRow) => boolean,
  oldestFirst: (a: ReconcileRow, b: ReconcileRow) => number,
): ResendTitle[] {
  const byTitle = new Map<string, ReconcileRow[]>()
  for (const row of never) {
    const key = titleKey(row.mediaType, row.tmdbId)
    byTitle.set(key, [...(byTitle.get(key) ?? []), row])
  }
  const attempts = (rows: ReconcileRow[]) => Math.max(0, ...rows.map((r) => state.rows[r.id]?.tries?.count ?? 0))
  const due = [...byTitle.values()].filter((rows) => rows.every((r) => confirmed(r) && (state.rows[r.id]?.tries?.next ?? 0) <= now))
  for (const rows of due) rows.sort(oldestFirst)
  // Les titres jamais essayes passent avant ceux qui echouent : un titre refuse ne bouche pas la file.
  due.sort((a, b) => attempts(a) - attempts(b) || oldestFirst(a[0], b[0]))

  return due.slice(0, LIMITS.resendsPerPass).map((rows) => {
    const calls = new Map<string, ResendCall>()
    for (const row of rows) {
      const who = row.userId !== null ? `id:${row.userId}` : `name:${row.requesterName ?? ''}`
      const call = calls.get(who) ?? { requester: { userId: row.userId, name: row.requesterName }, rows: [], seasons: [] }
      call.rows.push(row)
      call.seasons = sortedSet([...call.seasons, ...row.seasons])
      calls.set(who, call)
    }
    return {
      mediaType: rows[0].mediaType,
      tmdbId: rows[0].tmdbId,
      title: rows[0].title,
      seasons: sortedSet(rows.flatMap((r) => r.seasons)),
      calls: [...calls.values()],
    }
  })
}

const sortedSet = (values: number[]) => [...new Set(values)].sort((a, b) => a - b)

// --- ce qu'un renvoi laisse en memoire --------------------------------------------------------

/**
 * Compte un essai AVANT l'appel : si le processus meurt pendant, l'essai a eu lieu. Le dernier
 * essai ferme la demande, quoi qu'il en soit de la reponse.
 */
export function noteAttempt(state: ReconcileState, rowIds: number[], now: number): void {
  for (const id of rowIds) {
    const memory = (state.rows[id] ??= {})
    const count = (memory.tries?.count ?? 0) + 1
    const wait = LIMITS.backoffMs[Math.min(count, LIMITS.backoffMs.length) - 1]
    memory.tries = { count, next: now + wait }
    if (count >= LIMITS.maxAttempts) memory.done = 'gave_up'
  }
}

/** La reponse ferme la demande : renvoyee, deja demandee (200, sorraa n'a rien relance) ou refusee. */
export function noteOutcome(state: ReconcileState, rowIds: number[], outcome: NonNullable<RowMemory['done']>): void {
  for (const id of rowIds) {
    const memory = (state.rows[id] ??= {})
    memory.done = outcome
    delete memory.pending
  }
}

/** Un refus dit pourquoi et ne changera pas tout seul ; le reste (panne, 5xx, 503) se retente. */
export const isRefusal = (status: number) => status >= 400 && status < 500 && status !== 408 && status !== 429

/**
 * Les saisons a renvoyer existent-elles toutes chez TMDB ? Renvoyer une saison que sorraa ne connait
 * pas ajoute la serie entiere, suivie sur toutes ses saisons, avant de refuser la demande : il faut
 * en etre sur avant l'appel. Une liste illisible vaut non.
 */
export function seasonsExist(wanted: number[], known: unknown): boolean {
  if (wanted.length === 0 || !Array.isArray(known)) return false
  const numbers = new Set(known.map((s: unknown) => (isRecord(s) ? s.season_number : undefined)))
  return wanted.every((n) => numbers.has(n))
}
