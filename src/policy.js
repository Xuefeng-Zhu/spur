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
  if (action === "delete" && only()) return;
  if (expires(target) <= Date.now()) return "Preview expired";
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
