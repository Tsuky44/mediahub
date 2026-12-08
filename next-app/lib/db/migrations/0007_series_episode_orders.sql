-- Decoupage en saisons retenu pour chaque serie (lib/episode-order) : un groupe d'episodes
-- TMDB, ou l'ordre de diffusion (group_id vide). source : default, manager ou user.
-- Appliquee au demarrage par lib/db/drizzle.ts (TABLE_DEFINITIONS).

CREATE TABLE IF NOT EXISTS "series_episode_orders" (
	"tmdb_id" INTEGER PRIMARY KEY NOT NULL,
	"group_id" TEXT NOT NULL DEFAULT '',
	"source" TEXT NOT NULL,
	"updated_at" INTEGER NOT NULL
);
