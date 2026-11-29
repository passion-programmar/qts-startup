import { NextResponse } from "next/server";
import { claimNextApplication, releaseUnheldAttempts } from "@/server/apply/apply-attempts";
import { loadApplyDocumentPaths } from "@/server/apply/apply-documents";
import { authorizeApplyRequest, isUuid } from "@/server/apply/apply-route-auth";
import { scheduleDailyCleanup } from "@/server/database/database-usage";
import { readWorkSelection } from "@/server/work/work-selection";

// The next application for this Chrome: the oldest eligible job, at most 2 open per Chrome.
export async function POST(request: Request): Promise<NextResponse> {
  const auth = await authorizeApplyRequest(request);
  if (auth instanceof NextResponse) return auth;
  scheduleDailyCleanup();
  try {
    const body = await request.json().catch(() => null) as { skipJobIds?: unknown; selection?: unknown; mode?: unknown; keepAttemptIds?: unknown } | null;
    const mode = body?.mode === undefined ? "apply" : body.mode;
    if (mode !== "apply" && mode !== "auto_apply") {
      return NextResponse.json({ success: false, message: "Choose Apply or Auto Apply." }, { status: 400 });
    }
    // Auto Apply comes with Apply (2026-11-28): with Super Admin's ChatGPT choice it answers with
    // ChatGPT, with AI APIs with Gemini and Groq. (Apply itself is checked by authorizeApplyRequest.)
    let selection;
    try { selection = readWorkSelection(body?.selection); }
    catch (error) { return NextResponse.json({ success: false, message: (error as Error).message }, { status: 400 }); }
    // Apply and Auto Apply both take the panel's candidate and checked jobs; none means every account.
    const skipJobIds = Array.isArray(body?.skipJobIds) ? body.skipJobIds.filter(isUuid).slice(0, 200) : [];
    // Apply and Auto Apply send the applications they work on now: this Chrome's other holds are let go
    // first, so its jobs-at-once slots are only the ones really open (2026-11-25; Apply since 2026-11-28).
    if (Array.isArray(body?.keepAttemptIds)) {
      await releaseUnheldAttempts(auth.manager.id, auth.browser.id, body.keepAttemptIds.filter(isUuid).slice(0, 20));
    }
    const application = await claimNextApplication(auth.manager.id, auth.browser, skipJobIds, selection, {
      autoApply: mode === "auto_apply",
      parallelLimit: auth.applySettings.applyParallelLimit,
    });
    // The claimed job's saved PDF paths come with it, so the extension needs no separate documents
    // call (2026-11-27). Missing paths (an old job to relink) are left out: the documents route then
    // explains what to do, as before.
    const documents = application
      ? await loadApplyDocumentPaths(application.attemptId, auth.manager.id, auth.browser.id).catch(() => null)
      : null;
    return NextResponse.json(
      { success: true, application: application && documents ? { ...application, documentPaths: documents } : application },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    console.error("Could not claim the next application.", error);
    return NextResponse.json(
      { success: false, message: "QTS could not choose the next application." },
      { status: 500 },
    );
  }
}
