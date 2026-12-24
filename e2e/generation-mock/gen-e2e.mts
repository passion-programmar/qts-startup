/* eslint-disable */
// @ts-nocheck -- a test script run with tsx; it uses Chrome extension APIs inside page/worker callbacks.
// Generation end-to-end with MOCK data only: the real extension in a visible Chrome, a mock QTS server
// (in memory, no database) that runs the project's real server code for the JSON check, clean-up,
// print job and download paths, and a fake chatgpt.com (local HTTPS) that answers with generated JSON.
// Nothing reaches the live site, the live database or the real ChatGPT.
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";

const REPO = "C:/Users/King/Documents/@MSK/@bot/qts-startup";
const HERE = "C:/Users/King/Documents/@MSK/@bot/qts-startup/e2e/generation-mock";
const requireRepo = createRequire(`${REPO}/package.json`);

// The project's real server modules.
const { parsePdfPackage, resumeJsonVersion } = await import(`file:///${REPO}/src/app/pdf/document-data.ts`);
const { cleanGeneratedDocuments } = await import(`file:///${REPO}/src/server/generation/clean-documents.ts`);
const { generationJobIdIssue, generationOutputIssue } = await import(`file:///${REPO}/src/server/generation/generation-output-validation.ts`);
const { describeResumeShape } = await import(`file:///${REPO}/src/server/generation/response-shape.ts`);
const { generationResumeLocation } = await import(`file:///${REPO}/src/server/generation/resume-contact-location.ts`);
const { composeGenerationPrompt } = await import(`file:///${REPO}/src/server/generation/generation-prompt.ts`);
const { GENERATION_RESUME_JSON_VERSION } = await import(`file:///${REPO}/src/server/generation/generation-format.ts`);
const { generationDownloadPaths } = await import(`file:///${REPO}/src/server/generation/generation-artifacts.ts`);
const { generationDownloadFiles } = await import(`file:///${REPO}/src/server/generation/generation-documents.ts`);
const { chromePrintJob } = await import(`file:///${REPO}/src/server/pdf/chrome-print.ts`);
const { pdfTemplateValues, isPdfTemplate, defaultPdfTemplate } = await import(`file:///${REPO}/src/server/pdf/pdf-templates.ts`);
const { readTemplateStyles, withTemplateStyle } = await import(`file:///${REPO}/src/server/pdf/template-style-values.ts`);
const { normalizeJobUrl } = await import(`file:///${REPO}/src/server/jobs/job-values.ts`);

const QTS_PORT = 47201;
const GPT_PORT = 47443;
const QTS = `http://127.0.0.1:${QTS_PORT}`;
const MANAGER = { id: "00000000-0000-4000-8000-0000000000aa", displayName: "Test Manager" };
// GEN_REAL_CHATGPT=1: the real chatgpt.com (signed in once in the test profile, which is kept).
// Otherwise a fake ChatGPT page answers. QTS stays the in-memory mock either way.
const REAL = process.env.GEN_REAL_CHATGPT === "1";
const RUN_STAMP = new Date().toISOString().replace(/[:.]/g, "-");
// Each run downloads into its own test folder (Chrome's download folder for the test profile), never
// the real Downloads. The extension itself names the subfolder QTS_Resume inside it.
// About as long as a usual Downloads folder (C:\\Users\\<name>\\Downloads), so path lengths match real use.
// GEN_DOWNLOAD_ROOT: where the test Chrome downloads (its download folder), e.g. D:/QTS-Gen-Test.
const DOWNLOADS = path.join(process.env.GEN_DOWNLOAD_ROOT || "C:/Users/King/QTS-Gen-Test", `${RUN_STAMP.slice(5, 16).replace("T", "_")}${REAL ? "_real" : "_fake"}`);
const ONLY = process.env.GEN_ONLY ? process.env.GEN_ONLY.split(",") : null;

// ---------------------------------------------------------------- mock data
type Candidate = { id: string; firstName: string; lastName: string; email: string; phone: string; linkedinUrl: string; headline: string; city: string; country: string; };
const C = (n: number, c: Omit<Candidate, "id">): Candidate => ({ id: `00000000-0000-4000-8000-00000000c00${n}`, ...c });
const candidates: Record<string, Candidate> = {
  c1: C(1, { firstName: "Ana", lastName: "Popescu", email: "ana.popescu@example.test", phone: "+40 721 123 456", linkedinUrl: "https://linkedin.com/in/ana-popescu-test", headline: "Software Engineer", city: "Brașov", country: "Romania" }),
  c2: C(2, { firstName: "José María", lastName: "Núñez-García", email: "jose.nunez@example.test", phone: "+34 600 111 222", linkedinUrl: "https://www.linkedin.com/in/jose-nunez-test/", headline: "Backend Developer", city: "Málaga", country: "Spain" }),
  c3: C(3, { firstName: "Seán", lastName: "O'Brien", email: "sean.obrien@example.test", phone: "+353 85 123 4567", linkedinUrl: "https://linkedin.com/in/sean-obrien-test", headline: "Platform Engineer", city: "Dublin", country: "Ireland" }),
  c4: C(4, { firstName: "Wei", lastName: "Zhang 张伟", email: "wei.zhang@example.test", phone: "+86 138 0000 1111", linkedinUrl: "https://linkedin.com/in/wei-zhang-test", headline: "Frontend Engineer", city: "Shanghai", country: "China" }),
  c5: C(5, { firstName: "Jean-Luc", lastName: "Picard Jr.", email: "jl.picard@example.test", phone: "+33 6 12 34 56 78", linkedinUrl: "https://linkedin.com/in/jl-picard-test", headline: "Data Engineer", city: "Lyon", country: "France" }),
};
const experiences = [
  { companyName: "Northwind Systems", jobTitle: "Senior Engineer", location: "Remote", workMode: "remote", startDate: "2021-03-01", endDate: null, isCurrent: true, description: "Built APIs." },
  { companyName: "Contoso Ltd", jobTitle: "Software Engineer", location: "Remote", workMode: "remote", startDate: "2018-01-01", endDate: "2021-02-01", isCurrent: false, description: "Maintained services." },
  { companyName: "Fabrikam", jobTitle: "Junior Developer", location: "Onsite", workMode: "onsite", startDate: "2016-06-01", endDate: "2017-12-01", isCurrent: false, description: "Wrote tests." },
];
// Seán O'Brien (c3) has no education saved: Generation must still work for him.
const educationFor = (candidateKey: string) => (candidateKey === "c3" ? [] : education);
const education = [{ institution: "Example University", degree: "BSc", fieldOfStudy: "Computer Science", startDate: "2012-09-01", endDate: "2016-06-01", isCurrent: false, description: null }];

type Variant = "plain" | "rich" | "messy" | "minimal" | "long" | "cover";
type Job = { id: string; key: string; jobTitle: string; company: string; candidate: string; variant: Variant; status: string; leaseUntil: number; holder?: string; holderName?: string; doneBy?: string; live?: any; finalized?: unknown; fails: string[]; template: string };
const LONG_TITLE = "Senior Staff Principal Software Engineer, Distributed Systems Infrastructure and Platform Reliability (Backend, Golang, Kubernetes, AWS, GCP, Terraform, Observability, SRE) - Fully Remote within the EMEA region";
const LONG_COMPANY = "Globex International Holdings Corporation Worldwide Technology Services and Consulting Division for Europe, Middle East and Africa GmbH";
const jobSpecs: Array<[string, string, string, string, Variant]> = [
  ["j01", "Senior Software Engineer", "Acme Corp", "c1", "plain"],
  ["j02", "Ingeniero de Software Sénior", "Telefónica", "c2", "plain"],
  ["j03", 'C# / .NET Developer (Remote) | R&D: Team*', 'AT&T <Labs> "North"?', "c1", "plain"],
  ["j04", LONG_TITLE, LONG_COMPANY, "c1", "plain"],
  ["j05", "Sr. Backend Eng.", "Acme Inc.", "c3", "plain"],
  ["j06", "Frontend Engineer 🚀", "株式会社テスト", "c4", "plain"],
  ["j07", "100% Remote ~ Dev #1 [Contract]", "Foo & Bar, LLC", "c3", "plain"],
  ["j08", "Backend   Engineer\t(Python)\n", " .NET Corp ", "c5", "plain"],
  ["j09", "Data Engineer", "", "c2", "plain"],
  ["j10", "QA Engineer", "CON", "c4", "plain"],
  ["j11", "Full Stack Developer", "Wide Content Ltd", "c1", "rich"],
  ["j12", "Python Developer", "Formatting Co", "c5", "messy"],
  ["j13", "Site Reliability Engineer", "Minimal Labs", "c3", "minimal"],
  ["j14", "Senior Full Stack Engineer (React/Node.js) - Remote, EMEA", "Globex Corporation", "c2", "long"],
];
// GEN_COVER_CHARS=N: one job per PDF template, each with a cover letter of about N characters (5
// paragraphs), to find how long a letter still fits on one A4 page in every template.
const COVER_CHARS = Number(process.env.GEN_COVER_CHARS || 0);
// GEN_CHROMES=N: how many Chromes run Generation at once, each with its own profile, ChatGPT
// session and download folder (one job at a time in each, as the server allows).
const CHROMES = Math.min(Math.max(Number(process.env.GEN_CHROMES || 1), 1), 6);
if (COVER_CHARS) {
  jobSpecs.length = 0;
  pdfTemplateValues.forEach((template: string, index: number) => jobSpecs.push([`t${String(index + 1).padStart(2, "0")}`, `Software Engineer ${template}`, "Acme Corp", "c1", "cover" as Variant]));
}
// Each job keeps its own template (by its place in the full list), also when only some jobs run.
const jobs: Job[] = jobSpecs
  .map((spec, index) => [spec, index] as const)
  .filter(([[key]]) => !ONLY || ONLY.includes(key))
  .map(([[key, jobTitle, company, candidate, variant], index]) => ({
    id: `00000000-0000-4000-8000-0000000j${String(index + 1).padStart(4, "0")}`.replace("j", "a"),
    key, jobTitle, company, candidate, variant, status: "pending", leaseUntil: 0, fails: [],
    template: pdfTemplateValues[index % pdfTemplateValues.length],
  }));

// GEN_LIVE_DATA=<file>: real jobs exported READ-ONLY from the live database (export-live.mts). The mock
// server serves them with their real candidates, the Manager's prompt, template and styles; nothing
// is ever written back to the live database.
const LIVE = process.env.GEN_LIVE_DATA ? JSON.parse(fs.readFileSync(process.env.GEN_LIVE_DATA, "utf8")) : null;
if (LIVE) {
  jobs.length = 0;
  LIVE.jobs.forEach((live: any, index: number) => {
    const key = `L${String(index + 1).padStart(2, "0")}`;
    candidates[key] = { id: key, firstName: live.candidateName, lastName: "", email: live.candidateEmail, phone: "", linkedinUrl: "", headline: "", city: "", country: "" };
    jobs.push({ id: live.id, key, jobTitle: live.normalizedJob.jobTitle, company: live.normalizedJob.company, candidate: key, variant: "plain", status: "pending", leaseUntil: 0, fails: [], template: live.pdfTemplate, live });
  });
  console.log(`Live data: ${jobs.length} real job(s) of ${LIVE.managerName}, exported ${LIVE.exportedAt} (read-only)`);
}

type Run = { id: string; jobId: string; status: "pending" | "completed" | "delivered" | "failed"; createdAt: Date; jobTitle: string; company: string; jobDescription: string; responseJson?: any; pdfTemplate: string };
const runs = new Map<string, Run>();
const events: Array<Record<string, unknown>> = [];
const log = (entry: Record<string, unknown>) => { events.push({ at: new Date().toISOString(), ...entry }); if (process.env.GEN_TRACE || REAL) console.log(`[mock ${new Date().toLocaleTimeString()}]`, JSON.stringify(entry).slice(0, 300)); };

// Same text clean-up the start route does.
function cleanExistingGenerationText(value: string): string {
  let text = String(value ?? "");
  for (let pass = 0; pass < 3; pass += 1) {
    const decoded = text.replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'");
    if (decoded === text) break;
    text = decoded;
  }
  return text.trim();
}
const fullName = (c: Candidate) => [c.firstName, c.lastName].filter(Boolean).join(" ");

// ---------------------------------------------------------------- fake ChatGPT's answer
function buildAnswer(prompt: string): string {
  const id = /QTS_GENERATION_ID: ([0-9a-f-]{36})/i.exec(prompt)?.[1];
  const run = id ? runs.get(id) : undefined;
  if (!run) return "Sorry, I could not find the task.";
  const job = jobs.find((entry) => entry.id === run.jobId)!;
  const c = candidates[job.candidate];
  const location = generationResumeLocation(c);
  const name = fullName(c);
  const title = run.jobTitle;
  const company = run.company;
  const bullets = (n: number) => Array.from({ length: n }, (_, i) => `Delivered measurable result number ${i + 1} by improving reliability, latency and developer experience across several services.`);
  const resume: any = {
    targetCompany: company,
    applyJobTitle: title,
    name,
    title: c.headline,
    contact: { location, email: c.email, linkedin: c.linkedinUrl, phone: c.phone },
    summary: `Engineer with 8 years of experience building backend and platform systems for ${company || "growing teams"}.`,
    skills: [{ category: "Languages", items: "TypeScript, Python, Go" }, { category: "Cloud", items: "AWS, Kubernetes, Terraform" }],
    experience: experiences.map((e) => ({ company: e.companyName, location: e.location, role: e.jobTitle, dates: e.isCurrent ? "Mar 2021 – Present" : "Jan 2018 – Feb 2021", bullets: bullets(3) })),
    education: educationFor(job.candidate).length ? [{ institution: "Example University", location: "", degree: "BSc", field: "Computer Science", dates: "Sep 2012 – Jun 2016" }] : [],
  };
  const coverLetter: any = {
    candidate: { fullName: name, email: c.email, phone: c.phone, location, linkedinUrl: c.linkedinUrl },
    targetRole: title,
    targetCompany: company,
    recipient: { name: "", title: "Hiring Manager", company, address: [] },
    subject: `Application for ${title}`,
    salutation: "Dear Hiring Manager,",
    bodyParagraphs: [`I am applying for the ${title} role${company ? ` at ${company}` : ""}.`, "I bring strong engineering experience.", "Thank you for your time."],
    closing: "Kind regards,",
    signatureName: name,
  };
  if (job.variant === "rich") {
    resume.summary = "Builds **scalable** systems &amp; teams; loves <b>TypeScript</b> &lt;3 and “smart quotes” — plus émojis ✅.";
    resume.skills.push({ category: "Tools & Practices", items: "CI/CD, TDD, DDD & \"clean code\"" });
    resume.experience[0].bullets.push("Cut costs by 35% & latency by 50ms (p99) <i>in production</i>.");
  }
  if (job.variant === "minimal") {
    resume.education = [];
    resume.skills = [{ category: "Skills", items: "Linux" }];
    resume.experience = resume.experience.map((e: any) => ({ ...e, bullets: [] }));
  }
  if (job.variant === "long") {
    resume.summary = "Seasoned engineer. ".repeat(60);
    resume.experience = resume.experience.map((e: any) => ({ ...e, bullets: bullets(12) }));
    resume.skills = Array.from({ length: 10 }, (_, i) => ({ category: `Area ${i + 1}`, items: "Alpha, Beta, Gamma, Delta, Epsilon, Zeta, Eta, Theta" }));
    coverLetter.bodyParagraphs = Array.from({ length: 9 }, () => "This is a long paragraph about relevant experience. ".repeat(8));
  }
  if (job.variant === "cover") {
    const words = "I have built reliable backend services, led migrations to cloud infrastructure, mentored engineers and improved delivery across teams. ";
    const paragraphs = Number(process.env.GEN_COVER_PARAGRAPHS || 5);
    const per = Math.round(COVER_CHARS / paragraphs);
    coverLetter.bodyParagraphs = Array.from({ length: paragraphs }, () => words.repeat(Math.ceil(per / words.length)).slice(0, per).trim());
  }
  const json = JSON.stringify({ jobId: run.jobId, resume, coverLetter }, null, 2);
  if (job.variant === "messy") {
    // Prose, a fence, a trailing comma: the extension's reader has to cope.
    return `Here are your documents:\n\n\`\`\`json\n${json.replace(/\n  }\n}$/, "\n  },\n}")}\n\`\`\`\n\nLet me know if you need changes.`;
  }
  return json;
}

const CHATGPT_PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>ChatGPT</title>
<style>body{font-family:sans-serif;margin:0}main{padding:16px 16px 140px}article{border-bottom:1px solid #ddd;padding:8px}pre{white-space:pre-wrap;max-height:240px;overflow:auto;background:#f4f4f4;font-size:11px}
form{position:fixed;bottom:0;left:0;right:0;background:#fff;padding:12px;border-top:1px solid #ccc;display:flex;gap:8px}textarea{flex:1;height:70px}</style></head>
<body><div style="background:#ffe08a;padding:6px 12px;font-weight:bold">FAKE ChatGPT (local test page, not chatgpt.com)</div><main id="thread"></main>
<form data-type="unified-composer" onsubmit="return false"><textarea name="prompt" aria-label="Ask ChatGPT" placeholder="Ask ChatGPT"></textarea>
<button data-testid="send-button" aria-label="Send prompt" type="button" id="send">Send</button></form>
<script>
const ta = document.querySelector('textarea'); const thread = document.getElementById('thread');
async function send() {
  const text = ta.value; if (!text.trim()) return;
  ta.value = '';
  const u = document.createElement('article'); u.setAttribute('data-turn','user');
  const um = document.createElement('div'); um.setAttribute('data-message-author-role','user'); um.style.whiteSpace='pre-wrap'; um.style.maxHeight='80px'; um.style.overflow='hidden'; um.textContent = text; u.appendChild(um); thread.appendChild(u);
  const stop = document.createElement('button'); stop.setAttribute('data-testid','stop-button'); stop.setAttribute('aria-label','Stop streaming'); stop.textContent='Stop'; stop.type='button'; document.querySelector('form').appendChild(stop);
  const answer = await (await fetch('/answer', { method: 'POST', body: text })).text();
  await new Promise(r => setTimeout(r, 1500));
  const a = document.createElement('article'); a.setAttribute('data-turn','assistant');
  const am = document.createElement('div'); am.setAttribute('data-message-author-role','assistant'); am.setAttribute('data-message-complete','true');
  const md = document.createElement('div'); md.className = 'markdown';
  const pre = document.createElement('pre'); const code = document.createElement('code'); code.textContent = answer; pre.appendChild(code); md.appendChild(pre); am.appendChild(md); a.appendChild(am);
  const copy = document.createElement('button'); copy.setAttribute('data-testid','copy-turn-action-button'); copy.setAttribute('aria-label','Copy'); copy.textContent='Copy'; a.appendChild(copy);
  thread.appendChild(a); stop.remove(); window.scrollTo(0, document.body.scrollHeight);
}
document.getElementById('send').addEventListener('click', send);
ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
</script></body></html>`;

// ---------------------------------------------------------------- mock QTS server
const TEMPLATES = path.join(REPO, "public", "resume-templates");
const types: Record<string, string> = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png" };
// The project's starter Generation prompt (scripts/seed-prompts.ts); the output rules are added by the
// real composeGenerationPrompt, as on the live site.
const TEMPLATE = `You are a professional resume and cover-letter writing assistant.

Write a truthful, tailored resume and cover letter using the candidate and job information supplied automatically by the application. Optimize for relevant ATS keywords without inventing candidate qualifications.

Rules:
- Do not invent employers, qualifications, dates, skills, achievements, or other facts.
- Use only facts supported by the supplied candidate information.
- Emphasize the most relevant experience and skills for the target job.
- Use clear, concise, professional language and preserve accurate dates and titles.
- If information is missing, omit it rather than guessing.
- Return only the requested document content and follow the output format requested by the application.
`;
// Every reply ChatGPT gave, kept for inspection (raw text and the JSON the extension read from it).
function keepResponse(jobKey: string | undefined, kind: string, value: unknown) {
  const dir = path.join(DOWNLOADS, "_chatgpt-replies");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${jobKey ?? "unknown"}_${Date.now()}_${kind}.${typeof value === "string" ? "txt" : "json"}`);
  fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value, null, 2));
}

function finalizePathCheck(value: unknown, expectedPath: string): string | null {
  // Copied verbatim from src/app/api/extension/generation/finalize/route.ts (validateDownloadedPdfPath).
  if (typeof value !== "string" || value.length > 500 || value.includes("\\")) return null;
  const parts = value.split("/");
  if (!value.startsWith("QTS_Resume/") || parts.some((part) => !part || part === "." || part === ".." || /[\u0000-\u001f]/.test(part))) return null;
  const expectedParts = expectedPath.split("/");
  const folder = expectedParts.slice(0, -1).join("/");
  if (parts.slice(0, -1).join("/") !== folder) return null;
  const expectedFilename = expectedParts.at(-1)!;
  const extensionIndex = expectedFilename.lastIndexOf(".");
  const stem = expectedFilename.slice(0, extensionIndex);
  const extension = expectedFilename.slice(extensionIndex);
  const actualFilename = parts.at(-1)!;
  const esc = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return actualFilename === expectedFilename || new RegExp(`^${esc(stem)} \\(\\d+\\)${esc(extension)}$`, "i").test(actualFilename) ? value : null;
}

function runDocuments(run: Run) {
  const job = jobs.find((entry) => entry.id === run.jobId)!;
  const parsedData = parsePdfPackage(JSON.stringify(run.responseJson), { lenientGeneration: true });
  const template = isPdfTemplate(run.pdfTemplate) ? run.pdfTemplate : defaultPdfTemplate;
  const data = withTemplateStyle(parsedData, readTemplateStyles(LIVE ? LIVE.styles : null), template);
  const paths = generationDownloadPaths({ managerName: LIVE ? LIVE.managerName : MANAGER.displayName, candidateName: fullName(candidates[job.candidate]) || "Candidate", jobTitle: run.jobTitle, company: run.company, createdAt: run.createdAt });
  return { data, template, paths, jobDescription: run.jobDescription };
}

// who: the Chrome that sent the request (x-qts-browser-key and -name), as the real server reads it.
async function handleApi(method: string, url: URL, data: any, who: { key: string; name: string } = { key: "", name: "" }): Promise<[number, any] | [number, any, Record<string, string>]> {
  const p = url.pathname;
  // GEN_CHATGPT_URL: the Manager's ChatGPT address (e.g. a project), as set on the Settings page.
  if (p === "/api/extension/features/me") return [200, { success: true, features: { chatGptUrl: process.env.GEN_CHATGPT_URL || "", canUseApply: false } }];
  if (p === "/api/extension/browsers/heartbeat") return [200, { success: true, generationStopVersion: 0, applyStopVersion: 0, minWorkExtensionVersion: "1.0.0" }];
  if (p === "/api/extension/generation/claim") {
    // Like claim/route.ts: 2 held jobs per Chrome for an extension that runs several (2026-12-20).
    const parallelLimit = data.parallel === true ? 2 : 1;
    const excluded = new Set<string>(Array.isArray(data.excludedJobIds) ? data.excludedJobIds : []);
    const held = jobs.filter((j) => j.leaseUntil > Date.now() && j.status !== "completed" && j.holder === who.key).length;
    if (held >= parallelLimit) return [200, { success: true, job: null, processing: true, parallelLimit }];
    const job = jobs.find((j) => j.status !== "completed" && j.leaseUntil <= Date.now() && !excluded.has(j.id) && j.fails.length === 0);
    if (!job) return [200, { success: true, job: null, parallelLimit }];
    job.leaseUntil = Date.now() + 5 * 60_000;
    job.holder = who.key; job.holderName = who.name;
    log({ event: "claim", job: job.key, chrome: who.name });
    const c = candidates[job.candidate];
    return [200, { success: true, parallelLimit, job: { id: job.id, jobUrl: `https://jobs.example.test/${job.key}`, jobTitle: job.jobTitle, company: job.company, location: "Remote", employmentType: "", workplaceType: "", salary: "", description: job.live ? job.live.normalizedJob.jobDescription : `Mock job description for ${job.key}.`, candidateName: fullName(c), ...(job.live ? { jobUrl: job.live.normalizedJob.jobUrl, location: job.live.normalizedJob.location, employmentType: job.live.normalizedJob.employmentType, workplaceType: job.live.normalizedJob.workplaceType, salary: job.live.normalizedJob.salary } : {}) } }];
  }
  if (p === "/api/extension/generation/heartbeat") {
    const job = jobs.find((j) => j.id === data.jobId);
    if (!job || job.status === "completed" || job.leaseUntil <= Date.now() || job.holder !== who.key) return [409, { success: false, message: "The queued job is no longer processing." }];
    job.leaseUntil = Date.now() + 5 * 60_000;
    return [200, { success: true, generationStatus: "processing" }];
  }
  if (p === "/api/extension/generation/status") {
    const job = jobs.find((j) => j.id === url.searchParams.get("jobId"));
    const status = !job ? "" : job.status === "completed" ? "completed" : job.leaseUntil > Date.now() ? "processing" : job.fails.length ? "failed" : "ready";
    return [200, { success: true, generationStatus: status }];
  }
  if (p === "/api/extension/generation/start") {
    // Like start/route.ts: only the Chrome that holds the job starts it.
    const job = jobs.find((j) => j.id === data.jobId && j.leaseUntil > Date.now() && j.holder === who.key);
    if (!job) { log({ event: "start-refused", jobId: data.jobId, chrome: who.name }); return [409, { success: false, message: "This job is no longer available for Generation." }]; }
    log({ event: "start-by", job: job.key, chrome: who.name });
    const c = candidates[job.candidate];
    const normalizedJob = job.live ? job.live.normalizedJob : {
      jobId: job.id,
      jobUrl: normalizeJobUrl(`https://jobs.example.test/${job.key}`),
      jobTitle: cleanExistingGenerationText(job.jobTitle), company: cleanExistingGenerationText(job.company),
      location: "Remote", employmentType: "", workplaceType: "", salary: "", jobDescription: `Mock job description for ${job.key}.`,
    };
    const candidateProfile = job.live ? job.live.candidateProfile : { fullName: fullName(c), email: c.email, phone: c.phone, headline: c.headline, linkedinUrl: c.linkedinUrl, location: generationResumeLocation(c), resumeLocation: generationResumeLocation(c), education: educationFor(job.candidate), experience: experiences };
    const run: Run = { id: randomUUID(), jobId: job.id, status: "pending", createdAt: new Date(), jobTitle: normalizedJob.jobTitle, company: normalizedJob.company, jobDescription: normalizedJob.jobDescription, pdfTemplate: job.template };
    for (const [id, old] of runs) if (old.jobId === job.id && (old.status === "pending" || old.status === "completed")) runs.delete(id);
    runs.set(run.id, run);
    log({ event: "start", job: job.key, generationId: run.id, template: job.template });
    return [200, { success: true, generationId: run.id, prompt: composeGenerationPrompt(job.live ? job.live.promptTemplate : TEMPLATE, normalizedJob, candidateProfile), resumeJsonVersion: GENERATION_RESUME_JSON_VERSION }];
  }
  if (p === "/api/extension/generation/complete") {
    // The logic of src/app/api/extension/generation/complete/route.ts, with the run kept in memory.
    const run = runs.get(String(data.generationId || ""));
    const job = run && jobs.find((j) => j.id === run.jobId);
    if (data.responseText) keepResponse(job?.key, "reply-text", String(data.responseText));
    if (data.responseJson) keepResponse(job?.key, "reply-json", data.responseJson);
    let responseJson = data.responseJson && typeof data.responseJson === "object" ? data.responseJson : null;
    if (responseJson?.resume && typeof responseJson.resume === "object") {
      const resume = { ...responseJson.resume };
      const keys = ["targetCompany", "applyJobTitle", "name", "title", "contact", "summary", "skills", "experience", "education"];
      if (keys.every((k) => k in resume) && "sections" in resume) { delete resume.sections; responseJson = { ...responseJson, resume }; }
    }
    let parsedPackage: any = null;
    if (responseJson) {
      try {
        if (resumeJsonVersion(responseJson.resume) !== 2) throw new Error("New Generation runs must use the V2 résumé JSON structure.");
        parsedPackage = parsePdfPackage(JSON.stringify(responseJson), { lenientGeneration: true });
      } catch (error) {
        if (!data.failureReason) {
          const message = `The document JSON is invalid: ${(error as Error).message} ${describeResumeShape(responseJson)}`;
          log({ event: "complete-422", job: job?.key, message });
          return [422, { success: false, unusable: true, correctionRequired: true, message }];
        }
      }
    }
    const completed = Boolean(data.responseText && parsedPackage);
    if (!run || run.status !== "pending") return [404, { success: false, message: "This Generation run was not found or was already completed." }];
    if (!completed) {
      log({ event: "complete-failed", job: job?.key, reason: data.failureReason });
      runs.delete(run.id);
      return [200, { success: true, generationId: run.id, status: "failed" }];
    }
    const c = candidates[job!.candidate];
    const facts = { candidate: { email: c.email } };
    const issue = generationJobIdIssue(responseJson, String(data.responseText || ""), run.jobId)
      ?? generationOutputIssue(parsedPackage, facts);
    if (issue) { log({ event: "complete-422", job: job!.key, message: issue }); return [422, { success: false, unusable: true, correctionRequired: true, message: issue }]; }
    let saved = responseJson;
    try {
      const cleaned = cleanGeneratedDocuments(responseJson, { company: run.company, jobTitle: run.jobTitle, candidateName: parsedPackage.resume.candidate.fullName });
      const cleanedPackage = parsePdfPackage(JSON.stringify(cleaned), { lenientGeneration: true });
      const cleanedIssue = generationOutputIssue(cleanedPackage, facts);
      if (resumeJsonVersion((cleaned as any)?.resume) !== 2 || cleanedIssue) throw new Error(cleanedIssue ?? "Clean-up changed the résumé away from V2 JSON.");
      saved = cleaned;
    } catch (error) { log({ event: "cleanup-skipped", job: job!.key, message: (error as Error).message }); }
    run.status = "completed"; run.responseJson = saved;
    log({ event: "complete", job: job!.key });
    return [200, { success: true, generationId: run.id, status: "completed", parsed: true }];
  }
  if (p === "/api/extension/generation/artifacts") {
    const run = runs.get(url.searchParams.get("generationId") || "");
    if (url.searchParams.get("print") !== "chrome") {
      log({ event: "server-print-fallback", job: run && jobs.find((j) => j.id === run.jobId)?.key });
      return [307, null, { Location: `/api/pdf/print?for=generation&generationId=${run?.id}` }];
    }
    if (!run || run.status !== "completed") return [404, { success: false, message: "The completed document package was not found." }];
    try {
      const docs = runDocuments(run);
      const files = generationDownloadFiles(docs as any, null);
      log({ event: "artifacts", job: jobs.find((j) => j.id === run.jobId)?.key, paths: files.map((f: any) => f.downloadPath) });
      return [200, { success: true, print: chromePrintJob(docs.data, docs.template), files }];
    } catch (error) {
      log({ event: "artifacts-500", job: jobs.find((j) => j.id === run.jobId)?.key, message: (error as Error).stack });
      return [500, { success: false, message: "QTS could not prepare the three download files." }];
    }
  }
  if (p === "/api/pdf/print") {
    // The live server would print with its own Chromium here; the mock reports that Chrome printing failed.
    return [500, { success: false, message: "MOCK: Chrome printing failed, so the server print fallback was used." }];
  }
  if (p === "/api/extension/generation/finalize") {
    const run = runs.get(String(data.generationId || ""));
    const job = jobs.find((j) => j.id === data.jobId);
    if (!run || !job || run.status !== "completed") return [404, { success: false, message: "The completed document package was not found for this job." }];
    const docs = runDocuments(run);
    const resume = finalizePathCheck(data.downloadedPdfPaths?.resume, docs.paths.resume);
    const cover = finalizePathCheck(data.downloadedPdfPaths?.coverLetter, docs.paths.coverLetter);
    if (!resume || !cover) {
      log({ event: "finalize-400", job: job.key, reported: data.downloadedPdfPaths, expected: docs.paths });
      return [400, { success: false, message: "Chrome did not report the expected completed PDF files." }];
    }
    job.status = "completed"; job.leaseUntil = 0; job.finalized = { resume, cover }; run.status = "delivered"; job.doneBy = who.name;
    log({ event: "finalize", job: job.key, resume, cover });
    return [200, { success: true, jobId: job.id, generationId: run.id }];
  }
  if (p === "/api/extension/generation/fail" || p === "/api/extension/generation/release" || p === "/api/extension/generation/cancel") {
    const job = jobs.find((j) => j.id === data.jobId);
    if (job) {
      job.leaseUntil = 0;
      if (p.endsWith("/fail") && !data.cancelled) job.fails.push(String(data.reason || ""));
    }
    log({ event: p.split("/").pop(), job: job?.key, reason: data.reason, cancelled: data.cancelled });
    return [200, { success: true }];
  }
  if (p.endsWith("/claim")) return [200, { success: true, job: null, application: null }];
  return [200, { success: true, features: {}, rules: [], exclusions: [], items: [] }];
}

const qtsServer = http.createServer((req, res) => {
  let body = "";
  const netLog = process.env.GEN_NET === "1" && req.url?.includes("/complete");
  const at = () => new Date().toISOString().slice(11, 23);
  if (netLog) console.log(`[srv ${at()}] headers in: ${req.method} ${req.url} content-length=${req.headers["content-length"]} te=${req.headers["transfer-encoding"]} expect=${req.headers.expect} port=${req.socket.remotePort}`);
  req.on("data", (chunk) => { body += chunk; if (netLog) console.log(`[srv ${at()}] body chunk ${chunk.length} (total ${body.length})`); });
  req.on("aborted", () => { if (netLog) console.log(`[srv ${at()}] request aborted`); });
  req.on("end", async () => {
    if (netLog) console.log(`[srv ${at()}] body end ${body.length}`);
    const url = new URL(req.url || "/", QTS);
    if (url.pathname.startsWith("/resume-templates/")) {
      const file = path.join(TEMPLATES, decodeURIComponent(url.pathname.slice("/resume-templates/".length)));
      if (!file.startsWith(TEMPLATES) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { log({ event: "template-404", path: url.pathname }); res.writeHead(404).end(); return; }
      res.writeHead(200, { "content-type": types[path.extname(file)] || "application/octet-stream" }).end(fs.readFileSync(file));
      return;
    }
    if (!url.pathname.startsWith("/api/")) { res.writeHead(404).end(); return; }
    const data = (() => { try { return JSON.parse(body || "{}"); } catch { return {}; } })();
    try {
      const who = { key: String(req.headers["x-qts-browser-key"] || ""), name: (() => { try { return decodeURIComponent(String(req.headers["x-qts-browser-name"] || "")); } catch { return ""; } })() };
      const [status, payload, headers] = await handleApi(req.method || "GET", url, data, who) as [number, any, Record<string, string>?];
      // GEN_HANG_COMPLETE=1: the first saved answer is kept but never answered, as when a request is
      // lost on the way back; the extension must give up, send it again and go on.
      if (process.env.GEN_HANG_COMPLETE === "1" && url.pathname.endsWith("/generation/complete") && status === 200 && !(globalThis as any).__hungOnce) {
        (globalThis as any).__hungOnce = true;
        log({ event: "complete-held-without-answer" });
        return;
      }
      res.writeHead(status, { "Content-Type": "application/json", ...(headers || {}) });
      res.end(payload == null ? "" : JSON.stringify(payload));
    } catch (error) {
      log({ event: "server-error", path: url.pathname, message: (error as Error).stack });
      res.writeHead(500, { "Content-Type": "application/json" }).end(JSON.stringify({ success: false, message: "mock server error" }));
    }
  });
});

const gptServer = https.createServer({ key: fs.readFileSync(path.join(HERE, "key.pem")), cert: fs.readFileSync(path.join(HERE, "cert.pem")) }, (req, res) => {
  let body = "";
  req.on("data", (chunk) => { body += chunk; });
  req.on("end", () => {
    if (req.method === "POST" && req.url === "/answer") { res.writeHead(200, { "content-type": "text/plain; charset=utf-8" }).end(buildAnswer(body)); return; }
    if (req.url?.startsWith("/favicon")) { res.writeHead(404).end(); return; }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(CHATGPT_PAGE);
  });
});

// ---------------------------------------------------------------- Chrome
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// One Chrome running Generation: its own profile (so its own ChatGPT session and extension identity),
// its own download folder, the extension signed in to the mock server, and its worker's logs tagged.
type Lab = { index: number; name: string; browser: any; worker: any; control: any; downloads: string; chatViews: Map<string, unknown>; lastState: string; lastStateChange: number; stallDumped: boolean };
async function launchChrome(index: number): Promise<Lab> {
  const name = `Mock Chrome ${index + 1}`;
  const tag = CHROMES > 1 ? `[chrome ${index + 1}] ` : "";
  const downloads = CHROMES > 1 ? path.join(DOWNLOADS, `chrome-${index + 1}`) : DOWNLOADS;
  fs.mkdirSync(downloads, { recursive: true });
  // The real-ChatGPT profile is kept between runs so the ChatGPT sign-in stays; the fake one is fresh.
  const base = REAL ? "chrome-profile-real" : "chrome-profile";
  const profile = path.join(HERE, index ? `${base}-${index + 1}` : base);
  if (!REAL) fs.rmSync(profile, { recursive: true, force: true });
  // The real profile keeps ChatGPT's cookies between runs, but must not keep the extension's own
  // storage: a stopped run's Generation would resume by itself on launch, with old retry timers for
  // the same mock job ids (this stalled a run). Its extension storage is wiped; cookies stay.
  if (REAL) {
    for (const dir of ["Local Extension Settings", "Extension State", "Service Worker", "Sync Extension Settings"]) {
      fs.rmSync(path.join(profile, "Default", dir), { recursive: true, force: true });
    }
    const idb = path.join(profile, "Default", "IndexedDB");
    if (fs.existsSync(idb)) for (const d of fs.readdirSync(idb)) if (d.startsWith("chrome-extension_")) fs.rmSync(path.join(idb, d), { recursive: true, force: true });
  }
  fs.mkdirSync(path.join(profile, "Default"), { recursive: true });
  const prefsFile = path.join(profile, "Default", "Preferences");
  const prefs = (() => { try { return JSON.parse(fs.readFileSync(prefsFile, "utf8")); } catch { return {}; } })();
  prefs.download = { ...(prefs.download || {}), default_directory: downloads.replaceAll("/", "\\"), prompt_for_download: false, directory_upgrade: true };
  prefs.savefile = { ...(prefs.savefile || {}), default_directory: downloads.replaceAll("/", "\\") };
  fs.writeFileSync(prefsFile, JSON.stringify(prefs));

  const puppeteer = requireRepo("puppeteer-core");
  const browser = await puppeteer.launch({
    executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
    headless: process.env.GEN_HEADLESS === "1", pipe: true, protocolTimeout: 600000, defaultViewport: null, userDataDir: profile,
    enableExtensions: [path.join(REPO, "extension")],
    args: ["--no-first-run", "--window-size=1200,900", `--window-position=${40 + index * 120},${20 + index * 60}`, ...(REAL ? [] : [`--host-resolver-rules=MAP chatgpt.com 127.0.0.1:${GPT_PORT}, MAP www.chatgpt.com 127.0.0.1:${GPT_PORT}`, "--ignore-certificate-errors"])],
    // Real ChatGPT is less likely to show its browser check without the automation banner/flag.
    ...(REAL ? { ignoreDefaultArgs: ["--enable-automation"] } : {}),
  });
  if (REAL) {
    // A ChatGPT page that can take a prompt (signed in, or the free page without an account).
    const chat = await browser.newPage();
    await chat.goto("https://chatgpt.com/", { waitUntil: "domcontentloaded" }).catch(() => {});
    const ready = () => chat.evaluate(() => Boolean(document.querySelector('#prompt-textarea, textarea[name="prompt"], div[contenteditable="true"][role="textbox"]'))).catch(() => false);
    const until = Date.now() + 2 * 60_000;
    while (!(await ready())) {
      if (Date.now() > until) throw new Error(`${name}: ChatGPT did not show its prompt box within 2 minutes.`);
      await sleep(3000);
    }
    console.log(`${tag}ChatGPT is ready.`);
    await chat.close().catch(() => {});
  }
  const target = await browser.waitForTarget((t: any) => t.type() === "service_worker" && t.url().includes("service-worker.js"), { timeout: 30000 });
  const extensionId = new URL(target.url()).host;
  const worker = await target.worker();
  // The service worker's requests to the mock QTS server, as Chrome's network layer sees them
  // (observed from outside, so the extension's own timing is unchanged).
  if (process.env.GEN_NET === "1") {
    const cdp = (worker as any).client;
    const seen = new Map<string, string>();
    const at = () => new Date().toISOString().slice(11, 23);
    cdp.on("Network.requestWillBeSent", (e: any) => { if (e.request.url.includes("/api/")) { seen.set(e.requestId, `${e.request.method} ${new URL(e.request.url).pathname}`); console.log(`${tag}[net ${at()}] -> ${seen.get(e.requestId)}`); } });
    cdp.on("Network.responseReceived", (e: any) => { if (seen.has(e.requestId)) console.log(`${tag}[net ${at()}] <- ${e.response.status} ${seen.get(e.requestId)}`); });
    cdp.on("Network.loadingFailed", (e: any) => { if (seen.has(e.requestId)) console.log(`${tag}[net ${at()}] !! ${e.errorText} ${seen.get(e.requestId)}`); });
    await cdp.send("Network.enable").catch((e: Error) => console.log("Network.enable failed: " + e.message));
  }
  // The red bar (QTS gave up on something, e.g. the message box after 30 s, then reloads): one "photo"
  // of that ChatGPT page the moment it turns red, to see what QTS missed. Test harness only.
  const redTimer = setInterval(async () => {
    for (const page of await browser.pages().catch(() => [])) {
      if (!page.url().includes("chatgpt.com")) continue;
      const photo = await page.evaluate(() => {
        const card = document.getElementById("qts-generation-steps")?.shadowRoot?.querySelector(".card") as HTMLElement | null;
        if (!card || card.style.getPropertyValue("--a") !== "#ef4444" || (window as any).__qtsRedPhoto) return null;
        (window as any).__qtsRedPhoto = true;
        const box = (el: Element) => {
          const style = getComputedStyle(el); const rect = el.getBoundingClientRect();
          return { tag: el.tagName.toLowerCase(), id: el.id || undefined, name: el.getAttribute("name") || undefined, role: el.getAttribute("role") || undefined,
            label: el.getAttribute("aria-label") || undefined, placeholder: el.getAttribute("placeholder") || el.querySelector("[data-placeholder]")?.getAttribute("data-placeholder") || undefined,
            editable: el.getAttribute("contenteditable") ?? undefined, size: `${Math.round(rect.width)}x${Math.round(rect.height)}`, shown: `${style.display}/${style.visibility}/${style.opacity}`,
            form: el.closest("form") ? (el.closest("form")!.getAttribute("data-type") || "form") : undefined, classes: String((el as HTMLElement).className || "").slice(0, 80) || undefined };
        };
        return { time: card.querySelector(".time")?.textContent, url: location.href, readyState: document.readyState, visibility: document.visibilityState, focused: document.hasFocus(),
          textLength: document.body.innerText.length, boxes: [...document.querySelectorAll("textarea, [contenteditable]")].slice(0, 12).map(box) };
      }).catch(() => null);
      if (!photo) continue;
      console.log(`${tag}!!! RED BAR ${new Date().toLocaleTimeString()} ${JSON.stringify(photo)}`);
      const file = path.join(DOWNLOADS, "_chatgpt-replies", `red-${name.replace(/\W+/g, "-")}-${Date.now()}.json`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(photo, null, 2));
    }
  }, 300);
  // Every 2 s, what each ChatGPT tab shows (kept in memory). When a job fails on ChatGPT's side, the
  // last views go to a file, to see what the extension was reading.
  const chatViews = new Map<string, unknown>();
  const chatViewTimer = setInterval(async () => {
    for (const page of await browser.pages().catch(() => [])) {
      if (!page.url().includes("chatgpt.com")) continue;
      const view = await page.evaluate(() => {
        const last = [...document.querySelectorAll('[data-message-author-role="assistant"]')].pop() as HTMLElement | undefined;
        return {
          at: new Date().toISOString(), url: location.href, visibility: document.visibilityState, hasFocus: document.hasFocus(),
          assistantCount: document.querySelectorAll('[data-message-author-role="assistant"]').length,
          lastAssistantText: last?.innerText.slice(0, 600) ?? null,
          lastAssistantHtml: last?.outerHTML.slice(0, 3000) ?? null,
          stopButton: Boolean(document.querySelector('[data-testid="stop-button"]')),
          userCount: document.querySelectorAll('[data-message-author-role="user"]').length,
          stopLike: [...document.querySelectorAll('button')].filter((b) => /\bstop\b/i.test(`${b.getAttribute('aria-label') || ''} ${b.getAttribute('data-testid') || ''}`)).map((b) => { const r = b.getBoundingClientRect(); return `${b.getAttribute('aria-label') || ''}|${b.getAttribute('data-testid') || ''}|${Math.round(r.width)}x${Math.round(r.height)}`; }),
          markers: [...new Set((document.body.innerText.match(/QTS_GENERATION_ID: [0-9a-f]{8}/g) || []))],
          composerText: (document.querySelector('#prompt-textarea') as HTMLElement | null)?.innerText.slice(0, 60) ?? null,
          bodyTail: document.body.innerText.slice(-1500),
        };
      }).catch((e: Error) => ({ error: e.message }));
      const id = String((page.target() as any)._targetId ?? page.url());
      chatViews.set(id, view);
      // GEN_TRACE: one short line per ChatGPT tab every 2 s (url, messages, Stop button, focus).
      if (process.env.GEN_TRACE) {
        const v = view as any;
        console.log(`${tag}[tab ${id.slice(0, 6)} ${new Date().toLocaleTimeString()}] ${v.error || `${v.url.replace("https://chatgpt.com", "")} user=${v.userCount} ai=${v.assistantCount} stop=${v.stopButton} ${v.visibility}${v.hasFocus ? "+focus" : ""} markers=${v.markers.join(",")} stopLike=${JSON.stringify(v.stopLike)} box=${JSON.stringify(v.composerText)}`}`);
      }
    }
  }, 2000);
  chatViewTimer.unref();
  redTimer.unref();
  // The service worker's own warnings and errors, and any stop or restart of it, go to the log.
  worker.on("console", (msg: any) => {
    const text = msg.text();
    if (["warn", "error", "warning"].includes(msg.type())) console.log(`${tag}[sw ${msg.type()} ${new Date().toLocaleTimeString()}] ${text.slice(0, 1500)}`);
    if (/ChatGPT showed an error|ChatGPT gave an empty answer|Queued job failed/.test(text)) {
      const file = path.join(DOWNLOADS, "_chatgpt-replies", `chat-error-chrome${index + 1}-${Date.now()}.json`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ error: text, views: [...chatViews.values()] }, null, 2));
      console.log(`${tag}!!! ChatGPT error; the last view of each ChatGPT tab is in ${file}`);
    }
  });
  browser.on("targetdestroyed", (t: any) => { if (t.type() === "service_worker") console.log(`${tag}!!! [${new Date().toLocaleTimeString()}] the extension service worker stopped`); });
  browser.on("targetcreated", (t: any) => { if (t.type() === "service_worker" && t !== target) console.log(`${tag}!!! [${new Date().toLocaleTimeString()}] a new extension service worker started`); });
  for (let i = 0; i < 60; i += 1) { if (await worker.evaluate(() => Boolean((self as any).__qtsAutoApply)).catch(() => false)) break; await sleep(500); }
  // GEN_FIND_FOLDER=1: no résumé folder saved, so Generation finds QTS_Resume by itself (resume-folder.js).
  await worker.evaluate(async (base: string, folder: string, browserName: string, find: boolean) => {
    await chrome.storage.local.set({ qtsServerUrl: base, authToken: "mock-token", authExpiresAt: Date.now() + 6 * 3600_000, qtsSessionUser: { id: "00000000-0000-4000-8000-0000000000aa", role: "manager", displayName: "Test Manager" }, qtsBrowserName: browserName, qtsGetJdOn: false });
    const s = self as any;
    await s.__qtsScannerDocumentStore.putSetting(s.__qtsApplyLocalPdfs.SETTING_KEY, null);
    await s.__qtsScannerDocumentStore.putSetting(s.__qtsApplyFileAccess.SETTING_KEY, find ? null : s.__qtsApplyFileAccess.configuration(folder));
  }, QTS, path.join(downloads, "QTS_Resume").replaceAll("/", "\\"), name, process.env.GEN_FIND_FOLDER === "1");
  // Every download's requested name and the name Chrome actually used, before the extension can erase it.
  await worker.evaluate(() => {
    const s = self as any;
    s.__qtsTestDownloads = [];
    chrome.downloads.onChanged.addListener((delta) => {
      if (!delta.filename?.current && !delta.state?.current) return;
      chrome.downloads.search({ id: delta.id }, ([item]) => s.__qtsTestDownloads.push({ id: delta.id, state: item?.state, error: item?.error, filename: item?.filename, url: undefined }));
    });
  });
  const control = await browser.newPage();
  await control.goto(`chrome-extension://${extensionId}/signin/signin.html`);
  return { index, name, browser, worker, control, downloads, chatViews, lastState: "", lastStateChange: Date.now(), stallDumped: false };
}

async function main() {
  fs.mkdirSync(DOWNLOADS, { recursive: true });
  console.log(`Downloads for this run: ${DOWNLOADS}${CHROMES > 1 ? ` (${CHROMES} Chromes, one folder each)` : ""}`);
  if (process.env.GEN_NET === "1") qtsServer.on("connection", (s) => { const at = () => new Date().toISOString().slice(11, 23); console.log(`[srv ${at()}] connection from port ${s.remotePort}`); s.on("close", () => console.log(`[srv ${at()}] connection closed port ${s.remotePort}`)); });
  await new Promise<void>((r) => qtsServer.listen(QTS_PORT, "127.0.0.1", r));
  if (!REAL) await new Promise<void>((r) => gptServer.listen(GPT_PORT, "127.0.0.1", r));

  const labs: Lab[] = [];
  for (let index = 0; index < CHROMES; index += 1) labs.push(await launchChrome(index));
  // Generation is switched on in every Chrome at about the same moment, as several Managers' PCs would.
  await Promise.all(labs.map(async (lab) => {
    const reply = await lab.control.evaluate(() => chrome.runtime.sendMessage({ type: "QTS_PAGE_ACTION", action: "generation" }));
    log({ event: "generation-on", chrome: lab.name, reply });
    console.log(`${lab.name}: Generation switched on: ${JSON.stringify(reply)}`);
  }));

  const deadline = Date.now() + Number(process.env.GEN_TIMEOUT_MS || 25 * 60_000);
  let lastLine = "";
  let lastStateCheck = 0;
  while (Date.now() < deadline) {
    // Live probe: JS dropped into probe.js runs in the first Chrome's service worker; its result is printed.
    const probeFile = path.join(HERE, "probe.js");
    if (fs.existsSync(probeFile)) {
      const code = fs.readFileSync(probeFile, "utf8");
      fs.rmSync(probeFile, { force: true });
      const result = await Promise.race([
        labs[0].worker.evaluate(`(async () => { ${code} })().then((v) => JSON.stringify(v), (e) => "THREW " + (e && e.stack || e))`).catch((e: Error) => `EVAL FAILED ${e.message}`),
        sleep(25_000).then(() => "PROBE TIMED OUT after 25 s"),
      ]);
      fs.writeFileSync(path.join(HERE, "probe-result.txt"), String(result));
      console.log(`[probe ${new Date().toLocaleTimeString()}] ${String(result).slice(0, 1500)}`);
    }
    // Watchdog: show each Chrome's Generation step whenever it changes (to see where a run stalls).
    if (Date.now() - lastStateCheck >= 15_000) {
      lastStateCheck = Date.now();
      for (const lab of labs) {
        const st = await lab.worker.evaluate(() => chrome.storage.local.get(null).then((all) => Object.fromEntries(Object.entries(all).filter(([k]) => /^qtsGeneration(BrowserState|Notice|Retries)/.test(k))))).catch((e: Error) => ({ error: e.message }));
        const text = JSON.stringify(st, (k, v) => (k === "browserSession" || k === "updatedAt" ? undefined : v));
        if (text !== lab.lastState) { lab.lastState = text; lab.lastStateChange = Date.now(); if (process.env.GEN_TRACE || CHROMES === 1) console.log(`${CHROMES > 1 ? `[chrome ${lab.index + 1}] ` : ""}[${new Date().toLocaleTimeString()}] state ${text.slice(0, 900)}`); }
        // Stalled for 3 minutes: keep what the ChatGPT tab shows, to see what the extension is reading.
        else if (Date.now() - lab.lastStateChange > 180_000 && !lab.stallDumped) {
          lab.stallDumped = true;
          for (const page of await lab.browser.pages()) {
            if (!page.url().includes("chatgpt.com")) continue;
            const dump = await page.evaluate(() => ({
              url: location.href,
              assistants: [...document.querySelectorAll('[data-message-author-role="assistant"]')].map((n) => (n as HTMLElement).innerText),
              body: document.body.innerText.slice(-6000),
            })).catch((e: Error) => ({ error: e.message }));
            const file = path.join(DOWNLOADS, "_chatgpt-replies", `stall-chrome${lab.index + 1}-${Date.now()}.json`);
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, JSON.stringify(dump, null, 2));
            console.log(`!!! ${lab.name} stalled 3 min; ChatGPT page kept in ${file}`);
          }
        }
      }
    }
    const done = jobs.filter((j) => j.status === "completed").length;
    const failed = jobs.filter((j) => j.fails.length).length;
    const working = CHROMES > 1 ? ` | working: ${labs.map((lab) => `${lab.index + 1}=${jobs.find((j) => j.holderName === lab.name && j.leaseUntil > Date.now() && j.status !== "completed")?.key ?? "-"}`).join(" ")}` : "";
    const line = `completed ${done}/${jobs.length}, failed ${failed}${working}`;
    if (line !== lastLine) { console.log(`[${new Date().toLocaleTimeString()}] ${line}`); lastLine = line; }
    if (done + failed >= jobs.length) break;
    // A download Chrome could not save where it was told shows the Save As dialog and never completes:
    // record it, then cancel it so the run goes on (the extension then fails that job).
    for (const lab of labs) {
      const stuck = await lab.worker.evaluate(() => new Promise((resolve) => chrome.downloads.search({ state: "in_progress" }, (items) => resolve(items.map((i) => ({ id: i.id, filename: i.filename, startTime: i.startTime }))))) ).catch(() => []) as Array<{ id: number; filename: string; startTime: string }>;
      for (const item of stuck) {
        if (Date.now() - Date.parse(item.startTime) < 20_000) continue;
        const held = jobs.find((j) => j.leaseUntil > Date.now() && j.status !== "completed" && j.holderName === lab.name);
        log({ event: "download-stuck-save-as", chrome: lab.name, job: held?.key, downloadId: item.id, filename: item.filename });
        console.log(`!!! ${lab.name} ${held?.key}: Chrome could not save a file by itself (Save As dialog). Cancelling it.`);
        await lab.worker.evaluate((id: number) => new Promise((resolve) => chrome.downloads.cancel(id, () => resolve(true))), item.id).catch(() => {});
      }
    }
    await sleep(2000);
  }
  const perChrome = [];
  for (const lab of labs) {
    const storage = await lab.worker.evaluate(() => chrome.storage.local.get(null)).catch((e: Error) => ({ error: e.message }));
    const chromeDownloads = await lab.worker.evaluate(() => (self as any).__qtsTestDownloads || []).catch(() => []);
    await lab.control.evaluate(() => chrome.runtime.sendMessage({ type: "QTS_PAGE_ACTION", action: "cancel_status", expectedAction: "generation" })).catch(() => {});
    perChrome.push({ chrome: lab.name, chromeDownloads, storage: { retries: (storage as any).qtsGenerationRetries, notice: (storage as any).qtsGenerationNotice, timings: (storage as any).qtsGenerationTimings } });
  }

  // What landed on disk.
  const files: string[] = [];
  const walk = (dir: string) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const f = path.join(dir, e.name); if (e.isDirectory()) walk(f); else files.push(f); } };
  walk(DOWNLOADS);
  const report = {
    jobs: jobs.map((j) => ({ key: j.key, title: j.jobTitle, company: j.company, candidate: fullName(candidates[j.candidate]), template: j.template, variant: j.variant, status: j.status, doneBy: j.doneBy, fails: j.fails, finalized: j.finalized })),
    files: files.map((f) => ({ path: path.relative(DOWNLOADS, f), bytes: fs.statSync(f).size, pdf: f.endsWith(".pdf") ? fs.readFileSync(f).subarray(0, 5).toString() === "%PDF-" : undefined })),
    events,
    chromes: perChrome,
  };
  fs.writeFileSync(path.join(HERE, "report.json"), JSON.stringify(report, null, 2));
  console.log("\n=== RESULT ===");
  for (const j of report.jobs) console.log(`${j.key} ${j.status === "completed" ? "OK  " : "FAIL"}${CHROMES > 1 ? ` ${(j.doneBy || "").replace("Mock Chrome ", "chrome ").padEnd(8)}` : ""} [${j.template}/${j.variant}] ${j.title.slice(0, 50).replace(/\s+/g, " ")} @ ${j.company.slice(0, 30)}${j.fails.length ? `\n      reason: ${j.fails.join(" | ").slice(0, 400)}` : ""}`);
  if (CHROMES > 1) for (const lab of labs) console.log(`${lab.name}: ${jobs.filter((j) => j.doneBy === lab.name).length} job(s) done`);
  const refused = events.filter((e: any) => e.event === "start-refused").length;
  if (refused) console.log(`!!! ${refused} start(s) refused: a Chrome tried to start a job it did not hold`);
  console.log(`\nFiles on disk: ${files.length}; report: ${path.join(HERE, "report.json")}`);
  if (process.env.GEN_FIND_FOLDER === "1") for (const lab of labs) {
    const saved = await lab.worker.evaluate(async () => (await (self as any).__qtsScannerDocumentStore.getSetting((self as any).__qtsApplyFileAccess.SETTING_KEY))?.value?.rootPath || null).catch((e: Error) => `error: ${e.message}`);
    console.log(`${lab.name}: résumé folder found by itself = ${saved}`);
  }
  if (process.env.GEN_KEEP_OPEN !== "1") for (const lab of labs) await lab.browser.close().catch(() => {});
  qtsServer.close(); gptServer.close();
  if (process.env.GEN_KEEP_OPEN !== "1") process.exit(0);
}

main().catch((error) => { console.error(error); process.exit(1); });
