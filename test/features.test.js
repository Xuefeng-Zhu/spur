import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { eventFor, verified, poller } from "../src/github.js";
import { dockerPlan } from "../src/dockerfile.js";
import { historyWith } from "../src/engine.js";
import { validateJob } from "../src/policy.js";

const sha = "1".repeat(40);
const repo = { repo: "https://github.com/sample/site", branch: "main" };
const repository = { full_name: "Sample/site" };
const pr = { base: { ref: "main" }, head: { sha }, title: "Preview", number: 57 };

test("GitHub signature authenticates exact bytes, with project separation", () => {
  const body = Buffer.from('{"key": "✨"}\n');
  const sig = "sha256=" + createHmac("sha256", "one").update(body).digest("hex");
  assert(verified(body, sig, "one"));
  assert(!verified(body, sig, "two"));
  assert(!verified(body.subarray(0, -1), sig, "one"));
  for (const value of [undefined, "", sig.slice(0,-1), sig + "x", "sha1=" + sig.slice(7)])
    assert(!verified(body, value, "one"));
});

test("map exact branch, repo and PR actions, ignore unrelated events", () => {
  const push = { repository, after: sha, ref: "refs/heads/main" };
  assert.deepEqual(eventFor("push", push, repo), { trigger: "push", sha });
  for (const changes of [{ ref: "refs/tags/main" }, { deleted: true }, { after: "0".repeat(40) }, { repository: {} }])
    assert(!eventFor("push", { ...push, ...changes }, repo));
  const map = (action, changes) => eventFor("pull_request", { repository, action, pull_request: { ...pr, ...changes } }, repo);
  for (const action of ["opened", "synchronize", "reopened"])
    assert.deepEqual(map(action), { trigger: "PR", number: 57, sha, title: "Preview" });
  assert.deepEqual(map("closed", { head: null }), { trigger: "PR", number: 57, closed: true });
  assert(!map("edited"));
  assert(!map("opened", { base: { ref: "other" } }));
  assert(!map("opened", { number: -1 }));
});

test("conditional polling preserves open previews on 304 and backs off at quota", async () => {
  let now = 0, calls = 0;
  const poll = poller(async (url, { headers }) => {
    calls++;
    if (calls < 3) return Response.json(url.includes("/pulls") ? [pr] : { sha }, { headers: { etag: "test" } });
    assert.equal(headers["If-None-Match"], "test");
    if (calls === 5) return new Response(null, { status: 429, headers: { "retry-after": "120" } });
    return new Response(null, { status: 304 });
  }, () => now);
  const project = { repository: repo, envs: { "pr-57": { pr } } };
  const initial = await poll(project);
  assert.equal(initial.length, 2);
  now += 50000;
  assert.deepEqual(await poll(project), initial);
  now += 50000;
  assert.deepEqual(await poll(project), []);
  now += 60000;
  assert.deepEqual(await poll(project), []);
  assert.equal(calls, 5);
});

test("Dockerfile preserves stage order, runtime env, exec form and port", () => {
  const plan = dockerPlan(`FROM node:20-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci
ENV MODE=web FLAG=1
COPY . .
EXPOSE 3000/tcp
CMD ["node", "index.js"]`);
  assert.equal(plan.port, 3000);
  assert.equal(plan.image, "node:20-slim");
  assert.match(plan.build, /package\*\.json[\s\S]+npm ci[\s\S]+MODE=web[\s\S]+cp -a/);
  assert.match(plan.start, /MODE=web[\s\S]+exec 'node' 'index.js'/);
  for (const line of ["FROM alpine", "ENTRYPOINT node", "COPY ../private .", "EXPOSE 70000", "USER app"])
    assert.throws(() => dockerPlan("FROM node\n" + line + "\nCMD npm start"));
});

test("history is newest first, even at identical timestamps, and rollback adds a row", () => {
  let rows = [];
  for (let n = 0; n < 21; n++) rows = historyWith(rows, { id: n, startedAt: 1 });
  const restored = historyWith(rows, { id: 21, trigger: "rollback", startedAt: 1 });
  assert.equal(restored.length, 20);
  assert.deepEqual(restored.slice(0, 3).map(r => r.id), [21, 20, 19]);
  assert.equal(rows[0].id, 20);
});

test("relay cannot request webhook keys or change protected links", () => {
  const project = "demo-site";
  const projects = { [project]: { id: project, relay: true, envs: {}, createdAt: new Date().toISOString() }, guestbook: {envs:{}} };
  const job = { project, action: "link", data: { enabled: true } };
  assert(!validateJob(job, projects));
  assert(validateJob({ ...job, project: "guestbook" }, projects));
  assert(validateJob({ ...job, data: { enabled: true, webhook: true } }, projects));
});

test("PR reconciliation paginates and only closes managed previews after a complete list", async () => {
  const time = Date.parse("2026-11-02T00:00:00Z");
  const managed = n => ({ pr: { number: n, updatedAt: new Date(time - 90000).toISOString() } });
  const project = { repository: repo, envs: { "pr-201": managed(201), "pr-202": managed(202), "pr-203": {} } };
  for (const partial of [true, false]) {
    const events = await poller(async url => {
      if (url.includes("/commits/")) return Response.json({ sha });
      if (url.endsWith("page=1")) return Response.json(Array.from({ length: 100 }, (_, i) => ({ ...pr, number: i + 1 })));
      return partial ? new Response(null, { status: 503 }) : Response.json([{ ...pr, number: 201 }]);
    }, () => time)(project);
    assert.deepEqual(events.filter(e => e.closed).map(e => e.number), partial ? [] : [202]);
  }
});
