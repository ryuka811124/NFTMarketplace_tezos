CREATE TABLE "media" (
	"cid" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"mime" text NOT NULL,
	"bytes" integer NOT NULL,
	"width" integer,
	"height" integer,
	"phash" text,
	"uploader" text NOT NULL,
	"status" text DEFAULT 'ok' NOT NULL,
	"pins" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "media_uploader_idx" ON "media" USING btree ("uploader");