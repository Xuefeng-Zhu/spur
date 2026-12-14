import { repoError, projectId } from "./repository.js";
import { selectQuery } from "./demo-query.js";

export const lifetime = 30 * 60_000;
export const preview = name => typeof name === "string" && /^demo-[a-z0-9][a-z0-9-]{0,24}$/.test(name);
export const fixed = name => name === "production" || name === "pr-1";
export const owned = env => preview(env?.name) && env.relay === true;
export const expires = env => Date.parse(env.createdAt) + lifetime;

export function demoName(input) {
  if (typeof input !== "string") return;
  const slug = input.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$|^demo-/g, "")
    .replace(/^demo-/, "").slice(0, 25).replace(/-$/, "");
  if (slug) return "demo-" + slug;
}

// Single-row literals only. No expressions, backslashes, comments or psql commands.
const literal = "'(?:[^'\\\\\\x00]|'')*'";
const assignment = "(?:name|body)\\s*=\\s*" + literal;
const where = "(?:\\s+where\\s+(?:id\\s*=\\s*\\d+|" + assignment + "))?";
const table = "(?:public\\.)?notes";
const writes = [
  'insert\\s+into\\s+' + table + '\\s*\\(\\s*(?:name\\s*,\\s*body|body\\s*,\\s*name)\\s*\\)\\s*values\\s*\\(\\s*' + literal + '\\s*,\\s*' + literal + '\\s*\\)',
  'update\\s+' + table + '\\s+set\\s+' + assignment + '(?:\\s*,\\s*' + assignment + ')?' + where,
  'delete\\s+from\\s+' + table + where,
].map(pattern => new RegExp("^" + pattern + "$", "i"));

export function permittedSQL(query, writable) {
  if (typeof query !== "string" || query.length > 2048) return;
  const text = query.trim().replace(/;$/, "").trim();
  if (writable && writes.some(re => re.test(text))) return text;
  return selectQuery(query);
}

// Called independently on both sides of the relay.
export function validate({ action, env, data }, envs) {
  const target = envs[env];
  if (!target || target.name !== env || !(fixed(env) || owned(target))) return "Unknown environment";
  if (!data || typeof data !== "object" || Array.isArray(data)) return "Invalid request";
  const only = (...keys) => Object.keys(data).every(k => keys.includes(k));
  if (action === "fork" && only("name") && preview(data.name)) return;
  if (!owned(target)) return "Protected environment";
  if (action === "rollback" && only("id") && expires(target) > Date.now() &&
      target.services?.web?.deploys?.some(d => d.id === data.id && d.status === "success" && d.checkpoint)) return;
  if (action === "delete" && only()) return;
  if (expires(target) <= Date.now()) return "Preview expired";
  if (action === "qa" && only()) return;
  if (action === "redeploy" && only()) return;
  if (action === "vars" && only("vars") && data.vars && Object.keys(data.vars).length === 1 &&
      Object.hasOwn(data.vars, "BANNER") && (data.vars.BANNER === null ||
      (typeof data.vars.BANNER === "string" && /^[^\x00-\x1f]{0,120}$/.test(data.vars.BANNER)))) return;
  if (action === "sql" && only("query") && permittedSQL(data.query, true)) return;
  return "Use the guestbook, BANNER (120 characters), or a single supported notes query.";
}

export function slots(envs, pending = []) {
  const times = Object.values(envs).filter(owned).map(expires);
  for (const name of pending) if (!envs[name]) times.push(Date.now() + lifetime);
  if (times.length >= 3) return "All demo slots busy, try in " +
    Math.max(1, Math.ceil((Math.min(...times) - Date.now()) / 60000)) + " min";
}

export const visitor = project => preview(project?.id) && project.relay === true;

export function validateJob(job, projects) {
  const { project, action, env, data } = job;
  if (typeof project !== "string" || !data || typeof data !== "object" || Array.isArray(data)) return "Invalid request";
  const only = (...keys) => Object.keys(data).every(k => keys.includes(k));
  if (action === "create") {
    const error = repoError(data);
    if (error) return error;
    if (!only("repo", "branch", "rootDir", "postgres", "id") || !preview(project) ||
        project !== data.id || !/-[a-f0-9]{8}$/.test(project) ||
        project !== projectId(data.repo, true, project.slice(-8))) return "Invalid project ID";
    if (projects[project]) return "Project already exists";
    return;
  }
  if (project === "guestbook") return validate(job, projects.guestbook.envs);
  const target = projects[project];
  if (!visitor(target) || project !== target.id) return "Protected project";
  if (action === "remove" && only()) return;
  if (action === "link" && only("enabled") && typeof data.enabled === "boolean" && expires(target) > Date.now()) return;
  const current = target.envs[env];
  if (!current || current.name !== env || !current.relay) return "Unknown environment";
  if (action === "rollback" && only("id") && expires(target) > Date.now() &&
      current.services.web?.deploys?.some(d => d.id === data.id && d.status === "success" && d.sha)) return;
  if (action === "delete" && (owned(current) || current.pr) && only()) return;
  if (expires(target) <= Date.now()) return "Project expired";
  if (action === "qa" && only() && (owned(current) || current.pr && /^pr-\d+$/.test(env))) return;
  if (action === "fork" && only("name", "branch") && preview(data.name))
    return repoError({ repo: target.repository.repo, branch: data.branch });
  if (action === "redeploy" && only()) return;
  if (action === "vars" && only("vars") && data.vars && Object.keys(data.vars).length === 1) {
    const [[key, value]] = Object.entries(data.vars);
    if (/^[A-Z_][A-Z0-9_]{0,47}$/.test(key) && !/^(PORT$|DATABASE_URL$|SPUR_|ARCHIL_)/.test(key) &&
        (value === null || typeof value === "string" && /^[^\x00-\x1f]{0,120}$/.test(value)) &&
        (value === null || current.services.web?.vars[key] || Object.keys(current.services.web?.vars || {}).length < 20)) return;
    return "Use up to 20 public variables with non-reserved names and values up to 120 characters.";
  }
  if (action === "sql" && only("query") && current.services.postgres && permittedSQL(data.query, true)) return;
  return "Unsupported demo action. Data accepts one supported notes query.";
}

// Count pending reservations once, including while services are still appearing.
export function demoAvailable(projects, pending = []) {
  const used = new Map();
  const add = (p, e, count) => used.set(p + "/" + e, count);
  for (const p of Object.values(projects)) {
    for (const env of Object.values(p.envs)) {
      if (p.id === "guestbook" && (owned(env) || env.qa)) add(p.id, env.name, 2);
      if (visitor(p)) add(p.id, env.name, Math.max(p.postgres ? 2 : 1, Object.keys(env.services).length));
    }
  }
  for (const { project, action, data } of pending) {
    if (action === "create") add(project, "production", data.postgres ? 2 : 1);
    if (action === "fork") add(project, data.name, project === "guestbook" || projects[project]?.postgres ? 2 : 1);
  }
  return 8 - [...used.values()].reduce((sum, n) => sum + n, 0);
}

export function capacity(projects, pending) {
  if (demoAvailable(projects, pending) < 0)
    return "Demo slots busy. Eight sandboxes are shared across projects and previews.";
}
