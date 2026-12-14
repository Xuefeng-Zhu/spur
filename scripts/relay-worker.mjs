import { scheduler } from "../src/github.js";
import { readFileSync, writeFileSync, renameSync, existsSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import * as engine from "../src/engine.js";
import { cleanup } from "./relay-cleanup.mjs";
import { owned, fixed, expires, visitor, capacity, validateJob, slots, permittedSQL } from "../src/policy.js";

const guestbookId = "guestbook";
const source = { dir: "examples/guestbook" };
const base = new URL(process.env.SPUR_PUBLIC_URL);
if (base.protocol !== "https:" || base.username || base.password) throw Error("HTTPS required");
const token = readFileSync(process.env.SPUR_RELAY_TOKEN_FILE || ".spur/relay-token", "utf8").trim();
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
const visibleProjects = () => Object.values(engine.listProjects()).filter(p => p.id === guestbookId || visitor(p));
const visibleEnv = (p, env) => visitor(p) || fixed(env.name) || owned(env);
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
    body: JSON.stringify(payload.state ? { ...payload, secrets: engine.webhookKeys(true) } : payload),
  });
  if (!response.ok) throw Error("Relay unavailable");
  return response.json();
}

// Only app output from isolated visitor sandboxes can be published verbatim.
// Keep SDK failures, sandbox identifiers and all operator logs private.
function tail(project, env, key) {
  const logs = engine.buildLogs(project, env, key).slice(-25);
  return logs.map(({ t, line }) => {
    if (line.startsWith("ERROR ") && !/^ERROR (?:Dockerfile|command failed|Public URL|Root directory|Repository|GitHub|Expected a directory)/.test(line))
      line = "ERROR Deployment failed. Check the preceding output.";
    return { t, line: line.replace(/[a-f0-9-]{36}/g, "[sandbox]").replace(/[\x00-\x1f]/g, " ").slice(-240) };
  });
}

function snapshot() {
  const projects = {};
  for (const p of visibleProjects()) {
    const { id, name, repository, createdAt, postgres, relay } = p;
    projects[id] = { linked: !!p.linked, id, name, createdAt, repository, postgres, relay, envs: snapshotEnvs(p) };
  }
  return { demo: true, projects };
}

function snapshotEnvs(p) {
  const visible = {};
  for (const env of Object.values(p.envs)) {
    if (env.qa || !visibleEnv(p, env)) continue;
    const { name, createdAt, forkedFrom, forkSeconds, readySeconds, relay } = env;
    const services = {};
    for (const key of ["web", "postgres"]) {
      const svc = env.services[key];
      if (!svc) continue;
      const { type, status, sandboxStatus, deployedAt, forkSeconds } = svc;
      const cache = svc.sandboxId;
      services[key] = {
        name: key, port: svc.port, type, status, sandboxStatus, deployedAt, forkSeconds,
        url: key === "web" && /^[0-9]{1,5}-[a-z0-9.-]+\.archil\.app$/.test(svc.url) ? svc.url : undefined,
        source: visitor(p) && key === "web" ? svc.source : undefined,
        vars: visitor(p) ? svc.vars : relay && svc.vars?.BANNER ? { BANNER: "••••" } : {},
        runtimeLogs: runtime.get(cache) || "",
        logs: visitor(p) ? tail(p.id, name, key) : progress.get(name + "/" + key) || [],
        deploys: svc.deploys?.map(({ id, status, startedAt, finishedAt, seconds, trigger, sha, message, qaStatus, docker, checkpoint }) =>
          ({ id, status, startedAt, finishedAt, seconds, trigger, sha, message, qaStatus, docker, checkpoint, source: visitor(p) ? p.repository.repo.slice("https://github.com/".length) : "guestbook" })),
      };
    }
    const status = ["forking", "deleting", "failed"].includes(env.status) ? env.status :
      Object.values(services).find(s => (s.sandboxStatus || s.status) !== "running")?.sandboxStatus ||
      Object.values(services).find(s => s.status !== "running")?.status || "running";
    visible[name] = { qaRuns: env.relay ? env.qaRuns?.slice(0, 1) : undefined, pr: env.pr, name, createdAt, forkedFrom, forkSeconds, readySeconds, relay, services, status };
  }
  return visible;
}

async function refresh() {
  await engine.refreshStatus();
  const tasks = [];
  const projects = visibleProjects();
  const ids = new Set(projects.flatMap(p => Object.values(p.envs).flatMap(e => Object.values(e.services).map(s => s.sandboxId))));
  for (const key of runtime.keys()) if (!ids.has(key)) runtime.delete(key);
  for (const key of progress.keys()) if (!engine.listProjects().guestbook.envs[key.split("/")[0]]) progress.delete(key);
  for (const p of projects) for (const env of Object.values(p.envs)) {
    if (env.qa || !visibleEnv(p, env)) continue;
    for (const svc of Object.values(env.services)) {
      if (svc.status !== "running" || svc.sandboxStatus !== "running") continue;
      tasks.push((async () => {
        const lines = await engine.serviceLogs(p.id, env.name, svc.name, 80);
        const safe = visitor(p) && svc.type === "app" ? lines.slice(-2400) : lines.split(/\r?\n/).map(line => line.match(
          /^(?:> guestbook@1\.0\.0 start$|> node server\.js$|guestbook \((?:production|pr-1|demo-[a-z0-9-]+)\) on :8080$|[\d .:-]+ UTC \[\d+\] LOG:  (?:database system is ready to accept connections|checkpoint starting: time|checkpoint complete: wrote \d+ buffers))/
        )?.[0]).filter(Boolean).slice(-12).join("\n");
        if (safe) runtime.set(svc.sandboxId, safe);
      })());
    }
  }
  await Promise.allSettled(tasks);
}

// The shared guestbook only publishes known progress labels.
engine.bus.on("log", ({ project: pid, env, service, t, line }) => {
  if (pid !== guestbookId) return;
  const label = line.match(/^(?:Forked |Uploading |Redeploying |\$ (?:install private networking|isolate preview credentials|unpack source|build|start web|healthcheck)|healthcheck: HTTP 2\d\d|Live at|Deployed in)/)?.[0];
  if (!busy || !label) return;
  const log = { env, service, t, project: pid, line: label.trim() };
  const key = env + "/" + service;
  progress.set(key, [...(progress.get(key) || []).slice(-14), log]);
  post("push", { log }).catch(() => {});
});

async function change(project, event, signed = false) {
  const projects = engine.listProjects();
  const p = projects[project];
  if (!visitor(p) || !p.linked || expires(p) <= Date.now()) throw Error("Unavailable project");
  if (event.trigger === "PR" && !event.closed) {
    const busy = capacity(projects, [{ project, action: "fork", data: { name: "pr-" + event.number } }]);
    if (busy) throw Error(busy);
  }
  await engine.applyEvent(project, event, signed);
}
const pollGithub = scheduler(engine, visitor, change);

async function execute(job) {
  const { project, action, env, data } = job;
  const projects = engine.listProjects();
  if (action === "github") {
    await change(project, data, true);
    return { ok: true };
  }
  const error = validateJob(job, projects) || (["create", "fork"].includes(action) && capacity(projects, [job]));
  if (error) return { error };
  if (action === "create") {
    await engine.initRepo(data, true);
    return { id: project };
  }
  if (action === "remove") {
    await engine.deleteProject(project);
    return { ok: true };
  }
  const all = projects[project].envs;
  const guestbook = project === guestbookId;
  if (action === "fork") {
    if (guestbook && Object.keys(all).filter(name => name.startsWith("demo-")).length >= 3)
      return { error: slots(all) || "All demo slots busy, try again later." };
    if (all[data.name]) return { error: "Name already taken" };
    const { services } = all[env];
    if (services.web?.type !== "app" || (guestbook && (Object.keys(services).length !== 2 || services.postgres?.type !== "postgres")))
      return { error: "Unexpected source services" };
    if (guestbook) for (const key of ["web", "postgres"]) progress.delete(data.name + "/" + key);
    const { name, forkSeconds, readySeconds } = await engine.forkEnv(project, env, data.name, { relay: true, ...(guestbook ? source : { branch: data.branch }) });
    return { name, forkSeconds, readySeconds };
  }
  if (action === "qa") await engine.qa(project, env, {limit: 3});
  if (action === "link") await engine.setLink(project, data.enabled);
  if (action === "rollback") await engine.rollback(project, env, "web", data.id);
  if (action === "delete") await engine.deleteEnv(project, env);
  if (action === "redeploy") await engine.deployApp(project, env, "web", guestbook ? source : undefined);
  if (action === "vars") await engine.setVars(project, env, "web", data.vars);
  if (action === "sql") {
    const sql = permittedSQL(data.query, true);
    const result = await engine.sql(project, env, "postgres",
      "BEGIN; SET LOCAL statement_timeout='3s'; SET LOCAL ROLE " + (guestbook ? "spur_demo_reader" : "spur_app") + "; " + sql + "; COMMIT;");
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
    const atLimit = err.message?.startsWith("Sandbox capacity:");
    result = { error: atLimit ? "Sandbox capacity reached. Try again later." : "Operation failed. Please retry." };
    if (/^(Repository |GitHub could not|Public URL did not)/.test(err.message)) result.error = err.message;
    else if (!atLimit && (job.action === "create" || job.action === "redeploy"))
      result.error = "Deployment failed. Check the build logs and repository settings.";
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
setInterval(() => { if (busy) tick(); }, 750);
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
    busy = true;
    await pollGithub();
    busy = false;
    await post("push", { state: snapshot() });
    const job = await post("poll", {});
    if (job.id && ["qa","github","link","rollback","create","remove","fork","redeploy","delete","vars","sql"].includes(job.action)) {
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
