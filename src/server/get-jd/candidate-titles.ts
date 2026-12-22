import { asc, desc, inArray, sql } from "drizzle-orm";
import { experiences } from "@/db/schema";
import { db } from "@/lib/db";

// Get JD category hint (manual mode): each candidate's newest job titles, newest first by start date,
// with years in each. The extension ranks candidates for the job from these (the last 4 titles count).

export const hintTitleCount = 4;
const yearMs = 365.25 * 24 * 60 * 60 * 1000;

export type HintTitle = { title: string; years: number };
type TitleRow = { profileId: string; title: string; startDate: string | null; endDate: string | null; isCurrent: boolean };

export function yearsInRole(startDate: string | null, endDate: string | null, isCurrent: boolean, now: number): number {
  if (!startDate) return 0;
  const start = Date.parse(startDate);
  const end = isCurrent || !endDate ? now : Date.parse(endDate);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 0;
  return Math.max(0, Math.round(((end - start) / yearMs) * 10) / 10);
}

/** Rows must already be newest first per candidate. Keeps the first 4 non-empty titles each. */
export function latestTitles(rows: TitleRow[], now: number): Map<string, HintTitle[]> {
  const byProfile = new Map<string, HintTitle[]>();
  for (const row of rows) {
    const list = byProfile.get(row.profileId) ?? [];
    const title = row.title.trim();
    if (list.length < hintTitleCount && title) list.push({ title, years: yearsInRole(row.startDate, row.endDate, row.isCurrent, now) });
    byProfile.set(row.profileId, list);
  }
  return byProfile;
}

export async function readCandidateTitles(profileIds: string[]): Promise<Map<string, HintTitle[]>> {
  if (!profileIds.length) return new Map();
  const rows = await db
    .select({ profileId: experiences.profileUserId, title: experiences.jobTitle, startDate: experiences.startDate, endDate: experiences.endDate, isCurrent: experiences.isCurrent })
    .from(experiences)
    .where(inArray(experiences.profileUserId, profileIds))
    .orderBy(asc(experiences.profileUserId), sql`${experiences.startDate} desc nulls last`, desc(experiences.isCurrent), asc(experiences.sortOrder));
  return latestTitles(rows, Date.now());
}
