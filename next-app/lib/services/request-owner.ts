/**
 * A qui est une demande. Une ligne de media_requests porte le compte MediaHub (`userId`) quand il
 * existe ; sinon le nom presente par le lecteur (`requesterName`), seul repere d'un compte d'Onyx
 * qui n'a pas d'homonyme ici. Chacun garde sa ligne : demander un titre deja demande par un autre
 * ne le lui donne pas, et ne laisse pas le second sans rien dans « Mes demandes ».
 */

/** Le nom que prend un appel du lecteur qui n'en presente aucun. */
export const UNKNOWN_PLAYER = 'player-unknown'

export interface Requester {
  /** Compte MediaHub ; null quand le lecteur presente un nom que MediaHub ne connait pas. */
  userId: number | null
  name: string | null | undefined
}

type OwnedRow = { userId: number | null; requesterName: string | null }

/** Le nom sous lequel retrouver des demandes sans compte ; null quand il n'y en a pas. */
export function requesterNameOf(name: string | null | undefined): string | null {
  const trimmed = name?.trim()
  return trimmed && trimmed !== UNKNOWN_PLAYER ? trimmed : null
}

/**
 * La ligne est-elle celle de ce demandeur ? Une ligne sans compte se retrouve par le nom, y compris
 * pour qui a recu un compte depuis : ses demandes d'avant restent les siennes.
 */
export function ownsRequest(row: OwnedRow, who: Requester): boolean {
  if (row.userId !== null) return who.userId !== null && row.userId === who.userId
  const name = requesterNameOf(who.name)
  return name !== null && row.requesterName === name
}

/** La saison que porte une ligne de serie (une ligne par saison) ; null pour un film ou un lot. */
export function seasonOfRow(row: { metadata: string | null }): number | null {
  try {
    const seasons = row.metadata ? (JSON.parse(row.metadata) as { seasons?: unknown }).seasons : null
    return Array.isArray(seasons) && seasons.length === 1 && Number.isInteger(seasons[0]) ? seasons[0] : null
  } catch {
    return null
  }
}
