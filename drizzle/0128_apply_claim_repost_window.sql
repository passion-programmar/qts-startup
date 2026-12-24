-- (2026-12-24, the Manager) Apply and Auto Apply pick a reposted job like the rest of QTS counts it: a bid
-- for the same address always means applied; a bid for the same title + company only within 30 days of
-- the job row (repost-window.ts, jobHasBid). Until now these functions skipped a title + company applied
-- at any time, so a repost after 30 days was counted as ready but never picked. Only that clause changes,
-- in both overloads (the 5-argument one as in 0075, the 7-argument one as in 0127).
CREATE OR REPLACE FUNCTION claim_apply_attempt(
	p_manager_id uuid,
	p_browser_id uuid,
	p_limit integer,
	p_lease_seconds integer,
	p_skip_job_ids uuid[] DEFAULT '{}'
) RETURNS uuid
LANGUAGE plpgsql
AS $$
DECLARE
	v_now timestamp with time zone;
	v_live integer;
	v_job_id uuid;
	v_candidate_id uuid;
	v_attempt_id uuid;
BEGIN
	IF p_limit < 1 OR p_lease_seconds < 1 THEN
		RAISE EXCEPTION 'Apply claim limits must be positive.';
	END IF;

	-- One claim at a time per Manager, so two Chromes never take the same job.
	PERFORM pg_advisory_xact_lock(hashtextextended('apply:' || p_manager_id::text, 0));
	v_now := clock_timestamp();

	-- A Chrome that stopped renewing a claim, while filling or in review, leaves nothing behind.
	DELETE FROM apply_attempts
	WHERE manager_id = p_manager_id AND status IN ('claimed', 'waiting_review') AND lease_expires_at < v_now;

	-- This Chrome's open job pages, up to the limit.
	SELECT count(*)::integer INTO v_live
	FROM apply_attempts
	WHERE browser_id = p_browser_id
		AND (status IN ('claimed', 'waiting_review', 'submitting')
			OR (status = 'waiting_confirmation' AND lease_expires_at > v_now));
	IF v_live >= p_limit THEN
		RETURN NULL;
	END IF;

	-- The oldest delivered Generation the candidate has not applied to, with no attempt holding it.
	SELECT j.id, j.candidate_id INTO v_job_id, v_candidate_id
	FROM jobs j
	JOIN users a ON a.id = j.candidate_id
	WHERE j.manager_id = p_manager_id
		AND j.generation_status = 'completed'
		AND j.resume_local_path IS NOT NULL
		AND j.status <> 'applied'
		AND NOT (j.id = ANY(coalesce(p_skip_job_ids, '{}')))
		AND a.role = 'account' AND a.parent_user_id = p_manager_id AND a.blocked_at IS NULL
		AND NOT EXISTS (
			SELECT 1 FROM bids b
			WHERE b.manager_id = j.manager_id AND b.candidate_id = j.candidate_id
				AND (regexp_replace(split_part(btrim(b.job_url), '#', 1), '/+$', '')
						= regexp_replace(split_part(btrim(j.job_url), '#', 1), '/+$', '')
					OR (b.title_company_key = j.title_company_key
						AND b.applied_at > j.created_at - interval '30 days'
						AND b.applied_at < j.created_at + interval '30 days'))
		)
		AND NOT EXISTS (
			SELECT 1 FROM apply_attempts x
			WHERE x.job_id = j.id AND x.status IN ('claimed', 'waiting_review', 'waiting_confirmation', 'submitting',
				'confirmed', 'not_confirmed', 'failed', 'skipped')
		)
		-- A job returned twice before review (for example the page not loading) waits for "Apply again".
		AND (SELECT count(*) FROM apply_attempts r WHERE r.job_id = j.id AND r.status = 'released') < 2
	ORDER BY (
		SELECT max(g.created_at) FROM generation_runs g WHERE g.job_id = j.id AND g.status = 'delivered'
	) ASC NULLS LAST, j.created_at ASC, j.id ASC
	LIMIT 1;

	IF v_job_id IS NULL THEN
		RETURN NULL;
	END IF;

	INSERT INTO apply_attempts (job_id, manager_id, candidate_id, browser_id, status, lease_expires_at)
	VALUES (v_job_id, p_manager_id, v_candidate_id, p_browser_id, 'claimed',
		v_now + make_interval(secs => p_lease_seconds))
	RETURNING id INTO v_attempt_id;
	RETURN v_attempt_id;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION claim_apply_attempt(
	p_manager_id uuid,
	p_browser_id uuid,
	p_limit integer,
	p_lease_seconds integer,
	p_skip_job_ids uuid[],
	p_auto_apply boolean,
	p_require_matching_note boolean
) RETURNS uuid
LANGUAGE plpgsql
AS $$
DECLARE
	v_now timestamp with time zone;
	v_live integer;
	v_job_id uuid;
	v_candidate_id uuid;
	v_attempt_id uuid;
	v_current_candidate uuid;
BEGIN
	IF p_limit < 1 OR p_lease_seconds < 1 THEN
		RAISE EXCEPTION 'Apply claim limits must be positive.';
	END IF;

	PERFORM pg_advisory_xact_lock(hashtextextended('apply:' || p_manager_id::text, 0));
	v_now := clock_timestamp();

	DELETE FROM apply_attempts
	WHERE manager_id = p_manager_id AND status IN ('claimed', 'waiting_review') AND lease_expires_at < v_now;

	SELECT count(*)::integer INTO v_live
	FROM apply_attempts
	WHERE browser_id = p_browser_id
		AND (status IN ('claimed', 'waiting_review', 'submitting')
			OR (status = 'waiting_confirmation' AND lease_expires_at > v_now));
	IF v_live >= p_limit THEN
		RETURN NULL;
	END IF;

	-- Auto Apply works one candidate at a time: it keeps to the candidate this Chrome took last while that
	-- candidate has jobs left, then moves on to the candidate with the oldest ready job.
	IF p_auto_apply THEN
		SELECT x.candidate_id INTO v_current_candidate
		FROM apply_attempts x
		WHERE x.browser_id = p_browser_id AND x.manager_id = p_manager_id
		ORDER BY x.created_at DESC
		LIMIT 1;
	END IF;

	SELECT j.id, j.candidate_id INTO v_job_id, v_candidate_id
	FROM jobs j
	JOIN users a ON a.id = j.candidate_id
	-- When the job's résumé was ready (its latest delivered Generation run).
	LEFT JOIN LATERAL (
		SELECT max(g.created_at) AS ready_at FROM generation_runs g WHERE g.job_id = j.id AND g.status = 'delivered'
	) r ON true
	WHERE j.manager_id = p_manager_id
		AND j.resume_local_path IS NOT NULL
		AND (p_auto_apply OR j.generation_status = 'completed')
		AND (p_auto_apply OR j.status <> 'applied')
		AND NOT (j.id = ANY(coalesce(p_skip_job_ids, '{}')))
		AND a.role = 'account' AND a.parent_user_id = p_manager_id AND a.blocked_at IS NULL
		AND (NOT p_auto_apply OR EXISTS (
			SELECT 1 FROM experiences e
			WHERE e.profile_user_id = j.candidate_id
			GROUP BY e.profile_user_id
			HAVING count(*) >= 3
		))
		AND (NOT p_auto_apply OR NOT p_require_matching_note OR EXISTS (
			SELECT 1 FROM profiles p
			WHERE p.user_id = j.candidate_id
				AND length(regexp_replace(coalesce(p.jd_matching, ''), '\s', '', 'g')) > 0
		))
		AND NOT EXISTS (
			SELECT 1 FROM bids b
			WHERE b.manager_id = j.manager_id
				AND b.candidate_id = j.candidate_id
				AND (regexp_replace(split_part(btrim(b.job_url), '#', 1), '/+$', '')
						= regexp_replace(split_part(btrim(j.job_url), '#', 1), '/+$', '')
					OR (b.title_company_key = j.title_company_key
						AND b.applied_at > j.created_at - interval '30 days'
						AND b.applied_at < j.created_at + interval '30 days'))
		)
		AND (
			(p_auto_apply AND NOT EXISTS (
				SELECT 1 FROM apply_attempts x
				WHERE x.job_id = j.id
					AND (x.status IN ('waiting_confirmation', 'submitting')
						OR (x.status IN ('claimed', 'waiting_review') AND x.lease_expires_at > v_now))
			))
			OR
			(NOT p_auto_apply
				AND NOT EXISTS (
					SELECT 1 FROM apply_attempts x
					WHERE x.job_id = j.id AND x.status IN ('claimed', 'waiting_review', 'waiting_confirmation',
						'submitting', 'confirmed', 'not_confirmed', 'failed', 'skipped')
				)
				AND (SELECT count(*) FROM apply_attempts r WHERE r.job_id = j.id AND r.status = 'released') < 2)
		)
	ORDER BY
		-- Auto Apply: the candidate this Chrome is on first, then each candidate by their oldest ready job.
		CASE WHEN p_auto_apply AND j.candidate_id = v_current_candidate THEN 0 ELSE 1 END,
		CASE WHEN p_auto_apply THEN min(r.ready_at) OVER (PARTITION BY j.candidate_id) END ASC NULLS LAST,
		CASE WHEN p_auto_apply THEN j.candidate_id END,
		-- Then, and for Apply only this: the job whose résumé was ready first, then the job added first.
		r.ready_at ASC NULLS LAST, j.created_at ASC, j.id ASC
	LIMIT 1;

	IF v_job_id IS NULL THEN
		RETURN NULL;
	END IF;

	INSERT INTO apply_attempts (job_id, manager_id, candidate_id, browser_id, status, lease_expires_at)
	VALUES (v_job_id, p_manager_id, v_candidate_id, p_browser_id, 'claimed',
		v_now + make_interval(secs => p_lease_seconds))
	RETURNING id INTO v_attempt_id;
	RETURN v_attempt_id;
END;
$$;
