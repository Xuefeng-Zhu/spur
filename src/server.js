import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
const demo = process.env.SPUR_DEMO === "1";
const S = demo ? await import("./demo.js") : await import("./engine.js");

const app = express();
if (demo) {
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    if (["GET", "HEAD"].includes(req.method) ||
        (req.method === "POST" && (req.path === "/api/refresh" ||
          /^\/api\/projects\/guestbook\/envs\/(production|pr-1)\/services\/postgres\/sql$/.test(req.path)))) return next();
    res.status(403).json({ error: "Read-only demo - run `spur fork` locally" });
  });
}
app.use(express.json({ limit: demo ? "8kb" : "1mb" }));
if (demo) app.use((err, req, res, next) => res.status(400).json({ error: "Invalid request" }));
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
app.post("/api/projects", (req, res) =>
  job(res, () => S.createProject(req.body.name), (project) => S.listProjects()[project.id])
);
app.delete("/api/projects/:p", (req, res) => job(res, () => S.deleteProject(req.params.p)));
app.post("/api/projects/:p/envs/:e/postgres", (req, res) => job(res, () => S.addPostgres(req.params.p, req.params.e, req.body.name || "postgres")));
app.post("/api/projects/:p/envs/:e/services", (req, res) => {
  const { name, repo, branch, rootDir, dir } = req.body;
  job(res, () => S.deployApp(req.params.p, req.params.e, name || "web", repo ? { repo, branch, rootDir } : { dir }));
});
app.post("/api/projects/:p/envs/:e/services/:s/redeploy", (req, res) => job(res, () => S.deployApp(req.params.p, req.params.e, req.params.s)));
app.post("/api/projects/:p/envs/:e/services/:s/vars", (req, res) => job(res, () => S.setVars(req.params.p, req.params.e, req.params.s, req.body.vars || {})));
app.get("/api/projects/:p/envs/:e/services/:s/runtime-logs", async (req, res) => {
  try {
    res.type("text").send(await S.serviceLogs(req.params.p, req.params.e, req.params.s, 150));
  } catch (e) {
    res.status(500).send(demo ? "Logs unavailable" : e.message);
  }
});
app.post("/api/projects/:p/envs/:e/services/:s/sql", async (req, res) => {
  try {
    const result = await S.sql(req.params.p, req.params.e, req.params.s, req.body.query);
    res.status(demo && !result.ok ? 403 : 200).json(result);
  } catch (e) {
    res.status(500).json({ ok: false, output: demo ? "Query failed or timed out" : e.message });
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

app.get("/api/events", (req, res) => {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
  send("state", S.publicState());
  const onState = (s) => send("state", s);
  const onLog = (l) => send("log", l);
  S.bus.on("state", onState);
  S.bus.on("log", onLog);
  const ping = setInterval(() => res.write(": ping\n\n"), 15000);
  res.on("close", () => {
    clearInterval(ping);
    S.bus.off("state", onState);
    S.bus.off("log", onLog);
  });
});

app.use(express.static(path.join(root, "../web/dist")));
if (demo) app.use("/api", (req, res) => res.sendStatus(404));
app.get("*", (req, res) => res.sendFile(path.join(root, "../web/dist/index.html")));

const port = process.env.PORT || 4400;
await refresh().catch(() => console.warn("Initial Archil status refresh failed"));
app.listen(port, () => console.log(`Spur dashboard → http://localhost:${port}`));
setInterval(() => refresh().catch(() => {}), 20000);
