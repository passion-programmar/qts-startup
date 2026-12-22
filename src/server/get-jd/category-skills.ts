import { createHash } from "node:crypto";

// Get JD category hint (manual mode, no Gemini): the per-category skills lists and the shared word lists.
// Source: scripts/data/category-technologies.json, loaded by scripts/load-category-skills.ts.
// Each category's list goes to categories.skills; everything shared goes to the "category_skills" settings row,
// whose version changes whenever any list changes (the extension keeps a copy and re-downloads on a new version).

export const categorySkillsSettingKey = "category_skills";

export type SkillTechnology = { name: string; aliases?: string[]; ambiguous?: boolean };
export type CategorySkills = {
  subareas: { name: string; technologies: SkillTechnology[] }[];
  workPhrases: string[];
  titleWords: string[];
};
export type SharedSkills = {
  version: string;
  weights: unknown;
  rules: unknown;
  shared: (SkillTechnology & { categories: string[] })[];
  everyday: SkillTechnology[];
  aiAssistants: SkillTechnology[];
  ignore: { name: string }[];
  ambiguousRules: unknown[];
};
export type CategorySkillsLoad = { byCategory: Map<string, CategorySkills>; shared: SharedSkills };

export class CategorySkillsFileError extends Error {}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isStringList = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");

function technology(value: unknown, where: string): SkillTechnology {
  if (!isObject(value) || typeof value.name !== "string" || !value.name.trim()) throw new CategorySkillsFileError(`${where}: every entry needs a name.`);
  if (value.aliases !== undefined && !isStringList(value.aliases)) throw new CategorySkillsFileError(`${where} "${value.name}": aliases must be a list of words.`);
  if (value.ambiguous !== undefined && typeof value.ambiguous !== "boolean") throw new CategorySkillsFileError(`${where} "${value.name}": ambiguous must be true or false.`);
  return { name: value.name, ...(value.aliases ? { aliases: value.aliases } : {}), ...(value.ambiguous !== undefined ? { ambiguous: value.ambiguous } : {}) };
}

function technologyList(value: unknown, where: string): SkillTechnology[] {
  if (!Array.isArray(value)) throw new CategorySkillsFileError(`${where} must be a list.`);
  return value.map((item) => technology(item, where));
}

/** Checks the lists file and splits it into what each category stores and the shared settings row. */
export function buildCategorySkills(file: unknown): CategorySkillsLoad {
  if (!isObject(file) || !Array.isArray(file.categories) || file.categories.length === 0) throw new CategorySkillsFileError("The file has no categories.");
  const byCategory = new Map<string, CategorySkills>();
  for (const entry of file.categories) {
    if (!isObject(entry) || typeof entry.category !== "string" || !entry.category.trim()) throw new CategorySkillsFileError("Every category needs a name.");
    const name = entry.category.trim();
    if (byCategory.has(name.toLowerCase())) throw new CategorySkillsFileError(`"${name}" appears twice.`);
    if (!Array.isArray(entry.subareas) || entry.subareas.length === 0) throw new CategorySkillsFileError(`"${name}" has no sub-areas.`);
    const subareas = entry.subareas.map((subarea) => {
      if (!isObject(subarea) || typeof subarea.name !== "string" || !subarea.name.trim()) throw new CategorySkillsFileError(`"${name}": every sub-area needs a name.`);
      const technologies = technologyList(subarea.technologies, `"${name}" / "${subarea.name}"`);
      if (!technologies.length) throw new CategorySkillsFileError(`"${name}" / "${subarea.name}" has no technologies.`);
      return { name: subarea.name, technologies };
    });
    if (!isStringList(entry.workPhrases ?? [])) throw new CategorySkillsFileError(`"${name}": work phrases must be a list of words.`);
    if (!isStringList(entry.titleWords) || entry.titleWords.length === 0) throw new CategorySkillsFileError(`"${name}" has no job-title words.`);
    byCategory.set(name.toLowerCase(), { subareas, workPhrases: (entry.workPhrases as string[] | undefined) ?? [], titleWords: entry.titleWords });
  }
  const categoryNames = new Set([...byCategory.keys()]);
  if (!Array.isArray(file.shared)) throw new CategorySkillsFileError("shared must be a list.");
  const shared = file.shared.map((item) => {
    const base = technology(item, "shared");
    const cats = isObject(item) ? item.categories : undefined;
    if (!isStringList(cats) || cats.length < 2 || cats.some((c) => !categoryNames.has(c.toLowerCase()))) throw new CategorySkillsFileError(`shared "${base.name}": needs two or more of the file's categories.`);
    return { ...base, categories: cats };
  });
  const ignore = Array.isArray(file.ignore) ? file.ignore.map((item) => {
    if (!isObject(item) || typeof item.name !== "string") throw new CategorySkillsFileError("ignore: every entry needs a name.");
    return { name: item.name };
  }) : [];
  const about = isObject(file.about) ? file.about : {};
  const content = {
    weights: about.weights ?? null,
    rules: about.rules ?? null,
    shared,
    everyday: technologyList(file.everyday ?? [], "everyday"),
    aiAssistants: technologyList(file.aiAssistants ?? [], "aiAssistants"),
    ignore,
    ambiguousRules: Array.isArray(file.ambiguousRules) ? file.ambiguousRules : [],
  };
  const version = createHash("sha256")
    .update(JSON.stringify({ categories: [...byCategory.entries()], ...content }))
    .digest("hex")
    .slice(0, 16);
  return { byCategory, shared: { version, ...content } };
}
