/**
 * Le rapprochement periodique des demandes : ce qui est arrive puis a ete supprime disparait, ce qui
 * n'est jamais arrive est renvoye au telechargement. La decision est dans request-reconcile-rules.ts ;
 * ici, les lectures et les effets. Voir docs/sorraa-integration.md (« Rapprochement des demandes »).
 *
 * Toute lecture qui echoue leve et abandonne la passe entiere, sans rien ecrire : une moitie de
 * reponse ressemble a une bibliotheque a moitie videe.
 */
import { and, eq, gte, inArray } from 'drizzle-orm'
import { db } from '@/lib/db/drizzle'
import { auditLogs, episodeBatches, mediaRequests, notificationEvents, settings, watchEvents } from '@/lib/db/schema'
import { logger } from '@/lib/logger'
import { forget } from '@/lib/cache'
import { recordAction, logAction } from '@/lib/audit'
import { getDownloadManager, getManagerKind } from '@/lib/download-managers'
import { getSorraaService, toSorraaKind, type SorraaService } from '@/lib/services/sorraa'
import { getOnyxDirectory } from '@/lib/services/onyx-directory'
import { getOnyxIntegrationConfig } from '@/lib/integrations/onyx-config'
import { notifyOnyx } from '@/lib/integrations/onyx-webhook'
import { emitRequestStatus, serializeRequest } from '@/lib/integrations/player-v1'
import {
  decide, emptyState, isConcerned, isRefusal, noteAttempt, noteOutcome, parseHoldings, parseManagerBatch, seasonsExist, titleKey,
  type ManagerTitle, type MediaType, type OnyxHoldings, type Plan, type ReconcileRow, type ReconcileState, type ResendCall, type ResendTitle,
} from './request-reconcile-rules'

const FIRST_PASS_MS = 3 * 60_000
const INTERVAL_MS = 10 * 60_000
/** Titres par question : sorraa en prend 100, Onyx 500. */
const SORRAA_BATCH = 100
const ONYX_BATCH = 400

/** 'false' coupe tout ; absent, le rapprochement tourne. Case « Rapprocher les demandes » des reglages. */
export const ENABLED_KEY = 'request_reconcile_enabled'
/** Plafond de suppressions par passe ; absent, voir `deletionLimit`. 0 : ne jamais supprimer. */
export const MAX_DELETIONS_KEY = 'request_reconcile_max_deletions'
/** Confirmations, essais et preuves d'arrivee : ils survivent a un redemarrage. */
export const STATE_KEY = 'request_reconcile_state'

type StoredRow = typeof mediaRequests.$inferSelect

const globalForReconcile = globalThis as unknown as { __requestReconcileStarted?: boolean }
let running = false
let lastSummary = ''

export function startRequestReconcile() {
  if (globalForReconcile.__requestReconcileStarted) return
  globalForReconcile.__requestReconcileStarted = true
  // Apres le demarrage : les webhooks en vol et la synchronisation de disponibilite passent d'abord.
  setTimeout(() => {
    void runReconcilePass()
    setInterval(() => void runReconcilePass(), INTERVAL_MS)
  }, FIRST_PASS_MS)
  logger.info('[RequestReconcile] Rapprochement des demandes toutes les 10 min (premiere passe dans 3 min)')
}

export async function runReconcilePass(now: number = Date.now()): Promise<void> {
  if (running) return
  running = true
  try {
    await reconcile(now)
  } catch (e) {
    // sorraa ou Onyx injoignable, reponse illisible, Onyx trop ancien, base occupee : rien n'a ete decide.
    say(`passe abandonnee, rien n'est fait : ${(e as Error).message}`, 'warn')
  } finally {
    running = false
  }
}

async function reconcile(now: number): Promise<void> {
  const config = await readConfig()
  if (!config.enabled) return

  const stored = await db.query.mediaRequests.findMany()
  const managed: Record<MediaType, boolean> = {
    movie: (await getManagerKind('movie')) === 'sorraa',
    tv: (await getManagerKind('tv')) === 'sorraa',
  }
  if (!managed.movie && !managed.tv) return
  const sorraa = await getSorraaService()
  if (!sorraa) return

  const rows = stored.map(toReconcileRow).filter((r): r is ReconcileRow => r !== null)
  const titles = new Map<string, { mediaType: MediaType; tmdbId: number }>()
  for (const row of rows) {
    if (isConcerned(row.status) && managed[row.mediaType]) titles.set(titleKey(row.mediaType, row.tmdbId), { mediaType: row.mediaType, tmdbId: row.tmdbId })
  }
  if (titles.size === 0) return

  const asked = [...titles.values()]
  const manager = await readManager(sorraa, asked)
  const onyx = await readOnyx(asked)
  const evidence = await readEvidence(rows.filter((r) => r.status < 4 && manager.get(titleKey(r.mediaType, r.tmdbId))?.absent), stored)

  const plan = decide(rows, { now, managed, manager, onyx, evidence, maxDeletions: config.maxDeletions }, config.state)
  // Les confirmations s'ecrivent avant les effets : un effet qui echoue ne les efface pas.
  await saveState(plan.state)
  await reportBlocked(plan, config.state)

  const byId = new Map(stored.map((r) => [r.id, r]))
  for (const { row, target, source } of plan.available) await markAvailable(byId.get(row.id)!, target, source)
  for (const row of plan.remove) await removeRequest(byId.get(row.id)!, plan.state)
  for (const title of plan.resend) await resendTitle(title, byId, plan.state, sorraa, now)
  summarise(plan)
}

// --- lectures ---------------------------------------------------------------------------------

/**
 * Lus en direct, sans `getSetting` : il rend la valeur par defaut quand la base ne repond pas, et
 * un etat vide ferait oublier les essais comme les preuves d'arrivee.
 */
async function readConfig(): Promise<{ enabled: boolean; maxDeletions: number | null; state: ReconcileState }> {
  const rows = await db.select({ key: settings.key, value: settings.value }).from(settings)
    .where(inArray(settings.key, [ENABLED_KEY, MAX_DELETIONS_KEY, STATE_KEY]))
  const value = (key: string) => process.env[key.toUpperCase()] || rows.find((r) => r.key === key)?.value || ''
  const max = value(MAX_DELETIONS_KEY).trim()
  return {
    enabled: value(ENABLED_KEY).trim().toLowerCase() !== 'false',
    maxDeletions: /^\d+$/.test(max) ? Number(max) : null,
    state: parseState(rows.find((r) => r.key === STATE_KEY)?.value ?? null),
  }
}

/** Un etat illisible leve : le remplacer par un etat vide oublierait ce qui a deja ete renvoye. */
function parseState(raw: string | null): ReconcileState {
  if (!raw) return emptyState()
  const state = JSON.parse(raw) as ReconcileState
  if (state?.version !== 1 || typeof state.rows !== 'object' || state.rows === null) throw new Error('etat du rapprochement illisible')
  return state
}

async function saveState(state: ReconcileState): Promise<void> {
  // Une demande sans rien a retenir n'a pas de ligne.
  const rows = Object.fromEntries(Object.entries(state.rows).filter(([, memory]) => Object.keys(memory).length > 0))
  const value = JSON.stringify({ ...state, rows })
  const updated = await db.update(settings).set({ value, updatedAt: new Date() }).where(eq(settings.key, STATE_KEY))
  if (updated.changes === 0) await db.insert(settings).values({ key: STATE_KEY, value, category: 'system', updatedAt: new Date() })
}

function toReconcileRow(row: StoredRow): ReconcileRow | null {
  const tmdbId = /^\d+$/.test(row.tmdbId) ? Number(row.tmdbId) : 0
  if (tmdbId <= 0 || (row.mediaType !== 'movie' && row.mediaType !== 'tv')) return null
  let seasons: number[] = []
  try {
    const raw = row.metadata ? (JSON.parse(row.metadata) as { seasons?: unknown }).seasons : undefined
    if (Array.isArray(raw)) {
      const numbers = raw.map((s) => (typeof s === 'number' ? s : (s as { seasonNumber?: unknown } | null)?.seasonNumber))
      // Une saison illisible rend toute la ligne « sans saison precisee » : rien ne se renvoie d'elle.
      if (numbers.every((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0)) seasons = numbers
    }
  } catch {
    seasons = [] // metadonnees illisibles : meme chose
  }
  return {
    id: row.id, mediaType: row.mediaType, tmdbId, title: row.title, status: row.status, seasons: row.mediaType === 'tv' ? seasons : [],
    userId: row.userId, requesterName: row.requesterName, requestedAt: row.requestedAt.getTime(),
  }
}

async function readManager(sorraa: SorraaService, asked: Array<{ mediaType: MediaType; tmdbId: number }>): Promise<Map<string, ManagerTitle>> {
  const out = new Map<string, ManagerTitle>()
  for (let i = 0; i < asked.length; i += SORRAA_BATCH) {
    const chunk = asked.slice(i, i + SORRAA_BATCH)
    const answer: unknown = await sorraa.queryAvailability(chunk.map((t) => ({ kind: toSorraaKind(t.mediaType), tmdbId: t.tmdbId })))
    for (const [key, title] of parseManagerBatch(answer, chunk)) out.set(key, title)
  }
  return out
}

/** null : Onyx n'est pas relie. Relie mais muet, trop ancien (404) ou illisible : leve, la passe s'arrete. */
async function readOnyx(asked: Array<{ mediaType: MediaType; tmdbId: number }>): Promise<OnyxHoldings | null> {
  const directory = await getOnyxDirectory()
  if (!directory) {
    const config = await getOnyxIntegrationConfig()
    // Des evenements partent vers un Onyx dont on ne connait pas l'adresse : il existe, on ne peut pas le lire.
    if (config.url || config.webhookUrl) throw new Error('Onyx est relie mais ne peut pas etre lu (adresse ou cle manquante)')
    return null
  }
  const all: OnyxHoldings = { movies: new Map(), shows: new Map(), unidentified: { movies: [], shows: [] } }
  for (let i = 0; i < asked.length; i += ONYX_BATCH) {
    const chunk = asked.slice(i, i + ONYX_BATCH)
    const question = {
      movies: chunk.filter((t) => t.mediaType === 'movie').map((t) => t.tmdbId),
      shows: chunk.filter((t) => t.mediaType === 'tv').map((t) => t.tmdbId),
    }
    const part = parseHoldings(await directory.holdings(question), question)
    for (const [id, files] of part.movies) all.movies.set(id, files)
    for (const [id, seasons] of part.shows) all.shows.set(id, seasons)
    all.unidentified = part.unidentified
  }
  return all
}

const ARRIVAL_EVENTS = ['MEDIA_AVAILABLE', 'SEASON_PARTIALLY_AVAILABLE', 'EPISODE_AVAILABLE']
// STORAGE_DELETE : le gestionnaire de stockage (d'Onyx ou de MediaHub). Ce qu'un administrateur a
// supprime ne se retelecharge pas parce qu'une demande du titre a survecu.
const REMOVAL_ACTIONS = ['MEDIA_DELETE', 'SORRAA_MEDIA_DELETED', 'STORAGE_DELETE']

/**
 * Ce que MediaHub garde d'une arrivee passee, pour les demandes qu'on serait tente de renvoyer. Un
 * statut 2 ou 3 ne prouve rien : `request_changed` fait redescendre une demande dont le fichier a
 * disparu. `processedAt` n'est pas un indice, il dit seulement que la demande a ete approuvee.
 */
async function readEvidence(rows: ReconcileRow[], stored: StoredRow[]): Promise<Map<number, string>> {
  const evidence = new Map<number, string>()
  if (rows.length === 0) return evidence
  const ids = [...new Set(rows.map((r) => String(r.tmdbId)))]
  const since = new Date(Math.min(...rows.map((r) => r.requestedAt)))
  const [events, removals, plays] = await Promise.all([
    db.select({ tmdbId: notificationEvents.tmdbId, mediaType: notificationEvents.mediaType, at: notificationEvents.createdAt }).from(notificationEvents)
      .where(and(inArray(notificationEvents.event, ARRIVAL_EVENTS), inArray(notificationEvents.tmdbId, ids))),
    db.select({ tmdbId: auditLogs.entityId, details: auditLogs.details, at: auditLogs.createdAt }).from(auditLogs)
      .where(and(inArray(auditLogs.action, REMOVAL_ACTIONS), inArray(auditLogs.entityId, ids))),
    db.select({ tmdbId: watchEvents.tmdbId, itemType: watchEvents.itemType, itemName: watchEvents.itemName, seriesName: watchEvents.seriesName, at: watchEvents.playedAt })
      .from(watchEvents).where(gte(watchEvents.playedAt, since)),
  ])
  const full = new Map(stored.map((r) => [r.id, r]))
  for (const row of rows) {
    const id = String(row.tmdbId)
    const title = row.title.trim().toLowerCase()
    const after = (at: Date) => at.getTime() >= row.requestedAt
    const request = full.get(row.id)
    const why =
      request?.isOnEmby || request?.embyItemId ? 'vue sur le serveur de médias'
      : events.some((e) => e.tmdbId === id && e.mediaType === row.mediaType && after(e.at)) ? 'notification de disponibilité'
      : plays.some((p) => after(p.at) && (row.mediaType === 'tv'
          ? p.seriesName?.trim().toLowerCase() === title || (p.tmdbId === id && p.itemType !== 'Movie')
          : p.itemType === 'Movie' && (p.tmdbId === id || p.itemName?.trim().toLowerCase() === title))) ? 'lecture'
      : removals.some((r) => r.tmdbId === id && after(r.at) && (r.details ?? '').includes(`"mediaType":"${row.mediaType}"`)) ? 'suppression'
      : null
    if (why) evidence.set(row.id, why)
  }
  return evidence
}

// --- effets -----------------------------------------------------------------------------------

/** La demande n'a pas bouge depuis la lecture de la passe : approuvee, refusee ou redemandee, on la laisse. */
async function unchanged(row: StoredRow): Promise<boolean> {
  const current = await db.query.mediaRequests.findFirst({ where: eq(mediaRequests.id, row.id) })
  return !!current && current.status === row.status && current.metadata === row.metadata && current.updatedAt.getTime() === row.updatedAt.getTime()
}

function forgetAvailability(row: StoredRow) {
  forget(`media_availability_${row.mediaType}_${row.tmdbId}`)
}

async function markAvailable(row: StoredRow, target: number, source: string): Promise<void> {
  try {
    if (!(await unchanged(row))) return
    if (target === 5) {
      // Une arrivee d'il y a six mois ne se notifie pas : l'evenement est pose comme deja envoye, et
      // l'AvailabilityPoller, qui releve les statuts 5 toutes les 30 s, le prend pour un doublon.
      const { seedExistingEvents } = await import('@/lib/notifications-v2/store')
      await seedExistingEvents([row.id])
    }
    await recordAction(null, 'REQUEST_AUTO_AVAILABLE', 'MediaRequest', String(row.id), { source, from: row.status, to: target, request: row })
    await db.update(mediaRequests).set({ status: target, updatedAt: new Date() }).where(and(eq(mediaRequests.id, row.id), eq(mediaRequests.status, row.status)))
    forgetAvailability(row)
    await emitRequestStatus([row.id], row.status)
    logger.info(`[RequestReconcile] Demande #${row.id} « ${row.title} » : statut ${row.status} -> ${target} (${source})`)
  } catch (e) {
    logger.error(`[RequestReconcile] Demande #${row.id} non mise a jour:`, (e as Error).message)
  }
}

async function removeRequest(row: StoredRow, state: ReconcileState): Promise<void> {
  try {
    if (!(await unchanged(row))) return
    // La trace d'abord, avec la ligne entiere : sans elle, pas de suppression.
    await recordAction(null, 'REQUEST_AUTO_DELETE', 'MediaRequest', String(row.id), {
      tmdbId: row.tmdbId, mediaType: row.mediaType, title: row.title, reason: 'arrivée puis supprimée de la bibliothèque', request: row,
    })
    const deleted = await db.delete(mediaRequests).where(and(eq(mediaRequests.id, row.id), eq(mediaRequests.status, row.status)))
    if (deleted.changes === 0) return
    delete state.rows[row.id]
    await saveState(state)
    notifyOnyx('request.deleted', { request: serializeRequest(row, { withRequester: true }), requesterId: row.userId })
    forgetAvailability(row)
    await forgetTitle(row)
    logger.info(`[RequestReconcile] Demande #${row.id} « ${row.title} » supprimee : arrivee, puis plus dans la bibliotheque`)
  } catch (e) {
    logger.error(`[RequestReconcile] Demande #${row.id} non supprimee:`, (e as Error).message)
  }
}

/**
 * Les cles anti-doublon du titre ne s'oublient qu'avec sa derniere demande : elles couvrent tous les
 * demandeurs, les oublier plus tot renverrait « disponible » a ceux dont la demande reste.
 */
async function forgetTitle(row: StoredRow): Promise<void> {
  const left = await db.query.mediaRequests.findFirst({ where: eq(mediaRequests.tmdbId, row.tmdbId) })
  if (left) return
  const { purgeNotifDedupForTmdbId } = await import('@/lib/notifications-v2/bootstrap')
  await purgeNotifDedupForTmdbId(row.tmdbId)
  await db.delete(episodeBatches).where(eq(episodeBatches.tmdbId, row.tmdbId))
}

async function resendTitle(title: ResendTitle, byId: Map<number, StoredRow>, state: ReconcileState, sorraa: SorraaService, now: number): Promise<void> {
  const ids = title.calls.flatMap((c) => c.rows.map((r) => r.id))
  try {
    for (const id of ids) if (!(await unchanged(byId.get(id)!))) return
    noteAttempt(state, ids, now)
    await saveState(state)

    if (title.mediaType === 'tv') {
      const { getTmdbService } = await import('@/lib/services/tmdb')
      const details = await (await getTmdbService())?.getDetails(title.tmdbId, 'tv')
      if (!details) throw new Error('TMDB ne repond pas, les saisons ne peuvent pas etre verifiees')
      if (!seasonsExist(title.seasons, details.seasons)) {
        await close(title, ids, state, 'refused', 'une saison demandée n’existe pas chez TMDB')
        return
      }
    }
    // Relu juste avant : quelqu'un a pu le redemander entre-temps.
    const fresh = await readManager(sorraa, [title])
    if (!fresh.get(titleKey(title.mediaType, title.tmdbId))?.absent) return

    for (const call of title.calls) {
      if (!(await resendCall(title, call, byId, state))) return
    }
  } catch (e) {
    logger.warn(`[RequestReconcile] « ${title.title} » non renvoye, essai compte:`, (e as Error).message)
  }
}

/** Un appel par demandeur, sans la notification « demandé » : la demande existe deja. Faux : le titre s'arrete la. */
async function resendCall(title: ResendTitle, call: ResendCall, byId: Map<number, StoredRow>, state: ReconcileState): Promise<boolean> {
  const ids = call.rows.map((r) => r.id)
  const stored = ids.map((id) => byId.get(id)!)
  await recordAction(null, 'REQUEST_AUTO_RESEND', 'MediaRequest', String(ids[0]), {
    tmdbId: title.tmdbId, mediaType: title.mediaType, title: title.title, seasons: call.seasons, attempt: state.rows[ids[0]]?.tries?.count, requests: stored,
  })
  const outcome = await (await getDownloadManager(title.mediaType)).addRequest({
    tmdbId: title.tmdbId,
    mediaType: title.mediaType,
    title: title.title,
    seasons: title.mediaType === 'tv' ? call.seasons : undefined,
    requester: { id: call.requester.userId !== null ? String(call.requester.userId) : '', name: call.requester.name ?? '' },
  })

  if (!outcome.ok) {
    // Refuser apres avoir ajoute la serie : sorraa la suit alors sur toutes ses saisons.
    const added = title.mediaType === 'tv' && !(await readManager(getSorraaOrThrow(await getSorraaService()), [title])).get(titleKey('tv', title.tmdbId))?.absent
    if (added) {
      logger.error(`[RequestReconcile] sorraa a refuse « ${title.title} » mais l'a ajoutee : verifier les saisons suivies dans sorraa`)
      await close(title, ids, state, 'refused', `refusée après ajout de la série : ${outcome.error}`)
    } else if (isRefusal(outcome.status)) {
      await close(title, ids, state, 'refused', outcome.error)
    } else {
      logger.warn(`[RequestReconcile] « ${title.title} » non renvoye (${outcome.status}), essai compte: ${outcome.error}`)
    }
    return false
  }
  if (outcome.existing) {
    await close(title, ids, state, 'existing', 'sorraa répond « déjà demandée » : rien n’a été relancé')
    return true
  }

  noteOutcome(state, ids, 'resent')
  await saveState(state)
  for (const row of stored) {
    await db.update(mediaRequests)
      .set({ externalId: outcome.externalId ?? row.externalId, updatedAt: new Date() })
      .where(and(eq(mediaRequests.id, row.id), eq(mediaRequests.status, row.status)))
    forgetAvailability(row)
  }
  await emitRequestStatus(ids)
  logger.info(`[RequestReconcile] « ${title.title} »${call.seasons.length ? ` saison ${call.seasons.join(', ')}` : ''} renvoye au telechargement (${outcome.externalId})`)
  return true
}

function getSorraaOrThrow(sorraa: SorraaService | null): SorraaService {
  if (!sorraa) throw new Error('sorraa n’est plus configure')
  return sorraa
}

async function close(title: ResendTitle, ids: number[], state: ReconcileState, outcome: 'existing' | 'refused', reason: string): Promise<void> {
  noteOutcome(state, ids, outcome)
  await saveState(state)
  await logAction(null, 'REQUEST_AUTO_RESEND_CLOSED', 'MediaRequest', String(ids[0]), { tmdbId: title.tmdbId, mediaType: title.mediaType, title: title.title, requests: ids, reason })
  logger.warn(`[RequestReconcile] « ${title.title} » ne sera plus renvoye : ${reason}`)
}

// --- journal ----------------------------------------------------------------------------------

/** Le plafond s'annonce dans l'audit une fois par episode, et dans le journal quand le compte change. */
async function reportBlocked(plan: Plan, previous: ReconcileState): Promise<void> {
  if (!plan.blocked) return
  const { why, count, limit, rows } = plan.blocked
  if (why === 'too_many' && previous.blockedSince === undefined) {
    await logAction(null, 'REQUEST_RECONCILE_BLOCKED', 'MediaRequest', '', {
      count, limit, requests: rows.map((r) => ({ id: r.id, mediaType: r.mediaType, tmdbId: r.tmdbId, title: r.title, seasons: r.seasons, status: r.status })),
    })
  }
}

function summarise(plan: Plan): void {
  const kept = Object.entries(plan.kept).map(([why, n]) => `${why} : ${n}`).join(' ; ')
  const { gone, never, present } = plan.confirming
  const blocked = plan.blocked?.why === 'empty_manager'
    ? `AUCUNE ACTION : sorraa ne connait aucun des ${plan.blocked.count} titres demandes, sa base semble vide`
    : plan.blocked
      ? `AUCUNE SUPPRESSION : ${plan.blocked.count} demandes semblent parties, le plafond est ${plan.blocked.limit} (reglage ${MAX_DELETIONS_KEY})`
      : ''
  const line = `${blocked ? `${blocked}. ` : ''}en confirmation : ${gone} a supprimer, ${never} a renvoyer, ${present} disponibles. Laissees : ${kept || 'aucune'}`
  say(line, plan.blocked ? 'warn' : 'info')
}

/** Une passe toutes les dix minutes : le journal ne redit que ce qui change. */
function say(line: string, level: 'info' | 'warn'): void {
  if (line === lastSummary) return
  lastSummary = line
  logger[level](`[RequestReconcile] ${line}`)
}
