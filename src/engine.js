import { dockerPlan } from "./dockerfile.js";
import { validSha } from "./github.js";
// Spur engine: a Railway-style PaaS where every service is an Archil sandbox
// and every environment can be forked (code, processes and database) in seconds.
import { build } from "./build.js";
import { repoError, projectId } from "./repository.js";
import * as archil from "disk";
import { EventEmitter } from "node:events";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";

const DATA_DIR = process.env.SPUR_DATA_DIR || path.resolve(".spur");
const STATE_FILE = path.join(DATA_DIR, "state.json");
const APP_PORT = 8080;
const APP_IMAGE = process.env.SPUR_APP_IMAGE || "node:24-bookworm";
const PG_IMAGE = "postgres:17";
const LOCK_DIR = path.join(DATA_DIR, "write.lock");
const INACTIVE = new Set(["stopped", "exited", "failed", "deleted"]);

export const bus = new EventEmitter();
bus.setMaxListeners(100);

// ---------- state ----------
let state = { projects: {} };
let stateStamp;
let writing = false;

function readState() {
  if (writing) return;
  try {
    const file = statSync(STATE_FILE);
    const stamp = `${file.ino}:${file.mtimeMs}`;
    if (stamp !== stateStamp) {
      state = JSON.parse(readFileSync(STATE_FILE, "utf8"));
      stateStamp = stamp;
    }
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
    state = { projects: {} };
    stateStamp = undefined;
  }
}

export async function withStateWrite(fn) {
  mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  try {
    mkdirSync(LOCK_DIR, { mode: 0o700 });
  } catch (err) {
    if (err.code === "EEXIST") throw new Error("Another Spur change is in progress");
    throw err;
  }
  try {
    writeFileSync(path.join(LOCK_DIR, "owner"), String(process.pid));
    readState();
    writing = true;
    return await fn();
  } finally {
    writing = false;
    rmSync(LOCK_DIR, { recursive: true });
  }
}

function save() {
  mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  const tmp = `${STATE_FILE}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
    renameSync(tmp, STATE_FILE);
    const file = statSync(STATE_FILE);
    stateStamp = `${file.ino}:${file.mtimeMs}`;
  } finally {
    rmSync(tmp, { force: true });
  }
  bus.emit("state", publicState());
}
export function publicState() {
  readState();
  return JSON.parse(JSON.stringify(state, (k, v) => {
    if (["password", "host", "logs", "error", "resources", "snapshotId", "savedVars", "webhookSecret"].includes(k)) return undefined;
    if (k === "vars") return Object.fromEntries(Object.keys(v).map(key => [key, "••••"]));
    return v;
  }));
}
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-|-$/g, "").slice(0, 30);
const id = () => randomBytes(4).toString("hex");
const now = () => new Date().toISOString();

function getProject(p) {
  readState();
  const proj = state.projects[p];
  if (!Object.hasOwn(state.projects, p)) throw new Error(`no project ${p}`);
  return proj;
}
function getEnv(p, e) {
  const { envs } = getProject(p);
  if (!Object.hasOwn(envs, e)) throw new Error(`no environment ${e}`);
  return envs[e];
}
function sandboxName(p, e, s) {
  return `spur-${p}-${e}-${s}`.slice(0, 63);
}
export async function sandboxOf(svc) {
  if (!svc?.sandboxId) throw new Error("Service has no sandbox");
  return archil.getSandbox(svc.sandboxId);
}

async function readySandbox(svc) {
  const sb = await sandboxOf(svc);
  if (sb.status === "paused") await sb.resume();
  return sb;
}

export async function closeTransport(sb) {
  if (sb) await sb.processes?.disconnect().catch(() => {});
}

export async function availableSlots() {
  const limit = Number(process.env.SPUR_SANDBOX_LIMIT || 5);
  if (!Number.isInteger(limit) || limit < 1) throw new Error("SPUR_SANDBOX_LIMIT must be a positive integer");
  const active = (await archil.listSandboxes()).filter((sb) => !INACTIVE.has(sb.status)).length;
  return Math.min(limit, 20) - active;
}

export async function assertCapacity(needed) {
  if (!needed) return;
  const limit = Math.min(20, Number(process.env.SPUR_SANDBOX_LIMIT || 5));
  const active = limit - await availableSlots();
  if (active + needed > limit) {
    throw new Error(`Sandbox capacity: ${active}/${limit} slots used, ${needed} more required`);
  }
}

export function resourceName(name) {
  if (typeof name !== "string") throw new Error("A name is required");
  const key = slug(name);
  if (!key || Object.hasOwn(Object.prototype, key)) throw new Error(`Invalid name: ${name}`);
  return key;
}

// ---------- logs ----------
function log(ctx, line) {
  const { project, env, service, deployId } = ctx;
  line = line.slice(-1500);
  const entry = { t: now(), project, env, service, deployId, line };
  const svc = state.projects[project]?.envs[env]?.services[service];
  if (svc) {
    svc.logs = svc.logs || [];
    svc.logs.push(entry);
    if (svc.logs.length > 400) svc.logs.splice(0, svc.logs.length - 400);
  }
  bus.emit("log", { ...entry, line: redact(line, state.projects[project]?.envs[env]?.services) });
}
function redact(text, services) {
  for (const svc of Object.values(services || {})) {
    for (const value of [svc.host, svc.password, ...Object.values(svc.vars || {})]) {
      if (value) text = text.replaceAll(value, "[redacted]");
    }
  }
  return text;
}

async function run(sb, ctx, cmd, opts = {}) {
  log(ctx, `$ ${opts.label || cmd}`);
  let buf = "";
  const res = await sb.exec(cmd, {
    timeoutSeconds: opts.timeout || 600,
    env: opts.env,
    onOutput: ({ data }) => {
      buf += Buffer.from(data).toString();
      const lines = buf.split(/\r?\n/);
      buf = lines.pop().slice(-1500);
      for (const l of lines) if (l.trim()) log(ctx, l);
    },
  });
  if (buf.trim()) log(ctx, buf);
  if (res.exitCode !== 0 && !opts.allowFail) {
    throw new Error(`command failed (${res.exitCode}): ${opts.label || cmd}\n${(res.stderr || "").slice(-800)}`);
  }
  return res;
}

export function buildLogs(p, e, name) {
  const { services } = getEnv(p, e);
  return (services[name]?.logs || []).slice(-80).map(entry => ({ ...entry, line: redact(entry.line, services) }));
}

async function checkRepo(source) {
  const error = repoError(source);
  if (error) throw Error(error);
  const url = "https://api.github.com/repos/" + source.repo.slice("https://github.com/".length);
  const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(12000) })
    .catch(() => { throw Error("GitHub could not verify this repository. Try again later."); });
  if (response.status === 404) throw Error("Repository is private or does not exist. Use a public GitHub repository.");
  if (!response.ok) throw Error("GitHub could not verify this repository. Try again later.");
  const info = await response.json();
  if (info.private !== false || info.visibility !== "public") throw Error("Repository must be public.");
  if (!(info.size <= 200 * 1024)) throw Error("Repository exceeds the 200 MB limit.");
  return info.default_branch;
}

// ---------- projects ----------
export async function initRepo(data, relay = false) {
  const { repo, branch = "", rootDir = "", postgres = false } = data;
  const error = repoError(data);
  if (error) throw Error(error);
  const p = data.id ?? projectId(repo, relay, id());
  if (typeof p !== "string" || p !== resourceName(p) || state.projects[p]) throw Error("Invalid or existing project name");
  const source = { repo, branch, rootDir };
  const defaultBranch = await checkRepo(source);
  source.branch ||= defaultBranch;
  await assertCapacity(postgres ? 2 : 1);
  const project = createProject(p, { relay, repository: source, postgres });
  if (postgres) await addPostgres(p);
  await deployApp(p, "production", "web", source, true);
  return project;
}

export function createProject(name, options = {}) {
  readState();
  const p = resourceName(name);
  if (state.projects[p]) return state.projects[p];
  state.projects[p] = {
    id: p, name, createdAt: now(), ...options,
    envs: { production: { name: "production", createdAt: now(), services: {}, relay: options.relay } },
  };
  save();
  return state.projects[p];
}
export function databaseHost(p, e) {
  return dbFor(getEnv(p, e))?.host;
}

export function listProjects() {
  return publicState().projects;
}

export function ensureEnv(p, name) {
  const { envs } = getProject(p);
  const e = resourceName(name);
  if (envs[e]) return envs[e];
  envs[e] = { name: e, createdAt: now(), services: {} };
  save();
  return envs[e];
}

// ---------- postgres ----------
export async function addPostgres(p, e = "production", name = "postgres") {
  const env = getEnv(p, e);
  name = resourceName(name);
  if (env.services[name]?.sandboxId || (env.services[name] && env.services[name].type !== "postgres")) {
    throw new Error(`Service ${name} already exists`);
  }
  await assertCapacity(1);
  const ctx = { project: p, env: e, service: name, deployId: id() };
  const user = getProject(p).relay ? "spur_app" : "postgres";
  const password = randomBytes(18).toString("hex");
  env.services[name] = { name, type: "postgres", status: "deploying", createdAt: now(), user, password, logs: [] };
  save();
  let sb;
  try {
    const t0 = Date.now();
    log(ctx, `Provisioning Archil sandbox from ${PG_IMAGE}`);
    sb = await archil.createSandbox({
      name: sandboxName(p, e, name),
      baseImage: PG_IMAGE,
      vcpuCount: 1,
      memSizeMiB: 2048,
      labels: { spur: "1", project: p, env: e, service: name },
    });
    env.services[name].sandboxId = sb.id;
    save();
    log(ctx, `Sandbox ${sb.id} running in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    // Data dir lives on the sandbox's root disk (an Archil disk), so forking the
    // sandbox forks the database: memory, WAL and all.
    const setup = `set -e
PGDATA=/var/lib/postgresql/data
mkdir -p $PGDATA && chown postgres:postgres $PGDATA && chmod 700 $PGDATA
if [ ! -s $PGDATA/PG_VERSION ]; then
  echo "$PGPW" > /tmp/pw && chown postgres /tmp/pw
  gosu postgres initdb --pgdata=$PGDATA --username=postgres --pwfile=/tmp/pw --auth-local=trust --auth-host=scram-sha-256 >/dev/null
  rm /tmp/pw
  echo "listen_addresses = '*'" >> $PGDATA/postgresql.conf
  echo "host all all all scram-sha-256" >> $PGDATA/pg_hba.conf
  echo "initdb done"
fi
archil services create postgres --tcp-port 5432 -- gosu postgres postgres -D $PGDATA >/dev/null
timeout 60 bash -c 'until gosu postgres pg_isready -q; do sleep 1; done'
echo "postgres ready"`;
    await run(sb, ctx, setup, { label: "initdb + start postgres service", env: { PGPW: user === "postgres" ? password : randomBytes(24).toString("hex") } });
    if (user === "spur_app") {
      await run(sb, ctx, 'gosu postgres psql -X -v ON_ERROR_STOP=1 -c "$Q"', {
        label: "create application role",
        env: { Q: `CREATE ROLE spur_app LOGIN PASSWORD '${password}'; GRANT CREATE ON SCHEMA public TO spur_app;` },
      });
    }
    const host = await sb.exposePort(5432);
    Object.assign(env.services[name], { status: "running", host, deployedAt: now() });
    log(ctx, `Postgres reachable at ${host}:443 (TLS)`);
    save();
    return env.services[name];
  } catch (err) {
    env.services[name].status = "failed";
    log(ctx, `ERROR ${err.message}`);
    if (!getProject(p).repository) await removeSandbox(env.services[name]).catch((cleanup) => log(ctx, `ERROR Cleanup: ${cleanup.message}`));
    save();
    throw err;
  } finally {
    await closeTransport(sb);
  }
}

export async function sql(p, e, name, query) {
  const svc = getEnv(p, e).services[name];
  if (svc?.type !== "postgres") throw new Error(`${name} is not a Postgres service`);
  if (typeof query !== "string" || !query.trim()) throw new Error("A SQL query is required");
  const sb = await readySandbox(svc);
  try {
    const res = await sb.exec(`gosu postgres psql -X -P pager=off -v ON_ERROR_STOP=1 -c "$Q"`, { env: { Q: query }, timeoutSeconds: 60 });
    return { ok: res.exitCode === 0, output: (res.stdout || "") + (res.stderr || "") };
  } finally {
    await closeTransport(sb);
  }
}

// ---------- app services ----------
function packDir(dir) {
  // tarball of the source, like `railway up`
  return execFileSync("tar", ["-C", dir, "--exclude=node_modules", "--exclude=.git", "--exclude=.spur", "--exclude=.env", "--exclude=.env.*", "--exclude=.spur.env", "-czf", "-", "."], {
    maxBuffer: 512 * 1024 * 1024,
  });
}

function dbFor(env) {
  return Object.values(env.services).find((s) => s.type === "postgres" && s.host);
}

function tunnelCmd(host) {
  return `archil services delete db-tunnel >/dev/null 2>&1 || true
archil services create db-tunnel --tcp-port 5432 -- socat TCP-LISTEN:5432,fork,reuseaddr,bind=127.0.0.1 OPENSSL:${host}:443,verify=1 >/dev/null`;
}

function envFile(vars) {
  return Object.entries(vars)
    .map(([k, v]) => `export ${k}='${String(v).replace(/'/g, `'\\''`)}'`)
    .join("\n") + "\n";
}

function resolvedVars(p, e, svc) {
  const env = getEnv(p, e);
  const db = dbFor(env);
  const vars = { PORT: String(svc.port || APP_PORT), NODE_ENV: "production", SPUR_PROJECT: p, SPUR_ENVIRONMENT: e, SPUR_SERVICE: svc.name, ...(svc.vars || {}) };
  if (db) vars.DATABASE_URL = `postgresql://${db.user || "postgres"}:${db.password}@127.0.0.1:5432/postgres`;
  return vars;
}

const BUILD = `set -e
cd /app
if [ -f spur.json ]; then node -e 'const c=require("./spur.json");console.log("spur.json:",JSON.stringify(c))'; fi
if [ -f package.json ]; then
  if [ -f package-lock.json ]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi
  if node -e 'process.exit(require("./package.json").scripts?.build?0:1)'; then npm run build; fi
fi
echo "build ok"`;

const START = `cd /app && . /app/.spur.env && if [ -f spur.json ] && node -e 'process.exit(require("./spur.json").start?0:1)'; then exec sh -c "$(node -p 'require("./spur.json").start')"; elif [ -f package.json ]; then exec npm start; elif [ -f index.html ]; then exec npx -y serve -l $PORT .; else echo "no start command"; exit 1; fi`;

export function historyWith(entries, deployment) {
  return [deployment, ...entries].slice(0, 20);
}

export async function rollback(p, e, name, deployment) {
  const svc = getEnv(p, e).services[name];
  const prior = svc?.deploys?.find(d => d.id === deployment && d.status === "success");
  if (!prior?.snapshotId && !(prior?.sha && svc?.source?.repo)) throw Error("No restorable app deployment");
  return deployApp(p, e, name, undefined, false, { trigger: "rollback", sha: prior.sha, prior });
}

async function provision(p, e, svc, ctx, image) {
  log(ctx, "Provisioning Archil sandbox from " + image);
  const sb = await archil.createSandbox({
    name: sandboxName(p, e, svc.name).slice(0, 54) + "-" + id(),
    baseImage: image, vcpuCount: 2, memSizeMiB: 4096,
    labels: { spur: "1", project: p, env: e, service: svc.name },
  });
  svc.resources.push(sb.id);
  save();
  return sb;
}

// Keep stopped build disks referenced by history. Always delete running children first.
async function collect(svc, all = false) {
  const keep = new Set(all ? [] : [svc.sandboxId, ...svc.deploys.map(d => d.snapshotId)]);
  for (const sandboxId of [...svc.resources || []].reverse()) {
    if (keep.has(sandboxId)) continue;
    await removeSandbox({ sandboxId });
    svc.resources.splice(svc.resources.indexOf(sandboxId), 1);
    save();
  }
}

async function dockerBuild(sb, ctx, svc, text) {
  const plan = dockerPlan(text);
  log(ctx, "Detected Dockerfile · " + plan.image + " · port " + plan.port);
  await run(sb, ctx, "tar -czf /tmp/context.tgz -C /app .", { label: "pack Dockerfile context" });
  const chunks = [];
  let bytes = 0;
  await sb.files.downloadFile("/tmp/context.tgz", chunk => {
    bytes += chunk.byteLength;
    if (bytes > 200 * 1024 * 1024) throw Error("Repository exceeds the 200 MB limit");
    chunks.push(chunk);
  });
  await closeTransport(sb);
  await removeSandbox({ sandboxId: sb.id });
  svc.resources.splice(svc.resources.indexOf(sb.id), 1);
  save();
  const vm = await provision(ctx.project, ctx.env, svc, ctx, plan.image);
  try {
    await vm.files.uploadFile(Buffer.concat(chunks), "/tmp/context.tgz");
    await run(vm, ctx, "set -e\nmkdir -p /tmp/spur-context /opt\ntar -xzf /tmp/context.tgz -C /tmp/spur-context\n" + plan.build,
      { label: "build · Dockerfile", timeout: 240 });
    await vm.files.uploadFile(Buffer.from(plan.start), "/opt/spur-start");
    return { vm, port: plan.port };
  } catch (err) {
    await closeTransport(vm);
    throw err;
  }
}

export async function deployApp(p, e, name, source, checked = false, options = {}) {
  const env = getEnv(p, e);
  name = resourceName(name);
  const ctx = { project: p, env: e, service: name, deployId: id() };
  let svc = env.services[name];
  if (svc && svc.type !== "app") throw Error("Expected an app service");
  source ||= svc?.source;
  if (!source) throw Error("No app source specified");
  const { trigger = "manual", prior } = options;
  const sha = prior ? prior.sha : options.sha || (name === "web" ? env.pr?.sha : undefined);
  if (sha && !validSha(sha)) throw Error("Invalid commit");
  if (!svc) svc = env.services[name] = { name, type: "app", createdAt: now(), vars: {}, deploys: [], logs: [] };
  const deploy = { id: ctx.deployId, trigger, sha, status: "building", startedAt: now(), source: describeSource(source) };
  svc.deploys = historyWith(svc.deploys || [], deploy);
  svc.status = "deploying";
  svc.source = source;
  svc.resources ||= [];
  if (svc.sandboxId && !svc.resources.includes(svc.sandboxId)) svc.resources.unshift(svc.sandboxId);
  save();
  const t0 = Date.now();
  let sb;
  const candidate = { ...svc, port: APP_PORT, docker: false, vars: prior?.savedVars || svc.vars };
  try {
    await assertCapacity(1);
    if (prior?.snapshotId) {
      log(ctx, "Restoring app checkpoint · " + (prior.sha || prior.id).slice(0, 8));
      sb = await sandboxOf({ sandboxId: prior.snapshotId });
      Object.assign(deploy, { sha, message: prior.message, snapshotId: env.qa ? undefined : prior.snapshotId });
      Object.assign(candidate, { port: prior.port, docker: prior.docker });
    } else {
      if (source.repo && !checked) await checkRepo(source);
      sb = await provision(p, e, svc, ctx, APP_IMAGE);
      await uploadSource(sb, ctx, source, sha, deploy);
      const file = source.repo && await sb.exec("if [ -f /app/Dockerfile ]; then head -c 65537 /app/Dockerfile; else exit 1; fi");
      if (file && file.exitCode === 0) {
        if (file.stdout.length > 65536) throw Error("Dockerfile too large");
        const { vm, port } = await dockerBuild(sb, ctx, svc, file.stdout);
        sb = vm;
        Object.assign(candidate, { port, docker: true });
      } else await buildApp(sb, ctx, source);
      if (dbFor(env)) await run(sb, ctx, "command -v socat >/dev/null || (if command -v apk >/dev/null; then apk add --no-cache socat; else apt-get update -qq && apt-get install -y -qq socat >/dev/null; fi)", { label: "install private networking" });
      log(ctx, "Checkpointing app disk before database wiring");
      await sb.stop();
      deploy.snapshotId = sb.id;
    }
    sb = await sb.fork({ name: sandboxName(p, e, name).slice(0, 54) + "-" + id() });
    svc.resources.push(sb.id);
    save();
    await wire(sb, ctx, p, e, candidate);
    const url = await healthcheck(sb, ctx, candidate.port);
    Object.assign(deploy, { status: "success", finishedAt: now(), seconds: +((Date.now() - t0) / 1000).toFixed(1),
      checkpoint: true, savedVars: candidate.vars, docker: candidate.docker, port: candidate.port });
    Object.assign(svc, { status: "running", url, deployedAt: now(), sandboxId: sb.id, sandboxStatus: "running",
      vars: candidate.vars, docker: candidate.docker, port: candidate.port });
    if (getProject(p).linked && e === "production" && name === "web" && trigger !== "rollback")
      getProject(p).observed = deploy.sha;
    if (env.status === "failed" && Object.values(env.services).every(s => s.status === "running")) env.status = "ready";
    log(ctx, "Deployed in " + deploy.seconds + "s → https://" + url);
    save();
    return svc;
  } catch (err) {
    delete deploy.snapshotId;
    Object.assign(deploy, { status: "failed", finishedAt: now(), error: err.message });
    svc.status = svc.url ? "running" : "failed";
    log(ctx, "ERROR " + err.message);
    save();
    throw err;
  } finally {
    await closeTransport(sb);
    await collect(svc).catch(() => log(ctx, "WARN Cleanup deferred until next deployment or deletion"));
  }
}

function describeSource(src = {}) {
  if (src.repo) return `${src.repo.replace(/^https:\/\/github.com\//, "")}@${src.branch || "default"}${src.rootDir ? "/" + src.rootDir : ""}`;
  if (src.dir) return `local: ${path.basename(src.dir)}`;
  return "unknown";
}

async function uploadSource(sb, ctx, src, sha, deploy) {
  if (src.dir) {
    const tgz = packDir(src.dir);
    log(ctx, `Uploading ${path.basename(src.dir)} (${(tgz.length / 1024).toFixed(0)} KB)`);
    await sb.files.uploadFile(tgz, "/tmp/src.tgz");
    await run(sb, ctx, "mkdir -p /app && find /app -mindepth 1 -maxdepth 1 ! -name node_modules -exec rm -rf {} + && tar -xzf /tmp/src.tgz -C /app && echo unpacked", { label: "unpack source" });
  } else if (src.repo) {
    const error = repoError(src);
    if (error) throw Error(error);
    const checkout = await run(sb, ctx, `set -e
rm -rf /tmp/repo
set --
if [ -n "$BRANCH" ]; then set -- --branch "$BRANCH"; fi
export GIT_TERMINAL_PROMPT=0
if [ -n "$SHA" ]; then
  git init -q /tmp/repo
  timeout -k 1 60 git -C /tmp/repo -c http.followRedirects=false fetch --depth=1 "$REPO" "$SHA"
  git -C /tmp/repo checkout --detach "$SHA"
else
  timeout -k 1 60 git -c http.followRedirects=false clone --depth 1 "$@" -- "$REPO" /tmp/repo || {
    echo "ERROR GitHub clone failed or exceeded 60 seconds. Check repository and branch."; exit 1;
  }
fi
[ "$(du -sk --exclude=.git /tmp/repo | cut -f1)" -le 204800 ] || { echo "ERROR Repository exceeds 200 MB"; exit 1; }
sub=$(realpath -e -- "/tmp/repo/$SUBDIR") || { echo "ERROR Root directory does not exist"; exit 1; }
case "$sub/" in /tmp/repo/*) ;; *) echo "ERROR Root directory outside repository"; exit 1 ;; esac
test -d "$sub" || { echo "ERROR Expected a directory"; exit 1; }
git -C /tmp/repo log -1 --format="Checked out %H %s" | cut -c1-240
rm -rf /app /tmp/repo/.git
mkdir /app && cp -a "$sub/." /app/`,
      { label: sha ? "git fetch " + sha.slice(0, 8) : "git clone --depth 1", timeout: 70, env: { SHA: sha || "", BRANCH: src.branch || "", REPO: src.repo, SUBDIR: src.rootDir || "." } });
    const match = checkout.stdout.match(/^Checked out ([a-f0-9]{40}) ?(.*)$/m);
    if (!match || sha && match[1] !== sha) throw Error("GitHub checkout SHA mismatch");
    Object.assign(deploy, { sha: match[1], message: match[2].slice(0, 160) });
  } else throw new Error("no source");
}

async function buildApp(sb, ctx, source) {
  if (!source.repo) return run(sb, ctx, BUILD, { label: "build (npm ci && npm run build)" });
  await run(sb, ctx, build, { label: "build · detect runtime and install dependencies", timeout: 240 });
}

async function wire(sb, ctx, p, e, svc) {
  const env = getEnv(p, e);
  const db = dbFor(env);
  const vars = resolvedVars(p, e, svc);
  const start = svc.docker ? "exec sh /opt/spur-start" : svc.source?.repo ? "cd /app && . /opt/spur-env && exec bash /opt/spur-start" : START;
  await sb.files.uploadFile(Buffer.from(envFile(vars)), svc.source?.repo ? "/opt/spur-env" : "/app/.spur.env");
  let cmd = "set -e\n";
  if (db) cmd += tunnelCmd(db.host) + "\n";
  cmd += `archil services delete web >/dev/null 2>&1 || true
archil services create web --tcp-port ${svc.port || APP_PORT} -- ${svc.docker ? "sh" : "bash"} -c '${start.replace(/'/g, `'\\''`)}' >/dev/null
echo "service web started"`;
  await run(sb, ctx, cmd, { label: db ? `start web + private tunnel to ${db.name}` : "start web" });
}

async function healthcheck(sb, ctx, port = APP_PORT) {
  if (getEnv(ctx.project, ctx.env).services[ctx.service].source?.repo) {
    const host = await sb.exposePort(port);
    log(ctx, "$ healthcheck · public HTTPS");
    const until = Date.now() + 180000;
    let last;
    while (Date.now() < until) {
      try {
        const response = await fetch("https://" + host, { redirect: "manual", signal: AbortSignal.timeout(4000) });
        await response.body?.cancel();
        if (last !== response.status) log(ctx, "healthcheck: HTTP " + response.status);
        last = response.status;
        if (response.ok) return host;
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
    await run(sb, ctx, "archil services logs web | tail -30", { label: "startup logs", allowFail: true });
    throw Error("Public URL did not return HTTP 2xx within 3 minutes");
  }
  const res = await run(
    sb,
    ctx,
    `for i in $(seq 1 60); do c=$(curl --max-time 3 -s -o /dev/null -w '%{http_code}' localhost:${APP_PORT}/ || true); case "$c" in 2[0-9][0-9]) echo "healthcheck: HTTP $c"; exit 0 ;; esac; sleep 1; done; archil services logs web | tail -30; exit 1`,
    { label: "healthcheck", allowFail: true }
  );
  if (res.exitCode !== 0) throw new Error("app did not return HTTP 2xx");
  return sb.exposePort(APP_PORT);
}

export async function setVars(p, e, name, vars) {
  const svc = getEnv(p, e).services[name];
  if (svc?.type !== "app") throw new Error(`${name} is not an app service`);
  for (const [key, value] of Object.entries(vars)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || (value !== null && typeof value !== "string")) {
      throw new Error("Variables must have shell-safe names and string values");
    }
  }
  svc.vars = { ...(svc.vars || {}), ...vars };
  for (const [k, v] of Object.entries(vars)) if (v === null || v === "") delete svc.vars[k];
  save();
  if (svc.sandboxId && svc.status === "running") {
    const sb = await readySandbox(svc);
    try {
      const ctx = { project: p, env: e, service: name, deployId: id() };
      await wire(sb, ctx, p, e, svc);
      if (getEnv(p, e).relay || svc.source?.repo) await healthcheck(sb, ctx, svc.port);
    } catch (err) {
      svc.status = "failed";
      log({ project: p, env: e, service: name }, "ERROR " + err.message);
      save();
      throw err;
    } finally {
      await closeTransport(sb);
    }
  }
  return svc;
}

export async function serviceLogs(p, e, name, lines = 100) {
  const { services } = getEnv(p, e);
  const svc = services[name];
  const sb = await readySandbox(svc);
  const unit = svc.type === "postgres" ? "postgres" : "web";
  try {
    const res = await sb.exec(`archil services logs ${unit} 2>&1 | tail -${lines}`, { timeoutSeconds: 30 });
    return redact(res.stdout || "", services);
  } finally {
    await closeTransport(sb);
  }
}

// ---------- the hero: fork an environment ----------
export async function forkEnv(p, from, to, opts = {}) {
  const proj = getProject(p);
  const src = getEnv(p, from);
  const e = resourceName(to);
  if (proj.envs[e]) throw new Error(`environment ${e} exists`);
  const services = Object.values(src.services);
  for (const svc of services) if (svc.source?.repo && !opts.qa)
    await checkRepo({ ...svc.source, branch: opts.branch || svc.source.branch });
  if (!services.length || services.some((s) => !s.sandboxId || s.status !== "running")) {
    throw new Error("Deploy all services before forking this environment");
  }
  await assertCapacity(services.length);
  const t0 = Date.now();
  const env = (proj.envs[e] = { name: e, qa: opts.qa, pr: opts.pr, relay: opts.relay || undefined, forkedFrom: from, createdAt: now(), status: "forking", services: {} });
  save();
  const ctxFor = (s) => ({ project: p, env: e, service: s, deployId: id() });
  const children = [];

  // 1. Fork persistent services and prepare clean web builds.
  const results = await Promise.allSettled(
    services.map(async (s) => {
      const copy = JSON.parse(JSON.stringify(s));
      delete copy.sandboxId;
      delete copy.resources;
      delete copy.sandboxStatus;
      delete copy.host;
      delete copy.url;
      copy.logs = [];
      copy.deploys = (s.deploys || []).slice(0, 1).map((d) => ({ ...d, note: `inherited from ${from}` }));
      // Inherited records belong to the parent. Never collect or restore its resources here.
      for (const d of copy.deploys) {
        delete d.snapshotId;
        delete d.checkpoint;
        delete d.savedVars;
      }
      copy.status = "forking";
      env.services[s.name] = copy;
      const ts = Date.now();
      // A production web clone would inherit the dashboard, its secrets and
      // a running tunnel to the parent. Public forks start with clean compute.
      const clean = (opts.qa || opts.relay || s.source?.repo) && s.type === "app";
      if (clean) {
        if (!s.source?.repo && !opts.qa) {
          if (!opts.dir) throw Error("A clean app source is required");
          copy.source = { dir: opts.dir };
          copy.vars = src.relay && s.vars?.BANNER ? { BANNER: s.vars.BANNER } : {};
        }
        copy.deploys = [];
        delete copy.deployedAt;
        return { copy };
      }
      const sb = await (await sandboxOf(s)).fork({
        name: sandboxName(p, e, s.name),
        labels: { spur: "1", project: p, env: e, service: s.name, forkedFrom: from },
        wait: false,
      });
      children.push(sb);
      copy.sandboxId = sb.id;
      save();
      for (let i = 0; sb.status === "pending" && i < 120; i++) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        await sb.refresh();
      }
      if (sb.status !== "running") throw new Error(`${s.name} fork is ${sb.status}`);
      copy.forkSeconds = +((Date.now() - ts) / 1000).toFixed(1);
      if ((opts.qa || opts.relay || proj.repository) && s.type === "postgres") {
        copy.password = randomBytes(24).toString("hex");
        await run(sb, ctxFor(s.name), `gosu postgres psql -X -v ON_ERROR_STOP=1 -c "$Q"`, {
          label: "isolate preview credentials",
          env: { Q: `ALTER ROLE ${copy.user || "postgres"} PASSWORD '${copy.password}';` + (proj.repository || opts.qa ? "" : `
            ALTER ROLE spur_demo_reader NOLOGIN PASSWORD NULL;
            GRANT INSERT, UPDATE, DELETE ON public.notes TO spur_demo_reader;
            GRANT USAGE ON SEQUENCE public.notes_id_seq TO spur_demo_reader;`) },
        });
      }
      log(ctxFor(s.name), `Forked ${from}/${s.name} → sandbox ${sb.id} in ${copy.forkSeconds}s (disk + memory, copy-on-write)`);
      if (copy.type === "app" && dbFor(src)) {
        await run(sb, ctxFor(s.name), "archil services delete web && archil services delete db-tunnel", { label: "disconnect inherited app from source database" });
      }
      return { copy, sb };
    })
  );
  try {
    const failure = results.find((result) => result.status === "rejected");
    if (failure) throw failure.reason;
    return await finishFork(p, from, e, opts, env, results.map((result) => result.value), ctxFor, t0);
  } catch (err) {
    env.status = "failed";
    env.error = err.message;
    for (const s of Object.values(env.services)) {
      s.status = "failed";
      const deployment = s.deploys?.[0];
      if (deployment && !deployment.note) Object.assign(deployment, { status: "failed", finishedAt: now() });
      log(ctxFor(s.name), "ERROR " + err.message);
    }
    if (!proj.repository) await Promise.allSettled(Object.values(env.services).map(removeSandbox));
    save();
    throw err;
  } finally {
    await Promise.all(children.map(closeTransport));
  }
}

async function finishFork(p, from, e, opts, env, forked, ctxFor, t0) {
  // 2. new public hostnames for the forked services
  for (const { copy, sb } of forked) {
    if (copy.type !== "postgres") continue;
    await sb.refresh();
    const ports = await sb.listPorts();
    const fromEndpoints = (sb.endpoints || []).map((x) => ({ port: x.port ?? x.tcpPort, hostname: x.hostname }));
    const all = [...ports, ...fromEndpoints];
    copy.host = all.find((x) => x.port === 5432)?.hostname || (await sb.exposePort(5432));
  }
  const dataSeconds = +((Date.now() - t0) / 1000).toFixed(1);

  // 3. rewire apps to their own forked database, switch branch if asked
  const rewired = await Promise.allSettled(
    forked
      .filter((f) => f.copy.type === "app")
      .map(async ({ copy, sb }) => {
        const ctx = ctxFor(copy.name);
        if (opts.qa) {
          const original = getEnv(p, from).services[copy.name];
          const release = original.deploys?.find(d => d.status === "success");
          if (!release?.snapshotId && !copy.source?.repo && !copy.source?.dir) throw Error("No clean QA source");
          await deployApp(p, e, copy.name, copy.source, true, {
            trigger: "QA", sha: release?.sha,
            prior: release?.snapshotId ? { ...release, savedVars: original.vars } : undefined,
          });
          return;
        }
        if (copy.source?.repo || opts.dir) {
          if (opts.branch) copy.source = { ...copy.source, branch: opts.branch };
          await deployApp(p, e, copy.name, copy.source, true, { trigger: opts.pr ? "PR" : "manual" });
          return;
        }
        await wire(sb, ctx, p, e, copy);
        copy.url = await healthcheck(sb, ctx);
        copy.status = "running";
        log(ctx, `Live at https://${copy.url}`);
      })
  );
  const failure = rewired.find((result) => result.status === "rejected");
  if (failure) throw failure.reason;
  for (const { copy } of forked) copy.status = "running";
  Object.assign(env, { status: "ready", forkSeconds: dataSeconds, readySeconds: +((Date.now() - t0) / 1000).toFixed(1) });
  save();
  return env;
}

async function removeSandbox(svc) {
  if (svc.resources?.length) {
    await collect(svc, true);
    delete svc.sandboxId;
  }
  if (!svc.sandboxId) return;
  try {
    const sb = await sandboxOf(svc);
    if (!INACTIVE.has(sb.status)) await sb.stop();
    await sb.delete();
  } catch (err) {
    if (err.status !== 404) throw err;
  }
  delete svc.sandboxId;
  delete svc.sandboxStatus;
}

export async function deleteEnv(p, e) {
  if (e === "production") throw new Error("refusing to delete production");
  const env = getEnv(p, e);
  env.status = "deleting";
  save();
  const results = await Promise.allSettled(Object.values(env.services).map(removeSandbox));
  const failure = results.find((result) => result.status === "rejected");
  if (failure) {
    env.status = "failed";
    env.error = failure.reason.message;
    save();
    throw failure.reason;
  }
  delete getProject(p).envs[e];
  save();
}

export async function deleteProject(p) {
  const proj = getProject(p);
  // children (forks) first, production last
  for (const e of Object.keys(proj.envs).filter((x) => x !== "production").reverse()) await deleteEnv(p, e);
  const env = proj.envs.production;
  for (const s of Object.values(env.services)) {
    await removeSandbox(s);
    save();
  }
  delete state.projects[p];
  save();
}

export async function refreshStatus() {
  // reconcile sandbox status (running / paused / stopped) from Archil
  const sbs = await archil.listSandboxes();
  readState();
  const byId = Object.fromEntries(sbs.map((s) => [s.id, s]));
  for (const proj of Object.values(state.projects))
    for (const env of Object.values(proj.envs))
      for (const s of Object.values(env.services)) if (s.sandboxId) s.sandboxStatus = byId[s.sandboxId]?.status || "missing";
  bus.emit("state", publicState());
  return publicState();
}

// Operator-only secrets never enter publicState or sandbox environment variables.
export function webhookKeys(relay) {
  readState();
  return Object.fromEntries(Object.values(state.projects)
    .filter(p => p.linked && !!p.relay === relay && p.webhookSecret)
    .map(p => [p.id, p.webhookSecret]));
}

export async function setLink(id, enabled, webhook = false) {
  const p = getProject(id);
  if (!p.repository || typeof enabled !== "boolean") throw Error("Expected a repository project");
  if (enabled && !p.repository.branch) p.repository.branch = await checkRepo(p.repository);
  if (enabled && !p.linked) p.observed = p.envs.production.services.web?.deploys?.find(d => d.status === "success")?.sha;
  p.linked = enabled;
  if (!enabled) delete p.webhookSecret;
  else if (webhook) p.webhookSecret ||= randomBytes(32).toString("hex");
  save();
}

export async function applyEvent(id, event, signed = false) {
  const p = getProject(id);
  if (!p.repository || !p.linked || signed && !p.webhookSecret) throw Error("Project is not linked");
  const { number, sha, trigger, closed } = event;
  if (trigger === "push" && validSha(sha)) {
    if (p.observed === sha) return;
    await deployApp(id, "production", "web", p.repository, false, { sha, trigger });
    return;
  }
  if (trigger !== "PR" || !Number.isSafeInteger(number) || number < 1) throw Error("Invalid PR");
  const name = "pr-" + number;
  const env = p.envs[name];
  if (env && env.pr?.number !== number) throw Error("Environment name already in use");
  if (closed) {
    if (env) await deleteEnv(id, name);
    return;
  }
  if (!validSha(sha)) throw Error("Invalid PR commit");
  const pr = { number, sha, updatedAt: now(), title: String(event.title || "").slice(0, 160), url: p.repository.repo + "/pull/" + number };
  if (!env) await forkEnv(id, "production", name, { relay: p.relay, pr });
  else if (env.pr.sha === sha) {
    if (env.pr.title !== pr.title) { env.pr.title = pr.title; save(); }
    return;
  } else {
    env.pr = pr;
    save();
    await deployApp(id, name, "web", undefined, false, { sha, trigger });
  }
  if (process.env.SPUR_QA_AUTO !== "0") await qa(id, name).catch(() => console.warn("QA unavailable", id, name));
  return p.envs[name];
}

export async function qa(project, env, options) {
  readState();
  const { startQa } = await import("./qa.js");
  return startQa({ listProjects: () => state.projects, save, availableSlots, sql, forkEnv, serviceLogs, deleteEnv }, project, env, options);
}
