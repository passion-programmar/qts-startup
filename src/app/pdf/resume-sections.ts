import type { PdfTemplate } from "@/server/pdf/pdf-templates";

// One resume JSON serves every template. Its sections carry these fixed ids; each template
// decides the order of the ones it shows. The summary is not a section: it is resume.summary
// and always comes first. Career Highlights and Certifications are still recognised in older
// JSON, so "Key Achievements" is not read as Experience, but no template prints them.

export const resumeSectionIds = [
  "skills",
  "experience",
  "education",
  "projects",
  "career_highlights",
  "certifications",
] as const;
export type ResumeSectionId = (typeof resumeSectionIds)[number];

/** Generated JSON must fill these; the others may be empty. */
export const requiredResumeSectionIds: readonly ResumeSectionId[] = ["skills", "experience", "education", "projects"];

// Checked in this order, so "Project Experience" is a project and "Key Achievements" a highlight.
const sectionPatterns: [RegExp, ResumeSectionId | null][] = [
  [/\blanguages?\b|\bvolunteer/i, null],
  [/highlight|achievement|accomplishment/i, "career_highlights"],
  [/project/i, "projects"],
  [/education|academic|qualification|degree/i, "education"],
  [/certif|licen[cs]e/i, "certifications"],
  [/experience|employment|work history|career history/i, "experience"],
  [/skill|competenc|technolog|tool|expertise/i, "skills"],
];

/**
 * The fixed id of a section, read from its id or, failing that, its title. Null for sections
 * no template shows (Languages, Volunteering, anything unrecognised), which are dropped.
 */
export function resumeSectionId(id: string | undefined, title: string): ResumeSectionId | null {
  const exact = id?.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (exact && (resumeSectionIds as readonly string[]).includes(exact)) return exact as ResumeSectionId;
  for (const value of [id, title]) {
    if (!value) continue;
    for (const [pattern, sectionId] of sectionPatterns) {
      if (pattern.test(value)) return sectionId;
    }
  }
  return null;
}

// The order of the printed sections after the summary, the same in every template: Experience
// first, so a recruiter sees the latest job in the top half of page 1 (with Education or Skills
// first it was at the bottom of page 1 or on page 2 in 7 of the 13 templates), then Selected
// Projects, Skills, and Education last. Generation candidates always have work experience.
// Templates differ in their design (fonts, header, titles, colour), not in this order.
const experienceFirst = ["experience", "projects", "skills", "education"] as const;
// Template 14 keeps the order of the FlowCV résumé it copies: Education before Skills.
const educationBeforeSkills = ["experience", "projects", "education", "skills"] as const;
export const sectionOrders = [experienceFirst, educationBeforeSkills] as const;

export const templateSectionOrders: Record<PdfTemplate, readonly ResumeSectionId[]> = {
  startup: experienceFirst, // Retired (old Template 1)
  centered: experienceFirst, // Retired (old Template 4)
  corporate: experienceFirst, // Retired (old Template 5)
  ledger: experienceFirst, // QTS Template 3
  executive: experienceFirst, // QTS Template 5
  graphite: experienceFirst, // QTS Template 7
  minimal: experienceFirst, // QTS Template 1
  nordic: experienceFirst, // Retired (old Template 7)
  academic: experienceFirst, // QTS Template 6
  classic: experienceFirst, // QTS Template 2
  "qts-standard": experienceFirst, // Retired (old Template 13)
  creative: experienceFirst, // Retired (old Template 6)
  banded: experienceFirst, // QTS Template 4
  elegant: educationBeforeSkills, // QTS Template 8
  "modern-serif": educationBeforeSkills, // QTS Template 9
  professional: experienceFirst, // QTS Template 10
  swiss: experienceFirst, // QTS Template 12
  slate: experienceFirst, // QTS Template 11 (Experience and Projects left; Skills, Education right)
};

type PrintableItem = {
  focus?: string[];
  subheading?: string;
  location?: string;
  workMode?: string;
  dateRange?: string;
  bullets?: (string | { name: string; detail?: string })[];
};

// Every template prints these titles, whatever the JSON calls a section: ATS parsers find sections
// by short, standard headings ("Core Technical Skills" is missed by some).
export const resumeSectionTitles: Record<ResumeSectionId, string> = {
  skills: "Skills",
  experience: "Professional Experience",
  education: "Education",
  projects: "Selected Projects",
  career_highlights: "Career Highlights",
  certifications: "Certifications",
};

// A template that copies an original prints that original's own wording for a title.
const templateSectionTitles: Partial<Record<PdfTemplate, Partial<Record<ResumeSectionId, string>>>> = {
  professional: { experience: "Experience" }, // QTS Template 10, as Enhancv
  slate: { experience: "Experience", projects: "Projects" }, // QTS Template 11, as Enhancv
  swiss: { experience: "Experience", projects: "Projects" }, // QTS Template 12: one-line titles in its narrow left column
};

/**
 * The sections a template shows, in its order and with their standard titles, as every template
 * prints them. Sections it does not list are left out. Content rules shared by all templates:
 * - Projects show only their name, a "Technologies:" line (the entry's focus) and bullets.
 * - Education entries have no bullets.
 * - Skills are names only, without years or levels.
 * - Jobs print no focus skills (an ATS reads that line as the company); the data keeps up to 3.
 */
export function orderResumeSections<T extends { id?: string; title?: string; items: PrintableItem[] }>(
  sections: readonly T[],
  template: PdfTemplate,
): T[] {
  const order = templateSectionOrders[template] ?? templateSectionOrders["qts-standard"];
  return order.flatMap((sectionId) => sections
    .filter((section) => section.id === sectionId)
    .map((section) => ({
      ...section,
      title: templateSectionTitles[template]?.[sectionId] ?? resumeSectionTitles[sectionId],
      items: section.items.map((item) => printableItem(sectionId, item)),
    })));
}

/**
 * Whether an entry prints anything once the rules above apply, as render.js decides it: an
 * education entry made only of bullets, or a skills group without a skill, prints nothing.
 */
export function printsInSection(
  sectionId: ResumeSectionId,
  item: PrintableItem & { heading?: string; description?: string; link?: string },
): boolean {
  const printed = printableItem(sectionId, item);
  const bullets = (printed.bullets ?? []).some((bullet) => (typeof bullet === "string" ? bullet : bullet.name).trim());
  if (sectionId === "skills") return bullets;
  return Boolean(
    printed.heading?.trim()
    || printed.subheading?.trim()
    || printed.dateRange?.trim()
    || printed.description?.trim()
    || (sectionId !== "projects" && printed.link?.trim())
    || bullets,
  );
}

function printableItem<I extends PrintableItem>(sectionId: ResumeSectionId, item: I): I {
  switch (sectionId) {
    case "projects":
      return { ...item, subheading: undefined, location: undefined, workMode: undefined, dateRange: undefined };
    case "education":
      return { ...item, bullets: [], focus: undefined };
    case "skills":
      return { ...item, bullets: item.bullets?.map((bullet) => (typeof bullet === "string" ? bullet : bullet.name)) };
    default:
      return { ...item, focus: item.focus?.slice(0, 3) };
  }
}
