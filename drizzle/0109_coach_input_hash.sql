ALTER TABLE "coach_proposals" ADD COLUMN "input_hash" text;--> statement-breakpoint
CREATE INDEX "idx_coach_proposals_input_hash" ON "coach_proposals" USING btree ("user_id","input_hash");