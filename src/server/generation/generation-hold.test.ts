// The Generation hold as a condition is always true or false, never NULL. A bare "hold > now" was NULL
// for a job with no hold (never held, or released), and "not" of NULL is NULL too, so every delete
// guarded by "not held" kept jobs nobody was making: Get JD untick and Give back refused them until
// their résumé was made (2026-12-25).
import assert from "node:assert/strict";
import Module from "node:module";
import test from "node:test";
import { alias, PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { jobs } from "@/db/schema";

async function loadHold() {
  // Next resolves "server-only" to an empty module for server code; do the same here.
  const require = Module.createRequire(__filename);
  const serverOnly = require.resolve("server-only");
  require.cache[serverOnly] = { id: serverOnly, filename: serverOnly, loaded: true, exports: {} } as NodeJS.Module;
  return import("./generation-hold");
}

const render = (query: SQL | undefined) => {
  assert.ok(query, "the condition exists");
  return new PgDialect().sqlToQuery(query);
};

test("the raw SQL hold asks for a hold first, so a job without one is simply not held", async () => {
  const { generationHeldSql } = await loadHold();
  assert.equal(
    render(generationHeldSql()).sql,
    `("jobs"."generation_lease_expires_at" is not null and "jobs"."generation_lease_expires_at" > now() and "jobs"."generation_status" <> 'completed')`,
  );
  // Another row of jobs, as the Jobs page edit tests the edited row from the statement for its other rows.
  assert.equal(
    render(generationHeldSql(alias(jobs, "edited_row"))).sql,
    `("edited_row"."generation_lease_expires_at" is not null and "edited_row"."generation_lease_expires_at" > now() and "edited_row"."generation_status" <> 'completed')`,
  );
});

test("a job's other rows change only while this row is free: a real table with its alias, not a bare alias", async () => {
  const { jobRowFree } = await loadHold();
  const jobId = "22222222-2222-4222-8222-222222222222";
  const managerId = "99999999-9999-4999-8999-999999999999";
  const free = render(jobRowFree(jobId, managerId));
  // This exact shape ran on Postgres (2026-12-25): a bare "from "edited_row"" fails there with
  // 'relation does not exist', which would have broken every Jobs page edit.
  assert.equal(
    free.sql,
    `exists (select "id" from "jobs" "this_row" where ("this_row"."id" = $1 and "this_row"."manager_id" = $2 and not ("this_row"."generation_lease_expires_at" is not null and "this_row"."generation_lease_expires_at" > now() and "this_row"."generation_status" <> 'completed')))`,
  );
  assert.deepEqual(free.params, [jobId, managerId]);
});

test("the query-builder hold is the same by this server's clock; free stays its own check", async () => {
  const { generationHeld, generationFree } = await loadHold();
  const now = new Date("2026-12-25T10:00:00.000Z");
  const held = render(generationHeld(now));
  assert.equal(
    held.sql,
    `("jobs"."generation_lease_expires_at" is not null and "jobs"."generation_lease_expires_at" > $1 and "jobs"."generation_status" <> $2)`,
  );
  assert.equal(held.params[1], "completed");
  const free = render(generationFree(now));
  assert.equal(free.sql, `("jobs"."generation_lease_expires_at" is null or "jobs"."generation_lease_expires_at" <= $1)`);
});
