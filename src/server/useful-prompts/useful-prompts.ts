import "server-only";

import { and, asc, count, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { usefulPromptCategories, usefulPromptSettings, usefulPrompts } from "@/db/schema";
import { db } from "@/lib/db";
import {
  groupUsefulPrompts,
  USEFUL_PROMPT_CATEGORIES_MAX,
  type UsefulPrompt,
  type UsefulPromptCategory,
  type UsefulPromptKind,
} from "./useful-prompt-values";

// A Manager's useful prompts: a private library with every version kept. Nothing else reads them.

export class UsefulPromptError extends Error {}

/** The Manager's prompts and notes with their categories, read in one round of queries. */
export async function listUsefulPrompts(managerId: string): Promise<{ prompts: UsefulPrompt[]; categories: UsefulPromptCategory[] }> {
  const [rows, settings, categories] = await Promise.all([db
    .select({
      id: usefulPrompts.id,
      promptKey: usefulPrompts.promptKey,
      version: usefulPrompts.version,
      title: usefulPrompts.title,
      content: usefulPrompts.content,
      createdAt: usefulPrompts.createdAt,
    })
    .from(usefulPrompts)
    .where(eq(usefulPrompts.managerId, managerId))
    .orderBy(asc(usefulPrompts.createdAt)),
  db
    .select({
      promptKey: usefulPromptSettings.promptKey,
      categoryId: usefulPromptSettings.categoryId,
      kind: usefulPromptSettings.kind,
      pinned: usefulPromptSettings.pinned,
    })
    .from(usefulPromptSettings)
    .where(eq(usefulPromptSettings.managerId, managerId)),
  db
    .select({ id: usefulPromptCategories.id, name: usefulPromptCategories.name, color: usefulPromptCategories.color })
    .from(usefulPromptCategories)
    .where(eq(usefulPromptCategories.managerId, managerId))
    .orderBy(sql`lower(${usefulPromptCategories.name})`)]);
  return { prompts: groupUsefulPrompts(rows, settings), categories };
}

type PromptSettings = { categoryId: string | null; kind: UsefulPromptKind; pinned?: boolean };

async function readSettings(managerId: string, promptKey: string) {
  const [row] = await db
    .select({ categoryId: usefulPromptSettings.categoryId, kind: usefulPromptSettings.kind, pinned: usefulPromptSettings.pinned })
    .from(usefulPromptSettings)
    .where(and(eq(usefulPromptSettings.managerId, managerId), eq(usefulPromptSettings.promptKey, promptKey)))
    .limit(1);
  return row ? { categoryId: row.categoryId, kind: row.kind === "note" ? "note" : "prompt", pinned: row.pinned } as const : { categoryId: null, kind: "prompt", pinned: false } as const;
}

async function assertOwnCategory(managerId: string, categoryId: string | null): Promise<void> {
  if (!categoryId) return;
  const [row] = await db
    .select({ id: usefulPromptCategories.id })
    .from(usefulPromptCategories)
    .where(and(eq(usefulPromptCategories.managerId, managerId), eq(usefulPromptCategories.id, categoryId)))
    .limit(1);
  if (!row) throw new UsefulPromptError("That category was not found. Refresh and try again.");
}

async function writeSettings(managerId: string, promptKey: string, settings: Required<PromptSettings>): Promise<void> {
  await db
    .insert(usefulPromptSettings)
    .values({ promptKey, managerId, ...settings })
    .onConflictDoUpdate({
      target: usefulPromptSettings.promptKey,
      set: settings,
      setWhere: eq(usefulPromptSettings.managerId, managerId),
    });
}

/** Pins, moves or relabels one prompt; no new version is saved for these. */
export async function updateUsefulPromptSettings(
  managerId: string,
  promptKey: string,
  change: Partial<Required<PromptSettings>>,
): Promise<void> {
  if (!(await currentVersion(managerId, promptKey))) throw new UsefulPromptError("That prompt was not found. Refresh and try again.");
  if (change.categoryId !== undefined) await assertOwnCategory(managerId, change.categoryId);
  const current = await readSettings(managerId, promptKey);
  await writeSettings(managerId, promptKey, { ...current, ...change });
}

async function currentVersion(managerId: string, promptKey: string) {
  const [current] = await db
    .select({ version: usefulPrompts.version, title: usefulPrompts.title, content: usefulPrompts.content })
    .from(usefulPrompts)
    .where(and(eq(usefulPrompts.managerId, managerId), eq(usefulPrompts.promptKey, promptKey)))
    .orderBy(desc(usefulPrompts.version))
    .limit(1);
  return current ?? null;
}

/**
 * Adds a prompt (version 1), or a new version of one when promptKey is given. An unchanged save is
 * refused so the history holds only real changes. Returns the saved version number.
 */
export async function saveUsefulPrompt(input: {
  managerId: string;
  promptKey: string | null;
  title: string;
  content: string;
  // Left out (restoring a version) keeps the prompt's category and kind.
  settings?: PromptSettings;
}): Promise<number> {
  const promptKey = input.promptKey ?? crypto.randomUUID();
  let version = 1;
  if (input.settings) await assertOwnCategory(input.managerId, input.settings.categoryId);
  if (input.promptKey) {
    const current = await currentVersion(input.managerId, input.promptKey);
    if (!current) throw new UsefulPromptError("That prompt was not found. Refresh and try again.");
    const textChanged = current.title !== input.title || current.content !== input.content;
    if (input.settings) {
      const saved = await readSettings(input.managerId, input.promptKey);
      const settingsChanged = saved.categoryId !== input.settings.categoryId || saved.kind !== input.settings.kind;
      if (settingsChanged) await writeSettings(input.managerId, input.promptKey, { ...saved, ...input.settings, pinned: saved.pinned });
      if (!textChanged) {
        if (settingsChanged) return current.version;
        throw new UsefulPromptError("Nothing changed, so no new version was saved.");
      }
    } else if (!textChanged) {
      throw new UsefulPromptError("Nothing changed, so no new version was saved.");
    }
    version = current.version + 1;
  }
  try {
    await db.insert(usefulPrompts).values({
      promptKey,
      managerId: input.managerId,
      version,
      title: input.title,
      content: input.content,
    });
  } catch (error) {
    // Two saves of the same prompt at once: the unique version index lets only one through.
    if (error instanceof Error && /useful_prompts_key_version_unique/.test(`${error.message} ${String(error.cause ?? "")}`)) {
      throw new UsefulPromptError("This prompt was just changed elsewhere. Refresh and try again.");
    }
    throw error;
  }
  if (!input.promptKey && input.settings) {
    await writeSettings(input.managerId, promptKey, { categoryId: input.settings.categoryId, kind: input.settings.kind, pinned: false });
  }
  return version;
}

/** Puts an earlier version back as the newest one; the history keeps everything in between. */
export async function restoreUsefulPromptVersion(managerId: string, versionId: string): Promise<number> {
  const [earlier] = await db
    .select({ promptKey: usefulPrompts.promptKey, title: usefulPrompts.title, content: usefulPrompts.content })
    .from(usefulPrompts)
    .where(and(eq(usefulPrompts.managerId, managerId), eq(usefulPrompts.id, versionId)))
    .limit(1);
  if (!earlier) throw new UsefulPromptError("That version was not found. Refresh and try again.");
  return saveUsefulPrompt({ managerId, promptKey: earlier.promptKey, title: earlier.title, content: earlier.content });
}

/** Deletes a prompt with its whole history. */
export async function deleteUsefulPrompt(managerId: string, promptKey: string): Promise<boolean> {
  const removed = await db
    .delete(usefulPrompts)
    .where(and(eq(usefulPrompts.managerId, managerId), eq(usefulPrompts.promptKey, promptKey)))
    .returning({ id: usefulPrompts.id });
  await db
    .delete(usefulPromptSettings)
    .where(and(eq(usefulPromptSettings.managerId, managerId), eq(usefulPromptSettings.promptKey, promptKey)));
  return removed.length > 0;
}

/** The given prompt keys that are this Manager's. */
async function ownKeys(managerId: string, promptKeys: string[]): Promise<string[]> {
  if (!promptKeys.length) return [];
  const rows = await db
    .selectDistinct({ promptKey: usefulPrompts.promptKey })
    .from(usefulPrompts)
    .where(and(eq(usefulPrompts.managerId, managerId), inArray(usefulPrompts.promptKey, promptKeys)));
  return rows.map((row) => row.promptKey);
}

/** Moves or relabels several prompts at once (selection bar, drag onto a category); returns how many. */
export async function updateManyUsefulPromptSettings(
  managerId: string,
  promptKeys: string[],
  change: { categoryId?: string | null; kind?: UsefulPromptKind },
): Promise<number> {
  if (change.categoryId !== undefined) await assertOwnCategory(managerId, change.categoryId);
  const keys = await ownKeys(managerId, promptKeys);
  if (!keys.length) return 0;
  const existing = new Map(
    (await db
      .select({ promptKey: usefulPromptSettings.promptKey, categoryId: usefulPromptSettings.categoryId, kind: usefulPromptSettings.kind, pinned: usefulPromptSettings.pinned })
      .from(usefulPromptSettings)
      .where(and(eq(usefulPromptSettings.managerId, managerId), inArray(usefulPromptSettings.promptKey, keys))))
      .map((row) => [row.promptKey, row]),
  );
  await db
    .insert(usefulPromptSettings)
    .values(keys.map((promptKey) => {
      const saved = existing.get(promptKey);
      return {
        promptKey,
        managerId,
        categoryId: change.categoryId !== undefined ? change.categoryId : saved?.categoryId ?? null,
        kind: change.kind ?? (saved?.kind === "note" ? "note" : "prompt"),
        pinned: saved?.pinned ?? false,
      };
    }))
    .onConflictDoUpdate({
      target: usefulPromptSettings.promptKey,
      set: { categoryId: sql`excluded.category_id`, kind: sql`excluded.kind`, pinned: sql`excluded.pinned` },
      setWhere: eq(usefulPromptSettings.managerId, managerId),
    });
  return keys.length;
}

/** Deletes several prompts with their whole history; returns how many. */
export async function deleteManyUsefulPrompts(managerId: string, promptKeys: string[]): Promise<number> {
  const keys = await ownKeys(managerId, promptKeys);
  if (!keys.length) return 0;
  await db.delete(usefulPrompts).where(and(eq(usefulPrompts.managerId, managerId), inArray(usefulPrompts.promptKey, keys)));
  await db.delete(usefulPromptSettings).where(and(eq(usefulPromptSettings.managerId, managerId), inArray(usefulPromptSettings.promptKey, keys)));
  return keys.length;
}

async function assertNameFree(managerId: string, name: string, exceptId?: string): Promise<void> {
  const [taken] = await db
    .select({ id: usefulPromptCategories.id })
    .from(usefulPromptCategories)
    .where(and(
      eq(usefulPromptCategories.managerId, managerId),
      sql`lower(${usefulPromptCategories.name}) = lower(${name})`,
      ...(exceptId ? [ne(usefulPromptCategories.id, exceptId)] : []),
    ))
    .limit(1);
  if (taken) throw new UsefulPromptError("A category with that name already exists.");
}

export async function createUsefulPromptCategory(managerId: string, input: { name: string; color: string }): Promise<string> {
  const [{ total }] = await db
    .select({ total: count() })
    .from(usefulPromptCategories)
    .where(eq(usefulPromptCategories.managerId, managerId));
  if (total >= USEFUL_PROMPT_CATEGORIES_MAX) throw new UsefulPromptError(`You can keep up to ${USEFUL_PROMPT_CATEGORIES_MAX} categories.`);
  await assertNameFree(managerId, input.name);
  const [row] = await db.insert(usefulPromptCategories).values({ managerId, ...input }).returning({ id: usefulPromptCategories.id });
  return row.id;
}

export async function updateUsefulPromptCategory(managerId: string, categoryId: string, input: { name: string; color: string }): Promise<void> {
  await assertNameFree(managerId, input.name, categoryId);
  const updated = await db
    .update(usefulPromptCategories)
    .set(input)
    .where(and(eq(usefulPromptCategories.managerId, managerId), eq(usefulPromptCategories.id, categoryId)))
    .returning({ id: usefulPromptCategories.id });
  if (!updated.length) throw new UsefulPromptError("That category was not found. Refresh and try again.");
}

/** Deletes a category; its prompts and notes stay, as Uncategorised. */
export async function deleteUsefulPromptCategory(managerId: string, categoryId: string): Promise<boolean> {
  const removed = await db
    .delete(usefulPromptCategories)
    .where(and(eq(usefulPromptCategories.managerId, managerId), eq(usefulPromptCategories.id, categoryId)))
    .returning({ id: usefulPromptCategories.id });
  return removed.length > 0;
}
