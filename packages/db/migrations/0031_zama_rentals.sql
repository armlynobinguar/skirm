ALTER TABLE "rental_offers" DROP CONSTRAINT "rental_offers_price_ck";--> statement-breakpoint
ALTER TABLE "rental_offers" ADD COLUMN "contract_address" text;--> statement-breakpoint
ALTER TABLE "rental_offers" ADD COLUMN "chain_offer_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX "rental_offers_chain_uq" ON "rental_offers" USING btree ("contract_address","chain_offer_id") WHERE "rental_offers"."chain_offer_id" is not null;--> statement-breakpoint
ALTER TABLE "rental_offers" ADD CONSTRAINT "rental_offers_price_ck" CHECK ("rental_offers"."price_yocto" > 0 or "rental_offers"."chain_offer_id" is not null);