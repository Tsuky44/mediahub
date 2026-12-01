/**
 * Verification de ce que l'API joueur dit d'un titre demande que le gestionnaire ne suit pas
 * (lib/integrations/requested-availability.ts).
 *
 *   npx tsx scripts/verify-requested.ts
 *
 * Aucune base ni reseau : les lignes de media_requests et les disponibilites sont ecrites ici.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readsRequestState, requestWaitingMessage, requestedKey, summariseRequested, withRequested, type RequestedRow } from '@/lib/integrations/requested-availability'
import type { MediaAvailability } from '@/lib/services/media-status'

const example = (name: string) => JSON.parse(readFileSync(join(__dirname, '../../docs/player-integration/v1/examples', name), 'utf8'))
const row = (over: Partial<RequestedRow>): RequestedRow => ({ tmdbId: '7', mediaType: 'movie', status: 2, metadata: null, ...over })
const seasonRow = (season: number, status = 2) => row({ mediaType: 'tv', status, metadata: JSON.stringify({ posterPath: '/x.jpg', seasons: [season] }) })
const requestedOf = (rows: RequestedRow[], key = 'movie:7') => summariseRequested(rows).get(key)
const UNKNOWN: MediaAvailability = { status: 'unknown', available: false }

// --- le film Closer : demande du temps de Radarr, inconnue de sorraa -------------------------
const closer = withRequested(UNKNOWN, requestedOf([row({})]))
assert.equal(closer.status, 'pending')
assert.equal(closer.requestState, 'not_sent')
assert.equal(closer.waiting?.message, example('availability_not_sent.json').waiting.message)
// La carte de « Mes demandes » dit la meme raison que la fiche, en cours (3) comme approuvee (2).
for (const status of [2, 3]) {
  assert.equal(requestWaitingMessage({ status, mediaType: 'movie', seasons: [] }, UNKNOWN), closer.waiting?.message)
}
assert.equal(example('requests_list_not_sent.json').requests[0].waiting.message, closer.waiting?.message)
// Absent, `nextAttemptAt` voudrait dire « attend sa sortie ».
assert.equal(example('requests_list_not_sent.json').requests[0].waiting.nextAttemptAt, null)

// --- ce qui ne change pas ---------------------------------------------------------------------
// Personne ne l'a demande : le titre reste demandable, l'objet passe tel quel.
assert.equal(withRequested(UNKNOWN, undefined), UNKNOWN)
// Ce que le gestionnaire suit garde son statut et sa raison.
const followed: MediaAvailability = { status: 'processing', available: false, waiting: { message: 'Aucune release' } }
assert.deepEqual(withRequested(followed, requestedOf([row({})])), followed)
assert.equal(requestWaitingMessage({ status: 2, mediaType: 'movie', seasons: [] }, followed), null)
// Refusee (6), ou servie (4, 5) puis disparue du gestionnaire : elle se redemande.
for (const status of [4, 5, 6]) {
  assert.equal(requestedOf([row({ status })]), undefined)
  assert.equal(requestWaitingMessage({ status, mediaType: 'movie', seasons: [] }, UNKNOWN), null)
}
// Pas eu le temps de lire la disponibilite : on n'affirme rien.
assert.equal(requestWaitingMessage({ status: 2, mediaType: 'movie', seasons: [] }, null), null)

// --- un film et une serie de meme identifiant ne se confondent pas -----------------------------
const shared = summariseRequested([row({ mediaType: 'tv', metadata: '{"seasons":[1]}' })])
assert.equal(shared.get(requestedKey('movie', 7)), undefined)
assert.deepEqual([...shared.get(requestedKey('tv', 7))!.seasons.keys()], [1])

// --- le gestionnaire ne repond pas : on ne dit pas que la demande n'est pas partie -------------
const silent = withRequested({ ...UNKNOWN, unreachable: true }, requestedOf([row({})]))
assert.equal(silent.status, 'pending')
assert.equal(silent.requestState, 'unconfirmed')
assert.match(silent.waiting!.message, /ne répond pas/)
assert.equal(requestWaitingMessage({ status: 3, mediaType: 'movie', seasons: [] }, { ...UNKNOWN, unreachable: true }), silent.waiting?.message)

// --- une demande qui attend une decision ---------------------------------------------------------
const undecided = withRequested(UNKNOWN, requestedOf([row({ status: 1 })]))
assert.equal(undecided.requestState, 'awaiting_approval')
// Sa carte le dit deja par son statut.
assert.equal(requestWaitingMessage({ status: 1, mediaType: 'movie', seasons: [] }, UNKNOWN), null)
// Deux demandes du meme titre : la plus avancee l'emporte.
assert.equal(withRequested(UNKNOWN, requestedOf([row({ status: 1 }), row({ status: 2 })])).requestState, 'not_sent')

// --- une serie, saison par saison ------------------------------------------------------------------
const season = (seasonNumber: number, status: MediaAvailability['status']) => ({ seasonNumber, status, available: false, totalEpisodes: 10 })
// sorraa connait la serie sans la suivre, la saison 2 est demandee : la 1 reste demandable.
const show = withRequested({ ...UNKNOWN, seasons: [season(1, 'unknown')] }, requestedOf([seasonRow(2)], 'tv:7'))
assert.equal(show.status, 'pending')
const wire = (s: (typeof show.seasons & object)[number]) => ({
  seasonNumber: s.seasonNumber, status: s.status, available: s.available, totalEpisodes: s.totalEpisodes ?? null, requestState: s.requestState ?? null,
})
// L'exemple du contrat est ce que le code produit.
assert.deepEqual(show.seasons!.map(wire), example('availability_not_sent.json').seasons)
assert.equal(show.requestState, example('availability_not_sent.json').requestState)

// Une partie de la serie est suivie : seule la saison jamais partie change, le titre garde son statut.
const half: MediaAvailability = { status: 'partial', available: true, seasons: [season(1, 'available'), season(2, 'unknown'), season(3, 'unknown')] }
const halfRequested = withRequested(half, requestedOf([seasonRow(1), seasonRow(2)], 'tv:7'))
assert.equal(halfRequested.status, 'partial')
assert.equal(halfRequested.requestState, undefined)
assert.equal(halfRequested.waiting, undefined)
assert.deepEqual(halfRequested.seasons!.map((s) => [s.status, s.requestState]), [['available', undefined], ['pending', 'not_sent'], ['unknown', undefined]])
// sorraa dit « disponible » d'une serie dont il a tout ce qu'il suit : la saison jamais partie y manque.
const complete: MediaAvailability = { status: 'available', available: true, seasons: [season(1, 'available'), season(2, 'unknown')] }
assert.equal(withRequested(complete, requestedOf([seasonRow(2)], 'tv:7')).status, 'partial')
assert.equal(withRequested(complete, requestedOf([seasonRow(1)], 'tv:7')).status, 'available')
// L'original, garde en cache 60 s, n'a pas bouge.
assert.equal(half.seasons![1].status, 'unknown')
// Chaque ligne ne parle que de sa saison.
assert.equal(requestWaitingMessage({ status: 2, mediaType: 'tv', seasons: [1] }, half), null)
assert.equal(requestWaitingMessage({ status: 2, mediaType: 'tv', seasons: [2] }, half), closer.waiting?.message)
// Une ligne sans saison (import Jellyseerr) ne vaut que pour le titre : on ne devine pas ses saisons.
const whole = withRequested({ ...UNKNOWN, seasons: [season(1, 'unknown')] }, requestedOf([row({ mediaType: 'tv', metadata: '{"jellyseerrId":3}' })], 'tv:7'))
assert.equal(whole.status, 'pending')
assert.equal(whole.seasons![0].status, 'unknown')
// Des metadonnees illisibles ne font rien tomber.
assert.equal(requestedOf([row({ mediaType: 'tv', metadata: '{' })], 'tv:7')?.seasons.size, 0)
assert.equal(requestedOf([row({ mediaType: 'tv', metadata: 'null' })], 'tv:7')?.seasons.size, 0)

// --- la route en lot lit les demandes une fois, pas une fois par carte ----------------------------
const batch = readFileSync(join(__dirname, '../app/api/integrations/player/v1/availability/route.ts'), 'utf8')
assert.equal(batch.match(/requestedFor\(/g)?.length, 1)
assert.ok(batch.indexOf('requestedFor(request, valid)') < batch.indexOf('valid.map('), 'lue avant la boucle')

// --- un Onyx d'avant requestState garde les statuts d'avant ------------------------------------------
// Il prendrait « en attente » pour le statut du gestionnaire et retirerait « Lire » d'un titre possede.
assert.equal(readsRequestState(null), false)
assert.equal(readsRequestState(''), false)
assert.equal(readsRequestState('autre, request-states'), false)
assert.equal(readsRequestState('autre, request-state'), true)

console.log('verify-requested : OK')
