-- Listings and offers are keyed by marketplace contract and id, so several
-- marketplace contracts (and the seeded demo data) can reuse the same ids.
-- Rows that already exist came from the demo seed.
ALTER TABLE "listings" DROP CONSTRAINT "listings_pkey";--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "marketplace" text NOT NULL DEFAULT 'demo';--> statement-breakpoint
ALTER TABLE "listings" ALTER COLUMN "marketplace" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "listings" ADD CONSTRAINT "listings_marketplace_id_pk" PRIMARY KEY("marketplace","id");--> statement-breakpoint
ALTER TABLE "offers" DROP CONSTRAINT "offers_pkey";--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "marketplace" text NOT NULL DEFAULT 'demo';--> statement-breakpoint
ALTER TABLE "offers" ALTER COLUMN "marketplace" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_marketplace_id_pk" PRIMARY KEY("marketplace","id");
