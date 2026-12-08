/**
 * Tests de l'ordre envoye avec une demande et du format de l'API : npx tsx lib/episode-order/plan.test.ts
 * Contrat : docs/player-integration/v1/examples/availability.json et request_create.json.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { planOrder, SONARR_GROUP_ERROR } from './plan'
import { AIRED_ORDER, chooseDefaultOrder, toApiEpisodeOrder, type TmdbEpisodeGroupDetail } from './rule'

const BLUE_BOX = '6ac230bc8528f5c94746ac93'
const examples = join(__dirname, '..', '..', '..', 'docs', 'player-integration', 'v1', 'examples')
const example = (name: string) => JSON.parse(readFileSync(join(examples, name), 'utf8'))

function main() {
  const tests: Array<[string, () => void]> = [
    ['regle par defaut, premiere demande : le groupe part et il est retenu (default)', () => {
      assert.deepEqual(planOrder('default', BLUE_BOX), { episodeGroupId: BLUE_BOX, remember: { groupId: BLUE_BOX, source: 'default' } })
    }],
    ['regle par defaut, ordre de diffusion : "" part et il est retenu', () => {
      assert.deepEqual(planOrder('default', ''), { episodeGroupId: '', remember: { groupId: '', source: 'default' } })
    }],
    ['ordre deja retenu ou lu chez sorraa : il part, rien de neuf a retenir', () => {
      assert.deepEqual(planOrder('stored', BLUE_BOX), { episodeGroupId: BLUE_BOX })
      assert.deepEqual(planOrder('manager', ''), { episodeGroupId: '' })
    }],
    ['ordre donne, le meme que celui de la serie : rien ne change de source', () => {
      assert.deepEqual(planOrder('manager', BLUE_BOX, BLUE_BOX), { episodeGroupId: BLUE_BOX })
      assert.deepEqual(planOrder('default', BLUE_BOX, BLUE_BOX), { episodeGroupId: BLUE_BOX, remember: { groupId: BLUE_BOX, source: 'default' } })
    }],
    ['ordre donne, autre que celui de la serie : choix de l\'utilisateur (user)', () => {
      assert.deepEqual(planOrder('manager', BLUE_BOX, ''), { episodeGroupId: '', remember: { groupId: '', source: 'user' } })
      assert.deepEqual(planOrder('default', '', BLUE_BOX), { episodeGroupId: BLUE_BOX, remember: { groupId: BLUE_BOX, source: 'user' } })
    }],
    ['TMDB muet et rien de retenu : rien n\'est envoye ; un ordre donne part quand meme', () => {
      assert.deepEqual(planOrder('none', ''), {})
      assert.deepEqual(planOrder('none', '', BLUE_BOX), { episodeGroupId: BLUE_BOX, remember: { groupId: BLUE_BOX, source: 'user' } })
    }],
    ['Sonarr : diffusion seulement, un groupe est refuse', () => {
      assert.deepEqual(planOrder('arr', ''), {})
      assert.deepEqual(planOrder('arr', '', ''), {})
      assert.deepEqual(planOrder('arr', '', BLUE_BOX), { error: SONARR_GROUP_ERROR })
    }],
    ['contrat : episodeOrder de Blue Box = availability.json', () => {
      const f = JSON.parse(readFileSync(join(__dirname, 'fixtures', '207347.json'), 'utf8')) as {
        details: { seasons: [] }; episodeGroups: { results: [] }; groups: Record<string, TmdbEpisodeGroupDetail>
      }
      const order = chooseDefaultOrder(f.details.seasons, f.episodeGroups.results, new Map(Object.entries(f.groups)))
      assert.deepEqual(toApiEpisodeOrder(order), example('availability.json').episodeOrder)
    }],
    ['contrat : ordre de diffusion = { groupId: "", name: null, seasons: [] }', () => {
      assert.deepEqual(toApiEpisodeOrder(AIRED_ORDER), { groupId: '', name: null, seasons: [] })
    }],
    ['contrat : request_create.json porte le groupe de Blue Box', () => {
      assert.equal(example('request_create.json').episodeGroupId, BLUE_BOX)
    }],
  ]
  for (const [name, run] of tests) {
    run()
    console.log(`ok - ${name}`)
  }
}

main()
