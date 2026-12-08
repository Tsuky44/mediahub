/**
 * Tests des saisons de la fiche : npx tsx "app/dashboard/media/[id]/_utils/ordered-seasons.test.ts"
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { seasonsOfOrder } from './ordered-seasons'
import type { TmdbEpisodeGroupDetail } from '@/lib/episode-order/rule'
import type { Season } from '../_types/season'

const fixture = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', '..', '..', 'lib', 'episode-order', 'fixtures', '207347.json'), 'utf8')) as {
  details: { seasons: Array<Omit<Season, 'id' | 'overview'>> }
  groups: Record<string, TmdbEpisodeGroupDetail>
}
const aired: Season[] = fixture.details.seasons.map((s, i) => ({ ...s, id: i + 1, overview: '' }))

function main() {
  const tests: Array<[string, () => void]> = [
    ['Blue Box : Saison 1, 25 episodes ; Saison 2, 12 episodes', () => {
      const seasons = seasonsOfOrder(aired, fixture.groups['6ac230bc8528f5c94746ac93'])
      assert.deepEqual(seasons.map((s) => [s.name, s.season_number, s.episode_count, s.group_id]), [
        ['Saison 1', 1, 25, '6ac230bc8528f5c94746ac93'],
        ['Saison 2', 2, 12, '6ac230bc8528f5c94746ac93'],
      ])
      assert.equal(seasons[1].poster_path, aired[0].poster_path)
    }],
    ['ordre de diffusion : les saisons de TMDB telles quelles', () => {
      assert.equal(seasonsOfOrder(aired), aired)
    }],
  ]
  for (const [name, run] of tests) {
    run()
    console.log(`ok - ${name}`)
  }
}

main()
