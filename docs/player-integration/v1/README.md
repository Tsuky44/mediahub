# API d'intégration du lecteur, version 1

Contrat entre MediaHub et Onyx pour les demandes de médias. Les exemples de
chaque message sont dans `examples/`. `scripts/verify-player-api.ts`
(dans `next-app/`) rejoue l'essentiel contre une base jetable.

Base : `{MediaHub}/api/integrations/player/v1`. Le préfixe `v1` ne change pas de
forme : un ajout de champ est compatible, toute rupture passera en `v2`.

## Authentification

Chaque appel porte :

| En-tête | Valeur |
|---|---|
| `Authorization` | `Bearer <clé d'intégration>` (Réglages, Médias, Onyx ; à défaut variable `PLAYER_INTEGRATION_API_KEY`) |
| `X-Player-Username` | nom ou e-mail du compte MediaHub de l'utilisateur d'Onyx |
| `X-Player-Id` | id stable du compte Onyx (`user.id`), de préférence au nom : le compte MediaHub lié (`users.onyx_user_id`) est retrouvé par cet id |
| `X-Player-Features` | ce que le lecteur sait lire, séparé par des virgules. `request-state` : il distingue un `pending` venu d'une demande seule (voir `requestState`). Sans lui, la disponibilité reste celle du gestionnaire, comme avant ce champ : un Onyx plus ancien ne perd pas « Lire » d'un titre de sa bibliothèque |

Sans clé valide : `401`. Les droits sont ceux du rôle du compte MediaHub
retrouvé par `X-Player-Id` (liaison créée par la connexion avec Onyx, voir
`onyx-login-contract.md`), à défaut par `X-Player-Username` (CASL, comme dans
l'interface). Un compte déjà lié à un autre id Onyx n'est jamais retrouvé par un
homonyme. Un compte inconnu est traité comme un compte sans rôle (`read Media`, `create MediaRequest`) :
ses demandes n'ont pas de compte, elles portent le nom présenté (`X-Player-Username`) et se retrouvent
par lui dans `scope=mine` (fonction `my-requests-by-name` du ping ; avant elle, la liste restait vide).
Chaque demandeur a sa ligne : un titre ou une saison déjà demandés par un autre se demandent quand même,
sans reprendre sa demande.

Le message `error` est en français et prêt à afficher.

Erreur : `{ "error": "message", "code": "unauthorized|forbidden|not_found|bad_request|unavailable|conflict|error" }`.

## Routes

| Méthode et chemin | Droit requis | Rôle |
|---|---|---|
| `GET /ping` | clé valide | Vérifie la clé, rend version, fonctions, droits du compte et `requestAllSeasons` (réglage « Forcer la demande de toutes les saisons » : `false` laisse choisir les saisons) (`ping.json`) |
| `GET /catalog?type=&query=&page=` | `read Media` | Tendances ou recherche TMDB, statut de chaque titre |
| `GET /media/:tmdbId?type=movie\|tv` | `read Media` | Fiche d'un titre et état de ses saisons |
| `GET /availability/:tmdbId?type=` | `read Media` | Disponibilité, saisons, raison d'attente, découpage en saisons `episodeOrder` (`availability.json` en ordre de diffusion, `availability_episode_order.json` pour Blue Box) |
| `GET /progress/:tmdbId?type=` | `read Media` | Ce qui est en route pour le titre (`progress.json`) : `transfers`, une entrée par release sur le parcours à quatre étapes (voir « Suivi d'une release »), et le résumé d'avant, `{ active, downloading, download: { progress, timeleft, speed, size, sizeLeft, releaseTitle } \| null, imports: [{ releaseName, progress, files, filesDone, size, sizeDone, sizeLeft, current, failed, message }] }` |
| `POST /availability` | `read Media` | Même chose pour 100 titres maximum (`availability_batch_request.json`, réponse `availability_batch.json`) |
| `POST /requests` | `create MediaRequest` | Crée une demande (`request_create.json`, `request_create_episode_group.json` avec `episodeGroupId`, puis `request_create_response.json`) |
| `GET /requests?scope=mine\|all&type=&limit=&before=` | `mine` : `read` ou `create MediaRequest` ; `all` : `read MediaRequest` | Liste, plus récente d'abord, paginée par `nextBefore` (`requests_list.json`) |
| `GET /requests/:id` | propriétaire, ou `read MediaRequest` | Détail avec disponibilité par saison (`request_detail.json`) |
| `PATCH /requests/:id` | `update MediaRequest` | Approuver ou refuser (`request_moderate.json`) |
| `DELETE /requests/:id` | `delete MediaRequest` | Supprime la demande dans MediaHub (Radarr et Sonarr ne sont pas touchés) |
| `GET /requests/feed?after=<curseur>&limit=` | `read MediaRequest` | Nouvelles demandes de tous les comptes, du plus ancien au plus récent (`request_feed.json`). `cursor` est à repasser dans `after`. Sans `after`, la réponse ne contient que le curseur courant (`requests` vide). Sondage de secours si le webhook manque |
| `GET /releases?tmdbId=&type=movie\|tv&season=&episode=` | `interactive_search` (sur `Media` ou `Downloads`) | Recherche interactive pour un film, une saison (`season` seule) ou un épisode (`season` et `episode`), numérotés dans le découpage de `episodeOrder` : `{ manager, releases }` (`releases.json`, `releases_arr.json`). Avec sorraa, une saison du découpage qui n'est qu'une partie d'une saison TMDB (Blue Box, saison 2) n'a pas de recherche d'un seul bloc : `409`, ses épisodes se cherchent un par un |
| `POST /library/removals` | `delete_media` sur `Stats`, ou administrateur | Onyx va supprimer un titre de son disque : `{ tmdbId, mediaType: movie\|tv, season? }`. MediaHub le retire de sorraa ou de Radarr/Sonarr (gestionnaire choisi pour ce type), qui en efface les fichiers, puis supprime ses demandes ; Onyx efface ensuite ce qui reste (une saison : la saison quitte ses demandes). `{ manager: sorraa\|arr, managerRemoved, requestsRemoved }` ; `424` (`manager_failed`) si le gestionnaire a refusé, (`manager_timeout`) s'il n'a pas répondu à temps et retire peut-être encore le titre : Onyx ne supprime alors rien. Pas `502`, dont un proxy remplace le corps. Le droit se lit d'avance dans le ping (`can.deleteMedia`) |
| `POST /library/removals/requests` | `delete_media` sur `Stats`, ou administrateur | Même corps et même réponse, quand « Arrêter le suivi » est décochée (fonction `removal-keep-tracking` du ping) : seules les demandes partent, le gestionnaire garde le titre. Onyx efface lui-même les fichiers, après avoir vérifié qu'il le peut. Une route à part : un MediaHub plus ancien répond `404` au lieu de retirer le titre quand même |
| `POST /releases` | `interactive_search` | Envoie la release choisie au téléchargement (`release_grab.json`, `release_grab_arr.json`). `{ success: true }` |
| `POST /transfers/:id/import` | `manage Downloads` ou `manage Media` (`can.retryImport` du ping) | Relance l'import d'une release dont l'import a échoué ou n'est pas prévu ; `:id` est celui de la release dans `transfers`. sorraa le remet en file et répond tout de suite : `{ success: true }`. `409` quand il n'y a rien à relancer, `404` release inconnue, `503` sans sorraa |

### Recherche interactive

`manager` dit qui a cherché, selon le gestionnaire choisi pour ce type de média (`download_manager_movie` / `download_manager_tv`, comme pour les demandes) :

- **`sorraa`** : sorraa interroge les indexeurs et juge chaque release (`accepted`, `rejections` en français, `customFormatScore`) ; la meilleure d'abord. Un titre pas encore dans sorraa y est ajouté sans recherche. `id` est un jeton valable 30 minutes ; il n'y a **aucune adresse de téléchargement** (`downloadUrl` et `magnetUrl` valent `null`) : `POST /releases` n'a besoin que de `release.id`. Jeton périmé : `410`, il faut relancer la recherche. Pas de client de téléchargement réglé dans sorraa : `409`. Saison ou épisode absent de sorraa : `404`.
- **`arr`** : Prowlarr liste, Radarr/Sonarr reçoivent la release. `id` est le guid de l'indexeur ; `POST /releases` exige aussi `title` et `downloadUrl` ou `magnetUrl` (sinon `400`), et surveille le film, la saison ou l'épisode visé avant l'envoi. `502` si Radarr/Sonarr la refusent, `503` s'ils ne sont pas configurés. `accepted` est absent, `rejections` vide.

sorraa choisi mais pas réglé dans MediaHub : `503` (Radarr/Sonarr ne prennent pas le relais). `guid` reste, égal à `id`, pour les clients d'avant sorraa ; l'interface web de la fiche garde sa propre recherche, sur Radarr/Sonarr.
| `POST /webhook/test` | `manage_settings Settings` | Envoie un évènement `webhook.test` à Onyx |

`catalog` et `media/:tmdbId` rendent les mêmes réponses que
`/api/integrations/player/catalog` et `.../media/:id` (anciens chemins gardés).

### Demande

`POST /requests` accepte `tmdbId`, `mediaType` (`movie`|`tv`), `title`,
`posterPath`, `seasons` (nombre ou liste) et, pour une série, `episodeGroupId`
(`request_create_episode_group.json`, voir « Découpage en saisons »). Même logique que `POST /api/request`
(Radarr/Sonarr, notifications, journal). Un film déjà demandé est remis à jour ;
pour une série il y a une ligne par saison, une saison déjà demandée est
ignorée. Réponse `201` si des lignes ont été créées, `200` sinon (les lignes
existantes sont rendues). Erreurs possibles : `400` paramètres, `403`,
`503` Radarr/Sonarr/TMDB non configuré, `404` série introuvable.

### Découpage en saisons

MediaHub choisit comment une série se découpe en saisons, et numérote dans ce
découpage les saisons des demandes, de sa fiche et de l'API (ADR 0070 de sorraa).
Par défaut, c'est celui des plateformes de streaming : Blue Box, une saison de 37
épisodes chez TMDB, a une saison 1 de 25 épisodes et une saison 2 de 12.

`GET /availability/:tmdbId?type=tv` le rend dans `episodeOrder` ; `null` pour un film.
Les `seasons` de la réponse sont numérotées dans cet ordre.

| Champ | Type | Sens |
|---|---|---|
| `groupId` | texte | groupe d'épisodes TMDB suivi ; `""` pour l'ordre de diffusion |
| `name` | texte ou null | nom du groupe chez TMDB ; `null` pour l'ordre de diffusion |
| `seasons` | liste | `{ seasonNumber, episodeCount }` de chaque saison du groupe ; vide pour l'ordre de diffusion (les saisons sont alors celles de TMDB) |

Saison d'un groupe : `order` de la saison dans le groupe ; épisode : `order + 1`.
Seule cette route porte `episodeOrder` (pas `POST /availability` ni `GET /requests/:id`).

L'ordre d'une série :

1. Sonarr : toujours l'ordre de diffusion.
2. sorraa a la série : son `episodeGroupId` (disponibilité ou webhook `media.episodeGroupId`).
3. Sinon, l'ordre déjà retenu par MediaHub.
4. Sinon, la règle par défaut, retenue dès la première demande : parmi les 12 premiers
   groupes TMDB de la série, celui nommé « Seasons » (ou « Saisons »), sinon un groupe de
   type 4 (Digital), sinon de type 6 (Production). Le groupe doit ranger chaque épisode
   régulier de TMDB exactement une fois et avoir plus de saisons régulières que TMDB ;
   sinon, l'ordre de diffusion.

`POST /requests` : `episodeGroupId` (facultatif) dit dans quel ordre `seasons` sont
numérotées ; sorraa suit ensuite cet ordre pour toute la série. Absent : l'ordre de la
série, envoyé à sorraa. Avec Sonarr, un groupe non vide est refusé (`400`).

Objet `request` (listes, détail, création, évènements) :

| Champ | Type | Sens |
|---|---|---|
| `id` | entier | identifiant de la demande MediaHub |
| `mediaType` | `movie`\|`tv` | |
| `tmdbId` | entier | |
| `title`, `posterPath` | texte, texte ou null | |
| `seasons` | entiers | saison de la ligne (vide pour un film) |
| `status` | texte | `pending`, `approved`, `processing`, `partial`, `available`, `declined` |
| `statusCode` | entier | 1, 2, 3, 4, 5 ou 6 (refusée) |
| `requestedAt`, `updatedAt` | ISO 8601 | |
| `progress` | nombre ou null | 0 à 100, ce qui est arrivé de ce qui se télécharge pour le titre (sorraa) ; `null` sinon |
| `transfer` | objet ou null | `{ step, state, progress, count }` : l'étape en cours du titre (`download` ou `import`), son état, son avancement de 0 à 100 et le nombre de releases en route (sorraa, `requests_list_downloading.json`) ; `null` hors sorraa, quand rien n'est en route, et dans les évènements |
| `arrived` | objet ou null | `{ count, importedAt, recap }` : ce qui vient d'arriver du titre d'une demande disponible (sorraa, `requests_list_arrived.json`), le nombre de releases, l'heure de la dernière arrivée et le temps mis (`recap`, voir « Suivi d'une release »). Présent dix heures après que la demande est passée disponible ; `null` ensuite, hors sorraa, et dans les évènements |
| `awaitingRelease` | booléen | le titre n'est pas encore sorti |
| `waiting` | objet ou null | `{ message, releaseDate, nextAttemptAt }` : pourquoi rien ne se télécharge encore, en français, prêt à afficher. Une demande que le gestionnaire ne suit pas en a toujours une (`requests_list_not_sent.json`) |
| `note` | texte ou null | motif du refus |
| `requester` | texte | nom du demandeur (présent sauf dans `POST /requests`) |

`posterPath` est un chemin TMDB (`/abc.jpg`), plus rarement une adresse complète d'un autre hôte.
Absent de la demande, il se lit chez TMDB en tâche de fond, sans retarder la réponse : il peut valoir
`null` à une première lecture et être là à la suivante. Vérification, sans base ni réseau :
`npx tsx scripts/verify-posters.ts`.

`waiting`, `progress` et `transfer` ne sont calculés que pour les demandes pas encore partielles (statut < 4).

### Titre demandé que le gestionnaire ne suit pas

Une demande peut rester dans MediaHub sans que le gestionnaire la connaisse (faite
du temps de Radarr et jamais reprise par sorraa, par exemple). `GET /availability/:tmdbId`,
`POST /availability` et `availability` dans `GET /requests/:id` la rendent alors `pending`
au lieu de `unknown`, avec sa raison dans `waiting` (`availability_not_sent.json`).
`requestState`, au niveau du titre et de chaque saison, dit d'où vient ce `pending` :

| `requestState` | Sens |
|---|---|
| `null` | le statut est celui du gestionnaire |
| `not_sent` | demandé, le gestionnaire ne le suit pas : `POST /requests` l'y envoie |
| `unconfirmed` | demandé, le gestionnaire n'a pas répondu |
| `awaiting_approval` | demandé, en attente d'une décision |

Seules comptent les demandes encore attendues (statut 1, 2 ou 3) : refusée, ou servie puis
disparue du gestionnaire, une demande laisse le titre `unknown`, donc demandable. Pour une
série, seules les saisons demandées passent `pending` ; une demande sans saison ne vaut que
pour le titre. `catalog` et `media/:tmdbId` rendent toujours le statut du gestionnaire seul.

### Suivi d'une release

Le parcours a quatre étapes : demandé, téléchargement, import, disponible. Une
release en route en est à la deuxième ou à la troisième (`step`) ; la première
est franchie, la dernière la retire de la liste. `state` dit comment va l'étape
en cours, `progress` où elle en est. Avec sorraa, `transfers` de
`GET /progress/:tmdbId` rend une entrée par release (`lib/download-managers/transfer.ts`) :

| Champ | Type | Sens |
|---|---|---|
| `id` | entier | le grab de sorraa |
| `releaseName` | texte | |
| `season`, `episode` | entier ou null | la saison et l'épisode visés ; `null` pour un film ou un titre entier |
| `stage` | texte | `sent`, `queued`, `downloading`, `stalled`, `paused`, `import_waiting`, `importing`, `import_retrying`, `import_unplanned`, `import_failed`, `failed`, `missing` |
| `step` | `download`\|`import` | l'étape du parcours où en est la release |
| `state` | `active`\|`waiting`\|`stuck`\|`failed` | elle avance, attend son tour, est bloquée, a échoué |
| `progress` | nombre | 0 à 100, l'avancement de l'étape en cours |
| `message` | texte ou null | pourquoi la release a échoué ou disparu |
| `download` | objet | `progress` (0 à 100), `size`, `sizeLeft` (octets), `speed` (octets par seconde), `etaSeconds`, `client`, `clientDetail` (`metadata`, `checking`, `allocating`, `moving`, `error`), `indexer`, `protocol`, `seeds`, `swarmSeeds`, `peers`, `availability`, `grabbedAt`, `statusSince`, `lastActivityAt` |
| `import` | objet ou null | présent à l'étape `import` : `state` (`running`, `waiting`, `retrying` ou null), `step` (`preparing`, `copying`, `flushing`, `finishing`), `progress`, `files`, `filesDone`, `bytes`, `bytesDone`, `current` (fichier en cours), `currentProgress` (0 à 100 de ce fichier), `speed`, `etaSeconds`, `idleSeconds`, `attempts`, `nextTryAt`, `lastError`, `failure` (code de sorraa) |

Les nombres sont bruts (octets, secondes) : le client les met en forme dans sa
langue. La liste tient tout ce qui est dans la file de sorraa (téléchargement,
attente d'import, import, import échoué), l'import d'abord, et un échec de
téléchargement de moins de 24 h tant que rien de plus récent n'a été pris pour
le même film, saison ou épisode. Radarr et Sonarr ne donnent pas ce détail :
`transfers` est vide, `download` et `imports` restent seuls.

`download` ne compte que ce qui est encore chez le client de téléchargement :
une release terminée qui attend son import n'y est plus (elle y donnait une
barre à 100 % sans titre).

`finished` garde dix heures ce qui est arrivé dans la bibliothèque de sorraa,
à part de `transfers` pour qu'un client d'avant ne le prenne pas pour une
release en route. `active` ne dit que ce qui est encore en route. Chaque entrée
porte `id`, `releaseName`, `season`, `episode`, `size`, `files`, `client`,
`indexer`, `protocol`, les quatre moments du parcours (`requestedAt`,
`grabbedAt`, `downloadedAt`, `importedAt`, ISO 8601) et `recap`, le temps mis
à chaque étape en secondes :

| Champ de `recap` | Sens |
|---|---|
| `waitSeconds` | de la demande à la prise d'une release ; `null` sans demande connue avant la prise |
| `downloadSeconds`, `importSeconds` | le téléchargement, puis l'import ; `null` ensemble quand la fin du téléchargement n'a pas été vue passer |
| `transferSeconds` | de la prise à l'arrivée, toujours connu : c'est lui qu'on écrit quand les deux précédents manquent |
| `totalSeconds` | de la demande (à défaut, de la prise) à l'arrivée |

sorraa garde l'heure de fin d'un téléchargement mais ne la rend pas : MediaHub
la note au passage, tant que la release attend ou subit son import, et la
garde en mémoire. Si personne ne regardait à ce moment-là, ou après un
redémarrage de MediaHub, `downloadedAt` vaut `null`.

`arrived` d'une demande résume ces mêmes releases pour une ligne de liste. Une
seule release garde son `recap` tel quel. À plusieurs (les épisodes d'une
saison), les téléchargements et les imports se chevauchent : `recap` va de la
première prise à la dernière arrivée (`transferSeconds`), `downloadSeconds` et
`importSeconds` valent `null`, et `waitSeconds` court de la demande la plus
ancienne à cette première prise.

### Modération

`PATCH /requests/:id` avec `{ "action": "approve" }` ou
`{ "action": "decline", "reason": "..." }`. Une demande déjà partielle ou
disponible rend `409`. Le refus ne retire rien de Radarr ou Sonarr. Le statut
numérique `6` n'existe que dans cette API et dans la liste de l'interface.

## Évènements sortants (MediaHub vers Onyx)

Configuration côté MediaHub : réglage `onyx_webhook_url` (ou variable
`ONYX_WEBHOOK_URL`), URL complète de la route d'Onyx qui reçoit les évènements ;
vide, elle est déduite de `onyx_url`. La clé est la clé d'intégration (réglage
`player_integration_api_key` ou variable `PLAYER_INTEGRATION_API_KEY`). Sans URL
ni adresse d'Onyx, rien n'est envoyé. Côté Onyx la route est `POST {Onyx}/api/integrations/mediahub/events` (c'est la valeur à mettre).

`POST <ONYX_WEBHOOK_URL>`, corps JSON :

```json
{ "id": "uuid", "event": "request.created", "apiVersion": 1, "occurredAt": "ISO 8601", "data": { } }
```

| En-tête | Valeur |
|---|---|
| `Authorization` | `Bearer <PLAYER_INTEGRATION_API_KEY>` |
| `X-MediaHub-Event` | nom de l'évènement |
| `X-MediaHub-Delivery` | même `id` que le corps, pour dédoublonner |
| `X-MediaHub-Signature` | `sha256=` + HMAC-SHA256 du corps brut, clé = la clé d'intégration |

Onyx répond `2xx`. MediaHub réessaie 3 fois (0,5 s puis 1 s) sur erreur réseau,
5xx, 408 et 429, pas sur les autres 4xx. Un évènement perdu est rattrapé par
`GET /requests/feed` et `GET /requests`.

| Évènement | Quand | `data` |
|---|---|---|
| `webhook.test` | `POST /webhook/test` | `{ "message": "..." }` |
| `request.created` | demande créée via l'API | `{ request, requesterId }` (`event_request_created.json`) |
| `request.status_changed` | import Radarr/Sonarr, approbation, refus | `{ request, previousStatus, requesterId }` (`event_request_status_changed.json`) |
| `request.deleted` | suppression via l'API, ou demande arrivée dont le média a été supprimé (rapprochement, `docs/sorraa-integration.md`) | `{ request, requesterId }` |
| `media.imported` | import fini par Radarr, Sonarr ou sorraa | `{ tmdbId, mediaType, seasons?, paths, settled? }` (`event_media_imported.json`). `settled: true` (sorraa) : le fichier est en place et entier, Onyx peut le regarder tout de suite au lieu d'attendre la fin d'un déplacement |

`paths` sont les chemins vus par Radarr/Sonarr (peut être vide si l'évènement
Radarr/Sonarr n'en donne pas). Les créations faites depuis l'interface web de
MediaHub ne déclenchent pas `request.created` : seule l'API v1 le fait.
Les changements de statut dus à la synchronisation de l'interface ne sont pas
émis non plus ; `media.imported` et `request.status_changed` partent des
webhooks Radarr/Sonarr.
