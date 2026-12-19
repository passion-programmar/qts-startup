import { and, eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { educations, generationRuns, jobs, profiles } from "@/db/schema";
import { db } from "@/lib/db";
import { getExtensionManager } from "@/lib/extension-auth";
import { isRecord, readText } from "@/server/generation/generation-values";
import { parsePdfPackage, resumeJsonVersion } from "@/app/pdf/document-data";
import { cleanGeneratedDocuments } from "@/server/generation/clean-documents";
import { generationJobIdIssue, generationOutputIssue, type GenerationOutputFacts } from "@/server/generation/generation-output-validation";
import { describeResumeShape } from "@/server/generation/response-shape";
import { generationResumeLocation } from "@/server/generation/resume-contact-location";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const maxResponseLength = 1_000_000;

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
    return NextResponse.json({ success: false, message: "Generation result is required." }, { status: 400 });
  }
  const generationId = readText(body.generationId, 36);
  const responseText = readText(body.responseText, maxResponseLength);
  const failureReason = readText(body.failureReason, 2000);
  let responseJson = isRecord(body.responseJson) ? body.responseJson : null;
  if (responseJson) {
    const resume = isRecord(responseJson.resume) ? { ...responseJson.resume } : null;
    const version2Keys = ["targetCompany", "applyJobTitle", "name", "title", "contact", "summary", "skills", "experience", "education"];
    if (resume && version2Keys.every((key) => key in resume) && "sections" in resume) {
      delete resume.sections;
      responseJson = { ...responseJson, resume };
    }
  }
  let validPackage = false;
  let parsedPackage: ReturnType<typeof parsePdfPackage> | null = null;
  if (responseJson) {
    try {
      if (resumeJsonVersion(responseJson.resume) !== 2) {
        throw new Error("New Generation runs must use the V2 résumé JSON structure.");
      }
      parsedPackage = parsePdfPackage(JSON.stringify(responseJson), { requireCoreSections: true, lenientGeneration: true, educationOptional: true });
      validPackage = true;
    } catch (error) {
      // The extension sends this reason back to ChatGPT so it can correct its answer.
      if (!failureReason) {
        return NextResponse.json(
          {
            success: false,
            unusable: true,
            correctionRequired: true,
            // What the answer holds, so ChatGPT corrects exactly that and the Manager can see it.
            message: `The document JSON is invalid: ${error instanceof Error ? error.message : "it does not match the required structure."} ${describeResumeShape(responseJson)}`,
          },
          { status: 422 },
        );
      }
    }
  }
  const completed = Boolean(responseText && validPackage);
  if (
    !uuidPattern.test(generationId)
    || (completed && !validPackage)
    || (!completed && !failureReason)
  ) {
    return NextResponse.json(
      { success: false, message: "A valid Generation ID and document package or failure reason are required." },
      { status: 400 },
    );
  }

  try {
    let outputFacts: GenerationOutputFacts | null = null;
    const [run] = await db
      .select({
        jobId: generationRuns.jobId,
        jobTitle: generationRuns.jobTitle,
        company: generationRuns.company,
        jobDescription: generationRuns.jobDescription,
      })
      .from(generationRuns)
      .where(and(
        eq(generationRuns.id, generationId),
        eq(generationRuns.managerId, manager.id),
        eq(generationRuns.status, "pending"),
      ))
      .limit(1);
    if (!run) {
      return NextResponse.json(
        { success: false, message: "This Generation run was not found or was already completed." },
        { status: 404 },
      );
    }
    const jobDescription = run.jobDescription;
    if (completed) {
      if (run.jobId && parsedPackage) {
        const [candidate] = await db
          .select({
            userId: profiles.userId,
            firstName: profiles.firstName,
            lastName: profiles.lastName,
            email: profiles.candidateEmail,
            phone: profiles.phone,
            linkedinUrl: profiles.linkedinUrl,
            addressLine1: profiles.addressLine1,
            city: profiles.city,
            province: profiles.province,
            country: profiles.country,
            postalCode: profiles.postalCode,
            educationCount: sql<number>`(select count(*)::int from ${educations} where ${educations.profileUserId} = ${profiles.userId})`,
          })
          .from(jobs)
          .innerJoin(profiles, eq(profiles.userId, jobs.candidateId))
          .where(and(
            eq(jobs.id, run.jobId),
            eq(jobs.managerId, manager.id),
          ))
          .limit(1);
        if (!candidate) {
          return NextResponse.json(
            { success: false, message: "The saved candidate profile for this Generation run could not be found." },
            { status: 422 },
          );
        }
        outputFacts = {
          candidate: {
            fullName: [candidate.firstName, candidate.lastName].filter(Boolean).join(" "),
            email: candidate.email ?? "",
            phone: candidate.phone ?? "",
            linkedinUrl: candidate.linkedinUrl ?? "",
            location: [
              candidate.addressLine1,
              candidate.city,
              candidate.province,
              candidate.country,
              candidate.postalCode,
            ].filter(Boolean).join(", "),
            resumeLocation: generationResumeLocation(candidate),
          },
          job: { title: run.jobTitle ?? "", company: run.company ?? "" },
        };
        // A résumé may leave education out only for a candidate with none saved.
        const hasEducation = parsedPackage.resume.sections.some((section) => section.id === "education" && section.items.length > 0);
        const outputIssue = generationJobIdIssue(responseJson, responseText, run.jobId)
          ?? generationOutputIssue(parsedPackage, outputFacts)
          ?? (!hasEducation && Number(candidate.educationCount) > 0
            ? "resume.education must list the candidate's saved education; it was empty."
            : null);
        if (outputIssue) {
          return NextResponse.json({ success: false, unusable: true, correctionRequired: true, message: outputIssue }, { status: 422 });
        }
      }
    }
    // The documents are cleaned before they are saved (stray symbols, placeholders, bold only
    // where it belongs). A clean-up that would break the structure is skipped, never failing the run.
    let savedJson = responseJson;
    if (completed && responseJson && parsedPackage) {
      try {
        const cleaned = cleanGeneratedDocuments(responseJson, {
          company: run.company ?? "",
          jobTitle: run.jobTitle ?? "",
          candidateName: parsedPackage.resume.candidate.fullName,
        });
        const cleanedPackage = parsePdfPackage(JSON.stringify(cleaned), { requireCoreSections: true, lenientGeneration: true, educationOptional: true });
        const cleanedIssue = outputFacts ? generationOutputIssue(cleanedPackage, outputFacts) : null;
        if (resumeJsonVersion(isRecord(cleaned) ? cleaned.resume : null) !== 2 || cleanedIssue) {
          throw new Error(cleanedIssue ?? "Clean-up changed the résumé away from V2 JSON.");
        }
        savedJson = cleaned;
      } catch (error) {
        console.warn("The generated documents were saved without the clean-up.", error instanceof Error ? error.message : error);
      }
    }
    const [updated] = await db
      .update(generationRuns)
      .set({
        jobDescription,
        responseText: completed ? responseText : null,
        responseJson: completed ? savedJson : null,
        status: completed ? "completed" : "failed",
        failureReason: completed ? null : failureReason,
        updatedAt: new Date(),
      })
      .where(and(
        eq(generationRuns.id, generationId),
        eq(generationRuns.managerId, manager.id),
        eq(generationRuns.status, "pending"),
      ))
      .returning({ id: generationRuns.id, jobId: generationRuns.jobId });
    if (!updated) {
      return NextResponse.json(
        { success: false, message: "This Generation run was not found or was already completed." },
        { status: 404 },
      );
    }
    // A reply that could not be used records nothing on the job: the run goes, the job stays ready.
    if (!completed) {
      await db.delete(generationRuns).where(and(eq(generationRuns.id, updated.id), eq(generationRuns.managerId, manager.id)));
    }
    return NextResponse.json({
      success: true,
      generationId: updated.id,
      status: completed ? "completed" : "failed",
      parsed: Boolean(responseJson),
    });
  } catch (error) {
    console.error("Could not save extension generation result.", error);
    return NextResponse.json(
      { success: false, message: "QTS could not save the Generation result. Try again." },
      { status: 500 },
    );
  }
}
