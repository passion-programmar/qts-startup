import { NextResponse } from "next/server";
import { getExtensionManager } from "@/lib/extension-auth";
import { isRecord, readText } from "@/server/generation/generation-values";
import { saveGenerationResult } from "@/server/generation/save-generation-result";

const maxResponseLength = 1_000_000;

// The extension saves ChatGPT's answer (read off the ChatGPT page) or records a failed run. The checks
// and the save are shared with the QTS plugin's save_generation tool (save-generation-result.ts).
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
  if (!isRecord(body)) {
    return NextResponse.json({ success: false, message: "Generation result is required." }, { status: 400 });
  }
  const outcome = await saveGenerationResult({
    managerId: manager.id,
    generationId: readText(body.generationId, 36),
    responseText: readText(body.responseText, maxResponseLength),
    failureReason: readText(body.failureReason, 2000),
    responseJson: isRecord(body.responseJson) ? body.responseJson : null,
  });
  return NextResponse.json(outcome.body, { status: outcome.status });
}
