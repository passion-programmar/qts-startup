import assert from "node:assert/strict";
import test from "node:test";
import { describeResumeShape } from "./response-shape";

test("an answer with experience outside resume.sections says where everything is", () => {
  const shape = describeResumeShape({
    resume: {
      candidate: {}, summary: "x",
      sections: [
        { id: "skills", items: [{ heading: "AI", bullets: ["Python"] }] },
        { id: "projects", entries: [{ heading: "P" }] },
      ],
      experience: [{ title: "Engineer" }],
      education: [],
    },
    coverLetter: {},
  });
  assert.equal(shape, "Found: resume keys candidate, summary, sections, experience, education; sections: skills (1 items: heading/bullets), projects (no items list; lists under entries).");
});

test("sections as an object, or no resume at all, are named", () => {
  assert.equal(describeResumeShape({ resume: { sections: { experience: [] } } }), "Found: resume keys sections; resume.sections is an object, not a list.");
  assert.equal(describeResumeShape({ coverLetter: {} }), "Found: no resume object.");
});

test("a V2 answer is described by its document lists, not by a missing resume.sections", () => {
  const shape = describeResumeShape({
    resume: {
      targetCompany: "Acme", applyJobTitle: "Engineer", name: "A", title: "T",
      contact: { location: "Cluj", email: "a@b.co", linkedin: "", phone: "" },
      summary: "s",
      skills: [{ category: "AI", items: "Python" }],
      experience: [{ company: "Acme", location: "", role: "Engineer", dates: "", bullets: [] }],
      education: "not a list",
    },
    coverLetter: {},
  });
  assert.equal(
    shape,
    "Found: resume keys targetCompany, applyJobTitle, name, title, contact, summary, skills, experience, education; "
    + "skills 1 item, experience 1 item, education is not a list.",
  );
  const missing = describeResumeShape({
    resume: {
      name: "A", summary: "s",
      skills: [], experience: [],
    },
  });
  assert.equal(missing, "Found: resume keys name, summary, skills, experience; skills 0 items, experience 0 items, education missing.");
});

test("an answer with neither shape is still described by its keys", () => {
  assert.equal(describeResumeShape({ resume: { summary: "s" } }), "Found: resume keys summary.");
});

