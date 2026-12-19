CREATE TABLE "admin_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"admin" text NOT NULL,
	"action" text NOT NULL,
	"target" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "blocked_addresses" (
	"address" text PRIMARY KEY NOT NULL,
	"source" text NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cases" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"opened_by" text NOT NULL,
	"target" jsonb NOT NULL,
	"target_key" text NOT NULL,
	"reason" text NOT NULL,
	"details" text DEFAULT '' NOT NULL,
	"links" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"note" text,
	"closed_by" text,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wallets" (
	"address" text PRIMARY KEY NOT NULL,
	"first_seen" timestamp with time zone,
	"funder" text,
	"funder_shared" boolean DEFAULT false NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "activity" ADD COLUMN "flag" text;--> statement-breakpoint
ALTER TABLE "activity" ADD COLUMN "excluded" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "activity" ADD COLUMN "reviewed_by" text;--> statement-breakpoint
ALTER TABLE "collections" ADD COLUMN "moderation" text DEFAULT 'ok' NOT NULL;--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "verified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tokens" ADD COLUMN "moderation" text DEFAULT 'ok' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "cases_open_once_idx" ON "cases" USING btree ("kind","opened_by","target_key") WHERE status = 'open';--> statement-breakpoint
CREATE INDEX "cases_queue_idx" ON "cases" USING btree ("status","kind","id");--> statement-breakpoint
CREATE INDEX "cases_target_idx" ON "cases" USING btree ("target_key");--> statement-breakpoint
CREATE VIEW "public"."live_listings" AS (select "marketplace", "id", "contract", "token_id", "seller", "price_mutez", "amount", "status", "expires_at", "op_hash", "created_at" from "listings" where status = 'active' AND (expires_at IS NULL OR expires_at > now())
  AND NOT EXISTS (SELECT 1 FROM blocked_addresses b WHERE b.address = listings.seller)
  AND NOT EXISTS (SELECT 1 FROM collections c WHERE c.contract = listings.contract AND c.moderation <> 'ok')
  AND NOT EXISTS (SELECT 1 FROM tokens t WHERE t.contract = listings.contract AND t.token_id = listings.token_id AND t.moderation <> 'ok'));--> statement-breakpoint
CREATE VIEW "public"."live_offers" AS (select "marketplace", "id", "kind", "contract", "token_id", "token_ids", "criteria", "bidder", "price_mutez", "status", "expires_at", "op_hash", "created_at" from "offers" where status = 'active' AND (expires_at IS NULL OR expires_at > now())
  AND NOT EXISTS (SELECT 1 FROM blocked_addresses b WHERE b.address = offers.bidder)
  AND NOT EXISTS (SELECT 1 FROM collections c WHERE c.contract = offers.contract AND c.moderation <> 'ok')
  AND NOT EXISTS (SELECT 1 FROM tokens t WHERE t.contract = offers.contract AND t.token_id = offers.token_id AND t.moderation <> 'ok'));