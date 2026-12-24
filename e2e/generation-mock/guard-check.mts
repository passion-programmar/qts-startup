import { sql } from "drizzle-orm";
import { db, neonSql, refused } from "./readonly-db";
const tries: Array<[string, () => Promise<unknown>]> = [
  ["drizzle update", () => db.execute(sql`update jobs set job_title = job_title where false`)],
  ["tagged delete", () => neonSql`delete from jobs where false`],
  ["query insert", () => (neonSql as any).query("insert into settings(key, value) select 'x', 'null'::jsonb where false")],
  ["with-delete", () => db.execute(sql`with gone as (delete from jobs where false returning id) select count(*) from gone`)],
];
for (const [name, run] of tries) {
  try { await run(); console.log(`!!! ${name}: NOT refused`); } catch (error) { console.log(`${name}: refused (${String((error as Error).message).slice(0, 40)}...)`); }
}
const [{ n }] = (await db.execute(sql`select 1 as n`)).rows as any;
console.log(`plain select works: ${n}; refused total ${refused.length}`);
