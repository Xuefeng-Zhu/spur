// A deliberately narrow guestbook SELECT dialect. Consume every character,
// including whitespace. No comments, escapes, arbitrary calls or catalogs.
const words = new Set(`select from public notes id name body created_at where and or not
  is null true false order by asc desc nulls first last limit offset group having
  distinct as total like ilike between in current_date current_timestamp
  count sum min max avg lower upper length now current_database`.split(/\s+/));

export function selectQuery(query) {
  if (typeof query !== "string" || query.length > 2048) return;
  const text = query.trim().replace(/;$/, "");
  const token = /\s+|'(?:[^'\\\0]|'')*'|[a-zA-Z_]+|\d+|[().,*=<>!]/y;
  let depth = 0, selects = 0, tables = 0, fields = 1;
  if (!/^select\s/i.test(text)) return;
  while (token.lastIndex < text.length) {
    const part = token.exec(text)?.[0].toLowerCase();
    if (!part) return;
    if (/^\s/.test(part)) continue;
    if (/^[a-z_]/.test(part) && !words.has(part)) return;
    if (part === "from" && !/^\s+(?:public\.)?notes\b/i.test(text.slice(token.lastIndex))) return;
    if (part === "," && ++fields > 12) return;
    if (part === "select" && ++selects > 1) return;
    if (part === "notes" && ++tables > 1) return;
    if (part === "(" && ++depth > 10) return;
    if (part === ")" && --depth < 0) return;
  }
  if (!depth) return `SELECT * FROM (${text}) AS results LIMIT 200`;
}
