/**
 * Tests de la regle par defaut du decoupage en saisons : npx tsx lib/episode-order/rule.test.ts
 * Fixtures : reponses TMDB enregistrees le 2026-12-08 (GET /tv/{id}, /tv/{id}/episode_groups et
 * /tv/episode_group/{id} des 12 premiers groupes), reduites aux champs que la regle lit.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  AIRED_ORDER,
  candidateGroups,
  chooseDefaultOrder,
  episodesOfGroupSeason,
  groupFits,
  type TmdbAiredSeason,
  type TmdbEpisodeGroupDetail,
  type TmdbEpisodeGroupSummary,
} from './rule'

interface Fixture {
  details: { id: number; name: string; seasons: TmdbAiredSeason[] }
  episodeGroups: { results: TmdbEpisodeGroupSummary[] }
  groups: Record<string, TmdbEpisodeGroupDetail>
}

const fixture = (tmdbId: number): Fixture =>
  JSON.parse(readFileSync(join(__dirname, 'fixtures', `${tmdbId}.json`), 'utf8'))

const decide = (f: Fixture) =>
  chooseDefaultOrder(f.details.seasons, f.episodeGroups.results, new Map(Object.entries(f.groups)))

const BLUE_BOX_SEASONS = '6ac230bc8528f5c94746ac93'

function main() {
  const tests: Array<[string, () => void]> = [
    ['Blue Box 207347 : groupe « Seasons », 25 + 12', () => {
      assert.deepEqual(decide(fixture(207347)), {
        groupId: BLUE_BOX_SEASONS,
        name: 'Seasons',
        seasons: [{ seasonNumber: 1, episodeCount: 25 }, { seasonNumber: 2, episodeCount: 12 }],
      })
    }],
    ['Spy x Family 120089 : diffusion (aucun groupe « Seasons », Digital ou Production)', () => {
      assert.deepEqual(decide(fixture(120089)), AIRED_ORDER)
    }],
    ['Demon Slayer 85937 : diffusion (5 saisons TMDB, 4 dans le groupe « Seasons »)', () => {
      const f = fixture(85937)
      assert.equal(groupFits(f.details.seasons, f.groups['66c6dcd6cd3639e51ad7ec9f']), false)
      // Le groupe Crunchyroll (Digital) laisse de cote la saison 2 (Mugen Train)
      assert.equal(groupFits(f.details.seasons, f.groups['66168434242f94017dc4cdfb']), false)
      assert.deepEqual(decide(f), AIRED_ORDER)
    }],
    // TMDB range aujourd'hui Solo Leveling en une saison de 25 episodes ; son groupe « Seasons » la
    // coupe comme Crunchyroll (12, puis 13 pour « Arise from the Shadow »).
    ['Solo Leveling 127532 : groupe « Seasons », 12 + 13 (TMDB : une saison de 25)', () => {
      assert.deepEqual(decide(fixture(127532)), {
        groupId: '67786ddbc11ee61dd874bc97',
        name: 'Seasons',
        seasons: [{ seasonNumber: 1, episodeCount: 12 }, { seasonNumber: 2, episodeCount: 13 }],
      })
    }],
    ['candidats : nommes « Seasons » / « Saisons », puis type 4, puis type 6', () => {
      const groups = [
        { id: 'p', name: 'Production', type: 6 },
        { id: 'd', name: 'Netflix', type: 4 },
        { id: 's', name: 'SAISONS', type: 1 },
        { id: 'x', name: 'Story Arcs', type: 5 },
      ]
      assert.deepEqual(candidateGroups(groups).map((g) => g.id), ['s', 'd', 'p'])
    }],
    ['seuls les 12 premiers groupes sont lus', () => {
      const groups = Array.from({ length: 13 }, (_, i) => ({ id: `g${i}`, name: `G${i}`, type: i === 12 ? 4 : 1 }))
      assert.deepEqual(candidateGroups(groups), [])
    }],
    ['un episode regulier en double ou absent : le groupe ne convient pas', () => {
      const aired = [{ season_number: 1, episode_count: 3 }]
      const ep = (s: number, e: number, order: number) => ({ season_number: s, episode_number: e, order })
      const twice: TmdbEpisodeGroupDetail = { id: 'a', name: 'Seasons', groups: [
        { order: 1, episodes: [ep(1, 1, 0), ep(1, 2, 1)] },
        { order: 2, episodes: [ep(1, 2, 0), ep(1, 3, 1)] },
      ] }
      const missing: TmdbEpisodeGroupDetail = { id: 'b', name: 'Seasons', groups: [
        { order: 1, episodes: [ep(1, 1, 0)] },
        { order: 2, episodes: [ep(1, 3, 0)] },
      ] }
      const fine: TmdbEpisodeGroupDetail = { id: 'c', name: 'Seasons', groups: [
        { order: 0, episodes: [ep(0, 1, 0)] },
        { order: 1, episodes: [ep(1, 1, 0), ep(1, 2, 1)] },
        { order: 2, episodes: [ep(1, 3, 0)] },
      ] }
      assert.equal(groupFits(aired, twice), false)
      assert.equal(groupFits(aired, missing), false)
      assert.equal(groupFits(aired, fine), true)
    }],
    ['autant de saisons que TMDB : le groupe ne convient pas', () => {
      const aired = [{ season_number: 1, episode_count: 2 }, { season_number: 2, episode_count: 1 }]
      const same: TmdbEpisodeGroupDetail = { id: 'a', name: 'Seasons', groups: [
        { order: 1, episodes: [{ season_number: 1, episode_number: 1, order: 0 }] },
        { order: 2, episodes: [{ season_number: 1, episode_number: 2, order: 0 }, { season_number: 2, episode_number: 1, order: 1 }] },
      ] }
      assert.equal(groupFits(aired, same), false)
    }],
    ['episodes d\'une saison du groupe : saison = order du groupe, episode = order + 1', () => {
      const season2 = episodesOfGroupSeason(fixture(207347).groups[BLUE_BOX_SEASONS], 2)
      assert.equal(season2.length, 12)
      assert.deepEqual(
        { s: season2[0].season_number, e: season2[0].episode_number, as: season2[0].airedSeasonNumber, ae: season2[0].airedEpisodeNumber },
        { s: 2, e: 1, as: 1, ae: 26 },
      )
      assert.equal(season2[11].episode_number, 12)
      assert.equal(season2[11].airedEpisodeNumber, 37)
    }],
  ]
  for (const [name, run] of tests) {
    run()
    console.log(`ok - ${name}`)
  }
}

main()
