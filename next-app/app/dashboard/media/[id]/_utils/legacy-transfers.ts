import type { Transfer, TransferStage } from '@/lib/download-managers/transfer'
import type { DownloadStatus } from '../download-status-actions'

/** Une release dont on ne sait que l'avancement : Radarr et Sonarr ne disent pas le reste. */
function bare(id: number, releaseName: string, progress: number, season: number | null): Transfer {
  // A 100 %, Radarr/Sonarr gardent la release dans leur file le temps de l'importer.
  const importing = progress >= 100
  const stage: TransferStage = importing ? 'importing' : 'downloading'
  return {
    id,
    releaseName,
    season,
    episode: null,
    stage,
    step: importing ? 'import' : 'download',
    state: 'active',
    progress: importing ? 0 : progress,
    message: null,
    download: {
      progress,
      size: 0,
      sizeLeft: 0,
      speed: 0,
      etaSeconds: null,
      client: null,
      clientDetail: null,
      indexer: null,
      protocol: null,
      seeds: null,
      swarmSeeds: null,
      peers: null,
      availability: null,
      grabbedAt: null,
      statusSince: null,
      lastActivityAt: null,
    },
    import: null,
  }
}

/**
 * Les releases à montrer sur le parcours à quatre étapes. sorraa les donne une par une
 * (`status.transfers`) ; Radarr et Sonarr ne donnent qu'un résumé déjà mis en forme, qu'on pose
 * sur le même parcours pour que la fiche se lise pareil quel que soit le gestionnaire. `details`
 * porte alors les chiffres à écrire tels quels sous chaque release.
 */
export function transfersOf(status: DownloadStatus): { transfers: Transfer[]; details: Map<number, string[]> } {
  const details = new Map<number, string[]>()
  if (status.transfers?.length) return { transfers: status.transfers, details }

  const transfers: Transfer[] = []
  const add = (id: number, release: string, progress: number, season: number | null, facts: Array<string | undefined | false>) => {
    const transfer = bare(id, release, progress, season)
    transfers.push(transfer)
    details.set(id, transfer.step === 'import' ? [] : facts.filter((fact): fact is string => !!fact))
  }

  const seasons = status.seasons?.filter((season) => season.status === 'Downloading') ?? []
  for (const season of seasons) {
    const progress = season.progress ?? 0
    add(-1 - season.seasonNumber, season.releaseTitle ?? '', progress, season.seasonNumber, [
      `${progress} %`,
      season.timeleft && `${season.timeleft} restant`,
    ])
  }
  if (seasons.length === 0 && status.isDownloading) {
    add(-1000, status.releaseTitle || status.title, status.progress, null, [
      `${status.progress} %`,
      status.speed,
      status.sizeLeft && `reste ${status.sizeLeft}`,
      status.timeleft && `${status.timeleft} restant`,
    ])
  }
  return { transfers, details }
}
