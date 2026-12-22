import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import test from "node:test";
import { sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { jobs } from "@/db/schema";
import { globalJobPrecheckQuery } from "@/server/get-jd/global-precheck";
import { jobHasBid } from "@/server/jobs/job-bids";
import { computeJobKey, computeTitleCompanyKey } from "@/server/jobs/job-key";
import { SAME_JOB_ROW_SQL, SAME_TITLE_COMPANY_DAYS } from "@/server/jobs/repost-window";

// The same address is always the same job; the same title + company is the same job only within
// 30 days. Run on a real PostgreSQL (PGlite, in memory: never the production database).
const engine = resolve(process.env.QTS_TEST_PGLITE_PATH || ".pdf-verification/task3-test-tools/node_modules/@electric-sql/pglite/dist/index.cjs");
type Engine = { exec(sql: string): Promise<unknown>; query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>; close(): Promise<void> };
const dialect = new PgDialect();
const manager = "00000000-0000-4000-8000-000000000001";
const candidate = "00000000-0000-4000-8000-000000000002";
const tc = computeTitleCompanyKey("Backend Engineer", "Acme");

test("the window is 30 days", () => assert.equal(SAME_TITLE_COMPANY_DAYS, 30));

test("same title + company: the same job within 30 days, a new job after; the same address always", {
  skip: !existsSync(engine) && "Install the isolated PGlite test engine or set QTS_TEST_PGLITE_PATH (no production connection)",
}, async (t) => {
  const { PGlite } = createRequire(__filename)(engine) as { PGlite: new () => Engine };
  const pg = new PGlite();
  await pg.exec(`
    create table jobs (id text primary key, manager_id uuid, candidate_id uuid, job_url text, job_title text, company text,
      job_key text, title_company_key text, created_at timestamptz);
    create table bids (id text, manager_id uuid, candidate_id uuid, job_url text, job_title text, company text,
      title_company_key text, applied_at timestamptz);
  `);
  const reset = () => pg.exec("delete from jobs; delete from bids;");
  const addJob = (id: string, url: string, daysAgo: number) => pg.query(
    "insert into jobs values ($1, $2, $3, $4, 'Backend Engineer', 'Acme', $5, $6, now() - make_interval(days => $7))",
    [id, manager, candidate, url, computeJobKey({ url, title: "Backend Engineer", company: "Acme" }), tc, daysAgo]);
  const addBid = (url: string, daysAgo: number) => pg.query(
    "insert into bids values ('b', $1, $2, $3, 'Backend Engineer', 'Acme', $4, now() - make_interval(days => $5))",
    [manager, candidate, url, tc, daysAgo]);
  const precheck = async (url: string) => {
    const q = dialect.sqlToQuery(globalJobPrecheckQuery({ jobUrl: url, jobTitle: "Backend Engineer", company: "Acme" }, manager));
    return (await pg.query<{ skip: boolean }>(q.sql, q.params)).rows[0].skip;
  };
  const sameRow = async (url: string) => {
    const params = [computeJobKey({ url, title: "Backend Engineer", company: "Acme" }), tc, url, "Backend Engineer", "Acme"];
    return (await pg.query<{ n: number }>(`select count(*)::int n from jobs where ${SAME_JOB_ROW_SQL}`, params)).rows[0].n > 0;
  };
  try {
    await t.test("a bid: another address with the same title + company is skipped within 30 days, not after", async () => {
      await reset(); await addBid("https://acme.test/jobs/1", 10);
      assert.equal(await precheck("https://acme.test/jobs/2"), true);
      await reset(); await addBid("https://acme.test/jobs/1", 40);
      assert.equal(await precheck("https://acme.test/jobs/2"), false);
      // The same address: always the same job, even a year later.
      await reset(); await addBid("https://acme.test/jobs/1", 400);
      assert.equal(await precheck("https://acme.test/jobs/1"), true);
    });
    await t.test("a job row: the save's same-job rule and the precheck follow the same window", async () => {
      await reset(); await addJob("j1", "https://acme.test/jobs/1", 5);
      assert.equal(await sameRow("https://acme.test/jobs/2"), true);
      assert.equal(await precheck("https://acme.test/jobs/2"), true);
      await reset(); await addJob("j1", "https://acme.test/jobs/1", 31);
      assert.equal(await sameRow("https://acme.test/jobs/2"), false);
      assert.equal(await precheck("https://acme.test/jobs/2"), false);
      assert.equal(await sameRow("https://acme.test/jobs/1"), true);
    });
    await t.test("a job row counts as applied only by a bid within 30 days of it (or at its address)", async () => {
      const hasBid = async () => {
        const q = dialect.sqlToQuery(sql`select ${jobs.id} as id, ${jobHasBid()} as has from ${jobs} order by 1`);
        return (await pg.query<{ id: string; has: boolean }>(q.sql, q.params)).rows.map((r) => [r.id, r.has]);
      };
      await reset(); await addBid("https://acme.test/jobs/1", 60);
      await addJob("new", "https://acme.test/jobs/2", 0);
      await addJob("old", "https://acme.test/jobs/1", 61);
      await addJob("repost", "https://acme.test/jobs/3", 50);
      assert.deepEqual(await hasBid(), [["new", false], ["old", true], ["repost", true]]);
    });
  } finally {
    await pg.close();
  }
});
