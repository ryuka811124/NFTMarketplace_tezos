CREATE TABLE "drop_permits" (
	"drop" text NOT NULL,
	"address" text NOT NULL,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "drop_permits_drop_address_pk" PRIMARY KEY("drop","address")
);
--> statement-breakpoint
ALTER TABLE "drops" ADD COLUMN "guard" text;--> statement-breakpoint
ALTER TABLE "drop_permits" ADD CONSTRAINT "drop_permits_drop_drops_slug_fk" FOREIGN KEY ("drop") REFERENCES "public"."drops"("slug") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "drop_permits_source_idx" ON "drop_permits" USING btree ("drop","source");