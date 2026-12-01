/**
 * Verification du suivi par release (lib/download-managers/transfer.ts) : ce que sorraa dit d'un
 * grab devient une etape du parcours demande, telechargement, import, disponible.
 *
 *   npx tsx scripts/verify-transfers.ts
 *
 * Aucune base ni reseau : les grabs sont ecrits ici, a la forme du schema `Grab` de sorraa.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SorraaGrab } from '@/lib/services/sorraa'
import { dueForWatch, finishedFromGrabs, MAX_WATCHED, noteDownloaded, stageOfGrab, summariseFinished, summariseTransfers, transferFromGrab, transfersFromGrabs } from '@/lib/download-managers/transfer'
import { describeRecap, describeTransfer, formatSpan, unitLabel } from '@/lib/download-managers/transfer-text'

const NOW = Date.parse('2026-11-30T20:15:00Z')
const GB = 1024 ** 3

const grab = (over: Partial<SorraaGrab>): SorraaGrab => ({
  id: 1, mediaId: 12, releaseName: 'Show.S01E01', status: 'downloading', progress: 0, sizeLeft: 0, speed: 0, ...over,
})

// --- l'etape fine, comme l'interface de sorraa ----------------------------------------------
assert.equal(stageOfGrab(grab({ status: 'queued' })), 'queued')
assert.equal(stageOfGrab(grab({ status: 'completed', importJob: { state: 'running', attempts: 0 } })), 'importing')
assert.equal(stageOfGrab(grab({ status: 'completed', importJob: { state: 'waiting', attempts: 0 } })), 'import_waiting')
assert.equal(stageOfGrab(grab({ status: 'completed' })), 'import_unplanned')
assert.equal(stageOfGrab(grab({ status: 'import_failed' })), 'import_failed')
// Un import en echec relance compte comme un import qui tourne.
assert.equal(stageOfGrab(grab({ status: 'import_failed', importJob: { state: 'retrying', attempts: 2 } })), 'import_retrying')
// Importe : plus rien a suivre.
assert.equal(stageOfGrab(grab({ status: 'imported' })), null)
assert.equal(transferFromGrab(grab({ status: 'imported' })), null)

// --- un telechargement garde tout ce que sorraa en dit --------------------------------------
const downloading = transferFromGrab(
  grab({
    id: 813, releaseName: 'Show.S01E02.MULTi.1080p.WEB.H264-GRP', unitId: 7, progress: 0.425, size: 2 * GB, sizeLeft: 1234803098,
    speed: 5242880, etaSeconds: 236, downloadClient: 'qBittorrent', indexer: 'Indexeur A', protocol: 'torrent',
    seeds: 14, swarmSeeds: 52, peers: 3, availability: 1, grabbedAt: '2026-11-30T20:05:00Z',
    statusSince: '2026-11-30T20:06:00Z', lastActivityAt: '2026-11-30T20:14:00Z',
  }),
  { seasonNumber: 1, episodeNumber: 2 },
)!
assert.equal(downloading.step, 'download')
assert.equal(downloading.state, 'active')
assert.equal(downloading.progress, 42.5)
assert.equal(downloading.import, null)
assert.equal(unitLabel(downloading), 'S01E02')
assert.deepEqual(describeTransfer(downloading, NOW).details, ['42.5 %', '5 MB/s', 'reste 1.15 GB sur 2 GB', '3m restant', '14 sources'])

// --- un import dit son fichier en cours, sa vitesse, son temps restant ----------------------
const importing = transferFromGrab(
  grab({
    id: 812, releaseName: 'Show.S01E01.MULTi.1080p.WEB.H264-GRP', unitId: 6, status: 'completed', progress: 1, size: 4 * GB,
    downloadClient: 'qBittorrent', indexer: 'Indexeur A', protocol: 'torrent', seeds: 12, swarmSeeds: 40, peers: 3, availability: 1,
    grabbedAt: '2026-11-30T20:00:00Z', statusSince: '2026-11-30T20:12:00Z', lastActivityAt: '2026-11-30T20:12:00Z',
    importJob: { state: 'running', attempts: 0 },
    importProgress: {
      files: 2, filesDone: 0, bytes: 4 * GB, bytesDone: 1610612736, current: 'Show - S01E01.mkv', step: 'copying',
      currentBytes: 2 * GB, currentBytesDone: 863288426, speed: 94371840, etaSeconds: 28, idleSeconds: 0,
    },
  }),
  { seasonNumber: 1, episodeNumber: 1 },
)!
assert.equal(importing.step, 'import')
assert.equal(importing.state, 'active')
assert.equal(importing.progress, 37.5)
assert.equal(importing.download.progress, 100)
assert.equal(importing.import?.currentProgress, 40.2)
assert.equal(describeTransfer(importing, NOW).label, 'Copie')
assert.equal(describeTransfer(importing, NOW).note, 'Copie de Show - S01E01.mkv (40.2 %)')

// --- l'exemple du contrat est ce que le code produit ----------------------------------------
const example = JSON.parse(readFileSync(join(__dirname, '../../docs/player-integration/v1/examples/progress.json'), 'utf8'))
const arrivedExample = JSON.parse(readFileSync(join(__dirname, '../../docs/player-integration/v1/examples/requests_list_arrived.json'), 'utf8'))
assert.deepEqual(example.transfers, [importing, downloading])

// --- ce qui attend, bloque ou echoue --------------------------------------------------------
const waiting = transferFromGrab(grab({ status: 'completed', progress: 1, size: GB, importJob: { state: 'waiting', attempts: 0 } }))!
assert.deepEqual([waiting.step, waiting.state, waiting.progress], ['import', 'waiting', 0])
const stalled = transferFromGrab(grab({ status: 'stalled', progress: 0.1, seeds: 0, swarmSeeds: 0, lastActivityAt: '2026-11-30T20:00:00Z' }))!
assert.deepEqual([stalled.step, stalled.state], ['download', 'stuck'])
assert.deepEqual(describeTransfer(stalled, NOW).details, ['10 %', 'rien reçu depuis 15m', 'aucune source'])
const stuckCopy = transferFromGrab(grab({
  status: 'completed', importJob: { state: 'running', attempts: 0 },
  importProgress: { files: 1, filesDone: 0, bytes: GB, bytesDone: 0, step: 'copying', idleSeconds: 20 },
}))!
assert.equal(describeTransfer(stuckCopy, NOW).label, 'Copie figée')
const failedImport = transferFromGrab(grab({ status: 'import_failed', message: ' Dossier introuvable ', importFailure: 'path_not_found' }))!
assert.deepEqual([failedImport.state, failedImport.message, failedImport.import?.failure], ['failed', 'Dossier introuvable', 'path_not_found'])

// --- quelles releases montrer ---------------------------------------------------------------
const recent = '2026-11-30T19:00:00Z'
const old = '2026-11-20T19:00:00Z'
// Les plus recents d'abord, comme sorraa les rend.
const listed = transfersFromGrabs([
  grab({ id: 5, unitId: 3, status: 'failed', statusSince: recent, message: 'Erreur du client' }), // dernier essai de l'episode 3 : montre
  grab({ id: 4, unitId: 2, status: 'downloading', progress: 0.5 }),
  grab({ id: 3, unitId: 2, status: 'failed', statusSince: recent }), // remplace par le 4 : cache
  grab({ id: 2, unitId: 1, status: 'imported' }),
  grab({ id: 1, unitId: 1, status: 'failed', statusSince: recent }), // l'episode 1 est arrive depuis : cache
  grab({ id: 0, unitId: 9, status: 'missing', statusSince: old }), // trop vieux : cache
], [{ id: 2, kind: 'episode', seasonNumber: 1, episodeNumber: 2 }, { id: 3, kind: 'episode', seasonNumber: 1, episodeNumber: 3 }], NOW)
assert.deepEqual(listed.map((t) => t.id), [4, 5])
assert.deepEqual([listed[0].season, listed[0].episode], [1, 2])

// Un import echoue ne se montre plus quand une release plus recente est arrivee pour la meme chose.
assert.deepEqual(transfersFromGrabs([
  grab({ id: 3, unitId: 1, status: 'imported' }),
  grab({ id: 2, unitId: 1, status: 'import_failed' }),
  grab({ id: 1, unitId: 2, status: 'import_failed' }),
], [], NOW).map((t) => t.id), [1])

// L'import passe avant le telechargement, puis saison et episode.
assert.deepEqual(transfersFromGrabs([
  grab({ id: 1, unitId: 2, status: 'downloading' }),
  grab({ id: 2, unitId: 1, status: 'downloading' }),
  grab({ id: 3, unitId: 3, status: 'completed', importJob: { state: 'running', attempts: 0 } }),
], [1, 2, 3].map((n) => ({ id: n, kind: 'episode' as const, seasonNumber: 1, episodeNumber: n })), NOW).map((t) => t.id), [3, 2, 1])

// --- le resume d'un titre pour une liste ----------------------------------------------------
assert.equal(summariseTransfers([]), null)
// Tant qu'une release se telecharge, le titre en est au telechargement ; celle qui attend son
// import compte pour entiere (4 Go sur 6 sont la, plus 42,5 % des 2 autres).
const both = summariseTransfers([importing, downloading])!
assert.deepEqual([both.step, both.state, both.count], ['download', 'active', 2])
assert.equal(both.progress, 80.8)
// Tout est telecharge : le titre en est a l'import, a l'avancement de la copie.
assert.deepEqual(summariseTransfers([importing]), { step: 'import', state: 'active', progress: 37.5, count: 1 })
assert.deepEqual(summariseTransfers([waiting]), { step: 'import', state: 'waiting', progress: 0, count: 1 })
// Un echec ne l'emporte que s'il ne reste rien d'autre.
assert.equal(summariseTransfers([failedImport, downloading])!.state, 'active')
assert.equal(summariseTransfers([failedImport])!.state, 'failed')
assert.equal(summariseTransfers([stalled])!.state, 'stuck')

// --- le suivi rapproche demande a sorraa ----------------------------------------------------
// sorraa ne relit un telechargement en file ou sans source que toutes les deux minutes : tant que
// quelqu'un regarde, MediaHub lui demande de le suivre a chaque passe.
const watched = new Map<number, number>([[2, NOW - 5_000], [3, NOW - 25_000]])
const due = dueForWatch([
  grab({ id: 1, status: 'downloading' }),
  grab({ id: 2, status: 'stalled' }), // demande il y a 5 s : pas encore a redemander
  grab({ id: 3, status: 'queued' }), // demande il y a 25 s : a renouveler
  grab({ id: 4, status: 'stalled' }),
  grab({ id: 5, status: 'completed', importJob: { state: 'running', attempts: 0 } }), // l'import est deja suivi en direct
  grab({ id: 6, status: 'imported' }),
], watched, NOW)
// Ceux qui n'avancent pas d'eux-memes d'abord.
assert.deepEqual(due.map((g) => g.id), [3, 4, 1])
// Jamais plus que ce que sorraa accepte de suivre a la fois.
assert.equal(dueForWatch(Array.from({ length: 30 }, (_, i) => grab({ id: 100 + i, status: 'stalled' })), new Map(), NOW).length, MAX_WATCHED)


// --- ce qui est arrive depuis peu, et le temps mis a chaque etape ---------------------------
// Une release importee reste montree dix heures. sorraa ne rend pas l'heure de fin du
// telechargement : elle est notee au passage, tant que la release attend ou subit son import.
const seenDownloads = new Map<number, number>()
const done = grab({
  id: 811, unitId: 8, releaseName: 'Show.S01E03.MULTi.1080p.WEB.H264-GRP', status: 'completed', progress: 1, size: 2 * GB,
  downloadClient: 'qBittorrent', indexer: 'Indexeur A', protocol: 'torrent',
  grabbedAt: '2026-11-30T20:05:00Z', statusSince: '2026-11-30T20:06:32Z',
  importJob: { state: 'running', attempts: 0 },
  importProgress: { files: 1, filesDone: 0, bytes: 2 * GB, bytesDone: GB },
})
noteDownloaded([done, grab({ id: 901, status: 'downloading', statusSince: '2026-11-30T20:00:00Z' })], seenDownloads, NOW)
assert.deepEqual([...seenDownloads.keys()], [811])
// Une fois notee, l'heure ne bouge plus : un import relance change le statut, pas la fin du telechargement.
noteDownloaded([{ ...done, statusSince: '2026-11-30T20:09:00Z' }], seenDownloads, NOW)
assert.equal(seenDownloads.get(811), Date.parse('2026-11-30T20:06:32Z'))

const imported = { ...done, status: 'imported', statusSince: '2026-11-30T20:06:46Z', importJob: undefined }
const episodeUnits = [{ id: 8, kind: 'episode' as const, seasonNumber: 1, episodeNumber: 3 }]
// Demande a 20:04:48, prise a 20:05:00, telechargee a 20:06:32, importee a 20:06:46.
const requestedAt = (season: number | null, before: number) => {
  assert.equal(season, 1)
  const at = Date.parse('2026-11-30T20:04:48Z')
  return at <= before ? at : null
}
const [arrived] = finishedFromGrabs([imported], episodeUnits, { now: NOW, downloadedAt: seenDownloads, requestedAt })
assert.deepEqual(arrived.recap, { waitSeconds: 12, downloadSeconds: 92, importSeconds: 14, transferSeconds: 106, totalSeconds: 118 })
assert.deepEqual([arrived.season, arrived.episode, arrived.files], [1, 3, 1])
assert.deepEqual(describeRecap(arrived), ['Attente 12s', 'Téléchargement 1m 32s', 'Import 14s', 'Total 1m 58s'])
assert.equal(formatSpan(3725), '1h 02m')
// L'exemple du contrat est ce que le code produit.
assert.deepEqual(example.finished, [arrived])

// La fin du telechargement n'a pas ete vue passer (personne ne regardait, ou MediaHub a
// redemarre) : telechargement et import sont dits ensemble, sans demande connue le total part de la prise.
const [unseen] = finishedFromGrabs([imported], episodeUnits, { now: NOW })
assert.deepEqual(unseen.recap, { waitSeconds: null, downloadSeconds: null, importSeconds: null, transferSeconds: 106, totalSeconds: 106 })
assert.deepEqual(describeRecap(unseen), ['Téléchargement et import 1m 46s', 'Total 1m 46s'])

// Dix heures apres, la release n'est plus montree ; une release en route par-dessus la remplace.
assert.equal(finishedFromGrabs([imported], episodeUnits, { now: NOW + 11 * 3600_000 }).length, 0)
assert.equal(finishedFromGrabs([grab({ id: 950, unitId: 8, status: 'downloading' }), imported], episodeUnits, { now: NOW }).length, 0)
// Ce qui est encore en route n'y figure jamais.
assert.equal(finishedFromGrabs([done], episodeUnits, { now: NOW }).length, 0)

// --- ce qui vient d'arriver, resume pour une ligne de la liste des demandes ------------------
assert.equal(summariseFinished([]), null)
// Une seule release garde son recap, etape par etape : la liste dit les memes durees que la fiche.
assert.deepEqual(summariseFinished([arrived]), { count: 1, importedAt: '2026-11-30T20:06:46.000Z', recap: arrived.recap })
assert.deepEqual(arrivedExample.requests[0].arrived, summariseFinished([arrived]))
// Deux episodes : de la premiere prise (20:05:00) a la derniere arrivee (20:10:00), sans separer
// des telechargements et des imports qui se chevauchent. L'attente part de la demande.
const second = {
  ...arrived, id: 812, episode: 4, requestedAt: '2026-11-30T20:04:48.000Z', grabbedAt: '2026-11-30T20:05:30.000Z',
  importedAt: '2026-11-30T20:10:00.000Z',
  recap: { waitSeconds: 42, downloadSeconds: 200, importSeconds: 70, transferSeconds: 270, totalSeconds: 312 },
}
assert.deepEqual(summariseFinished([arrived, second]), {
  count: 2,
  importedAt: '2026-11-30T20:10:00.000Z',
  recap: { waitSeconds: 12, downloadSeconds: null, importSeconds: null, transferSeconds: 300, totalSeconds: 312 },
})
// Sans demande connue, le total part de la premiere prise.
assert.deepEqual(summariseFinished([unseen, { ...second, requestedAt: null }])?.recap, {
  waitSeconds: null, downloadSeconds: null, importSeconds: null, transferSeconds: 300, totalSeconds: 300,
})

console.log('verify-transfers : OK')
