import { createHmac, timingSafeEqual } from "node:crypto";
import express from "express";

export function verified(body, signature, secret) {
  if (!secret || typeof signature !== "string" || !/^sha256=[a-f0-9]{64}$/.test(signature)) return false;
  return timingSafeEqual(createHmac("sha256", secret).update(body).digest(), Buffer.from(signature.slice(7), "hex"));
}

export const validSha = sha => typeof sha === "string" && /^[a-f0-9]{40}$/.test(sha) && !/^0+$/.test(sha);
export function eventFor(type, payload, { repo, branch }) {
  if (repo.toLowerCase() !== ("https://github.com/" + payload?.repository?.full_name).toLowerCase()) return;
  if (type === "push" && !payload.deleted && payload.ref === "refs/heads/" + branch && validSha(payload.after))
    return { trigger: "push", sha: payload.after };
  const pr = payload.pull_request;
  const number = payload.number ?? pr?.number;
  if (type !== "pull_request" || pr?.base?.ref !== branch || !Number.isSafeInteger(number) || number < 1) return;
  if (payload.action === "closed") return { trigger: "PR", number, closed: true };
  if (!["opened", "reopened", "synchronize"].includes(payload.action) || !validSha(pr.head?.sha)) return;
  return { trigger: "PR", number, sha: pr.head.sha, title: String(pr.title || "").slice(0, 160) };
}

export function webhook(app, keys, projects, enqueue) {
  app.post("/api/github/webhook", express.raw({ type: "application/json", limit: "2mb" }), (req, res) => {
    if (!Buffer.isBuffer(req.body)) return res.sendStatus(415);
    const match = Object.entries(keys()).find(([, secret]) => verified(req.body, req.get("x-hub-signature-256"), secret));
    if (!match) return res.sendStatus(401);
    const [project] = match;
    const target = projects()[project];
    if (!target?.linked) return res.sendStatus(403);
    let payload;
    try { payload = JSON.parse(req.body); } catch { return res.sendStatus(400); }
    const data = eventFor(req.get("x-github-event"), payload, target.repository);
    if (!data) return res.sendStatus(204);
    if (!enqueue({ project, action: "github", data })) return res.sendStatus(503);
    res.sendStatus(202);
  });
}

// Share GitHub's anonymous quota across projects and keep conditional responses.
// Cache only the small fields needed for reconciliation.
export function poller(request = fetch, clock = Date.now) {
  const cache = new Map();
  let blocked = 0;
  async function read(url, project, pulls) {
    const prev = cache.get(url);
    if (prev?.until > clock()) return prev;
    if (clock() < blocked) return;
    const response = await request(url, {
      headers: prev?.etag ? { "If-None-Match": prev.etag } : {},
      redirect: "error", signal: AbortSignal.timeout(10000),
    });
    const header = name => Number(response.headers.get(name)) || 0;
    if ([403, 429].includes(response.status) || response.headers.has("x-ratelimit-remaining") && header("x-ratelimit-remaining") <= 3)
      blocked = Math.max(clock() + 60000, header("x-ratelimit-reset") * 1000, clock() + header("retry-after") * 1000);
    const until = clock() + 45000;
    if (response.status === 304 && prev) return Object.assign(prev, { until });
    if (!response.ok) throw Error("GitHub polling failed");
    const body = await response.json();
    const events = (pulls ? body : [body]).map(item => eventFor(pulls ? "pull_request" : "push", {
      repository: { full_name: project.repo.slice("https://github.com/".length) },
      ref: "refs/heads/" + project.branch, after: item.sha, action: "opened", pull_request: item,
    }, project)).filter(Boolean);
    const entry = { until, events, etag: response.headers.get("etag"), more: pulls && body.length === 100, complete: !pulls || events.length === body.length };
    if (cache.size >= 100) cache.delete(cache.keys().next().value);
    cache.set(url, entry);
    return entry;
  }
  return async function poll(p) {
    const { repo, branch } = p.repository;
    const url = "https://api.github.com/repos/" + repo.slice("https://github.com/".length);
    const ref = encodeURIComponent(branch);
    const head = await read(url + "/commits/" + ref, p.repository, false).catch(() => undefined);
    const changes = [];
    let complete = true;
    for (let page = 1; ; page++) {
      const prs = await read(url + "/pulls?state=open&per_page=100&base=" + ref + "&page=" + page,
        p.repository, true).catch(() => undefined);
      if (!prs?.complete) complete = false;
      if (prs) changes.push(...prs.events);
      if (!prs?.more) break;
    }
    // Never infer closure from an unavailable or partial PR list.
    if (complete) for (const { pr } of Object.values(p.envs)) {
      if (pr && clock() - Date.parse(pr.updatedAt) > 60000 && !changes.some(event => event.number === pr.number))
        changes.unshift({ trigger: "PR", number: pr.number, closed: true });
    }
    if (head?.events[0]) changes.unshift(head.events[0]);
    return changes;
  };
}

// Run between worker jobs. Re-read each project under the engine lock before effects.
export function scheduler(engine, eligible, apply) {
  const poll = poller();
  let next = 0;
  return async () => {
    if (Date.now() < next) return;
    next = Date.now() + 45000;
    for (const p of Object.values(engine.listProjects()).filter(p => p.linked && eligible(p))) {
      try {
        for (const event of await poll(p)) {
          const env = p.envs["pr-" + event.number];
          if (event.trigger === "push" ? event.sha === p.observed :
              !event.closed && event.sha === env?.pr?.sha && event.title === env?.pr?.title) continue;
          await engine.withStateWrite(async () => {
            const current = engine.listProjects()[p.id];
            if (current?.createdAt === p.createdAt && current.linked && eligible(current))
              await apply(p.id, event);
          }).catch(() => console.warn("GitHub change deferred", p.id));
        }
      } catch { console.warn("GitHub poll failed", p.id); }
    }
  };
}
