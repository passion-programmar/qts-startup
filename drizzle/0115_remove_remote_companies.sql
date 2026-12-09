-- The Remote companies page is removed (2026-12-09): its triggers on jobs and bids, their functions and its
-- table go. Safe while older code is still live: jobs and bids saves no longer call anything, and only the
-- removed page read the table. users.can_view_remote_companies is dropped in a later migration, once no
-- live code reads it.
DROP TRIGGER IF EXISTS remote_companies_from_job ON jobs;--> statement-breakpoint
DROP TRIGGER IF EXISTS remote_companies_from_bid ON bids;--> statement-breakpoint
DROP FUNCTION IF EXISTS qts_remote_companies_from_job();--> statement-breakpoint
DROP FUNCTION IF EXISTS qts_remote_companies_from_bid();--> statement-breakpoint
DROP FUNCTION IF EXISTS qts_record_remote_job(text, text, text, text, integer, integer, timestamp with time zone);--> statement-breakpoint
DROP FUNCTION IF EXISTS qts_is_fully_remote(text, text);--> statement-breakpoint
DROP TABLE IF EXISTS "remote_company_jobs" CASCADE;
