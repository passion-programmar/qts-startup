import { NextResponse } from "next/server";
import { getExtensionManager } from "@/lib/extension-auth";
import { readDailyJobCounts } from "@/server/jobs/daily-job-counts";
import { readReadyCounts } from "@/server/work/ready-counts";

// Today's counts for the extension panel: new job URLs, job rows added, and applications.
// (2026-12-24, the Manager) With ?ready=1 each account's ready counts come too, so the panel's "all 31"
// stays fresh while Auto Apply works, in the request the panel already makes (no extra call).
export async function GET(request: Request): Promise<NextResponse> {
  const manager = await getExtensionManager(request);
  if (!manager) {
    return NextResponse.json(
      { success: false, message: "Your QTS session has ended. Sign in again." },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }
  try {
    const withReady = new URL(request.url).searchParams.get("ready") === "1";
    const [counts, ready] = await Promise.all([
      readDailyJobCounts(manager.id),
      withReady ? readReadyCounts(manager.id) : Promise.resolve(null),
    ]);
    return NextResponse.json({ success: true, ...counts, ...(ready ? { ready } : {}) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Could not read today's counts.", error);
    return NextResponse.json(
      { success: false, message: "QTS could not read today's counts." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
