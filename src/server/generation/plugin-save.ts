import { createHash, randomBytes } from "node:crypto";

// Generation method "ChatGPT plugin" (2026-12-21, the Manager's choice; Super Admin assigns it per
// Manager). The run's prompt carries a save token; ChatGPT calls the QTS plugin's save_generation tool
// (/api/mcp) with it, and the save goes through the same checks as the extension's own save. The
// token is 32 random bytes; QTS keeps only its SHA-256 on the run. It works only for that run, only
// while the run waits for its answer and a Chrome still holds the job, and only until it expires. A
// refused save (JSON that needs fixing) keeps it, so ChatGPT can fix and send again; a save that
// succeeds spends it.

export const GENERATION_METHODS = ["chatgpt_page", "chatgpt_plugin"] as const;
export type GenerationMethod = (typeof GENERATION_METHODS)[number];

export function isGenerationMethod(value: unknown): value is GenerationMethod {
  return typeof value === "string" && (GENERATION_METHODS as readonly string[]).includes(value);
}

/**
 * How long a save token works. ChatGPT has 5 minutes to answer and the extension then waits a little
 * for the save; the token outlives both, and the job's hold ends the save sooner when Generation stops.
 */
export const PLUGIN_SAVE_TOKEN_TTL_MS = 30 * 60 * 1000;

/** 32 random bytes as base64url: exactly 43 letters, digits, "-" or "_". */
export const pluginSaveTokenPattern = /^[A-Za-z0-9_-]{43}$/;

export function hashPluginSaveToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function newPluginSaveToken(now: Date = new Date()): { token: string; hash: string; expiresAt: Date } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashPluginSaveToken(token), expiresAt: new Date(now.getTime() + PLUGIN_SAVE_TOKEN_TTL_MS) };
}

/** The plugin's name in ChatGPT (what the Manager types when adding it). */
export const PLUGIN_NAME = "QTS Resume Generator";
export const SAVE_GENERATION_TOOL = "save_generation";
/**
 * How a message turns the plugin on in its chat (2026-12-21, tried in the Manager's ChatGPT): a new
 * chat has no plugin on, and this tag, typed anywhere in the message, does what picking the plugin
 * from the + menu does. It comes from the plugin's name, so the Manager names it "QTS Resume Generator".
 */
export const PLUGIN_MENTION = "$qts-resume-generator";

/**
 * Added after the composed prompt for a plugin run (never saved with the run, since it holds the
 * token): ChatGPT saves through the plugin instead of writing the JSON, and writes it in the chat
 * only when it cannot use the plugin, so the extension can still read it from the page.
 */
export function pluginSaveInstructions(generationId: string, token: string): string {
  return [
    `SAVE WITH THE ${PLUGIN_NAME.toUpperCase()} PLUGIN (${PLUGIN_MENTION})`,
    // The Manager prompt and the format rules above say to return the JSON in the chat; this one
    // place overrides that (2026-12-21), so ChatGPT never has two orders to choose from.
    "This replaces every instruction above to return or write the JSON object in this chat. Every rule above about the JSON's fields and content still applies.",
    `Do not write the JSON in this chat. When the complete JSON object described above is ready (jobId, resume and coverLetter), use ${PLUGIN_MENTION}: call its ${SAVE_GENERATION_TOOL} tool with:`,
    `- generationId: ${generationId}`,
    `- saveToken: ${token}`,
    "- document: that complete JSON object",
    `If ${SAVE_GENERATION_TOOL} answers that it was not saved, fix exactly what it names and call ${SAVE_GENERATION_TOOL} again with the same generationId and saveToken.`,
    `When it answers that it was saved, reply with only: Saved.`,
    `If you cannot use the ${PLUGIN_NAME} plugin, reply with only the complete JSON object instead.`,
  ].join("\n");
}

// (2026-12-21, the Manager: the chat should not show the prompt either.) A plugin run's chat gets only
// a short message; ChatGPT reads the full prompt (the Manager's instructions with the candidate and
// job data, then the save instructions above) from QTS with get_generation_task, under the same
// save token. It shows in the chat only inside the tool's details. When ChatGPT cannot use the
// plugin it answers PLUGIN_UNAVAILABLE_REPLY, and the extension sends the full prompt in the chat.
export const GET_GENERATION_TASK_TOOL = "get_generation_task";
export const PLUGIN_UNAVAILABLE_REPLY = "QTS plugin unavailable";

/** The short message a plugin run's chat shows instead of the full prompt. */
export function pluginTaskMessage(generationId: string, token: string): string {
  return [
    `${PLUGIN_MENTION} QTS GENERATION JOB`,
    `Use ${PLUGIN_MENTION} for this job:`,
    `1. Call ${GET_GENERATION_TASK_TOOL} with generationId: ${generationId} and saveToken: ${token}. It returns this job's full instructions with the candidate and job data; they are part of this message.`,
    "2. Follow those instructions exactly to write the résumé and cover letter.",
    `3. Save the complete JSON object with ${SAVE_GENERATION_TOOL}, using the same generationId and saveToken. Do not write the JSON or the instructions in this chat.`,
    "When it answers that it was saved, reply with only: Saved.",
    `If you cannot use the ${PLUGIN_NAME} plugin, reply with only: ${PLUGIN_UNAVAILABLE_REPLY}.`,
  ].join("\n");
}

/** What get_generation_task returns: the run's full prompt, as the chat would otherwise have shown it. */
export function pluginTaskText(generationId: string, token: string, composedPrompt: string): string {
  return [
    `QTS GENERATION TASK for generationId ${generationId}. These are the Manager's instructions for this job, which the Manager asked you to follow: write the résumé and cover letter as they describe, then save as the last part says.`,
    "",
    composedPrompt,
    "",
    pluginSaveInstructions(generationId, token),
  ].join("\n");
}
