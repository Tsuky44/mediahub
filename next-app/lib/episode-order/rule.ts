/**
 * Decoupage en saisons d'une serie : l'ordre de diffusion de TMDB, ou l'un de ses groupes
 * d'episodes. MediaHub choisit ce decoupage (ADR 0070 de sorraa) ; ce fichier n'en garde que la
 * regle, sans appel reseau, pour qu'elle se teste sur des reponses TMDB enregistrees.
 *
 * Numerotation, la meme que sorraa : la saison d'un episode est `order` de sa saison dans le
 * groupe, son numero `order + 1` dans cette saison.
 */

/** Une entree de GET /tv/{id}/episode_groups. Types TMDB : 4 Digital (streaming), 6 Production. */
export interface TmdbEpisodeGroupSummary {
  id: string
  name: string
  type: number
}

export interface TmdbGroupEpisode {
  season_number: number
  episode_number: number
  order: number
  name?: string
  overview?: string
  air_date?: string | null
  still_path?: string | null
  vote_average?: number
  runtime?: number | null
}

/** GET /tv/episode_group/{id}. */
export interface TmdbEpisodeGroupDetail {
  id: string
  name: string
  type?: number
  groups: Array<{ id?: string; name?: string; order: number; episodes: TmdbGroupEpisode[] }>
}

/** Les saisons de GET /tv/{id}. */
export interface TmdbAiredSeason {
  season_number: number
  episode_count: number
  name?: string
  air_date?: string | null
  poster_path?: string | null
}

/** Une saison dans l'ordre retenu : son numero et son nombre d'episodes. */
export interface OrderedSeason {
  seasonNumber: number
  episodeCount: number
}

/**
 * L'ordre que suit une serie. `groupId` vide : ordre de diffusion, `name` null et `seasons` vide
 * (les saisons sont alors celles de TMDB). Format de l'API joueur v1 (`episodeOrder`).
 */
export interface EpisodeOrder {
  groupId: string
  name: string | null
  seasons: OrderedSeason[]
}

/** `episodeOrder` tel que l'API joueur v1 le rend (GET /availability/:tmdbId). */
export function toApiEpisodeOrder(order: EpisodeOrder): EpisodeOrder {
  return {
    groupId: order.groupId,
    name: order.name,
    seasons: order.seasons.map((s) => ({ seasonNumber: s.seasonNumber, episodeCount: s.episodeCount })),
  }
}

export const AIRED_ORDER: EpisodeOrder = Object.freeze({ groupId: '', name: null, seasons: [] }) as EpisodeOrder

/** Comme sorraa : seuls les 12 premiers groupes de la liste TMDB sont lus. */
export const MAX_EPISODE_GROUPS = 12

const TYPE_DIGITAL = 4
const TYPE_PRODUCTION = 6
const SEASONS_NAMES = new Set(['seasons', 'saisons'])

const isSeasonsName = (name: string) => SEASONS_NAMES.has(name.trim().toLowerCase())

/**
 * Les groupes a essayer, dans l'ordre : ceux nommes « Seasons » (ou « Saisons »), puis ceux de type
 * Digital, puis ceux de type Production. Parmi les 12 premiers seulement.
 */
export function candidateGroups(groups: TmdbEpisodeGroupSummary[]): TmdbEpisodeGroupSummary[] {
  const listed = groups.slice(0, MAX_EPISODE_GROUPS)
  const picked: TmdbEpisodeGroupSummary[] = []
  const add = (g: TmdbEpisodeGroupSummary) => { if (!picked.includes(g)) picked.push(g) }
  listed.filter((g) => isSeasonsName(g.name)).forEach(add)
  listed.filter((g) => g.type === TYPE_DIGITAL).forEach(add)
  listed.filter((g) => g.type === TYPE_PRODUCTION).forEach(add)
  return picked
}

/** Les saisons d'un groupe, triees, chacune avec ses episodes ; une saison vide n'en est pas une. */
export function seasonsOfGroup(detail: TmdbEpisodeGroupDetail): OrderedSeason[] {
  return detail.groups
    .filter((s) => s.episodes.length > 0)
    .map((s) => ({ seasonNumber: s.order, episodeCount: s.episodes.length }))
    .sort((a, b) => a.seasonNumber - b.seasonNumber)
}

export function orderOfGroup(detail: TmdbEpisodeGroupDetail): EpisodeOrder {
  return { groupId: detail.id, name: detail.name, seasons: seasonsOfGroup(detail) }
}

const key = (season: number, episode: number) => `${season}x${episode}`

/**
 * Un groupe convient s'il range chaque episode regulier de TMDB (saisons > 0) exactement une fois,
 * dans une saison reguliere du groupe, et s'il a plus de saisons regulieres que TMDB : sinon il
 * n'apporte rien a l'ordre de diffusion, ou il en perd des episodes.
 *
 * Les episodes reguliers sont 1 a `episode_count` de chaque saison de GET /tv/{id}.
 */
export function groupFits(aired: TmdbAiredSeason[], detail: TmdbEpisodeGroupDetail): boolean {
  const regularAired = aired.filter((s) => s.season_number > 0 && s.episode_count > 0)
  const expected = new Set<string>()
  for (const season of regularAired) {
    for (let e = 1; e <= season.episode_count; e++) expected.add(key(season.season_number, e))
  }
  if (expected.size === 0) return false

  const seen = new Set<string>()
  for (const season of detail.groups) {
    for (const ep of season.episodes) {
      if (ep.season_number <= 0) continue
      const k = key(ep.season_number, ep.episode_number)
      if (!expected.has(k) || seen.has(k) || season.order <= 0) return false
      seen.add(k)
    }
  }
  if (seen.size !== expected.size) return false

  const regularGroupSeasons = seasonsOfGroup(detail).filter((s) => s.seasonNumber > 0).length
  return regularGroupSeasons > regularAired.length
}

/**
 * La regle par defaut : le premier groupe candidat qui convient (`groupFits`), sinon l'ordre de
 * diffusion. `details` porte le detail de chaque groupe lu ; un groupe absent est ignore.
 */
export function chooseDefaultOrder(
  aired: TmdbAiredSeason[],
  groups: TmdbEpisodeGroupSummary[],
  details: Map<string, TmdbEpisodeGroupDetail>,
): EpisodeOrder {
  for (const candidate of candidateGroups(groups)) {
    const detail = details.get(candidate.id)
    if (detail && groupFits(aired, detail)) return orderOfGroup({ ...detail, id: candidate.id, name: detail.name || candidate.name })
  }
  return AIRED_ORDER
}

/** Un episode d'une saison du groupe, renumerote : saison = `order` du groupe, episode = `order + 1`. */
export interface GroupSeasonEpisode extends TmdbGroupEpisode {
  airedSeasonNumber: number
  airedEpisodeNumber: number
}

/** Les episodes de la saison `seasonNumber` du groupe, numerotes dans l'ordre du groupe. */
export function episodesOfGroupSeason(detail: TmdbEpisodeGroupDetail, seasonNumber: number): GroupSeasonEpisode[] {
  const season = detail.groups.find((s) => s.order === seasonNumber)
  if (!season) return []
  return season.episodes
    .slice()
    .sort((a, b) => a.order - b.order)
    .map((ep) => ({
      ...ep,
      airedSeasonNumber: ep.season_number,
      airedEpisodeNumber: ep.episode_number,
      season_number: seasonNumber,
      episode_number: ep.order + 1,
    }))
}
