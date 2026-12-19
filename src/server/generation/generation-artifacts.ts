export function generatedResumeLocalPath(
  firstName: string | null,
  lastName: string | null,
): string {
  const candidateName = [firstName, lastName].filter(Boolean).join(" ") || "Candidate";
  const fileStem = candidateName
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, "_")
    .replace(/[. ]+$/g, "")
    .trim()
    .replace(/\s+/g, "_") || "Candidate";
  return `QTS_Resume/${fileStem}_Resume.pdf`;
}

// Chrome saves these paths under the Manager's Downloads folder. Windows allows about 260 characters
// for the whole path; past that Chrome silently shortens the file name or shows Save As, and the
// delivery check then fails. Keeping the path within this many characters leaves room for a Downloads
// folder of up to about 85 characters (for example one inside OneDrive).
export const GENERATION_PATH_BUDGET = 170;
// Each name is first kept to these lengths; a path still over the budget is shortened further, the
// job title first, down to the minimums.
const PART_LIMITS = { manager: { max: 40, min: 16 }, candidate: { max: 48, min: 20 }, job: { max: 70, min: 24 }, company: { max: 48, min: 16 } };

export function generationDownloadPaths(input: {
  managerName: string;
  candidateName: string;
  jobTitle: string;
  company: string;
  createdAt: Date;
}): { resume: string; coverLetter: string; jobDescription: string } {
  const lengths = { manager: PART_LIMITS.manager.max, candidate: PART_LIMITS.candidate.max, job: PART_LIMITS.job.max, company: PART_LIMITS.company.max };
  const build = () => {
    const manager = safePathPart(input.managerName, "Manager", lengths.manager);
    const candidate = safePathPart(input.candidateName, "Candidate", lengths.candidate);
    const job = safePathPart(input.jobTitle, "Job", lengths.job);
    const company = safePathPart(input.company, "Company", lengths.company);
    const folder = `QTS_Resume/${manager}/${candidate}/${japanTimestamp(input.createdAt)}_${job}_${company}`;
    return {
      resume: `${folder}/${candidate}.pdf`,
      coverLetter: `${folder}/${candidate}_Cover_Letter.pdf`,
      jobDescription: `${folder}/JD.txt`,
    };
  };
  let paths = build();
  // The cover letter's is the longest of the three paths.
  for (const part of ["job", "company", "manager", "candidate"] as const) {
    while (paths.coverLetter.length > GENERATION_PATH_BUDGET && lengths[part] > PART_LIMITS[part].min) {
      lengths[part] = Math.max(PART_LIMITS[part].min, lengths[part] - (paths.coverLetter.length - GENERATION_PATH_BUDGET));
      paths = build();
    }
  }
  return paths;
}

const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\..*)?$/i;

/**
 * One folder or file name that Chrome saves exactly as given on Windows: no character it rejects or
 * renames (checked in Chrome: % is renamed; ~, invisible formatting characters such as zero-width
 * spaces and direction marks, a leading or trailing dot or space, and reserved device names are
 * rejected), at most maxLength characters, never cutting a character in two.
 */
function safePathPart(value: string, fallback: string, maxLength = Number.POSITIVE_INFINITY): string {
  const cleaned = String(value ?? "")
    .normalize("NFC")
    // Invisible formatting characters (zero-width space, soft hyphen, BOM, direction marks).
    .replace(/[\p{Cf}]/gu, "")
    .replace(/[<>:"/\\|?*%~\u0000-\u001F\u007F]/g, "_")
    .replace(/\s+/g, " ");
  const shortened = Array.from(cleaned).slice(0, maxLength).join("");
  const trimmed = shortened.replace(/^[. ]+|[. ]+$/g, "");
  if (!trimmed) return fallback;
  return WINDOWS_RESERVED_NAME.test(trimmed) ? `${trimmed}_` : trimmed;
}

// Generation file names always use Japan time, whatever the job record time zone is.
function japanTimestamp(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "00";
  return `${value("year")}-${value("month")}-${value("day")}_${value("hour")}-${value("minute")}-${value("second")}`;
}
