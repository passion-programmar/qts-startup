import { NextResponse } from "next/server";
import { getExtensionManagerWithApplyAccess } from "@/lib/extension-auth";
import { type HeldApply, renewAppliesHeld, submitSettingsFrom } from "@/server/apply/apply-attempts";
import { isUuid } from "@/server/apply/apply-route-auth";
import { MIN_WORK_EXTENSION_VERSION, parseBrowserHeaders } from "@/server/apply/apply-values";
import { recordBrowserHeartbeat } from "@/server/browsers/extension-browsers";
import { isReadyKind } from "@/server/work/work-readiness";

// The most holds one heartbeat renews (a Chrome's parallel limit is far below it).
const MAX_HELD = 20;

/** The Chrome's held applications to renew, as the per-job heartbeat takes them; anything invalid is left out. */
function heldFrom(value: unknown): HeldApply[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, MAX_HELD).flatMap((entry) => {
    const item = entry as { attemptId?: unknown; jobId?: unknown; stopVersion?: unknown; away?: unknown } | null;
    if (!item || !isUuid(item.attemptId)) return [];
    const recover = isUuid(item.jobId) && Number.isInteger(item.stopVersion)
      ? { jobId: item.jobId, stopVersion: item.stopVersion as number }
      : null;
    return [{ attemptId: item.attemptId, recover, away: item.away === true }];
  });
}

// Each Chrome reports its modes every 30 seconds and learns whether "Stop all" was pressed. Since
// 2026-12-20 it also renews the applications the Chrome holds (renewals), one call for all of them
// instead of one per job (/api/extension/apply/heartbeat, still there for older extensions).
export async function POST(request: Request): Promise<NextResponse> {
  const signedIn = await getExtensionManagerWithApplyAccess(request);
  const manager = signedIn?.manager;
  if (!signedIn || !manager) {
    return NextResponse.json(
      { success: false, message: "Your QTS session has ended. Sign in again." },
      { status: 401 },
    );
  }
  const identity = parseBrowserHeaders(request.headers);
  if (!identity) {
    return NextResponse.json(
      { success: false, message: "This extension did not identify its Chrome. Update the QTS extension." },
      { status: 400 },
    );
  }
  const body = await request.json().catch(() => null) as { getJdOn?: unknown; workMode?: unknown; ready?: unknown; scoped?: unknown; renewals?: unknown } | null;
  const workMode = body?.workMode;
  if (typeof body?.getJdOn !== "boolean" || (workMode !== "off" && workMode !== "generation" && workMode !== "apply")) {
    return NextResponse.json(
      { success: false, message: "The Chrome modes are invalid." },
      { status: 400 },
    );
  }
  // The Chrome may ask how many jobs are ready for one mode (it then claims only when there are).
  const ready = isReadyKind(body.ready) ? { kind: body.ready, scoped: body.scoped === true } : undefined;

  try {
    // Registering the Chrome, recording its modes, reading "Stop all" and counting ready work share
    // one database trip.
    const { browser, ready: readyWork, settingsVersion, ...stopVersions } = await recordBrowserHeartbeat(manager.id, identity, { getJdOn: body.getJdOn, workMode }, ready);
    // Renewed only where the per-job heartbeat would renew them (Apply allowed, a current extension);
    // otherwise no renewals come back and the Chrome asks that route, which says why. A failure here
    // never costs the heartbeat: "Stop all" still reaches the Chrome, which then renews them itself.
    const held = heldFrom(body.renewals);
    const renewals = held.length && signedIn.canUseApply && browser.canTakeWork
      ? await renewAppliesHeld(held, manager.id, browser.id).then(
        (result) => ({ held: result, ...submitSettingsFrom(signedIn.applySettings) }),
        (error) => {
          console.error("Could not renew the applications a Chrome holds.", error);
          return null;
        },
      )
      : null;
    return NextResponse.json({
      success: true,
      browser: { id: browser.id, name: browser.name, canTakeWork: browser.canTakeWork },
      minWorkExtensionVersion: MIN_WORK_EXTENSION_VERSION,
      ...stopVersions,
      // Changes when a highlight, exclusion, URL rule, skip site or feature switch changes: the Chrome
      // then refreshes its copies (none are asked for every minute any more).
      ...(settingsVersion ? { settingsVersion } : {}),
      ...(ready && readyWork ? { ready: { kind: ready.kind, count: readyWork.count, key: readyWork.key } } : {}),
      ...(renewals ? { renewals } : {}),
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Could not record the Chrome heartbeat.", error);
    return NextResponse.json(
      { success: false, message: "QTS could not record this Chrome's status." },
      { status: 500 },
    );
  }
}
