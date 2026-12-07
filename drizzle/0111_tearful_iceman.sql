CREATE TABLE "coach_chat_turns" (
	"id" serial PRIMARY KEY NOT NULL,
	"chat_id" integer NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"tool_calls" jsonb,
	"proposals" jsonb,
	"status" text DEFAULT 'done' NOT NULL,
	"note" text,
	"model" text,
	"input_tokens" integer,
	"output_tokens" integer,
	"cache_read_tokens" integer,
	"cache_write_tokens" integer,
	"cost_usd" numeric(10, 4),
	"estimate_usd" numeric(10, 4),
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "coach_chats" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"planned_session_id" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "coach_chat_turns" ADD CONSTRAINT "coach_chat_turns_chat_id_coach_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."coach_chats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coach_chat_turns" ADD CONSTRAINT "coach_chat_turns_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coach_chats" ADD CONSTRAINT "coach_chats_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_coach_chat_turns_chat" ON "coach_chat_turns" USING btree ("chat_id","id");--> statement-breakpoint
CREATE INDEX "idx_coach_chat_turns_user_created" ON "coach_chat_turns" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_coach_chat_turns_status" ON "coach_chat_turns" USING btree ("status","updated_at");--> statement-breakpoint
CREATE INDEX "idx_coach_chats_user" ON "coach_chats" USING btree ("user_id","updated_at");