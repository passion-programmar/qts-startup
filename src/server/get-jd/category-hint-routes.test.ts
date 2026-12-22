import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { resolve } from "node:path";

// Get JD category hint routes: the skills lists route and the job titles added to the candidate list.
type Handler = { GET: (request: Request) => Promise<Response> };
const fixture = { authenticated: true, fail: false, results: [] as unknown[][], queries: 0 };
(globalThis as Record<string, unknown>).__qtsHintFixture = fixture;

async function load(route: string): Promise<Handler> {
  const bundled = await build({
    absWorkingDir: process.cwd(), tsconfig: resolve("tsconfig.json"),
    entryPoints: [resolve(route)], bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
    plugins: [{
      name: "local-hint-fixtures",
      setup(builder) {
        builder.onResolve({ filter: /^@\/lib\/(db|extension-auth)$|^@\/server\/jobs\/get-jd-jobs$|^@\/server\/get-jd\/(global-precheck|precheck-ticket)$/ }, (args) => ({ path: args.path, namespace: "local-fixture" }));
        builder.onLoad({ filter: /.*/, namespace: "local-fixture" }, ({ path }) => ({
          contents: path.endsWith("/db")
            // Every select chain resolves to the next queued result.
            ? `const chain=()=>{const f=globalThis.__qtsHintFixture;const c={};for(const m of ['from','innerJoin','where','orderBy','limit'])c[m]=()=>c;c.then=(ok,bad)=>{f.queries++;if(f.fail)return Promise.reject(Error('Local network failure')).then(ok,bad);return Promise.resolve(f.results.shift()??[]).then(ok,bad)};return c};export const db={select:()=>chain()};`
            : path.endsWith("extension-auth")
              ? `export const getExtensionManager=async()=>globalThis.__qtsHintFixture.authenticated?{id:'local-manager'}:null;`
              : path.endsWith("get-jd-jobs")
                ? `export const findGetJdDuplicateDetails=async()=>new Map();export const getJdAccountState=()=>'available';export const summarizeAccountStates=()=>({text:''});export const findManagerJobPresence=async()=>({inJobs:false,inBids:false});`
                : path.endsWith("global-precheck")
                  ? `export const globalJobPrecheckQuery=()=>null;export const readGetJdIdentity=()=>null;`
                  : `export const getPrecheckTickets=()=>({issue:async()=>''});`,
        }));
      },
    }],
  });
  const loaded = { exports: {} as Handler };
  new Function("require", "module", "exports", bundled.outputFiles[0].text)(createRequire(`${process.cwd()}/package.json`), loaded, loaded.exports);
  return loaded.exports;
}

let skills: Handler; let check: { POST: (request: Request) => Promise<Response> };
test.before(async () => {
  skills = await load("src/app/api/extension/get-jd/skills/route.ts");
  check = await load("src/app/api/extension/get-jd/check/route.ts") as unknown as typeof check;
});
const reset = (results: unknown[][]) => { fixture.authenticated = true; fixture.fail = false; fixture.results = results; fixture.queries = 0; };
const get = (handler: Handler, url: string) => handler.GET(new Request(url, { headers: { authorization: "Bearer local" } }));
const shared = { version: "abc123", shared: [], everyday: [], aiAssistants: [], ignore: [], ambiguousRules: [] };
const backend = { id: "c1", name: "Backend", skills: { subareas: [{ name: "Go", technologies: [{ name: "Go" }] }], workPhrases: [], titleWords: ["Backend"] } };

test("skills: sends the lists and their version", async () => {
  reset([[{ value: shared }], [backend]]);
  const body = await (await get(skills, "http://localhost/api/extension/get-jd/skills")).json();
  assert.deepEqual(body, { success: true, available: true, version: "abc123", categories: [backend], shared });
});

test("skills: the same version answers unchanged without reading the lists", async () => {
  reset([[{ value: shared }]]);
  const body = await (await get(skills, "http://localhost/api/extension/get-jd/skills?version=abc123")).json();
  assert.deepEqual(body, { success: true, available: true, unchanged: true, version: "abc123" });
  assert.equal(fixture.queries, 1);
});

test("skills: no lists loaded yet means no hint, not an error", async () => {
  reset([[]]);
  const response = await get(skills, "http://localhost/api/extension/get-jd/skills");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true, available: false });
});

test("skills: signed out gets 401 and reads nothing; a database error is a plain 500", async () => {
  reset([]); fixture.authenticated = false;
  assert.equal((await get(skills, "http://localhost/api/extension/get-jd/skills")).status, 401);
  assert.equal(fixture.queries, 0);
  reset([]); fixture.fail = true;
  const failed = await get(skills, "http://localhost/api/extension/get-jd/skills");
  assert.equal(failed.status, 500);
  assert.equal((await failed.json()).success, false);
});

const candidate = { id: "p1", firstName: "Ann", lastName: "Lee", category: null, categoryId: "c1", categoryName: "Backend", label: null, labelColor: null };
const titleRows = [
  { profileId: "p1", title: "Senior Backend Engineer", startDate: "2024-01-01", endDate: null, isCurrent: true },
  { profileId: "p1", title: "Backend Engineer", startDate: "2021-01-01", endDate: "2023-01-01", isCurrent: false },
  { profileId: "p1", title: " Software Engineer ", startDate: "2019-01-01", endDate: "2021-01-01", isCurrent: false },
  { profileId: "p1", title: "Developer", startDate: "2018-01-01", endDate: "2019-01-01", isCurrent: false },
  { profileId: "p1", title: "Intern", startDate: "2017-01-01", endDate: "2018-01-01", isCurrent: false },
];
const postCheck = (scope?: string) => check.POST(new Request("http://localhost/api/extension/get-jd/check", {
  method: "POST", headers: { authorization: "Bearer local" },
  body: JSON.stringify({ ...(scope ? { scope } : {}), job: { jobUrl: "https://example.test/jobs/1", jobTitle: "Backend Engineer", company: "Example" } }),
}));

test("check (manual): each candidate comes with their newest 4 titles and years", async () => {
  reset([[candidate], titleRows]);
  const body = await (await postCheck("manual")).json();
  const sent = body.profiles[0].titles;
  assert.deepEqual(sent.map((t: { title: string }) => t.title), ["Senior Backend Engineer", "Backend Engineer", "Software Engineer", "Developer"]);
  assert.equal(sent[1].years, 2);
  assert.ok(sent[0].years > 0);
});

test("check (not manual): no titles and no titles query", async () => {
  reset([[candidate]]);
  const body = await (await postCheck()).json();
  assert.equal(body.success, true);
  assert.equal(body.profiles[0].titles, undefined);
  assert.equal(fixture.queries, 1);
});
