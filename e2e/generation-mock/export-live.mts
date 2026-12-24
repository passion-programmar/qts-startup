// READ-ONLY export of real jobs for the Generation test. It reads the live database through
// readonly-db.ts (anything but SELECT is refused before it is sent) and writes a JSON file the mock
// server (gen-e2e.mts, GEN_LIVE_DATA) serves the jobs from. The live database is never written.
//   node export-live.bundle.mjs list                         Managers and how many jobs are ready
//   node export-live.bundle.mjs export <managerId> <n> <out> the n oldest ready jobs, as Generation
//                                                            would take them, with what it would send
import fs from "node:fs";
import { and, asc, desc, eq, isNull, ne, sql } from "drizzle-orm";
import { db, refused } from "./readonly-db";
import { educations, experiences, jobs, profiles, settings, users } from "@/db/schema";
import { generationFree } from "@/server/generation/generation-hold";
import { effectiveJobDescription, hasEffectiveJobDescription } from "@/server/jobs/job-description";
import { djinniJobAllowed, hasEligibleExperienceCount, LINKEDIN_JOB_URL } from "@/server/work/work-eligibility";
import { getManagerGenerationSetup } from "@/server/generation/manager-prompt";
import { generationResumeLocation } from "@/server/generation/resume-contact-location";
import { normalizeJobUrl } from "@/server/jobs/job-values";
import { allManagersTemplateStylesKey } from "@/server/pdf/template-style-values";

function cleanExistingGenerationText(value: string): string {
  let text = String(value ?? "");
  for (let pass = 0; pass < 3; pass += 1) {
    const decoded = text.replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'");
    if (decoded === text) break;
    text = decoded;
  }
  return text.trim();
}

// The conditions of src/app/api/extension/generation/claim/route.ts, for one Manager.
const ready = (managerId: string, now: Date) => and(
  eq(jobs.managerId, managerId),
  ne(jobs.generationStatus, "completed"),
  generationFree(now),
  isNull(jobs.resumeLocalPath),
  hasEffectiveJobDescription(),
  hasEligibleExperienceCount(),
  djinniJobAllowed(),
  eq(users.parentUserId, managerId),
  eq(users.role, "account"),
  isNull(users.blockedAt),
);

async function list() {
  const now = new Date();
  const managers = await db.select({ id: users.id, name: users.displayName }).from(users)
    .where(and(eq(users.role, "manager"), isNull(users.blockedAt)));
  for (const manager of managers) {
    const [count] = await db.select({ n: sql<number>`count(*)::int` }).from(jobs)
      .innerJoin(profiles, eq(profiles.userId, jobs.candidateId))
      .innerJoin(users, eq(users.id, profiles.userId))
      .where(ready(manager.id, now));
    console.log(`${manager.id}  ${String(count?.n ?? 0).padStart(5)} ready  ${manager.name}`);
  }
}

async function exportJobs(managerId: string, limit: number, out: string) {
  const now = new Date();
  const [manager] = await db.select({ name: users.displayName }).from(users).where(and(eq(users.id, managerId), eq(users.role, "manager"))).limit(1);
  if (!manager) throw new Error("Manager not found.");
  const rows = await db.select({
    id: jobs.id, jobUrl: jobs.jobUrl, jobTitle: jobs.jobTitle, company: jobs.company, location: jobs.location,
    employmentType: jobs.employmentType, workplaceType: jobs.workplaceType, salary: jobs.salary,
    description: effectiveJobDescription(), generationPromptId: jobs.generationPromptId, createdAt: jobs.createdAt,
    candidateId: profiles.userId, firstName: profiles.firstName, lastName: profiles.lastName, email: profiles.candidateEmail,
    phone: profiles.phone, headline: profiles.headline, linkedinUrl: profiles.linkedinUrl, country: profiles.country,
    city: profiles.city, province: profiles.province, addressLine1: profiles.addressLine1, postalCode: profiles.postalCode,
  }).from(jobs)
    .innerJoin(profiles, eq(profiles.userId, jobs.candidateId))
    .innerJoin(users, eq(users.id, profiles.userId))
    .where(ready(managerId, now))
    // The claim's order, without a Chrome's own pinned jobs.
    .orderBy(sql`(${jobs.customKind} is not null or coalesce(${jobs.jobUrl}, '') ~* ${LINKEDIN_JOB_URL}) desc`, asc(jobs.createdAt), asc(jobs.id))
    .limit(limit);
  const [styles] = await db.select({ value: settings.value }).from(settings).where(eq(settings.key, allManagersTemplateStylesKey)).limit(1);
  const exported = [];
  for (const row of rows) {
    // As src/app/api/extension/generation/start/route.ts builds them.
    const [education, experience] = await Promise.all([
      db.select({ institution: educations.institution, degree: educations.degree, fieldOfStudy: educations.fieldOfStudy, startDate: educations.startDate, endDate: educations.endDate, isCurrent: educations.isCurrent, description: educations.description })
        .from(educations).where(eq(educations.profileUserId, row.candidateId))
        .orderBy(desc(educations.isCurrent), sql`coalesce(${educations.endDate}, ${educations.startDate}) desc nulls last`, sql`${educations.startDate} desc nulls last`, asc(educations.sortOrder)),
      db.select({ companyName: experiences.companyName, jobTitle: experiences.jobTitle, location: experiences.location, workMode: experiences.workMode, startDate: experiences.startDate, endDate: experiences.endDate, isCurrent: experiences.isCurrent, description: experiences.description })
        .from(experiences).where(eq(experiences.profileUserId, row.candidateId))
        .orderBy(desc(experiences.isCurrent), sql`coalesce(${experiences.endDate}, ${experiences.startDate}) desc nulls last`, sql`${experiences.startDate} desc nulls last`, asc(experiences.sortOrder)),
    ]);
    const fullName = [row.firstName, row.lastName].filter(Boolean).join(" ");
    const setup = await getManagerGenerationSetup(managerId, row.generationPromptId);
    exported.push({
      id: row.id,
      createdAt: row.createdAt,
      candidateName: fullName,
      candidateEmail: row.email ?? "",
      educationCount: education.length,
      normalizedJob: {
        jobId: row.id,
        jobUrl: normalizeJobUrl(row.jobUrl),
        jobTitle: cleanExistingGenerationText(row.jobTitle),
        company: cleanExistingGenerationText(row.company),
        location: cleanExistingGenerationText(row.location || ""),
        employmentType: cleanExistingGenerationText(row.employmentType || ""),
        workplaceType: cleanExistingGenerationText(row.workplaceType || ""),
        salary: cleanExistingGenerationText(row.salary || ""),
        jobDescription: row.description,
      },
      candidateProfile: {
        fullName, email: row.email, phone: row.phone, headline: row.headline, linkedinUrl: row.linkedinUrl,
        location: generationResumeLocation(row), resumeLocation: generationResumeLocation(row), education, experience,
      },
      promptTemplate: setup.promptTemplate,
      pdfTemplate: setup.pdfTemplate,
    });
  }
  fs.writeFileSync(out, JSON.stringify({ exportedAt: now.toISOString(), managerId, managerName: manager.name, styles: styles?.value ?? null, jobs: exported }, null, 2));
  console.log(`Exported ${exported.length} job(s) for ${manager.name} to ${out}`);
  for (const job of exported) console.log(`  ${job.id}  ${String(job.createdAt).slice(0, 19)}  ${job.candidateName} | ${job.normalizedJob.jobTitle.slice(0, 50)} @ ${job.normalizedJob.company.slice(0, 30)} [${job.pdfTemplate}]`);
}

const [mode, ...rest] = process.argv.slice(2);
try {
  if (mode === "list") await list();
  else if (mode === "export") await exportJobs(rest[0], Number(rest[1] || 10), rest[2]);
  else throw new Error("Use: list | export <managerId> <n> <out>");
} finally {
  if (refused.length) console.log(`READ-ONLY GUARD refused ${refused.length} statement(s).`);
}
