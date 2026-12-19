import type { PdfPackage } from "@/app/pdf/document-data";
import { COVER_LETTER_BODY_LIMIT, COVER_LETTER_BODY_TARGET } from "@/server/generation/generation-format";

export type GenerationOutputFacts = {
  candidate: {
    email: string;
  };
};

/**
 * The answer names the job it was written for (2026-12-19, the Manager's choice, in place of a
 * company-name check): the prompt's job data carries the job's id, and ChatGPT copies it to the
 * root of its JSON as jobId. It is not part of either document, so the PDFs never show it. An
 * extension that keeps only resume and coverLetter drops it from the JSON, so the raw reply is read
 * too. Null when it matches this run's job.
 */
export function generationJobIdIssue(
  responseJson: unknown,
  responseText: string,
  expectedJobId: string,
): string | null {
  const fromJson = responseJson && typeof responseJson === "object" && !Array.isArray(responseJson)
    ? (responseJson as Record<string, unknown>).jobId
    : undefined;
  const fromText = /"jobId"\s*:\s*"([^"\\]{0,100})"/.exec(String(responseText ?? ""))?.[1];
  const given = typeof fromJson === "string" ? fromJson : fromText;
  const expected = expectedJobId.trim().toLowerCase();
  if (typeof given === "string" && given.trim().toLowerCase() === expected) return null;
  const was = typeof given === "string" ? `it was "${given.slice(0, 100)}"` : "it was missing";
  return `The JSON root must hold "jobId": "${expectedJobId}", copied exactly from the job data's jobId; ${was}.`;
}

// The answer is matched to its candidate by the saved email and to its job by jobId only
// (2026-12-19, the Manager's choice): name, phone, LinkedIn, location, signature and job title are
// no longer compared. The cover-letter length is not an identity check: it keeps the letter on one
// A4 page.
export function generationOutputIssue(
  documents: PdfPackage,
  facts: GenerationOutputFacts,
): string | null {
  const { resume, coverLetter } = documents;
  const savedEmail = facts.candidate.email.trim().toLowerCase();
  for (const candidate of [resume.candidate, coverLetter.candidate]) {
    if (candidate.email.trim().toLowerCase() !== savedEmail) {
      return "The generated documents must use the candidate's saved email.";
    }
  }
  const coverLength = coverLetter.bodyParagraphs.join("").length;
  if (coverLength > COVER_LETTER_BODY_LIMIT) {
    return `The cover letter does not fit on one A4 page: coverLetter.bodyParagraphs hold ${coverLength.toLocaleString("en-US")} characters. Shorten them to at most ${COVER_LETTER_BODY_TARGET.toLocaleString("en-US")} characters in total.`;
  }
  return null;
}
