CREATE TABLE "useful_prompt_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"manager_id" uuid NOT NULL,
	"name" text NOT NULL,
	"color" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "useful_prompt_settings" (
	"prompt_key" uuid PRIMARY KEY NOT NULL,
	"manager_id" uuid NOT NULL,
	"category_id" uuid,
	"kind" text DEFAULT 'prompt' NOT NULL,
	"pinned" boolean DEFAULT false NOT NULL,
	CONSTRAINT "useful_prompt_settings_kind_check" CHECK ("useful_prompt_settings"."kind" in ('prompt', 'note'))
);
--> statement-breakpoint
ALTER TABLE "useful_prompt_categories" ADD CONSTRAINT "useful_prompt_categories_manager_id_users_id_fk" FOREIGN KEY ("manager_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "useful_prompt_settings" ADD CONSTRAINT "useful_prompt_settings_manager_id_users_id_fk" FOREIGN KEY ("manager_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "useful_prompt_settings" ADD CONSTRAINT "useful_prompt_settings_category_id_useful_prompt_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."useful_prompt_categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "useful_prompt_categories_manager_name_unique" ON "useful_prompt_categories" USING btree ("manager_id","name");--> statement-breakpoint
CREATE INDEX "useful_prompt_settings_manager_index" ON "useful_prompt_settings" USING btree ("manager_id");