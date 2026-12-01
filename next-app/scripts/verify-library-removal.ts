/**
 * Verification du corps de POST /library/removals (lib/integrations/library-removal.ts) : une
 * suppression en depend, un parametre douteux ne doit rien supprimer.
 *
 *   npx tsx scripts/verify-library-removal.ts
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseLibraryRemoval } from '@/lib/integrations/library-removal'

assert.deepEqual(parseLibraryRemoval({ tmdbId: 603, mediaType: 'movie' }), { tmdbId: 603, mediaType: 'movie' })
assert.deepEqual(parseLibraryRemoval({ tmdbId: '603', mediaType: 'movie', season: null }), { tmdbId: 603, mediaType: 'movie' })
assert.deepEqual(parseLibraryRemoval({ tmdbId: 1399, mediaType: 'tv', season: 2 }), { tmdbId: 1399, mediaType: 'tv', season: 2 })
// La saison 0 (episodes speciaux) est une saison, pas une absence de saison.
assert.deepEqual(parseLibraryRemoval({ tmdbId: 1399, mediaType: 'tv', season: 0 }), { tmdbId: 1399, mediaType: 'tv', season: 0 })

for (const body of [
  null, undefined, 'x', 3, [], {},
  { tmdbId: 0, mediaType: 'movie' }, { tmdbId: -1, mediaType: 'movie' }, { tmdbId: 1.5, mediaType: 'movie' },
  { tmdbId: 603 }, { tmdbId: 603, mediaType: 'show' },
  // Une saison illisible ne doit jamais devenir « la serie entiere ».
  { tmdbId: 1399, mediaType: 'tv', season: 'deux' }, { tmdbId: 1399, mediaType: 'tv', season: -1 },
  { tmdbId: 1399, mediaType: 'tv', season: 1.5 }, { tmdbId: 603, mediaType: 'movie', season: 1 },
]) assert.equal(parseLibraryRemoval(body), null, JSON.stringify(body))

// Garder le suivi ne touche pas au gestionnaire, et l'arreter lui fait effacer les fichiers.
const route = (path: string) => readFileSync(join(__dirname, '../app/api/integrations/player/v1/library/removals', path), 'utf8')
assert.match(route('requests/route.ts'), /forgetMedia\(\{ \.\.\.removal, deleteFiles: false, skipManager: true \}\)/)
assert.match(route('route.ts'), /forgetMedia\(\{ \.\.\.removal, deleteFiles: true \}\)/)
for (const path of ['route.ts', 'requests/route.ts']) assert.match(route(path), /cannot\('delete_media', 'Stats'\)/)

// Le refus du gestionnaire garde son explication derriere un proxy, qui remplace le corps d'un 502.
assert.match(route('route.ts'), /apiError\(424, e\.message, e\.timedOut \? 'manager_timeout' : 'manager_failed'\)/)

// Onyx ne propose la case que si le ping l'annonce.
const ping = JSON.parse(readFileSync(join(__dirname, '../../docs/player-integration/v1/examples/ping.json'), 'utf8'))
assert.ok(ping.features.includes('library-removals') && ping.features.includes('removal-keep-tracking'))
assert.equal(typeof ping.user.can.deleteMedia, 'boolean')

console.log('verify-library-removal : OK')
