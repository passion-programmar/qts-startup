import { sql, type SQL } from "drizzle-orm";

/**
 * (2026-12-22, the Manager's rule) The same address is always the same job. The same title + company
 * at another address is the same job only within 30 days (a repost); after that it is a new job the
 * candidate can apply to again. Counted from the job row's created_at and the bid's applied_at.
 */
export const SAME_TITLE_COMPANY_DAYS = 30;

const WINDOW = sql.raw(`interval '${SAME_TITLE_COMPANY_DAYS} days'`);

/** True when the row's time is within the window before now. */
export function withinRepostWindow(time: SQL | unknown): SQL {
  return sql`(${time} > now() - ${WINDOW})`;
}

/** True when two rows' times are within the window of each other (a bid and a job row). */
export function withinRepostWindowOf(time: SQL | unknown, other: SQL | unknown): SQL {
  return sql`(${time} > ${other} - ${WINDOW} and ${time} < ${other} + ${WINDOW})`;
}

const REPOST_WINDOW_SQL = `interval '${SAME_TITLE_COMPANY_DAYS} days'`;

/**
 * A jobs row that is the same job, in raw SQL for Get JD's locked insert ($1 job_key,
 * $2 title_company_key, $3 legacy URL, $4 title, $5 company): the same address key always; the same
 * title + company only for rows made within 30 days.
 */
export const SAME_JOB_ROW_SQL = `(job_key = $1 OR (created_at > now() - ${REPOST_WINDOW_SQL} AND title_company_key = $2) OR (job_key IS NULL AND (
  regexp_replace(split_part(btrim(job_url), '#', 1), '/+$', '') = $3
  OR (created_at > now() - ${REPOST_WINDOW_SQL} AND lower(btrim(job_title)) = lower($4) AND lower(btrim(company)) = lower($5)))))`;
