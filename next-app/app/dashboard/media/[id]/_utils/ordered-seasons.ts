import type { TmdbEpisodeGroupDetail } from '@/lib/episode-order/rule'
import type { Season } from '../_types/season'

/**
 * Les saisons a montrer sur la fiche d'une serie : celles de TMDB pour l'ordre de diffusion, sinon
 * celles du groupe d'episodes qu'elle suit (Blue Box : Saison 1, 25 episodes ; Saison 2, 12).
 *
 * Une saison du groupe prend la date et l'affiche de la saison TMDB de son premier episode, et
 * garde l'identifiant du groupe (`group_id`) pour lire ses episodes.
 */
export function seasonsOfOrder(aired: Season[], group?: TmdbEpisodeGroupDetail): Season[] {
    if (!group) return aired
    return group.groups
        .filter(s => s.episodes.length > 0)
        .sort((a, b) => a.order - b.order)
        .map(s => {
            const first = [...s.episodes].sort((a, b) => a.order - b.order)[0]
            const source = aired.find(a => a.season_number === first.season_number)
            return {
                // Cle React seulement : ne croise pas les identifiants TMDB des saisons
                id: -1 - s.order,
                name: s.order === 0 ? source?.name || 'Épisodes spéciaux' : `Saison ${s.order}`,
                season_number: s.order,
                episode_count: s.episodes.length,
                air_date: first.air_date || source?.air_date || '',
                poster_path: source?.poster_path ?? null,
                overview: '',
                group_id: group.id,
            }
        })
}
