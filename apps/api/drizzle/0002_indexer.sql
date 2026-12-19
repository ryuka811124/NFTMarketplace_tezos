CREATE TABLE "indexer_state" (
	"name" text PRIMARY KEY NOT NULL,
	"level" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "collections" ADD COLUMN "indexed" boolean DEFAULT false NOT NULL;