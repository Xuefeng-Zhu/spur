// Shared by the dashboard, both relay peers and the operator engine.
export function repoError({ repo, branch = "", rootDir = "", postgres = false }) {
  if (typeof repo !== "string" || !/^https:\/\/github\.com\/[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?\/[\w.-]{1,100}$/.test(repo)
      || repo.endsWith("/.") || repo.includes("..") || repo.endsWith(".git"))
    return "Enter a public GitHub URL like https://github.com/owner/repo";
  const path = /^[\w-][\w.-]*(?:\/[\w-][\w.-]*)*$/;
  if (typeof branch !== "string" || branch.length > 200 || branch &&
      (!path.test(branch) || branch.startsWith("-") || /\.\.|\.lock(?:\/|$)|\.$/.test(branch)))
    return "Invalid Git branch. Leave blank to use the default branch.";
  if (typeof rootDir !== "string" || rootDir.length > 240 || rootDir &&
      (!path.test(rootDir) || rootDir.includes("..")))
    return "Use a relative root directory like examples/guestbook without .. or a leading slash.";
  if (typeof postgres !== "boolean") return "Invalid PostgreSQL option";
}

export function projectId(repo, demo, suffix) {
  const slug = repo.split("/").pop().toLowerCase().replace(/[^a-z0-9]+/g, "-")
    .slice(0, 16).replace(/^-|-$/g, "");
  return (demo ? "demo-" : "") + (slug || "app") + "-" + suffix;
}
