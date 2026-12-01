/**
 * Verification des affiches manquantes des demandes (lib/services/poster-filler.ts) : ce qui est
 * affichable, ce qui se relit chez TMDB, et ce qui s'ecrit dans les lignes.
 *
 *   npx tsx scripts/verify-posters.ts
 *
 * Ni base de MediaHub ni reseau : TMDB est une fonction, la table vit en memoire dans le SQLite de
 * Node (node:sqlite, Node 22.5 ou plus), a travers les vraies requetes de drizzle.
 */
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { drizzle } from 'drizzle-orm/sqlite-proxy'
import { mediaRequests } from '@/lib/db/schema'
import { createPosterFiller, posterColumns, rowsWithoutPoster, usablePosterPath, type PosterTitle } from '@/lib/services/poster-filler'

async function main() {
  // --- ce qui est affichable -----------------------------------------------------------------
  assert.equal(usablePosterPath('/got.jpg'), '/got.jpg')
  assert.equal(usablePosterPath(' /got.jpg '), '/got.jpg')
  // Une adresse TMDB complete se ramene a son chemin : Onyx la prefixait une seconde fois.
  assert.equal(usablePosterPath('https://image.tmdb.org/t/p/w500/got.jpg'), '/got.jpg')
  assert.equal(usablePosterPath('http://image.tmdb.org/t/p/original/got.png?x=1'), '/got.png')
  assert.equal(usablePosterPath('https://artworks.thetvdb.com/banners/got.jpg'), 'https://artworks.thetvdb.com/banners/got.jpg')
  // Radarr et Sonarr commencent par « / » comme TMDB, mais rien ne repond a cette adresse.
  for (const dead of ['/MediaCover/12/poster.jpg?lastWrite=1', '/api/v3/mediacover/12/poster.jpg', 'http://radarr:7878/MediaCover/12/poster.jpg', 'null', 'undefined', '', '  ', null, undefined, 12]) {
    assert.equal(usablePosterPath(dead), null, String(dead))
  }

  // --- le complement ne fait pas attendre, et n'appelle qu'une fois ---------------------------
  const tick = () => new Promise((resolve) => setImmediate(resolve))
  const settle = async (filler: { idle(): boolean }) => { for (let i = 0; i < 500 && !filler.idle(); i++) await tick() }
  const movie = (tmdbId: number): PosterTitle => ({ mediaType: 'movie', tmdbId })

  let calls: string[] = []
  let running = 0
  let most = 0
  const saved: string[] = []
  const filler = createPosterFiller({
    concurrency: 3,
    maxQueued: 50,
    lookup: async ({ mediaType, tmdbId }) => {
      calls.push(`${mediaType}:${tmdbId}`)
      most = Math.max(most, ++running)
      await tick()
      running--
      return tmdbId === 404 ? null : `/${mediaType}-${tmdbId}.jpg`
    },
    save: async ({ mediaType, tmdbId }, poster) => { saved.push(`${mediaType}:${tmdbId}=${poster}`) },
  })
  // Quarante cartes lues par quatre sondages d'affilee, dont huit saisons du meme titre.
  for (let poll = 0; poll < 4; poll++) {
    for (let id = 1; id <= 32; id++) assert.equal(filler.request(movie(id)), null)
    for (let season = 1; season <= 8; season++) assert.equal(filler.request({ mediaType: 'tv', tmdbId: 7 }), null)
  }
  await settle(filler)
  assert.equal(calls.length, 33, 'un appel par titre')
  assert.equal(new Set(calls).size, 33)
  assert.ok(most <= 3, `au plus trois appels en meme temps, vu ${most}`)
  assert.equal(filler.request(movie(5)), '/movie-5.jpg')
  // Un film et une serie portent le meme numero sans se confondre.
  assert.equal(filler.request({ mediaType: 'tv', tmdbId: 7 }), '/tv-7.jpg')
  assert.equal(filler.request(movie(7)), '/movie-7.jpg')
  assert.equal(saved.length, 33)

  // Un titre sans affiche chez TMDB ne se redemande pas a chaque sondage.
  calls = []
  for (let poll = 0; poll < 20; poll++) { filler.request(movie(404)); await settle(filler) }
  assert.deepEqual(calls, ['movie:404'])

  // La file est bornee : le reste se redemande a la lecture suivante.
  calls = []
  const small = createPosterFiller({ concurrency: 1, maxQueued: 2, lookup: async (t) => { calls.push(String(t.tmdbId)); await tick(); return '/x.jpg' }, save: async () => {} })
  for (let id = 1; id <= 10; id++) small.request(movie(id))
  await settle(small)
  assert.deepEqual(calls, ['1', '2', '3'])
  small.request(movie(9))
  await settle(small)
  assert.equal(small.request(movie(9)), '/x.jpg')

  // TMDB en panne : l'echec se dit, la liste tient, et le titre attend son delai.
  const errors: unknown[] = []
  let failures = 0
  const broken = createPosterFiller({ retryMs: 30, lookup: async () => { failures++; throw new Error('TMDB muet') }, save: async () => {}, onError: (_title, e) => errors.push(e) })
  for (let poll = 0; poll < 10; poll++) { assert.equal(broken.request(movie(1)), null); await settle(broken) }
  assert.equal(failures, 1)
  assert.equal(errors.length, 1)
  await new Promise((resolve) => setTimeout(resolve, 60))
  broken.request(movie(1))
  await settle(broken)
  assert.equal(failures, 2, 'redemande une fois le delai passe')

  // Base verrouillee : l'affiche trouvee se montre quand meme.
  const locked = createPosterFiller({ lookup: async () => '/ok.jpg', save: async () => { throw new Error('SQLITE_BUSY') }, onError: () => {} })
  locked.request(movie(1))
  await settle(locked)
  assert.equal(locked.request(movie(1)), '/ok.jpg')

  // --- ce qui s'ecrit dans les lignes --------------------------------------------------------
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec('CREATE TABLE media_requests (id INTEGER PRIMARY KEY, media_type TEXT, tmdb_id TEXT, metadata TEXT, updated_at INTEGER)')
  const insert = sqlite.prepare('INSERT INTO media_requests VALUES (?, ?, ?, ?, 1111)')
  insert.run(1, 'tv', '1399', '{"seasons":[1]}')
  insert.run(2, 'tv', '1399', '{"posterPath":null,"seasons":[2]}')
  insert.run(3, 'tv', '1399', '{"posterPath":"/choisie.jpg","seasons":[3]}')
  insert.run(4, 'tv', '1399', '{"posterPath":"/MediaCover/9/poster.jpg","seasons":[4]}')
  insert.run(5, 'tv', '1399', null)
  insert.run(6, 'tv', '1399', 'pas du json')
  insert.run(7, 'movie', '1399', '{}')
  insert.run(8, 'tv', '1400', '{}')
  insert.run(9, 'tv', '1399', '{"posterPath":"undefined","seasons":[9]}')
  const db = drizzle(async (query, params) => {
    sqlite.prepare(query).run(...(params as string[]))
    return { rows: [] }
  })
  await db.update(mediaRequests).set(posterColumns('/got.jpg')).where(rowsWithoutPoster('tv', '1399'))
  const rows = sqlite.prepare('SELECT * FROM media_requests ORDER BY id').all() as Array<{ id: number; metadata: string | null; updated_at: number }>
  const meta = (id: number) => rows[id - 1].metadata
  assert.deepEqual(JSON.parse(meta(1)!), { seasons: [1], posterPath: '/got.jpg' })
  assert.deepEqual(JSON.parse(meta(2)!), { seasons: [2], posterPath: '/got.jpg' })
  assert.deepEqual(JSON.parse(meta(4)!), { seasons: [4], posterPath: '/got.jpg' })
  assert.deepEqual(JSON.parse(meta(5)!), { posterPath: '/got.jpg' })
  assert.deepEqual(JSON.parse(meta(9)!), { seasons: [9], posterPath: '/got.jpg' })
  // Les saisons gardent la forme que cherche createMediaRequest pour reperer un doublon.
  assert.ok(meta(1)!.includes('"seasons":[1]'))
  // Une affiche deja la, un texte illisible, un autre type et un autre titre ne bougent pas.
  assert.equal(meta(3), '{"posterPath":"/choisie.jpg","seasons":[3]}')
  assert.equal(meta(6), 'pas du json')
  assert.equal(meta(7), '{}')
  assert.equal(meta(8), '{}')
  // L'heure de mise a jour reste : Onyx y lit quand la demande a ete servie.
  for (const row of rows) assert.equal(row.updated_at, 1111, `updated_at de la ligne ${row.id}`)

  console.log('verify-posters : OK')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
