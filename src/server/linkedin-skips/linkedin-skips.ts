import "server-only";

import { lt, sql } from "drizzle-orm";
import { linkedinSkips } from "@/db/schema";
import { db } from "@/lib/db";

// LinkedIn skip-list: removed on 2026-12-02 (the Manager: no card is marked, no click is saved). Only
// its table stays in the database, and the daily clean-up empties it of old rows here.

/** Rows not touched for this long are removed by the daily clean-up. */
export const LINKEDIN_SKIP_KEEP_DAYS = 90;

/** The daily clean-up's part: skip rows nobody touched for 90 days. */
export async function removeOldLinkedInSkips(): Promise<number> {
  const removed = await db.delete(linkedinSkips)
    .where(lt(linkedinSkips.updatedAt, sql`now() - make_interval(days => ${LINKEDIN_SKIP_KEEP_DAYS})`))
    .returning({ id: linkedinSkips.id });
  return removed.length;
}
