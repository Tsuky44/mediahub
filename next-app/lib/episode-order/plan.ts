/**
 * Ce qu'une demande de serie envoie a sorraa comme ordre des saisons, et ce que MediaHub en retient.
 * Sans appel reseau : `index.ts` resout l'ordre, ce fichier decide (teste par plan.test.ts).
 */

export type EpisodeOrderSource = 'default' | 'manager' | 'user'

/**
 * D'ou vient l'ordre resolu : `arr` (Sonarr), `manager` (sorraa), `stored` (table), `default`
 * (regle), ou `none` : rien de retenu et TMDB muet, l'ordre de diffusion faute de mieux.
 */
export type ResolvedFrom = 'arr' | 'manager' | 'stored' | 'default' | 'none'

/** L'ordre a envoyer avec une demande, et ce qu'il faudra en retenir une fois la demande acceptee. */
export interface RequestOrderPlan {
  /** `episodeGroupId` du RequestDraft de sorraa ; undefined : ne rien envoyer. */
  episodeGroupId?: string
  /** A retenir apres une demande acceptee ; undefined : rien de neuf. */
  remember?: { groupId: string; source: EpisodeOrderSource }
}

export const SONARR_GROUP_ERROR = 'Sonarr suit l’ordre de diffusion : pas de groupe d’épisodes.'

/**
 * `current` : l'ordre resolu pour la serie (`groupId`), `from` : d'ou il vient, `explicit` : l'ordre
 * donne avec la demande. Sans ordre donne, l'ordre de la serie part avec la demande, et celui de la
 * regle est retenu. Un ordre donne qui differe de celui de la serie devient le choix de
 * l'utilisateur (`user`). Sonarr ne suit que la diffusion : un groupe y est refuse.
 */
export function planOrder(from: ResolvedFrom, current: string, explicit?: string): RequestOrderPlan | { error: string } {
  if (from === 'arr') return explicit ? { error: SONARR_GROUP_ERROR } : {}
  const known = from !== 'none'
  if (explicit !== undefined) {
    if (known && explicit === current && from !== 'default') return { episodeGroupId: explicit }
    return { episodeGroupId: explicit, remember: { groupId: explicit, source: known && explicit === current ? 'default' : 'user' } }
  }
  // Rien de retenu et TMDB muet : rien n'est envoye, sorraa garde l'ordre qu'il a
  if (!known) return {}
  return {
    episodeGroupId: current,
    ...(from === 'default' ? { remember: { groupId: current, source: 'default' as const } } : {}),
  }
}
