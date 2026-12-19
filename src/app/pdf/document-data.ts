import { parseLayoutTheme } from "@/app/pdf/layout-settings";
import {
  orderResumeSections,
  printsInSection,
  requiredResumeSectionIds,
  resumeSectionId,
} from "@/app/pdf/resume-sections";
import type { PdfTemplate } from "@/server/pdf/pdf-templates";

export type DocumentSkill = {
  name: string;
  detail?: string;
};

export type DocumentBullet = string | DocumentSkill;

export type DocumentLink = {
  label?: string;
  url: string;
};

export type DocumentCandidate = {
  fullName: string;
  email: string;
  phone?: string;
  linkedinUrl?: string;
  location?: string;
  headline?: string;
  links?: DocumentLink[];
};

export type ResumeDocument = {
  candidate: DocumentCandidate;
  targetRole: string;
  targetCompany?: string;
  targetJobsite?: string;
  summary?: string;
  sections: {
    id?: string;
    title: string;
    type?: "standard" | "skills";
    items: {
      // Role, degree, project or certification name.
      heading?: string;
      // 1-3 key skills; the templates that show them put them next to the heading.
      focus?: string[];
      // Company, school or issuer.
      subheading?: string;
      location?: string;
      workMode?: WorkMode;
      // Printed as "Apr 2025 – Present", built from startDate/endDate when the JSON has them.
      dateRange?: string;
      description?: string;
      link?: string;
      bullets?: DocumentBullet[];
    }[];
  }[];
};

export type WorkMode = "Remote" | "Hybrid" | "Onsite";

export type CoverLetterRecipient = {
  name?: string;
  title?: string;
  company?: string;
  address?: string[];
};

export type CoverLetterDocument = {
  candidate: DocumentCandidate;
  targetRole: string;
  targetCompany: string;
  date?: string;
  salutation?: string;
  recipient?: CoverLetterRecipient;
  subject?: string;
  bodyParagraphs: string[];
  closing?: string;
  signatureName?: string;
};

export type DocumentTheme = {
  sectionOrder?: string[];
  hiddenSections?: string[];
  density?: "auto" | "normal" | "compact";
  paper?: "A4" | "letter";
  language?: string;
  direction?: "ltr" | "rtl" | "auto";
  showPageNumbers?: boolean;
  accentColor?: string;
  keywordColor?: string;
  // One-time layout settings from the Resume page (layout-settings.ts), applied by render.js.
  [layoutSetting: string]: string | number | boolean | string[] | undefined;
};

export type PdfPackage = {
  resume: ResumeDocument;
  coverLetter: CoverLetterDocument;
  theme?: DocumentTheme;
};

export type ResumeJsonVersion = 1 | 2;
const version2ResumeKeys = [
  "targetCompany",
  "applyJobTitle",
  "name",
  "title",
  "contact",
  "summary",
  "skills",
  "experience",
  "education",
];

/** Identifies the persisted résumé shape without rewriting old Generation results. */
export function resumeJsonVersion(value: unknown): ResumeJsonVersion | null {
  if (!record(value)) return null;
  if ("candidate" in value || "sections" in value) return 1;
  return version2ResumeKeys.every((key) => key in value) ? 2 : null;
}

/**
 * Reads both persisted résumé versions and the unchanged cover-letter format into the package
 * every template prints from. V1 sections get fixed ids; unsupported and empty sections are
 * dropped. With requireCoreSections, V1 requires Skills, Experience, Projects and Education,
 * while V2 requires Skills, Experience and Education; both require a summary. With educationOptional,
 * a V2 résumé may have no education (for a candidate who has none saved).
 */
export function parsePdfPackage(
  source: string,
  { requireCoreSections = false, lenientGeneration = false, educationOptional = false }: { requireCoreSections?: boolean; lenientGeneration?: boolean; educationOptional?: boolean } = {},
): PdfPackage {
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    throw new Error("Enter valid JSON.");
  }
  if (!record(value) || !record(value.resume) || !record(value.coverLetter)) {
    throw new Error("JSON must contain resume and coverLetter objects.");
  }

  let resume = value.resume;
  const coverLetter = value.coverLetter;
  if (lenientGeneration && record(resume) && version2ResumeKeys.every((key) => key in resume) && "sections" in resume) {
    resume = { ...resume };
    delete resume.sections;
  }
  const version = resumeJsonVersion(resume);
  if (!version) throw new Error("resume does not match a supported JSON structure.");
  const rootCandidate = version === 1 && record(value.candidate)
    ? candidate(value.candidate, "candidate")
    : null;
  const normalizedResume = version === 2
    ? parseVersion2Resume(resume, requireCoreSections, lenientGeneration, educationOptional)
    : parseVersion1Resume(resume, rootCandidate, requireCoreSections);
  const resumeCandidate = normalizedResume.candidate;
  const coverCandidate = rootCandidate ?? candidate(coverLetter.candidate, "coverLetter", lenientGeneration);
  const targetRole = normalizedResume.targetRole;
  const sections = normalizedResume.sections;
  const summary = normalizedResume.summary;
  const resumeCompany = normalizedResume.targetCompany;
  // A Generation answer is checked only by the candidate's saved email and its jobId (2026-12-19,
  // the Manager's choice): the server compares each document's email with the saved one, so the
  // name and job title are not matched between the two documents here.
  if (
    !lenientGeneration
    && (normalize(resumeCandidate.fullName) !== normalize(coverCandidate.fullName)
      || normalize(resumeCandidate.email) !== normalize(coverCandidate.email))
  ) {
    throw new Error("Resume and cover-letter candidate names and email addresses must match.");
  }

  const paragraphs = coverLetter.bodyParagraphs ?? coverLetter.paragraphs;
  if (
    !Array.isArray(paragraphs)
    || (!lenientGeneration && (paragraphs.length < 1 || paragraphs.length > 6))
    || !paragraphs.every((paragraph) => typeof paragraph === "string" && paragraph.trim() && (lenientGeneration || paragraph.length <= 900))
  ) {
    throw new Error(lenientGeneration
      ? "coverLetter.bodyParagraphs must contain text paragraphs."
      : "coverLetter.bodyParagraphs must contain 1 to 6 text paragraphs of 900 characters or fewer.");
  }

  if (
    !lenientGeneration
    && normalize(targetRole) !== normalize(optional(coverLetter.targetRole, 300) ?? targetRole)
  ) {
    throw new Error("Resume and cover-letter target roles must match.");
  }
  const coverRole = optional(coverLetter.targetRole, lenientGeneration ? Number.POSITIVE_INFINITY : 300) ?? targetRole;
  const recipient = parseRecipient(coverLetter.recipient, lenientGeneration);
  // An unknown company stays "" in both documents (the letter then goes to the Hiring Manager).
  const coverCompany =
    optional(coverLetter.targetCompany, 500)
    ?? recipient?.company
    ?? resumeCompany
    ?? "";
  if (!lenientGeneration && resumeCompany && normalize(resumeCompany) !== normalize(coverCompany)) {
    throw new Error("Resume and cover-letter target companies must match.");
  }

  return {
    resume: {
      candidate: resumeCandidate,
      targetRole,
      targetCompany: resumeCompany,
      targetJobsite: version === 1 ? optional(resume.targetJobsite, 2048) : undefined,
      summary,
      sections,
    },
    coverLetter: {
      candidate: coverCandidate,
      targetRole: coverRole,
      targetCompany: coverCompany,
      date: optional(coverLetter.date, 100),
      salutation: optional(coverLetter.salutation ?? coverLetter.greeting, 300),
      recipient,
      subject: optional(coverLetter.subject, 500),
      bodyParagraphs: paragraphs.map((paragraph) => paragraph.trim()),
      closing: optional(coverLetter.closing, 300),
      signatureName: optional(coverLetter.signatureName ?? coverLetter.signature, 300),
    },
    theme: parseTheme(value.theme),
  };
}

function parseVersion1Resume(
  resume: Record<string, unknown>,
  rootCandidate: DocumentCandidate | null,
  requireCoreSections: boolean,
) {
  const resumeCandidate = rootCandidate ?? candidate(resume.candidate, "resume");
  const targetRole = required(resume.targetRole, "resume.targetRole", 300);
  const sectionsRaw = resume.sections;
  if (!Array.isArray(sectionsRaw) || sectionsRaw.length > 20) {
    throw new Error("resume.sections must be a list of no more than 20 sections.");
  }

  const sections = sectionsRaw.flatMap((section, sectionIndex) => {
    if (!record(section)) throw new Error(`resume.sections[${sectionIndex}] must be an object.`);
    const title = required(section.title, `resume.sections[${sectionIndex}].title`, 300);
    const itemsRaw = section.items ?? [];
    if (!Array.isArray(itemsRaw) || itemsRaw.length > 50) {
      throw new Error(`resume.sections[${sectionIndex}].items must contain no more than 50 items.`);
    }
    const id = resumeSectionId(optional(section.id, 120), title);
    if (!id || itemsRaw.length === 0) return [];

    return [{
      id,
      title,
      type: id === "skills" ? "skills" as const : "standard" as const,
      items: itemsRaw.map((item, itemIndex) => {
        if (!record(item)) throw new Error(`Resume item ${itemIndex + 1} is invalid.`);
        return {
          heading: optional(item.heading, 500),
          focus: parseFocus(item.focus),
          subheading: optional(item.subheading, 500),
          location: optional(item.location, 200),
          workMode: parseWorkMode(item.workMode),
          dateRange: formatDateRange(item.startDate, item.endDate) ?? optional(item.dateRange, 200),
          description: optional(item.description, 5000),
          link: optional(item.link, 2048),
          bullets: parseBullets(item.bullets),
        };
      }),
    }];
  });
  if (sections.length === 0) {
    throw new Error("resume.sections must contain at least one section with items.");
  }
  if (requireCoreSections) {
    if (typeof resume.summary !== "string" || !resume.summary.trim()) {
      throw new Error("resume.summary is required.");
    }
    // A section whose entries all print empty is as missing as one left out.
    const missing = requiredResumeSectionIds.filter((sectionId) => !sections.some(
      (section) => section.id === sectionId && section.items.some((item) => printsInSection(sectionId, item)),
    ));
    if (missing.length > 0) {
      throw new Error(
        `resume.sections must include ${missing.join(", ")}, each with at least one filled item `
        + "(education: degree in heading and school in subheading, no bullets; skills: skill names in bullets; "
        + "projects: 2 to 3 projects from the candidate's real experience, each with a name in heading and bullets).",
      );
    }
  }

  return {
    candidate: resumeCandidate,
    targetRole,
    targetCompany: optional(resume.targetCompany, 500),
    summary: optional(resume.summary, 5000),
    sections,
  };
}

function parseVersion2Resume(resume: Record<string, unknown>, requireCoreSections: boolean, lenientGeneration = false, educationOptional = false) {
  if (!lenientGeneration) exactKeys(resume, version2ResumeKeys, "resume");
  const contact = objectField(resume.contact, "resume.contact");
  if (!lenientGeneration) exactKeys(contact, ["location", "email", "linkedin", "phone"], "resume.contact");
  const fieldLimit = (normal: number) => lenientGeneration ? Number.POSITIVE_INFINITY : normal;
  const resumeCandidate = candidate({
    fullName: textField(resume.name, "resume.name", fieldLimit(300)),
    headline: textField(resume.title, "resume.title", fieldLimit(500)),
    email: textField(contact.email, "resume.contact.email", fieldLimit(320)),
    phone: textField(contact.phone, "resume.contact.phone", fieldLimit(100)),
    location: textField(contact.location, "resume.contact.location", fieldLimit(500)),
    linkedinUrl: textField(contact.linkedin, "resume.contact.linkedin", fieldLimit(2048)),
  }, "resume", lenientGeneration);
  const targetRole = required(resume.applyJobTitle, "resume.applyJobTitle", fieldLimit(300));
  // May be "": Get JD leaves the company empty when neither the JD nor the page names a real one.
  const targetCompany = textField(resume.targetCompany, "resume.targetCompany", fieldLimit(500));
  const summary = optional(resume.summary, fieldLimit(5000));
  if (requireCoreSections && !summary) throw new Error("resume.summary is required.");

  const skills = arrayField(resume.skills, "resume.skills", lenientGeneration ? Number.POSITIVE_INFINITY : 50).map((entry, index) => {
    const skillGroup = objectField(entry, `resume.skills[${index}]`);
    if (!lenientGeneration) exactKeys(skillGroup, ["category", "items"], `resume.skills[${index}]`);
    const heading = required(skillGroup.category, `resume.skills[${index}].category`, fieldLimit(300));
    const items = textField(skillGroup.items, `resume.skills[${index}].items`, fieldLimit(5000))
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    if (!lenientGeneration && (items.length > 50 || items.some((item) => item.length > 500))) {
      throw new Error(`resume.skills[${index}].items must contain no more than 50 skills of 500 characters or fewer.`);
    }
    return { heading, bullets: items };
  });
  const experience = arrayField(resume.experience, "resume.experience", lenientGeneration ? Number.POSITIVE_INFINITY : 50).map((entry, index) => {
    const job = objectField(entry, `resume.experience[${index}]`);
    if (!lenientGeneration) exactKeys(job, ["company", "location", "role", "dates", "bullets"], `resume.experience[${index}]`);
    const bullets = arrayField(job.bullets, `resume.experience[${index}].bullets`, lenientGeneration ? Number.POSITIVE_INFINITY : 50);
    if (!bullets.every((bullet) => typeof bullet === "string" && (lenientGeneration || bullet.length <= 500))) {
      throw new Error(`resume.experience[${index}].bullets must be strings of 500 characters or fewer.`);
    }
    return {
      heading: required(job.role, `resume.experience[${index}].role`, fieldLimit(500)),
      subheading: required(job.company, `resume.experience[${index}].company`, fieldLimit(500)),
      location: optionalTextField(job.location, `resume.experience[${index}].location`, fieldLimit(200)),
      dateRange: optionalTextField(job.dates, `resume.experience[${index}].dates`, fieldLimit(200)),
      bullets: bullets as string[],
    };
  });
  const education = arrayField(resume.education, "resume.education", lenientGeneration ? Number.POSITIVE_INFINITY : 50).map((entry, index) => {
    const school = objectField(entry, `resume.education[${index}]`);
    if (!lenientGeneration) exactKeys(school, ["institution", "location", "degree", "field", "dates"], `resume.education[${index}]`);
    const degree = required(school.degree, `resume.education[${index}].degree`, fieldLimit(500));
    const field = optionalTextField(school.field, `resume.education[${index}].field`, fieldLimit(500));
    return {
      heading: field ? `${degree}, ${field}` : degree,
      subheading: required(school.institution, `resume.education[${index}].institution`, fieldLimit(500)),
      location: optionalTextField(school.location, `resume.education[${index}].location`, fieldLimit(200)),
      dateRange: optionalTextField(school.dates, `resume.education[${index}].dates`, fieldLimit(200)),
    };
  });
  if (requireCoreSections) {
    if (!skills.some((item) => item.bullets.length)) throw new Error("resume.skills must include at least one skill.");
    if (!experience.length) throw new Error("resume.experience must include at least one entry.");
    if (!education.length && !educationOptional) throw new Error("resume.education must include at least one entry.");
  }
  const sections = [
    ...(skills.length ? [{ id: "skills", title: "Skills", type: "skills" as const, items: skills }] : []),
    ...(experience.length ? [{ id: "experience", title: "Professional Experience", type: "standard" as const, items: experience }] : []),
    ...(education.length ? [{ id: "education", title: "Education", type: "standard" as const, items: education }] : []),
  ];
  return { candidate: resumeCandidate, targetRole, targetCompany, summary, sections };
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[], path: string): void {
  if (
    value === null
    || expected.some((key) => !(key in value))
    || Object.keys(value).some((key) => !expected.includes(key))
  ) {
    throw new Error(`${path} must contain exactly: ${expected.join(", ")}.`);
  }
}

function objectField(value: unknown, path: string): Record<string, unknown> {
  if (!record(value)) throw new Error(`${path} must be an object.`);
  return value;
}

function arrayField(value: unknown, path: string, maxLength: number): unknown[] {
  if (!Array.isArray(value) || value.length > maxLength) {
    throw new Error(`${path} must be a list of no more than ${maxLength} entries.`);
  }
  return value;
}

function textField(value: unknown, path: string, max: number): string {
  if (typeof value !== "string" || value.length > max) {
    throw new Error(`${path} must be a string of ${max} characters or fewer.`);
  }
  return value.trim();
}

function optionalTextField(value: unknown, path: string, max: number): string | undefined {
  return textField(value, path, max) || undefined;
}

/**
 * The template's view of the package: only the sections that template shows, in its order.
 * Layout (bullets, dates, skills format and the rest) is left to the template's own design.
 */
export function toResumeTemplateData(data: PdfPackage, template: PdfTemplate) {
  const candidate = data.resume.candidate;
  const sections = orderResumeSections(data.resume.sections, template);
  return {
    candidate: candidateForTemplate(candidate),
    resume: {
      targetRole: data.resume.targetRole,
      targetCompany: data.resume.targetCompany ?? data.coverLetter.targetCompany,
      targetJobsite: data.resume.targetJobsite,
      summary: data.resume.summary,
      sections: sections.map((section) => ({
        id: section.id,
        title: section.title,
        type: section.type,
        items: section.items.map((item) => ({
          heading: item.heading,
          focus: item.focus ?? [],
          subheading: item.subheading,
          location: item.location,
          workMode: item.workMode,
          dateRange: item.dateRange,
          description: item.description,
          link: section.id === "projects" ? undefined : item.link,
          bullets: item.bullets ?? [],
        })),
      })),
    },
    coverLetter: {
      candidate: candidateForTemplate(data.coverLetter.candidate),
      targetRole: data.coverLetter.targetRole,
      targetCompany: data.coverLetter.targetCompany,
      date: data.coverLetter.date,
      greeting: data.coverLetter.salutation,
      recipient: data.coverLetter.recipient,
      subject: data.coverLetter.subject,
      paragraphs: data.coverLetter.bodyParagraphs,
      closing: data.coverLetter.closing,
      signature: data.coverLetter.signatureName,
    },
    theme: {
      ...data.theme,
      template,
      // The summary leads; the sections are already in the template's order.
      sectionOrder: ["summary", ...sections.map((section) => section.id ?? "")],
      hiddenSections: [],
    },
  };
}

function candidate(value: unknown, path: string, lenientGeneration = false): DocumentCandidate {
  if (!record(value)) throw new Error(`${path}.candidate must be an object.`);
  const email = required(value.email, `${path}.candidate.email`, lenientGeneration ? Number.POSITIVE_INFINITY : 320);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error(`${path}.candidate.email must be valid.`);
  }
  const linksRaw = value.links;
  if (
    linksRaw !== undefined
    && (!Array.isArray(linksRaw) || (!lenientGeneration && linksRaw.length > 20))
  ) {
    throw new Error(`${path}.candidate.links must contain at most 20 links.`);
  }
  const links = linksRaw?.map((link, index) => {
    if (!record(link)) throw new Error(`${path}.candidate.links[${index}] must be an object.`);
    return {
      label: optional(link.label, lenientGeneration ? Number.POSITIVE_INFINITY : 120),
      url: required(link.url, `${path}.candidate.links[${index}].url`, lenientGeneration ? Number.POSITIVE_INFINITY : 2048),
    };
  });
  return {
    fullName: required(value.fullName, `${path}.candidate.fullName`, lenientGeneration ? Number.POSITIVE_INFINITY : 300),
    email,
    phone: optional(value.phone, lenientGeneration ? Number.POSITIVE_INFINITY : 100),
    linkedinUrl: optional(value.linkedinUrl, lenientGeneration ? Number.POSITIVE_INFINITY : 2048),
    location: optional(value.location, lenientGeneration ? Number.POSITIVE_INFINITY : 500),
    headline: optional(value.headline, lenientGeneration ? Number.POSITIVE_INFINITY : 500),
    links,
  };
}

function parseBullets(value: unknown): DocumentBullet[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 50) {
    throw new Error("Resume bullets must contain no more than 50 entries.");
  }
  return value.map((bullet) => {
    if (typeof bullet === "string" && bullet.length <= 500) return bullet;
    if (record(bullet)) {
      return {
        name: required(bullet.name, "Resume skill name", 500),
        detail: optional(bullet.detail, 300),
      };
    }
    throw new Error("Resume bullets must be strings or skill objects with a name.");
  });
}

// Short skills for an entry: up to 3 shown next to a job title, up to 6 as a project's
// "Technologies:" line (resume-sections.ts decides which); anything else is ignored.
function parseFocus(value: unknown): string[] | undefined {
  const focus = (Array.isArray(value) ? value : typeof value === "string" ? value.split(/[,|]/) : [])
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim())
    .filter((entry) => entry && entry.length <= 60)
    .slice(0, 6);
  return focus.length ? focus : undefined;
}

function parseWorkMode(value: unknown): WorkMode | undefined {
  const mode = typeof value === "string" ? value.trim().toLowerCase().replace(/[\s-]/g, "") : "";
  if (mode === "remote") return "Remote";
  if (mode === "hybrid") return "Hybrid";
  if (mode === "onsite") return "Onsite";
  return undefined;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// "2025-04" -> "Apr 2025"; "2025" -> "2025"; "present" -> "Present".
function formatMonth(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const raw = value.trim();
  if (/^(present|current|now)$/i.test(raw)) return "Present";
  const month = /^(\d{4})-(\d{1,2})(?:-\d{1,2})?$/.exec(raw);
  if (month) {
    const index = Number(month[2]) - 1;
    return index >= 0 && index < 12 ? `${MONTHS[index]} ${month[1]}` : undefined;
  }
  return /^\d{4}$/.test(raw) ? raw : undefined;
}

/** Every template prints dates the same way: "Apr 2025 – Present", or one date alone. */
export function formatDateRange(startDate: unknown, endDate: unknown): string | undefined {
  const start = formatMonth(startDate);
  const end = formatMonth(endDate);
  if (start && end && start !== end) return `${start} – ${end}`;
  return start ?? end;
}

function parseRecipient(value: unknown, lenientGeneration = false): CoverLetterRecipient | undefined {
  if (value === undefined || value === null) return undefined;
  if (!record(value)) throw new Error("coverLetter.recipient must be an object.");
  const addressRaw = value.address;
  const address = Array.isArray(addressRaw)
    ? addressRaw.map((line) => required(line, "coverLetter.recipient.address", 300))
    : typeof addressRaw === "string"
      ? addressRaw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
      : undefined;
  if (!lenientGeneration && address && address.length > 10) {
    throw new Error("coverLetter.recipient.address must contain no more than 10 lines.");
  }
  return {
    name: optional(value.name, 300),
    title: optional(value.title, 300),
    company: optional(value.company, 500),
    address,
  };
}

function parseTheme(value: unknown): DocumentTheme | undefined {
  if (value === undefined || value === null) return undefined;
  if (!record(value)) throw new Error("theme must be an object.");
  const sectionOrder = stringList(value.sectionOrder, "theme.sectionOrder");
  const hiddenSections = stringList(value.hiddenSections, "theme.hiddenSections");
  const density = value.density;
  if (density !== undefined && !["auto", "normal", "compact"].includes(String(density))) {
    throw new Error("theme.density must be auto, normal, or compact.");
  }
  const paper = value.paper;
  const paperValue = paper === undefined ? undefined : String(paper).toLowerCase();
  if (paperValue !== undefined && !["a4", "letter"].includes(paperValue)) {
    throw new Error("theme.paper must be A4 or Letter.");
  }
  const direction = value.direction;
  if (direction !== undefined && !["ltr", "rtl", "auto"].includes(String(direction))) {
    throw new Error("theme.direction must be ltr, rtl, or auto.");
  }
  if (value.showPageNumbers !== undefined && typeof value.showPageNumbers !== "boolean") {
    throw new Error("theme.showPageNumbers must be a boolean.");
  }
  return {
    ...parseLayoutTheme(value),
    sectionOrder,
    hiddenSections,
    density: density as DocumentTheme["density"],
    paper: paperValue === undefined ? undefined : paperValue === "letter" ? "letter" : "A4",
    language: optional(value.language, 35),
    direction: direction as DocumentTheme["direction"],
    showPageNumbers: value.showPageNumbers as boolean | undefined,
    accentColor: optional(value.accentColor, 20),
    keywordColor: optional(value.keywordColor, 20),
  };
}

function stringList(value: unknown, path: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 40 || !value.every(
    (entry) => typeof entry === "string" && entry.length <= 120,
  )) {
    throw new Error(`${path} must contain no more than 40 short strings.`);
  }
  return value;
}

function candidateForTemplate(candidate: DocumentCandidate) {
  return {
    fullName: candidate.fullName,
    email: candidate.email,
    phone: candidate.phone,
    linkedinUrl: candidate.linkedinUrl,
    location: candidate.location,
    headline: candidate.headline,
    links: candidate.links?.filter((link) => link.label?.trim().toLowerCase() !== "portfolio"),
  };
}

function required(value: unknown, path: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    throw new Error(`${path} is required and must be ${max} characters or fewer.`);
  }
  return value.trim();
}

function optional(value: unknown, max: number): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || value.length > max) {
    throw new Error(`Optional text fields must be ${max} characters or fewer.`);
  }
  return value.trim() || undefined;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalize(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLocaleLowerCase("en");
}
