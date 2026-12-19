CREATE TABLE "allowlist" (
	"address" text PRIMARY KEY NOT NULL,
	"tier" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone,
	"blocked" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rent_distributions" (
	"rent_contract" text NOT NULL,
	"id" bigint NOT NULL,
	"contract" text NOT NULL,
	"token_id" bigint NOT NULL,
	"period" text NOT NULL,
	"snapshot_level" integer NOT NULL,
	"total_mutez" bigint NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"deadline" timestamp with time zone NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"xtz_usd" double precision,
	"op_hash" text,
	CONSTRAINT "rent_distributions_rent_contract_id_pk" PRIMARY KEY("rent_contract","id")
);
--> statement-breakpoint
CREATE TABLE "rent_shares" (
	"rent_contract" text NOT NULL,
	"distribution_id" bigint NOT NULL,
	"holder" text NOT NULL,
	"amount_mutez" bigint NOT NULL,
	"claimed_at" timestamp with time zone,
	CONSTRAINT "rent_shares_rent_contract_distribution_id_holder_pk" PRIMARY KEY("rent_contract","distribution_id","holder")
);
--> statement-breakpoint
ALTER TABLE "drops" ADD COLUMN "token_id" bigint;--> statement-breakpoint
ALTER TABLE "drops" ADD COLUMN "serial" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "drops" ADD COLUMN "drops_contract" text;--> statement-breakpoint
ALTER TABLE "drops" ADD COLUMN "drop_id" bigint;--> statement-breakpoint
ALTER TABLE "drops" ADD COLUMN "active" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "drops" ADD COLUMN "ends_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "token_ids" jsonb;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "criteria" text;--> statement-breakpoint
ALTER TABLE "tokens" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "tokens" ADD COLUMN "artifact_uri" text;--> statement-breakpoint
ALTER TABLE "tokens" ADD COLUMN "mime" text;--> statement-breakpoint
ALTER TABLE "tokens" ADD COLUMN "creator" text;--> statement-breakpoint
ALTER TABLE "tokens" ADD COLUMN "royalty_bps" integer;--> statement-breakpoint
ALTER TABLE "tokens" ADD COLUMN "max_supply" bigint;--> statement-breakpoint
ALTER TABLE "tokens" ADD COLUMN "frozen" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "rent_distributions_contract_idx" ON "rent_distributions" USING btree ("contract");--> statement-breakpoint
CREATE INDEX "rent_shares_holder_idx" ON "rent_shares" USING btree ("holder");