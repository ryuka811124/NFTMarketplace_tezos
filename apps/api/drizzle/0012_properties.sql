CREATE TABLE "document_reads" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"document_id" bigint NOT NULL,
	"address" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "documents" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"title" text NOT NULL,
	"kind" text NOT NULL,
	"access" text NOT NULL,
	"mime" text NOT NULL,
	"bytes" integer NOT NULL,
	"sha256" text NOT NULL,
	"blob" text NOT NULL,
	"by" text NOT NULL,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kyc_checks" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"address" text NOT NULL,
	"provider" text NOT NULL,
	"reference" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"tier" integer DEFAULT 1 NOT NULL,
	"expires_at" timestamp with time zone,
	"decided_at" timestamp with time zone,
	"op_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "kyc_checks_reference_unique" UNIQUE("reference")
);
--> statement-breakpoint
CREATE TABLE "property_updates" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"day" date NOT NULL,
	"valuation_usd" double precision,
	"occupancy_pct" double precision,
	"next_payout" date,
	"area_rent_usd" double precision,
	"area_vacancy_pct" double precision,
	"source" text NOT NULL,
	"by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cases" ADD COLUMN "data" jsonb;--> statement-breakpoint
ALTER TABLE "document_reads" ADD CONSTRAINT "document_reads_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_slug_collections_slug_fk" FOREIGN KEY ("slug") REFERENCES "public"."collections"("slug") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_updates" ADD CONSTRAINT "property_updates_slug_collections_slug_fk" FOREIGN KEY ("slug") REFERENCES "public"."collections"("slug") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "document_reads_idx" ON "document_reads" USING btree ("document_id","id");--> statement-breakpoint
CREATE INDEX "documents_slug_idx" ON "documents" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "kyc_checks_address_idx" ON "kyc_checks" USING btree ("address","id");--> statement-breakpoint
CREATE UNIQUE INDEX "kyc_checks_pending_idx" ON "kyc_checks" USING btree ("address") WHERE status = 'pending';--> statement-breakpoint
CREATE INDEX "property_updates_slug_idx" ON "property_updates" USING btree ("slug","day");