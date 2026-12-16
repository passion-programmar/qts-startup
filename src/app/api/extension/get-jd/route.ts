import {
  and,
  asc,
  eq,
  isNull,
  sql,
} from "drizzle-orm";
import { NextResponse } from "next/server";
import {
  profiles,
  prompts,
  users,
} from "@/db/schema";
import { type ExtensionManager, getExtensionManager } from "@/lib/extension-auth";
import { withPageCheck } from "@/server/get-jd/get-jd-page-checks";
import { db } from "@/lib/db";
import { AiJobError, aiRequestBudgetMs } from "@/server/gemini/ai-job";
import { runAiRequest } from "@/server/gemini/ai-request";
import { geminiJobEvaluationGenerationConfig, groqJobEvaluationJsonHint } from "@/server/gemini/job-evaluation-config";
import { type CareerTimelineEntry, candidatesWithCareerTimeline, careerTimelineSql } from "@/server/gemini/candidates-with-career-timeline";
import { buildGetJdEvaluationPrompt, getJdPromptUsesSlots } from "@/server/gemini/build-get-jd-evaluation-prompt";
import { mapMatchingProfileIndexes } from "@/server/gemini/matching-profile-indexes";
import { scheduleDailyCleanup } from "@/server/database/database-usage";
import {
  getJdAccountState,
  insertGetJdJob,
  summarizeAccountStates,
} from "@/server/jobs/get-jd-jobs";
import { getGetJdMatchingMode } from "@/server/jobs/get-jd-mode";
import { getGetJdFailureMessage } from "@/server/gemini/get-jd-failure-message";
import { computeTitleCompanyKey } from "@/server/jobs/job-key";
import { candidateEmployersSql, employerMatchingCompany } from "@/server/jobs/candidate-employers";
import { getPrecheckTickets } from "@/server/get-jd/precheck-ticket";
import { type GetJdIdentity, globalJobPrecheckQuery } from "@/server/get-jd/global-precheck";
import type { GetJdDuplicate } from "@/server/jobs/get-jd-account-states";
import { sourceSiteUrl } from "@/server/jobs/source-site";
import { hasEligibleExperienceCount, isDjinniJobUrl } from "@/server/work/work-eligibility";
import { resolveExtensionBrowser } from "@/server/browsers/extension-browsers";

// The AI tries can take up to 55 s in total (see ai-job.ts). Without this, a Vercel project
// with Fluid compute turned off would stop the function after 10 s.
export const maxDuration = 60;

const maxPageUrlLength = 2048;
const maxPageTextLength = 100_000;
const maxManagerAccounts = 100;
const maxGeminiResponseBytes = 1_000_000;
const invalidPageReason = "The page does not show one clear, active job posting.";

const generationConfig = geminiJobEvaluationGenerationConfig;

type CandidateProfileForEvaluation = {
  id: string;
  name: string;
  category: string | null;
  // The profile's experience, current job first: title, company and months (see careerTimelineSql).
  // The candidate's country from the profile (null when not filled in), for remote eligibility.
  country: string | null;
  // The Manager's Matching Keywords (profiles.jd_matching), null when empty.
  matchingKeywords: string | null;
  // Education is not sent: matching is on work experience only.
  employmentTimeline: CareerTimelineEntry[];
  // Every company in the candidate's career (current and previous); a job there is never saved for them.
  employers: string[];
};

/** The candidate's employer (current or previous) that is the job's company, else null. */
function worksAtCompany(candidate: CandidateProfileForEvaluation, company: string): string | null {
  return employerMatchingCompany(candidate.employers, company);
}

type GetJdClassification = {
  isJobPage: boolean;
  isRemote: boolean;
  job: {
    title: string;
    company: string;
    description: string;
    location: string;
    employmentType: string;
    workplaceType: string;
    salary: string;
    jobUrl: string;
    reason: string;
  };
  matchingProfileIds: string[];
};

export async function POST(request: Request): Promise<NextResponse> {
  const deadlineAt = Date.now() + aiRequestBudgetMs;
  const manager = await getExtensionManager(request);
  if (!manager) {
    return jsonResponse(
      { success: false, message: "Your QTS session has ended. Sign in again." },
      401,
    );
  }
  scheduleDailyCleanup();

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(
      { success: false, message: "Request body must be valid JSON." },
      400,
    );
  }

  const requestedUrl = readString(body, "pageUrl", maxPageUrlLength);
  if (!requestedUrl || !isHttpUrl(requestedUrl)) return jsonResponse({ success: false, message: "A valid job URL is required." }, 400);
  const token = readString(body, "precheckToken", 10000);
  const identity = await getPrecheckTickets().verify(token, manager.id, requestedUrl);
  if (!identity) return jsonResponse({ success: false, message: "The Jobs/Bids precheck is missing or expired. Refresh the job page to retry." }, 409);
  // Easy Apply (the panel's Custom › Easy Apply, 2026-11-30): the same check, but only the candidates
  // whose LinkedIn is "Applying" are sent, and each match is saved as an Easy Apply job pinned to this
  // Chrome (made first by Generation, never opened by Apply or Auto Apply).
  let easyApply: EasyApplySave | null = null;
  if (isRecord(body) && body.easyApply === true) {
    const browser = await resolveExtensionBrowser(manager.id, request);
    if (!browser) return jsonResponse({ success: false, message: "This extension did not identify its Chrome. Update the QTS extension." }, 400);
    // The Applying candidate chosen in the form; none = every Applying candidate.
    const candidateId = readString(body, "candidateId", 36);
    if (candidateId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(candidateId)) {
      return jsonResponse({ success: false, message: "Choose a valid candidate." }, 400);
    }
    easyApply = { pinnedBrowserId: browser.id, note: readString(body, "customNote", 2000), candidateId: candidateId || null };
  }
  // The in-progress claim/replay avoids repeated Gemini calls for the same job text; an edited job
  // ("Edit and check again") is a new check. It does not query Jobs/Bids.
  const sent = [identity.jobTitle, identity.company, readString(body, "originalDescription", maxPageTextLength),
    ...(easyApply ? ["easy_apply", easyApply.note, easyApply.candidateId ?? "all"] : [])];
  return withPageCheck(manager.id, requestedUrl, sent, () => evaluateGetJdPage(manager, body, identity, deadlineAt, easyApply));
}

type EasyApplySave = { pinnedBrowserId: string; note: string; candidateId: string | null };

/** What the extension needs to know to wait and retry by itself, or to show the reason. */
function aiFailureResponse(error: AiJobError): NextResponse {
  logGetJdFailure(error.code);
  const body = { success: false, message: error.message, diagnosticCode: error.code };
  switch (error.code) {
    case "ai_busy":
      return jsonResponse({ ...body, autoRetry: { kind: "soon" } }, 503);
    case "ai_quota_used_up":
      return jsonResponse({ ...body, autoRetry: { kind: "at", at: error.retryAt } }, 429);
    case "ai_too_large":
      return jsonResponse(body, 413);
    case "ai_bad_request":
      return jsonResponse(body, 422);
    case "ai_not_configured":
      return jsonResponse(body, 503);
  }
}

async function evaluateGetJdPage(
  manager: ExtensionManager,
  body: unknown,
  identity: GetJdIdentity,
  deadlineAt: number,
  easyApply: EasyApplySave | null = null,
): Promise<NextResponse> {
  // Only the URL and the JD are used: Gemini reads the title and company from the JD. (Older
  // extensions still send a pageTitle; it is ignored.)
  const pageUrl = readString(body, "pageUrl", maxPageUrlLength);
  const pageText = readString(body, "originalDescription", maxPageTextLength);
  if (!pageUrl || !isHttpUrl(pageUrl) || !pageText) {
    return jsonResponse(
      { success: false, message: "A valid job URL and the complete original job description (at most 100,000 characters) are required. Nothing was truncated or saved." },
      400,
    );
  }

  try {
    // Easy Apply / Djinni from the panel's Custom form use the AI for every Manager (2026-12-10).
    if (!easyApply && await getGetJdMatchingMode(manager.id) !== "gemini") {
      return jsonResponse({ success: false, message: "Gemini matching is not assigned to your account. Ask your Super Admin." }, 409);
    }
    // A djinni.co job is for the candidates marked Live on Djinni only (People › Djinni, 2026-12-06).
    const djinniJob = isDjinniJobUrl(pageUrl);
    const profileResult = await loadManagerCandidateProfiles(manager.id, {
      linkedinApplyingOnly: Boolean(easyApply) && !djinniJob,
      djinniLiveOnly: djinniJob,
      candidateId: easyApply?.candidateId ?? null,
    });
    if (profileResult.tooMany) {
      return jsonResponse(
        { success: false, message: "You have too many active candidates to evaluate at once." },
        413,
      );
    }
    if (profileResult.profiles.length === 0) {
      return jsonResponse(
        {
          success: false,
          message: djinniJob
            ? easyApply?.candidateId
              ? "This candidate is not marked Live on Djinni (People › Djinni), or is not ready: a name, an email and at least three experience records are needed."
              : "No candidate is marked Live on Djinni (People › Djinni), or none of them is ready: each needs a name, an email and at least three experience records."
            : easyApply?.candidateId
            ? "This candidate is not set to Applying on LinkedIn (People › LinkedIn), or is not ready: a name, an email and at least three experience records are needed."
            : easyApply
            ? "No candidate is set to Applying on LinkedIn (People › LinkedIn), or none of them is ready: each needs a name, an email and at least three experience records."
            : "No active candidate is ready for Get JD: each needs a name, an email and at least three experience records.",
        },
        409,
      );
    }
    const candidateProfiles = profileResult.profiles;
    const candidatesForEvaluation = candidatesWithCareerTimeline(candidateProfiles);

    const [prompt] = await db
      .select({ promptTemplate: prompts.promptTemplate })
      .from(prompts)
      .where(
        and(
          eq(prompts.provider, "gemini"),
          eq(prompts.purpose, "job_description_evaluation"),
          eq(prompts.isActive, true),
          eq(prompts.isDefault, true),
        ),
      )
      .limit(1);
    if (!prompt) {
      return jsonResponse(
        { success: false, message: "The Super Admin has not configured a default Gemini job-evaluation prompt." },
        503,
      );
    }

    const candidateContext = candidatesForEvaluation.map((candidate, index) => ({
      candidateIndex: index,
      country: candidate.country,
      // The candidate's Label (People), 2026-12-11: jobs in that field are not rejected.
      ...(candidate.category ? { label: candidate.category } : {}),
      ...(candidate.matchingKeywords ? { matchingKeywords: candidate.matchingKeywords } : {}),
      employmentTimeline: candidate.employmentTimeline,
    }));
    // Gemini gets the JD and the candidates only; the URL stays on the server.
    // A prompt with {{slots}} is the whole request: it gets the JD, the title and company the
    // extension read (from the signed precheck, i.e. what the extension sent) and the candidates.
    const promptUsesSlots = getJdPromptUsesSlots(prompt.promptTemplate);
    const promptText = buildGetJdEvaluationPrompt({
      savedPrompt: prompt.promptTemplate,
      pageText,
      extensionJobTitle: identity.jobTitle,
      extensionCompany: identity.company,
      candidates: candidateContext,
    });

    // Key rotation, model switching and pauses are all in runAiRequest. A reply that doesn't pass
    // this check counts as unusable, so the next model is asked.
    const classification = await runAiRequest({
      contents: [{ role: "user", parts: [{ text: promptText }] }],
      generationConfig,
      jsonHint: groqJobEvaluationJsonHint,
      deadlineAt,
      purpose: "get_jd",
      providers: ["groq"],
      // Easy Apply / Djinni (Custom form) uses the same Groq-only request.
      ...(easyApply ? { modelOrder: ["openai/gpt-oss-120b"] as const } : {}),
      parse: (text) => {
        if (!text || Buffer.byteLength(text, "utf8") > maxGeminiResponseBytes) throw new Error("Empty or too large.");
        return validateClassification(JSON.parse(text) as unknown, pageUrl, candidatesForEvaluation);
      },
    });
    classification.job.description = pageText;
    if (!classification.isJobPage) {
      return jsonResponse({
        success: true,
        classification,
        profiles: [],
        message: `Not a valid job page: ${classification.job.reason}`,
      });
    }
    if (!classification.isRemote) {
      return jsonResponse({
        success: true,
        classification,
        profiles: [],
        message: `Not eligible: ${classification.job.reason}`,
      });
    }
    // Where the Manager found the job: the page it was opened from, its link's source tag, or its own site.
    const sourceSite = sourceSiteUrl({ openerUrl: readString(body, "openerUrl", maxPageUrlLength) || null, jobUrl: pageUrl });
    const duplicateDetails = new Map<string, GetJdDuplicate>();
    classification.job.description = pageText;
    // The title and company saved are Gemini's. A prompt with slots got the extension's values and
    // decided itself (JD first, else the extension's if real, else ""), so its answer is saved as
    // is. An older prompt never saw them, so an empty one falls back to the extension's here.
    classification.job.title = classification.job.title.trim() || (promptUsesSlots ? "" : identity.jobTitle);
    classification.job.company = classification.job.company.trim() || (promptUsesSlots ? "" : identity.company);
    // Before Gemini, Jobs/Bids could only be checked by the URL (and whatever title/company the
    // extension had). Now that Gemini named the job, the same job saved from another link is
    // skipped too. Save-time locks/indexes remain in insertGetJdJob.
    if (await isAlreadyInQts(manager.id, pageUrl, classification.job.title, classification.job.company, identity)) {
      return jsonResponse({
        success: true,
        classification,
        profiles: [],
        alreadyInQts: true,
        // Extensions up to 1.56.0 show a skipped job (status "Already in QTS", tab closes) for this flag.
        expiredApplication: true,
        message: "This job already exists in QTS Jobs or Bids. Skipped.",
      });
    }
    const matchingProfileIds = new Set(classification.matchingProfileIds);
    const autoSavedProfileIds = new Set<string>();
    const autoSavedJobs = new Map<string, string>();
    const autoSaveFailedProfileIds = new Set<string>();
    for (const candidate of candidateProfiles) {
      if (!matchingProfileIds.has(candidate.id)) continue;
      if (worksAtCompany(candidate, classification.job.company)) continue;
      const jobToSave = {
        jobUrl: classification.job.jobUrl,
        jobTitle: classification.job.title,
        company: classification.job.company,
        description: classification.job.description,
        location: classification.job.location,
        employmentType: classification.job.employmentType,
        workplaceType: classification.job.workplaceType,
        salary: classification.job.salary,
        jobReason: classification.job.reason,
        pageText,
        managerId: manager.id,
        candidateId: candidate.id,
        autoSavedByGetJd: true,
        sourceSiteUrl: sourceSite,
        // Easy Apply: kind, note and this Chrome saved in the same insert (see custom-jobs.ts).
        custom: easyApply ? { kind: "easy_apply", note: easyApply.note || null, pinnedBrowserId: easyApply.pinnedBrowserId } : null,
      };
      try {
        const result = await insertGetJdJob(jobToSave);
        if (result.status === "saved") {
          autoSavedProfileIds.add(candidate.id);
          autoSavedJobs.set(candidate.id, result.jobId);
        } else {
          duplicateDetails.set(candidate.id, {
            kind: result.status,
            jobStatus: null,
            rowId: null,
            generationStatus: null,
          });
        }
      } catch (error) {
        autoSaveFailedProfileIds.add(candidate.id);
        logGetJdFailure(`get_jd_auto_save_${getGetJdFailureCode(error)}`);
      }
    }
    const presence = { inJobs: autoSavedProfileIds.size > 0 || duplicateDetails.size > 0,
      inBids: [...duplicateDetails.values()].some((entry) => entry.kind === "applied") };
    const profilesWithStatus = candidateProfiles.map((candidate) => {
      const duplicate = duplicateDetails.get(candidate.id) ?? null;
      const autoSaved = autoSavedProfileIds.has(candidate.id);
      // A candidate working at this company now is shown greyed out and can't be ticked.
      const employerHere = worksAtCompany(candidate, classification.job.company);
      const worksHere = !autoSaved && duplicate === null && employerHere !== null;
      return {
        id: candidate.id,
        name: candidate.name,
        category: candidate.category,
        recommended: matchingProfileIds.has(candidate.id) && !worksHere,
        autoSaved,
        autoSaveJobId: autoSavedJobs.get(candidate.id) ?? null,
        autoSaveFailed: autoSaveFailedProfileIds.has(candidate.id),
        // An account that has the job (saved earlier or just auto-saved) is not "available" to add again.
        available: !autoSaved && duplicate === null && !worksHere,
        state: autoSaved ? "has_job" : worksHere ? "works_here" : getJdAccountState(duplicate),
        worksAt: worksHere ? employerHere : null,
        rowId: autoSavedJobs.get(candidate.id) ?? duplicate?.rowId ?? null,
        duplicateKind: duplicate?.kind ?? null,
        jobStatus: duplicate?.jobStatus ?? null,
      };
    });
    const allCandidatesAssigned = profilesWithStatus.every((profile) => !profile.available);
    const summary = summarizeAccountStates(profilesWithStatus.map((profile) => profile.state));
    const toastKind = presence.inBids ? "applied" : presence.inJobs ? "added" : "new";
    return jsonResponse({
      success: true,
      classification,
      jobDescription: classification.job.description,
      profiles: profilesWithStatus,
      autoSavedProfileIds: [...autoSavedProfileIds],
      autoSavedJobs: [...autoSavedJobs].map(([profileId, jobId]) => ({ profileId, jobId })),
      autoSaveFailureCount: autoSaveFailedProfileIds.size,
      allCandidatesAssigned,
      exists: presence.inJobs || presence.inBids,
      ...presence,
      toastKind,
      summary,
      toastMessage: toastKind === "new" && autoSavedProfileIds.size === 0 ? "New job — not in your Jobs or Bids yet." : summary.text,
      message: autoSavedProfileIds.size > 0
        ? `Gemini matched and automatically saved this job for ${autoSavedProfileIds.size} account${autoSavedProfileIds.size === 1 ? "" : "s"}.${autoSaveFailedProfileIds.size > 0 ? ` Automatic saving failed for ${autoSaveFailedProfileIds.size} matching account${autoSaveFailedProfileIds.size === 1 ? "" : "s"}; they remain selected so you can retry.` : " Review checked and unchecked candidates and save any additional accounts."}`
        : autoSaveFailedProfileIds.size > 0
          ? "Gemini found matching accounts, but automatic saving failed for some. They remain selected so you can retry with Save."
          : allCandidatesAssigned
            ? "This job already exists for every active candidate."
            : "Review Gemini's checked and unchecked candidate matches, then save.",
    });
  } catch (error) {
    if (error instanceof AiJobError) return aiFailureResponse(error);
    const diagnosticCode = getGetJdFailureCode(error);
    logGetJdFailure(diagnosticCode, getGetJdProviderMessage(error));
    const status = /^gemini_(?:count_tokens_)?http_429$/.test(diagnosticCode)
      ? 429
      : 502;
    return jsonResponse(
      {
        success: false,
        message: getGetJdFailureMessage(diagnosticCode),
        diagnosticCode,
      },
      status,
    );
  }
}

/**
 * Whether Jobs or Bids already have this job under Gemini's title and company. No database trip
 * when they add nothing to the check made before Gemini (same title and company, or one empty: then
 * only the URL counts, and it was checked). A failed lookup doesn't stop the save, whose own
 * checks still keep a candidate from getting the same job twice.
 */
async function isAlreadyInQts(managerId: string, jobUrl: string, jobTitle: string, company: string, checked: GetJdIdentity): Promise<boolean> {
  const key = computeTitleCompanyKey(jobTitle, company);
  if (!key || key === computeTitleCompanyKey(checked.jobTitle, checked.company)) return false;
  try {
    // This Manager's Jobs and Bids only: another Manager's never stop this save.
    const result = await db.execute<{ skip: boolean }>(globalJobPrecheckQuery({ jobUrl, jobTitle, company }, managerId));
    return result.rows[0]?.skip === true;
  } catch (error) {
    logGetJdFailure(`get_jd_after_check_${getGetJdFailureCode(error)}`);
    return false;
  }
}

async function loadManagerCandidateProfiles(
  managerId: string,
  { linkedinApplyingOnly = false, djinniLiveOnly = false, candidateId = null }: { linkedinApplyingOnly?: boolean; djinniLiveOnly?: boolean; candidateId?: string | null } = {},
): Promise<{
  profiles: CandidateProfileForEvaluation[];
  tooMany: boolean;
}> {
  const rows = await db
    .select({
      id: profiles.userId,
      firstName: profiles.firstName,
      lastName: profiles.lastName,
      category: profiles.managerCategory,
      country: sql<string | null>`nullif(btrim(${profiles.country}), '')`,
      matchingKeywords: sql<string | null>`nullif(btrim(${profiles.jdMatching}), '')`,
      // Title, company and months only: matching compares job titles.
      employmentTimeline: careerTimelineSql(profiles.userId),
      // Every company in the candidate's career, current and previous.
      employers: candidateEmployersSql(profiles.userId),
    })
    .from(users)
    .innerJoin(profiles, eq(profiles.userId, users.id))
    .where(
      and(
        eq(users.parentUserId, managerId),
        eq(users.role, "account"),
        isNull(users.blockedAt),
        // Only candidates Generation can use (the same rules as its claim and start), so no job is
        // saved for one whose résumé could never be generated.
        hasEligibleExperienceCount(),
        sql`btrim(coalesce(${profiles.candidateEmail}, '')) <> ''`,
        sql`btrim(concat_ws(' ', ${profiles.firstName}, ${profiles.lastName})) <> ''`,
        // Easy Apply: only the accounts the Manager marked "Applying" (People › LinkedIn).
        ...(linkedinApplyingOnly ? [eq(profiles.linkedinStatus, "applying")] : []),
        // A djinni.co job: only the candidates marked Live on Djinni (People › Djinni).
        ...(djinniLiveOnly ? [eq(profiles.djinniStatus, "live")] : []),
        // Easy Apply for one chosen candidate: only that one is checked.
        ...(candidateId ? [eq(profiles.userId, candidateId)] : []),
      ),
    )
    .orderBy(asc(profiles.firstName), asc(profiles.lastName))
    .limit(maxManagerAccounts + 1);

  if (rows.length > maxManagerAccounts) return { profiles: [], tooMany: true };
  return {
    tooMany: false,
    profiles: rows.map((row) => ({
      id: row.id,
      name: ([row.firstName, row.lastName].filter(Boolean).join(" ") || "Candidate")
        .slice(0, 300),
      category: row.category || null,
      country: row.country,
      matchingKeywords: row.matchingKeywords ? row.matchingKeywords.slice(0, 2000) : null,
      employmentTimeline: row.employmentTimeline,
      employers: Array.isArray(row.employers) ? row.employers.filter((name): name is string => typeof name === "string") : [],
    })),
  };
}

function cleanGetJdText(value: unknown): string {
  let text = String(value ?? "");
  for (let pass = 0; pass < 3; pass += 1) {
    const decoded = text
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'");
    if (decoded === text) break;
    text = decoded;
  }
  return text.trim();
}

function validateClassification(
  value: unknown,
  pageUrl: string,
  candidates: CandidateProfileForEvaluation[],
): GetJdClassification {
  if (
    !isRecord(value) ||
    typeof value.isJobPage !== "boolean" ||
    typeof value.isRemote !== "boolean" ||
    !isRecord(value.job) ||
    !Array.isArray(value.matchingProfileIndexes)
  ) {
    throw getJdError(
      "gemini_invalid_classification_schema",
      "Gemini response did not match the classification schema.",
    );
  }
  const job = value.job;
  // No description: the AI is not asked for one (a model that sends one anyway is not wrong).
  const stringFields = [
    "title",
    "company",
    "location",
    "employmentType",
    "workplaceType",
    "salary",
  ] as const;
  for (const field of stringFields) {
    if (typeof job[field] !== "string") {
      throw getJdError(
        "gemini_invalid_job_field",
        "Gemini response contained an invalid job field.",
      );
    }
  }
  const reasonValue = job.reason;
  if (typeof reasonValue !== "string") {
    throw getJdError(
      "gemini_invalid_job_field",
      "Gemini response contained an invalid job field.",
    );
  }
  // The saved prompt only asks for a reason when the page is a job, so an invalid page may have none.
  const reason = reasonValue.trim() || (value.isJobPage ? "" : invalidPageReason);
  if (!reason || reason.length > 1200) {
    throw getJdError(
      "gemini_invalid_job_field",
      "Gemini response contained an invalid job field.",
    );
  }
  const matchingProfileIds = mapMatchingProfileIndexes(
    value.matchingProfileIndexes,
    candidates.map((candidate) => candidate.id),
  );
  if (!matchingProfileIds) {
    throw getJdError(
      "gemini_invalid_profile_indexes",
      "Gemini response contained invalid candidate indexes.",
    );
  }

  return {
    isJobPage: value.isJobPage,
    isRemote: value.isRemote,
    job: {
      title: cleanGetJdText(job.title).slice(0, 500),
      company: cleanGetJdText(job.company).slice(0, 500),
      description: "", // The caller supplies the unchanged locally extracted original JD.
      location: cleanGetJdText(job.location).slice(0, 500),
      employmentType: cleanGetJdText(job.employmentType).slice(0, 300),
      workplaceType: String(job.workplaceType).slice(0, 100),
      salary: cleanGetJdText(job.salary).slice(0, 500),
      jobUrl: pageUrl,
      reason,
    },
    matchingProfileIds,
  };
}

function readString(
  value: unknown,
  key: string,
  maxLength: number,
): string {
  if (!isRecord(value) || typeof value[key] !== "string") return "";
  const result = value[key].trim();
  return result.length > 0 && result.length <= maxLength ? result : "";
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") &&
      !url.username && !url.password;
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function jsonResponse(body: object, status = 200): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function getJdError(
  code: string,
  message: string,
  providerMessage?: string,
): Error {
  return Object.assign(new Error(message), { code, providerMessage });
}

function getGetJdProviderMessage(error: unknown): string | undefined {
  if (
    typeof error === "object" &&
    error !== null &&
    "providerMessage" in error &&
    typeof error.providerMessage === "string"
  ) {
    return error.providerMessage;
  }
  return undefined;
}

function getGetJdFailureCode(error: unknown): string {
  if (error instanceof Error && "code" in error && typeof error.code === "string") {
    return error.code.slice(0, 80);
  }
  if (error instanceof Error && error.name === "TimeoutError") {
    return "gemini_timeout";
  }
  if (error instanceof TypeError) {
    return "gemini_network_error";
  }
  return error instanceof Error ? error.name.slice(0, 80) : "unknown";
}

function logGetJdFailure(code: string, providerMessage?: string): void {
  console.error(
    `Get JD classification failed (code: ${code}).${providerMessage ? ` Provider: ${providerMessage}` : ""}`,
  );
}
