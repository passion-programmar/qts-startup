"use server";

import { normalizeManagerServerUrl } from "@/lib/manager-server-url";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { aiModels, aiTokenFactorMax, aiTokenFactorMin, parseAiLimits, parseAiTokenFactors } from "@/server/gemini/ai-models";
import { saveAiLimits, saveAiTokenFactors } from "@/server/gemini/ai-store";
import {
  isJobRecordTimeZone,
  jobRecordTimeZoneOptions,
  jobRecordTimeZoneSettingKey,
} from "@/server/jobs/job-record-time-zones";
import {
  activatePromptVersion,
  PromptVersionError,
  savePromptVersion,
} from "@/server/prompts/prompt-versions";
import { settings, users } from "@/db/schema";
import { parseReusableAnswer } from "@/server/apply/apply-values";
import { dismissQuestionSuggestion } from "@/server/apply/question-memory";
import {
  approveReusableAnswer,
  deleteReusableAnswer,
  rejectReusableAnswer,
  restoreReusableAnswerVersion,
  saveApprovedReusableAnswer,
} from "@/server/apply/reusable-answers";
import { db } from "@/lib/db";
import { forgetExtensionSignIn } from "@/lib/extension-auth";
import { requireUser } from "@/lib/session";
import { DEFAULT_CHATGPT_URL, normalizeChatGptUrl } from "@/server/chatgpt/chatgpt-url";
import { MAX_AUTO_APPLY_PARALLEL_LIMIT } from "@/server/apply/apply-values";
import { getJdSkipSitesSettingKey, parseGetJdSkipSites } from "@/server/get-jd/skip-sites-values";
import { offListOf, parsePdfTemplateOrder, pdfTemplateOrderSettingKey, pdfTemplateRotationSettingKey } from "@/server/pdf/template-rotation";

export type PromptActionState = {
  error: string | null;
  success: string | null;
};

const emptyState: PromptActionState = { error: null, success: null };

const promptPurposes = [
  "document_generation",
  "job_description_evaluation",
  "application_answer",
] as const;

type PromptPurpose = (typeof promptPurposes)[number];
type PromptProvider = "openai" | "gemini";

// Super Admin's library prompts: the default ChatGPT prompt Managers without their own prompts
// use, and the Gemini prompts. Each save adds a version; earlier versions are kept.
export async function saveGlobalPromptAction(
  _previousState: PromptActionState,
  formData: FormData,
): Promise<PromptActionState> {
  const actor = await requireUser();
  if (actor.role !== "super_admin") {
    return { ...emptyState, error: "Only Super Admin can manage global prompts." };
  }

  const provider = readText(formData, "provider", 16);
  const purpose = readText(formData, "purpose", 40);
  const name = readText(formData, "name", 120);
  const promptTemplate = readText(formData, "promptTemplate", 50000);
  const promptGroupId = readText(formData, "promptGroupId", 36);
  if (
    !isPromptProvider(provider) ||
    !isPromptPurpose(purpose) ||
    !isValidProviderPurpose(provider, purpose) ||
    !name ||
    !promptTemplate ||
    (promptGroupId && !isUuid(promptGroupId))
  ) {
    return { ...emptyState, error: "Enter a valid provider, purpose, name, and prompt." };
  }

  try {
    await savePromptVersion({
      promptGroupId: promptGroupId || null,
      ownerManagerId: null,
      provider,
      purpose,
      name,
      promptTemplate,
      makeDefault: formData.get("makeDefault") === "on",
      actorId: actor.id,
    });
  } catch (error) {
    if (error instanceof PromptVersionError) return { ...emptyState, error: error.message };
    logPromptActionFailure("saving a global prompt", error);
    return { ...emptyState, error: "The prompt could not be saved. Please try again." };
  }

  revalidatePath("/settings");
  revalidatePath("/prompts");
  return { error: null, success: "A new version was saved and is now in use. Earlier versions are kept." };
}

// Puts an earlier version of a ChatGPT document prompt back in use; nothing is deleted.
export async function activatePromptVersionAction(
  _previousState: PromptActionState,
  formData: FormData,
): Promise<PromptActionState> {
  const actor = await requireUser();
  if (actor.role !== "super_admin" && actor.role !== "manager") {
    return { ...emptyState, error: "You cannot change prompt versions." };
  }
  const promptId = readText(formData, "promptId", 36);
  if (!isUuid(promptId)) return { ...emptyState, error: "Select a valid version." };

  let version: number;
  try {
    // Super Admin switches library prompts; a Manager switches only their own.
    ({ version } = await activatePromptVersion({
      promptId,
      ownerManagerId: actor.role === "manager" ? actor.id : null,
    }));
  } catch (error) {
    if (error instanceof PromptVersionError) return { ...emptyState, error: error.message };
    logPromptActionFailure("activating a prompt version", error);
    return { ...emptyState, error: "The version could not be put in use. Please try again." };
  }

  revalidatePath("/settings");
  revalidatePath("/prompts");
  return { error: null, success: `Version ${version} is now in use from the next Generation.` };
}

export async function updateManagerGeminiMatchingAction(
  _previousState: PromptActionState,
  formData: FormData,
): Promise<PromptActionState> {
  const actor = await requireUser();
  if (actor.role !== "super_admin") {
    return { ...emptyState, error: "Only Super Admin can assign Gemini matching." };
  }
  const managerId = readText(formData, "managerId", 36);
  const enabledValue = formData.get("enabled");
  if (!isUuid(managerId) || (enabledValue !== "true" && enabledValue !== "false")) {
    return { ...emptyState, error: "Select a valid Manager and Gemini matching value." };
  }

  try {
    const [manager] = await db
      .update(users)
      .set({
        useGeminiMatching: enabledValue === "true",
        updatedAt: new Date(),
      })
      .where(and(
        eq(users.id, managerId),
        eq(users.role, "manager"),
        isNull(users.blockedAt),
      ))
      .returning({ id: users.id });
    if (!manager) {
      return { ...emptyState, error: "That active Manager was not found." };
    }
  } catch (error) {
    logPromptActionFailure("updating Gemini matching", error);
    return { ...emptyState, error: "The Manager's Gemini matching could not be updated." };
  }

  revalidatePath("/settings");
  return {
    error: null,
    success: enabledValue === "true"
      ? "Gemini matching was assigned. This Manager's Get JD now uses Gemini."
      : "Gemini matching was removed. This Manager's Get JD now uses general matching.",
  };
}

export async function updateManagerChatGptUrlAction(
  _previousState: PromptActionState,
  formData: FormData,
): Promise<PromptActionState> {
  const actor = await requireUser();
  if (actor.role !== "super_admin") {
    return { ...emptyState, error: "Only Super Admin can change a Manager's ChatGPT URL." };
  }
  const managerId = readText(formData, "managerId", 36);
  const submittedValue = formData.get("chatGptUrl");
  if (typeof submittedValue !== "string" || submittedValue.length > 2048) {
    return { ...emptyState, error: "Enter a ChatGPT URL no longer than 2048 characters." };
  }
  const value = submittedValue.trim();
  const chatGptUrl = value ? normalizeChatGptUrl(value) : DEFAULT_CHATGPT_URL;
  if (!isUuid(managerId) || !chatGptUrl) {
    return { ...emptyState, error: "Enter a valid HTTPS ChatGPT URL, such as a Project link." };
  }
  try {
    const [manager] = await db
      .update(users)
      .set({ chatGptUrl, updatedAt: new Date() })
      .where(and(
        eq(users.id, managerId),
        eq(users.role, "manager"),
        isNull(users.blockedAt),
      ))
      .returning({ id: users.id });
    if (!manager) return { ...emptyState, error: "That active Manager was not found." };
  } catch (error) {
    logPromptActionFailure("updating the Manager ChatGPT URL", error);
    return { ...emptyState, error: "The Manager's ChatGPT URL could not be saved." };
  }
  revalidatePath("/settings");
  return {
    error: null,
    success: value ? "The Manager's ChatGPT URL was saved." : "The Manager's ChatGPT URL was reset to the default.",
  };
}

/** (2026-12-11) Super Admin: the QTS address one Manager's extension uses (blank = the built-in one). */
export async function updateManagerServerUrlAction(
  _previousState: PromptActionState,
  formData: FormData,
): Promise<PromptActionState> {
  const actor = await requireUser();
  if (actor.role !== "super_admin") {
    return { ...emptyState, error: "Only Super Admin can change a Manager's hosting link." };
  }
  const managerId = readText(formData, "managerId", 36);
  const submittedValue = formData.get("serverUrl");
  if (typeof submittedValue !== "string" || submittedValue.length > 2048) {
    return { ...emptyState, error: "Enter a hosting link no longer than 2048 characters." };
  }
  const serverUrl = normalizeManagerServerUrl(submittedValue);
  if (!isUuid(managerId) || serverUrl === false) {
    return { ...emptyState, error: "Enter an HTTPS address only, such as https://qts-2.vercel.app" };
  }
  try {
    const [manager] = await db
      .update(users)
      .set({ serverUrl, updatedAt: new Date() })
      .where(and(
        eq(users.id, managerId),
        eq(users.role, "manager"),
        isNull(users.blockedAt),
      ))
      .returning({ id: users.id });
    if (!manager) return { ...emptyState, error: "That active Manager was not found." };
  } catch (error) {
    logPromptActionFailure("updating the Manager hosting link", error);
    return { ...emptyState, error: "The Manager's hosting link could not be saved." };
  }
  revalidatePath("/settings");
  return {
    error: null,
    success: serverUrl ? "Saved. The extension moves there at the next sign-in or within 5 minutes." : "Cleared: the built-in address.",
  };
}

export async function updateOwnChatGptUrlAction(
  _previousState: PromptActionState,
  formData: FormData,
): Promise<PromptActionState> {
  const actor = await requireUser();
  if (actor.role !== "manager") {
    return { ...emptyState, error: "Only Managers can change their own ChatGPT URL." };
  }
  const submittedValue = formData.get("chatGptUrl");
  if (typeof submittedValue !== "string" || submittedValue.length > 2048) {
    return { ...emptyState, error: "Enter a ChatGPT URL no longer than 2048 characters." };
  }
  const value = submittedValue.trim();
  const chatGptUrl = value ? normalizeChatGptUrl(value) : DEFAULT_CHATGPT_URL;
  if (!chatGptUrl) {
    return { ...emptyState, error: "Enter a valid HTTPS ChatGPT URL, such as a Project link." };
  }
  try {
    const [manager] = await db
      .update(users)
      .set({ chatGptUrl, updatedAt: new Date() })
      .where(and(
        eq(users.id, actor.id),
        eq(users.role, "manager"),
        isNull(users.blockedAt),
      ))
      .returning({ id: users.id });
    if (!manager) return { ...emptyState, error: "Your active Manager account was not found." };
  } catch (error) {
    logPromptActionFailure("updating your ChatGPT URL", error);
    return { ...emptyState, error: "Your ChatGPT URL could not be saved." };
  }
  revalidatePath("/settings");
  return {
    error: null,
    success: value ? "Your ChatGPT URL was saved." : "Your ChatGPT URL was reset to the default.",
  };
}

// Super Admin turns Apply on per Manager and picks the AI that answers application questions.
export async function updateOwnAutoApplyParallelLimitAction(
  _previousState: PromptActionState,
  formData: FormData,
): Promise<PromptActionState> {
  const actor = await requireUser();
  if (actor.role !== "manager") {
    return { ...emptyState, error: "Only Managers can change their Apply concurrency." };
  }
  const rawLimit = formData.get("autoApplyParallelLimit");
  const parallelLimit = typeof rawLimit === "string" && /^\d+$/.test(rawLimit) ? Number(rawLimit) : NaN;
  if (!Number.isInteger(parallelLimit) || parallelLimit < 1 || parallelLimit > MAX_AUTO_APPLY_PARALLEL_LIMIT) {
    return { ...emptyState, error: `Choose a whole number from 1 to ${MAX_AUTO_APPLY_PARALLEL_LIMIT}.` };
  }
  try {
    const [manager] = await db.update(users)
      .set({ autoApplyParallelLimit: parallelLimit, updatedAt: new Date() })
      .where(and(eq(users.id, actor.id), eq(users.role, "manager"), isNull(users.blockedAt)))
      .returning({ id: users.id });
    // The extension's remembered sign-in check carries this number (extension-auth.ts): read it afresh.
    forgetExtensionSignIn(actor.id);
    if (!manager) return { ...emptyState, error: "Your active Manager account was not found." };
  } catch (error) {
    logPromptActionFailure("updating Apply concurrency", error);
    return { ...emptyState, error: "Apply concurrency could not be saved." };
  }
  revalidatePath("/settings");
  return { error: null, success: `Apply and Auto Apply will open up to ${parallelLimit} jobs at once.` };
}

export async function updateManagerApplyAction(
  _previousState: PromptActionState,
  formData: FormData,
): Promise<PromptActionState> {
  const actor = await requireUser();
  if (actor.role !== "super_admin") {
    return { ...emptyState, error: "Only Super Admin can change a Manager's Apply settings." };
  }
  const managerId = readText(formData, "managerId", 36);
  const enabledValue = formData.get("enabled");
  const aiModeValue = formData.get("aiMode");
  const autoSubmitValue = formData.get("autoSubmit");
  const reviewModeValue = formData.get("reviewMode");
  const autoApplyApiValue = formData.get("autoApplyApi");
  const applyChoiceValue = formData.get("applyChoice");
  // The Settings table's one Apply choice saves both values in one update: Off turns Apply off and
  // leaves the answer source as it was; ChatGPT and APIs turn Apply on with that answer source.
  const change = applyChoiceValue === "off"
    ? { canUseApply: false }
    : applyChoiceValue === "chatgpt" || applyChoiceValue === "apis"
      ? { canUseApply: true, autoApplyApi: applyChoiceValue === "apis" }
    : enabledValue === "true" || enabledValue === "false"
    ? { canUseApply: enabledValue === "true" }
    : aiModeValue === "chatgpt" || aiModeValue === "gemini"
      ? { applyAiMode: aiModeValue }
      : autoSubmitValue === "true" || autoSubmitValue === "false"
        ? { autoSubmit: autoSubmitValue === "true" }
        : reviewModeValue === "every_step" || reviewModeValue === "before_submit"
          ? { applyReviewMode: reviewModeValue }
          : autoApplyApiValue === "true" || autoApplyApiValue === "false"
            ? { autoApplyApi: autoApplyApiValue === "true" }
            : null;
  if (!isUuid(managerId) || !change) {
    return { ...emptyState, error: "Select a valid Manager and Apply setting." };
  }

  try {
    const [manager] = await db
      .update(users)
      .set({ ...change, updatedAt: new Date() })
      .where(and(
        eq(users.id, managerId),
        eq(users.role, "manager"),
        isNull(users.blockedAt),
      ))
      .returning({ id: users.id });
    // The extension's remembered sign-in check carries the Apply settings (extension-auth.ts): read them afresh.
    forgetExtensionSignIn(managerId);
    if (!manager) {
      return { ...emptyState, error: "That active Manager was not found." };
    }
  } catch (error) {
    logPromptActionFailure("updating Apply settings", error);
    return { ...emptyState, error: "The Manager's Apply settings could not be updated." };
  }

  revalidatePath("/settings");
  if (applyChoiceValue === "off" || applyChoiceValue === "chatgpt" || applyChoiceValue === "apis") {
    return {
      error: null,
      success: applyChoiceValue === "off"
        ? "Apply was turned off for this Manager."
        : applyChoiceValue === "apis"
          ? "Apply is on with AI APIs: Auto Apply answers through Gemini and Groq, and the Manager still clicks Submit."
          : "Apply is on with ChatGPT: Auto Apply answers in a ChatGPT tab, and the Manager still clicks Submit.",
    };
  }
  return {
    error: null,
    success: "canUseApply" in change
      ? change.canUseApply
        ? "Apply was turned on. This Manager's Apply button now applies to Generation-completed jobs."
        : "Apply was turned off for this Manager."
      : "autoApplyApi" in change
        ? change.autoApplyApi
          ? "Auto Apply with APIs is on: this Manager's Auto Apply now answers through Gemini and Groq, and the Manager still clicks Submit."
          : "Auto Apply with APIs is off: this Manager's Auto Apply uses ChatGPT again."
      : "applyReviewMode" in change
        ? change.applyReviewMode === "before_submit"
          ? "Apply now fills every step by itself and stops once before Submit for this Manager's review (problems still stop on their step)."
          : "Apply now stops on every step for this Manager's review."
      : "autoSubmit" in change
        ? change.autoSubmit
          ? "Apply now clicks Submit itself when nothing needs the Manager; a bid still waits for their Yes."
          : "Apply now stops before Submit for the Manager's review."
        : `Apply now answers open questions with ${change.applyAiMode === "gemini" ? "Gemini" : "ChatGPT"}.`,
  };
}

export async function updateGeminiTokenCountModeAction(
  _previousState: PromptActionState,
  formData: FormData,
): Promise<PromptActionState> {
  const actor = await requireUser();
  if (actor.role !== "super_admin") return { ...emptyState, error: "Only Super Admin can change token counting mode." };
  const mode = readText(formData, "geminiTokenCountMode", 16);
  if (mode !== "local" && mode !== "gemini") return { ...emptyState, error: "Choose a valid token counting mode." };
  try {
    await db.insert(settings).values({ key: "gemini_token_count_mode", value: mode, updatedByUserId: actor.id })
      .onConflictDoUpdate({ target: settings.key, set: { value: mode, updatedByUserId: actor.id, updatedAt: new Date() } });
  } catch (error) {
    logPromptActionFailure("updating Gemini token count mode", error);
    return { ...emptyState, error: "Token counting mode could not be updated." };
  }
  revalidatePath("/settings");
  revalidatePath("/settings/gemini-usage");
  return {
    error: null,
    success: mode === "gemini"
      ? "Gemini Count is on: each request is counted locally and with Google's CountTokens."
      : "Local Count is on: QTS estimates tokens locally and makes no CountTokens calls.",
  };
}

export async function updateJobRecordTimeZoneAction(
  _previousState: PromptActionState,
  formData: FormData,
): Promise<PromptActionState> {
  const actor = await requireUser();
  if (actor.role !== "super_admin") return { ...emptyState, error: "Only Super Admin can change the job record time zone." };
  const timeZone = readText(formData, "jobRecordTimeZone", 64);
  if (!isJobRecordTimeZone(timeZone)) return { ...emptyState, error: "Choose a time zone from the list." };
  try {
    await db.insert(settings).values({ key: jobRecordTimeZoneSettingKey, value: timeZone, updatedByUserId: actor.id })
      .onConflictDoUpdate({ target: settings.key, set: { value: timeZone, updatedByUserId: actor.id, updatedAt: new Date() } });
  } catch (error) {
    logPromptActionFailure("updating the job record time zone", error);
    return { ...emptyState, error: "The job record time zone could not be updated." };
  }
  revalidatePath("/settings");
  const label = jobRecordTimeZoneOptions.find((option) => option.value === timeZone)?.label ?? timeZone;
  return { error: null, success: `New job records are dated in ${label} time (${timeZone}).` };
}

// The sites Get JD never reads, for every Manager: one site per line in the Settings text box.
export async function updateGetJdSkipSitesAction(
  _previousState: PromptActionState,
  formData: FormData,
): Promise<PromptActionState> {
  const actor = await requireUser();
  if (actor.role !== "super_admin") return { ...emptyState, error: "Only Super Admin can change the sites Get JD skips." };
  const text = formData.get("skipSites");
  if (typeof text !== "string" || text.length > 60_000) return { ...emptyState, error: "Enter one site per line." };
  const parsed = parseGetJdSkipSites(text);
  if ("error" in parsed) return { ...emptyState, error: parsed.error };
  try {
    await db.insert(settings).values({ key: getJdSkipSitesSettingKey, value: parsed.sites, updatedByUserId: actor.id })
      .onConflictDoUpdate({ target: settings.key, set: { value: parsed.sites, updatedByUserId: actor.id, updatedAt: new Date() } });
  } catch (error) {
    logPromptActionFailure("updating the Get JD skipped sites", error);
    return { ...emptyState, error: "The skipped sites could not be saved." };
  }
  revalidatePath("/settings");
  return { error: null, success: `Saved ${parsed.sites.length} site${parsed.sites.length === 1 ? "" : "s"}. Extensions pick it up within 5 minutes.` };
}

export async function saveAiLimitsAction(
  _previousState: PromptActionState,
  formData: FormData,
): Promise<PromptActionState> {
  const actor = await requireUser();
  if (actor.role !== "super_admin") {
    return { ...emptyState, error: "Only Super Admin can change the AI limits." };
  }

  const limits = parseAiLimits(Object.fromEntries(aiModels.map((model) => [model.id, {
    requestsPerMinute: formData.get(`${model.id}:requestsPerMinute`),
    requestsPerDay: formData.get(`${model.id}:requestsPerDay`),
    inputTokensPerMinute: formData.get(`${model.id}:inputTokensPerMinute`),
    inputTokensPerDay: formData.get(`${model.id}:inputTokensPerDay`),
  }])));
  if (!limits) {
    return { ...emptyState, error: "Enter positive whole numbers within the allowed ranges. Tokens per day may be left empty." };
  }

  try {
    await saveAiLimits(limits, actor.id);
  } catch (error) {
    logPromptActionFailure("updating AI model limits", error);
    return { ...emptyState, error: "The AI limits could not be saved." };
  }

  revalidatePath("/settings/gemini-usage");
  return { error: null, success: "The AI limits were updated." };
}

// The per-model factor QTS's local token estimate is multiplied by before the key-room check
// (2026-11-29), set by the Super Admin from the exact counts on the Gemini usage page.
export async function saveAiTokenFactorsAction(
  _previousState: PromptActionState,
  formData: FormData,
): Promise<PromptActionState> {
  const actor = await requireUser();
  if (actor.role !== "super_admin") {
    return { ...emptyState, error: "Only Super Admin can change the token estimate factors." };
  }
  const factors = parseAiTokenFactors(Object.fromEntries(aiModels.map((model) => [model.id, formData.get(`${model.id}:factor`)])));
  if (!factors) {
    return { ...emptyState, error: `Enter a factor between ${aiTokenFactorMin} and ${aiTokenFactorMax} for every model.` };
  }
  try {
    await saveAiTokenFactors(factors, actor.id);
  } catch (error) {
    logPromptActionFailure("updating the token estimate factors", error);
    return { ...emptyState, error: "The token estimate factors could not be saved." };
  }
  revalidatePath("/settings/gemini-usage");
  return { error: null, success: "The token estimate factors were updated. New requests use them at once." };
}

export async function updateManagerTextHighlightAccessAction(
  _previousState: PromptActionState,
  formData: FormData,
): Promise<PromptActionState> {
  const actor = await requireUser();
  if (actor.role !== "super_admin") {
    return { ...emptyState, error: "Only Super Admin can assign extension permissions." };
  }
  const managerId = readText(formData, "managerId", 36);
  const enabledValue = formData.get("enabled");
  if (!isUuid(managerId) || (enabledValue !== "true" && enabledValue !== "false")) {
    return { ...emptyState, error: "Select a valid Manager and permission value." };
  }

  try {
    const [manager] = await db
      .update(users)
      .set({
        canManageTextHighlights: enabledValue === "true",
        updatedAt: new Date(),
      })
      .where(and(
        eq(users.id, managerId),
        eq(users.role, "manager"),
        isNull(users.blockedAt),
      ))
      .returning({ id: users.id });
    if (!manager) {
      return { ...emptyState, error: "That active Manager was not found." };
    }
  } catch (error) {
    logPromptActionFailure("updating text highlight access", error);
    return {
      ...emptyState,
      error: "The Manager's text highlight permission could not be updated.",
    };
  }

  revalidatePath("/settings");
  return {
    error: null,
    success: enabledValue === "true"
      ? "Text highlight management was assigned to the Manager."
      : "Text highlight management was removed from the Manager.",
  };
}

// Bulk add (2026-12-22): Super Admin turns it on per Manager.
export async function updateManagerBulkAddAccessAction(
  _previousState: PromptActionState,
  formData: FormData,
): Promise<PromptActionState> {
  const actor = await requireUser();
  if (actor.role !== "super_admin") {
    return { ...emptyState, error: "Only Super Admin can assign extension permissions." };
  }
  const managerId = readText(formData, "managerId", 36);
  const enabledValue = formData.get("enabled");
  if (!isUuid(managerId) || (enabledValue !== "true" && enabledValue !== "false")) {
    return { ...emptyState, error: "Select a valid Manager and permission value." };
  }
  try {
    const [manager] = await db
      .update(users)
      .set({ canUseBulkAdd: enabledValue === "true", updatedAt: new Date() })
      .where(and(eq(users.id, managerId), eq(users.role, "manager"), isNull(users.blockedAt)))
      .returning({ id: users.id });
    if (!manager) {
      return { ...emptyState, error: "That active Manager was not found." };
    }
  } catch (error) {
    logPromptActionFailure("updating bulk add access", error);
    return { ...emptyState, error: "The Manager's Bulk add permission could not be updated." };
  }
  revalidatePath("/settings");
  return {
    error: null,
    success: enabledValue === "true" ? "Bulk add was turned on for the Manager." : "Bulk add was turned off for the Manager.",
  };
}

// Djinni (2026-12-24): Super Admin turns it on per Manager; off hides Djinni on the People page.
export async function updateManagerDjinniAccessAction(
  _previousState: PromptActionState,
  formData: FormData,
): Promise<PromptActionState> {
  const actor = await requireUser();
  if (actor.role !== "super_admin") {
    return { ...emptyState, error: "Only Super Admin can assign Djinni." };
  }
  const managerId = readText(formData, "managerId", 36);
  const enabledValue = formData.get("enabled");
  if (!isUuid(managerId) || (enabledValue !== "true" && enabledValue !== "false")) {
    return { ...emptyState, error: "Select a valid Manager and permission value." };
  }
  try {
    const [manager] = await db
      .update(users)
      .set({ canUseDjinni: enabledValue === "true", updatedAt: new Date() })
      .where(and(eq(users.id, managerId), eq(users.role, "manager"), isNull(users.blockedAt)))
      .returning({ id: users.id });
    if (!manager) {
      return { ...emptyState, error: "That active Manager was not found." };
    }
  } catch (error) {
    logPromptActionFailure("updating Djinni access", error);
    return { ...emptyState, error: "The Manager's Djinni permission could not be updated." };
  }
  revalidatePath("/settings");
  revalidatePath("/users");
  return {
    error: null,
    success: enabledValue === "true" ? "Djinni was turned on for the Manager." : "Djinni was turned off for the Manager.",
  };
}

export async function updateManagerPageExclusionAccessAction(
  _previousState: PromptActionState,
  formData: FormData,
): Promise<PromptActionState> {
  const actor = await requireUser();
  if (actor.role !== "super_admin") {
    return { ...emptyState, error: "Only Super Admin can assign extension permissions." };
  }
  const managerId = readText(formData, "managerId", 36);
  const enabledValue = formData.get("enabled");
  if (!isUuid(managerId) || (enabledValue !== "true" && enabledValue !== "false")) {
    return { ...emptyState, error: "Select a valid Manager and permission value." };
  }

  try {
    const [manager] = await db
      .update(users)
      .set({
        canManagePageExclusions: enabledValue === "true",
        updatedAt: new Date(),
      })
      .where(and(
        eq(users.id, managerId),
        eq(users.role, "manager"),
        isNull(users.blockedAt),
      ))
      .returning({ id: users.id });
    if (!manager) {
      return { ...emptyState, error: "That active Manager was not found." };
    }
  } catch (error) {
    logPromptActionFailure("updating page exclusion access", error);
    return {
      ...emptyState,
      error: "The Manager's page exclusion permission could not be updated.",
    };
  }

  revalidatePath("/settings");
  return {
    error: null,
    success: enabledValue === "true"
      ? "Page exclusion management was assigned to the Manager."
      : "Page exclusion management was removed from the Manager.",
  };
}

export async function updateManagerJobDetectionUrlAccessAction(
  _previousState: PromptActionState,
  formData: FormData,
): Promise<PromptActionState> {
  const actor = await requireUser();
  if (actor.role !== "super_admin") {
    return { ...emptyState, error: "Only Super Admin can assign extension permissions." };
  }
  const managerId = readText(formData, "managerId", 36);
  const enabledValue = formData.get("enabled");
  if (!isUuid(managerId) || (enabledValue !== "true" && enabledValue !== "false")) {
    return { ...emptyState, error: "Select a valid Manager and permission value." };
  }

  try {
    const [manager] = await db
      .update(users)
      .set({
        canManageJobDetectionUrlRules: enabledValue === "true",
        updatedAt: new Date(),
      })
      .where(and(
        eq(users.id, managerId),
        eq(users.role, "manager"),
        isNull(users.blockedAt),
      ))
      .returning({ id: users.id });
    if (!manager) {
      return { ...emptyState, error: "That active Manager was not found." };
    }
  } catch (error) {
    logPromptActionFailure("updating job-detection URL access", error);
    return {
      ...emptyState,
      error: "The Manager's job-detection URL permission could not be updated.",
    };
  }

  revalidatePath("/settings");
  return {
    error: null,
    success: enabledValue === "true"
      ? "Job-detection URL management was assigned to the Manager."
      : "Job-detection URL management was removed from the Manager.",
  };
}

function readText(formData: FormData, name: string, maxLength: number): string {
  const value = formData.get(name);
  return typeof value === "string" && value.length <= maxLength
    ? value.trim()
    : "";
}

function isPromptProvider(value: string): value is PromptProvider {
  return value === "openai" || value === "gemini";
}

function isPromptPurpose(value: string): value is PromptPurpose {
  return promptPurposes.includes(value as PromptPurpose);
}

function isValidProviderPurpose(
  provider: PromptProvider,
  purpose: PromptPurpose,
): boolean {
  return (
    (provider === "openai" &&
      (purpose === "document_generation" || purpose === "application_answer")) ||
    (provider === "gemini" &&
      (purpose === "job_description_evaluation" ||
        purpose === "application_answer"))
  );
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
}

function logPromptActionFailure(stage: string, error: unknown): void {
  const code =
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
      ? error.code
      : error instanceof Error
        ? error.name
        : "unknown";
  console.error(`Prompt action failed while ${stage} (code: ${code}).`);
}

// Super Admin's reusable answers for Apply: one approved answer per question, used for every
// candidate whose application asks it. Super Admin's own answers are approved when saved; drafts
// (learned, or Managers' proposals) are approved or rejected below.
export async function saveReusableAnswerAction(
  _previousState: PromptActionState,
  formData: FormData,
): Promise<PromptActionState> {
  const actor = await requireUser();
  if (actor.role !== "super_admin") {
    return { ...emptyState, error: "Only Super Admin can manage reusable answers." };
  }
  const answerId = readText(formData, "answerId", 36);
  if (answerId && !isUuid(answerId)) return { ...emptyState, error: "Refresh the page and try again." };
  const parsed = parseReusableAnswer({
    question: formData.get("question"),
    answer: formData.get("answer"),
    note: formData.get("note"),
  });
  if (typeof parsed === "string") return { ...emptyState, error: parsed };

  try {
    // An edit keeps the version before it in the answer's history.
    const outcome = await saveApprovedReusableAnswer(actor.id, answerId || null, parsed);
    if (!outcome.ok) return { ...emptyState, error: outcome.error };
  } catch (error) {
    logPromptActionFailure("saving a reusable answer", error);
    return { ...emptyState, error: "The answer could not be saved. Please try again." };
  }

  revalidatePath("/settings");
  revalidatePath("/profile");
  return { error: null, success: answerId ? "Answer updated. The previous version is kept in its history." : "Answer added." };
}

// Deleting an approved answer keeps it in the history (it can be restored); a rejected draft just goes.
export async function deleteReusableAnswerAction(
  _previousState: PromptActionState,
  formData: FormData,
): Promise<PromptActionState> {
  const actor = await requireUser();
  if (actor.role !== "super_admin") {
    return { ...emptyState, error: "Only Super Admin can manage reusable answers." };
  }
  const answerId = readText(formData, "answerId", 36);
  if (!isUuid(answerId)) return { ...emptyState, error: "Refresh the page and try again." };
  try {
    if (!(await deleteReusableAnswer(actor.id, answerId))) {
      return { ...emptyState, error: "That answer was already deleted. Refresh the page." };
    }
  } catch (error) {
    logPromptActionFailure("deleting a reusable answer", error);
    return { ...emptyState, error: "The answer could not be deleted. Please try again." };
  }
  revalidatePath("/settings");
  revalidatePath("/profile");
  return { error: null, success: "Answer deleted." };
}

/**
 * Super Admin's review of one draft: Approve (as edited in its form; Apply uses it from the next
 * claimed application on, and an approved answer it replaces is kept in the history) or Reject
 * (kept as rejected so Apply's learning does not propose it again). The message names the question,
 * since the draft leaves the list.
 */
export async function reviewReusableAnswerAction(
  _previousState: PromptActionState,
  formData: FormData,
): Promise<PromptActionState> {
  const actor = await requireUser();
  if (actor.role !== "super_admin") {
    return { ...emptyState, error: "Only Super Admin can review reusable answers." };
  }
  const draftId = readText(formData, "answerId", 36);
  if (!isUuid(draftId)) return { ...emptyState, error: "Refresh the page and try again." };
  const parsed = parseReusableAnswer({
    question: formData.get("question"),
    answer: formData.get("answer"),
    note: formData.get("note"),
  });
  const reject = formData.get("intent") === "reject";
  if (!reject && typeof parsed === "string") return { ...emptyState, error: parsed };
  const question = typeof parsed === "string" ? "the draft" : `“${parsed.questionText}”`;
  try {
    if (reject) {
      if (!(await rejectReusableAnswer(actor.id, draftId))) {
        return { ...emptyState, error: "That draft was already reviewed or withdrawn. Refresh the page." };
      }
    } else {
      const outcome = await approveReusableAnswer(actor.id, draftId, parsed as Exclude<typeof parsed, string>);
      if (!outcome.ok) return { ...emptyState, error: outcome.error };
    }
  } catch (error) {
    logPromptActionFailure(reject ? "rejecting a reusable answer" : "approving a reusable answer", error);
    return { ...emptyState, error: `The draft could not be ${reject ? "rejected" : "approved"}. Please try again.` };
  }
  revalidatePath("/settings");
  revalidatePath("/profile");
  return {
    error: null,
    success: reject
      ? `Rejected ${question}. It is kept under Rejected, so it is not proposed again.`
      : `Approved ${question}. Apply uses it from the next application.`,
  };
}

// An earlier version becomes the approved answer again; the one it replaces is kept in the history.
export async function restoreReusableAnswerVersionAction(
  _previousState: PromptActionState,
  formData: FormData,
): Promise<PromptActionState> {
  const actor = await requireUser();
  if (actor.role !== "super_admin") {
    return { ...emptyState, error: "Only Super Admin can restore reusable answers." };
  }
  const versionId = readText(formData, "versionId", 36);
  if (!isUuid(versionId)) return { ...emptyState, error: "Refresh the page and try again." };
  try {
    const outcome = await restoreReusableAnswerVersion(actor.id, versionId);
    if (!outcome.ok) return { ...emptyState, error: outcome.error };
  } catch (error) {
    logPromptActionFailure("restoring a reusable answer", error);
    return { ...emptyState, error: "The version could not be restored. Please try again." };
  }
  revalidatePath("/settings");
  revalidatePath("/profile");
  return { error: null, success: "Version restored. Apply uses it from the next application." };
}

export async function dismissQuestionSuggestionAction(
  _previousState: PromptActionState,
  formData: FormData,
): Promise<PromptActionState> {
  const actor = await requireUser();
  if (actor.role !== "super_admin") {
    return { ...emptyState, error: "Only Super Admin can manage reusable answers." };
  }
  const suggestionId = readText(formData, "suggestionId", 36);
  if (!isUuid(suggestionId)) return { ...emptyState, error: "Refresh the page and try again." };
  try {
    if (!(await dismissQuestionSuggestion(suggestionId))) {
      return { ...emptyState, error: "That suggestion is gone. Refresh the page." };
    }
  } catch (error) {
    logPromptActionFailure("dismissing a question suggestion", error);
    return { ...emptyState, error: "The suggestion could not be dismissed. Please try again." };
  }
  revalidatePath("/settings");
  return { error: null, success: "Suggestion dismissed." };
}

// The PDF template order (Settings → Managers) for one Manager, or the same order copied to several
// ("Copy this order to…"): the templates their Generation uses, in the order it uses them
// (2026-12-10). The off-list is kept in step (every template not in the order). Only those
// Managers' entries in each settings row change.
export async function updateManagerPdfTemplateOrderAction(
  _previousState: PromptActionState,
  formData: FormData,
): Promise<PromptActionState> {
  const actor = await requireUser();
  if (actor.role !== "super_admin") return { ...emptyState, error: "Only Super Admin can choose PDF templates." };
  let ids: unknown = null;
  try { ids = JSON.parse(readText(formData, "managerIds", 8000)); } catch { ids = null; }
  const asked = Array.isArray(ids) ? [...new Set(ids.filter((id): id is string => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id)))] : [];
  if (asked.length === 0) return { ...emptyState, error: "Choose a Manager." };
  let raw: unknown = null;
  try { raw = JSON.parse(readText(formData, "order", 4000)); } catch { raw = null; }
  const order = parsePdfTemplateOrder(raw);
  if (!order) return { ...emptyState, error: "At least one template must stay in the order." };
  const managerRows = await db.select({ id: users.id }).from(users)
    .where(and(inArray(users.id, asked), eq(users.role, "manager")));
  if (managerRows.length !== asked.length) return { ...emptyState, error: "Choose Managers only." };
  const save = (key: string, entry: Record<string, unknown>) => db.insert(settings)
    .values({ key, value: entry, updatedByUserId: actor.id })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: sql`${settings.value} || ${JSON.stringify(entry)}::jsonb`, updatedByUserId: actor.id, updatedAt: new Date() },
    });
  try {
    await save(pdfTemplateOrderSettingKey, Object.fromEntries(asked.map((id) => [id, order])));
    await save(pdfTemplateRotationSettingKey, Object.fromEntries(asked.map((id) => [id, offListOf(order)])));
  } catch (error) {
    logPromptActionFailure("updating a Manager's PDF template order", error);
    return { ...emptyState, error: "The order could not be saved." };
  }
  revalidatePath("/settings");
  return { error: null, success: "Saved." };
}
