/**
 * Tests du relais sorraa -> Onyx : npx tsx lib/integrations/sorraa-onyx.test.ts
 * Formats attendus : project playeur/contract/mediahub/event_media_renamed.json (ADR 0038 de sorraa).
 */
import assert from 'node:assert/strict'
import {
  onyxImportedFromImport,
  onyxImportedFromRename,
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
    ['renamed : media.imported avec previousPaths, comme event_media_renamed.json', async () => {
      const payload: SorraaWebhookPayload = {
        ...base, event: 'renamed', media: { ...blueBox, episodeGroupId: GROUP },
        unit: { id: 30, kind: 'episode', season: 2, episode: 5 },
        path: 'Blue Box/Season 02/Blue Box - S02E05 - Le 26 août WEB-DL-1080p.mkv',
        previousPath: 'Blue Box/Season 01/Blue Box - S01E30 - Le 26 août WEB-DL-1080p.mkv',
      }
      const path = await resolveSorraaPath(9, payload.absolutePath, payload.path, resolver)
      const previous = await resolveSorraaPath(9, payload.previousAbsolutePath, payload.previousPath, resolver)
      assert.deepEqual(onyxImportedFromRename(payload, path, previous), {
        tmdbId: 207347,
        mediaType: 'tv',
        seasons: [2],
        settled: true,
        episodeGroupId: GROUP,
        paths: ['/series/Blue Box/Season 02/Blue Box - S02E05 - Le 26 août WEB-DL-1080p.mkv'],
        previousPaths: ['/series/Blue Box/Season 01/Blue Box - S01E30 - Le 26 août WEB-DL-1080p.mkv'],
      })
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
    ['renamed sans ancien chemin : pas de previousPaths', () => {
      const data = onyxImportedFromRename({ ...base, event: 'renamed', media: blueBox }, '/series/x.mkv', undefined)
      assert.ok(!('previousPaths' in data) && !('episodeGroupId' in data) && !('seasons' in data))
      assert.equal(data.settled, true)
    }],
  ]
  for (const [name, run] of tests) {
    await run()
    console.log(`ok - ${name}`)
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
