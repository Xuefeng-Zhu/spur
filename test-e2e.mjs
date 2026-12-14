// Verify the existing guestbook without provisioning or deleting any sandboxes.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { listSandboxes } from "disk";

const dashboard = process.env.SPUR_TEST_URL || "http://localhost:4400";
const project = "/api/projects/guestbook/envs";
const source = "production";
const preview = "pr-1";
const names = [source, preview];
const request = (url, options) => fetch(url, { signal: AbortSignal.timeout(20_000), ...options });
const slotIds = async () => (await listSandboxes()).map((sandbox) => sandbox.id).sort();
const initialSlots = await slotIds();

async function sql(env, query) {
  const res = await request(`${dashboard}${project}/${env}/services/postgres/sql`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query }),
  });
  assert.ok(res.ok, `${env} SQL API returned ${res.status}`);
  const result = await res.json();
  assert.ok(result.ok, `${env} query succeeded`);
  return result.output;
}

async function getApp(url, env) {
  const response = await request(url);
  assert.equal(response.status, 200, `${env} responds over HTTPS`);
  const html = await response.text();
  assert.ok(html.includes(`env: ${env}<`), `${env} identifies itself in the guestbook`);
  return html;
}

const html = await request(dashboard);
assert.equal(html.status, 200, "Dashboard serves index.html");
const asset = (await html.text()).match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
assert.ok(asset, "Dashboard references a Vite bundle");
assert.equal((await request(new URL(asset, dashboard))).status, 200, "Vite bundle loads");

const res = await request(`${dashboard}/api/refresh`, { method: "POST" });
assert.equal(res.status, 200, "Live state refresh succeeds");
const { projects } = await res.json();
const envs = projects.guestbook?.envs;
assert.ok(envs?.[source] && envs?.[preview], "Production and preview exist");
assert.equal(envs[preview].forkedFrom, source);
assert.ok(envs[preview].readySeconds > 0, "Recorded fork timing is available");
assert.equal(new Set(names.flatMap((env) => Object.values(envs[env].services).map((svc) => svc.sandboxId))).size, 4);
const urls = Object.fromEntries(names.map((env) => [env, `https://${envs[env].services.web.url}/`]));
assert.notEqual(urls[source], urls[preview], "Production and preview have distinct URLs");
await Promise.all(names.map((env) => getApp(urls[env], env)));
for (const env of names) {
  for (const name of ["web", "postgres"]) {
    const svc = envs[env].services[name];
    assert.ok(["running", "paused"].includes(svc.sandboxStatus), `${env}/${name} has live status`);
    assert.ok(!Object.hasOwn(svc, "password"), "API omits database passwords");
  }
  const notes = await sql(env, "SELECT count(*) FROM notes;");
  assert.match(notes, /^\s*[1-9]\d*\s*$/m, `${env} has guestbook data`);
}

const logs = await request(`${dashboard}${project}/${preview}/services/web/runtime-logs`);
assert.equal(logs.status, 200, "Web logs endpoint responds");
assert.ok((await logs.text()).includes(`guestbook (${preview})`), "Preview web logs contain startup");
console.log(`Dashboard, HTTPS, SQL, runtime logs, and recorded fork time (${envs[preview].readySeconds}s) verified.`);

if (process.argv.includes("--verify-write")) {
  const marker = `spur-e2e-${randomUUID()}`;
  const where = `name = 'Spur e2e' AND body = '${marker}'`;
  let contaminatedProduction = false;
  try {
    const write = await request(urls[preview], {
      method: "POST",
      body: new URLSearchParams({ name: "Spur e2e", body: marker }),
      redirect: "manual",
    });
    assert.equal(write.status, 303, "Preview accepted the note");
    const prod = await sql(source, `SELECT count(*) FROM notes WHERE ${where};`);
    contaminatedProduction = !/^\s*0\s*$/m.test(prod);
    assert.ok(!contaminatedProduction, "Preview note is absent from production Postgres");
    assert.match(await sql(preview, `SELECT count(*) FROM notes WHERE ${where};`), /^\s*1\s*$/m, "Preview note reads back from preview Postgres");
    assert.ok((await getApp(urls[preview], preview)).includes(marker), "Preview page renders the note");
    assert.ok(!(await getApp(urls[source], source)).includes(marker), "Production page excludes the note");
  } finally {
    await sql(preview, `DELETE FROM notes WHERE ${where};`);
    if (contaminatedProduction) await sql(source, `DELETE FROM notes WHERE ${where};`);
  }
  assert.match(await sql(preview, `SELECT count(*) FROM notes WHERE ${where};`), /^\s*0\s*$/m, "Preview probe was removed");
  console.log("Preview write was isolated from production and the test note was removed.");
}

assert.deepEqual(await slotIds(), initialSlots, "Sandbox inventory is unchanged");
console.log("Sandbox inventory is unchanged.");
