import { and, eq, isNull, sql } from "drizzle-orm";
import { categories, jobs, profiles, users } from "@/db/schema";
import { db } from "@/lib/db";
import { countedAutoApply, hasEligibleExperienceCount, readyApply, readyGenerationJob } from "@/server/work/work-eligibility";

// The panel's ready counts per account ("all 31" on each mode's Pick jobs chip). One definition for
// the accounts list (work-items mode=all) and for the fresh counts that come with Today's counts
// (stats?ready=1, 2026-12-24), so the two never disagree.

export type ReadyCounts = { generation: number; apply: number; auto_apply: number };

/** The count columns for a query over users ⋈ profiles ⟕ jobs, grouped by account. */
export function readyCountColumns(now = new Date()) {
  return {
    qualified: sql<boolean>`${hasEligibleExperienceCount()}`,
    generation: sql<number>`count(${jobs.id}) filter (where ${readyGenerationJob(now)})::int`,
    apply: sql<number>`count(${jobs.id}) filter (where ${readyApply()})::int`,
    // LinkedIn jobs are in this count, but never in Auto Apply's job list (readyAutoApply) or opened.
    autoApply: sql<number>`count(${jobs.id}) filter (where ${countedAutoApply()})::int`,
  };
}

/** Generation and Auto Apply need the account's experience; Apply does not. */
export function readyCountsOf(row: { qualified: boolean | null; generation: number | null; apply: number | null; autoApply: number | null }): ReadyCounts {
  return {
    generation: row.qualified === true ? Number(row.generation) || 0 : 0,
    apply: Number(row.apply) || 0,
    auto_apply: row.qualified === true ? Number(row.autoApply) || 0 : 0,
  };
}

/** Every listed account's ready counts by account id (the same accounts work-items lists). */
export async function readReadyCounts(managerId: string): Promise<Record<string, ReadyCounts>> {
  const managed = and(eq(users.parentUserId, managerId), eq(users.role, "account"), isNull(users.blockedAt));
  const rows = await db.select({ id: profiles.userId, ...readyCountColumns() })
    .from(users)
    .innerJoin(profiles, eq(profiles.userId, users.id))
    .innerJoin(categories, eq(categories.id, profiles.categoryId))
    .leftJoin(jobs, and(eq(jobs.candidateId, users.id), eq(jobs.managerId, managerId)))
    .where(managed)
    .groupBy(users.id, profiles.userId, categories.id)
    .limit(100);
  return Object.fromEntries(rows.map((row) => [row.id, readyCountsOf(row)]));
}
