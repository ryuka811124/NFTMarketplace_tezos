CREATE TABLE "collection_stats_daily" (
	"slug" text NOT NULL,
	"day" date NOT NULL,
	"floor_mutez" bigint,
	"vol_mutez" bigint DEFAULT 0 NOT NULL,
	"sales" integer DEFAULT 0 NOT NULL,
	"owners" integer DEFAULT 0 NOT NULL,
	"listed_pct" double precision DEFAULT 0 NOT NULL,
	CONSTRAINT "collection_stats_daily_slug_day_pk" PRIMARY KEY("slug","day")
);
--> statement-breakpoint
ALTER TABLE "collection_stats_daily" ADD CONSTRAINT "collection_stats_daily_slug_collections_slug_fk" FOREIGN KEY ("slug") REFERENCES "public"."collections"("slug") ON DELETE cascade ON UPDATE no action;