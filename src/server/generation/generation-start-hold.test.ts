// Generation start: only the Chrome that claimed a job may start it (the job query checks the hold's
// Chrome by the request's browser key). The real route, bundled with a database fixture that records
// the job query and finds no job.
import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { PgDialect } from "drizzle-orm/pg-core";

const managerId = "99999999-9999-4999-8999-999999999999";
const jobId = "22222222-2222-4222-8222-222222222222";
const browserKey = "a1B2c3D4e5F6g7H8";
const fixture = { queries: [] as { sql: string; params: unknown[] }[] };
(globalThis as Record<string, unknown>).__qtsStartFixture = fixture;
(globalThis as Record<string, unknown>).__qtsStartRecord = (query: Parameters<PgDialect["sqlToQuery"]>[0]) => {
  fixture.queries.push(new PgDialect().sqlToQuery(query));
};

let POST: (request: Request) => Promise<Response>;
test.before(async () => {
  const mocks: Record<string, string> = {
    "server-only": "",
    "@/lib/extension-auth": `export const getExtensionManager=async()=>({id:'${managerId}'});`,
    "@/lib/db": `export const db={select:()=>{const q={};for(const k of ['from','innerJoin','orderBy'])q[k]=()=>q;q.where=query=>{globalThis.__qtsStartRecord(query);return q};q.limit=async()=>[];return q;}};`,
    "@/server/generation/manager-prompt": `export class MissingDocumentPromptError extends Error {};export const composeGenerationPrompt=()=>'';export const getManagerGenerationSetup=async()=>({});`,
  };
  const result = await build({
    entryPoints: [resolve("src/app/api/extension/generation/start/route.ts")], absWorkingDir: process.cwd(), tsconfig: resolve("tsconfig.json"),
    bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
    plugins: [{ name: "start-fixtures", setup(builder) {
      builder.onResolve({ filter: /.*/ }, ({ path }) => path in mocks ? { path, namespace: "fixture" } : undefined);
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({ contents: mocks[path], resolveDir: process.cwd() }));
    } }],
  });
  const loaded = { exports: {} as Record<string, typeof POST> };
  new Function("require", "module", "exports", result.outputFiles[0].text)(createRequire(resolve("package.json")), loaded, loaded.exports);
  POST = loaded.exports.POST;
});
test.beforeEach(() => { fixture.queries = []; });

const start = (headers: Record<string, string> = {}) => new Request("http://localhost/api/extension/generation/start", {
  method: "POST", headers, body: JSON.stringify({ jobId }),
});

test("a Chrome starts only a job it holds (or one held with no Chrome recorded)", async () => {
  const response = await POST(start({ "x-qts-browser-key": browserKey, "x-qts-extension-version": "1.64.0" }));
  assert.equal(response.status, 409, "no job found for this Chrome: not started");
  const [query] = fixture.queries;
  assert.match(query.sql, /"generation_browser_id" is null/);
  assert.match(query.sql, /exists \(select 1 from "extension_browsers"/);
  assert.match(query.sql, /"browser_key" = \$/);
  assert.ok(query.params.includes(browserKey));
  assert.ok(query.params.includes(managerId));
});

test("an extension that sends no Chrome identity keeps the older rule (any hold)", async () => {
  await POST(start());
  const [query] = fixture.queries;
  assert.doesNotMatch(query.sql, /extension_browsers/);
  assert.match(query.sql, /"generation_lease_expires_at" > \$/);
});
