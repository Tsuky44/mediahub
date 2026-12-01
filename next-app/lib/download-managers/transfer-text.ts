import type { FinishedTransfer, Transfer, TransferStage, TransferStep } from './transfer'

/**
 * Les mots du parcours d'une release, pour l'interface de MediaHub (Onyx ecrit les siens, en deux
 * langues, a partir des memes champs). Aucun import de valeur : sert aux composants client.
 */

/** Les quatre etapes du parcours, dans l'ordre. */
export const TRANSFER_STEPS = ['Demandé', 'Téléchargement', 'Import', 'Disponible'] as const

/** Le rang de l'etape en cours parmi les quatre ; 'available' : toutes sont franchies. */
export const stepIndex = (step: TransferStep | 'available'): number => (step === 'download' ? 1 : step === 'import' ? 2 : TRANSFER_STEPS.length)

/** Au-dela, une copie qui n'ecrit rien est dite figee (meme seuil que sorraa). */
const COPY_STUCK_SECONDS = 15

const CLIENT_DETAIL: Record<string, string> = {
  metadata: 'Récupération des métadonnées',
  checking: 'Vérification des fichiers',
  allocating: 'Réservation de l’espace disque',
  moving: 'Déplacement des fichiers',
  error: 'Arrêté sur une erreur',
}

const IMPORT_STEP: Record<string, string> = {
  preparing: 'Préparation de l’import',
  copying: 'Copie',
  flushing: 'Écriture sur le disque',
  finishing: 'Finalisation',
}

const STAGE: Record<TransferStage, string> = {
  sent: 'Envoyé au client',
  queued: 'En file d’attente',
  downloading: 'Téléchargement',
  stalled: 'Bloqué',
  paused: 'En pause',
  import_waiting: 'En attente d’import',
  importing: 'Import',
  import_retrying: 'Nouvel essai d’import prévu',
  import_unplanned: 'Import non planifié',
  import_failed: 'Import échoué',
  failed: 'Téléchargement échoué',
  missing: 'Disparu du client',
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  return `${parseFloat((bytes / Math.pow(1024, i)).toFixed(2))} ${units[i]}`
}

export function formatDuration(seconds: number): string {
  const total = Math.max(Math.round(seconds), 0)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const parts = []
  if (h > 0) parts.push(`${h}h`)
  if (m > 0) parts.push(`${m}m`)
  return parts.length ? parts.join(' ') : `${total}s`
}

/** « S02E05 », « Saison 2 », ou rien pour un film. */
export function unitLabel(transfer: Pick<Transfer, 'season' | 'episode'>): string | null {
  if (transfer.season === null) return null
  const season = String(transfer.season).padStart(2, '0')
  return transfer.episode === null ? `Saison ${transfer.season}` : `S${season}E${String(transfer.episode).padStart(2, '0')}`
}

export interface TransferText {
  /** L'etape en quelques mots : « Téléchargement », « Copie », « En pause »... */
  label: string
  /** Les chiffres de l'etape, a joindre par un point median. */
  details: string[]
  /** Le fichier en cours, ou la raison d'un blocage ou d'un echec. */
  note: string | null
}

function stageLabel(transfer: Transfer): string {
  const detail = transfer.download.clientDetail
  if (detail && (transfer.stage === 'downloading' || transfer.stage === 'queued') && CLIENT_DETAIL[detail]) return CLIENT_DETAIL[detail]
  if (detail === 'error' && transfer.stage === 'paused') return CLIENT_DETAIL.error
  if (transfer.stage === 'importing') {
    const step = transfer.import?.step
    if (step === 'copying' && (transfer.import?.idleSeconds ?? 0) >= COPY_STUCK_SECONDS) return 'Copie figée'
    return (step && IMPORT_STEP[step]) || 'Import en cours'
  }
  return STAGE[transfer.stage]
}

const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`

/** Ce qu'il y a a dire d'une release la ou elle en est. `now` : l'heure de qui regarde. */
export function describeTransfer(transfer: Transfer, now: number = Date.now()): TransferText {
  const { download: d, import: im } = transfer
  const details: string[] = []
  let note: string | null = null

  switch (transfer.stage) {
    case 'sent':
    case 'queued':
      if (d.client) details.push(`dans ${d.client}`)
      if (d.size > 0) details.push(formatBytes(d.size))
      break
    case 'downloading':
      details.push(`${transfer.progress} %`)
      if (d.speed > 0) details.push(`${formatBytes(d.speed)}/s`)
      if (d.sizeLeft > 0) details.push(`reste ${formatBytes(d.sizeLeft)}${d.size > 0 ? ` sur ${formatBytes(d.size)}` : ''}`)
      details.push(d.etaSeconds !== null ? `${formatDuration(d.etaSeconds)} restant` : 'durée inconnue')
      if (d.seeds !== null) details.push(plural(d.seeds, 'source', 'sources'))
      break
    case 'stalled': {
      details.push(`${transfer.progress} %`)
      const quiet = d.lastActivityAt ? (now - Date.parse(d.lastActivityAt)) / 1000 : NaN
      if (Number.isFinite(quiet) && quiet >= 60) details.push(`rien reçu depuis ${formatDuration(quiet)}`)
      if (d.seeds !== null && d.swarmSeeds !== null) {
        details.push(d.seeds === 0 && d.swarmSeeds === 0 ? 'aucune source' : `${plural(d.seeds, 'source connectée', 'sources connectées')} sur ${d.swarmSeeds}`)
      }
      if (d.availability !== null && d.availability < 1) details.push(`${Math.round(d.availability * 100)} % de la release chez les pairs`)
      break
    }
    case 'paused':
      details.push(`${transfer.progress} %`)
      if (d.client) details.push(`dans ${d.client}`)
      if (d.clientDetail === 'error') note = 'Le client a arrêté le téléchargement de lui-même (disque plein le plus souvent).'
      break
    case 'import_waiting':
      details.push('le téléchargement est terminé')
      if (d.size > 0) details.push(formatBytes(d.size))
      break
    case 'importing':
      if (im && im.files > 0) {
        details.push(`${im.progress} %`)
        details.push(`${plural(im.filesDone, 'fichier', 'fichiers')} sur ${im.files}`)
        details.push(`${formatBytes(im.bytesDone)} sur ${formatBytes(im.bytes)}`)
        if (im.speed) details.push(`${formatBytes(im.speed)}/s`)
        if (im.etaSeconds !== null) details.push(`${formatDuration(im.etaSeconds)} restant`)
        if (im.current) note = `Copie de ${im.current}${im.currentProgress !== null && im.files > 1 ? ` (${im.currentProgress} %)` : ''}`
      }
      break
    case 'import_retrying':
      if (im) {
        details.push(`essai n° ${im.attempts + 1}`)
        if (im.nextTryAt) details.push(`à ${new Date(im.nextTryAt).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`)
        note = im.lastError
      }
      break
    case 'import_unplanned':
      note = 'Le téléchargement est terminé mais rien ne l’importe : à relancer dans sorraa.'
      break
    case 'import_failed':
      if (im && im.files > 0) details.push(`${plural(im.filesDone, 'fichier', 'fichiers')} sur ${im.files}`)
      note = transfer.message
      break
    case 'failed':
    case 'missing':
      note = transfer.message
      break
  }

  return { label: stageLabel(transfer), details, note }
}

/** D'ou vient la release et qui la telecharge : « YGG • qBittorrent • torrent ». */
export function originOf(transfer: Transfer): string {
  return [transfer.download.indexer, transfer.download.client, transfer.download.protocol].filter(Boolean).join(' • ')
}

/** Une duree a la seconde pres, pour un recap : « 42s », « 1m 32s », « 2h 05m ». */
export function formatSpan(seconds: number): string {
  const total = Math.max(Math.round(seconds), 0)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const sec = total % 60
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`
  if (m > 0) return sec > 0 ? `${m}m ${sec}s` : `${m}m`
  return `${sec}s`
}

/**
 * Le recap d'une release arrivee : le temps mis a chaque etape, puis en tout. Quand la fin du
 * telechargement n'a pas ete vue passer, telechargement et import sont dits ensemble.
 */
export function describeRecap(finished: FinishedTransfer): string[] {
  const { recap } = finished
  const lines: string[] = []
  if (recap.waitSeconds !== null) lines.push(`Attente ${formatSpan(recap.waitSeconds)}`)
  if (recap.downloadSeconds !== null && recap.importSeconds !== null) {
    lines.push(`Téléchargement ${formatSpan(recap.downloadSeconds)}`)
    lines.push(`Import ${formatSpan(recap.importSeconds)}`)
  } else {
    lines.push(`Téléchargement et import ${formatSpan(recap.transferSeconds)}`)
  }
  lines.push(`Total ${formatSpan(recap.totalSeconds)}`)
  return lines
}

/** « Arrivé à 00:22 », avec le jour quand ce n'est pas aujourd'hui, la taille et les fichiers. */
export function arrivedText(finished: FinishedTransfer, now: number = Date.now()): string {
  const at = new Date(finished.importedAt)
  const time = at.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
  const sameDay = at.toDateString() === new Date(now).toDateString()
  const day = at.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })
  const facts = [sameDay ? `Arrivé à ${time}` : `Arrivé le ${day} à ${time}`]
  if (finished.size > 0) facts.push(formatBytes(finished.size))
  if (finished.files > 1) facts.push(`${finished.files} fichiers`)
  return facts.join(' • ')
}

/** D'ou vient une release arrivee et qui l'a telechargee. */
export function finishedOrigin(finished: FinishedTransfer): string {
  return [finished.indexer, finished.client, finished.protocol].filter(Boolean).join(' • ')
}
