/**
 * Tests de la recherche interactive vue de sorraa : npx tsx lib/services/sorraa-releases.test.ts
 * Les saisons et episodes vises sont numerotes dans le decoupage que suit la serie (ADR 0070 de sorraa).
 */
import assert from 'node:assert/strict'
import type { SorraaMedia, SorraaUnit } from './sorraa'
import { findUnit, isPartOfAiredSeason } from './sorraa-releases'

// Blue Box en petit : une saison de diffusion de 5 episodes, que le groupe « Seasons » coupe en 3 + 2.
function blueBox(followsGroup: boolean): Pick<SorraaMedia, 'units'> {
  const units: SorraaUnit[] = [{ id: 10, kind: 'season', seasonNumber: 1 }]
  for (let episode = 1; episode <= 5; episode++) {
    const unit: SorraaUnit = { id: 10 + episode, kind: 'episode', seasonNumber: 1, episodeNumber: episode }
    if (followsGroup) {
      unit.groupSeasonNumber = episode > 3 ? 2 : 1
      unit.groupEpisodeNumber = episode > 3 ? episode - 3 : episode
    }
    units.push(unit)
  }
  return { units }
}

// Une serie dont le groupe renumerote toute une saison de diffusion : la saison 2 de diffusion y est la 3.
const renumbered: Pick<SorraaMedia, 'units'> = {
  units: [
    { id: 20, kind: 'season', seasonNumber: 2 },
    { id: 21, kind: 'episode', seasonNumber: 2, episodeNumber: 1, groupSeasonNumber: 3, groupEpisodeNumber: 1 },
    { id: 22, kind: 'episode', seasonNumber: 2, episodeNumber: 2, groupSeasonNumber: 3, groupEpisodeNumber: 2 },
  ],
}

const tests: Array<[string, () => void]> = [
  ['episode du groupe : S02E02 de Blue Box est le 5e de la diffusion', () => {
    assert.equal(findUnit(blueBox(true), { mediaType: 'tv', seasonNumber: 2, episodeNumber: 2 })?.id, 15)
  }],
  ['episode en ordre de diffusion : rien ne change', () => {
    assert.equal(findUnit(blueBox(false), { mediaType: 'tv', seasonNumber: 1, episodeNumber: 5 })?.id, 15)
  }],
  ['avec le groupe, S01E05 de la diffusion n existe plus sous ce numero', () => {
    assert.equal(findUnit(blueBox(true), { mediaType: 'tv', seasonNumber: 1, episodeNumber: 5 }), undefined)
  }],
  ['saison du groupe qui n est qu une partie de la diffusion : pas d unite, a chercher episode par episode', () => {
    assert.equal(findUnit(blueBox(true), { mediaType: 'tv', seasonNumber: 2 }), undefined)
    assert.equal(isPartOfAiredSeason(blueBox(true), 2), true)
    assert.equal(isPartOfAiredSeason(blueBox(true), 3), false)
  }],
  ['saison de diffusion en ordre de diffusion : son unite', () => {
    assert.equal(findUnit(blueBox(false), { mediaType: 'tv', seasonNumber: 1 })?.id, 10)
  }],
  ['saison de diffusion renumerotee entiere par le groupe : son unite sous le numero du groupe', () => {
    assert.equal(findUnit(renumbered, { mediaType: 'tv', seasonNumber: 3 })?.id, 20)
    assert.equal(findUnit(renumbered, { mediaType: 'tv', seasonNumber: 2 }), undefined)
  }],
]

for (const [name, run] of tests) {
  run()
  console.log(`ok - ${name}`)
}
