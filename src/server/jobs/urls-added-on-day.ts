import "server-only";
import { and, eq, sql, type SQL } from "drizzle-orm";
import { bids, jobs } from "@/db/schema";
import { db } from "@/lib/db";
import { ROMANIA_TIME_ZONE } from "@/lib/romania-time";
import { jobHasBid } from "@/server/jobs/job-bids";

const dayPattern = /^\d{4}-\d{2}-\d{2}$/;

/** The candidate's Super Admin category name (2026-12-03, the Manager: export per category). */
const categoryOf = (candidateId: SQL | typeof jobs.candidateId | typeof bids.candidateId) => sql<string | null>`(
  select c.name from profiles p join categories c on c.id = p.category_id where p.user_id = ${candidateId}
)`;

/**
 * Every job URL a Manager added on one day (Romania time), for Export today's URLs: the jobs dated that
 * day that are on the Jobs page (a job with a bid is on the Bids page instead), and the bids created
 * that day, each with its candidate's category. Both read at once, newest first; the button keeps each
 * URL once per file.
 */
export async function readUrlsAddedOnDay(managerId: string, day: string): Promise<{ url: string; date: string; category: string | null }[]> {
  if (!dayPattern.test(day)) return [];
  const [jobRows, bidRows] = await Promise.all([
    db.select({ url: jobs.jobUrl, at: jobs.createdAt, category: categoryOf(jobs.candidateId) })
      .from(jobs)
      .where(and(eq(jobs.managerId, managerId), eq(jobs.date, day), sql`not ${jobHasBid()}`)),
    db.select({ url: bids.jobUrl, at: bids.createdAt, category: categoryOf(bids.candidateId) })
      .from(bids)
      .where(and(eq(bids.managerId, managerId), sql`(${bids.createdAt} at time zone ${ROMANIA_TIME_ZONE})::date = ${day}::date`)),
  ]);
  return [...jobRows, ...bidRows]
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .map((row) => ({ url: row.url, date: day, category: row.category ?? null }));
}
