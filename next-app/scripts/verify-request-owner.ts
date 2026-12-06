/**
 * Verification de « chacun sa demande » (lib/services/request-owner.ts) sur une base SQLite jetable.
 *
 *   DATABASE_URL=file:./data/verify/owner.db npx drizzle-kit push --force
 *   DATABASE_URL=file:./data/verify/owner.db npx tsx scripts/verify-request-owner.ts
 *
 * Le gestionnaire de telechargement est remplace par un faux qui accepte tout : seules les lignes
 * de media_requests sont regardees.
 */
import assert from 'node:assert/strict'

const sent: Array<{ tmdbId: number; requester: string }> = []
const fakeManager = {
  async addRequest(draft: { tmdbId: number; mediaType: string; requester: { name: string } }) {
    sent.push({ tmdbId: draft.tmdbId, requester: draft.requester.name })
    return { ok: true, externalId: `fake:${draft.mediaType}:${draft.tmdbId}`, allSeasons: [1, 2, 3] }
  },
}

// revalidatePath exige un contexte Next, server-only aussi : neutralises hors serveur
const nodeModule = require('node:module') as { _load: (request: string, ...rest: unknown[]) => unknown }
const originalLoad = nodeModule._load
nodeModule._load = function (request: string, ...rest: unknown[]) {
  if (request === 'next/cache') return { revalidatePath() {}, revalidateTag() {} }
  if (request === 'server-only') return {}
  if (request === '@/lib/download-managers') return { getDownloadManager: async () => fakeManager, getManagerKind: async () => 'sorraa' }
  return originalLoad.call(this, request, ...rest)
}

async function main() {
  const { ownsRequest, requesterNameOf, seasonOfRow, UNKNOWN_PLAYER } = await import('../lib/services/request-owner')

  // --- la regle ---------------------------------------------------------------------------------
  const lea = { userId: 7, name: 'lea' }
  assert.equal(ownsRequest({ userId: 7, requesterName: 'autre nom' }, lea), true)
  assert.equal(ownsRequest({ userId: 8, requesterName: 'lea' }, lea), false, 'un homonyme qui a son compte garde sa ligne')
  // Sans compte : le nom presente par le lecteur.
  assert.equal(ownsRequest({ userId: null, requesterName: 'nomade' }, { userId: null, name: 'nomade' }), true)
  assert.equal(ownsRequest({ userId: null, requesterName: 'nomade' }, { userId: null, name: 'inconnu' }), false)
  assert.equal(ownsRequest({ userId: 7, requesterName: 'lea' }, { userId: null, name: 'lea' }), false, 'un nom ne donne pas les demandes d\'un compte')
  // Les demandes faites avant d'avoir un compte restent a qui porte le nom.
  assert.equal(ownsRequest({ userId: null, requesterName: 'lea' }, lea), true)
  // Un appel sans nom ne retrouve rien, pas meme ce que d'autres appels sans nom ont demande.
  assert.equal(requesterNameOf(UNKNOWN_PLAYER), null)
  assert.equal(requesterNameOf('  '), null)
  assert.equal(ownsRequest({ userId: null, requesterName: UNKNOWN_PLAYER }, { userId: null, name: UNKNOWN_PLAYER }), false)
  assert.equal(ownsRequest({ userId: null, requesterName: null }, { userId: null, name: undefined }), false)
  // Une ligne par saison ; un lot d'avant ne passe pas pour une saison.
  assert.equal(seasonOfRow({ metadata: '{"posterPath":"/x.jpg","seasons":[2]}' }), 2)
  assert.equal(seasonOfRow({ metadata: '{"seasons":[1,2]}' }), null)
  assert.equal(seasonOfRow({ metadata: null }), null)
  assert.equal(seasonOfRow({ metadata: 'pas du json' }), null)

  // --- la creation ------------------------------------------------------------------------------
  const { db } = await import('../lib/db/drizzle')
  const schema = await import('../lib/db/schema')
  const { eq, inArray } = await import('drizzle-orm')
  const { createMediaRequest } = await import('../lib/services/media-requests')

  const [root] = await db.insert(schema.users).values({ name: 'root', email: 'root@verify.local', role: 'admin' }).returning()
  const [zoe] = await db.insert(schema.users).values({ name: 'zoe', email: 'zoe@verify.local', role: 'admin' }).returning()
  const as = (id: number, name: string) => ({ id: String(id), name, email: `${name}@verify.local`, role: 'admin' })
  const nomade = as(0, 'nomade') // compte d'Onyx sans homonyme ici : id 0, le nom du lecteur
  const rowsOf = (ids: number[]) => db.select().from(schema.mediaRequests).where(inArray(schema.mediaRequests.id, ids))
  const one = async (id: number) => (await db.query.mediaRequests.findFirst({ where: eq(schema.mediaRequests.id, id) }))!

  // Film : le second demandeur a sa ligne, celle du premier ne change pas de main.
  const first = await createMediaRequest(as(root.id, 'root'), { tmdbId: 603, mediaType: 'movie', title: 'Matrix' })
  assert.deepEqual([first.status, first.requestIds.length], [200, 1])
  const second = await createMediaRequest(as(zoe.id, 'zoe'), { tmdbId: 603, mediaType: 'movie', title: 'Matrix' })
  assert.equal(second.requestIds.length, 1)
  assert.notEqual(second.requestIds[0], first.requestIds[0])
  assert.deepEqual([(await one(first.requestIds[0])).userId, (await one(second.requestIds[0])).userId], [root.id, zoe.id])
  // Redemander le sien ne cree rien : la ligne est remise a jour.
  await db.update(schema.mediaRequests).set({ status: 6 }).where(eq(schema.mediaRequests.id, second.requestIds[0]))
  const again = await createMediaRequest(as(zoe.id, 'zoe'), { tmdbId: 603, mediaType: 'movie', title: 'Matrix' })
  assert.deepEqual(again.requestIds, second.requestIds)
  assert.equal((await one(second.requestIds[0])).status, 2)
  assert.equal((await one(first.requestIds[0])).status, 2)
  // Une serie de meme identifiant n'est pas le film : elle a ses lignes.
  const sameId = await createMediaRequest(as(zoe.id, 'zoe'), { tmdbId: 603, mediaType: 'tv', title: 'Autre', seasons: [1] })
  assert.equal(sameId.requestIds.length, 1)

  // Sans compte : la ligne porte le nom, et se retrouve par lui.
  const lone = await createMediaRequest(nomade, { tmdbId: 603, mediaType: 'movie', title: 'Matrix' })
  const loneRow = await one(lone.requestIds[0])
  assert.deepEqual([loneRow.userId, loneRow.requesterName], [null, 'nomade'])
  assert.deepEqual((await createMediaRequest(nomade, { tmdbId: 603, mediaType: 'movie', title: 'Matrix' })).requestIds, lone.requestIds)
  const other = await createMediaRequest(as(0, 'vagabond'), { tmdbId: 603, mediaType: 'movie', title: 'Matrix' })
  assert.notEqual(other.requestIds[0], lone.requestIds[0])

  // Serie : une saison deja demandee par un autre n'est pas sautee pour celui qui la demande.
  const tvRoot = await createMediaRequest(as(root.id, 'root'), { tmdbId: 1399, mediaType: 'tv', title: 'GoT', seasons: [1, 2] })
  assert.equal(tvRoot.requestIds.length, 2)
  const tvZoe = await createMediaRequest(as(zoe.id, 'zoe'), { tmdbId: 1399, mediaType: 'tv', title: 'GoT', seasons: [2, 3] })
  assert.equal(tvZoe.requestIds.length, 2)
  assert.deepEqual((await rowsOf(tvZoe.requestIds)).map((row) => [row.userId, seasonOfRow(row)]), [[zoe.id, 2], [zoe.id, 3]])
  // La sienne, si : pas de doublon.
  const tvRootMore = await createMediaRequest(as(root.id, 'root'), { tmdbId: 1399, mediaType: 'tv', title: 'GoT', seasons: [2, 3] })
  assert.deepEqual((await rowsOf(tvRootMore.requestIds)).map((row) => [row.userId, seasonOfRow(row)]), [[root.id, 3]])
  // Toutes les saisons (celles que rend le gestionnaire) : seules celles qui lui manquent.
  assert.equal((await createMediaRequest(as(root.id, 'root'), { tmdbId: 1399, mediaType: 'tv', title: 'GoT' })).requestIds.length, 0)
  assert.equal((await createMediaRequest(nomade, { tmdbId: 1399, mediaType: 'tv', title: 'GoT' })).requestIds.length, 3)

  // Le gestionnaire recoit chaque demande, au nom de qui la fait.
  assert.deepEqual(sent.slice(0, 2), [{ tmdbId: 603, requester: 'root' }, { tmdbId: 603, requester: 'zoe' }])

  console.log('verify-request-owner : OK')
  process.exit(0)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
