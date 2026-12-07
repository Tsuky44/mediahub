'use client'

import { useDownloadStatus } from '../../_hooks/useDownloadStatus'
import { transfersOf } from '../../_utils/legacy-transfers'
import { TransferList } from '../TransferList'

interface MediaDownloadProgressBarProps {
  tmdbId: number
  mediaType: 'movie' | 'tv'
  tvdbId?: number
  title?: string
}

/** Au-delà, la fiche compte le reste : la fenêtre de statut les montre toutes. */
const MAX_SHOWN = 3

/**
 * Où en est ce qui se télécharge pour le titre : une ligne par release, sur le parcours demandé,
 * téléchargement, import, disponible. Rien tant que rien n'est en route.
 */
export function MediaDownloadProgressBar({
  tmdbId,
  mediaType,
  tvdbId,
  title,
}: MediaDownloadProgressBarProps) {
  const { status, loading } = useDownloadStatus(tmdbId, mediaType, tvdbId, title)
  if (loading || !status) return null

  const { transfers, details } = transfersOf(status)
  // Ce qui est arrivé depuis moins de dix heures reste là, avec le temps mis à chaque étape.
  const finished = status.finished ?? []
  if (transfers.length === 0 && finished.length === 0) return null

  return (
    <div className="w-full max-w-xl bg-white/5 border border-white/10 rounded-2xl p-4 animate-in fade-in slide-in-from-top-2 duration-300">
      <TransferList transfers={transfers} finished={finished} detailsById={details} max={MAX_SHOWN} />
    </div>
  )
}
