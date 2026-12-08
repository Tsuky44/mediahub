/**
 * Le decoupage en saisons d'une serie, choisi par MediaHub (ADR 0070 de sorraa) : il numerote les
 * saisons des demandes, de la fiche et de ce que l'API joueur rend a Onyx.
 *
 * Pour une serie :
 * - Sonarr : toujours l'ordre de diffusion, il ne connait que lui ;
 * - sorraa a la serie : son `episodeGroupId` fait foi, et la table le retient (`manager`) ;
 * - sinon l'ordre deja retenu (table `series_episode_orders`) ;
 * - sinon la regle par defaut (`rule.ts`), retenue des la premiere demande (`default`).
 *
 * Rien ici ne leve d'erreur : TMDB ou sorraa muets donnent l'ordre de diffusion, sans le retenir.
 */
import { eq } from 'drizzle-orm'
import { db } from '@/lib/db/drizzle'
import { seriesEpisodeOrders } from '@/lib/db/schema'
import { getManagerKind } from '@/lib/download-managers'
import { getMediaAvailability, type MediaAvailability } from '@/lib/services/media-status'
import { getTmdbService } from '@/lib/services/tmdb'
import { logger } from '@/lib/logger'
import {
  AIRED_ORDER,
  candidateGroups,
  chooseDefaultOrder,
  orderOfGroup,
  type EpisodeOrder,
  type TmdbAiredSeason,
  type TmdbEpisodeGroupDetail,
  type TmdbEpisodeGroupSummary,
} from './rule'
import { planOrder, type EpisodeOrderSource, type RequestOrderPlan, type ResolvedFrom } from './plan'

export { AIRED_ORDER, episodesOfGroupSeason, type EpisodeOrder, type OrderedSeason, type TmdbEpisodeGroupDetail } from './rule'

export type { EpisodeOrderSource, RequestOrderPlan, ResolvedFrom } from './plan'

export interface ResolvedEpisodeOrder {
  order: EpisodeOrder
  from: ResolvedFrom
  /** Detail TMDB du groupe suivi ; absent pour l'ordre de diffusion ou si TMDB n'a pas repondu. */
  group?: TmdbEpisodeGroupDetail
}

/** Identifiant de groupe acceptable (sorraa : 64 caracteres au plus, `""` pour la diffusion). */
export function isEpisodeGroupId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 64 && /^[A-Za-z0-9]*$/.test(value)
}

export async function storedEpisodeOrder(tmdbId: number): Promise<{ groupId: string; source: EpisodeOrderSource } | null> {
  const [row] = await db.select().from(seriesEpisodeOrders).where(eq(seriesEpisodeOrders.tmdbId, tmdbId)).limit(1)
  return row ? { groupId: row.groupId, source: row.source } : null
}

/** Retient l'ordre d'une serie ; n'ecrit que s'il change. */
export async function rememberEpisodeOrder(tmdbId: number, groupId: string, source: EpisodeOrderSource): Promise<void> {
  const current = await storedEpisodeOrder(tmdbId)
  if (current && current.groupId === groupId && current.source === source) return
  const updatedAt = new Date()
  await db.insert(seriesEpisodeOrders)
    .values({ tmdbId, groupId, source, updatedAt })
    .onConflictDoUpdate({ target: seriesEpisodeOrders.tmdbId, set: { groupId, source, updatedAt } })
}

/**
 * L'ordre que sorraa annonce pour la serie (`episodeGroupId` de sa disponibilite) ; undefined
 * quand il ne l'a pas. Une serie qu'il a sans le champ (sorraa d'avant les groupes) suit la diffusion.
 */
export function managerGroupOf(availability: MediaAvailability | null | undefined): string | undefined {
  const details = availability?.details as { inLibrary?: unknown; state?: unknown; episodeGroupId?: unknown } | undefined
  if (!details || details.inLibrary !== true || details.state === 'absent') return undefined
  return typeof details.episodeGroupId === 'string' ? details.episodeGroupId : ''
}

async function loadGroup(groupId: string): Promise<TmdbEpisodeGroupDetail | undefined> {
  const tmdb = await getTmdbService()
  if (!tmdb) return undefined
  const detail = await tmdb.getEpisodeGroup(groupId) as TmdbEpisodeGroupDetail | null
  return detail && Array.isArray(detail.groups) ? detail : undefined
}

/** L'ordre d'un groupe, decrit d'apres TMDB ; sans TMDB, le groupe sans nom ni saisons. */
export async function describeEpisodeOrder(groupId: string): Promise<{ order: EpisodeOrder; group?: TmdbEpisodeGroupDetail }> {
  if (!groupId) return { order: AIRED_ORDER }
  try {
    const group = await loadGroup(groupId)
    if (group) return { order: orderOfGroup({ ...group, id: groupId }), group }
  } catch (e) {
    logger.warn(`[EpisodeOrder] Groupe ${groupId} illisible chez TMDB:`, (e as Error).message)
  }
  return { order: { groupId, name: null, seasons: [] } }
}

/**
 * La regle par defaut pour une serie, d'apres TMDB. null si TMDB ne repond pas : rien n'est alors
 * decide, ni retenu.
 */
export async function defaultEpisodeOrder(tmdbId: number): Promise<{ order: EpisodeOrder; group?: TmdbEpisodeGroupDetail } | null> {
  const tmdb = await getTmdbService()
  if (!tmdb) return null
  try {
    const [details, listed] = await Promise.all([tmdb.getDetails(tmdbId, 'tv'), tmdb.getEpisodeGroups(tmdbId)])
    const aired = (details?.seasons ?? null) as TmdbAiredSeason[] | null
    if (!aired) return null
    const summaries = (listed?.results ?? []) as TmdbEpisodeGroupSummary[]
    const candidates = candidateGroups(summaries)
    const loaded = await Promise.all(candidates.map((c) => loadGroup(c.id).then((g) => [c.id, g] as const)))
    const groups = new Map<string, TmdbEpisodeGroupDetail>()
    for (const [id, g] of loaded) if (g) groups.set(id, g)
    const order = chooseDefaultOrder(aired, summaries, groups)
    return { order, group: order.groupId ? groups.get(order.groupId) : undefined }
  } catch (e) {
    logger.warn(`[EpisodeOrder] Regle par defaut impossible pour la serie ${tmdbId}:`, (e as Error).message)
    return null
  }
}

/**
 * L'ordre d'une serie. `availability` : sa disponibilite si elle est deja lue (evite de relire
 * sorraa). Un ordre lu chez sorraa est retenu au passage.
 */
export async function resolveEpisodeOrder(tmdbId: number, options: { availability?: MediaAvailability | null } = {}): Promise<ResolvedEpisodeOrder> {
  try {
    if ((await getManagerKind('tv')) !== 'sorraa') return { order: AIRED_ORDER, from: 'arr' }

    const availability = options.availability !== undefined
      ? options.availability
      : await getMediaAvailability(tmdbId, 'tv').catch(() => null)
    const managed = managerGroupOf(availability)
    if (managed !== undefined) {
      await rememberEpisodeOrder(tmdbId, managed, 'manager').catch((e) => {
        logger.warn(`[EpisodeOrder] Ordre de la serie ${tmdbId} non retenu:`, (e as Error).message)
      })
      return { ...(await describeEpisodeOrder(managed)), from: 'manager' }
    }

    const stored = await storedEpisodeOrder(tmdbId)
    if (stored) return { ...(await describeEpisodeOrder(stored.groupId)), from: 'stored' }

    const fallback = await defaultEpisodeOrder(tmdbId)
    return fallback ? { ...fallback, from: 'default' } : { order: AIRED_ORDER, from: 'none' }
  } catch (e) {
    logger.warn(`[EpisodeOrder] Ordre de la serie ${tmdbId} illisible:`, (e as Error).message)
    return { order: AIRED_ORDER, from: 'none' }
  }
}

/** Pour une demande de serie : l'ordre a envoyer a sorraa et a retenir (`planOrder`). */
export async function planRequestOrder(tmdbId: number, explicit?: string): Promise<RequestOrderPlan | { error: string }> {
  if ((await getManagerKind('tv')) !== 'sorraa') return planOrder('arr', '', explicit)
  const resolved = await resolveEpisodeOrder(tmdbId)
  return planOrder(resolved.from, resolved.order.groupId, explicit)
}
