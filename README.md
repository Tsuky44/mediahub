<div align="center">

<img src="next-app/public/logo.png" alt="MediaHub" width="110">

# MediaHub

**Une seule interface pour ta médiathèque : demander, télécharger, regarder, suivre.**

![Emby](https://img.shields.io/badge/Emby-52B54B?style=flat-square&logo=emby&logoColor=white)
![Jellyfin](https://img.shields.io/badge/Jellyfin-00A4DC?style=flat-square&logo=jellyfin&logoColor=white)
![Plex](https://img.shields.io/badge/Plex-EBAF00?style=flat-square&logo=plex&logoColor=black)
![Radarr](https://img.shields.io/badge/Radarr-FFCB3D?style=flat-square&logo=radarr&logoColor=black)
![Sonarr](https://img.shields.io/badge/Sonarr-2596BE?style=flat-square&logo=sonarr&logoColor=white)
![qBittorrent](https://img.shields.io/badge/qBittorrent-2F67BA?style=flat-square&logo=qbittorrent&logoColor=white)
![Prowlarr](https://img.shields.io/badge/Prowlarr-E66001?style=flat-square)
![Unraid](https://img.shields.io/badge/Unraid-F15A2C?style=flat-square&logo=unraid&logoColor=white)
![WhatsApp](https://img.shields.io/badge/WhatsApp-25D366?style=flat-square&logo=whatsapp&logoColor=white)

<img src="docs/screenshots/accueil.webp" alt="Tableau de bord" width="100%">

</div>

## Comment ça marche

1. On se connecte avec son compte Emby, Jellyfin ou Plex.
2. On cherche un film ou une série et on clique sur **Demander**.
3. MediaHub transmet à Radarr ou Sonarr<sup>\*</sup> et suit le téléchargement.
4. Le titre arrive dans la médiathèque, avec une notification.

<sub>\* ou à [sorraa](docs/sorraa-integration.md), qui remplace les deux.</sub>

| Demander | Ma médiathèque |
|---|---|
| ![Demander](docs/screenshots/demander.webp) | ![Médiathèque](docs/screenshots/mediatheque.webp) |
| **Fiche d'un titre** | **Téléchargements** |
| ![Fiche](docs/screenshots/fiche.webp) | ![Téléchargements](docs/screenshots/telechargements.webp) |
| **Statistiques et lectures en direct** | **Intégrations** |
| ![Statistiques](docs/screenshots/statistiques.webp) | ![Intégrations](docs/screenshots/integrations.webp) |

## Services compatibles

| Rôle | Services |
|---|---|
| Serveur média (connexion, bibliothèque, statistiques) | Emby, Jellyfin, Plex, Onyx |
| Gestion des demandes | Radarr et Sonarr, ou sorraa |
| Téléchargements et recherche | qBittorrent, Prowlarr |
| Stockage | SMB, FTP, Unraid |
| Notifications | Dans l'app, WhatsApp (Evolution API) |

Seul le serveur média est obligatoire. Le reste s'active dans **Paramètres**.

## Installation

Il faut Docker sur une machine x86-64 (amd64).

**1. Récupérer les fichiers**

```bash
mkdir mediahub && cd mediahub
curl -fo docker-compose.yml https://raw.githubusercontent.com/tsuky44/mediahub/main/docker-compose.public.yml
curl -fo .env https://raw.githubusercontent.com/tsuky44/mediahub/main/.env.example
```

**2. Remplir `.env`**

| Variable | Valeur |
|---|---|
| `NEXTAUTH_SECRET` | Le résultat de `openssl rand -base64 32` |
| `NEXTAUTH_URL` | L'adresse exacte ouverte dans le navigateur, par exemple `http://192.168.1.10:3008` ou `https://mediahub.exemple.com` |
| `APP_PORT` | Le port exposé, `3008` par défaut |

**3. Démarrer**

```bash
docker compose up -d
```

**4. Configurer**

Ouvrir l'adresse choisie, sélectionner Emby, Jellyfin ou Onyx, puis renseigner son URL (et sa clé API pour Emby et Jellyfin). Le premier compte qui se connecte devient administrateur. Plex et les autres services s'ajoutent ensuite dans **Paramètres**.

> Pour les URL des services, utiliser l'IP de la machine ou le nom du conteneur, pas `localhost`.

## Au quotidien

Mettre à jour :

```bash
docker compose pull && docker compose up -d
```

Sauvegarder : **Paramètres > Sauvegarde**, ou copier le dossier `data/db` conteneur arrêté.

| Problème | Solution |
|---|---|
| Retour à la page de connexion après s'être connecté | `NEXTAUTH_URL` doit être exactement l'adresse du navigateur (`http` ou `https`, port compris) |
| Un service ne répond pas | Son URL doit être joignable depuis le conteneur |

## Développement

```bash
cd next-app
pnpm install --no-frozen-lockfile
pnpm dev
```

L'app tourne sur `http://localhost:4300`. À la racine, `docker compose up --build` construit l'image depuis les sources (avec un `.env` rempli).

Intégrations : [API du lecteur](docs/player-integration/v1/README.md), [sorraa](docs/sorraa-integration.md).

<sub>Données et affiches : [TMDB](https://www.themoviedb.org). MediaHub utilise l'API TMDB mais n'est ni approuvé ni certifié par TMDB. Captures réalisées avec des données de démonstration.</sub>
