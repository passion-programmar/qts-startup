ALTER TABLE "generation_runs" ADD COLUMN "plugin_save_token_hash" text;--> statement-breakpoint
ALTER TABLE "generation_runs" ADD COLUMN "plugin_save_token_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "generation_method" text DEFAULT 'chatgpt_page' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_generation_method_check" CHECK ("users"."generation_method" in ('chatgpt_page', 'chatgpt_plugin'));