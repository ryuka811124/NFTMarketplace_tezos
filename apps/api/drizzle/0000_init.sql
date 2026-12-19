CREATE TABLE "activity" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"op_hash" text NOT NULL,
	"level" integer DEFAULT 0 NOT NULL,
	"ts" timestamp with time zone NOT NULL,
	"kind" text NOT NULL,
	"contract" text NOT NULL,
	"token_id" bigint NOT NULL,
	"from_addr" text NOT NULL,
	"to_addr" text NOT NULL,
	"price_mutez" bigint,
	"xtz_usd" double precision
);
--> statement-breakpoint
CREATE TABLE "collection_stats" (
	"slug" text PRIMARY KEY NOT NULL,
	"floor_change_pct" double precision DEFAULT 0 NOT NULL,
	"vol_1d_mutez" bigint DEFAULT 0 NOT NULL,
	"vol_total_mutez" bigint DEFAULT 0 NOT NULL,
	"sales_1d" integer DEFAULT 0 NOT NULL,
	"owners" integer DEFAULT 0 NOT NULL,
	"listed_pct" double precision DEFAULT 0 NOT NULL,
	"spark" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "collections" (
	"slug" text PRIMARY KEY NOT NULL,
	"contract" text NOT NULL,
	"name" text NOT NULL,
	"category" text NOT NULL,
	"creator" text NOT NULL,
	"creator_addr" text NOT NULL,
	"verified" boolean DEFAULT false NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"supply" integer NOT NULL,
	"royalty_pct" double precision DEFAULT 0 NOT NULL,
	"display" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "collections_contract_unique" UNIQUE("contract")
);
--> statement-breakpoint
CREATE TABLE "drops" (
	"slug" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"creator" text NOT NULL,
	"category" text NOT NULL,
	"contract" text,
	"price_mutez" bigint NOT NULL,
	"supply" integer NOT NULL,
	"minted" integer DEFAULT 0 NOT NULL,
	"per_wallet" integer NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"media" text NOT NULL,
	"blurb" text DEFAULT '' NOT NULL,
	"display" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "holdings" (
	"contract" text NOT NULL,
	"token_id" bigint NOT NULL,
	"owner" text NOT NULL,
	"amount" bigint NOT NULL,
	CONSTRAINT "holdings_contract_token_id_owner_pk" PRIMARY KEY("contract","token_id","owner")
);
--> statement-breakpoint
CREATE TABLE "listings" (
	"id" bigint PRIMARY KEY NOT NULL,
	"contract" text NOT NULL,
	"token_id" bigint NOT NULL,
	"seller" text NOT NULL,
	"price_mutez" bigint NOT NULL,
	"amount" bigint DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"expires_at" timestamp with time zone,
	"op_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "offers" (
	"id" bigint PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"contract" text NOT NULL,
	"token_id" bigint,
	"trait" jsonb,
	"bidder" text NOT NULL,
	"price_mutez" bigint NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"expires_at" timestamp with time zone,
	"op_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tokens" (
	"contract" text NOT NULL,
	"token_id" bigint NOT NULL,
	"name" text NOT NULL,
	"seed" bigint DEFAULT 0 NOT NULL,
	"media" text NOT NULL,
	"metadata_uri" text,
	"traits" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"rank" integer DEFAULT 0 NOT NULL,
	"units" integer,
	"likes" integer DEFAULT 0 NOT NULL,
	"last_sale_mutez" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tokens_contract_token_id_pk" PRIMARY KEY("contract","token_id")
);
--> statement-breakpoint
ALTER TABLE "collection_stats" ADD CONSTRAINT "collection_stats_slug_collections_slug_fk" FOREIGN KEY ("slug") REFERENCES "public"."collections"("slug") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tokens" ADD CONSTRAINT "tokens_contract_collections_contract_fk" FOREIGN KEY ("contract") REFERENCES "public"."collections"("contract") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "activity_contract_ts_idx" ON "activity" USING btree ("contract","ts");--> statement-breakpoint
CREATE INDEX "activity_ts_idx" ON "activity" USING btree ("ts");--> statement-breakpoint
CREATE INDEX "holdings_owner_idx" ON "holdings" USING btree ("owner");--> statement-breakpoint
CREATE INDEX "listings_token_idx" ON "listings" USING btree ("contract","token_id","status");--> statement-breakpoint
CREATE INDEX "offers_token_idx" ON "offers" USING btree ("contract","token_id","status");--> statement-breakpoint
CREATE INDEX "offers_bidder_idx" ON "offers" USING btree ("bidder");