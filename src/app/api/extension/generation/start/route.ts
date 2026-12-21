import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { educations, experiences, extensionBrowsers, generationRuns, jobs, profiles, users } from "@/db/schema";
import { parseBrowserHeaders } from "@/server/apply/apply-values";
import { db } from "@/lib/db";
import { getExtensionManager } from "@/lib/extension-auth";
import { generationResumeLocation } from "@/server/generation/resume-contact-location";
import { isRecord, readText } from "@/server/generation/generation-values";
import {
  composeGenerationPrompt,
  getManagerGenerationSetup,
  MissingDocumentPromptError,
} from "@/server/generation/manager-prompt";
import { generationHeld } from "@/server/generation/generation-hold";
import { GENERATION_RESUME_JSON_VERSION } from "@/server/generation/generation-format";
import { newPluginSaveToken, pluginSaveInstructions, pluginTaskMessage } from "@/server/generation/plugin-save";
import { normalizeJobUrl } from "@/server/jobs/job-values";
import { effectiveJobDescription } from "@/server/jobs/job-description";

function cleanExistingGenerationText(value: string): string {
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
    return NextResponse.json(
      { success: false, message: "A claimed job ID is required." },
      { status: 400 },
    );
  }

  try {
    const jobId = readText(body.jobId, 36);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(jobId)) {
      return NextResponse.json({ success: false, message: "Invalid claimed job ID." }, { status: 400 });
    }
    // Only the Chrome that claimed the job starts it: a job another Chrome holds is not started
    // twice. A hold with no Chrome recorded (an older extension's claim) stays open to any, as in
    // the fail route. Read by the Chrome's key in the same query, so starting writes nothing more.
    const identity = parseBrowserHeaders(request.headers);
    const heldByThisChrome = identity
      ? [or(
        isNull(jobs.generationBrowserId),
        sql`exists (select 1 from ${extensionBrowsers} where ${extensionBrowsers.id} = ${jobs.generationBrowserId} and ${extensionBrowsers.managerId} = ${manager.id} and ${extensionBrowsers.browserKey} = ${identity.browserKey})`,
      )]
      : [];

    const [savedJob] = await db
      .select({
          jobUrl: jobs.jobUrl,
          jobTitle: jobs.jobTitle,
          company: jobs.company,
          location: jobs.location,
          employmentType: jobs.employmentType,
          workplaceType: jobs.workplaceType,
          salary: jobs.salary,
          description: effectiveJobDescription(),
          resumeLocalPath: jobs.resumeLocalPath,
          generationPromptId: jobs.generationPromptId,
          candidateId: profiles.userId,
          firstName: profiles.firstName,
          lastName: profiles.lastName,
          email: profiles.candidateEmail,
          phone: profiles.phone,
          headline: profiles.headline,
          linkedinUrl: profiles.linkedinUrl,
          country: profiles.country,
          city: profiles.city,
          province: profiles.province,
          addressLine1: profiles.addressLine1,
          postalCode: profiles.postalCode,
        })
        .from(jobs)
        .innerJoin(profiles, eq(profiles.userId, jobs.candidateId))
        .innerJoin(users, eq(users.id, profiles.userId))
        .where(and(
          eq(jobs.id, jobId),
          eq(jobs.managerId, manager.id),
          generationHeld(),
          ...heldByThisChrome,
          eq(users.parentUserId, manager.id),
          eq(users.role, "account"),
          isNull(users.blockedAt),
        ))
        .limit(1);
    if (!savedJob) {
      return NextResponse.json(
        { success: false, message: "This job is no longer available for Generation. Refresh the Jobs page." },
        { status: 409 },
      );
    }
    if (
      !savedJob.description?.trim() ||
      savedJob.resumeLocalPath !== null
    ) {
      return NextResponse.json(
        { success: false, message: "The claimed job no longer meets Generation eligibility requirements." },
        { status: 409 },
      );
    }
    const [education, experience, [managerRow]] = await Promise.all([
        db.select({
          institution: educations.institution,
          degree: educations.degree,
          fieldOfStudy: educations.fieldOfStudy,
          startDate: educations.startDate,
          endDate: educations.endDate,
          isCurrent: educations.isCurrent,
          description: educations.description,
        }).from(educations)
          .where(eq(educations.profileUserId, savedJob.candidateId))
          .orderBy(
            desc(educations.isCurrent),
            sql`coalesce(${educations.endDate}, ${educations.startDate}) desc nulls last`,
            sql`${educations.startDate} desc nulls last`,
            asc(educations.sortOrder),
          ),
        db.select({
          companyName: experiences.companyName,
          jobTitle: experiences.jobTitle,
          location: experiences.location,
          workMode: experiences.workMode,
          startDate: experiences.startDate,
          endDate: experiences.endDate,
          isCurrent: experiences.isCurrent,
          description: experiences.description,
        }).from(experiences)
          .where(eq(experiences.profileUserId, savedJob.candidateId))
          .orderBy(
            desc(experiences.isCurrent),
            sql`coalesce(${experiences.endDate}, ${experiences.startDate}) desc nulls last`,
            sql`${experiences.startDate} desc nulls last`,
            asc(experiences.sortOrder),
          ),
        db.select({ generationMethod: users.generationMethod }).from(users).where(eq(users.id, manager.id)).limit(1),
      ]);
    if (experience.length < 3) {
      return NextResponse.json(
        { success: false, message: "Add at least three candidate experience records before starting Generation." },
        { status: 409 },
      );
    }
    const fullName = [savedJob.firstName, savedJob.lastName].filter(Boolean).join(" ");
    if (!fullName || !savedJob.email) {
      return NextResponse.json(
        { success: false, message: "Complete the candidate name and email before starting Generation." },
        { status: 409 },
      );
    }
    const candidateProfile = {
      fullName,
      email: savedJob.email,
      phone: savedJob.phone,
      headline: savedJob.headline,
      linkedinUrl: savedJob.linkedinUrl,
      // City, Country only, on the résumé and the cover letter alike (2026-12-10): the street
      // address is never sent to the AI or printed.
      location: generationResumeLocation(savedJob),
      resumeLocation: generationResumeLocation(savedJob),
      education,
      experience,
    };
    const normalizedJob = {
      jobId,
      jobUrl: normalizeJobUrl(savedJob.jobUrl),
      jobTitle: cleanExistingGenerationText(savedJob.jobTitle),
      company: cleanExistingGenerationText(savedJob.company),
      location: cleanExistingGenerationText(savedJob.location || ""),
      employmentType: cleanExistingGenerationText(savedJob.employmentType || ""),
      workplaceType: cleanExistingGenerationText(savedJob.workplaceType || ""),
      salary: cleanExistingGenerationText(savedJob.salary || ""),
      jobDescription: savedJob.description,
    };
    // The rotation is read from past runs, so it moves on only when the run below is saved.
    const { promptTemplate, pdfTemplate, promptId } = await getManagerGenerationSetup(
      manager.id,
      savedJob.generationPromptId,
    );
    const composedPrompt = composeGenerationPrompt(promptTemplate, normalizedJob, candidateProfile);
    // Generation method "ChatGPT plugin": ChatGPT saves its answer through the QTS plugin with this
    // run's save token. Only the token's hash is kept; the prompt saved with the run leaves it out.
    const plugin = managerRow?.generationMethod === "chatgpt_plugin" ? newPluginSaveToken() : null;
    // An earlier unfinished run of this job goes: only delivered runs are kept.
    await db
      .delete(generationRuns)
      .where(and(
        eq(generationRuns.jobId, jobId),
        eq(generationRuns.managerId, manager.id),
        inArray(generationRuns.status, ["pending", "completed"]),
      ));
    const [run] = await db
      .insert(generationRuns)
      .values({
        jobId,
        managerId: manager.id,
        jobUrl: normalizedJob.jobUrl,
        jobTitle: normalizedJob.jobTitle,
        company: normalizedJob.company,
        location: normalizedJob.location || null,
        jobDescription: normalizedJob.jobDescription,
        promptTemplate,
        composedPrompt,
        pdfTemplate,
        promptId,
        pluginSaveTokenHash: plugin?.hash ?? null,
        pluginSaveTokenExpiresAt: plugin?.expiresAt ?? null,
      })
      .returning({ id: generationRuns.id });
    return NextResponse.json({
      success: true,
      generationId: run.id,
      // A plugin run's chat shows only a short message: ChatGPT reads the full prompt from QTS through
      // the plugin. fallbackPrompt is the full prompt, sent in the chat only when the plugin cannot be used.
      prompt: plugin ? pluginTaskMessage(run.id, plugin.token) : composedPrompt,
      ...(plugin ? { fallbackPrompt: `${composedPrompt}\n\n${pluginSaveInstructions(run.id, plugin.token)}` } : {}),
      // "plugin": ChatGPT saves the answer through the QTS plugin, and the extension reads the ChatGPT
      // page only when nothing was saved; "page": the extension reads the page, as before.
      delivery: plugin ? "plugin" : "page",
      resumeJsonVersion: GENERATION_RESUME_JSON_VERSION,
    });
  } catch (error) {
    console.error("Could not start extension generation.", error);
    if (error instanceof MissingDocumentPromptError) {
      return NextResponse.json(
        {
          success: false,
          errorCode: "generation_prompt_missing",
          message: error.message,
        },
        { status: 409 },
      );
    }
    return NextResponse.json(
      { success: false, message: "QTS could not start Generation. Try again." },
      { status: 500 },
    );
  }
}
