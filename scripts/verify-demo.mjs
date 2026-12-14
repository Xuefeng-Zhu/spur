import assert from "node:assert/strict";

const base = process.argv[2];
const sensitive = /ARCHIL_API_KEY|DEMO_PRODUCTION|DEMO_PREVIEW|postgres(?:ql)?:\/\/[^\s:]+:[^•\s]+@|[a-f\d]{64}|"password"\s*:|Bearer [\w.-]{12,}/i;
async function check(path, method = "GET", status = 200, query) {
  const response = await fetch(new URL(path, base), {
    method, signal: AbortSignal.timeout(12000),
    headers: { "content-type": "application/json" },
    body: query && JSON.stringify({ query }),
  });
  assert.equal(response.status, status, method + " " + path);
  const body = await response.text();
  assert(!sensitive.test(body), "Sensitive content on " + path);
  return body;
}
const html = await check("/");
const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)];
assert(assets.length >= 2);
for (const [, asset] of assets) await check(asset);
const state = JSON.parse(await check("/api/state"));
assert(state.demo);
assert(!/"(?:host|sandboxId|password)"\s*:/.test(JSON.stringify(state)));
await check("/api/relay/poll", "POST", 401);
const project = "/api/projects/guestbook";
const envs = JSON.parse(await check("/api/refresh", "POST")).projects.guestbook.envs;
assert.equal(envs["pr-1"].readySeconds, 9.4);
for (const name of ["production", "pr-1"]) {
  const path = project + "/envs/" + name;
  assert.equal(envs[name].status, "running");
  for (const service of ["web", "postgres"]) {
    assert((await check(path + "/services/" + service + "/runtime-logs")).trim());
  }
  const sql = path + "/services/postgres/sql";
  for (const query of ["SELECT * FROM notes ORDER BY id DESC;", "SELECT current_database(), now();"]) {
    assert(JSON.parse(await check(sql, "POST", 200, query)).ok);
  }
  for (const query of ["SELECT 1; SELECT 2", "UPDATE notes SET name=name WHERE false", "SELECT pg_sleep(0)", "SELECT * FROM pg_authid"]) {
    await check(sql, "POST", 403, query);
  }
  for (const route of ["/fork", "/services", "/postgres", "/services/web/redeploy", "/services/web/vars"]) {
    await check(path + route, "POST", 403);
  }
  await check(path, "DELETE", 403);
  console.log(name, "health, logs, SELECT and read-only checks passed");
}
await check(project, "DELETE", 403);
await check("/api/projects", "POST", 403);
console.log("Asset and API scans passed");
