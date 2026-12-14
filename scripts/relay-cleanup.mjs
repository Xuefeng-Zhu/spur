import { owned, expires, visitor } from "../src/policy.js";

// Re-read under the engine write lock so a reused name cannot delete a
// different preview. Run only between jobs, including on worker startup.
export async function cleanup(engine, now = Date.now()) {
  for (const project of Object.values(engine.listProjects())) {
    if (!visitor(project) || expires(project) > now) continue;
    await engine.withStateWrite(async () => {
      const current = engine.listProjects()[project.id];
      if (visitor(current) && current.createdAt === project.createdAt) await engine.deleteProject(project.id);
    }).catch(() => console.warn("Project cleanup will retry"));
  }
  const envs = () => engine.listProjects().guestbook.envs;
  const due = env => owned(env) && (expires(env) <= now ||
    ["forking", "failed", "deleting"].includes(env.status));
  for (const env of Object.values(envs())) {
    if (!due(env)) continue;
    await engine.withStateWrite(async () => {
      const current = envs()[env.name];
      if (due(current) && current.createdAt === env.createdAt)
        await engine.deleteEnv("guestbook", env.name);
    }).catch(() => console.warn("Preview cleanup will retry"));
  }
}
