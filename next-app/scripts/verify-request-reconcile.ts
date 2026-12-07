/**
 * Verification du rapprochement des demandes (lib/services/request-reconcile-rules.ts) : ce qui se
 * supprime, ce qui se renvoie, et surtout ce qui ne bouge pas.
 *
 *   npx tsx scripts/verify-request-reconcile.ts
 *
 * Aucune base ni reseau : les demandes et les reponses de sorraa et d'Onyx sont ecrites ici.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  classify, couldBe, decide, deletionLimit, emptyState, isConfirmed, isRefusal, LIMITS, noteAttempt, noteOutcome, observe, parseHoldings, parseManagerBatch, seasonsExist, titleKey,
  type ManagerSeason, type ManagerTitle, type MediaType, type OnyxHoldings, type ReconcileRow, type ReconcileState, type World,
} from '@/lib/services/request-reconcile-rules'

const MIN = 60_000
const START = Date.parse('2026-12-01T10:00:00Z')

const row = (over: Partial<ReconcileRow>): ReconcileRow => ({
  id: 1, mediaType: 'movie', tmdbId: 2148, title: 'Closer', status: 2, seasons: [], userId: 7, requesterName: 'lea', requestedAt: Date.parse('2026-05-10T00:00:00Z'), ...over,
})
const season = (number: number, over: Partial<ManagerSeason> = {}): ManagerSeason => ({ number, held: 0, state: 'pending', monitored: true, ...over })
const ABSENT: ManagerTitle = { absent: true, seasons: [] }
const known = (...seasons: ManagerSeason[]): ManagerTitle => ({ absent: false, seasons })
const onyxOf = (over: Partial<OnyxHoldings> = {}): OnyxHoldings => ({
  movies: new Map([[2148, 0]]), shows: new Map([[1399, new Map()]]), unidentified: { movies: [], shows: [] }, ...over,
})
const world = (titles: Record<string, ManagerTitle>, over: Partial<World> = {}): World => ({
  now: START, managed: { movie: true, tv: true }, manager: new Map(Object.entries(titles)), onyx: onyxOf(), evidence: new Map(), maxDeletions: null, ...over,
})
const verdict = (r: ReconcileRow, w: World, memory = {}, sibling = false) => classify(r, w, memory, sibling)
const why = (r: ReconcileRow, w: World, memory = {}, sibling = false) => {
  const v = verdict(r, w, memory, sibling)
  assert.equal(v.kind, 'keep', `attendu « on n'y touche pas », obtenu ${JSON.stringify(v)}`)
  return v.kind === 'keep' ? v.why : ''
}
const closerAbsent = { 'movie:2148': ABSENT }

// --- le cas de la demande : « Closer », demande en mai, jamais arrive -------------------------
assert.equal(verdict(row({}), world(closerAbsent)).kind, 'never')
assert.equal(verdict(row({ status: 3 }), world(closerAbsent)).kind, 'never')
// Arrive un jour, supprime depuis.
assert.equal(verdict(row({ status: 5 }), world(closerAbsent)).kind, 'gone')
assert.equal(verdict(row({ status: 4 }), world(closerAbsent)).kind, 'gone')
// Connu de sorraa, rien de detenu et plus suivi, explicitement.
assert.equal(verdict(row({ status: 5 }), world({ 'movie:2148': known(season(0, { monitored: false })) })).kind, 'gone')

// --- jamais touchees : en attente d'approbation, refusees -------------------------------------
for (const status of [1, 6, 0, 7]) assert.equal(why(row({ status }), world(closerAbsent)), 'en attente ou refusée')

// --- Radarr/Sonarr : l'absence ne s'y etablit pas ---------------------------------------------
for (const status of [2, 5]) {
  assert.equal(why(row({ status }), world(closerAbsent, { managed: { movie: false, tv: true } })), 'gestionnaire Radarr/Sonarr')
}

// --- une panne n'est jamais une absence -------------------------------------------------------
for (const status of [2, 3, 4, 5]) {
  assert.equal(why(row({ status }), world({})), 'sorraa n’a pas répondu pour ce titre')
  // Saison inconnue de sorraa, ou dont il ne dit pas si elle est suivie : on ne conclut pas.
  assert.equal(why(row({ status }), world({ 'movie:2148': known() })), 'sorraa ne permet pas de conclure')
  assert.equal(why(row({ status }), world({ 'movie:2148': known(season(0, { monitored: undefined })) })), 'sorraa ne permet pas de conclure')
  // Onyx relie qui ne repond pas pour ce titre.
  assert.equal(why(row({ status }), world(closerAbsent, { onyx: onyxOf({ movies: new Map() }) })), 'Onyx ne permet pas de conclure')
}

// --- encore suivie : on n'y touche pas --------------------------------------------------------
for (const status of [2, 3, 4, 5]) {
  assert.equal(why(row({ status }), world({ 'movie:2148': known(season(0)) })), 'suivie par sorraa')
  // Plus suivie mais un telechargement est en route.
  assert.equal(why(row({ status }), world({ 'movie:2148': known(season(0, { monitored: false, state: 'processing' })) })), 'suivie par sorraa')
}
// Connue, plus suivie, jamais arrivee : un renvoi repondrait 200 sans rien relancer.
assert.equal(why(row({}), world({ 'movie:2148': known(season(0, { monitored: false })) })), 'connue de sorraa, plus suivie')

// --- Onyx a son mot ---------------------------------------------------------------------------
// Arrive du temps de Radarr : lisible dans Onyx, inconnu de sorraa.
const inOnyx = onyxOf({ movies: new Map([[2148, 1]]) })
assert.deepEqual(verdict(row({}), world(closerAbsent, { onyx: inOnyx })), { kind: 'present', target: 5, source: 'onyx' })
assert.deepEqual(verdict(row({ status: 5 }), world(closerAbsent, { onyx: inOnyx })), { kind: 'keep', why: 'présente', held: true })
// Onyx non relie : rien ne se supprime ; une demande jamais arrivee se renvoie quand meme.
assert.equal(why(row({ status: 5 }), world(closerAbsent, { onyx: null })), 'arrivée, mais Onyx n’est pas relié')
assert.equal(verdict(row({}), world(closerAbsent, { onyx: null })).kind, 'never')
// Un fichier qu'Onyx n'a pas identifie pourrait etre ce film.
for (const status of [2, 5]) {
  assert.equal(why(row({ status }), world(closerAbsent, { onyx: onyxOf({ unidentified: { movies: ['closer (2004)'], shows: [] } }) })), 'Onyx ne permet pas de conclure')
}
assert.equal(couldBe('Amélie', ['AMELIE.2001']), true)
assert.equal(couldBe('Closer', ['Vacances 2019', '']), false)
assert.equal(couldBe('', ['x']), true) // sans titre, on ne peut rien exclure
assert.equal(couldBe('???', []), true)

// --- les indices d'une arrivee passee arretent le renvoi --------------------------------------
assert.match(why(row({}), world(closerAbsent, { evidence: new Map([[1, 'lecture']]) })), /indice/)
assert.match(why(row({ status: 3 }), world(closerAbsent, { evidence: new Map([[1, 'suppression']]) })), /indice/)
assert.equal(why(row({}), world(closerAbsent), { seen: START }), 'déjà vue arrivée')
assert.equal(why(row({}), world(closerAbsent), {}, true), 'le titre est déjà arrivé pour une autre demande')
for (const done of ['resent', 'existing', 'refused', 'gave_up'] as const) {
  assert.match(why(row({}), world(closerAbsent), { done }), /renvoy|renvoi/)
}
// Ils n'empechent pas une suppression : elle repose sur le statut, pas sur eux.
assert.equal(verdict(row({ status: 5 }), world(closerAbsent), { done: 'resent' }).kind, 'gone')

// --- les series, saison par saison ------------------------------------------------------------
const got = (over: Partial<ReconcileRow>) => row({ mediaType: 'tv', tmdbId: 1399, title: 'Trône', seasons: [1], ...over })
const show = (...seasons: ManagerSeason[]) => ({ 'tv:1399': known(...seasons) })
assert.equal(verdict(got({}), world({ 'tv:1399': ABSENT })).kind, 'never')
assert.equal(why(got({ seasons: [] }), world({ 'tv:1399': ABSENT })), 'série sans saison précisée')
assert.equal(verdict(got({ status: 5 }), world({ 'tv:1399': ABSENT })).kind, 'gone')
// Une saison retiree : il faut l'avoir vue arrivee, le statut d'une serie est pose pour le titre entier.
const s1Gone = show(season(1, { monitored: false }), season(2, { held: 10, state: 'available' }))
assert.equal(why(got({ status: 5 }), world(s1Gone)), 'saison jamais vue arrivée')
assert.equal(verdict(got({ status: 5 }), world(s1Gone), { seen: START }).kind, 'gone')
assert.equal(why(got({ status: 5, seasons: [3] }), world(s1Gone), { seen: START }), 'sorraa ne permet pas de conclure')
// Une ligne de deux saisons dont une est la ne part pas.
assert.equal(why(got({ status: 4, seasons: [1, 2] }), world(s1Gone), { seen: START }), 'présente')
assert.deepEqual(verdict(got({ seasons: [1, 2] }), world(s1Gone)), { kind: 'present', target: 4, source: 'sorraa' })
assert.deepEqual(verdict(got({ seasons: [2] }), world(s1Gone)), { kind: 'present', target: 5, source: 'sorraa' })
// Onyx : la saison y est, une autre y est, ou un episode sans saison lue.
const shows = (entries: Array<[number, number]>) => onyxOf({ shows: new Map([[1399, new Map(entries)]]) })
const gone1399 = { 'tv:1399': ABSENT }
assert.deepEqual(verdict(got({}), world(gone1399, { onyx: shows([[1, 3]]) })), { kind: 'present', target: 4, source: 'onyx' })
assert.equal(why(got({ status: 5 }), world(gone1399, { onyx: shows([[1, 3]]) })), 'présente' )
assert.equal(verdict(got({ status: 5 }), world(gone1399, { onyx: shows([[2, 3]]) })).kind, 'gone')
assert.equal(why(got({ status: 5 }), world(gone1399, { onyx: shows([[0, 3], [2, 1]]) })), 'Onyx ne permet pas de conclure')
assert.equal(why(got({ status: 5, seasons: [] }), world(gone1399, { onyx: shows([[2, 3]]) })), 'présente')
assert.equal(verdict(got({ status: 5 }), world(gone1399, { onyx: shows([[1, 0]]) })).kind, 'gone')
assert.equal(why(got({ status: 5 }), world(gone1399, { onyx: onyxOf({ unidentified: { movies: [], shows: ['Trone saison 1'] } }) })), 'Onyx ne permet pas de conclure')

// --- la confirmation dans la duree ------------------------------------------------------------
let pending = observe(undefined, 'gone', START)
assert.deepEqual(pending, { kind: 'gone', since: START, passes: 1, last: START })
pending = observe(pending, 'gone', START + MIN) // deux passes en rafale n'en font qu'une
assert.equal(pending.passes, 1)
pending = observe(pending, 'gone', START + 10 * MIN)
assert.equal(pending.passes, 2)
assert.equal(observe(pending, 'never', START + 20 * MIN).passes, 1) // l'observation change
assert.equal(observe(pending, 'gone', START + 10 * MIN + LIMITS.maxGapMs + 1).passes, 1) // trop d'attente
assert.equal(observe(pending, 'gone', START).passes, 1) // l'horloge recule
// Le temps ne suffit pas sans les passes : deux observations a quarante minutes d'ecart n'en font pas trois.
const spaced = observe(observe(undefined, 'gone', START), 'gone', START + 40 * MIN)
assert.equal(isConfirmed(spaced, START + 40 * MIN), false)
assert.equal(isConfirmed(observe(spaced, 'gone', START + 50 * MIN), START + 50 * MIN), true)
assert.equal(isConfirmed(undefined, START), false)

/** Enchaine des passes de dix minutes ; `at` dit ce que le monde est a chacune. */
const run = (rows: ReconcileRow[], passes: number, at: (pass: number) => World, state: ReconcileState = emptyState(), from = 0) => {
  let plan = decide(rows, at(from), state)
  for (let i = from + 1; i < from + passes; i++) plan = decide(rows, at(i), plan.state)
  return plan
}
const every10 = (titles: Record<string, ManagerTitle>, over: Partial<World> = {}) => (pass: number) => world(titles, { ...over, now: START + pass * 10 * MIN })
/** Un titre connu de sorraa, pour que sa base ne paraisse pas vide. */
const ANCHOR = { 'movie:603': known(season(0)) }

const deleted = [row({ status: 5 })]
for (const passes of [1, 2, 3]) assert.equal(run(deleted, passes, every10(closerAbsent)).remove.length, 0, `${passes} passes ne suffisent pas`)
assert.deepEqual(run(deleted, 4, every10(closerAbsent)).remove.map((r) => r.id), [1])
// Revenue entre-temps : la confirmation repart de zero.
const flapping = (pass: number) => world(pass === 2 ? { 'movie:2148': known(season(0, { held: 1, state: 'available' })) } : closerAbsent, { now: START + pass * 10 * MIN })
assert.equal(run(deleted, 5, flapping).remove.length, 0)
assert.equal(run(deleted, 7, flapping).remove.length, 1)

// --- le plafond -------------------------------------------------------------------------------
assert.equal(deletionLimit(5, null), 3)
assert.equal(deletionLimit(40, null), 8)
assert.equal(deletionLimit(500, null), 10)
assert.equal(deletionLimit(500, 60), 60)
assert.equal(deletionLimit(500, 0), 0)
const films = (n: number, status: number) => Array.from({ length: n }, (_, i) => row({ id: i + 1, tmdbId: 1000 + i, title: `Film numéro ${i}x`, status, requestedAt: i }))
const worldOf = (rows: ReconcileRow[], goneIds: Set<number>, over: Partial<World> = {}) => (pass: number) => world(
  { ...ANCHOR, ...Object.fromEntries(rows.map((r) => [titleKey(r.mediaType, r.tmdbId), goneIds.has(r.id) ? ABSENT : known(season(0, { held: 1, state: 'available' }))])) },
  { onyx: onyxOf({ movies: new Map(rows.map((r) => [r.tmdbId, goneIds.has(r.id) ? 0 : 1])) }), now: START + pass * 10 * MIN, ...over },
)
const ids = (from: number, to: number) => new Set(Array.from({ length: to - from + 1 }, (_, i) => from + i))
const hundred = films(100, 5)
assert.equal(run(hundred, 4, worldOf(hundred, ids(1, 10))).remove.length, 10)
const unmounted = run(hundred, 8, worldOf(hundred, ids(1, 11)))
assert.deepEqual([unmounted.remove.length, unmounted.blocked?.why, unmounted.blocked?.count, unmounted.blocked?.limit], [0, 'too_many', 11, 10])
assert.equal(unmounted.state.blockedSince, START)
// Le disque remonte aux trois quarts : le reste ne part pas d'un coup, il se confirme a nouveau.
const back = worldOf(hundred, ids(1, 4))
assert.equal(run(hundred, 1, back, unmounted.state, 8).remove.length, 0)
assert.equal(run(hundred, 3, back, unmounted.state, 8).remove.length, 0)
const settled = run(hundred, 4, back, unmounted.state, 8)
assert.equal(settled.remove.length, 4)
assert.equal(settled.state.blockedSince, undefined)
// Le plafond regle par l'administrateur, et le plafond a zero.
assert.equal(run(hundred, 4, worldOf(hundred, ids(1, 11), { maxDeletions: 20 })).remove.length, 11)
assert.equal(run(hundred, 4, worldOf(hundred, ids(1, 1), { maxDeletions: 0 })).remove.length, 0)
// Une part notable d'une petite base.
const ten = films(10, 5)
assert.equal(run(ten, 4, worldOf(ten, ids(1, 3))).remove.length, 3)
assert.equal(run(ten, 4, worldOf(ten, ids(1, 4))).blocked?.why, 'too_many')
// Le plafond n'arrete pas un renvoi : il ne detruit rien.
const mixed = [...hundred, row({ id: 500 })]
const mixedWorld = (pass: number) => {
  const w = worldOf(hundred, ids(1, 30))(pass)
  w.manager.set('movie:2148', ABSENT)
  w.onyx!.movies.set(2148, 0)
  return w
}
const mixedPlan = run(mixed, 4, mixedWorld)
assert.deepEqual([mixedPlan.remove.length, mixedPlan.resend.length], [0, 1])

// --- la base de sorraa videe : rien, ni suppression ni renvoi ---------------------------------
const wiped = [...films(6, 5), ...films(6, 2).map((r) => ({ ...r, id: r.id + 50, tmdbId: r.tmdbId + 50 }))]
const wipedWorld = (pass: number) => world(Object.fromEntries(wiped.map((r) => [titleKey('movie', r.tmdbId), ABSENT])), {
  onyx: onyxOf({ movies: new Map(wiped.map((r) => [r.tmdbId, 0])) }), now: START + pass * 10 * MIN, maxDeletions: 1000,
})
const wipedPlan = run(wiped, 10, wipedWorld)
assert.deepEqual([wipedPlan.blocked?.why, wipedPlan.remove.length, wipedPlan.resend.length], ['empty_manager', 0, 0])
assert.ok(Object.values(wipedPlan.state.rows).every((m) => m.pending === undefined))

// --- les renvois : etales, bornes, jamais en boucle -------------------------------------------
const waiting = films(5, 2)
const waitingWorld = worldOf(waiting, ids(1, 5))
const first = run(waiting, 4, waitingWorld)
assert.deepEqual(first.resend.map((t) => t.tmdbId), [1000, 1001], 'deux titres par passe, les plus anciens')
assert.equal(first.remove.length, 0)
noteAttempt(first.state, [1, 2], START + 30 * MIN)
assert.deepEqual(first.state.rows[1].tries, { count: 1, next: START + 90 * MIN })
// Les deux suivants passent pendant que les premiers attendent.
const second = run(waiting, 1, waitingWorld, first.state, 4)
assert.deepEqual(second.resend.map((t) => t.tmdbId), [1002, 1003])
// Un refus ferme, un succes aussi : jamais deux fois.
noteOutcome(second.state, [3], 'resent')
noteOutcome(second.state, [4], 'refused')
const third = run(waiting, 1, waitingWorld, second.state, 5)
assert.deepEqual(third.resend.map((t) => t.tmdbId), [1004])
// Le dernier essai ferme la demande, meme si personne ne repond.
const tired: ReconcileState = { version: 1, rows: { 1: {} } }
const waits: number[] = []
for (let i = 0; i < LIMITS.maxAttempts; i++) {
  noteAttempt(tired, [1], START)
  waits.push((tired.rows[1].tries!.next - START) / (60 * MIN))
}
assert.deepEqual(waits, [1, 6, 24, 24])
assert.equal(tired.rows[1].done, 'gave_up')
for (const status of [400, 404, 409, 422]) assert.equal(isRefusal(status), true)
for (const status of [408, 429, 500, 502, 503]) assert.equal(isRefusal(status), false)

// --- une serie part entiere, un appel par demandeur -------------------------------------------
const serie = [got({ id: 1, seasons: [2] }), got({ id: 2, seasons: [1] }), got({ id: 3, seasons: [3], userId: 8, requesterName: 'max' }), got({ id: 4, seasons: [4], userId: null, requesterName: 'Imported' })]
const serieWorld = every10({ ...ANCHOR, ...gone1399 })
const seriePlan = run(serie, 4, serieWorld)
assert.equal(seriePlan.resend.length, 1)
assert.deepEqual(seriePlan.resend[0].seasons, [1, 2, 3, 4])
assert.deepEqual(seriePlan.resend[0].calls.map((c) => [c.requester.userId, c.seasons, c.rows.map((r) => r.id)]), [[7, [1, 2], [1, 2]], [8, [3], [3]], [null, [4], [4]]])
// Une saison demandee pendant la confirmation : le titre l'attend, aucune ne part seule.
const late = [...serie, got({ id: 5, seasons: [5] })]
assert.equal(decide(late, serieWorld(4), run(serie, 3, serieWorld).state).resend.length, 0)
// Les saisons se verifient toutes chez TMDB.
const tmdb = [{ season_number: 0 }, { season_number: 1 }, { season_number: 2 }]
assert.equal(seasonsExist([1, 2], tmdb), true)
assert.equal(seasonsExist([1, 3], tmdb), false)
for (const unreadable of [undefined, null, {}, 'x']) assert.equal(seasonsExist([1], unreadable), false)
assert.equal(seasonsExist([], tmdb), false)

// --- supprimer une serie ne fait pas repartir sa saison jamais venue --------------------------
const halfShow = [got({ id: 1, status: 5, seasons: [1] }), got({ id: 2, status: 2, seasons: [2] })]
const beforeDeletion = run(halfShow, 4, serieWorld)
assert.deepEqual(beforeDeletion.remove.map((r) => r.id), [1])
assert.equal(beforeDeletion.resend.length, 0)
const afterDeletion = run([halfShow[1]], 6, serieWorld, beforeDeletion.state, 4)
assert.equal(afterDeletion.resend.length, 0)
assert.equal(afterDeletion.state.rows[1], undefined, 'la memoire d’une demande supprimee part avec elle')

// --- la preuve d'arrivee survit au recul du statut --------------------------------------------
// Le fichier disparait de sorraa : le webhook fait redescendre la demande a 2. Puis le titre est
// retire. Sans memoire, ce film supprime aurait ete retelecharge.
const seen = run([row({ status: 5 })], 1, every10({ 'movie:2148': known(season(0, { held: 1, state: 'available' })) }))
assert.equal(seen.state.rows[1].seen, START)
assert.equal(run([row({ status: 2 })], 6, every10(closerAbsent), seen.state, 1).resend.length, 0)

// --- passer disponible, apres confirmation ----------------------------------------------------
const arrived = every10({ 'movie:2148': known(season(0, { held: 1, state: 'available' })) })
assert.equal(run([row({})], 3, arrived).available.length, 0)
assert.deepEqual(run([row({})], 4, arrived).available.map((a) => [a.row.id, a.target, a.source]), [[1, 5, 'sorraa']])
// Jamais a reculons.
assert.equal(why(row({ status: 5 }), world({ 'movie:2148': known(season(0, { held: 1, state: 'pending' })) })), 'présente')

// --- un film et une serie de meme identifiant ne se confondent pas ----------------------------
const twins = world({ 'movie:1399': ABSENT, 'tv:1399': known(season(1)) }, { onyx: onyxOf({ movies: new Map([[1399, 0]]) }) })
assert.equal(verdict(row({ tmdbId: 1399, status: 5 }), twins).kind, 'gone')
assert.equal(why(got({ status: 5 }), twins), 'suivie par sorraa')

// --- les reponses se lisent en entier, ou pas du tout -----------------------------------------
const asked: Array<{ mediaType: MediaType; tmdbId: number }> = [{ mediaType: 'movie', tmdbId: 603 }, { mediaType: 'tv', tmdbId: 1399 }]
const answer = () => [
  { ref: { kind: 'movie', tmdbId: 603 }, inLibrary: false, state: 'absent' },
  { ref: { kind: 'series', tmdbId: 1399 }, inLibrary: true, state: 'partial', monitored: true, seasons: [
    { number: 1, state: 'available', episodesHeld: 10, episodesReleased: 10, episodesTotal: 10, monitored: true },
    { number: 2, state: 'pending', episodesHeld: 0, episodesReleased: 0, episodesTotal: 8 },
  ] },
]
const parsed = parseManagerBatch(answer(), asked)
assert.deepEqual(parsed.get('movie:603'), ABSENT)
assert.deepEqual(parsed.get('tv:1399'), known(season(1, { held: 10, state: 'available' }), season(2, { monitored: undefined })))
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Break = (a: any) => unknown
const breaks: Break[] = [
  () => undefined, () => null, () => ({}), () => [], (a) => a.slice(1), (a) => [...a, a[0]], (a) => [a[1], a[0]], (a) => [null, a[1]],
  (a) => [{ ...a[0], ref: undefined }, a[1]], (a) => [{ ...a[0], inLibrary: undefined }, a[1]], (a) => [{ ...a[0], inLibrary: true }, a[1]],
  (a) => [{ ...a[0], state: 'unknown' }, a[1]], (a) => [{ ...a[0], state: 'pending' }, a[1]], (a) => [{ ...a[0], state: undefined }, a[1]],
  (a) => [a[0], { ...a[1], seasons: undefined }], (a) => [a[0], { ...a[1], seasons: [null] }], (a) => [a[0], { ...a[1], seasons: [{ number: 1, state: 'pending' }] }],
  (a) => [a[0], { ...a[1], state: 'absent' }],
]
breaks.forEach((b, i) => assert.throws(() => parseManagerBatch(b(answer()), asked), `sorraa, alteration ${i}`))

// Le contrat epingle avec Onyx (copie de contract/mediahub/ dans son depot).
const example = (name: string) => JSON.parse(readFileSync(join(process.cwd(), '..', 'docs', 'player-integration', 'v1', 'examples', name), 'utf8'))
const question = example('onyx_integration_holdings_request.json')
const holdings = () => example('onyx_integration_holdings.json')
const read = parseHoldings(holdings(), question)
assert.deepEqual([...read.movies], [[603, 2], [2148, 0]])
assert.deepEqual([...read.shows].map(([id, s]) => [id, [...s]]), [[1399, [[1, 3], [2, 1]]], [66732, []]])
assert.deepEqual(read.unidentified, { movies: ['Vacances 2019'], shows: ['Série sans fiche'] })
const holdingBreaks: Break[] = [
  () => undefined, () => null, () => [], () => ({}), (h) => ({ ...h, movies: undefined }), (h) => ({ ...h, movies: h.movies.slice(1) }),
  (h) => ({ ...h, movies: [...h.movies, h.movies[0]] }), (h) => ({ ...h, movies: [{ tmdb_id: 603 }, h.movies[1]] }), (h) => ({ ...h, movies: [null, h.movies[1]] }),
  (h) => ({ ...h, shows: [h.shows[0]] }), (h) => ({ ...h, shows: [h.shows[0], { tmdb_id: 66732 }] }), (h) => ({ ...h, shows: [h.shows[0], { tmdb_id: 66732, seasons: [{ season_number: 1 }] }] }),
  (h) => ({ ...h, shows: [h.shows[0], { tmdb_id: 1, seasons: [] }] }), (h) => ({ ...h, unidentified: undefined }), (h) => ({ ...h, unidentified: { movies: [], shows: null } }),
  (h) => ({ ...h, unidentified: { movies: [1], shows: [] } }), (h) => ({ ...h, totals: undefined }), (h) => ({ ...h, totals: { movies: 0, episodes: 0 } }),
]
holdingBreaks.forEach((b, i) => assert.throws(() => parseHoldings(b(holdings()), question), `Onyx, alteration ${i}`))

console.log('Rapprochement des demandes : OK')
