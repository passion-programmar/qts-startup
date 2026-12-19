import assert from "node:assert/strict";
import test from "node:test";
import {
  GENERATION_PATH_BUDGET,
  generatedResumeLocalPath,
  generationDownloadPaths,
} from "@/server/generation/generation-artifacts";

test("generated resume path matches the local download filename", () => {
  assert.equal(
    generatedResumeLocalPath("Riley", "Taylor"),
    "QTS_Resume/Riley_Taylor_Resume.pdf",
  );
});

test("application files use the manager, candidate, Japan-time stamp, job, and company folder path", () => {
  assert.deepEqual(
    generationDownloadPaths({
      managerName: "MSK",
      candidateName: "Jordan Taylor",
      jobTitle: "Program/Coordinator",
      company: "Example: Company",
      createdAt: new Date("2026-10-21T19:34:56.000Z"),
    }),
    {
      resume: "QTS_Resume/MSK/Jordan Taylor/2026-10-22_04-34-56_Program_Coordinator_Example_ Company/Jordan Taylor.pdf",
      coverLetter: "QTS_Resume/MSK/Jordan Taylor/2026-10-22_04-34-56_Program_Coordinator_Example_ Company/Jordan Taylor_Cover_Letter.pdf",
      jobDescription: "QTS_Resume/MSK/Jordan Taylor/2026-10-22_04-34-56_Program_Coordinator_Example_ Company/JD.txt",
    },
  );
});

const at = new Date("2026-10-21T19:34:56.000Z");
const pathsFor = (jobTitle: string, company: string, candidateName = "Ana Popescu", managerName = "MSK") =>
  generationDownloadPaths({ managerName, candidateName, jobTitle, company, createdAt: at });

test("a long job title or company is shortened so the whole path stays within the budget", () => {
  const title = "Senior Staff Principal Software Engineer, Distributed Systems Infrastructure and Platform Reliability (Backend, Golang, Kubernetes, AWS, GCP, Terraform, Observability, SRE) - Fully Remote within the EMEA region";
  const company = "Globex International Holdings Corporation Worldwide Technology Services and Consulting Division for Europe, Middle East and Africa GmbH";
  const paths = pathsFor(title, company, "José María Núñez-García", "A Manager With A Fairly Long Display Name");
  for (const value of Object.values(paths)) assert.ok(value.length <= GENERATION_PATH_BUDGET, `${value.length}: ${value}`);
  // The candidate's own file name is kept whole.
  assert.match(paths.resume, /\/José María Núñez-García\.pdf$/);
  assert.match(paths.coverLetter, /\/José María Núñez-García_Cover_Letter\.pdf$/);
  assert.match(paths.resume, /_Senior Staff Principal S_Globex/);
  // A shortened name never ends with a space or a dot.
  for (const part of paths.resume.split("/")) assert.doesNotMatch(part, /^[. ]|[. ]$/);
});

test("ordinary names are not shortened", () => {
  assert.equal(
    pathsFor("Senior Full Stack Engineer (React/Node.js) - Remote, EMEA", "Globex Corporation").resume,
    "QTS_Resume/MSK/Ana Popescu/2026-10-22_04-34-56_Senior Full Stack Engineer (React_Node.js) - Remote, EMEA_Globex Corporation/Ana Popescu.pdf",
  );
});

test("characters Chrome renames or rejects on Windows are replaced or removed", () => {
  // Checked in Chrome: % is renamed to _, ~ and invisible formatting characters are rejected.
  assert.match(pathsFor("100% Remote ~ Dev #1", "Foo & Bar, LLC").resume, /_100_ Remote _ Dev #1_Foo & Bar, LLC\//);
  assert.match(pathsFor("Senior\u200BBackend\u202E\u00ADEngineer\uFEFF", "Acme").resume, /_SeniorBackendEngineer_Acme\//);
  // A leading or trailing dot or space is never kept (Chrome rejects such names).
  const dotted = pathsFor("Sr. Eng.", " .NET Corp ", " .Ana. ", "Manager.");
  assert.equal(dotted.resume, "QTS_Resume/Manager/Ana/2026-10-22_04-34-56_Sr. Eng_NET Corp/Ana.pdf");
  // Reserved Windows device names as a whole name get a trailing underscore.
  assert.equal(pathsFor("QA", "Acme", "Con").resume, "QTS_Resume/MSK/Con_/2026-10-22_04-34-56_QA_Acme/Con_.pdf");
  assert.equal(pathsFor("QA", "Acme", "Con").coverLetter, "QTS_Resume/MSK/Con_/2026-10-22_04-34-56_QA_Acme/Con__Cover_Letter.pdf");
});

test("shortening never cuts an emoji or other character in two", () => {
  const paths = pathsFor(`${"🚀".repeat(80)} Engineer`, "株式会社テスト".repeat(10));
  assert.ok(paths.coverLetter.length <= GENERATION_PATH_BUDGET);
  assert.doesNotMatch(paths.resume, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
});

test("generated resume path safely handles missing and unsafe candidate names", () => {
  assert.equal(generatedResumeLocalPath(null, null), "QTS_Resume/Candidate_Resume.pdf");
  assert.equal(
    generatedResumeLocalPath("A/B", "Taylor."),
    "QTS_Resume/A_B_Taylor_Resume.pdf",
  );
});
