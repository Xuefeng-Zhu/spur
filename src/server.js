import { webhook, scheduler } from "./github.js";
import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
const demo = process.env.SPUR_DEMO === "1";
const S = demo ? await import("./demo.js") : await import("./engine.js");

const app = express();
if (demo) {
  app.disable("x-powered-by");
  (await import("./relay.js")).install(app);
} else {
  const queue = [];
  webhook(app, () => S.webhookKeys(false), S.listProjects, job => queue.length < 32 && queue.push(job));
  const poll = scheduler(S, p => !p.relay, S.applyEvent);
  let busy = false;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      if (!queue.length) await poll();
      else await S.withStateWrite(() => {
        const { project, data } = queue.shift();
        return S.applyEvent(project, data, true);
      });
    } catch (err) { console.warn("GitHub job deferred", err.name); }
    finally { busy = false; }
  }, 2000);
  app.use(express.json({ limit: "1mb" }));
}
const root = path.dirname(fileURLToPath(import.meta.url));

// Job progress is streamed over SSE while the request waits for the outcome.
async function job(res, fn, result = () => ({ ok: true })) {
  try {
    const value = await S.withStateWrite(fn);
    res.json(result(value));
  } catch (err) {
    res.status(409).json({ error: err.message });
  }
}

app.get("/api/state", (req, res) => res.json(S.publicState()));
if (!demo) {
  app.post("/api/projects", (req, res) =>
    job(res, () => Object.hasOwn(req.body, "repo") ? S.initRepo(req.body) : S.createProject(req.body.name), (project) => S.listProjects()[project.id])
  );
  app.get("/api/projects/:p/envs/:e/services/:s/build-logs", (req, res) => {
    try { res.json(S.buildLogs(req.params.p, req.params.e, req.params.s)); }
    catch { res.sendStatus(404); }
  });
  app.post("/api/projects/:p/link", (req, res) => job(res, () => S.setLink(req.params.p, req.body.enabled, true)));
  app.post("/api/projects/:p/envs/:e/services/:s/rollback", (req, res) =>
    job(res, () => S.rollback(req.params.p, req.params.e, req.params.s, req.body.id)));
  app.delete("/api/projects/:p", (req, res) => job(res, () => S.deleteProject(req.params.p)));
  app.post("/api/projects/:p/envs/:e/qa", (req, res) =>
    job(res, () => S.qa(req.params.p, req.params.e, { limit: req.body?.scenarios, llm: req.body?.llm === false ? null : undefined }), run => run));
  app.post("/api/projects/:p/envs/:e/postgres", (req, res) => job(res, () => S.addPostgres(req.params.p, req.params.e, req.body.name || "postgres")));
  app.post("/api/projects/:p/envs/:e/services", (req, res) => {
    const { name, repo, branch, rootDir, dir } = req.body;
    job(res, () => S.deployApp(req.params.p, req.params.e, name || "web", repo ? { repo, branch, rootDir } : { dir }));
  });
  app.post("/api/projects/:p/envs/:e/services/:s/redeploy", (req, res) => job(res, () => S.deployApp(req.params.p, req.params.e, req.params.s)));
  app.post("/api/projects/:p/envs/:e/services/:s/vars", (req, res) => job(res, () => S.setVars(req.params.p, req.params.e, req.params.s, req.body.vars || {})));
  app.post("/api/projects/:p/envs/:e/services/:s/sql", async (req, res) => {
    try {
      const result = await S.sql(req.params.p, req.params.e, req.params.s, req.body.query);
      res.json(result);
    } catch (e) {
      res.status(500).json({ ok: false, output: e.message });
    }
  });
  app.post("/api/projects/:p/envs/:e/fork", (req, res) =>
    job(
      res,
      () => S.forkEnv(req.params.p, req.params.e, req.body.name, { branch: req.body.branch || undefined }),
      (env) => ({ name: env.name, forkSeconds: env.forkSeconds, readySeconds: env.readySeconds })
    )
  );
  app.delete("/api/projects/:p/envs/:e", (req, res) => job(res, () => S.deleteEnv(req.params.p, req.params.e)));
}
app.get("/api/projects/:p/envs/:e/services/:s/runtime-logs", async (req, res) => {
  try {
    res.type("text").send(await S.serviceLogs(req.params.p, req.params.e, req.params.s, 150));
  } catch (e) {
    res.status(500).send(demo ? "Logs unavailable" : e.message);
  }
});
let refreshInFlight;
function refresh() {
  refreshInFlight ??= S.refreshStatus().finally(() => { refreshInFlight = undefined; });
  return refreshInFlight;
}

app.post("/api/refresh", async (req, res) => {
  try {
    res.json(await refresh());
  } catch {
    res.status(502).json({ error: "Could not refresh sandbox status from Archil" });
  }
});

const streams = new Map();
app.get("/api/events", (req, res) => {
  const ip = req.clientIP || req.ip;
  const count = streams.get(ip) || 0;
  if (count >= 6 || S.bus.listenerCount("state") >= 64) return res.sendStatus(429);
  streams.set(ip, count + 1);
  // A single screenshot can exceed the stream high-water mark. Allow
  // normal backpressure but disconnect clients that accumulate snapshots.
  const write = chunk => {
    if (res.writableLength > 4 * 1024 * 1024) res.destroy();
    else res.write(chunk);
  };

  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  const send = (type, data) => write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
  send("state", S.publicState());
  const onState = (s) => send("state", s);
  const onLog = (l) => send("log", l);
  S.bus.on("state", onState);
  S.bus.on("log", onLog);
  const ping = setInterval(() => write(": ping\n\n"), 15000);
  res.on("close", () => {
    clearInterval(ping);
    if (streams.get(ip) === 1) streams.delete(ip);
    else streams.set(ip, streams.get(ip) - 1);
    S.bus.off("state", onState);
    S.bus.off("log", onLog);
  });
});

app.use(express.static(path.join(root, "../web/dist")));
if (demo) app.use("/api", (req, res) => res.sendStatus(404));
app.get("*", (req, res) => res.sendFile(path.join(root, "../web/dist/index.html")));

const port = process.env.PORT || 4400;
await refresh().catch(() => console.warn("Initial Archil status refresh failed"));
app.listen(port, demo ? "0.0.0.0" : process.env.SPUR_HOST || "127.0.0.1", () => console.log(`Spur dashboard → http://localhost:${port}`));
setInterval(() => refresh().catch(() => {}), 20000);
