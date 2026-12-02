CREATE TABLE "zama_drips" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"address" text NOT NULL,
	"amount_wei" numeric(40, 0) NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"tx_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "zama_drips_status_ck" CHECK ("zama_drips"."status" in ('pending', 'sent', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "zama_drips" ADD CONSTRAINT "zama_drips_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "zama_drips_account_idx" ON "zama_drips" USING btree ("account_id","created_at");--> statement-breakpoint
CREATE INDEX "zama_drips_address_idx" ON "zama_drips" USING btree ("address","created_at");--> statement-breakpoint
CREATE INDEX "zama_drips_created_idx" ON "zama_drips" USING btree ("created_at");