import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import * as engine from "../src/engine.js";

const id = "demo-spur-" + randomBytes(4).toString("hex");
await engine.withStateWrite(async () => {
  assert(!engine.listProjects()[id]);
  const query = text => engine.sql(id, "production", "postgres", text);
  const rows = async () => {
    const result = await query("SELECT * FROM notes ORDER BY id");
    assert(result.ok);
    return result.output;
  };
  try {
    await engine.initRepo({ id, repo: "https://github.com/Xuefeng-Zhu/spur", rootDir:"examples/guestbook", postgres:true },true);
    console.log(id,"live");
    assert((await query("INSERT INTO notes(name,body) VALUES ('Spur','keep this note')")).ok);
    const before = await rows();
    const run = await engine.qa(id, "production", {limit:3,parallel:3});
    console.log(run.planner,run.commit,run.seconds,"seconds",run.parallel,"parallel");
    for (const s of run.scenarios)
      console.log(s.title,s.status,s.reason || "",s.seconds,JSON.stringify(s.observed),s.results,!!s.screenshot);
    assert.equal(await rows(),before);
    assert.equal(engine.listProjects()[id].envs.production.qaRuns[0].id,run.id);
    assert.deepEqual(Object.keys(engine.listProjects()[id].envs),["production"]);
    console.log("Source rows identical, no QA environments left");
    assert.equal(run.planner,"Mistral");
    assert.equal(run.parallel,3);
    assert(run.scenarios.some(s => s.kind === "destructive" && s.observed?.some(o => Number(o.affected) > 0) && s.observed.some(o => o.count === 0)));
    assert(run.scenarios.every(s => s.screenshot && s.status === "pass"));
  } finally {
    if (engine.listProjects()[id]) await engine.deleteProject(id);
  }
}).catch(e => { console.error("QA verification failed",e.name,e.code || ""); process.exitCode = 1; });
