CREATE TABLE "inactive_prompts" (
	"prompt_group_id" uuid PRIMARY KEY NOT NULL,
	"manager_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "inactive_prompts" ADD CONSTRAINT "inactive_prompts_manager_id_users_id_fk" FOREIGN KEY ("manager_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inactive_prompts_manager_index" ON "inactive_prompts" USING btree ("manager_id");