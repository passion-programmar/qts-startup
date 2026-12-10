"use server";

import { revalidatePath } from "next/cache";
import type { PromptActionState } from "@/app/settings/actions";
import { requireUser } from "@/lib/session";
import { isUsefulPromptKind, parseUsefulPrompt, parseUsefulPromptCategory } from "@/server/useful-prompts/useful-prompt-values";
import {
  createUsefulPromptCategory,
  deleteManyUsefulPrompts,
  deleteUsefulPrompt,
  deleteUsefulPromptCategory,
  restoreUsefulPromptVersion,
  saveUsefulPrompt,
  updateManyUsefulPromptSettings,
  updateUsefulPromptCategory,
  updateUsefulPromptSettings,
  UsefulPromptError,
} from "@/server/useful-prompts/useful-prompts";

// A Manager's useful prompts and notes: a private library by category, every version saved.

const emptyState: PromptActionState = { error: null, success: null };
const managersOnly = "Only Managers keep useful prompts.";
const refresh = "Refresh the page and try again.";

/** Adds a prompt or note, or saves a new version of one (its category and kind with it). */
export async function saveUsefulPromptAction(
  _previousState: PromptActionState,
  formData: FormData,
): Promise<PromptActionState> {
  const actor = await requireUser();
  if (actor.role !== "manager") return { ...emptyState, error: managersOnly };
  const promptKey = readText(formData, "promptKey");
  if (promptKey && !isUuid(promptKey)) return { ...emptyState, error: refresh };
  const categoryId = readText(formData, "categoryId");
  if (categoryId && !isUuid(categoryId)) return { ...emptyState, error: refresh };
  const kind = readText(formData, "kind") || "prompt";
  if (!isUsefulPromptKind(kind)) return { ...emptyState, error: refresh };
  const parsed = parseUsefulPrompt({ title: formData.get("title"), content: formData.get("content") });
  if (typeof parsed === "string") return { ...emptyState, error: parsed };
  const noun = kind === "note" ? "Note" : "Prompt";

  try {
    const version = await saveUsefulPrompt({
      managerId: actor.id,
      promptKey: promptKey || null,
      ...parsed,
      settings: { categoryId: categoryId || null, kind },
    });
    revalidatePath("/useful-prompts");
    return { error: null, success: promptKey ? `Saved (version ${version}). Earlier versions are in the history.` : `${noun} added.` };
  } catch (error) {
    return failed(error, "save", "The prompt could not be saved. Please try again.");
  }
}

/** Saves an earlier version again as the newest one. */
export async function restoreUsefulPromptAction(
  _previousState: PromptActionState,
  formData: FormData,
): Promise<PromptActionState> {
  const actor = await requireUser();
  if (actor.role !== "manager") return { ...emptyState, error: managersOnly };
  const versionId = readText(formData, "versionId");
  if (!isUuid(versionId)) return { ...emptyState, error: refresh };

  try {
    const version = await restoreUsefulPromptVersion(actor.id, versionId);
    revalidatePath("/useful-prompts");
    return { error: null, success: `Restored as version ${version}.` };
  } catch (error) {
    return failed(error, "restore", "The version could not be restored. Please try again.");
  }
}

/** Deletes a prompt and its history. */
export async function deleteUsefulPromptAction(
  _previousState: PromptActionState,
  formData: FormData,
): Promise<PromptActionState> {
  const actor = await requireUser();
  if (actor.role !== "manager") return { ...emptyState, error: managersOnly };
  const promptKey = readText(formData, "promptKey");
  if (!isUuid(promptKey)) return { ...emptyState, error: refresh };

  try {
    const deleted = await deleteUsefulPrompt(actor.id, promptKey);
    if (!deleted) return { ...emptyState, error: "That prompt was not found. Refresh and try again." };
  } catch (error) {
    return failed(error, "delete", "The prompt could not be deleted. Please try again.");
  }
  revalidatePath("/useful-prompts");
  return { error: null, success: "Deleted." };
}

/** Pin or unpin, move to a category (null = Uncategorised), or switch between Prompt and Note. */
export async function updateUsefulPromptSettingsAction(
  promptKey: string,
  change: { pinned?: boolean; categoryId?: string | null; kind?: string },
): Promise<PromptActionState> {
  const actor = await requireUser();
  if (actor.role !== "manager") return { ...emptyState, error: managersOnly };
  if (!isUuid(promptKey)) return { ...emptyState, error: refresh };
  const clean: { pinned?: boolean; categoryId?: string | null; kind?: "prompt" | "note" } = {};
  if (change.pinned !== undefined) {
    if (typeof change.pinned !== "boolean") return { ...emptyState, error: refresh };
    clean.pinned = change.pinned;
  }
  if (change.categoryId !== undefined) {
    if (change.categoryId !== null && (typeof change.categoryId !== "string" || !isUuid(change.categoryId))) return { ...emptyState, error: refresh };
    clean.categoryId = change.categoryId;
  }
  if (change.kind !== undefined) {
    if (!isUsefulPromptKind(change.kind)) return { ...emptyState, error: refresh };
    clean.kind = change.kind;
  }

  try {
    await updateUsefulPromptSettings(actor.id, promptKey, clean);
  } catch (error) {
    return failed(error, "update", "The change could not be saved. Please try again.");
  }
  revalidatePath("/useful-prompts");
  return { error: null, success: "Saved." };
}

/**
 * Several prompts at once (the selection bar, or cards dragged onto a category): move them
 * (categoryId, null = Uncategorised), mark them Prompt or Note, or "delete" them.
 */
export async function bulkUsefulPromptsAction(
  promptKeys: string[],
  change: { categoryId?: string | null; kind?: string } | "delete",
): Promise<PromptActionState> {
  const actor = await requireUser();
  if (actor.role !== "manager") return { ...emptyState, error: managersOnly };
  if (!Array.isArray(promptKeys) || !promptKeys.length || promptKeys.length > 500 || !promptKeys.every((key) => typeof key === "string" && isUuid(key))) {
    return { ...emptyState, error: refresh };
  }
  const keys = [...new Set(promptKeys)];

  try {
    if (change === "delete") {
      const deleted = await deleteManyUsefulPrompts(actor.id, keys);
      revalidatePath("/useful-prompts");
      return { error: null, success: `${deleted} deleted.` };
    }
    if (typeof change !== "object" || change === null) return { ...emptyState, error: refresh };
    const clean: { categoryId?: string | null; kind?: "prompt" | "note" } = {};
    if (change.categoryId !== undefined) {
      if (change.categoryId !== null && (typeof change.categoryId !== "string" || !isUuid(change.categoryId))) return { ...emptyState, error: refresh };
      clean.categoryId = change.categoryId;
    }
    if (change.kind !== undefined) {
      if (!isUsefulPromptKind(change.kind)) return { ...emptyState, error: refresh };
      clean.kind = change.kind;
    }
    if (clean.categoryId === undefined && clean.kind === undefined) return { ...emptyState, error: refresh };
    const updated = await updateManyUsefulPromptSettings(actor.id, keys, clean);
    revalidatePath("/useful-prompts");
    return { error: null, success: `${updated} updated.` };
  } catch (error) {
    return failed(error, "update several", "The change could not be saved. Please try again.");
  }
}

/** Adds a category, or with an id renames / recolours one. */
export async function saveUsefulPromptCategoryAction(
  categoryId: string | null,
  input: { name: string; color: string },
): Promise<PromptActionState> {
  const actor = await requireUser();
  if (actor.role !== "manager") return { ...emptyState, error: managersOnly };
  if (categoryId !== null && (typeof categoryId !== "string" || !isUuid(categoryId))) return { ...emptyState, error: refresh };
  const parsed = parseUsefulPromptCategory({ name: input?.name, color: input?.color });
  if (typeof parsed === "string") return { ...emptyState, error: parsed };

  try {
    if (categoryId) await updateUsefulPromptCategory(actor.id, categoryId, parsed);
    else await createUsefulPromptCategory(actor.id, parsed);
  } catch (error) {
    return failed(error, "save a category", "The category could not be saved. Please try again.");
  }
  revalidatePath("/useful-prompts");
  return { error: null, success: categoryId ? "Category saved." : "Category added." };
}

/** Deletes a category; its prompts and notes move to Uncategorised. */
export async function deleteUsefulPromptCategoryAction(categoryId: string): Promise<PromptActionState> {
  const actor = await requireUser();
  if (actor.role !== "manager") return { ...emptyState, error: managersOnly };
  if (typeof categoryId !== "string" || !isUuid(categoryId)) return { ...emptyState, error: refresh };

  try {
    const deleted = await deleteUsefulPromptCategory(actor.id, categoryId);
    if (!deleted) return { ...emptyState, error: "That category was not found. Refresh and try again." };
  } catch (error) {
    return failed(error, "delete a category", "The category could not be deleted. Please try again.");
  }
  revalidatePath("/useful-prompts");
  return { error: null, success: "Category deleted." };
}

function failed(error: unknown, what: string, message: string): PromptActionState {
  if (error instanceof UsefulPromptError) return { ...emptyState, error: error.message };
  console.error(`Could not ${what} (useful prompts).`, error instanceof Error ? error.name : "unknown");
  return { ...emptyState, error: message };
}

function readText(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" && value.length <= 36 ? value.trim() : "";
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
