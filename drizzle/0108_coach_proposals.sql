CREATE TABLE "coach_proposals" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"trigger" text NOT NULL,
	"trigger_refs" integer[] NOT NULL,
	"day" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"due_at" timestamp NOT NULL,
	"batch_id" text,
	"model" text,
	"summary" text,
	"changes" jsonb,
	"dropped" jsonb,
	"note" text,
	"input_tokens" integer,
	"output_tokens" integer,
	"cache_read_tokens" integer,
	"cache_write_tokens" integer,
	"cost_usd" numeric(10, 4),
	"created_at" timestamp DEFAULT now() NOT NULL,
	"submitted_at" timestamp,
	"decided_at" timestamp
);
--> statement-breakpoint
ALTER TABLE "coach_proposals" ADD CONSTRAINT "coach_proposals_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uniq_coach_proposals_user_trigger_day" ON "coach_proposals" USING btree ("user_id","trigger","day");--> statement-breakpoint
CREATE INDEX "idx_coach_proposals_user_status" ON "coach_proposals" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "idx_coach_proposals_status_due" ON "coach_proposals" USING btree ("status","due_at");