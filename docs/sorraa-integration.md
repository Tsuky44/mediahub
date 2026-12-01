# sorraa comme gestionnaire de téléchargement

L'admin choisit, par type de média, qui télécharge : Radarr/Sonarr (`arr`, défaut) ou sorraa.

## Réglages (table `settings`, onglet Téléchargements)

| Clé | Valeur |
| --- | --- |
| `download_manager_movie` | `arr` ou `sorraa` |
| `download_manager_tv` | `arr` ou `sorraa` |
| `sorraa_url` | racine de sorraa, `/api/v1` est ajouté |
| `sorraa_api_key` | clé `srr_…` (envoyée en `Authorization: Bearer`) |
| `webhook_sorraa_secret` | secret de signature, onglet Automatisation |

Combinaisons possibles : sorraa pour tout, Radarr pour les films et sorraa pour les séries, etc.

## Abstraction

`lib/download-managers/` : interface `DownloadManager { addRequest, getAvailability }`, implémentations `arr.ts` (code historique) et `sorraa.ts`. `getDownloadManager(mediaType)` lit le réglage. Consommateurs : `createMediaRequest` (`lib/services/media-requests.ts`) et `getMediaAvailability` (`lib/services/media-status.ts`).

Côté sorraa, une demande MediaHub devient un `POST /requests` (tmdbId, saisons, `requester.ref` = id MediaHub) ; sorraa ajoute le titre, surveille les saisons et lance la recherche. `media_requests.external_id` vaut `sorraa:<id>`. Le statut se lit par `GET /availability` (médias présents dans sorraa avec ou sans demande MediaHub : états par saison, `progress`, `etaSeconds`, raison d'attente en `waiting`), en lot par `POST /availability-queries` pour la route de disponibilité en lot de l'API joueur. Repli sur `GET /requests` pour un sorraa plus ancien.

La progression (`progress`) alimente le champ `progress` (0-100) de l'API joueur ; la raison d'attente passe dans `waiting` (avec `nextAttemptAt`).

## Suivi par release

`lib/download-managers/transfer.ts` range chaque grab de sorraa sur un parcours à quatre étapes, demandé, téléchargement, import, disponible : son étape fine (`stage`, le même découpage que l'interface de sorraa), l'étape du parcours (`step`), son état (`state`) et son avancement, avec tout ce que sorraa en dit (vitesse, sources, client, fichier en cours de copie, essais d'import). `getDownloadStatus` lit `GET /grabs?mediaId` et, pour une série, `GET /media/{id}` (gardé dix minutes) qui dit de quelle saison et de quel épisode parle chaque grab.

- La fiche (`MediaDownloadProgressBar`) et la fenêtre de statut (`DownloadStatusModal`) dessinent ce parcours avec `TransferList` : un point par étape, et le trait qui part de l'étape en cours comme barre de progression. Radarr et Sonarr, qui ne donnent qu'un résumé, sont posés sur le même parcours (`_utils/legacy-transfers.ts`).
- L'API joueur rend ces releases dans `transfers` de `GET /progress/:tmdbId`, et le résumé d'un titre (`summariseTransfers`) dans `transfer` de chaque demande. Pour une liste, la file entière est lue une fois (`GET /grabs?tab=queue`, gardée 3 secondes).

- **En direct.** sorraa ne relit un téléchargement en file, en pause ou sans source que toutes les deux minutes (dix secondes s'il télécharge). Tant que quelqu'un regarde (la fiche, Onyx, une liste de demandes), `keepWatching` lui demande un suivi rapproché (`GET /grabs/{id}?watch=true`, une minute, renouvelé toutes les vingt secondes, vingt téléchargements au plus) : il interroge alors le client à chaque passe de 5 s. Le webhook de sorraa vide aussi le statut gardé 60 s du titre (`media_availability_*`), pour qu'Onyx, prévenu dans la foulée, relise le bon. Le `progress` d'une demande vient du suivi quand il existe.

- **Ce qui est arrivé reste dix heures.** `finishedFromGrabs` garde les grabs `imported` depuis moins de dix heures, avec le temps mis à chaque étape (`recap` : attente depuis la demande de MediaHub, téléchargement, import, total). sorraa garde l'heure de fin d'un téléchargement (`DownloadedAt`) mais ne la rend pas : `noteDownloaded` la note au passage, tant que le grab est `completed`, dans une table en mémoire. Si personne ne regardait, ou après un redémarrage, le récap dit téléchargement et import ensemble. Le jour où sorraa rend `downloadedAt`, il est lu d'office.
- **Le récap reste aussi dans la liste des demandes.** Une demande passée disponible depuis moins de dix heures porte `arrived` (`arrivalOf`, `summariseFinished`) : le nombre de releases arrivées, l'heure et le même récap que la fiche, résumé à plusieurs releases. Seules ces demandes interrogent sorraa (`getArrivalSummary`, gardé 30 secondes) ; le webhook oublie ce résumé et le relit aussitôt, pour qu'il soit prêt quand Onyx relit ses demandes.
- **Relancer un import.** `POST /transfers/:id/import` de l'API joueur passe par `POST /grab-actions` (action `import`), qui remet l'import en file sans attendre la copie. `POST /grabs/{id}/import`, lui, ne répond qu'une fois l'import fini : trop long pour une requête relayée par Onyx.
- **`settled`.** L'évènement `media.imported` envoyé à Onyx porte `settled: true` : sorraa ne signale un import qu'une fois le fichier placé et vérifié, Onyx peut l'indexer sans son délai de quinze secondes.

Vérification, sans base ni réseau : `npx tsx scripts/verify-transfers.ts`.

## Recherche interactive (API du lecteur)

`GET` et `POST /api/integrations/player/v1/releases` (voir `player-integration/v1/README.md`) suivent le même réglage `download_manager_*` : avec sorraa, `lib/services/interactive-search.ts` retrouve le titre (`GET /media?kind&tmdbId`, ajouté par `POST /media` sans recherche s'il manque), l'unité visée (film, saison ou épisode, dans `units` du média), lance `POST /media/{id}/release-searches` et rend les releases avec le verdict du moteur ; le choix part en `POST /grabs` avec le jeton de la release. Le téléchargement suit ensuite le chemin habituel (`grabbed`, `imported`). C'est Onyx qui s'en sert (ADR-0098 d'Onyx).

## Webhook entrant

`POST /api/webhooks/sorraa`. Dans sorraa, déclarer un webhook vers cette URL avec le secret affiché dans les réglages. Signature : `sha256=` + HMAC-SHA256(secret, `<X-Sorraa-Timestamp>.<corps>`), tolérance de 5 minutes ; sans secret configuré, tout est refusé.

| Évènement sorraa | Effet |
| --- | --- |
| `grabbed` | notification `MEDIA_GRABBED` |
| `imported`, `upgraded` | statuts des demandes (la notification de disponibilité reste faite par l'AvailabilityPoller) et `media.imported` vers Onyx avec `absolutePath` ; à défaut, `path` (relatif) est reconstruit avec le dossier racine de la version (`GET /media/{id}` et `/root-folders`) |
| `download_failed`, `import_failed` | notification `MEDIA_FAILED` |
| `request_changed` | statuts des demandes, y compris un recul |
| `health_*`, `test` | journal seulement |

Les statuts viennent de `requests[]` du payload ; chaque changement émet `request.status_changed` vers Onyx.

## Limites (volontaires)

Ces fonctions restent liées à Radarr/Sonarr et ne voient pas les médias gérés par sorraa : fenêtre de gestion du média, recherche interactive de l'interface web (Prowlarr, qui envoie des adresses de téléchargement que sorraa ne rend jamais), imports bloqués, calendrier, suppression depuis les stats de stockage, synchronisation des demandes. Les titres inconnus de la bibliothèque sorraa valent `unknown` (sorraa lit sans appeler TMDb).

## Vérification

```
DATABASE_URL=file:./data/verify/sorraa.db npx drizzle-kit push --force
DATABASE_URL=file:./data/verify/sorraa.db npx tsx scripts/verify-sorraa.ts
```
