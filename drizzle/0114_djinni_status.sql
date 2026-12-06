ALTER TABLE "profiles" ADD COLUMN "djinni_status" text DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE "profiles" ADD COLUMN "djinni_status_changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_djinni_status_check" CHECK ("profiles"."djinni_status" in ('none', 'live', 'blocked'));