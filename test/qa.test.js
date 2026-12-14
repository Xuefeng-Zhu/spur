import test from "node:test";
import assert from "node:assert/strict";
import { discover, planSchema, fallback, planScenarios } from "../src/qa-plan.js";
import { runQa, check, qaParallelism } from "../src/qa.js";
import { validateJob, demoAvailable } from "../src/policy.js";

const context = {tables:["notes"], ...discover('<a href="/notes">Notes</a><form><input name="body"></form>', "https://test.example")};
const scenarios = fallback(context);

test("strict planner rejects foreign targets, unsafe SQL, extra keys and impossible expectations", () => {
  const bad = [
    {steps:[{action:"http",path:"//elsewhere"}]},
    {steps:[{action:"sql",query:"DELETE FROM notes; DROP DATABASE postgres"}]},
    {steps:[{action:"browser",path:"/",script:"alert()"}]},
    {expect:[{step:1,status:200}]},
    {kind:"other"},
  ];
  for (const update of bad)
    assert.equal(planSchema.safeParse({scenarios:[{...scenarios[0], ...update}, ...scenarios.slice(1)]}).success,false);
});

test("two invalid responses fall back to home, form and row growth, offline skips planner", async () => {
  let calls = 0;
  const plan = await planScenarios(context,{llm:async () => ++calls === 1 ? "bad" : "{}"});
  assert.equal(calls,2);
  assert.deepEqual(plan.scenarios.map(s => s.kind),["smoke","form","data","smoke"]);
  assert.equal((await planScenarios(context,{llm:null})).planner,"Smoke tests");
  assert.equal((await planScenarios(context,{llm:async () => JSON.stringify({scenarios})})).planner,"Mistral");
  assert.equal(check({step:2,increasedFrom:0},[{count:2},{},{count:3}]),true);
  assert.equal(check({step:0,count:0},[]),false);
});

test("worker pool queues work and collects partial forks and failed scenarios", async () => {
  const source = {name:"production",services:{web:{url:"source",sandboxId:"source"}}};
  const envs = {production:source};
  let active = 0, peak = 0;
  const removed = [];
  const engine = {
    listProjects:() => ({p:{envs}}),
    async forkEnv(p,from,name,{qa}) {
      assert.equal(from,"production");
      const fork = envs[name] = {name,qa,services:{web:{name:"web",sandboxId:name,url:name}}};
      peak = Math.max(peak,++active);
      await new Promise(resolve => setTimeout(resolve,5));
      if (name.endsWith("-1")) throw Error();
      return fork;
    },
    async deleteEnv(p,name) { removed.push(name); delete envs[name]; active--; },
  };
  const items = await runQa(engine,"p",source,scenarios,{parallel:2,executeStep:async (engine,p,fork,item) => {
    if (fork.name.endsWith("-2")) throw Error();
    item.results = [true];
  }});
  assert.equal(peak,2);
  assert.equal(removed.length,4);
  assert.deepEqual(Object.keys(envs),["production"]);
  assert.deepEqual(items.map(s => s.status),["fail","fail","pass","pass"]);
});

test("relay accepts only visitor previews and server-generated scenarios", () => {
  const project = "demo-app", createdAt = new Date().toISOString();
  const envs = Object.fromEntries(["production","pr-2","demo-a"].map(name =>
    [name,{name,relay:true,pr:name==="pr-2",services:{},createdAt}]));
  const projects = {[project]:{id:project,relay:true,postgres:true,envs,createdAt}};
  const validate = (env,data={}) => validateJob({action:"qa",project,env,data},projects);
  assert.ok(validate("production"));
  assert.ok(validate("demo-a",{steps:[]}));
  assert.equal(validate("demo-a"),undefined);
  assert.equal(validate("pr-2"),undefined);
  assert.equal(demoAvailable(projects),2);
});

test("full environments fit both the account and demo budgets", () => {
  const env = {services:{web:{},postgres:{}}};
  assert.equal(qaParallelism(env,6,4,6),3);
  assert.equal(qaParallelism(env,3,3,6),1);
  assert.equal(qaParallelism(env,1,3,6),0);
  assert.equal(qaParallelism(env,12,3,2),2);
});

test("an unowned name collision is never removed and a failed test gets one optional hint", async () => {
  const envs = {"qa-abcd-1":{name:"qa-abcd-1"}};
  let calls = 0;
  const items = await runQa({listProjects:()=>({p:{envs}})},"p",{name:"preview"},[scenarios[0]],{
    run:{id:"abcd"}, hints:async () => { calls++; return '{"hint":"No available slot"}'; },
  });
  assert.equal(calls,1);
  assert.equal(items[0].hint,"No available slot");
  assert.ok(envs["qa-abcd-1"]);
});
