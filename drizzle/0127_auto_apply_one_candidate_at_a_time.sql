-- (2026-12-24, the Manager) Auto Apply goes one candidate at a time: all of one candidate's jobs, oldest
-- ready résumé first, then the next candidate (the one with the oldest ready job). While a candidate still
-- has jobs left, this Chrome keeps to them, so a newer job of the current candidate is not overtaken by an
-- older job of another. With several jobs at once, the free slots take the same candidate's next jobs.
-- Apply keeps its order: oldest ready résumé first, across candidates. Only the 7-argument function
-- (what QTS calls) changes; everything but the order is as in 0083.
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
					OR b.title_company_key = j.title_company_key)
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
