import { mkdir, writeFile } from "node:fs/promises";
import { listProjects, serviceLogs, databaseHost } from "../src/engine.js";

// Keep only known startup and maintenance messages. Arbitrary log lines
// (including SQL errors, requests and environment dumps) stay private.
const startup = /^(?:> guestbook@1\.0\.0 start|> node server\.js|guestbook \((?:production|pr-1)\) on :8080)$/;
const postgres = /^[\d .:-]+ UTC \[\d+\] LOG:  (?:database system is ready to accept connections|checkpoint starting: time|checkpoint complete: wrote \d+ buffers)/;

async function capture() {
  const project = listProjects().guestbook;
  const envs = {};
  for (const name of ["production", "pr-1"]) {
    const { forkedFrom, forkSeconds, readySeconds, services } = project.envs[name];
    const env = envs[name] = { name, forkedFrom, forkSeconds, readySeconds, services: {} };
    for (const key of ["web", "postgres"]) {
      const { type, url, deployedAt, forkSeconds, deploys } = services[key];
      const host = key === "postgres" ? databaseHost("guestbook", name) : undefined;
      if (!/^\d+-[a-z0-9.-]+\.archil\.app$/.test(url || host)) throw Error();
      const tail = await serviceLogs("guestbook", name, key, 150);
      const logs = tail.split(/\r?\n/).map(line =>
        line.match(type === "app" ? startup : postgres)?.[0]
      ).filter(Boolean).slice(-25).join("\n");
      env.services[key] = {
        name: key, type, url, host, deployedAt, forkSeconds, runtimeLogs: logs,
        deploys: deploys?.map(({ id, status, startedAt, finishedAt, seconds }) =>
          ({ id, status, startedAt, finishedAt, seconds, source: key })),
      };
    }
  }
  const snapshot = { demo: true, capturedAt: new Date().toISOString(), projects: {
    guestbook: { id: "guestbook", name: "guestbook", envs },
  }};
  await mkdir("demo", { recursive: true });
  await writeFile("demo/state.json", JSON.stringify(snapshot, null, 2));
}
capture().catch(() => { console.error("Guestbook snapshot failed"); process.exitCode = 1; });
