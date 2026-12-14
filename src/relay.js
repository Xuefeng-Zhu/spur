import { webhook } from "./github.js";
import express from "express";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { validateJob, capacity, fixed, slots, demoName } from "./policy.js";
import { projectId } from "./repository.js";
import * as demo from "./demo.js";

const token = Buffer.from(process.env.SPUR_RELAY_TOKEN || "");
const jobs = new Map();
const buckets = new Map();
const pending = () => [...jobs.values()].filter(j => !j.result);
let wake;
function limit(req, res, group, max, window = 60000) {
  const key = group + req.clientIP;
  const now = Date.now();
  const bucket = (buckets.get(key) || []).filter(t => t > now);
  if (bucket.length >= max || buckets.size >= 20000 && !buckets.has(key)) {
    res.set("Retry-After", String(Math.ceil(((bucket[0] || now + window) - now) / 1000)));
    const messages = {
      create: "Two projects per hour per IP. Try again later.",
      fork: "Three forks per hour per IP. Try again later.",
    };
    res.status(429).json({ error: messages[group] || "Too many requests. Try again shortly." });
    return true;
  }
  buckets.set(key, [...bucket, now + window]);
  return false;
}
setInterval(() => {
  for (const [key, times] of buckets) if (times.at(-1) < Date.now()) buckets.delete(key);
  for (const [id, job] of jobs) {
    if (job.result && Date.now() > job.until) jobs.delete(id);
    else if (!job.result && Date.now() > job.until) finish(job, { error: "Job timed out. Refresh to check status." });
  }
  demo.checkOffline();
}, 2000).unref();

function finish(job, result) {
  job.result = result;
  job.until = Date.now() + 90000;
  delete job.data;
}

export function install(app) {
  app.use("/api", (req, res, next) => {
    res.set("Cache-Control", "no-store");
    const ip = req.get("x-forwarded-for")?.split(",").at(-1).trim();
    req.clientIP = isIP(ip) ? ip : req.ip;
    next();
  });
  app.use("/api/relay", (req, res, next) => {
    const supplied = Buffer.from(req.get("authorization") || "");
    const expected = Buffer.concat([Buffer.from("Bearer "), token]);
    if (token.length < 32 || supplied.length !== expected.length || !timingSafeEqual(supplied, expected))
      return res.sendStatus(401);
    next();
  }, express.json({ limit: "3mb" }));
  let secrets = {};
  const owner = id => createHmac("sha256", token).update("owner/" + id).digest("base64url");
  function queueJob(job) {
    const id = randomUUID();
    jobs.set(id, { id, ...job, until: Date.now() + 600000 });
    wake?.();
    return id;
  }
  webhook(app, () => secrets, () => demo.publicState().projects, job => {
    if (!demo.publicState().online || pending().length >= 8 || jobs.size >= 256) return false;
    return queueJob(job);
  });
  app.post("/api/relay/push", (req, res) => {
    const { state, log, id, result } = req.body;
    if (req.body.secrets) secrets = req.body.secrets;
    demo.update(state, log);
    const job = jobs.get(id);
    if (job && !job.result && result) finish(job, result);
    res.json({ ok: true });
  });
  app.post("/api/relay/poll", (req, res) => {
    wake?.();
    const send = () => {
      clearTimeout(timer);
      wake = undefined;
      const job = pending()[0];
      res.json(job ? { id: job.id, action: job.action, project: job.project, env: job.env, data: job.data } : {});
    };
    const timer = setTimeout(send, 10000);
    wake = send;
    res.on("close", () => {
      clearTimeout(timer);
      if (wake === send) wake = undefined;
    });
    if (pending().length) send();
  });
  app.use("/api", (req, res, next) => {
    if (limit(req, res, "api", 240)) return;
    if (!["GET","HEAD"].includes(req.method) && req.get("sec-fetch-site") === "cross-site")
      return res.sendStatus(403);
    next();
  }, express.json({ limit: "8kb" }));
  app.get("/api/jobs/:id", (req, res) => {
    const job = jobs.get(req.params.id);
    if (!job) return res.status(404).json({ error: "Job expired. Refresh to check status." });
    if (!job.result) return res.status(202).json({ job: job.id });
    res.status(job.result.error ? 409 : 200).json(job.result);
  });
  const base = "/api/projects/:project/envs/:env";
  function submit(action) {
    return async (req, res) => {
      const env = req.params.env;
      const data = req.body || {};
      const state = demo.publicState();
      if (action === "create" && typeof data.repo === "string" && !Object.hasOwn(data, "id"))
        data.id = projectId(data.repo, true, randomUUID().slice(0, 8));
      const project = action === "create" ? data.id : req.params.project;
      const envs = state.projects[project]?.envs;
      const deny = (error, status = 403) => res.status(status).json({ error });
      if (action === "sql") {
        if (limit(req, res, "sql", 24)) return;
        if (project === "guestbook" && fixed(env)) {
          try {
            const result = await demo.sql("guestbook", env, "postgres", data.query);
            return res.status(result.busy ? 429 : result.ok ? 200 : 403).json(result);
          } catch { return deny("Query failed or timed out", 400); }
        }
      } else if (limit(req, res, "change", 20)) return;
      if (action === "fork") {
        data.name = demoName(data.name);
        if (data.branch === "") delete data.branch;
      }
      const job = { project, action, env, data };
      const error = validateJob(job, state.projects);
      if (error) return deny(error);
      if (!state.online) return deny("Control plane offline - read-only", 503);
      const queue = pending();
      if (queue.length >= 8 || jobs.size >= 256) return deny("Queue full. Try again shortly.", 429);
      if (action === "fork") {
        const reserved = queue.filter(j => j.project === project && j.action === "fork").map(j => j.data.name);
        if (envs[data.name] || reserved.includes(data.name)) return deny("Name already taken", 409);
        const busy = project === "guestbook" && slots(envs, reserved);
        if (busy) return deny(busy, 429);
      }
      if (action === "create" && queue.some(j => j.project === project)) return deny("Name already taken", 409);
      if (action === "create" || action === "fork") {
        const busy = capacity(state.projects, [...queue, job]);
        if (busy) return deny(busy, 429);
        if (limit(req, res, action, action === "create" ? 2 : 3, 3600000)) return;
      }
      if (action === "qa" && limit(req, res, "qa", 3, 3600000)) return;
      const cookie = "spur-" + project;
      if (action === "link" && !req.get("cookie")?.split(/;\s*/).includes(cookie + "=" + owner(project)))
        return deny("Only the browser that created this project can change its GitHub link.");
      if (action === "create") res.cookie(cookie, owner(project), {
        secure: true, httpOnly: true, sameSite: "strict", maxAge: 1800000, path: "/api/projects/" + project,
      });
      res.status(202).json({ job: queueJob(job) });
    };
  }
  app.post("/api/projects", submit("create"));
  app.post("/api/projects/:project/link", submit("link"));
  app.post(base + "/services/web/rollback", submit("rollback"));
  app.delete("/api/projects/:project", submit("remove"));
  app.post(base + "/qa", submit("qa"));
  app.post(base + "/fork", submit("fork"));
  app.delete(base, submit("delete"));
  app.post(base + "/services/web/redeploy", submit("redeploy"));
  app.post(base + "/services/web/vars", submit("vars"));
  app.post(base + "/services/postgres/sql", submit("sql"));
  app.use((req, res, next) => {
    if (["GET", "HEAD"].includes(req.method) || req.method === "POST" && req.path === "/api/refresh") return next();
    res.status(403).json({ error: "Action unavailable in demo" });
  });
  app.use((err, req, res, next) => res.status(err.status === 413 ? 413 : 400).json({ error: "Invalid request" }));
}
