/**
 * Tests du relais sorraa -> Onyx : npx tsx lib/integrations/sorraa-onyx.test.ts
 * Formats attendus : project playeur/contract/mediahub/event_media_renamed.json (ADR 0069 de sorraa).
 */
import assert from 'node:assert/strict'
import {
  ONYX_MAX_IMPORT_PATHS,
  onyxImportedFromImport,
  onyxImportedFromRenames,
  resolveRenames,
  resolveSorraaPath,
  type SorraaPathResolver,
  type SorraaWebhookPayload,
} from './sorraa-onyx'

const GROUP = '6ac230bc8528f5c94746ac93'
const blueBox = { id: 9, kind: 'series' as const, tmdbId: 207347, title: 'Blue Box' }
const base = { id: 1, at: '2026-12-07T15:00:00Z' }

// Faux sorraa : dossier racine /series
const resolver: SorraaPathResolver = async (_mediaId, rel) => `/series/${rel}`
const failing: SorraaPathResolver = async () => { throw new Error('sorraa injoignable') }

async function main() {
  const tests: Array<[string, () => Promise<void> | void]> = [
    ['imported avec episodeGroupId : relaye tel quel', () => {
      const payload: SorraaWebhookPayload = {
        ...base, event: 'imported', media: { ...blueBox, episodeGroupId: GROUP },
        unit: { id: 30, kind: 'episode', season: 2, episode: 5 },
        absolutePath: '/series/Blue Box/Season 02/Blue Box - S02E05.mkv',
      }
      assert.deepEqual(onyxImportedFromImport(payload, payload.absolutePath), {
        tmdbId: 207347, mediaType: 'tv', settled: true, episodeGroupId: GROUP,
        paths: ['/series/Blue Box/Season 02/Blue Box - S02E05.mkv'],
      })
    }],
    ['imported avec episodeGroupId vide : ordre de diffusion, la cle est envoyee', () => {
      const payload: SorraaWebhookPayload = { ...base, event: 'upgraded', media: { ...blueBox, episodeGroupId: '' } }
      const data = onyxImportedFromImport(payload, '/series/x.mkv')
      assert.ok('episodeGroupId' in data)
      assert.equal(data.episodeGroupId, '')
    }],
    ['imported sans episodeGroupId (sorraa ancien) : pas de cle', () => {
      const data = onyxImportedFromImport({ ...base, event: 'imported', media: blueBox }, '/series/x.mkv')
      assert.ok(!('episodeGroupId' in data))
      assert.ok(!('previousPaths' in data))
      assert.equal(data.settled, true)
    }],
    ['imported d\'un film : ni groupe ni saisons', () => {
      const data = onyxImportedFromImport(
        { ...base, event: 'imported', media: { id: 2, kind: 'movie', tmdbId: 603, title: 'Matrix' } }, undefined)
      assert.deepEqual(data, { tmdbId: 603, mediaType: 'movie', paths: [], settled: true })
    }],
    ["renamed d'un seul fichier au premier niveau : comme event_media_renamed.json", async () => {
      const payload: SorraaWebhookPayload = {
        ...base, event: 'renamed', media: { ...blueBox, episodeGroupId: GROUP },
        unit: { id: 30, kind: 'episode', season: 2, episode: 5 },
        path: 'Blue Box/Season 02/Blue Box - S02E05 - Le 26 août WEB-DL-1080p.mkv',
        previousPath: 'Blue Box/Season 01/Blue Box - S01E30 - Le 26 août WEB-DL-1080p.mkv',
      }
      assert.deepEqual(onyxImportedFromRenames(payload, await resolveRenames(payload, resolver)), [{
        tmdbId: 207347,
        mediaType: 'tv',
        seasons: [2],
        settled: true,
        episodeGroupId: GROUP,
        paths: ['/series/Blue Box/Season 02/Blue Box - S02E05 - Le 26 août WEB-DL-1080p.mkv'],
        previousPaths: ['/series/Blue Box/Season 01/Blue Box - S01E30 - Le 26 août WEB-DL-1080p.mkv'],
      }])
    }],
    ['renamed de plusieurs fichiers : la liste renames, sans premier niveau', async () => {
      const payload: SorraaWebhookPayload = {
        ...base, event: 'renamed', message: '3 files', media: { ...blueBox, episodeGroupId: GROUP },
        renames: [
          { path: 'Blue Box/Season 01/S01E25.mkv', previousPath: 'Blue Box/Season 1/S01E25.mkv', unit: { id: 25, kind: 'episode', season: 1, episode: 25 } },
          { path: 'Blue Box/Season 02/S02E01.mkv', previousPath: 'Blue Box/Season 01/S01E26.mkv', unit: { id: 26, kind: 'episode', season: 2, episode: 1 } },
          {
            path: 'Blue Box/Season 02/S02E02.mkv', absolutePath: '/mnt/series/Blue Box/Season 02/S02E02.mkv',
            previousPath: 'Blue Box/Season 01/S01E27.mkv', previousAbsolutePath: '/mnt/series/Blue Box/Season 01/S01E27.mkv',
            unit: { id: 27, kind: 'episode', season: 2, episode: 2 },
          },
        ],
      }
      assert.deepEqual(onyxImportedFromRenames(payload, await resolveRenames(payload, resolver)), [{
        tmdbId: 207347,
        mediaType: 'tv',
        seasons: [1, 2],
        settled: true,
        episodeGroupId: GROUP,
        paths: ['/series/Blue Box/Season 01/S01E25.mkv', '/series/Blue Box/Season 02/S02E01.mkv', '/mnt/series/Blue Box/Season 02/S02E02.mkv'],
        previousPaths: ['/series/Blue Box/Season 1/S01E25.mkv', '/series/Blue Box/Season 01/S01E26.mkv', '/mnt/series/Blue Box/Season 01/S01E27.mkv'],
      }])
    }],
    ['renamed de plus de 100 fichiers : un media.imported par tranche de 100', async () => {
      const renames = Array.from({ length: 234 }, (_, i) => ({
        absolutePath: `/series/S/Season 02/E${i}.mkv`,
        previousAbsolutePath: `/series/S/Season 01/E${i}.mkv`,
        unit: { id: i, kind: 'episode', season: i < 150 ? 1 : 2, episode: i },
      }))
      const payload: SorraaWebhookPayload = { ...base, event: 'renamed', media: { ...blueBox, episodeGroupId: '' }, renames }
      const events = onyxImportedFromRenames(payload, await resolveRenames(payload, failing))
      assert.equal(ONYX_MAX_IMPORT_PATHS, 100)
      assert.deepEqual(events.map((e) => e.paths.length), [100, 100, 34])
      assert.deepEqual(events.map((e) => e.previousPaths?.length), [100, 100, 34])
      assert.deepEqual(events.map((e) => e.seasons), [[1], [1, 2], [2]])
      for (const e of events) {
        assert.equal(e.episodeGroupId, '')
        assert.equal(e.settled, true)
        assert.equal(e.tmdbId, 207347)
      }
      assert.deepEqual(events.flatMap((e) => e.paths), renames.map((r) => r.absolutePath))
      assert.deepEqual(events.flatMap((e) => e.previousPaths), renames.map((r) => r.previousAbsolutePath))
    }],
    ['renamed avec chemins absolus : pas de resolution', async () => {
      let called = false
      const spy: SorraaPathResolver = async (_id, rel) => { called = true; return rel }
      assert.equal(await resolveSorraaPath(9, '/abs/new.mkv', 'new.mkv', spy), '/abs/new.mkv')
      assert.equal(await resolveSorraaPath(9, '/abs/old.mkv', 'old.mkv', spy), '/abs/old.mkv')
      assert.equal(called, false)
    }],
    ['resolution en echec : le relatif est transmis', async () => {
      let warned = false
      assert.equal(await resolveSorraaPath(9, undefined, 'a/b.mkv', failing, () => { warned = true }), 'a/b.mkv')
      assert.equal(warned, true)
      assert.equal(await resolveSorraaPath(9, undefined, undefined, resolver), undefined)
    }],
    ["renamed sans renames ni chemin (evenement d'avant la liste) : rien a relayer", async () => {
      const payload: SorraaWebhookPayload = { ...base, event: 'renamed', message: '34 files', media: { ...blueBox, episodeGroupId: GROUP } }
      assert.deepEqual(onyxImportedFromRenames(payload, await resolveRenames(payload, resolver)), [])
    }],
    ['renamed sans ancien chemin ni groupe : ni previousPaths, ni episodeGroupId', async () => {
      const payload: SorraaWebhookPayload = { ...base, event: 'renamed', media: blueBox, absolutePath: '/series/x.mkv' }
      const [data] = onyxImportedFromRenames(payload, await resolveRenames(payload, resolver))
      assert.ok(!('previousPaths' in data) && !('episodeGroupId' in data) && !('seasons' in data))
      assert.deepEqual(data.paths, ['/series/x.mkv'])
      assert.equal(data.settled, true)
    }],
  ]
  for (const [name, run] of tests) {
    await run()
    console.log(`ok - ${name}`)
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
