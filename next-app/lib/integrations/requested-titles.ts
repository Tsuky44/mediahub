import { and, inArray } from 'drizzle-orm'
import { db } from '@/lib/db/drizzle'
import { mediaRequests } from '@/lib/db/schema'
import { AWAITED_STATUSES, readsRequestState, summariseRequested, type RequestedTitle } from './requested-availability'

/**
 * Ce qui est demande d'un lot de titres, pour un lecteur qui sait lire `requestState` ; vide sinon.
 * Un Onyx d'avant ce champ prendrait un « en attente » venu d'une vieille demande pour le statut du
 * gestionnaire, et retirerait « Lire » a un titre qu'il a en bibliotheque. Il garde les statuts
 * d'avant : MediaHub et Onyx se mettent a jour dans l'ordre qu'on veut.
 */
export async function requestedFor(request: Request, items: Array<{ tmdbId: number }>): Promise<Map<string, RequestedTitle>> {
  return readsRequestState(request.headers.get('x-player-features')) ? requestedTitles(items) : new Map()
}

/**
 * Ce qui est demande d'un lot de titres, en une seule requete pour tout le lot (index sur tmdb_id).
 * Une base qui ne repond pas laisse les statuts du gestionnaire : on ne degrade rien sur une panne.
 */
export async function requestedTitles(items: Array<{ tmdbId: number }>): Promise<Map<string, RequestedTitle>> {
  const ids = [...new Set(items.map((item) => String(item.tmdbId)))]
  if (ids.length === 0) return new Map()
  try {
    const rows = await db
      .select({ tmdbId: mediaRequests.tmdbId, mediaType: mediaRequests.mediaType, status: mediaRequests.status, metadata: mediaRequests.metadata })
      .from(mediaRequests)
      .where(and(inArray(mediaRequests.tmdbId, ids), inArray(mediaRequests.status, AWAITED_STATUSES)))
    return summariseRequested(rows)
  } catch (e) {
    console.error('[PlayerV1] Demandes illisibles, disponibilité du gestionnaire seule :', e)
    return new Map()
  }
}
