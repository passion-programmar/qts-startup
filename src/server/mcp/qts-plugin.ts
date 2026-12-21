import "server-only";

import { and, eq, gt, isNull } from "drizzle-orm";
import { generationRuns, jobs, users } from "@/db/schema";
import { db } from "@/lib/db";
import { generationHeld } from "@/server/generation/generation-hold";
import {
  GET_GENERATION_TASK_TOOL,
  hashPluginSaveToken,
  PLUGIN_NAME,
  pluginSaveTokenPattern,
  pluginTaskText,
  SAVE_GENERATION_TOOL,
} from "@/server/generation/plugin-save";
import { saveGenerationResult } from "@/server/generation/save-generation-result";
import type { McpServer, McpTool, McpToolResult } from "@/server/mcp/mcp-protocol";

// The QTS Resume Generator plugin (Generation method "ChatGPT plugin"): get_generation_task gives
// ChatGPT a run's full prompt, and save_generation saves its answer. ChatGPT connects with "No
// authentication": both tools work only with a run's own save token (plugin-save.ts), for that run
// alone, while it waits for its answer and a Chrome holds its job. The prompt a run's token unlocks
// is the one QTS would otherwise have pasted into the same chat; nothing else is ever read.

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const maxDocumentLength = 1_000_000;
const sameValuesAgain = `call ${SAVE_GENERATION_TOOL} again with the same generationId and saveToken`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const text = (value: string, isError = false): McpToolResult => ({ content: [{ type: "text", text: value }], isError });
const notSaved = (reason: string): McpToolResult => text(`Not saved: ${reason}`, true);
// One answer for every call it does not allow, so a caller learns nothing about which runs exist.
const notAllowedReason = "this generationId and saveToken are not valid, have expired or were already used, or QTS is no longer generating this job.";
const notAllowedToSave = () => notSaved(`${notAllowedReason} Do not call ${SAVE_GENERATION_TOOL} again for this job.`);
const notAllowedToRead = () => text(`Not available: ${notAllowedReason} Stop working on this job.`, true);
const documentNeeded = () => notSaved(`document must be the complete JSON object (jobId, resume and coverLetter). Fix it and ${sameValuesAgain}.`);

/**
 * The run these values unlock, or null: the run waiting for its answer with this unexpired token,
 * whose job a Chrome still holds, of an active Manager whose Generation method is still "ChatGPT plugin".
 */
async function allowedPluginRun(args: unknown, now: Date) {
  const input = isRecord(args) ? args : {};
  const generationId = typeof input.generationId === "string" ? input.generationId.trim() : "";
  const saveToken = typeof input.saveToken === "string" ? input.saveToken.trim() : "";
  if (!uuidPattern.test(generationId) || !pluginSaveTokenPattern.test(saveToken)) return null;
  const tokenHash = hashPluginSaveToken(saveToken);
  const [run] = await db
    .select({ managerId: generationRuns.managerId, composedPrompt: generationRuns.composedPrompt })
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
  return run ? { ...run, generationId, saveToken, tokenHash } : null;
}

/** The get_generation_task tool: the run's full prompt, as the chat would otherwise have shown it. */
export async function getGenerationTaskThroughPlugin(args: unknown, now: Date = new Date()): Promise<McpToolResult> {
  const run = await allowedPluginRun(args, now);
  if (!run) {
    console.warn("[QTS plugin] A task read was not allowed.");
    return notAllowedToRead();
  }
  console.info("[QTS plugin] Gave the task of Generation run", run.generationId);
  return text(pluginTaskText(run.generationId, run.saveToken, run.composedPrompt));
}

/** The save_generation tool: checks the save token, then saves like the extension's own save. */
export async function saveGenerationThroughPlugin(args: unknown, now: Date = new Date()): Promise<McpToolResult> {
  const input = isRecord(args) ? args : {};
  const generationId = typeof input.generationId === "string" ? input.generationId.trim() : "";
  const saveToken = typeof input.saveToken === "string" ? input.saveToken.trim() : "";
  if (!uuidPattern.test(generationId) || !pluginSaveTokenPattern.test(saveToken)) return notAllowedToSave();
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
  const run = await allowedPluginRun({ generationId, saveToken }, now);
  if (!run) {
    console.warn("[QTS plugin] A save was not allowed.");
    return notAllowedToSave();
  }
  const outcome = await saveGenerationResult({
    managerId: run.managerId,
    generationId,
    responseText,
    responseJson: document,
    failureReason: "",
    pluginSaveTokenHash: run.tokenHash,
  });
  if (outcome.status === 200 && outcome.body.status === "completed") {
    console.info("[QTS plugin] Saved Generation run", generationId);
    return text("Saved. QTS received the résumé and cover letter. Reply with only: Saved.");
  }
  console.warn("[QTS plugin] Refused a Generation save", generationId, outcome.status, outcome.body.message);
  if (outcome.status === 422) {
    return notSaved(`${String(outcome.body.message ?? "the document needs fixing.")} Fix exactly this and ${sameValuesAgain}.`);
  }
  if (outcome.status === 404) return notAllowedToSave();
  if (outcome.status === 400) return documentNeeded();
  return notSaved(`QTS could not save it just now. In a moment, ${sameValuesAgain}.`);
}

const runValues = {
  generationId: { type: "string", description: "The generationId given in the QTS message." },
  saveToken: { type: "string", description: "The saveToken given in the QTS message." },
};

export const getGenerationTaskTool: McpTool = {
  definition: {
    name: GET_GENERATION_TASK_TOOL,
    title: "Get a QTS Generation job's instructions",
    description:
      "Returns the full instructions of one QTS Generation job: the Manager's résumé and cover-letter "
      + "instructions, the output format, and the candidate and job data. Use the generationId and "
      + `saveToken given in the QTS message, follow the instructions, then save with ${SAVE_GENERATION_TOOL}.`,
    inputSchema: { type: "object", properties: runValues, required: ["generationId", "saveToken"] },
    // It only reads its own run's prompt, so it is honestly read-only.
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  call: (args) => getGenerationTaskThroughPlugin(args),
};

export const saveGenerationTool: McpTool = {
  definition: {
    name: SAVE_GENERATION_TOOL,
    title: "Save résumé and cover letter to QTS",
    description:
      "Saves the finished résumé and cover letter of one QTS Generation run. Use the generationId and "
      + "saveToken given in the QTS message, and pass the complete JSON object (jobId, resume and "
      + "coverLetter) as document. If the answer says it was not saved and names something to fix, fix "
      + "exactly that and call again with the same generationId and saveToken.",
    inputSchema: {
      type: "object",
      properties: {
        ...runValues,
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
  info: { name: "qts-resume-generator", title: PLUGIN_NAME, version: "1.1.0" },
  instructions:
    `For a QTS Generation job, call ${GET_GENERATION_TASK_TOOL} with the job's generationId and saveToken, `
    + "follow the instructions it returns to write the résumé and cover letter, then save the complete JSON "
    + `object with ${SAVE_GENERATION_TOOL} instead of writing the JSON in the chat. If the save is refused with `
    + "something to fix, fix it and call again with the same generationId and saveToken.",
  tools: [getGenerationTaskTool, saveGenerationTool],
};
