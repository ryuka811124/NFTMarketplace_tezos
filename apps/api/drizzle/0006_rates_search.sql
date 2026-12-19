CREATE TABLE "xtz_usd_rates" (
	"ts" timestamp with time zone PRIMARY KEY NOT NULL,
	"usd" double precision NOT NULL
);
--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS pg_trgm;
