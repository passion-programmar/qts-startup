import assert from "node:assert/strict";
import test from "node:test";
import { parsePdfPackage } from "@/app/pdf/document-data";
import { generationJobIdIssue, generationOutputIssue, type GenerationOutputFacts } from "@/server/generation/generation-output-validation";

const response = {
  resume: {
    targetCompany: "Example Corp",
    applyJobTitle: "Platform Engineer",
    name: "Ana Popescu",
    title: "Software Engineer",
    contact: {
      location: "Brașov, Romania",
      email: "ana@example.com",
      linkedin: "https://linkedin.com/in/ana",
      phone: "+40 721 123 456",
    },
    summary: "Experienced engineer.",
    skills: [{ category: "Engineering", items: "TypeScript, PostgreSQL" }],
    experience: [{
      company: "Example Labs",
      location: "Brașov",
      role: "Senior Engineer",
      dates: "Jan 2020 – Present",
      bullets: ["Built reliable systems."],
    }],
    education: [{
      institution: "Example University",
      location: "",
      degree: "BSc",
      field: "Computer Science",
      dates: "Sep 2015 – Jun 2019",
    }],
  },
  coverLetter: {
    candidate: {
      fullName: "Ana Popescu",
      email: "ana@example.com",
      phone: "+40 721 123 456",
      location: "Brașov, Romania",
      linkedinUrl: "https://linkedin.com/in/ana",
    },
    targetRole: "Platform Engineer",
    targetCompany: "Example Corp",
    recipient: { name: "", title: "Hiring Manager", company: "Example Corp", address: [] },
    subject: "Application for Platform Engineer",
    salutation: "Dear Hiring Manager,",
    bodyParagraphs: ["I am applying for the Platform Engineer role."],
    closing: "Kind regards,",
    signatureName: "Ana Popescu",
  },
};

const facts: GenerationOutputFacts = {
  candidate: {
    fullName: "Ana Popescu",
    email: "ana@example.com",
    phone: "+40 721 123 456",
    linkedinUrl: "https://www.linkedin.com/in/ana/",
    location: "Brașov, Romania",
  },
  job: { title: "Platform Engineer", company: "Example Corp" },

};

function parsedPackage(value: typeof response = response) {
  return parsePdfPackage(JSON.stringify(value), { requireCoreSections: true });
}

test("accepts schema-valid documents with matching identity and target", () => {
  assert.equal(generationOutputIssue(parsedPackage(), facts), null);
});

test("both documents use city-country; a run from before the change may keep the full letter address", () => {
  const resumeOnlyLocationFacts = structuredClone(facts);
  resumeOnlyLocationFacts.candidate.location =
    "Strada Bohatiel Alexandru, 22, Baia Mare, Maramureș, Romania, 400476";
  resumeOnlyLocationFacts.candidate.resumeLocation = "Baia Mare, Romania";
  const matching = structuredClone(response);
  matching.resume.contact.location = "Baia Mare, Romania";
  matching.coverLetter.candidate.location = "Baia Mare, Romania";
  assert.equal(generationOutputIssue(parsedPackage(matching), resumeOnlyLocationFacts), null);

  matching.coverLetter.candidate.location = resumeOnlyLocationFacts.candidate.location;
  assert.equal(generationOutputIssue(parsedPackage(matching), resumeOnlyLocationFacts), null);

  matching.resume.contact.location = resumeOnlyLocationFacts.candidate.location;
  assert.match(generationOutputIssue(parsedPackage(matching), resumeOnlyLocationFacts) ?? "", /contact details/);

  matching.resume.contact.location = "Baia Mare, Romania";
  matching.coverLetter.candidate.location = "Cluj-Napoca, Romania";
  assert.match(generationOutputIssue(parsedPackage(matching), resumeOnlyLocationFacts) ?? "", /contact details/);
});

test("Manager-controlled headline, skills, ATS wording and experience are not source-matched", () => {
  const changed = structuredClone(response);
  changed.resume.title = "Cloud Platform and Engineering Leader";
  changed.resume.summary = "Leadership across Kubernetes, Azure and distributed systems.";
  changed.resume.skills[0].items = "Kubernetes, Azure, Java, C++, C#, SQL, arbitrary technical terminology";
  changed.resume.experience[0].role = "Engineering Lead";
  changed.resume.experience[0].company = "Another employer";
  changed.resume.experience[0].dates = "2018 ? 2025";
  changed.resume.experience[0].bullets = ["Led teams.", "Designed Kubernetes platforms.", "Mentored engineers."];
  changed.coverLetter.bodyParagraphs = ["My leadership and technical background align with your platform strategy."];
  assert.equal(generationOutputIssue(parsedPackage(changed), facts), null);
});

test("additional and rewritten experience and education pass without source-fact matching", () => {
  const changed = structuredClone(response);
  changed.resume.experience.push({ ...changed.resume.experience[0], company: "Additional employer" });
  changed.resume.education[0].degree = "MSc";
  changed.resume.education[0].field = "Information Technology";
  changed.resume.education[0].dates = "2019 ? 2021";
  changed.resume.education.push({ ...changed.resume.education[0], institution: "Additional university" });
  assert.equal(generationOutputIssue(parsedPackage(changed), facts), null);
});

test("essential saved identity and target checks remain enforced", () => {
  const changes: Array<(value: typeof response) => void> = [
    (value) => { value.resume.name = "Other Person"; value.coverLetter.candidate.fullName = "Other Person"; },
    (value) => { value.resume.contact.email = "a.na@example.com"; value.coverLetter.candidate.email = "a.na@example.com"; },
    (value) => { value.resume.contact.phone = "+40 722 000 000"; },
    (value) => { value.coverLetter.candidate.linkedinUrl = "https://linkedin.com/in/other"; },
    (value) => { value.resume.contact.location = "Another City"; },
    (value) => { value.resume.applyJobTitle = "Cloud Engineer"; value.coverLetter.targetRole = "Cloud Engineer"; },

    (value) => { value.coverLetter.signatureName = "Other Person"; },
  ];
  for (const change of changes) {
    const changed = structuredClone(response);
    change(changed);
    assert.ok(generationOutputIssue(parsedPackage(changed), facts));
  }
});

test("optional saved contacts cannot be filled with unrelated contact information", () => {
  for (const field of ["phone", "linkedinUrl", "location"] as const) {
    const saved = structuredClone(facts);
    saved.candidate[field] = "";
    assert.match(generationOutputIssue(parsedPackage(), saved) ?? "", /saved contact details/);
  }
});

test("V2 schema, email format and cover-letter validation still reject invalid documents", () => {
  const missing = structuredClone(response) as Record<string, unknown>;
  delete (missing.resume as Record<string, unknown>).skills;
  assert.throws(() => parsePdfPackage(JSON.stringify(missing), { requireCoreSections: true }));
  const invalidEmail = structuredClone(response);
  invalidEmail.resume.contact.email = "invalid-email";
  assert.throws(() => parsedPackage(invalidEmail), /email/);
  for (const paragraphs of [[], [""], ["a".repeat(901)], Array(7).fill("A paragraph.")]) {
    const changed = structuredClone(response);
    changed.coverLetter.bodyParagraphs = paragraphs;
    assert.throws(() => parsedPackage(changed), /bodyParagraphs/);
  }
  const valid = structuredClone(response);
  valid.coverLetter.bodyParagraphs = ["a".repeat(900)];
  assert.equal(generationOutputIssue(parsedPackage(valid), facts), null);
});

test("company names are not checked", () => {
  const noCompanyFacts = structuredClone(facts);
  noCompanyFacts.job.company = "";
  const noCompany = structuredClone(response);
  noCompany.resume.targetCompany = "";
  noCompany.coverLetter.targetCompany = "";
  noCompany.coverLetter.recipient.company = "";
  const parsed = parsedPackage(noCompany);
  assert.equal(parsed.resume.targetCompany, "");
  assert.equal(parsed.coverLetter.targetCompany, "");
  assert.equal(generationOutputIssue(parsed, noCompanyFacts), null);

  const invented = structuredClone(noCompany);
  invented.resume.targetCompany = "Invented Ltd";
  invented.coverLetter.targetCompany = "Invented Ltd";
  assert.equal(generationOutputIssue(parsedPackage(invented), noCompanyFacts), null);
});

test("HTML-encoded job titles compare as the same target", () => {
  for (const title of [
    "Senior Consultant Data &amp; Analytics",
    "Senior Consultant Data &amp;amp; Analytics",
  ]) {
    const encoded = structuredClone(response);
    encoded.resume.applyJobTitle = title;
    encoded.coverLetter.targetRole = title;
    const encodedFacts = structuredClone(facts);
    encodedFacts.job.title = "Senior Consultant Data & Analytics";
    assert.equal(generationOutputIssue(parsedPackage(encoded), encodedFacts), null);
  }
});

test("different company names do not reject Generation", () => {
  const mismatch = structuredClone(response);
  mismatch.coverLetter.targetCompany = "Other Corp";
  mismatch.coverLetter.recipient.company = "Other Corp";
  const parsedMismatch = parsePdfPackage(JSON.stringify(mismatch), { requireCoreSections: true, lenientGeneration: true });
  assert.equal(generationOutputIssue(parsedMismatch, facts), null);
});

test("a cover letter too long for one A4 page is sent back for shortening before it is saved", () => {
  const long = structuredClone(response);
  long.coverLetter.bodyParagraphs = Array.from({ length: 5 }, () => "x".repeat(600));
  assert.match(
    generationOutputIssue(parsedPackage(long), facts) ?? "",
    /does not fit on one A4 page: coverLetter\.bodyParagraphs hold 3,000 characters\. Shorten them to at most 2,200/,
  );
  const fits = structuredClone(response);
  fits.coverLetter.bodyParagraphs = Array.from({ length: 6 }, () => "x".repeat(400));
  assert.equal(generationOutputIssue(parsedPackage(fits), facts), null);
});

const JOB_ID = "22222222-2222-4222-8222-222222222222";
test("the answer must name this run's job by its jobId (in place of a company-name check)", () => {
  assert.equal(generationJobIdIssue({ jobId: JOB_ID }, "", JOB_ID), null);
  assert.equal(generationJobIdIssue({ jobId: ` ${JOB_ID.toUpperCase()} ` }, "", JOB_ID), null, "case and spaces do not matter");
  const missing = generationJobIdIssue({ resume: {} }, '{"resume":{}}', JOB_ID);
  assert.match(missing ?? "", new RegExp(`"jobId": "${JOB_ID}".*it was missing`));
  const other = generationJobIdIssue({ jobId: "33333333-3333-4333-8333-333333333333" }, "", JOB_ID);
  assert.match(other ?? "", /it was "33333333-3333-4333-8333-333333333333"/);
});

test("an extension that drops jobId from the JSON is checked by the raw reply text", () => {
  const reply = `{\n  "jobId": "${JOB_ID}",\n  "resume": {}, "coverLetter": {}\n}`;
  assert.equal(generationJobIdIssue({ resume: {}, coverLetter: {} }, reply, JOB_ID), null);
  assert.match(generationJobIdIssue({ resume: {} }, '{"jobId": "wrong"}', JOB_ID) ?? "", /it was "wrong"/);
});
