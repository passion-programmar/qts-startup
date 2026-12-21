import "server-only";

import { and, eq, gt } from "drizzle-orm";
import { generationRuns, jobs, profiles } from "@/db/schema";
import { db } from "@/lib/db";
import { isRecord } from "@/server/generation/generation-values";
import { parsePdfPackage, resumeJsonVersion } from "@/app/pdf/document-data";
import { cleanGeneratedDocuments } from "@/server/generation/clean-documents";
import { generationJobIdIssue, generationOutputIssue, type GenerationOutputFacts } from "@/server/generation/generation-output-validation";
import { describeResumeShape } from "@/server/generation/response-shape";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type GenerationSaveInput = {
  managerId: string;
  generationId: string;
  responseText: string;
  responseJson: Record<string, unknown> | null;
  failureReason: string;
  /**
   * A save through the QTS plugin (/api/mcp): the run must still hold this save token's hash, not
   * yet expired. Every save that completes a run clears the token, so it is spent.
   */
  pluginSaveTokenHash?: string;
};

/** The HTTP status and JSON body the extension's save route answers with. */
export type GenerationSaveOutcome = { status: number; body: Record<string, unknown> };

/**
 * Checks and saves ChatGPT's answer for a pending Generation run: the answer of the extension's save
 * route (/api/extension/generation/complete) and of the plugin's save_generation tool alike. A
 * document that needs fixing is refused with correctionRequired and a message for ChatGPT; nothing
 * is saved then. With a failureReason and no usable document the run is recorded as failed and goes.
 */
export async function saveGenerationResult(input: GenerationSaveInput): Promise<GenerationSaveOutcome> {
  const { managerId, generationId, responseText, failureReason, pluginSaveTokenHash } = input;
  let responseJson = input.responseJson;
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
      // Read only, so the PDFs can be built: the answer is checked by email and jobId alone.
      parsedPackage = parsePdfPackage(JSON.stringify(responseJson), { lenientGeneration: true });
      validPackage = true;
    } catch (error) {
      // The extension sends this reason back to ChatGPT so it can correct its answer.
      if (!failureReason) {
        return {
          status: 422,
          body: {
            success: false,
            unusable: true,
            correctionRequired: true,
            // What the answer holds, so ChatGPT corrects exactly that and the Manager can see it.
            message: `The document JSON is invalid: ${error instanceof Error ? error.message : "it does not match the required structure."} ${describeResumeShape(responseJson)}`,
          },
        };
      }
    }
  }
  const completed = Boolean(responseText && validPackage);
  if (
    !uuidPattern.test(generationId)
    || (completed && !validPackage)
    || (!completed && !failureReason)
  ) {
    return {
      status: 400,
      body: { success: false, message: "A valid Generation ID and document package or failure reason are required." },
    };
  }
  // A plugin save needs the run's own, unexpired save token.
  const tokenStillValid = pluginSaveTokenHash
    ? [eq(generationRuns.pluginSaveTokenHash, pluginSaveTokenHash), gt(generationRuns.pluginSaveTokenExpiresAt, new Date())]
    : [];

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
        eq(generationRuns.managerId, managerId),
        eq(generationRuns.status, "pending"),
        ...tokenStillValid,
      ))
      .limit(1);
    if (!run) {
      return {
        status: 404,
        body: { success: false, message: "This Generation run was not found or was already completed." },
      };
    }
    const jobDescription = run.jobDescription;
    if (completed) {
      if (run.jobId && parsedPackage) {
        const [candidate] = await db
          .select({
            email: profiles.candidateEmail,
          })
          .from(jobs)
          .innerJoin(profiles, eq(profiles.userId, jobs.candidateId))
          .where(and(
            eq(jobs.id, run.jobId),
            eq(jobs.managerId, managerId),
          ))
          .limit(1);
        if (!candidate) {
          return {
            status: 422,
            body: { success: false, message: "The saved candidate profile for this Generation run could not be found." },
          };
        }
        outputFacts = { candidate: { email: candidate.email ?? "" } };
        const outputIssue = generationJobIdIssue(responseJson, responseText, run.jobId)
          ?? generationOutputIssue(parsedPackage, outputFacts);
        if (outputIssue) {
          return { status: 422, body: { success: false, unusable: true, correctionRequired: true, message: outputIssue } };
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
        const cleanedPackage = parsePdfPackage(JSON.stringify(cleaned), { lenientGeneration: true });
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
        // The plugin's save token (if any) is spent: the run no longer waits for an answer.
        pluginSaveTokenHash: null,
        pluginSaveTokenExpiresAt: null,
        updatedAt: new Date(),
      })
      .where(and(
        eq(generationRuns.id, generationId),
        eq(generationRuns.managerId, managerId),
        eq(generationRuns.status, "pending"),
        ...tokenStillValid,
      ))
      .returning({ id: generationRuns.id, jobId: generationRuns.jobId });
    if (!updated) {
      return {
        status: 404,
        body: { success: false, message: "This Generation run was not found or was already completed." },
      };
    }
    // A reply that could not be used records nothing on the job: the run goes, the job stays ready.
    if (!completed) {
      await db.delete(generationRuns).where(and(eq(generationRuns.id, updated.id), eq(generationRuns.managerId, managerId)));
    }
    return {
      status: 200,
      body: {
        success: true,
        generationId: updated.id,
        status: completed ? "completed" : "failed",
        parsed: Boolean(responseJson),
      },
    };
  } catch (error) {
    console.error("Could not save extension generation result.", error);
    return {
      status: 500,
      body: { success: false, message: "QTS could not save the Generation result. Try again." },
    };
  }
}
