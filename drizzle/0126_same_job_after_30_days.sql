DROP INDEX "jobs_manager_candidate_title_company_unique";--> statement-breakpoint
DROP INDEX "jobs_title_company_key_candidate_unique";--> statement-breakpoint
CREATE INDEX "jobs_manager_candidate_title_company_index" ON "jobs" USING btree ("manager_id","candidate_id",lower(btrim("job_title")),lower(btrim("company")));--> statement-breakpoint
CREATE INDEX "jobs_title_company_key_candidate_index" ON "jobs" USING btree ("title_company_key","candidate_id");