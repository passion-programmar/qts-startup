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

const facts: GenerationOutputFacts = { candidate: { email: "ana@example.com" } };

function parsedPackage(value: typeof response = response) {
  return parsePdfPackage(JSON.stringify(value), { requireCoreSections: true });
}

test("accepts documents that use the candidate's saved email", () => {
  assert.equal(generationOutputIssue(parsedPackage(), facts), null);
  const cased = structuredClone(response);
  cased.resume.contact.email = "Ana@Example.com";
  cased.coverLetter.candidate.email = "ANA@example.com";
  assert.equal(generationOutputIssue(parsedPackage(cased), facts), null, "case does not matter");
});

test("an email other than the saved one is sent back", () => {
  // The parser already rejects a résumé and cover letter that disagree with each other.
  const changed = structuredClone(response);
  changed.resume.contact.email = "a.na@example.com";
  changed.coverLetter.candidate.email = "a.na@example.com";
  assert.match(generationOutputIssue(parsedPackage(changed), facts) ?? "", /saved email/);
});

test("only the email is compared: name, phone, LinkedIn, location, signature, title and company are not", () => {
  const changed = structuredClone(response);
  changed.resume.name = "Ana M. Popescu";
  changed.coverLetter.candidate.fullName = "Ana M. Popescu";
  changed.coverLetter.signatureName = "Ana";
  changed.resume.contact.phone = "+40 722 000 000";
  changed.coverLetter.candidate.linkedinUrl = "https://linkedin.com/in/other";
  changed.resume.contact.location = "Another City";
  changed.resume.applyJobTitle = "Cloud Engineer";
  changed.coverLetter.targetRole = "Cloud Engineer";
  changed.resume.targetCompany = "Other Corp";
  changed.coverLetter.targetCompany = "Other Corp";
  changed.coverLetter.recipient.company = "Other Corp";
  changed.resume.title = "Cloud Platform and Engineering Leader";
  changed.resume.experience.push({ ...changed.resume.experience[0], company: "Additional employer" });
  assert.equal(generationOutputIssue(parsedPackage(changed), facts), null);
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
