import test from "node:test";
import assert from "node:assert/strict";
import { repoError, projectId } from "../src/repository.js";
import { detect } from "../src/build.js";
import { capacity, validateJob, lifetime } from "../src/policy.js";
import { cleanup } from "../scripts/relay-cleanup.mjs";

const repo = "https://github.com/Xuefeng-Zhu/spur";
const id = projectId(repo, true, "01234567");
const data = { id, repo, postgres: true, rootDir: "examples/guestbook" };

test("only canonical public GitHub URLs and simple relative checkout paths", () => {
  assert(!repoError(data));
  assert(!repoError({ repo, branch: "feature/v1.0", rootDir: "packages/app_1" }));
  for (const url of [null, {}, "http://github.com/u/r", "https://github.com.evil/u/r",
    "https://github.com@elsewhere/u/r", "https://github.com/../r", repo + "/tree/main",
    repo + "?a=b", repo + "#a", repo + ".git", repo + "\n", repo + ";pwd"])
    assert(repoError({ repo: url }), String(url));
  for (const path of ["../src", "/src", "a/./b", "a//b", "$(id)", "a b", "a\\b", null, ["main"]]) {
    assert(repoError({ repo, rootDir: path }));
    assert(repoError({ repo, branch: path }));
  }
  assert(repoError({ repo, branch: "--upload-pack" }));
  assert(repoError({ repo, branch: "x.lock" }));
  assert(repoError({ repo, postgres: "yes" }));
});

test("Node build, lockfiles, start fallbacks and Procfile precedence", () => {
  const pkg = { scripts: { build: "vite", start: "node server" } };
  const plan = detect(["package.json", "package-lock.json"], pkg);
  assert.deepEqual(plan.steps, ["npm ci", "npm run build"]);
  assert.equal(plan.start, "npm start");
  const main = detect(["package.json"], { main: "src/index.js" });
  assert.deepEqual(main.steps, ["npm install"]);
  assert.match(main.start, /^node /);
  assert.equal(detect(["package.json"], pkg, "worker: jobs\nweb: node custom.js\r\n").start, "node custom.js");
});

test("Python detection, ASGI, static and unsupported sources", () => {
  const app = detect(["requirements.txt", "app.py"]);
  assert(app.steps.includes("pip install -r requirements.txt"));
  assert.equal(app.start, "python app.py");
  const api = detect(["pyproject.toml", "main.py"], {}, "", "app = FastAPI()");
  assert(api.steps.includes("pip install ."));
  assert.match(api.start, /uvicorn main:app/);
  assert.equal(detect(["main.py"], {}, "web: gunicorn main:app").start, "gunicorn main:app");
  assert.match(detect(["index.html"]).start, /http.server/);
  assert.throws(() => detect(["README.md"]), /No start command/);
});

test("relay ownership, pending reservations, eight-sandbox ceiling and project expiry", async () => {
  const create = { project: id, action: "create", data };
  assert(!validateJob(create, {}));
  assert(validateJob({ ...create, data: { ...data, dir: "/" } }, {}));
  const createdAt = new Date().toISOString();
  const production = { name: "production", relay: true, services: {} };
  const project = { id, relay: true, createdAt, repository: { repo }, postgres: true, envs: { production } };
  const projects = { [id]: project, guestbook: { id: "guestbook", envs: {} } };
  const remove = { action: "remove", project: id, data: {} };
  assert(!validateJob(remove, projects));
  assert(validateJob({ ...remove, project: "guestbook" }, projects));
  assert(validateJob(remove, { [id]: { ...project, relay: false } }));
  assert(validateJob({ ...remove, action: "delete", env: "production" }, projects));
  const forks = [1, 2, 3].map(n => ({ project: id, action: "fork", data: { name: "demo-" + n } }));
  assert(!capacity(projects, [create, ...forks]));
  assert(capacity(projects, [...forks, { action: "create", project: "demo-more", data: {} }]));
  const engine = { listProjects: () => projects, withStateWrite: fn => fn(), deleteProject: p => delete projects[p] };
  await cleanup(engine, Date.parse(createdAt) + lifetime - 1);
  assert(projects[id]);
  await cleanup(engine, Date.parse(createdAt) + lifetime);
  assert.deepEqual(Object.keys(projects), ["guestbook"]);
});
