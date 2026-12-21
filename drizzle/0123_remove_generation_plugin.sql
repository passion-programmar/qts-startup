ALTER TABLE "users" DROP CONSTRAINT "users_generation_method_check";--> statement-breakpoint
ALTER TABLE "generation_runs" DROP COLUMN "plugin_save_token_hash";--> statement-breakpoint
ALTER TABLE "generation_runs" DROP COLUMN "plugin_save_token_expires_at";--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "generation_method";