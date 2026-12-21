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
    `Do not write the JSON in this chat. When the complete JSON object described above is ready (jobId, resume and coverLetter), use ${PLUGIN_MENTION}: call its ${SAVE_GENERATION_TOOL} tool with:`,
    `- generationId: ${generationId}`,
    `- saveToken: ${token}`,
    "- document: that complete JSON object",
    `If ${SAVE_GENERATION_TOOL} answers that it was not saved, fix exactly what it names and call ${SAVE_GENERATION_TOOL} again with the same generationId and saveToken.`,
    `When it answers that it was saved, reply with only: Saved.`,
    `If you cannot use the ${PLUGIN_NAME} plugin, reply with only the complete JSON object instead.`,
  ].join("\n");
}
