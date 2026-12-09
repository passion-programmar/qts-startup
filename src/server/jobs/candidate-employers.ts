import { sql, type SQL } from "drizzle-orm";
import { normalizeCompanyName } from "@/server/jobs/job-key";

/**
 * Every company in the candidate's career (current and previous experiences), as a JSON list.
 * A job at any of these companies is never saved for the candidate (the user's rule, 2026-12-09).
 */
export function candidateEmployersSql(profileUserId: SQL | unknown): SQL<string[]> {
  return sql<string[]>`coalesce((
    select json_agg(distinct btrim(e.company_name))
      from experiences e
     where e.profile_user_id = ${profileUserId}
       and btrim(coalesce(e.company_name, '')) <> ''
  ), '[]'::json)`;
}

/** The candidate's employer (current or previous) that is this job's company, else null. */
export function employerMatchingCompany(employers: unknown, company: string): string | null {
  const target = normalizeCompanyName(company ?? "");
  if (!target) return null;
  const list = Array.isArray(employers) ? employers : typeof employers === "string" ? [employers] : [];
  for (const employer of list) {
    if (typeof employer === "string" && normalizeCompanyName(employer) === target) return employer;
  }
  return null;
}
