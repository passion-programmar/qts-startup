// Rules for a Manager's useful prompts. Pure, so they are testable without a database.

export const USEFUL_PROMPT_TITLE_MAX = 200;
export const USEFUL_PROMPT_CONTENT_MAX = 50000;

export const USEFUL_PROMPT_CATEGORY_NAME_MAX = 60;
export const USEFUL_PROMPT_CATEGORIES_MAX = 50;
// The colour dots a category can take (2026-12-10).
export const USEFUL_PROMPT_CATEGORY_COLORS = ["#6366f1", "#0ea5e9", "#10b981", "#84cc16", "#f59e0b", "#f97316", "#ef4444", "#ec4899", "#a855f7", "#64748b"] as const;

export type UsefulPromptKind = "prompt" | "note";
export type UsefulPromptCategory = { id: string; name: string; color: string };
export type UsefulPromptVersion = { id: string; version: number; title: string; content: string; savedAt: string };
// One prompt: its current version first, then every earlier one, newest first.
export type UsefulPrompt = {
  promptKey: string;
  // null = Uncategorised.
  categoryId: string | null;
  kind: UsefulPromptKind;
  pinned: boolean;
  title: string;
  content: string;
  version: number;
  updatedAt: string;
  createdAt: string;
  versions: UsefulPromptVersion[];
};

/** A title and content, trimmed and checked; a string is the reason it is refused. */
export function parseUsefulPrompt(input: { title: unknown; content: unknown }): { title: string; content: string } | string {
  const title = typeof input.title === "string" ? input.title.replace(/\s+/g, " ").trim() : "";
  const content = typeof input.content === "string" ? input.content.replace(/\r\n/g, "\n").trim() : "";
  if (!title) return "Enter a title.";
  if (title.length > USEFUL_PROMPT_TITLE_MAX) return `The title is too long (${USEFUL_PROMPT_TITLE_MAX} characters at most).`;
  if (!content) return "Enter the text.";
  if (content.length > USEFUL_PROMPT_CONTENT_MAX) {
    return `The text is too long (${USEFUL_PROMPT_CONTENT_MAX.toLocaleString("en-US")} characters at most).`;
  }
  return { title, content };
}

export function isUsefulPromptKind(value: unknown): value is UsefulPromptKind {
  return value === "prompt" || value === "note";
}

/** A category name and colour, tidied and checked; a string is the reason it is refused. */
export function parseUsefulPromptCategory(input: { name: unknown; color: unknown }): { name: string; color: string } | string {
  const name = typeof input.name === "string" ? input.name.replace(/\s+/g, " ").trim() : "";
  if (!name) return "Enter a category name.";
  if (name.length > USEFUL_PROMPT_CATEGORY_NAME_MAX) return `The name is too long (${USEFUL_PROMPT_CATEGORY_NAME_MAX} characters at most).`;
  const color = (USEFUL_PROMPT_CATEGORY_COLORS as readonly string[]).includes(String(input.color)) ? String(input.color) : USEFUL_PROMPT_CATEGORY_COLORS[0];
  return { name, color };
}

/** Saved rows grouped by prompt, the most recently changed prompt first. */
export function groupUsefulPrompts(
  rows: { id: string; promptKey: string; version: number; title: string; content: string; createdAt: Date }[],
  settings: { promptKey: string; categoryId: string | null; kind: string; pinned: boolean }[] = [],
): UsefulPrompt[] {
  const settingsByKey = new Map(settings.map((row) => [row.promptKey, row]));
  const byKey = new Map<string, UsefulPromptVersion[]>();
  for (const row of rows) {
    const versions = byKey.get(row.promptKey) ?? [];
    versions.push({ id: row.id, version: row.version, title: row.title, content: row.content, savedAt: row.createdAt.toISOString() });
    byKey.set(row.promptKey, versions);
  }
  return [...byKey.entries()]
    .map(([promptKey, versions]) => {
      versions.sort((a, b) => b.version - a.version);
      const [current] = versions;
      const setting = settingsByKey.get(promptKey);
      return {
        promptKey,
        categoryId: setting?.categoryId ?? null,
        kind: isUsefulPromptKind(setting?.kind) ? setting.kind : "prompt",
        pinned: setting?.pinned ?? false,
        title: current.title,
        content: current.content,
        version: current.version,
        updatedAt: current.savedAt,
        createdAt: versions[versions.length - 1].savedAt,
        versions,
      };
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
