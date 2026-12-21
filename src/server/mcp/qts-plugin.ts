import "server-only";

import { and, eq, gt, isNull } from "drizzle-orm";
import { generationRuns, jobs, users } from "@/db/schema";
import { db } from "@/lib/db";
import { generationHeld } from "@/server/generation/generation-hold";
import {
  hashPluginSaveToken,
  PLUGIN_NAME,
  pluginSaveTokenPattern,
  SAVE_GENERATION_TOOL,
} from "@/server/generation/plugin-save";
import { saveGenerationResult } from "@/server/generation/save-generation-result";
import type { McpServer, McpTool, McpToolResult } from "@/server/mcp/mcp-protocol";

// The QTS Resume Generator plugin (Generation method "ChatGPT plugin"): one tool, save_generation.
// ChatGPT connects with "No authentication", so the plugin reads nothing: every save is allowed only
// by its run's save token (plugin-save.ts), and no candidate data is ever sent back.

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const maxDocumentLength = 1_000_000;
const sameValuesAgain = `call ${SAVE_GENERATION_TOOL} again with the same generationId and saveToken`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const saved = (): McpToolResult => ({
  content: [{ type: "text", text: "Saved. QTS received the résumé and cover letter. Reply with only: Saved." }],
  isError: false,
});
const notSaved = (text: string): McpToolResult => ({ content: [{ type: "text", text: `Not saved: ${text}` }], isError: true });
// One answer for every save it does not allow, so a caller learns nothing about which runs exist.
const notAllowed = () => notSaved(
  `this generationId and saveToken are not valid, have expired or were already used, or QTS is no longer generating this job. Do not call ${SAVE_GENERATION_TOOL} again for this job.`,
);
const documentNeeded = () => notSaved(`document must be the complete JSON object (jobId, resume and coverLetter). Fix it and ${sameValuesAgain}.`);

/** The save_generation tool: checks the save token, then saves like the extension's own save. */
export async function saveGenerationThroughPlugin(args: unknown, now: Date = new Date()): Promise<McpToolResult> {
  const input = isRecord(args) ? args : {};
  const generationId = typeof input.generationId === "string" ? input.generationId.trim() : "";
  const saveToken = typeof input.saveToken === "string" ? input.saveToken.trim() : "";
  if (!uuidPattern.test(generationId) || !pluginSaveTokenPattern.test(saveToken)) return notAllowed();
  // The JSON object itself, or (some clients send it so) the same object written as text.
  let document = input.document;
  if (typeof document === "string") {
    try {
      document = JSON.parse(document);
    } catch {
      return documentNeeded();
    }
  }
  if (!isRecord(document)) return documentNeeded();
  const responseText = JSON.stringify(document);
  if (responseText.length > maxDocumentLength) {
    return notSaved(`document is longer than QTS accepts. Shorten it and ${sameValuesAgain}.`);
  }
  const tokenHash = hashPluginSaveToken(saveToken);
  // Who may save: the run waiting for its answer with this unexpired token, whose job a Chrome still
  // holds, of an active Manager whose Generation method is still "ChatGPT plugin".
  const [run] = await db
    .select({ managerId: generationRuns.managerId })
    .from(generationRuns)
    .innerJoin(jobs, eq(jobs.id, generationRuns.jobId))
    .innerJoin(users, eq(users.id, generationRuns.managerId))
    .where(and(
      eq(generationRuns.id, generationId),
      eq(generationRuns.status, "pending"),
      eq(generationRuns.pluginSaveTokenHash, tokenHash),
      gt(generationRuns.pluginSaveTokenExpiresAt, now),
      eq(jobs.managerId, generationRuns.managerId),
      generationHeld(now),
      eq(users.role, "manager"),
      isNull(users.blockedAt),
      eq(users.generationMethod, "chatgpt_plugin"),
    ))
    .limit(1);
  if (!run) {
    console.warn("[QTS plugin] A save was not allowed.");
    return notAllowed();
  }
  const outcome = await saveGenerationResult({
    managerId: run.managerId,
    generationId,
    responseText,
    responseJson: document,
    failureReason: "",
    pluginSaveTokenHash: tokenHash,
  });
  if (outcome.status === 200 && outcome.body.status === "completed") {
    console.info("[QTS plugin] Saved Generation run", generationId);
    return saved();
  }
  console.warn("[QTS plugin] Refused a Generation save", generationId, outcome.status, outcome.body.message);
  if (outcome.status === 422) {
    return notSaved(`${String(outcome.body.message ?? "the document needs fixing.")} Fix exactly this and ${sameValuesAgain}.`);
  }
  if (outcome.status === 404) return notAllowed();
  if (outcome.status === 400) return documentNeeded();
  return notSaved(`QTS could not save it just now. In a moment, ${sameValuesAgain}.`);
}

export const saveGenerationTool: McpTool = {
  definition: {
    name: SAVE_GENERATION_TOOL,
    title: "Save résumé and cover letter to QTS",
    description:
      "Saves the finished résumé and cover letter of one QTS Generation run. Use the generationId and "
      + "saveToken given in the QTS prompt, and pass the complete JSON object (jobId, resume and "
      + "coverLetter) as document. If the answer says it was not saved and names something to fix, fix "
      + "exactly that and call again with the same generationId and saveToken.",
    inputSchema: {
      type: "object",
      properties: {
        generationId: { type: "string", description: "The generationId given in the QTS prompt." },
        saveToken: { type: "string", description: "The saveToken given in the QTS prompt." },
        document: { type: "object", description: "The complete JSON object: jobId, resume and coverLetter." },
      },
      required: ["generationId", "saveToken", "document"],
    },
    // A save writes to QTS, so it is honestly not read-only (ChatGPT may ask the Manager to allow it).
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  call: (args) => saveGenerationThroughPlugin(args),
};

export const qtsPluginServer: McpServer = {
  info: { name: "qts-resume-generator", title: PLUGIN_NAME, version: "1.0.0" },
  instructions:
    `When a QTS Generation prompt asks you to save with the ${PLUGIN_NAME} plugin, call ${SAVE_GENERATION_TOOL} `
    + "with its generationId and saveToken and the complete JSON object as document, instead of writing the "
    + "JSON in the chat. If the save is refused with something to fix, fix it and call again with the same "
    + "generationId and saveToken.",
  tools: [saveGenerationTool],
};
