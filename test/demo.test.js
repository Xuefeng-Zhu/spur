import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { demoName, validate, permittedSQL, slots, lifetime } from "../src/policy.js";

const createdAt = new Date().toISOString();
const envs = {
  production: { name: "production" },
  "pr-1": { name: "pr-1" },
  "demo-local": { name: "demo-local" },
  "demo-live": { name: "demo-live", relay: true, createdAt },
};
const rejected = (env, action, data = {}) => validate({ env, action, data }, envs);

test("mutations require worker ownership, not just a prefix", () => {
  for (const env of ["production", "pr-1", "demo-local", "__proto__", "unknown"]) {
    for (const action of ["delete", "redeploy", "vars", "sql"]) assert(rejected(env, action));
  }
  assert(!rejected("demo-live", "delete"));
  assert(!rejected("demo-live", "redeploy"));
  assert(rejected("demo-live", "redeploy", { repo: "other" }));
  assert(rejected("demo-live", "redeploy", { dir: "../" }));
  assert(!rejected("demo-live", "vars", { vars: { BANNER: "Test" } }));
  for (const vars of [{ BANNER: "x".repeat(121) }, { NODE_OPTIONS: "x" }, { BANNER: "a", PATH: "x" }])
    assert(rejected("demo-live", "vars", { vars }));
});

test("fork names, reservation counting and expiry", () => {
  assert.equal(demoName(" Demo-My Project!!"), "demo-my-project");
  assert.equal(demoName("production"), "demo-production");
  assert.equal(demoName("..."), undefined);
  for (const env of ["production", "pr-1", "demo-live"]) {
    assert(!rejected(env, "fork", { name: "demo-test" }));
    assert(rejected(env, "fork", { name: "demo-test", branch: "other" }));
    assert(rejected(env, "fork", { name: "production" }));
  }
  assert(!slots(envs, ["demo-live", "demo-next"]));
  assert.match(slots(envs, ["demo-next", "demo-third"]), /busy.*30 min/);
  assert.equal(lifetime, 1800000);
});

test("SQL accepts literal notes edits on previews only", () => {
  for (const q of ["SELECT * FROM notes ORDER BY id DESC;", "SELECT count(*) FROM public.notes", "SELECT now()"])
    assert(permittedSQL(q, false));
  for (const q of ["INSERT INTO notes(name,body) VALUES ('a','it''s ok');",
    "UPDATE notes SET name='a', body='b' WHERE id=1", "delete from notes where name='a'"]) {
    assert(!permittedSQL(q, false));
    assert(permittedSQL(q, true));
  }
  for (const q of ["CREATE TABLE t(i int)", "SELECT * FROM pg_authid", "SELECT pg_sleep(5)",
    "SELECT 1; SELECT 2", "DELETE FROM notes; DROP TABLE notes", "DELETE FROM other",
    "UPDATE notes SET body=now()", "INSERT INTO notes(name,body) VALUES ('a','b'); COMMIT",
    "SELECT * FROM notes -- comment", "SELECT name FROM notes WHERE id IN (SELECT id FROM notes)"])
    assert(!permittedSQL(q, true));
});

test("browser state omits database credentials, hosts and raw logs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "spur-test-"));
  process.env.SPUR_DATA_DIR = dir;
  try {
    writeFileSync(join(dir, "state.json"), JSON.stringify({ projects: {
      example: { host: "private", password: "private", logs: ["private"], vars: { BANNER: "private" },
        webhookSecret: "private", resources: ["private"], deploys: [{ snapshotId: "private", savedVars: { TOKEN: "private" } }] },
    }}));
    const engine = await import("../src/engine.js");
    assert(!JSON.stringify(engine.publicState()).includes("private"));
  } finally { rmSync(dir, { recursive: true }); }
});

test("restart cleanup uses persisted creation time and protects unrelated environments", async () => {
  const { cleanup } = await import("../scripts/relay-cleanup.mjs");
  const state = structuredClone(envs);
  const engine = {
    listProjects: () => ({ guestbook: { envs: structuredClone(state) } }),
    withStateWrite: fn => fn(),
    deleteEnv: async (project, name) => { delete state[name]; },
  };
  const expiry = Date.parse(createdAt) + lifetime;
  await cleanup(engine, expiry - 1);
  assert(state["demo-live"]);
  await cleanup(engine, expiry);
  assert.deepEqual(Object.keys(state), ["production", "pr-1", "demo-local"]);
  state["demo-live"] = { ...envs["demo-live"], status: "forking" };
  await cleanup(engine, expiry - 1);
  assert(!state["demo-live"]);
});
