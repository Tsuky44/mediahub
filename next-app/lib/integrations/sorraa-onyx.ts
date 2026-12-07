/**
 * Relais sorraa -> Onyx : construit le `media.imported` envoye a Onyx depuis un webhook sorraa.
 * Contrat Onyx : project playeur/contract/mediahub/event_media_imported.json et event_media_renamed.json.
 * Ordre des episodes et renommages : ADR 0038 de sorraa.
 */
import type { SorraaRequestState } from '@/lib/services/sorraa'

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
  /** `renamed` : ancien emplacement, relatif au meme dossier racine */
  previousPath?: string
  /** `renamed` : ancien emplacement, absolu */
  previousAbsolutePath?: string
  media?: {
    id: number
    kind: 'movie' | 'series'
    tmdbId: number
    title: string
    /** Series : groupe d'episodes TMDB qui numerote les fichiers, `""` pour l'ordre de diffusion */
    episodeGroupId?: string
  }
  unit?: { id: number; kind: string; season?: number; episode?: number; title?: string }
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

/**
 * `renamed` : un fichier deplace (un evenement par fichier). Onyx le traite comme un import
 * deja en place (`settled`) et oublie l'ancien emplacement (`previousPaths`).
 */
export function onyxImportedFromRename(
  payload: SorraaWebhookPayload,
  path: string | undefined,
  previousPath: string | undefined
): OnyxImportedData {
  const media = payload.media!
  const season = payload.unit?.season
  return {
    tmdbId: media.tmdbId,
    mediaType: media.kind === 'series' ? 'tv' : 'movie',
    ...(media.kind === 'series' && season !== undefined ? { seasons: [season] } : {}),
    settled: true,
    ...episodeGroup(payload),
    paths: path ? [path] : [],
    ...(previousPath ? { previousPaths: [previousPath] } : {}),
  }
}
