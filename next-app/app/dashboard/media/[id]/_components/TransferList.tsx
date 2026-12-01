'use client'

import { Fragment } from 'react'
import { Check, Pause, X } from 'lucide-react'
import type { FinishedTransfer, Transfer, TransferState, TransferStep } from '@/lib/download-managers/transfer'
import { TRANSFER_STEPS, arrivedText, describeRecap, describeTransfer, finishedOrigin, originOf, stepIndex, unitLabel } from '@/lib/download-managers/transfer-text'

type DotState = 'done' | 'todo' | TransferState

const DOT: Record<DotState, string> = {
  done: 'bg-emerald-500 border-emerald-500 text-black',
  active: 'bg-amber-500 border-amber-500 text-black',
  waiting: 'bg-transparent border-amber-500 text-amber-500',
  stuck: 'bg-amber-500/25 border-amber-500 text-amber-400',
  failed: 'bg-red-500 border-red-500 text-white',
  todo: 'bg-transparent border-white/15 text-transparent',
}

const BAR: Record<TransferState, string> = {
  active: 'bg-amber-500',
  waiting: 'bg-amber-500/60',
  stuck: 'bg-amber-500/60',
  failed: 'bg-red-500',
}

const INK: Record<DotState, string> = {
  done: 'text-emerald-400',
  active: 'text-amber-400',
  waiting: 'text-amber-400',
  stuck: 'text-amber-400',
  failed: 'text-red-400',
  todo: 'text-gray-600',
}

const STATE_WORD: Record<DotState, string> = {
  done: 'fait',
  active: 'en cours',
  waiting: 'en attente',
  stuck: 'bloqué',
  failed: 'échoué',
  todo: 'à venir',
}

function Dot({ state }: { state: DotState }) {
  return (
    <span className={`relative flex h-4 w-4 shrink-0 items-center justify-center rounded-full border-2 ${DOT[state]}`}>
      {state === 'active' && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-400 opacity-50" />}
      {state === 'done' && <Check className="h-2.5 w-2.5" strokeWidth={4} />}
      {state === 'stuck' && <Pause className="h-2 w-2" strokeWidth={4} />}
      {state === 'failed' && <X className="h-2.5 w-2.5" strokeWidth={4} />}
    </span>
  )
}

/**
 * Le parcours en quatre points : demandé, téléchargement, import, disponible. Le trait qui part
 * de l'étape en cours est sa barre de progression ; ceux d'avant sont pleins, ceux d'après vides.
 * L'état d'un point se lit à sa forme (coché, plein, creux, pause, croix) autant qu'à sa couleur.
 */
export function TransferTrack({ step, state, progress, labels = true }: {
  /** `available` : la release est arrivée, les quatre étapes sont franchies. */
  step: TransferStep | 'available'
  state: TransferState
  /** 0 à 100, l'avancement de l'étape en cours. */
  progress: number
  labels?: boolean
}) {
  const current = stepIndex(step)
  const dot = (i: number): DotState => (i < current ? 'done' : i > current ? 'todo' : state)
  const fill = (i: number) => (i < current ? 100 : i > current ? 0 : Math.min(Math.max(progress, 0), 100))
  const summary = current >= TRANSFER_STEPS.length
    ? 'Étape : Disponible, fait'
    : `Étape : ${TRANSFER_STEPS[current]}, ${STATE_WORD[state]}${state === 'active' ? `, ${Math.round(progress)} %` : ''}`

  const last = TRANSFER_STEPS.length - 1

  return (
    <div role="img" aria-label={summary}>
      <div className="flex items-center">
        {TRANSFER_STEPS.map((label, i) => (
          <Fragment key={label}>
            <span className="flex shrink-0" title={`${label} : ${STATE_WORD[dot(i)]}`}>
              <Dot state={dot(i)} />
            </span>
            {i < last && (
              <div className="mx-1 h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-white/10">
                <div
                  className={`h-full rounded-full transition-[width] duration-1000 ease-linear ${i < current ? 'bg-emerald-500' : BAR[state]}`}
                  style={{ width: `${fill(i)}%` }}
                />
              </div>
            )}
          </Fragment>
        ))}
      </div>
      {labels && (
        // Chaque nom sous son point : les deux du bord s'alignent dessus, les deux du milieu se
        // centrent, quelle que soit la largeur (une carte de téléphone fait 290 px).
        <div className="relative mt-1.5 h-4" aria-hidden="true">
          {TRANSFER_STEPS.map((label, i) => (
            <span
              key={label}
              className={`absolute top-0 max-w-[32%] truncate text-[10px] font-bold ${INK[dot(i)]} ${i === 0 ? 'left-0' : i === last ? 'right-0' : '-translate-x-1/2'}`}
              style={i > 0 && i < last ? { left: `calc(8px + (100% - 16px) * ${i} / ${last})` } : undefined}
            >
              {label}
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

/** Une release sur son parcours : son nom, ses quatre points, ses chiffres. */
export function TransferCard({ transfer, details, origin = false }: {
  transfer: Transfer
  /** Remplace les chiffres calculés (suivi Radarr/Sonarr, déjà mis en forme). */
  details?: string[]
  /** Montre l'indexeur, le client et le protocole (fenêtre de détail). */
  origin?: boolean
}) {
  const text = describeTransfer(transfer)
  const lines = details ?? text.details
  const unit = unitLabel(transfer)
  const from = origin ? originOf(transfer) : ''
  const failed = transfer.state === 'failed'

  return (
    <div className="space-y-2.5">
      <div className="flex items-baseline justify-between gap-3">
        <p className="min-w-0 truncate text-[11px] text-gray-400" title={transfer.releaseName}>
          {unit && <span className="mr-2 font-bold text-white">{unit}</span>}
          <span className="font-mono text-gray-500">{transfer.releaseName}</span>
        </p>
        <span className={`shrink-0 text-xs font-bold ${INK[transfer.state]}`}>{text.label}</span>
      </div>
      <TransferTrack step={transfer.step} state={transfer.state} progress={transfer.progress} />
      {lines.length > 0 && <p className="text-[10px] text-gray-400">{lines.join(' • ')}</p>}
      {text.note && (
        <p className={`truncate text-[10px] ${failed ? 'text-red-400' : 'text-gray-500'}`} title={text.note}>{text.note}</p>
      )}
      {from && <p className="truncate text-[10px] text-gray-600">{from}</p>}
    </div>
  )
}

/**
 * Une release arrivée depuis peu : les quatre étapes franchies, le temps mis à chacune et en
 * tout, et quand elle est arrivée. Elle reste là dix heures (FINISHED_FOR_MS) : on retrouve ce
 * qui s'est passé sans avoir eu l'écran sous les yeux.
 */
export function FinishedCard({ finished, origin = false }: { finished: FinishedTransfer; origin?: boolean }) {
  const unit = unitLabel(finished)
  const from = origin ? finishedOrigin(finished) : ''
  return (
    <div className="space-y-2.5">
      <div className="flex items-baseline justify-between gap-3">
        <p className="min-w-0 truncate text-[11px] text-gray-400" title={finished.releaseName}>
          {unit && <span className="mr-2 font-bold text-white">{unit}</span>}
          <span className="font-mono text-gray-500">{finished.releaseName}</span>
        </p>
        <span className="shrink-0 text-xs font-bold text-emerald-400">Disponible</span>
      </div>
      <TransferTrack step="available" state="active" progress={100} />
      <p className="text-[10px] text-gray-400">{describeRecap(finished).join(' • ')}</p>
      <p className="truncate text-[10px] text-gray-500">{arrivedText(finished)}</p>
      {from && <p className="truncate text-[10px] text-gray-600">{from}</p>}
    </div>
  )
}

/**
 * Les releases d'un titre : celles en route, puis celles arrivées depuis peu. Au-delà de `max`,
 * le reste est compté.
 */
export function TransferList({ transfers, finished = [], detailsById, max, origin }: {
  transfers: Transfer[]
  finished?: FinishedTransfer[]
  detailsById?: Map<number, string[]>
  max?: number
  origin?: boolean
}) {
  const shown = max ? transfers.slice(0, max) : transfers
  const room = max ? Math.max(max - shown.length, 0) : finished.length
  const shownFinished = finished.slice(0, room)
  const hidden = transfers.length - shown.length
  const hiddenFinished = finished.length - shownFinished.length
  return (
    <div className="space-y-4 divide-y divide-white/5 [&>*:not(:first-child)]:pt-4">
      {shown.map((transfer) => (
        <TransferCard key={transfer.id} transfer={transfer} details={detailsById?.get(transfer.id)} origin={origin} />
      ))}
      {shownFinished.map((item) => (
        <FinishedCard key={`done-${item.id}`} finished={item} origin={origin} />
      ))}
      {hidden > 0 && (
        <p className="text-[10px] font-semibold text-gray-500">
          + {hidden} autre{hidden > 1 ? 's' : ''} release{hidden > 1 ? 's' : ''} en route
        </p>
      )}
      {hiddenFinished > 0 && (
        <p className="text-[10px] font-semibold text-gray-500">
          + {hiddenFinished} autre{hiddenFinished > 1 ? 's' : ''} release{hiddenFinished > 1 ? 's' : ''} arrivée{hiddenFinished > 1 ? 's' : ''} depuis peu
        </p>
      )}
    </div>
  )
}
