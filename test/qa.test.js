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

test("three invalid responses fall back to home, form and row growth, offline skips planner", async () => {
  let calls = 0;
  const plan = await planScenarios(context,{llm:async () => ++calls === 1 ? "bad" : "{}"});
  assert.equal(calls,3);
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

test("normalizes common status, identifier and unambiguous one-based references", async () => {
  const items = structuredClone(scenarios);
  items[0].expect = [{step:1,status:"2XX"}];
  items[2].steps[0].query = 'SELECT COUNT(*) FROM "public"."notes" ; ';
  items[2].expect = [{step:3,increasedFrom:1}];
  items[3].expect = [{step:0,status:"200"}];
  const plan = await planScenarios(context,{llm:async () => JSON.stringify({scenarios:items})});
  assert.equal(plan.planner,"Mistral");
  assert.deepEqual(plan.scenarios[0],scenarios[0]);
  assert.deepEqual(plan.scenarios[2],scenarios[2]);
  assert.equal(plan.scenarios[3].expect[0].status,200);
});

test("keeps two valid tests, drops unsafe SQL, duplicates and mixed indices, tops up", async () => {
  const items = [
    scenarios[0], scenarios[0], scenarios[1],
    {...scenarios[2],id:"mixed",expect:[{step:3,increasedFrom:0}]},
    {...scenarios[2],id:"wrong",steps:[{action:"sql",query:"SELECT COUNT(*) FROM private.notes"}],expect:[{step:0,count:1}]},
    {...scenarios[2],id:"unlisted",steps:[{action:"sql",query:'SELECT COUNT(*) FROM "secrets"'}],expect:[{step:0,count:1}]},
  ];
  let calls = 0;
  const plan = await planScenarios(context,{limit:3,llm:async () => {
    calls++;
    return JSON.stringify({scenarios:items});
  }});
  assert.equal(calls,1);
  assert.equal(plan.planner,"Mistral");
  assert.deepEqual(plan.scenarios.slice(0,2),scenarios.slice(0,2));
  assert.equal(plan.scenarios[2].id,"rows-0");
  planSchema.parse({scenarios:plan.scenarios});
});

test("feeds back safe schema and table errors, reports final HTTP status", async () => {
  const prompts = [], log = [];
  const items = [scenarios[0], {...scenarios[2],steps:[{action:"sql",query:"SELECT COUNT(*) FROM secret"}],expect:[{step:0,count:1}]}];
  const plan = await planScenarios(context,{onAttempt:line => log.push(line), llm:async prompt => {
    prompts.push(prompt);
    if (prompts.length === 1) return JSON.stringify({scenarios:[{...items[0],kind:"secret"}]});
    if (prompts.length === 2) return JSON.stringify({scenarios:items});
    throw Error("Planner HTTP 429");
  }});
  assert.match(prompts[1],/schema scenarios.0.kind/);
  assert.match(prompts[2],/table check scenarios.1.steps.0.query/);
  assert.equal(log.length,3);
  assert.doesNotMatch([...log,...prompts].join(" "),/secret/);
  assert.equal(plan.fallbackReason,"HTTP 429");
  const bad = await planScenarios(context,{llm:async () => "secret"});
  assert.equal(bad.fallbackReason,"JSON parse failed");
});

test("recovers on the third attempt without exposing arbitrary field names or errors", async () => {
  const log = [];
  const plan = await planScenarios(context, {
    onAttempt:line => log.push(line),
    llm:async prompt => {
      assert.doesNotMatch(prompt,/sensitive/);
      if (!log.length) throw Error("sensitive transport details");
      if (log.length === 1) {
        const item = structuredClone(scenarios[1]);
        item.steps[0].fields = {"sensitive field":""};
        return JSON.stringify({scenarios:[item]});
      }
      return JSON.stringify({scenarios});
    },
  });
  assert.equal(log.length,2);
  assert.match(log[1],/steps.0.fields/);
  assert.doesNotMatch(log.join(" "),/sensitive/);
  assert.equal(plan.planner,"Mistral");
  assert.equal(plan.fallbackReason,undefined);
});
