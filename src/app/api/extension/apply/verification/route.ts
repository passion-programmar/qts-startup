import { and, eq, inArray } from "drizzle-orm";
import { NextResponse } from "next/server";
import { applyAttempts, jobs, profiles, users } from "@/db/schema";
import { db } from "@/lib/db";
import { authorizeApplyRequest, isUuid } from "@/server/apply/apply-route-auth";
import { siteTokens } from "@/server/apply/verification-mail-extract";
import { checkVerificationMailsOnce, mailboxLogin, waitForVerificationMail, type VerificationWaiter } from "@/server/apply/verification-mailbox";

// The verification code or link a job site mailed to an application's candidate, read from the
// Manager's verification mailbox. Since 2026-11-29 the extension sends every waiting application of a
// Chrome together ({ checks: [...] }) at 0:30, 1:00, 2:00 and 3:00, and the mailbox is read once, with
// no waiting. The older single form (one application, up to a 40 s wait) still works. Nothing is
// stored; the mail used is marked read in the mailbox.
export const maxDuration = 60;

const WAIT_MS = 40_000;
// Mails a little older than the code page count (the PC's clock and the mail server's differ).
const CLOCK_MARGIN_MS = 60_000;
const OLDEST_MS = 15 * 60_000;
// An account's activation link from the job site may be older (2026-12-06: Workday mailed it when the account
// was made, and asks for it only at a later sign-in): such a link is used up to a day back, never a code.
const LINK_OLDEST_MS = 24 * 60 * 60_000;

// The platform a job is on, for "one code wait per candidate per platform" (two Workday companies
// share myworkdayjobs.com): the last two parts of the job link's host.
function platformOf(url: string | null | undefined): string {
  try { return new URL(String(url || "")).hostname.toLowerCase().split(".").slice(-2).join("."); } catch { return ""; }
}

type CheckInput = { attemptId?: unknown; since?: unknown; linkSince?: unknown; pageUrl?: unknown; exclude?: unknown };
const cleanSince = (value: unknown, now: number) => (typeof value === "number" && Number.isFinite(value) ? Math.min(Math.max(value, now - OLDEST_MS), now) : now);
const cleanLinkSince = (value: unknown, since: number, now: number) => (typeof value === "number" && Number.isFinite(value) && value < since ? Math.max(value, now - LINK_OLDEST_MS) : null);
const cleanPageUrl = (value: unknown) => (typeof value === "string" && /^https?:\/\//i.test(value) ? value.slice(0, 2000) : "");
const cleanExclude = (value: unknown) => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string").map((entry) => entry.slice(0, 2000)).slice(0, 20) : []);

/**
 * Every application of this Chrome waiting for a code, checked together (2026-11-29): one database
 * read for all of them, ONE quick look at the mailbox, no waiting. { results: { [attemptId]: … } }.
 */
async function checkTogether(auth: { manager: { id: string }; browser: { id: string } }, checks: CheckInput[]): Promise<NextResponse> {
  const now = Date.now();
  const wanted = checks.filter((check) => isUuid(check?.attemptId)).slice(0, 20);
  if (!wanted.length) return NextResponse.json({ success: false, message: "Valid attempt IDs are required." }, { status: 400 });
  const rows = await db
    .select({
      attemptId: applyAttempts.id,
      candidateEmail: profiles.candidateEmail,
      jobUrl: jobs.jobUrl,
      company: jobs.company,
      address: users.verificationMailAddress,
      host: users.verificationMailHost,
      password: users.verificationMailPassword,
    })
    .from(applyAttempts)
    .innerJoin(jobs, eq(jobs.id, applyAttempts.jobId))
    .innerJoin(profiles, eq(profiles.userId, applyAttempts.candidateId))
    .innerJoin(users, eq(users.id, applyAttempts.managerId))
    .where(and(
      inArray(applyAttempts.id, wanted.map((check) => String(check.attemptId))),
      eq(applyAttempts.managerId, auth.manager.id),
      eq(applyAttempts.browserId, auth.browser.id),
      inArray(applyAttempts.status, ["claimed", "waiting_review"]),
    ));
  const results: Record<string, unknown> = {};
  const byId = new Map(rows.map((row) => [row.attemptId, row]));
  const login = rows.length ? mailboxLogin(rows[0]) : null;
  const waiters: VerificationWaiter[] = [];
  for (const check of wanted) {
    const id = String(check.attemptId);
    const row = byId.get(id);
    if (!row) { results[id] = { status: "not_held" }; continue; }
    if (!login) { results[id] = { status: "no_mailbox" }; continue; }
    if (!row.candidateEmail) { results[id] = { status: "no_candidate_email" }; continue; }
    const pageUrl = cleanPageUrl(check.pageUrl);
    const since = cleanSince(check.since, now) - CLOCK_MARGIN_MS;
    const linkSince = cleanLinkSince(check.linkSince, since, now);
    waiters.push({
      key: id,
      candidateEmail: row.candidateEmail,
      tokens: siteTokens([row.jobUrl, pageUrl].filter(Boolean), row.company),
      since: new Date(since),
      ...(linkSince ? { linkSince: new Date(linkSince) } : {}),
      exclude: cleanExclude(check.exclude),
      platform: platformOf(row.jobUrl),
    });
  }
  if (login && waiters.length) Object.assign(results, await checkVerificationMailsOnce(login, waiters));
  return NextResponse.json({ success: true, results });
}

export async function POST(request: Request): Promise<NextResponse> {
  const auth = await authorizeApplyRequest(request);
  if (auth instanceof NextResponse) return auth;
  const body = await request.json().catch(() => null) as (CheckInput & { checks?: unknown }) | null;
  if (Array.isArray(body?.checks)) {
    try {
      return await checkTogether(auth, body.checks as CheckInput[]);
    } catch (error) {
      console.error("Could not read the verification mailbox.", error instanceof Error ? error.name : "unknown");
      return NextResponse.json({ success: false, message: "QTS could not read the verification mailbox. Try again." }, { status: 500 });
    }
  }
  if (!isUuid(body?.attemptId)) {
    return NextResponse.json({ success: false, message: "A valid attempt ID is required." }, { status: 400 });
  }
  const now = Date.now();
  const sinceMs = typeof body.since === "number" && Number.isFinite(body.since) ? Math.min(Math.max(body.since, now - OLDEST_MS), now) : now;
  const pageUrl = typeof body.pageUrl === "string" && /^https?:\/\//i.test(body.pageUrl) ? body.pageUrl.slice(0, 2000) : "";
  const exclude = Array.isArray(body.exclude) ? body.exclude.filter((value): value is string => typeof value === "string").map((value) => value.slice(0, 2000)).slice(0, 20) : [];

  try {
    const [row] = await db
      .select({
        candidateEmail: profiles.candidateEmail,
        jobUrl: jobs.jobUrl,
        company: jobs.company,
        address: users.verificationMailAddress,
        host: users.verificationMailHost,
        password: users.verificationMailPassword,
      })
      .from(applyAttempts)
      .innerJoin(jobs, eq(jobs.id, applyAttempts.jobId))
      .innerJoin(profiles, eq(profiles.userId, applyAttempts.candidateId))
      .innerJoin(users, eq(users.id, applyAttempts.managerId))
      .where(and(
        eq(applyAttempts.id, body.attemptId),
        eq(applyAttempts.managerId, auth.manager.id),
        eq(applyAttempts.browserId, auth.browser.id),
        inArray(applyAttempts.status, ["claimed", "waiting_review"]),
      ))
      .limit(1);
    if (!row) {
      return NextResponse.json({ success: false, message: "This application is no longer held by this Chrome." }, { status: 409 });
    }
    const login = mailboxLogin(row);
    if (!login) return NextResponse.json({ success: true, status: "no_mailbox" });
    if (!row.candidateEmail) return NextResponse.json({ success: true, status: "no_candidate_email" });

    const result = await waitForVerificationMail(login, {
      candidateEmail: row.candidateEmail,
      tokens: siteTokens([row.jobUrl, pageUrl].filter(Boolean), row.company),
      since: new Date(sinceMs - CLOCK_MARGIN_MS),
      waitMs: WAIT_MS,
      exclude,
    });
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    console.error("Could not read the verification mailbox.", error instanceof Error ? error.name : "unknown");
    return NextResponse.json({ success: false, message: "QTS could not read the verification mailbox. Try again." }, { status: 500 });
  }
}
