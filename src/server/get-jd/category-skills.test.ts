import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { buildCategorySkills, CategorySkillsFileError } from "./category-skills";

const realFile = () => JSON.parse(readFileSync(path.join(process.cwd(), "scripts", "data", "category-technologies.json"), "utf8"));
const tinyFile = () => ({
  about: { weights: { one: 3 } },
  categories: [
    { category: "Backend", subareas: [{ name: "Go", technologies: [{ name: "Go", aliases: ["Golang"], ambiguous: true }] }], workPhrases: ["REST APIs"], titleWords: ["Backend"] },
    { category: "Full Stack", subareas: [{ name: "React", technologies: [{ name: "React" }] }], titleWords: ["Full Stack"] },
  ],
  shared: [{ name: "Node.js", categories: ["Backend", "Full Stack"] }],
  everyday: [{ name: "Git" }],
  aiAssistants: [],
  ignore: [{ name: "GDPR", reason: "law" }],
  ambiguousRules: [],
});

test("the project's lists file loads: four categories, each with sub-areas and title words", () => {
  const lists = buildCategorySkills(realFile());
  assert.deepEqual([...lists.byCategory.keys()].sort(), ["ai / ml", "backend", "devops / cloud", "full stack"]);
  for (const list of lists.byCategory.values()) {
    assert.ok(list.subareas.length > 0 && list.titleWords.length > 0);
    assert.ok(list.subareas.every((s) => s.technologies.length > 0));
  }
  assert.match(lists.shared.version, /^[0-9a-f]{16}$/);
  assert.ok(lists.shared.shared.length > 0);
});

test("the version changes only when a list changes", () => {
  const a = buildCategorySkills(tinyFile()).shared.version;
  assert.equal(buildCategorySkills(tinyFile()).shared.version, a);
  const changed = tinyFile();
  changed.categories[0].titleWords.push("API Engineer");
  assert.notEqual(buildCategorySkills(changed).shared.version, a);
});

test("stored lists keep only the needed fields (no notes or reasons)", () => {
  const lists = buildCategorySkills(tinyFile());
  assert.deepEqual(lists.byCategory.get("backend"), { subareas: [{ name: "Go", technologies: [{ name: "Go", aliases: ["Golang"], ambiguous: true }] }], workPhrases: ["REST APIs"], titleWords: ["Backend"] });
  assert.deepEqual(lists.shared.ignore, [{ name: "GDPR" }]);
});

test("a broken file is refused with a plain reason", () => {
  const cases: [string, (f: ReturnType<typeof tinyFile>) => void][] = [
    ["no categories", (f) => { f.categories = []; }],
    ["no sub-areas", (f) => { f.categories[0].subareas = []; }],
    ["no technologies", (f) => { f.categories[0].subareas[0].technologies = []; }],
    ["no job-title words", (f) => { f.categories[1].titleWords = []; }],
    ["twice", (f) => { f.categories[1].category = " backend "; }],
    ["two or more", (f) => { f.shared[0].categories = ["Backend", "Mobile"]; }],
  ];
  for (const [reason, breakIt] of cases) {
    const file = tinyFile();
    breakIt(file);
    assert.throws(() => buildCategorySkills(file), (error: unknown) => error instanceof CategorySkillsFileError && error.message.includes(reason), reason);
  }
});
