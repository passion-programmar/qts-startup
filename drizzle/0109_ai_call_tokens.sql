ALTER TABLE "gemini_api_call_logs" ADD COLUMN "provider" text;--> statement-breakpoint
ALTER TABLE "gemini_api_call_logs" ADD COLUMN "model_id" text;--> statement-breakpoint
ALTER TABLE "gemini_api_call_logs" ADD COLUMN "sent_tokens" integer;--> statement-breakpoint
ALTER TABLE "gemini_api_call_logs" ADD COLUMN "received_tokens" integer;--> statement-breakpoint
ALTER TABLE "gemini_api_call_logs" ADD COLUMN "total_tokens" integer;--> statement-breakpoint
ALTER TABLE "gemini_api_call_logs" ADD COLUMN "attempt_id" uuid;--> statement-breakpoint
ALTER TABLE "gemini_api_call_logs" ADD COLUMN "purpose" text;--> statement-breakpoint
ALTER TABLE "gemini_key_usage_events" ADD COLUMN "output_tokens" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- 2026-11-29: exact AI token use. Groq's per-minute and per-day token limits count what is sent and
-- what comes back, so a slot's token use is input_tokens + output_tokens. The daily token limit is
-- now checked here too, inside the same per-slot lock, instead of only from an earlier snapshot.
-- This version returns the new usage row's id (null = no room), so the call can write its exact
-- token counts onto that row afterwards without searching for it.
CREATE OR REPLACE FUNCTION reserve_gemini_generation(
	p_key_hash text,
	p_lease_id uuid,
	p_input_tokens integer,
	p_max_requests_per_minute integer,
	p_max_requests_per_day integer,
	p_max_tokens_per_minute integer,
	p_max_tokens_per_day integer
) RETURNS uuid
LANGUAGE plpgsql
AS $$
DECLARE
	v_now timestamp with time zone;
	v_minute_start timestamp with time zone;
	v_day_start timestamp with time zone;
	v_usage_start timestamp with time zone;
	v_minute_requests integer;
	v_minute_tokens bigint;
	v_day_requests integer;
	v_day_tokens bigint;
	v_event_id uuid;
BEGIN
	IF p_input_tokens < 0 OR
		p_max_requests_per_minute < 1 OR
		p_max_requests_per_day < 1 OR
		p_max_tokens_per_minute < 1 OR
		(p_max_tokens_per_day IS NOT NULL AND p_max_tokens_per_day < 1) THEN
		RAISE EXCEPTION 'Gemini request limits and input token count must be valid.';
	END IF;

	PERFORM pg_advisory_xact_lock(hashtextextended(p_key_hash, 0));
	v_now := clock_timestamp();
	v_minute_start := v_now - interval '1 minute';
	v_day_start :=
		date_trunc('day', v_now AT TIME ZONE 'America/Los_Angeles')
		AT TIME ZONE 'America/Los_Angeles';
	v_usage_start := LEAST(v_minute_start, v_day_start);

	IF NOT EXISTS (
		SELECT 1
		FROM gemini_key_busy_leases
		WHERE key_hash = p_key_hash
			AND lease_id = p_lease_id
			AND expires_at > v_now
	) THEN
		RETURN NULL;
	END IF;

	SELECT
		(count(*) FILTER (WHERE occurred_at > v_minute_start))::integer,
		COALESCE(sum(input_tokens + output_tokens) FILTER (WHERE occurred_at > v_minute_start), 0),
		(count(*) FILTER (WHERE occurred_at >= v_day_start))::integer,
		COALESCE(sum(input_tokens + output_tokens) FILTER (WHERE occurred_at >= v_day_start), 0)
	INTO
		v_minute_requests,
		v_minute_tokens,
		v_day_requests,
		v_day_tokens
	FROM gemini_key_usage_events
	WHERE key_hash = p_key_hash
		AND occurred_at >= v_usage_start;

	IF v_minute_requests >= p_max_requests_per_minute OR
		v_day_requests >= p_max_requests_per_day OR
		p_input_tokens > p_max_tokens_per_minute OR
		v_minute_tokens + p_input_tokens > p_max_tokens_per_minute OR
		(p_max_tokens_per_day IS NOT NULL AND v_day_tokens + p_input_tokens > p_max_tokens_per_day) THEN
		RETURN NULL;
	END IF;

	INSERT INTO gemini_key_usage_events (key_hash, input_tokens)
	VALUES (p_key_hash, p_input_tokens)
	RETURNING id INTO v_event_id;

	UPDATE gemini_key_busy_leases
	SET expires_at = v_now + interval '2 minutes'
	WHERE key_hash = p_key_hash AND lease_id = p_lease_id;

	RETURN v_event_id;
END;
$$;
--> statement-breakpoint
-- The six-argument form the deployed code still calls until the new code is live: same rules, no
-- daily token limit, true or false as before. Kept so nothing breaks between this migration and the
-- deploy.
CREATE OR REPLACE FUNCTION reserve_gemini_generation(
	p_key_hash text,
	p_lease_id uuid,
	p_input_tokens integer,
	p_max_requests_per_minute integer,
	p_max_requests_per_day integer,
	p_max_input_tokens_per_minute integer
) RETURNS boolean
LANGUAGE plpgsql
AS $$
BEGIN
	RETURN reserve_gemini_generation(
		p_key_hash,
		p_lease_id,
		p_input_tokens,
		p_max_requests_per_minute,
		p_max_requests_per_day,
		p_max_input_tokens_per_minute,
		NULL::integer
	) IS NOT NULL;
END;
$$;
