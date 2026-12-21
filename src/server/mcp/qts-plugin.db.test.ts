// Generation method "ChatGPT plugin" end to end on the server: the real start, /api/mcp, heartbeat and
// complete routes, bundled with their real queries, against an in-memory PostgreSQL (PGlite), never
// DATABASE_URL. Only the sign-in, the browser lookup and the prompt text are stand-ins.
// Install the engine into the ignored verification folder (as apply-pdf-recovery.test.ts does):
// npm install --prefix .pdf-verification/task3-test-tools --no-save --package-lock=false --ignore-scripts @electric-sql/pglite
import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { build } from "esbuild";

const engine = resolve(process.env.QTS_TEST_PGLITE_PATH || ".pdf-verification/task3-test-tools/node_modules/@electric-sql/pglite/dist/index.cjs");
type Engine = {
  exec(sql: string): Promise<unknown>;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[], options?: { rowMode?: "array" | "object" }): Promise<{ rows: T[] }>;
  close(): Promise<void>;
};
type Post = (request: Request) => Promise<Response>;
// The parts of the answers and rows these tests read.
type StartAnswer = { success: boolean; delivery: string; generationId: string; prompt: string; fallbackPrompt?: string };
type HeartbeatAnswer = { success: boolean; generationStatus: string; runSaved?: boolean };
type RpcAnswer = {
  result: {
    serverInfo: { title: string };
    tools: { name: string; annotations: { readOnlyHint: boolean } }[];
    content: { text: string }[];
    isError: boolean;
  };
};
type RunRow = {
  status: string;
  composed_prompt: string;
  plugin_save_token_hash: string | null;
  plugin_save_token_expires_at: string | Date | null;
  response_json: { jobId: string };
};

const ids = {
  plugin: "11111111-1111-4111-8111-111111111111",
  page: "22222222-2222-4222-8222-222222222222",
  candidate: "33333333-3333-4333-8333-333333333333",
  pluginJob: "44444444-4444-4444-8444-444444444444",
  pageJob: "55555555-5555-4555-8555-555555555555",
};

// A V2 answer that passes the save's checks for the candidate below (as generation-output-validation.test.ts).
const answerFor = (jobId: string) => ({
  jobId,
  resume: {
    targetCompany: "Example Corp",
    applyJobTitle: "Platform Engineer",
    name: "Ana Popescu",
    title: "Software Engineer",
    contact: { location: "Brașov, Romania", email: "ana@example.com", linkedin: "https://linkedin.com/in/ana", phone: "+40 721 123 456" },
    summary: "Experienced engineer.",
    skills: [{ category: "Engineering", items: "TypeScript, PostgreSQL" }],
    experience: [{ company: "Example Labs", location: "Brașov", role: "Senior Engineer", dates: "Jan 2020 – Present", bullets: ["Built reliable systems."] }],
    education: [{ institution: "Example University", location: "", degree: "BSc", field: "Computer Science", dates: "Sep 2015 – Jun 2019" }],
  },
  coverLetter: {
    candidate: { fullName: "Ana Popescu", email: "ana@example.com", phone: "+40 721 123 456", location: "Brașov, Romania", linkedinUrl: "https://linkedin.com/in/ana" },
    targetRole: "Platform Engineer",
    targetCompany: "Example Corp",
    recipient: { name: "", title: "Hiring Manager", company: "Example Corp", address: [] },
    subject: "Application for Platform Engineer",
    salutation: "Dear Hiring Manager,",
    bodyParagraphs: ["I am applying for the Platform Engineer role."],
    closing: "Kind regards,",
    signatureName: "Ana Popescu",
  },
});

test("Generation through the QTS plugin: save token, MCP save, heartbeat and the page method unchanged", {
  skip: !existsSync(engine) && "Install the isolated PGlite test engine or set QTS_TEST_PGLITE_PATH (no production connection)",
}, async (t) => {
  const { PGlite } = createRequire(__filename)(engine) as { PGlite: new () => Engine };
  const pg = new PGlite();
  const globals = globalThis as Record<string, unknown>;
  globals.__qtsPluginTestQuery = async (sql: string, params: unknown[], method: "all" | "execute") =>
    pg.query(sql, params, { rowMode: method === "all" ? "array" : "object" });
  globals.__qtsPluginTestManager = { id: ids.plugin };
  const mocks: Record<string, string> = {
    "server-only": "",
    "@/lib/db": `import { drizzle } from "drizzle-orm/pg-proxy"; export const db = drizzle((sql, params, method) => globalThis.__qtsPluginTestQuery(sql, params, method));`,
    "@/lib/extension-auth": "export const getExtensionManager = async () => globalThis.__qtsPluginTestManager;",
    "@/server/browsers/extension-browsers": "export const resolveExtensionBrowser = async () => null;",
    "@/server/generation/manager-prompt": "export class MissingDocumentPromptError extends Error {}; export const composeGenerationPrompt = () => 'COMPOSED PROMPT'; export const getManagerGenerationSetup = async () => ({ promptTemplate: 'T', pdfTemplate: null, promptId: null });",
  };
  const bundle = await build({
    stdin: {
      contents: [
        'export { POST as start } from "@/app/api/extension/generation/start/route";',
        'export { POST as mcp } from "@/app/api/mcp/route";',
        'export { POST as heartbeat } from "@/app/api/extension/generation/heartbeat/route";',
        'export { POST as complete } from "@/app/api/extension/generation/complete/route";',
      ].join("\n"),
      resolveDir: process.cwd(),
      loader: "ts",
    },
    absWorkingDir: process.cwd(), tsconfig: resolve("tsconfig.json"),
    bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
    plugins: [{ name: "plugin-fixtures", setup(builder) {
      builder.onResolve({ filter: /.*/ }, ({ path }) => path in mocks ? { path, namespace: "fixture" } : undefined);
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({ contents: mocks[path], resolveDir: process.cwd(), loader: "ts" }));
    } }],
  });
  const loaded = { exports: {} as Record<"start" | "mcp" | "heartbeat" | "complete", Post> };
  new Function("require", "module", "exports", bundle.outputFiles[0].text)(createRequire(resolve("package.json")), loaded, loaded.exports);
  const routes = loaded.exports;

  await pg.exec(`
    create table users (id uuid primary key, role text not null, parent_user_id uuid, blocked_at timestamptz,
      generation_method text not null default 'chatgpt_page');
    create table profiles (user_id uuid primary key, first_name text, last_name text, candidate_email text, phone text,
      headline text, linkedin_url text, country text, city text, province text, address_line_1 text, postal_code text);
    create table extension_browsers (id uuid primary key, manager_id uuid, browser_key text);
    create table jobs (id uuid primary key, manager_id uuid, candidate_id uuid, job_url text, job_title text, company text,
      location text, employment_type text, workplace_type text, salary text, description text, page_text text,
      resume_local_path text, generation_prompt_id uuid, generation_status text not null default 'not_started',
      generation_lease_expires_at timestamptz, generation_browser_id uuid);
    create table educations (profile_user_id uuid, institution text, degree text, field_of_study text, location text,
      start_date date, end_date date, is_current boolean default false, description text, sort_order int default 0);
    create table experiences (profile_user_id uuid, company_name text, job_title text, location text, work_mode text,
      start_date date, end_date date, is_current boolean default false, description text, sort_order int default 0);
    create table generation_runs (id uuid primary key default gen_random_uuid(), job_id uuid, manager_id uuid not null,
      job_url text, job_title text, company text, location text, job_description text, prompt_template text,
      composed_prompt text, pdf_template text, prompt_id uuid, response_text text, response_json jsonb,
      status text not null default 'pending', failure_reason text, plugin_save_token_hash text,
      plugin_save_token_expires_at timestamptz, created_at timestamptz default now(), updated_at timestamptz default now());
    insert into users values ('${ids.plugin}', 'manager', null, null, 'chatgpt_plugin'), ('${ids.page}', 'manager', null, null, 'chatgpt_page'),
      ('${ids.candidate}', 'account', '${ids.plugin}', null, 'chatgpt_page');
    insert into profiles (user_id, first_name, last_name, candidate_email, city, country)
      values ('${ids.candidate}', 'Ana', 'Popescu', 'ana@example.com', 'Brașov', 'Romania');
    insert into experiences (profile_user_id, company_name, job_title, start_date) values
      ('${ids.candidate}', 'A', 'Engineer', '2020-01-01'), ('${ids.candidate}', 'B', 'Engineer', '2018-01-01'), ('${ids.candidate}', 'C', 'Engineer', '2016-01-01');
    insert into jobs (id, manager_id, candidate_id, job_url, job_title, company, description, generation_lease_expires_at) values
      ('${ids.pluginJob}', '${ids.plugin}', '${ids.candidate}', 'https://jobs.example/1', 'Platform Engineer', 'Example Corp', 'Build platforms.', now() + interval '5 minutes');
  `);
  const json = (body: unknown) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const start = async (jobId: string) => (await routes.start(new Request("http://qts.test/api/extension/generation/start", json({ jobId })))).json() as Promise<StartAnswer>;
  const heartbeat = async (jobId: string, generationId?: string) =>
    (await routes.heartbeat(new Request("http://qts.test/api/extension/generation/heartbeat", json({ jobId, ...(generationId ? { generationId } : {}) })))).json() as Promise<HeartbeatAnswer>;
  let rpcId = 0;
  const mcp = async (method: string, params?: unknown) => {
    const response = await routes.mcp(new Request("http://qts.test/api/mcp", json({ jsonrpc: "2.0", id: ++rpcId, method, ...(params ? { params } : {}) })));
    return { status: response.status, body: await response.json() as RpcAnswer };
  };
  const callTool = async (name: string, args: Record<string, unknown>) => {
    const { body } = await mcp("tools/call", { name, arguments: args });
    return { text: String(body.result.content[0].text), isError: body.result.isError as boolean };
  };
  const save = (args: Record<string, unknown>) => callTool("save_generation", args);
  const getTask = (args: Record<string, unknown>) => callTool("get_generation_task", args);
  const runRow = async (id: string) => (await pg.query<RunRow>("select * from generation_runs where id = $1", [id])).rows[0];
  const tokenIn = (prompt: string) => /saveToken: ([A-Za-z0-9_-]{43})/.exec(prompt)?.[1] ?? "";

  try {
    await t.test("ChatGPT connects: initialize, the initialized notification, and two tools", async () => {
      const init = await mcp("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "chatgpt", version: "1" } });
      assert.equal(init.status, 200);
      assert.equal(init.body.result.serverInfo.title, "QTS Resume Generator");
      const notified = await routes.mcp(new Request("http://qts.test/api/mcp", json({ jsonrpc: "2.0", method: "notifications/initialized" })));
      assert.equal(notified.status, 202);
      const listed = await mcp("tools/list");
      const tools = listed.body.result.tools;
      assert.deepEqual(tools.map((tool) => tool.name), ["get_generation_task", "save_generation"]);
      assert.equal(tools[0].annotations.readOnlyHint, true, "reading the task is honestly read-only");
      assert.equal(tools[1].annotations.readOnlyHint, false, "a save is honestly a write");
      const parseError = await routes.mcp(new Request("http://qts.test/api/mcp", { method: "POST", body: "{not json" }));
      assert.equal(parseError.status, 400);
    });

    let generationId = "";
    let token = "";
    await t.test("start: a plugin Manager's run gets a save token; only its hash is kept", async () => {
      const started = await start(ids.pluginJob);
      assert.equal(started.success, true);
      assert.equal(started.delivery, "plugin");
      generationId = started.generationId;
      token = tokenIn(started.prompt);
      assert.equal(token.length, 43);
      // The chat gets only a short message: it turns the plugin on and names the run, never the prompt.
      assert.match(started.prompt, /^\$qts-resume-generator QTS GENERATION JOB\n/);
      assert.ok(started.prompt.includes(`Call get_generation_task with generationId: ${generationId} and saveToken: ${token}.`));
      assert.ok(started.prompt.includes("If you cannot use the QTS Resume Generator plugin, reply with only: QTS plugin unavailable."));
      assert.equal(started.prompt.includes("COMPOSED PROMPT"), false, "the full prompt is not in the chat message");
      // The full prompt, sent in the chat only when the plugin cannot be used.
      const fallback = started.fallbackPrompt ?? "";
      assert.match(fallback, /^COMPOSED PROMPT\n\nSAVE WITH THE QTS RESUME GENERATOR PLUGIN/);
      // The tag that turns the plugin on in a new chat (no + menu needed).
      assert.ok(fallback.includes("use $qts-resume-generator: call its save_generation tool"));
      // One order only: the plugin lines replace "return the JSON in the chat" (the Page method keeps it).
      assert.ok(fallback.includes("This replaces every instruction above to return or write the JSON object in this chat."));
      assert.equal(tokenIn(fallback), token);
      const row = await runRow(generationId);
      assert.equal(row.composed_prompt, "COMPOSED PROMPT", "the saved prompt never holds the token");
      assert.match(row.plugin_save_token_hash ?? "", /^[0-9a-f]{64}$/);
      assert.equal(JSON.stringify(row).includes(token), false, "the token itself is not stored");
      assert.ok(new Date(row.plugin_save_token_expires_at ?? 0).getTime() > Date.now() + 25 * 60 * 1000);
    });

    await t.test("get_generation_task gives the run's full prompt only with its own token", async () => {
      const task = await getTask({ generationId, saveToken: token });
      assert.equal(task.isError, false);
      assert.match(task.text, new RegExp(`^QTS GENERATION TASK for generationId ${generationId}\\.`));
      assert.ok(task.text.includes("\n\nCOMPOSED PROMPT\n\nSAVE WITH THE QTS RESUME GENERATOR PLUGIN"), "the prompt, then the save instructions");
      assert.ok(task.text.includes(`- saveToken: ${token}`));
      const wrong = await getTask({ generationId, saveToken: "A".repeat(43) });
      assert.equal(wrong.isError, true);
      assert.match(wrong.text, /^Not available: this generationId and saveToken are not valid/);
      assert.equal(wrong.text.includes("COMPOSED PROMPT"), false);
      const malformed = await getTask({ generationId: "x", saveToken: token });
      assert.equal(malformed.text, wrong.text);
      assert.equal((await runRow(generationId)).status, "pending", "reading changes nothing");
    });

    await t.test("a wrong, malformed or another run's token saves nothing and says nothing about the run", async () => {
      const wrong = await save({ generationId, saveToken: "A".repeat(43), document: answerFor(ids.pluginJob) });
      assert.equal(wrong.isError, true);
      assert.match(wrong.text, /^Not saved: this generationId and saveToken are not valid/);
      const malformed = await save({ generationId, saveToken: "short", document: answerFor(ids.pluginJob) });
      assert.equal(malformed.text, wrong.text);
      const otherRun = await save({ generationId: ids.page, saveToken: token, document: answerFor(ids.pluginJob) });
      assert.equal(otherRun.text, wrong.text);
      assert.equal((await runRow(generationId)).status, "pending");
    });

    await t.test("a document that needs fixing is refused with the reason, and the token still works", async () => {
      const missingJobId = await save({ generationId, saveToken: token, document: { ...answerFor(ids.pluginJob), jobId: "x" } });
      assert.equal(missingJobId.isError, true);
      assert.match(missingJobId.text, /"jobId": "44444444-4444-4444-8444-444444444444"/);
      assert.match(missingJobId.text, /call save_generation again with the same generationId and saveToken/);
      const notJson = await save({ generationId, saveToken: token, document: "not json" });
      assert.match(notJson.text, /^Not saved: document must be the complete JSON object/);
      const row = await runRow(generationId);
      assert.equal(row.status, "pending");
      assert.notEqual(row.plugin_save_token_hash, null, "a refused save keeps the token");
    });

    await t.test("the heartbeat says the run is not saved yet", async () => {
      const beat = await heartbeat(ids.pluginJob, generationId);
      assert.equal(beat.success, true);
      assert.equal(beat.generationStatus, "processing");
      assert.equal(beat.runSaved, false);
      const plain = await heartbeat(ids.pluginJob);
      assert.equal("runSaved" in plain, false, "a page-method heartbeat answers as before");
    });

    await t.test("a right save completes the run and spends the token; the heartbeat then says saved", async () => {
      const ok = await save({ generationId, saveToken: token, document: JSON.stringify(answerFor(ids.pluginJob)) });
      assert.equal(ok.isError, false);
      assert.match(ok.text, /^Saved\./);
      const row = await runRow(generationId);
      assert.equal(row.status, "completed");
      assert.equal(row.plugin_save_token_hash, null);
      assert.equal(row.plugin_save_token_expires_at, null);
      assert.equal(row.response_json.jobId, ids.pluginJob);
      const again = await save({ generationId, saveToken: token, document: answerFor(ids.pluginJob) });
      assert.match((await getTask({ generationId, saveToken: token })).text, /^Not available: /, "a spent token reads nothing");
      assert.match(again.text, /^Not saved: this generationId and saveToken are not valid/, "a spent token saves nothing");
      assert.equal((await heartbeat(ids.pluginJob, generationId)).runSaved, true);
      // The extension's own save of the same run (page fallback) finds it already completed.
      const late = await routes.complete(new Request("http://qts.test/api/extension/generation/complete", json({ generationId, responseText: "{}", responseJson: answerFor(ids.pluginJob) })));
      assert.equal(late.status, 404);
    });

    const refusals: Array<[string, string]> = [
      ["the token expired", "update generation_runs set plugin_save_token_expires_at = now() - interval '1 second'"],
      ["no Chrome holds the job any more", "update jobs set generation_lease_expires_at = now() - interval '1 second'"],
      ["the Manager was switched back to the page", `update users set generation_method = 'chatgpt_page' where id = '${ids.plugin}'`],
      ["the Manager was blocked", `update users set blocked_at = now() where id = '${ids.plugin}'`],
    ];
    for (const [reason, change] of refusals) {
      await t.test(`nothing is saved when ${reason}`, async () => {
        await pg.exec(`update users set generation_method = 'chatgpt_plugin', blocked_at = null where id = '${ids.plugin}';
          update jobs set generation_lease_expires_at = now() + interval '5 minutes';`);
        const started = await start(ids.pluginJob);
        const fresh = tokenIn(started.prompt);
        await pg.exec(change);
        const refused = await save({ generationId: started.generationId, saveToken: fresh, document: answerFor(ids.pluginJob) });
        assert.equal(refused.isError, true);
        assert.match(refused.text, /^Not saved: this generationId and saveToken are not valid/);
        assert.equal((await runRow(started.generationId)).status, "pending");
        assert.match((await getTask({ generationId: started.generationId, saveToken: fresh })).text, /^Not available: /, "nor is the task given");
      });
    }

    await t.test("a page-method Manager's run has no token and reads the page, as before", async () => {
      await pg.exec(`update users set blocked_at = null, generation_method = 'chatgpt_page' where id = '${ids.plugin}';
        update users set parent_user_id = '${ids.page}' where id = '${ids.candidate}';
        insert into jobs (id, manager_id, candidate_id, job_url, job_title, company, description, generation_lease_expires_at) values
          ('${ids.pageJob}', '${ids.page}', '${ids.candidate}', 'https://jobs.example/2', 'Platform Engineer', 'Example Corp', 'Build platforms.', now() + interval '5 minutes');`);
      globals.__qtsPluginTestManager = { id: ids.page };
      const started = await start(ids.pageJob);
      assert.equal(started.delivery, "page");
      assert.equal(started.prompt, "COMPOSED PROMPT");
      assert.equal(started.fallbackPrompt, undefined);
      assert.equal((await runRow(started.generationId)).plugin_save_token_hash, null);
      const saved = await routes.complete(new Request("http://qts.test/api/extension/generation/complete", json({ generationId: started.generationId, responseText: JSON.stringify(answerFor(ids.pageJob)), responseJson: answerFor(ids.pageJob) })));
      assert.equal(saved.status, 200);
      assert.deepEqual(await saved.json(), { success: true, generationId: started.generationId, status: "completed", parsed: true });
    });
  } finally {
    await pg.close();
  }
});
