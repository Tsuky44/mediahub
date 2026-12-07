/**
 * Relais sorraa -> Onyx : construit le `media.imported` envoye a Onyx depuis un webhook sorraa.
 * Contrat Onyx : project playeur/contract/mediahub/event_media_imported.json et event_media_renamed.json.
 * Ordre des episodes et renommages : ADR 0069 de sorraa (evenement `renamed` de son ADR 0043).
 */
import type { SorraaRequestState } from '@/lib/services/sorraa'

export interface SorraaUnit { id: number; kind: string; season?: number; episode?: number; title?: string }

/** Un fichier qu'un renommage a deplace (`renames` d'un `renamed`). */
export interface SorraaRename {
  path?: string
  absolutePath?: string
  previousPath?: string
  previousAbsolutePath?: string
  unit?: SorraaUnit
}

export interface SorraaWebhookPayload {
  id: number
  event: string
  at: string
  message?: string
  quality?: string
  release?: string
  /** Relatif au dossier racine de la version */
  path?: string
  /** Chemin absolu du fichier (sorraa recent) ; sinon `path` est relatif au dossier racine */
  absolutePath?: string
  /** `renamed` d'un seul fichier : ancien emplacement, relatif au meme dossier racine */
  previousPath?: string
  /** `renamed` d'un seul fichier : ancien emplacement, absolu */
  previousAbsolutePath?: string
  /** `renamed` : chaque fichier deplace par la passe (un evenement par serie et par passe) */
  renames?: SorraaRename[]
  media?: {
    id: number
    kind: 'movie' | 'series'
    tmdbId: number
    title: string
    /** Series : groupe d'episodes TMDB qui numerote les fichiers, `""` pour l'ordre de diffusion */
    episodeGroupId?: string
  }
  unit?: SorraaUnit
  requests?: Array<{
    id: number
    state: SorraaRequestState
    seasons?: Array<{ number: number; state: SorraaRequestState }>
  }>
}

export interface OnyxImportedData {
  tmdbId: number
  mediaType: 'movie' | 'tv'
  seasons?: number[]
  paths: string[]
  settled?: true
  episodeGroupId?: string
  previousPaths?: string[]
}

/** Transforme un chemin relatif de sorraa en absolu (SorraaService.resolveAbsolutePath). */
export type SorraaPathResolver = (mediaId: number, relativePath: string) => Promise<string>

/** Chemin absolu s'il est fourni, sinon le relatif resolu ; le relatif tel quel si la resolution echoue. */
export async function resolveSorraaPath(
  mediaId: number,
  absolutePath: string | undefined,
  relativePath: string | undefined,
  resolve: SorraaPathResolver | null,
  onError?: (e: unknown) => void
): Promise<string | undefined> {
  if (absolutePath) return absolutePath
  if (!relativePath) return undefined
  if (!resolve) return relativePath
  try {
    return await resolve(mediaId, relativePath)
  } catch (e) {
    onError?.(e)
    return relativePath
  }
}

/** `episodeGroupId` seulement si sorraa l'annonce pour une serie (`""` compris). */
function episodeGroup(payload: SorraaWebhookPayload): { episodeGroupId?: string } {
  const media = payload.media
  if (media?.kind !== 'series' || typeof media.episodeGroupId !== 'string') return {}
  return { episodeGroupId: media.episodeGroupId }
}

/**
 * `imported` / `upgraded` : chemin du fichier importe. `settled` : sorraa ne signale un import qu'une
 * fois le fichier place et verifie. Onyx peut le regarder tout de suite, sans le delai qu'il laisse a
 * Radarr et Sonarr pour finir.
 */
export function onyxImportedFromImport(payload: SorraaWebhookPayload, path: string | undefined): OnyxImportedData {
  const media = payload.media!
  return {
    tmdbId: media.tmdbId,
    mediaType: media.kind === 'series' ? 'tv' : 'movie',
    paths: path ? [path] : [],
    settled: true,
    ...episodeGroup(payload),
  }
}

/** Onyx refuse un `media.imported` de plus de 100 `paths` ou `previousPaths` (MaxImportPaths). */
export const ONYX_MAX_IMPORT_PATHS = 100

/**
 * Les fichiers d'un `renamed` : la liste `renames`, sinon le fichier unique du premier niveau
 * (sorraa plus ancien). Un `renamed` d'avant la liste, sans chemin, n'en a aucun.
 */
export function renamesOf(payload: SorraaWebhookPayload): SorraaRename[] {
  if (payload.renames?.length) return payload.renames
  if (!payload.path && !payload.absolutePath && !payload.previousPath && !payload.previousAbsolutePath) return []
  return [{
    path: payload.path,
    absolutePath: payload.absolutePath,
    previousPath: payload.previousPath,
    previousAbsolutePath: payload.previousAbsolutePath,
    unit: payload.unit,
  }]
}

/** Un fichier deplace, chemins resolus. */
export interface MovedFile {
  path?: string
  previousPath?: string
  season?: number
}

/** Resout les chemins de chaque fichier deplace, un a un (comme pour un import). */
export async function resolveRenames(
  payload: SorraaWebhookPayload,
  resolve: SorraaPathResolver | null,
  onError?: (e: unknown) => void
): Promise<MovedFile[]> {
  const mediaId = payload.media!.id
  const moved: MovedFile[] = []
  for (const rename of renamesOf(payload)) {
    moved.push({
      path: await resolveSorraaPath(mediaId, rename.absolutePath, rename.path, resolve, onError),
      previousPath: await resolveSorraaPath(mediaId, rename.previousAbsolutePath, rename.previousPath, resolve, onError),
      season: rename.unit?.season,
    })
  }
  return moved
}

/**
 * `renamed` : les fichiers deplaces d'une passe. Onyx les traite comme un import deja en place
 * (`settled`) et oublie les anciens emplacements (`previousPaths`). Au-dela de 100 fichiers, un
 * `media.imported` par tranche de 100, chacun avec son `episodeGroupId`. Rien sans fichier.
 */
export function onyxImportedFromRenames(payload: SorraaWebhookPayload, moved: MovedFile[]): OnyxImportedData[] {
  const media = payload.media!
  const series = media.kind === 'series'
  const out: OnyxImportedData[] = []
  for (let i = 0; i < moved.length; i += ONYX_MAX_IMPORT_PATHS) {
    const chunk = moved.slice(i, i + ONYX_MAX_IMPORT_PATHS)
    const seasons = series
      ? [...new Set(chunk.flatMap((f) => (f.season !== undefined ? [f.season] : [])))].sort((a, b) => a - b)
      : []
    const previousPaths = chunk.flatMap((f) => (f.previousPath ? [f.previousPath] : []))
    out.push({
      tmdbId: media.tmdbId,
      mediaType: series ? 'tv' : 'movie',
      ...(seasons.length ? { seasons } : {}),
      settled: true,
      ...episodeGroup(payload),
      paths: chunk.flatMap((f) => (f.path ? [f.path] : [])),
      ...(previousPaths.length ? { previousPaths } : {}),
    })
  }
  return out
}
