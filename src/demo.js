import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { selectQuery } from "./demo-query.js";

const state = JSON.parse(readFileSync(new URL("../demo/state.json", import.meta.url)));
const envs = state.projects.guestbook.envs;
const fallback = JSON.parse(JSON.stringify(state, (k, v) => k === "host" ? undefined : v));
let live, heartbeat = 0;
export const publicState = () => live || fallback;
export function update(snapshot, log) {
  heartbeat = Date.now();
  if (snapshot) {
    live = { ...snapshot, online: true };
    bus.emit("state", live);
  }
  if (log) bus.emit("log", log);
}
export function checkOffline() {
  if (live && Date.now() - heartbeat > 15000) {
    live = undefined;
    bus.emit("state", fallback);
  }
}
export const bus = new EventEmitter();
bus.setMaxListeners(0);

export function serviceLogs(project, env, service) {
  const envs = publicState().projects.guestbook.envs;
  if (project !== "guestbook" || !Object.hasOwn(envs, env) ||
      !Object.hasOwn(envs[env].services, service)) throw Error();
  return envs[env].services[service].runtimeLogs;
}

let lastProbe = 0;
export async function refreshStatus() {
  if (live || Date.now() - lastProbe < 3000) return publicState();
  await Promise.all(Object.values(fallback.projects.guestbook.envs).map(async env => {
    let healthy = false;
    try {
      // The guestbook homepage queries Postgres on every request.
      const response = await fetch("https://" + env.services.web.url, {
        redirect: "error", signal: AbortSignal.timeout(5000),
      });
      healthy = response.ok;
      await response.body?.cancel();
    } catch {}
    env.status = healthy ? "running" : "failed";
    for (const svc of Object.values(env.services)) svc.status = env.status;
  }));
  lastProbe = Date.now();
  bus.emit("state", publicState());
  return publicState();
}

let active = 0;
export async function sql(project, env, service, query) {
  const text = selectQuery(query);
  if (!text) return { ok: false, output: "Use one read-only SELECT on notes (up to 200 rows)." };
  const { default: pg } = await import("pg");
  if (active >= 4) return { busy: true, output: "Busy. Try again shortly." };
  const client = new pg.Client({
    host: envs[env].services.postgres.host, port: 443,
    ssl: true, sslnegotiation: "direct", connectionTimeoutMillis: 5000,
    database: "postgres", user: "spur_demo_reader",
    password: process.env[env === "production" ? "DEMO_PRODUCTION" : "DEMO_PREVIEW"],
  });
  client.on("error", () => client.end().catch(() => {}));
  active++;
  try {
    await client.connect();
    await client.query("BEGIN READ ONLY");
    await client.query("SET LOCAL statement_timeout = '3s'");
    const { fields, rows } = await client.query({ text, rowMode: "array", queryMode: "extended" });
    await client.query("ROLLBACK");
    const header = fields.map(f => f.name).join(" | ");
    const output = [header, ...rows.map(row => row.join(" | ")), `(${rows.length} rows)`].join("\n");
    return { ok: true, output: output.slice(0, 32000) };
  } finally {
    active--;
    await client.end();
  }
}
