import type { PdfPackage } from "@/app/pdf/document-data";
import { COVER_LETTER_BODY_LIMIT, COVER_LETTER_BODY_TARGET } from "@/server/generation/generation-format";

export type GenerationOutputFacts = {
  candidate: {
    fullName: string;
    email: string;
    phone: string;
    linkedinUrl: string;
    location: string;
    resumeLocation?: string;
  };
  job: {
    title: string;
    company: string;
  };
};

// Identity and target consistency only; content is controlled by the Manager prompt.
export function generationOutputIssue(
  documents: PdfPackage,
  facts: GenerationOutputFacts,
): string | null {
  const { resume, coverLetter } = documents;
  const candidateCopies = [resume.candidate, coverLetter.candidate];
  for (const candidate of candidateCopies) {
    if (
      !sameText(candidate.fullName, facts.candidate.fullName)
      || candidate.email.trim().toLowerCase() !== facts.candidate.email.trim().toLowerCase()
    ) {
      return "The generated documents must use the candidate's saved name and email.";
    }
    if (
      !samePhone(candidate.phone, facts.candidate.phone)
      || !sameLinkedIn(candidate.linkedinUrl, facts.candidate.linkedinUrl)
    ) {
      return "The generated documents must preserve the candidate's saved contact details.";
    }
  }
  // Both documents show City, Country (2026-12-10). A run started before that change was asked for
  // the full address on its cover letter, so that is still accepted there.
  const shortLocation = facts.candidate.resumeLocation ?? facts.candidate.location;
  if (
    !sameText(resume.candidate.location, shortLocation)
    || !(sameText(coverLetter.candidate.location, shortLocation) || sameText(coverLetter.candidate.location, facts.candidate.location))
  ) {
    return "The generated documents must preserve the candidate's saved contact details.";
  }
  if (coverLetter.signatureName && !sameText(coverLetter.signatureName, facts.candidate.fullName)) {
    return "The cover-letter signature must use the candidate's saved name.";
  }

  if (
    !sameText(resume.targetRole, facts.job.title)
    || !sameText(coverLetter.targetRole, facts.job.title)
  ) {
    return "The résumé and cover letter must use the saved job title.";
  }
  const coverLength = coverLetter.bodyParagraphs.join("").length;
  if (coverLength > COVER_LETTER_BODY_LIMIT) {
    return `The cover letter does not fit on one A4 page: coverLetter.bodyParagraphs hold ${coverLength.toLocaleString("en-US")} characters. Shorten them to at most ${COVER_LETTER_BODY_TARGET.toLocaleString("en-US")} characters in total.`;
  }


  return null;
}

function sameText(value: string | undefined, expected: string): boolean {
  return normalizeText(value) === normalizeText(expected);
}

function normalizeText(value: string | undefined | null): string {
  return decodeOutputText(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("en")
    .replace(/[^\p{L}\p{N}+#]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function decodeOutputText(value: string): string {
  let decoded = value;
  for (let pass = 0; pass < 3; pass += 1) {
    const next = decoded
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&#x([0-9a-f]+);/gi, (_match, hex) => String.fromCodePoint(parseInt(hex, 16)))
      .replace(/&#([0-9]+);/g, (_match, number) => String.fromCodePoint(parseInt(number, 10)));
    if (next === decoded) break;
    decoded = next;
  }
  return decoded;
}

function samePhone(value: string | undefined, expected: string): boolean {
  const digits = (entry: string | undefined) => (entry ?? "").replace(/\D/g, "");
  return expected.trim() ? Boolean(digits(expected)) && digits(value) === digits(expected) : !(value ?? "").trim();
}

function sameLinkedIn(value: string | undefined, expected: string): boolean {
  const canonical = (entry: string | undefined) =>
    (entry ?? "").trim().toLocaleLowerCase("en")
      .replace(/^https?:\/\/(www\.)?/, "")
      .replace(/\/+$/, "");
  return canonical(value) === canonical(expected);
}
