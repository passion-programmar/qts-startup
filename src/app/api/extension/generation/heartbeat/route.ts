import { and, eq, isNotNull, isNull, ne, or } from "drizzle-orm";
import { NextResponse } from "next/server";
import { generationRuns, jobs } from "@/db/schema";
import { db } from "@/lib/db";
import { getExtensionManager } from "@/lib/extension-auth";
import { resolveExtensionBrowser } from "@/server/browsers/extension-browsers";
import { holdUntil } from "@/server/generation/generation-hold";
import { isRecord, readText } from "@/server/generation/generation-values";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function POST(request: Request): Promise<NextResponse> {
  const manager = await getExtensionManager(request);
  if (!manager) {
    return NextResponse.json(
      { success: false, message: "Your QTS session has ended. Sign in again." },
      { status: 401 },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { success: false, message: "Request body must be valid JSON." },
      { status: 400 },
    );
  }
  const jobId = isRecord(body) ? readText(body.jobId, 36) : "";
  // A run of Generation method "ChatGPT plugin": the answer also says whether ChatGPT saved it yet.
  const generationId = isRecord(body) ? readText(body.generationId, 36) : "";
  if (generationId && !uuidPattern.test(generationId)) {
    return NextResponse.json(
      { success: false, message: "A valid Generation ID is required." },
      { status: 400 },
    );
  }
  if (!uuidPattern.test(jobId)) {
    return NextResponse.json(
      { success: false, message: "A valid queued job ID is required." },
      { status: 400 },
    );
  }

  try {
    // Only the Chrome holding the job renews its hold (also one that lapsed for a moment, while no
    // other Chrome took the job and nobody cancelled it). Nothing else on the job changes.
    const browser = await resolveExtensionBrowser(manager.id, request);
    const now = new Date();
    const [renewed] = await db
      .update(jobs)
      .set({ generationLeaseExpiresAt: holdUntil(now) })
      .where(and(
        eq(jobs.id, jobId),
        eq(jobs.managerId, manager.id),
        ne(jobs.generationStatus, "completed"),
        isNotNull(jobs.generationLeaseExpiresAt),
        ...(browser ? [or(isNull(jobs.generationBrowserId), eq(jobs.generationBrowserId, browser.id))] : []),
      ))
      .returning({ id: jobs.id });
    if (!renewed) {
      return NextResponse.json(
        { success: false, message: "Generation is no longer processing for this job." },
        { status: 409 },
      );
    }
    if (generationId) {
      const [run] = await db
        .select({ status: generationRuns.status })
        .from(generationRuns)
        .where(and(
          eq(generationRuns.id, generationId),
          eq(generationRuns.jobId, jobId),
          eq(generationRuns.managerId, manager.id),
        ))
        .limit(1);
      return NextResponse.json({ success: true, generationStatus: "processing", runSaved: run?.status === "completed" }, {
        headers: { "Cache-Control": "no-store" },
      });
    }
    return NextResponse.json({ success: true, generationStatus: "processing" }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    console.error("Could not renew the Generation lease.", error);
    return NextResponse.json(
      { success: false, message: "QTS could not renew the Generation lease." },
      { status: 500 },
    );
  }
}
