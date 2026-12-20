import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { resolve } from "node:path";
import { createRequire } from "node:module";

// The extension's sign-in cache (src/lib/extension-auth.ts, 2026-12-20): a successful check is
// remembered for a minute per Manager and login version, never a failed one, and it is forgotten when
// the Manager's row changes. A fake database counts the reads; nothing leaves this machine.
const managerId = "99999999-9999-4999-8999-999999999999";
const row = (overrides: Record<string, unknown> = {}) => ({
  id: managerId, role: "manager", displayName: "Test Manager", loginName: "test.manager", authVersion: 3,
  canUseApply: true, applyReviewMode: "every_step", autoSubmit: false, autoApplyApi: true, applyParallelLimit: 2, ...overrides,
});
const fixture = { reads: 0, rows: [] as unknown[][] };
(globalThis as Record<string, unknown>).__qtsSignInFixture = fixture;

type Auth = {
  createExtensionToken: (manager: { id: string; role: "manager"; displayName: string; loginName: string; authVersion: number }) => Promise<{ token: string }>;
  getExtensionManagerWithApplyAccess: (request: Request) => Promise<{ manager: { id: string }; canUseApply: boolean; applySettings: { autoSubmit: boolean } } | null>;
  forgetExtensionSignIn: (...ids: string[]) => void;
};
let auth: Auth;

test.before(async () => {
  process.env.AUTH_SECRET = "a-test-secret-that-is-at-least-32-bytes-long";
  const mocks: Record<string, string> = {
    "server-only": "",
    "@/lib/db": `export const db={select:()=>{const f=globalThis.__qtsSignInFixture;const q={};q.from=()=>q;q.where=()=>q;q.limit=async()=>{f.reads++;return f.rows.shift()||[]};return q;}};`,
  };
  const result = await build({ entryPoints: [resolve("src/lib/extension-auth.ts")], absWorkingDir: process.cwd(), tsconfig: resolve("tsconfig.json"),
    bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
    plugins: [{ name: "sign-in-fixtures", setup(builder) {
      builder.onResolve({ filter: /.*/ }, ({ path }) => path in mocks ? { path, namespace: "fixture" } : undefined);
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({ contents: mocks[path], resolveDir: process.cwd() }));
    } }],
  });
  const loaded = { exports: {} as Record<string, unknown> };
  new Function("require", "module", "exports", result.outputFiles[0].text)(createRequire(resolve("package.json")), loaded, loaded.exports);
  auth = loaded.exports as unknown as Auth;
});

const withProduction = async (work: () => Promise<void>) => {
  const before = process.env.NODE_ENV;
  (process.env as Record<string, string | undefined>).NODE_ENV = "production";
  try { await work(); } finally { (process.env as Record<string, string | undefined>).NODE_ENV = before; }
};
const tokenFor = async (authVersion: number) => (await auth.createExtensionToken({ id: managerId, role: "manager", displayName: "Test Manager", loginName: "test.manager", authVersion })).token;
const call = (token: string) => auth.getExtensionManagerWithApplyAccess(new Request("http://localhost/api/extension/x", { headers: { authorization: `Bearer ${token}` } }));

test.beforeEach(() => { fixture.reads = 0; fixture.rows = []; auth.forgetExtensionSignIn(managerId); });

test("a successful check is remembered: the next calls within a minute read nothing", async () => {
  await withProduction(async () => {
    const token = await tokenFor(3);
    fixture.rows = [[row()]];
    for (let i = 0; i < 5; i += 1) assert.equal((await call(token))?.manager.id, managerId);
    assert.equal(fixture.reads, 1);
  });
});

test("a failed check is never remembered", async () => {
  await withProduction(async () => {
    const token = await tokenFor(3);
    fixture.rows = [[], [], [row()]];
    assert.equal(await call(token), null);
    assert.equal(await call(token), null);
    assert.equal((await call(token))?.manager.id, managerId);
    assert.equal(fixture.reads, 3);
  });
});

test("a new login version (a new password) is checked at once; the old token then fails", async () => {
  await withProduction(async () => {
    const oldToken = await tokenFor(3);
    const newToken = await tokenFor(4);
    fixture.rows = [[row()], [row({ authVersion: 4 })], []];
    assert.ok(await call(oldToken));
    assert.ok(await call(newToken), "the new version reads the database");
    assert.equal(await call(oldToken), null, "the old version no longer matches what is remembered");
    assert.equal(fixture.reads, 3);
  });
});

test("forgetting a Manager reads the row afresh (a changed Apply setting counts at once here)", async () => {
  await withProduction(async () => {
    const token = await tokenFor(3);
    fixture.rows = [[row({ autoSubmit: false })], [row({ autoSubmit: true })]];
    assert.equal((await call(token))?.applySettings.autoSubmit, false);
    auth.forgetExtensionSignIn(managerId);
    assert.equal((await call(token))?.applySettings.autoSubmit, true);
    assert.equal(fixture.reads, 2);
  });
});

test("a remembered check lasts a minute, then the row is read again", async () => {
  await withProduction(async () => {
    const token = await tokenFor(3);
    fixture.rows = [[row()], [row({ canUseApply: false })]];
    const realNow = Date.now;
    try {
      assert.equal((await call(token))?.canUseApply, true);
      const later = realNow() + 61_000;
      Date.now = () => later;
      assert.equal((await call(token))?.canUseApply, false);
    } finally { Date.now = realNow; }
    assert.equal(fixture.reads, 2);
  });
});

test("outside production (development, tests) every call reads the database", async () => {
  const token = await tokenFor(3);
  fixture.rows = [[row()], [row()]];
  await call(token);
  await call(token);
  assert.equal(fixture.reads, 2);
});
