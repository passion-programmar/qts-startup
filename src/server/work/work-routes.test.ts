import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { PgDialect } from "drizzle-orm/pg-core";

const managerId = "99999999-9999-4999-8999-999999999999";
const candidateId = "11111111-1111-4111-8111-111111111111";
const jobId = "22222222-2222-4222-8222-222222222222";
const fixture = { authenticated: true, geminiAssigned: true, rows: [] as unknown[][], queries: [] as { sql: string; params: unknown[] }[], joins: [] as string[], selects: [] as unknown[], claims: [] as unknown[][],
  claimedAttempt: null as string | null, deletes: 0,
  record(query: Parameters<PgDialect["sqlToQuery"]>[0]) { this.queries.push(new PgDialect().sqlToQuery(query)); },
  recordJoin(query: Parameters<PgDialect["sqlToQuery"]>[0]) { this.joins.push(new PgDialect().sqlToQuery(query).sql); } };
(globalThis as Record<string, unknown>).__qtsWorkFixture = fixture;
type Handler = (request: Request) => Promise<Response>;
let GET: Handler, generation: Handler, apply: Handler;
let scopedApply: (manager: string, browser: { id: string }, skip: string[], selection: unknown, options?: { autoApply?: boolean }) => Promise<unknown>;
async function bundle(entry: string, extra: Record<string, string> = {}) {
  const mocks: Record<string, string> = {
    "server-only": "",
    "@/lib/extension-auth": `export const getExtensionManager=async()=>globalThis.__qtsWorkFixture.authenticated?{id:'${managerId}'}:null;`,
    "@/lib/db": `export const neonSql={query:()=>{throw Error('Unexpected answer mutation in work fixture')},transaction:()=>{throw Error('Unexpected answer transaction in work fixture')}};export const db={execute:async query=>{const f=globalThis.__qtsWorkFixture;f.record(query);return {rows:[{attemptId:f.claimedAttempt}]}},delete:()=>({where:async query=>{const f=globalThis.__qtsWorkFixture;f.record(query);f.deletes++;}}),select:fields=>{const f=globalThis.__qtsWorkFixture;f.selects.push(fields);const q={};for(const k of ['from','innerJoin','groupBy','orderBy'])q[k]=()=>q;q.leftJoin=(_table,join)=>{f.recordJoin(join);return q};q.where=query=>{f.record(query);return q};q.limit=async()=>f.rows.shift()||[];return q;}};`,
    "@/server/browsers/extension-browsers": `export const resolveExtensionBrowser=async()=>({id:'browser',canTakeWork:true});`,
    "@/server/database/database-usage": `export const scheduleDailyCleanup=()=>{};`,
    "@/server/jobs/get-jd-mode": `export const getGetJdMatchingMode=async()=>globalThis.__qtsWorkFixture.geminiAssigned?'gemini':'manual';`,
    ...extra,
  };
  const result = await build({ entryPoints: [resolve(entry)], absWorkingDir: process.cwd(), tsconfig: resolve("tsconfig.json"),
    bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
    plugins: [{ name: "local-work-fixtures", setup(builder) {
      builder.onResolve({ filter: /.*/ }, ({ path }) => path in mocks ? { path, namespace: "fixture" } : undefined);
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({ contents: mocks[path], resolveDir: process.cwd() }));
    } }],
  });
  const loaded = { exports: {} as Record<string, Handler> };
  new Function("require", "module", "exports", result.outputFiles[0].text)(createRequire(resolve("package.json")), loaded, loaded.exports);
  return loaded.exports;
}
test.before(async () => {
  GET = (await bundle("src/app/api/extension/work-items/route.ts")).GET;
  generation = (await bundle("src/app/api/extension/generation/claim/route.ts")).POST;
  apply = (await bundle("src/app/api/extension/apply/claim/route.ts", {
    "@/server/apply/apply-route-auth": `import {NextResponse} from 'next/server';export const isUuid=v=>typeof v==='string'&&/^[a-f0-9-]{36}$/i.test(v);export const authorizeApplyRequest=async()=>globalThis.__qtsWorkFixture.authenticated?{manager:{id:'${managerId}'},browser:{id:'browser'},applySettings:{applyParallelLimit:2}}:NextResponse.json({success:false},{status:401});`,
    "@/server/apply/apply-attempts": `export const claimNextApplication=async(...args)=>{globalThis.__qtsWorkFixture.claims.push(args);return null;};export const releaseUnheldAttempts=async()=>0;`,
  })).POST;
  scopedApply = (await bundle("src/server/apply/apply-attempts.ts")).claimNextApplication as unknown as typeof scopedApply;
});
test.beforeEach(() => { fixture.authenticated = true; fixture.geminiAssigned = true; fixture.rows = []; fixture.queries = []; fixture.joins = []; fixture.selects = []; fixture.claims = []; fixture.claimedAttempt = null; fixture.deletes = 0; });
const request = (query = "") => new Request("http://localhost/api/extension/work-items?mode=generation" + query);
const claim = (selection?: unknown, mode?: string) => new Request("http://localhost/api/extension/claim", { method: "POST", body: JSON.stringify({ selection, mode }) });

test("account choices need an active account with experience; there is no matching note", async () => {
  fixture.rows = [[{ id: candidateId, firstName: "Jordan", lastName: "Taylor", category: "DevOps", categoryColor: "#2563eb", categoryName: "Engineering", eligibleJobCount: 8 }]];
  const response = await GET(request()); assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true, accounts: [{ id: candidateId, name: "Jordan Taylor", category: "DevOps", categoryColor: "#2563eb", categoryName: "Engineering", eligibleJobCount: 8 }] });
  assert.match(fixture.queries[0].sql, /parent_user_id/); assert.match(fixture.queries[0].sql, /blocked_at/);
  assert.match(fixture.queries[0].sql, /experiences/); assert.doesNotMatch(fixture.queries[0].sql, /jd_matching/);
  assert.match(fixture.joins[0], /generation_lease_expires_at/);
  assert.doesNotMatch(fixture.joins[0], /jd_matching/);
  assert.ok(fixture.queries[0].params.includes(managerId)); assert.ok(fixture.queries[0].params.includes("account"));
});
test("Auto Apply accounts need an active account with experience and Auto Apply job eligibility", async () => {
  fixture.rows = [[{ id: candidateId, firstName: "Jordan", lastName: "Taylor", category: "DevOps", categoryColor: "#2563eb", eligibleJobCount: 6 }]];
  const response = await GET(new Request("http://localhost/api/extension/work-items?mode=auto_apply"));
  assert.deepEqual(await response.json(), {
    success: true,
    accounts: [{ id: candidateId, name: "Jordan Taylor", category: "DevOps", categoryColor: "#2563eb", categoryName: "Global", eligibleJobCount: 6 }],
  });
  assert.match(fixture.queries[0].sql, /blocked_at/); assert.doesNotMatch(fixture.queries[0].sql, /jd_matching/);
  assert.match(fixture.joins[0], /resume_local_path/);
  assert.match(fixture.joins[0], /bids/);
});
test("job lists enforce ownership and existing Generation eligibility, return full source URLs", async () => {
  const job = { id: jobId, title: "Engineer", company: "Example", url: "https://example.test/jobs/1?original=full" };
  fixture.rows = [[{ id: candidateId }], [job]];
  assert.deepEqual(await (await GET(request("&candidateId=" + candidateId))).json(), { success: true, jobs: [job], hasMore: false });
  const query = fixture.queries[1];
  for (const field of ["generation_status", "resume_local_path", "generation_lease_expires_at", "experiences", "blocked_at"]) assert.ok(query.sql.includes(field));
  assert.doesNotMatch(query.sql, /jd_matching/);
  assert.ok(query.params.includes(managerId)); assert.ok(query.params.includes(candidateId));
});
test("Auto Apply shows live claims disabled and has no prior-attempt exclusions", async () => {
  const job = { id: jobId, title: "Engineer", company: "Example", url: "https://example.test/jobs/1", customUrl: true, busy: true };
  fixture.rows = [[{ id: candidateId }], [job]];
  const body = await (await GET(new Request(`http://localhost/api/extension/work-items?mode=auto_apply&candidateId=${candidateId}`))).json();
  assert.deepEqual(body.jobs, [{ ...job, selectable: false }]);
  const query = fixture.queries[1].sql;
  assert.match(query, /resume_local_path/);
  assert.match(query, /bids/);
  assert.match(query, /blocked_at/); assert.doesNotMatch(query, /jd_matching/);
  assert.doesNotMatch(query, /released|failed|skipped|waiting_confirmation/);
  const customUrl = (fixture.selects[1] as Record<string, Parameters<PgDialect["sqlToQuery"]>[0]>).customUrl;
  const customUrlQuery = new PgDialect().sqlToQuery(customUrl);
  assert.match(customUrlQuery.sql, /auto_apply_custom_urls/);
  assert.match(customUrlQuery.sql, /url_prefix/);
});
test("unowned/inactive account, invalid input and unauthenticated requests cannot expose job lists", async () => {
  fixture.rows = [[]];
  const response = await GET(request("&candidateId=" + candidateId));
  assert.equal(response.status, 403); assert.equal(fixture.queries.length, 1);
  assert.equal((await response.json()).message, "This account is unavailable or inactive.");
  fixture.queries = []; fixture.rows = [];
  assert.equal((await GET(request("&candidateId=invalid"))).status, 400);
  fixture.authenticated = false; assert.equal((await GET(request())).status, 401); assert.equal(fixture.queries.length, 0);
});
test("Generation claim keeps selected candidate/job filters alongside existing eligibility", async () => {
  const response = await generation(claim({ candidateId, jobIds: [jobId] })); assert.equal(response.status, 200);
  const query = fixture.queries.find(q => q.params.includes(jobId)); assert.ok(query);
  assert.ok(query.params.includes(candidateId)); assert.ok(query.params.includes(managerId));
  assert.match(query.sql, /blocked_at/); assert.match(query.sql, /resume_local_path/); assert.match(query.sql, /experiences/);
  assert.doesNotMatch(query.sql, /jd_matching/);
});
// Concurrent Generation: one read gives the jobs this Chrome holds and the Manager's number.
const generationClaim = (body: Record<string, unknown>) => new Request("http://localhost/api/extension/generation/claim", { method: "POST", body: JSON.stringify(body) });
test("Concurrent Generation: a Chrome holds up to the Manager's number of jobs; older extensions keep one", async () => {
  // Holding 2 of 3: the claim goes on (no ready job here) and says the number.
  fixture.rows = [[{ held: 2, configured: 3 }]];
  let body = await (await generation(generationClaim({ parallel: true }))).json();
  assert.equal(body.parallelLimit, 3); assert.equal(body.processing, undefined); assert.equal(body.job, null);
  // Holding 3 of 3: nothing more for this Chrome now.
  fixture.rows = [[{ held: 3, configured: 3 }]];
  body = await (await generation(generationClaim({ parallel: true }))).json();
  assert.deepEqual([body.processing, body.parallelLimit, body.job], [true, 3, null]);
  // An extension that does not run several (no parallel flag) keeps one job per Chrome.
  fixture.rows = [[{ held: 1, configured: 3 }]];
  body = await (await generation(generationClaim({}))).json();
  assert.deepEqual([body.processing, body.parallelLimit], [true, 1]);
  // A number out of range is held to 1–5.
  fixture.rows = [[{ held: 0, configured: 9 }]];
  body = await (await generation(generationClaim({ parallel: true }))).json();
  assert.equal(body.parallelLimit, 5);
});
test("both claim routes reject invalid/empty selections rather than using the whole queue", async () => {
  for (const handler of [generation, apply]) {
    assert.equal((await handler(claim({ candidateId, jobIds: [] }))).status, 400);
    assert.equal((await handler(claim(null))).status, 400);
  }
  assert.equal(fixture.queries.length, 0); assert.equal(fixture.claims.length, 0);
});
test("Apply forwards exact selection to the existing claim helper and preserves unscoped actions", async () => {
  const scope = { candidateId, jobIds: [jobId] };
  // Auto Apply is on for this Manager (the Super Admin switch; off answers 403).
  fixture.rows = [[{ autoApplyApi: true }]];
  assert.equal((await apply(claim(scope, "auto_apply"))).status, 200); assert.deepEqual(fixture.claims[0][3], scope);
  assert.deepEqual(fixture.claims[0][4], { autoApply: true, parallelLimit: 2 });
  await apply(claim()); assert.equal(fixture.claims[1][3], undefined);
  assert.deepEqual(fixture.claims[1][4], { autoApply: false, parallelLimit: 2 });
  // Manual Apply takes the panel's shared candidate too.
  assert.equal((await apply(claim(scope, "apply"))).status, 200); assert.deepEqual(fixture.claims[2][3], scope);
  assert.deepEqual(fixture.claims[2][4], { autoApply: false, parallelLimit: 2 });
});
test("the shared candidate list returns each account once with every mode's ready count", async () => {
  fixture.rows = [[
    { id: candidateId, firstName: "Jordan", lastName: "Taylor", category: "Platform", categoryColor: "#2563eb", categoryName: "Engineering", qualified: true, generation: 3, apply: 2, autoApply: 1 },
    { id: jobId, firstName: "Casey", lastName: null, category: null, categoryColor: null, categoryName: null, qualified: false, generation: 4, apply: 5, autoApply: 6 },
  ]];
  const body = await (await GET(new Request("http://localhost/api/extension/work-items?mode=all"))).json();
  assert.deepEqual(body, { success: true, accounts: [
    { id: candidateId, name: "Jordan Taylor", category: "Platform", categoryColor: "#2563eb", categoryName: "Engineering", linkedinStatus: "live", djinniStatus: "none", counts: { generation: 3, apply: 2, auto_apply: 1 } },
    // Without enough experience only manual Apply counts.
    { id: jobId, name: "Casey", category: "", categoryColor: null, categoryName: "Global", linkedinStatus: "live", djinniStatus: "none", counts: { generation: 0, apply: 5, auto_apply: 0 } },
  ] });
  const query = fixture.queries[0].sql;
  assert.match(query, /parent_user_id/); assert.match(query, /blocked_at/);
  assert.equal(fixture.joins.length, 1, "one account query for all three modes");
  const counts = fixture.selects[0] as Record<string, Parameters<PgDialect["sqlToQuery"]>[0]>;
  const sqlOf = (field: string) => new PgDialect().sqlToQuery(counts[field]).sql;
  assert.match(sqlOf("generation"), /generation_lease_expires_at/);
  assert.match(sqlOf("apply"), /released/); assert.match(sqlOf("apply"), /bids/); assert.match(sqlOf("apply"), /generation_status/);
  assert.match(sqlOf("autoApply"), /bids/); assert.doesNotMatch(sqlOf("autoApply"), /released/);
  assert.doesNotMatch(sqlOf("qualified"), /jd_matching/); assert.match(sqlOf("qualified"), /experiences/);
  assert.equal((await GET(new Request(`http://localhost/api/extension/work-items?mode=all&candidateId=${candidateId}`))).status, 400);
});
test("Apply job lists use manual Apply eligibility without the experience gate", async () => {
  const job = { id: jobId, title: "Engineer", company: "Example", url: "https://example.test/jobs/1", customUrl: true };
  fixture.rows = [[{ id: candidateId }], [job]];
  const body = await (await GET(new Request(`http://localhost/api/extension/work-items?mode=apply&candidateId=${candidateId}`))).json();
  assert.deepEqual(body, { success: true, jobs: [job], hasMore: false });
  const query = fixture.queries[1].sql;
  assert.match(query, /generation_status/); assert.match(query, /released/); assert.match(query, /bids/);
  assert.match(query, /blocked_at/);
  assert.doesNotMatch(query, /jd_matching/); assert.doesNotMatch(query, /experiences/);
  const customUrl = (fixture.selects[1] as Record<string, Parameters<PgDialect["sqlToQuery"]>[0]>).customUrl;
  const customUrlQuery = new PgDialect().sqlToQuery(customUrl);
  assert.match(customUrlQuery.sql, /auto_apply_custom_urls/);
  assert.match(customUrlQuery.sql, /url_prefix/);
  assert.equal((await GET(new Request("http://localhost/api/extension/work-items?mode=apply"))).status, 400, "Apply has no per-mode account list");
});
test("selected Auto Apply opens the Manager's configured number of jobs at once, without a matching-note gate", async () => {
  fixture.rows = [[{ parallelLimit: 4 }]];
  assert.equal(await scopedApply(managerId, { id: "browser" }, [], { candidateId, jobIds: [jobId] }, { autoApply: true }), null);
  const query = fixture.queries[1];
  assert.match(query.sql, /claim_apply_attempt/); assert.match(query.sql, /j.candidate_id <>/);
  assert.match(query.sql, /not \(j.id = any/); assert.doesNotMatch(query.sql, /jd_matching/);
  assert.ok(query.params.includes(true));
  assert.ok(query.params.includes(4), "chosen jobs follow the Manager's limit in Settings, not just 1");
  assert.ok(!query.params.includes(1), "no fixed limit of one");
  assert.ok(query.params.includes(candidateId)); assert.ok(query.params.includes(`{${jobId}}`));
});
test("unselected Auto Apply uses the Manager's configured open-job limit", async () => {
  fixture.rows = [[{ parallelLimit: 4 }]];
  assert.equal(await scopedApply(managerId, { id: "browser" }, [], undefined, { autoApply: true }), null);
  assert.ok(fixture.queries[1].params.includes(4));
  assert.match(fixture.queries[1].sql, /auto_apply_custom_urls/);
  assert.match(fixture.queries[1].sql, /url_prefix/);
  assert.match(fixture.queries[1].sql, /like \('%\.'/);
});
test("unselected Normal Apply skips the Manager's Custom URL domains", async () => {
  fixture.rows = [[{ parallelLimit: 2 }]];
  assert.equal(await scopedApply(managerId, { id: "browser" }, [], undefined, { autoApply: false }), null);
  assert.match(fixture.queries[1].sql, /auto_apply_custom_urls/);
  assert.match(fixture.queries[1].sql, /url_prefix/);
  assert.match(fixture.queries[1].sql, /like \('%\.'/);
  assert.ok(fixture.queries[1].params.includes(false), "the skipped URLs do not change the run into Auto Apply");
  // The Custom URL check names "jobs"."job_url": an aliased "jobs j" made Postgres refuse every claim.
  assert.doesNotMatch(fixture.queries[1].sql, /from "?jobs"? j/);
});
test("explicitly selected Normal Apply jobs are not filtered by Custom URL domains", async () => {
  fixture.rows = [[{ parallelLimit: 2 }]];
  assert.equal(await scopedApply(managerId, { id: "browser" }, [], { candidateId, jobIds: [jobId] }, { autoApply: false }), null);
  assert.doesNotMatch(fixture.queries[1].sql, /auto_apply_custom_urls/);
  assert.ok(fixture.queries[1].params.includes(candidateId));
  assert.ok(fixture.queries[1].params.includes(`{${jobId}}`));
});
test("Normal Apply uses the Manager's configured open-job limit, chosen jobs included", async () => {
  fixture.rows = [[{ parallelLimit: 5 }]];
  assert.equal(await scopedApply(managerId, { id: "browser" }, [], undefined, { autoApply: false }), null);
  assert.ok(fixture.queries[1].params.includes(5), "not the old fixed limit of 2");
  fixture.queries = [];
  fixture.rows = [[{ parallelLimit: 5 }]];
  assert.equal(await scopedApply(managerId, { id: "browser" }, [], { candidateId, jobIds: [jobId] }, { autoApply: false }), null);
  assert.ok(fixture.queries[1].params.includes(5), "chosen jobs follow the limit too");
});
test("selected Auto Apply includes the Custom URL domain check for its Gemini override", async () => {
  const attemptId = "33333333-3333-4333-8333-333333333333";
  fixture.claimedAttempt = attemptId;
  fixture.rows = [[{ parallelLimit: 2 }], [{ id: attemptId, customUrlGemini: true }], []];
  assert.equal(await scopedApply(managerId, { id: "browser" }, [], { candidateId, jobIds: [jobId] }, { autoApply: true }), null);
  const customUrlGemini = (fixture.selects[1] as Record<string, Parameters<PgDialect["sqlToQuery"]>[0]>).customUrlGemini;
  const customUrlQuery = new PgDialect().sqlToQuery(customUrlGemini);
  assert.match(customUrlQuery.sql, /auto_apply_custom_urls/);
  assert.match(customUrlQuery.sql, /url_prefix/);
});
test("a concurrent claim outside the selection is released before any application is loaded or returned", async () => {
  fixture.rows = [[{ parallelLimit: 2 }]];
  fixture.claimedAttempt = "33333333-3333-4333-8333-333333333333";
  assert.equal(await scopedApply(managerId, { id: "browser" }, [], { candidateId, jobIds: [jobId] }, { autoApply: true }), null);
  assert.equal(fixture.deletes, 1);
  assert.ok(fixture.queries[2].params.includes(candidateId)); assert.ok(fixture.queries[2].params.includes(jobId));
});
