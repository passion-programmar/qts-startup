import { and, eq, isNull, ne, sql, type SQL } from "drizzle-orm";
import { jobs, profiles } from "@/db/schema";
import { generationFree } from "@/server/generation/generation-hold";
import { hasEffectiveJobDescription } from "@/server/jobs/job-description";
import { jobHasBid } from "@/server/jobs/job-bids";

export const hasEligibleExperienceCount = () => sql`exists (
  select 1 from experiences e
  where e.profile_user_id = ${profiles.userId}
  group by e.profile_user_id
  having count(*) >= 3
)`;

// The job-level half of Generation readiness; the account-level half is an active account with experience.
export function readyGenerationJob(now = new Date()): SQL {
  return and(ne(jobs.generationStatus, "completed"), generationFree(now),
    isNull(jobs.resumeLocalPath), hasEffectiveJobDescription(), djinniJobAllowed()) as SQL;
}

export const DJINNI_JOB_URL = "^https?://([a-z0-9-]+\\.)*djinni\\.co(/|$)";

// (2026-12-06, the Manager) A djinni.co job goes ahead only for a candidate marked Live on Djinni (People ›
// Djinni): Generation, the Easy Apply page and the pinned panel leave other candidates' djinni jobs waiting
// until they are marked Live. Any other job passes. Works wherever "jobs" is in the query.
export function djinniJobAllowed(): SQL {
  return sql`(coalesce(${jobs.jobUrl}, '') !~* ${DJINNI_JOB_URL} or exists (
    select 1 from profiles djinni_profile
    where djinni_profile.user_id = ${jobs.candidateId} and djinni_profile.djinni_status = 'live'
  ))`;
}

export const isDjinniJobUrl = (url: string | null | undefined): boolean => new RegExp(DJINNI_JOB_URL, "i").test(url || "");

export function readyGeneration(now = new Date()) {
  return and(readyGenerationJob(now), hasEligibleExperienceCount());
}

// Manual Apply: the job conditions of claim_apply_attempt (drizzle/0083) when not Auto Apply.
export function readyApply(): SQL {
  // (Custom jobs, the launcher's Easy Apply and recruiter messages, are the Manager's to apply to.)
  // (Never a job on linkedin.com either, as in Auto Apply: the Manager applies there, 2026-11-27.)
  return and(sql`${jobs.resumeLocalPath} is not null`, sql`${jobs.customKind} is null`, eq(jobs.generationStatus, "completed"), ne(jobs.status, "applied"),
    sql`not ${jobHasBid()}`, sql`coalesce(${jobs.jobUrl}, '') !~* ${LINKEDIN_JOB_URL}`,
    sql`not exists (select 1 from apply_attempts x where x.job_id = ${jobs.id}
      and x.status in ('claimed', 'waiting_review', 'waiting_confirmation', 'submitting', 'confirmed', 'not_confirmed', 'failed', 'skipped'))`,
    sql`(select count(*) from apply_attempts r where r.job_id = ${jobs.id} and r.status = 'released') < 2`) as SQL;
}

// A job link the Manager applies to by hand, never opened by Apply or Auto Apply: linkedin.com (any
// LinkedIn host: www., ro., …; Easy Apply or a message to apply) and djinni.co (2026-11-30, the Manager:
// the same as Easy Apply). Get JD and Generation treat these jobs as usual; Auto Apply only counts them.
export const LINKEDIN_JOB_URL = "^https?://([a-z0-9-]+\\.)*(linkedin\\.com|djinni\\.co)(/|$)";

// Auto Apply exposes every resumable job without a bid. Live claims remain visible in the picker
// so they can be shown disabled, while the locked claim function prevents concurrent processing.
// Never a job on linkedin.com: the Manager applies to those (Easy Apply / message), 2026-11-27.
export function readyAutoApply() {
  return and(sql`${jobs.resumeLocalPath} is not null`, sql`${jobs.customKind} is null`, sql`not ${jobHasBid()}`,
    sql`coalesce(${jobs.jobUrl}, '') !~* ${LINKEDIN_JOB_URL}`);
}

// Auto Apply's "N ready" count on the panel (2026-11-30): its own jobs plus every ready job on
// linkedin.com (a Custom Easy Apply one too). Those are counted only: never listed or opened, the
// Manager applies to them by hand. A recruiter message is not counted.
export function countedAutoApply() {
  return and(sql`${jobs.resumeLocalPath} is not null`, sql`not ${jobHasBid()}`,
    sql`(${jobs.customKind} is null or coalesce(${jobs.jobUrl}, '') ~* ${LINKEDIN_JOB_URL})`);
}
