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
| `deleted` | trace d'audit `SORRAA_MEDIA_DELETED` : quelqu'un a retiré le titre exprès, le rapprochement ne le renverra pas. À cocher dans le webhook de sorraa : `/events` oublie tout d'un titre retiré |
| `health_*`, `test` | journal seulement |

Les statuts viennent de `requests[]` du payload ; chaque changement émet `request.status_changed` vers Onyx.

## Rapprochement des demandes

Toutes les dix minutes (première passe trois minutes après le démarrage, amorcé par `instrumentation.ts`), `lib/services/request-reconcile.ts` compare chaque demande à sorraa et à la bibliothèque d'Onyx. La décision est pure et à part (`request-reconcile-rules.ts`).

| Demande | Condition | Effet |
| --- | --- | --- |
| arrivée (statut 4 ou 5) | `absent` explicite chez sorraa, ou saison (le film est la saison 0) `monitored: false`, rien de détenu et rien en route ; Onyx relié et affirmant qu'il ne l'a pas | supprimée, `request.deleted` vers Onyx |
| jamais arrivée (2 ou 3) | `absent` explicite ; Onyx, s'il est relié, ne l'a pas ; aucun indice d'arrivée ou de retrait | renvoyée par `addRequest` au nom de son demandeur, sans la notification « demandé », sans nouvelle ligne |
| présente dans sorraa ou Onyx | | passe à 5, ou à 4 si une partie seulement est là (Onyx ne sait dire que 4 pour une saison) ; jamais à reculons, sans la notification « disponible » |
| suivie, en attente (1), refusée (6) | | laissée telle quelle |

Radarr et Sonarr sont laissés de côté : `getArrAvailability` rend `unknown` pour un titre absent comme pour un service muet, une clé refusée ou un identifiant TVDB introuvable. L'absence ne s'y établit pas.

Garde-fous :

- **Une panne n'est jamais une absence.** Une réponse de sorraa ou d'Onyx en erreur, incomplète ou inattendue abandonne la passe entière (`parseManagerBatch`, `parseHoldings`). Onyx relié mais muet, ou trop ancien (`404` sur `/api/integrations/mediahub/holdings`) : rien ne se fait. Onyx non relié : rien ne se supprime.
- **Confirmation** : la même observation sur trois passes et trente minutes au moins (la quatrième passe, en régime normal). Elle repart de zéro si elle change, ou après deux heures sans passe.
- **Plafond** : une passe où plus de dix demandes, ou plus d'un cinquième des demandes arrivées (trois au minimum), semblent parties ne supprime rien, l'écrit dans l'audit (`REQUEST_RECONCILE_BLOCKED`, avec la liste) et remet les confirmations à zéro. Si sorraa ne connaît aucun des titres demandés (cinq ou plus), la passe ne fait rien du tout.
- **Preuve d'arrivée.** Le statut d'une série est posé pour le titre entier par la liste des demandes et par `MediaSyncService` : une saison jamais venue peut être à 4 ou 5. Une saison retirée d'une série encore connue ne se supprime donc que si le rapprochement l'a vue détenue (il le retient à chaque passe). Un titre entièrement absent s'en passe.
- **Indices qui arrêtent un renvoi** : `is_on_emby`, `emby_item_id`, notification de disponibilité, lecture, retrait (`MEDIA_DELETE`, `SORRAA_MEDIA_DELETED`) postérieurs à la demande, détention vue à une passe passée, autre demande du même titre arrivée. Ils valent aussi pour le statut 2 : `request_changed` fait redescendre une demande dont le fichier a disparu. `processed_at` n'en est pas un (il date l'approbation).
- **Renvois** : deux titres par passe, quatre essais par demande (attentes d'une, six puis vingt-quatre heures), comptés avant l'appel. Un refus (4xx), un « déjà demandé » (200) ou un succès ferme la demande : jamais deux fois. Une série part entière, un appel par demandeur, après vérification chez TMDB que toutes ses saisons existent : sorraa ajoute la série, suivie en entier, avant de refuser une saison qu'il ne connaît pas.
- **Titres non identifiés.** Un fichier sans identifiant TMDB dans Onyx dont le nom ressemble suspend toute décision sur la demande.
- **Trace** : `REQUEST_AUTO_DELETE`, `REQUEST_AUTO_RESEND` et `REQUEST_AUTO_AVAILABLE` portent la ligne entière (`details.request` ou `requests`), de quoi la recréer. La suppression n'a pas lieu si la trace n'a pas pu s'écrire.

| Clé (table `settings`, ou variable d'environnement en majuscules) | Valeur |
| --- | --- |
| `request_reconcile_enabled` | `false` coupe tout ; absente, le rapprochement tourne (case de l'onglet Automatisation, section sorraa) |
| `request_reconcile_max_deletions` | plafond de suppressions par passe, qui remplace les deux limites par défaut ; `0` ne supprime jamais. Pour écouler un arriéré vérifié, le relever puis l'effacer |
| `request_reconcile_state` | mémoire interne (confirmations, essais, preuves d'arrivée). Illisible, elle arrête le rapprochement au lieu d'être écrasée ; l'effacer fait tout reconfirmer, et oublie ce qui a déjà été renvoyé |

Vérification, sans base ni réseau : `npx tsx scripts/verify-request-reconcile.ts`.

## Limites (volontaires)

Ces fonctions restent liées à Radarr/Sonarr et ne voient pas les médias gérés par sorraa : fenêtre de gestion du média, recherche interactive de l'interface web (Prowlarr, qui envoie des adresses de téléchargement que sorraa ne rend jamais), imports bloqués, calendrier, suppression depuis les stats de stockage, synchronisation des demandes. Les titres inconnus de la bibliothèque sorraa valent `unknown` (sorraa lit sans appeler TMDb).

## Vérification

```
DATABASE_URL=file:./data/verify/sorraa.db npx drizzle-kit push --force
DATABASE_URL=file:./data/verify/sorraa.db npx tsx scripts/verify-sorraa.ts
```
