import { readFileSync } from "node:fs";
import path from "node:path";
import { loadEnvConfig } from "@next/env";
import { neon } from "@neondatabase/serverless";
import { buildCategorySkills, CategorySkillsFileError, categorySkillsSettingKey } from "../src/server/get-jd/category-skills";

// Loads the Get JD category skills lists into the database.
//   npm run db:load:category-skills            → checks the file and shows what would change (writes nothing)
//   npm run db:load:category-skills -- --apply → writes it
// Each listed category's list goes to categories.skills; the shared lists and the version go to the
// "category_skills" settings row. Categories not in the file (Global) are left as they are.

loadEnvConfig(process.cwd());

const file = path.join(process.cwd(), "scripts", "data", "category-technologies.json");
const apply = process.argv.includes("--apply");

async function loadCategorySkills(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new CategorySkillsFileError("DATABASE_URL must be set.");
  const lists = buildCategorySkills(JSON.parse(readFileSync(file, "utf8")));

  const sql = neon(databaseUrl);
  const column = await sql`select 1 from information_schema.columns where table_name = 'categories' and column_name = 'skills'`;
  if (!column.length) {
    if (apply) throw new CategorySkillsFileError("The database has no categories.skills column yet. Run npm run db:migrate first.");
    console.log("Note: the database has no categories.skills column yet (run npm run db:migrate before --apply).");
  }
  const rows = column.length
    ? await sql`select id, name, skills is not null as has_skills from categories order by name`
    : await sql`select id, name, false as has_skills from categories order by name`;
  const byName = new Map(rows.map((row) => [String(row.name).trim().toLowerCase(), row]));
  const missing = [...lists.byCategory.keys()].filter((name) => !byName.has(name));
  if (missing.length) throw new CategorySkillsFileError(`These categories are not in QTS: ${missing.join(", ")}. Nothing was loaded.`);
  const current = await sql`select value->>'version' as version from settings where key = ${categorySkillsSettingKey}`;

  console.log(`List version: ${lists.shared.version} (in the database now: ${current[0]?.version ?? "none"})`);
  for (const row of rows) {
    const list = lists.byCategory.get(String(row.name).trim().toLowerCase());
    console.log(list
      ? `  ${row.name}: ${list.subareas.length} sub-areas, ${list.subareas.reduce((n, s) => n + s.technologies.length, 0)} technologies, ${list.titleWords.length} title words${row.has_skills ? " (replaces the stored list)" : ""}`
      : `  ${row.name}: no list (unchanged)`);
  }
  console.log(`  Shared: ${lists.shared.shared.length} shared, ${lists.shared.everyday.length} everyday, ${lists.shared.aiAssistants.length} AI-assistant, ${lists.shared.ignore.length} ignore words`);

  if (!apply) {
    console.log("Check only: nothing was written. Run again with --apply to load.");
    return;
  }
  await sql.transaction([
    ...[...lists.byCategory].map(([name, list]) => sql`
      update categories set skills = ${JSON.stringify(list)}::jsonb, updated_at = now()
      where lower(btrim(name)) = ${name}`),
    sql`
      insert into settings (key, value) values (${categorySkillsSettingKey}, ${JSON.stringify(lists.shared)}::jsonb)
      on conflict (key) do update set value = excluded.value, updated_at = now()`,
  ]);
  console.log(`Loaded: ${lists.byCategory.size} categories and the shared lists, version ${lists.shared.version}.`);
}

loadCategorySkills().catch((error: unknown) => {
  if (error instanceof CategorySkillsFileError || error instanceof SyntaxError) {
    console.error(`Category skills load failed: ${error.message}`);
  } else {
    const code = typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : error instanceof Error ? error.name : "unknown";
    console.error(`Category skills load failed (code: ${code}).`);
  }
  process.exitCode = 1;
});
