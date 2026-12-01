ALTER TABLE "tournament_entries" ADD COLUMN "evm_address" text;--> statement-breakpoint
ALTER TABLE "tournament_entries" ADD COLUMN "paid" boolean;--> statement-breakpoint
ALTER TABLE "tournaments" ADD COLUMN "sealed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "tournaments" ADD COLUMN "entry_fee" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "tournaments" ADD COLUMN "chain_seed" text;--> statement-breakpoint
ALTER TABLE "tournaments" ADD COLUMN "chain_seed_tx" text;--> statement-breakpoint
ALTER TABLE "tournaments" ADD CONSTRAINT "tournaments_entry_fee_ck" CHECK ("tournaments"."entry_fee" >= 0);