CREATE TABLE "articles" (
	"slug" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"body" text NOT NULL,
	"cover" text DEFAULT '' NOT NULL,
	"author" text NOT NULL,
	"collections" text[] DEFAULT '{}'::text[] NOT NULL,
	"published_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "equipped" (
	"key_id" bigint NOT NULL,
	"address" text NOT NULL,
	"contract" text NOT NULL,
	"token_id" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "equipped_key_id_address_contract_token_id_pk" PRIMARY KEY("key_id","address","contract","token_id")
);
--> statement-breakpoint
CREATE TABLE "item_sets" (
	"slug" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"blurb" text DEFAULT '' NOT NULL,
	"collection" text NOT NULL,
	"pieces" jsonb NOT NULL,
	"ends_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "match_items" (
	"match_id" bigint NOT NULL,
	"contract" text NOT NULL,
	"token_id" bigint NOT NULL,
	"address" text NOT NULL,
	"result" text NOT NULL,
	CONSTRAINT "match_items_match_id_contract_token_id_address_pk" PRIMARY KEY("match_id","contract","token_id","address")
);
--> statement-breakpoint
CREATE TABLE "matches" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"key_id" bigint,
	"ref" text NOT NULL,
	"game" text NOT NULL,
	"ended_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quest_awards" (
	"quest" text NOT NULL,
	"address" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quest_awards_quest_address_pk" PRIMARY KEY("quest","address")
);
--> statement-breakpoint
CREATE TABLE "quest_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"key_id" bigint NOT NULL,
	"ref" text NOT NULL,
	"address" text NOT NULL,
	"event" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quests" (
	"slug" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"blurb" text DEFAULT '' NOT NULL,
	"badge" text NOT NULL,
	"steps" jsonb NOT NULL,
	"starts_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ends_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN "scopes" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "exhibitions" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "equipped" ADD CONSTRAINT "equipped_key_id_api_keys_id_fk" FOREIGN KEY ("key_id") REFERENCES "public"."api_keys"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_sets" ADD CONSTRAINT "item_sets_collection_collections_slug_fk" FOREIGN KEY ("collection") REFERENCES "public"."collections"("slug") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "match_items" ADD CONSTRAINT "match_items_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_key_id_api_keys_id_fk" FOREIGN KEY ("key_id") REFERENCES "public"."api_keys"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quest_awards" ADD CONSTRAINT "quest_awards_quest_quests_slug_fk" FOREIGN KEY ("quest") REFERENCES "public"."quests"("slug") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quest_events" ADD CONSTRAINT "quest_events_key_id_api_keys_id_fk" FOREIGN KEY ("key_id") REFERENCES "public"."api_keys"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "equipped_token_idx" ON "equipped" USING btree ("contract","token_id");--> statement-breakpoint
CREATE INDEX "match_items_token_idx" ON "match_items" USING btree ("contract","token_id");--> statement-breakpoint
CREATE INDEX "match_items_address_idx" ON "match_items" USING btree ("address");--> statement-breakpoint
CREATE UNIQUE INDEX "matches_ref_idx" ON "matches" USING btree ("key_id","ref");--> statement-breakpoint
CREATE INDEX "quest_awards_address_idx" ON "quest_awards" USING btree ("address");--> statement-breakpoint
CREATE UNIQUE INDEX "quest_events_ref_idx" ON "quest_events" USING btree ("key_id","ref");--> statement-breakpoint
CREATE INDEX "quest_events_address_idx" ON "quest_events" USING btree ("address","event");