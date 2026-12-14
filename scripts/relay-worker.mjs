import { readFileSync, writeFileSync, renameSync, existsSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import * as engine from "../src/engine.js";
import { cleanup } from "./relay-cleanup.mjs";
import { owned, fixed, validate, slots, permittedSQL } from "../src/policy.js";

const project = "guestbook";
const source = { dir: "examples/guestbook" };
const base = new URL(process.env.SPUR_PUBLIC_URL);
if (base.protocol !== "https:" || base.username || base.password) throw Error("HTTPS required");
const token = readFileSync(".spur/relay-token", "utf8").trim();
if (!/^[a-f0-9]{64}$/.test(token)) throw Error("Invalid relay configuration");
// Linux abstract socket is released even after SIGKILL.
const lock = createServer(socket => socket.destroy());
lock.listen("\0spur-relay-" + process.getuid());
try { await once(lock, "listening"); } catch { console.error("Worker already running"); process.exit(1); }
// Only reclaim a lock left by our own previous, now disconnected instance.
const owner = ".spur/write.lock/owner";
if (existsSync(owner) && existsSync(".spur/worker.pid") &&
    readFileSync(owner, "utf8") === readFileSync(".spur/worker.pid", "utf8")) {
  rmSync(".spur/write.lock", { recursive: true });
}
writeFileSync(".spur/worker.pid", String(process.pid));
const envs = () => engine.listProjects()[project].envs;
const runtime = new Map();
const progress = new Map();
let busy = false;
const journal = ".spur/relay-jobs.json";
const recent = new Map();
const history = existsSync(journal) ? JSON.parse(readFileSync(journal)) : {};
function record(id, result) {
  history[id] = { time: Date.now(), result };
  for (const key in history) if (history[key].time < Date.now() - 86400000) delete history[key];
  writeFileSync(journal + ".tmp", JSON.stringify(history), { mode: 0o600 });
  renameSync(journal + ".tmp", journal);
}

async function post(route, payload) {
  const response = await fetch(new URL("/api/relay/" + route, base), {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(20000),
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!response.ok) throw Error("Relay unavailable");
  return response.json();
}

function snapshot() {
  const visible = {};
  for (const env of Object.values(envs())) {
    if (!fixed(env.name) && !owned(env)) continue;
    const { name, createdAt, forkedFrom, forkSeconds, readySeconds, relay } = env;
    const services = {};
    for (const key of ["web", "postgres"]) {
      const svc = env.services[key];
      if (!svc) continue;
      const { type, status, sandboxStatus, deployedAt, forkSeconds } = svc;
      const cache = svc.sandboxId;
      services[key] = {
        name: key, type, status, sandboxStatus, deployedAt, forkSeconds,
        url: key === "web" && /^8080-[a-z0-9.-]+\.archil\.app$/.test(svc.url) ? svc.url : undefined,
        vars: relay && svc.vars?.BANNER ? { BANNER: "••••" } : {},
        runtimeLogs: runtime.get(cache) || "",
        logs: progress.get(name + "/" + key) || [],
        deploys: svc.deploys?.slice(0, 4).map(({ id, status, startedAt, finishedAt, seconds }) =>
          ({ id, status, startedAt, finishedAt, seconds, source: "guestbook" })),
      };
    }
    const status = ["forking", "deleting", "failed"].includes(env.status) ? env.status :
      Object.values(services).find(s => (s.sandboxStatus || s.status) !== "running")?.sandboxStatus ||
      Object.values(services).find(s => s.status !== "running")?.status || "running";
    visible[name] = { name, createdAt, forkedFrom, forkSeconds, readySeconds, relay, services, status };
  }
  return { demo: true, projects: { guestbook: { id: project, name: project, envs: visible } } };
}

async function refresh() {
  await engine.refreshStatus();
  const tasks = [];
  const ids = new Set(Object.values(envs()).flatMap(e => Object.values(e.services).map(s => s.sandboxId)));
  for (const key of runtime.keys()) if (!ids.has(key)) runtime.delete(key);
  for (const key of progress.keys()) if (!envs()[key.split("/")[0]]) progress.delete(key);
  for (const env of Object.values(envs())) {
    if (!fixed(env.name) && !owned(env)) continue;
    for (const svc of Object.values(env.services)) {
      if (svc.status !== "running" || svc.sandboxStatus !== "running") continue;
      tasks.push((async () => {
        const lines = await engine.serviceLogs(project, env.name, svc.name, 80);
        const safe = lines.split(/\r?\n/).map(line => line.match(
          /^(?:> guestbook@1\.0\.0 start$|> node server\.js$|guestbook \((?:production|pr-1|demo-[a-z0-9-]+)\) on :8080$|[\d .:-]+ UTC \[\d+\] LOG:  (?:database system is ready to accept connections|checkpoint starting: time|checkpoint complete: wrote \d+ buffers))/
        )?.[0]).filter(Boolean).slice(-12).join("\n");
        if (safe) runtime.set(svc.sandboxId, safe);
      })());
    }
  }
  await Promise.allSettled(tasks);
}

// Never forward shell output, errors or command arguments.
engine.bus.on("log", ({ env, service, t, line }) => {
  const label = line.match(/^(?:Forked |Uploading |Redeploying |\$ (?:install private networking|isolate preview credentials|unpack source|build|start web|healthcheck)|healthcheck: HTTP 2\d\d|Live at|Deployed in)/)?.[0];
  if (!busy || !label) return;
  const log = { env, service, t, project, line: label.trim() };
  const key = env + "/" + service;
  progress.set(key, [...(progress.get(key) || []).slice(-14), log]);
  post("push", { log }).catch(() => {});
});

async function execute(job) {
  const { action, env, data } = job;
  const all = envs();
  const error = validate(job, all);
  if (error) return { error };
  if (action === "fork") {
    if (Object.keys(all).filter(name => name.startsWith("demo-")).length >= 3)
      return { error: slots(all) || "All demo slots busy, try again later." };
    if (all[data.name]) return { error: "Name already taken" };
    const { services } = all[env];
    if (Object.keys(services).length !== 2 || services.web?.type !== "app" || services.postgres?.type !== "postgres")
      return { error: "Unexpected source services" };
    for (const key of ["web", "postgres"]) progress.delete(data.name + "/" + key);
    const { name, forkSeconds, readySeconds } = await engine.forkEnv(project, env, data.name, { relay: true, ...source });
    return { name, forkSeconds, readySeconds };
  }
  if (action === "delete") await engine.deleteEnv(project, env);
  if (action === "redeploy") await engine.deployApp(project, env, "web", source);
  if (action === "vars") await engine.setVars(project, env, "web", data.vars);
  if (action === "sql") {
    const sql = permittedSQL(data.query, true);
    const result = await engine.sql(project, env, "postgres",
      "BEGIN; SET LOCAL statement_timeout='3s'; SET LOCAL ROLE spur_demo_reader; " + sql + "; COMMIT;");
    if (!result.ok) return { error: "Notes query failed or timed out" };
    return { ok: true, output: result.output.slice(0, 32000) };
  }
  return { ok: true };
}

async function handle(job) {
  if (!/^[0-9a-f-]{36}$/.test(job.id)) throw Error();
  if (history[job.id]) return recent.get(job.id) || history[job.id].result;
  // Record before effects. An interrupted job must never repeat a write.
  record(job.id, { error: "Interrupted. Refresh to check status." });
  let result;
  try {
    result = await engine.withStateWrite(() => execute(job));
  } catch (err) {
    const capacity = err.message?.startsWith("Sandbox capacity:");
    result = { error: capacity ? "Sandbox capacity reached. Try again later." : "Operation failed. Please retry." };
    console.warn("Operation failed", err.name, err.status || "");
  }
  // Do not persist note contents. Keep completed output in memory for retries.
  record(job.id, job.action === "sql" && result.ok ? { ok: true, output: "Completed" } : result);
  recent.set(job.id, result);
  setTimeout(() => recent.delete(job.id), 300000).unref();
  return result;
}

let pushing = false, refreshing = false;
async function tick() {
  if (pushing) return;
  pushing = true;
  try { await post("push", { state: snapshot() }); } catch {} finally { pushing = false; }
}
// Keep the public fallback until the initial sandbox inventory and log
// collection finish. Do not replace it with empty startup snapshots.
await cleanup(engine);
await refresh().catch(() => {});
setInterval(tick, 3000);
function reconcile() {
  if (refreshing || busy) return;
  refreshing = true;
  refresh().catch(() => {}).finally(() => { refreshing = false; });
}
setInterval(reconcile, 8000);
let delay = 1000;
for (;;) {
  try {
    await cleanup(engine);
    await post("push", { state: snapshot() });
    const job = await post("poll", {});
    if (job.id && ["fork","redeploy","delete","vars","sql"].includes(job.action)) {
      busy = true;
      const result = await handle(job);
      await post("push", { id: job.id, result, state: snapshot() });
      console.log(new Date().toISOString(), job.action, result.error ? "failed" : "completed");
    }
    delay = 1000;
  } catch {
    console.warn("Relay disconnected. Retrying.");
    await sleep(delay);
    delay = Math.min(30000, delay * 2);
  } finally { busy = false; }
}
