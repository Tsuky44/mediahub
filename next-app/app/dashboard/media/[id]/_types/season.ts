export interface Season {
    id: number
    name: string
    season_number: number
    episode_count: number
    air_date: string
    poster_path: string | null
    overview: string
    /** Saison d'un groupe d'episodes TMDB (lib/episode-order) : ses episodes se lisent dans ce groupe */
    group_id?: string
}

export interface Episode {
    id: number
    name: string
    overview: string
    still_path: string | null
    episode_number: number
    air_date: string
    vote_average: number
    runtime: number
    userData?: {
        played: boolean
        playedPercentage?: number
    }
}

export type SeasonStatusValue = 'unknown' | 'available' | 'partial' | 'pending' | 'processing' | 'unreleased'

export interface SeasonStatus {
    seasonNumber: number
    status: SeasonStatusValue
    /** Episodes de la saison et fichiers presents (Sonarr) */
    totalEpisodes?: number
    availableEpisodes?: number
}

export interface SeasonProgress {
    seasonNumber: number
    played: number
    total: number
    isWatched: boolean
}
