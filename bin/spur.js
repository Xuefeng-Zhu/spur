#!/usr/bin/env node
import { parseArgs } from "node:util";
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import * as engine from "../src/engine.js";

const usage = `Usage: spur <command>

  init --repo <url> [--branch <ref>] [--root <dir>] [--postgres]
  up [dir]            Deploy a local app and Postgres (default: current directory)
  qa <env> [--scenarios N] [--no-llm]   Test in disposable forks
  fork <env> <name>   Fork all services and data into a preview environment
  envs                List environments and live service status
  logs <env> <svc>    Show recent service logs
  sql <env> <query>   Run a query against the environment's Postgres
  down <env>          Delete a non-production environment

SPUR_PROJECT selects a project. SPUR_ENV selects the target for up (default: production).`;

const [command, ...args] = process.argv.slice(2);
const arity = { up: [0, 1], fork: [2, 2], envs: [0, 0], logs: [2, 2], sql: [2, 2], down: [1, 1] };
const color = (code, value) => process.stdout.isTTY && !("NO_COLOR" in process.env) ? `\x1b[${code}m${value}\x1b[0m` : value;
const seconds = (n) => `${Number(n).toFixed(1)}s`;
const elapsed = (start) => seconds((performance.now() - start) / 1000);

function projectForCommand() {
  const projects = engine.listProjects();
  const name = process.env.SPUR_PROJECT;
  if (name && Object.hasOwn(projects, name)) return projects[name];
  if (name) throw new Error(`No project ${name}`);
  const all = Object.values(projects);
  if (all.length === 1) return all[0];
  if (!all.length) throw new Error("No projects. Run spur up first.");
  throw new Error("Multiple projects available. Set SPUR_PROJECT to a project ID.");
}

function printEnvs(projects) {
  if (!projects.length) console.log("No projects. Run spur up to deploy an app.");
  for (const project of projects) {
    console.log(color(1, project.id));
    for (const env of Object.values(project.envs)) {
      const timing = env.readySeconds == null ? "" : ` · env forked in ${seconds(env.readySeconds)}`;
      console.log(`  ${color(36, env.name)}${env.forkedFrom ? ` ← ${env.forkedFrom}` : ""}${timing}${env.status ? ` · ${env.status}` : ""}`);
      for (const svc of Object.values(env.services)) {
        const endpoint = svc.url ? ` · https://${svc.url}` : "";
        const status = svc.status === "running" ? svc.sandboxStatus || svc.status : svc.status;
        console.log(`    ${svc.name.padEnd(12)} ${color(status === "running" ? 32 : 33, status)}${endpoint}`);
      }
    }
  }
}

async function up(dir) {
  dir = path.resolve(dir || ".");
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`App directory does not exist: ${dir}`);
  if (!["package.json", "index.html", "spur.json"].some((file) => existsSync(path.join(dir, file)))) {
    throw new Error("App directory needs a package.json, index.html, or spur.json");
  }
  const projectName = process.env.SPUR_PROJECT || path.basename(dir);
  const envName = engine.resourceName(process.env.SPUR_ENV || "production");
  const start = performance.now();
  await engine.withStateWrite(async () => {
    const projectId = engine.resourceName(projectName);
    const { postgres, web } = engine.listProjects()[projectId]?.envs[envName]?.services || {};
    if (postgres && postgres.type !== "postgres") throw new Error("The postgres service name is already in use");
    if (web && web.type !== "app") throw new Error("The web service name is already in use");
    if (postgres?.sandboxId && postgres.status !== "running") throw new Error("Postgres provisioning failed. Clean up the failed service before retrying.");
    await engine.assertCapacity(Number(!postgres?.sandboxId) + Number(!web?.sandboxId));
    const project = engine.createProject(projectName);
    const env = engine.ensureEnv(project.id, envName);
    console.log(`Deploying ${color(1, `${project.id}/${env.name}`)}`);
    if (!postgres?.sandboxId) {
      const dbStart = performance.now();
      await engine.addPostgres(project.id, env.name);
      console.log(`  postgres ready in ${elapsed(dbStart)}`);
    }
    const app = await engine.deployApp(project.id, env.name, "web", { dir });
    console.log(`  web deployed in ${seconds(app.deploys[0].seconds)} · https://${app.url}`);
    console.log(color(32, `Environment live in ${elapsed(start)}`));
  });
}

async function main() {
  if (!command || command === "--help" || command === "-h" || command === "help") {
    console.log(usage);
    return;
  }
  if (command === "qa") {
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { scenarios: {type:"string"}, "no-llm": {type:"boolean"} } });
    if (positionals.length !== 1) throw Error("Expected one environment");
    const run = await engine.withStateWrite(() => engine.qa(projectForCommand().id, positionals[0], {
      limit: Number(values.scenarios ?? 4), llm: values["no-llm"] ? null : undefined,
    }));
    for (const test of run.scenarios) console.log(test.status, test.fork, test.title, test.reason || "", seconds(test.seconds));
    console.log(run.status, run.planner, run.id, seconds(run.seconds));
    if (run.status !== "pass") process.exitCode = 1;
    return;
  }
  if (command === "init") {
    const { values } = parseArgs({ args, options: { repo: { type: "string" }, branch: { type: "string" }, root: { type: "string" }, postgres: { type: "boolean" } } });
    engine.bus.on("log", entry => console.log(entry.project, entry.service, entry.line));
    await engine.withStateWrite(() => engine.initRepo({ repo: values.repo, branch: values.branch, rootDir: values.root, postgres: values.postgres }));
    return;
  }
  if (!Object.hasOwn(arity, command)) throw new Error(`Unknown command: ${command}. See spur --help.`);
  const [min, max] = arity[command];
  if (args.length < min || args.length > max) throw new Error(`Invalid arguments for spur ${command}. See spur --help.`);

  if (command === "up") return up(args[0]);
  if (command === "envs") {
    const { projects } = await engine.refreshStatus();
    printEnvs(process.env.SPUR_PROJECT ? [projectForCommand()] : Object.values(projects));
    return;
  }
  const [env, arg] = args;
  if (command === "fork") {
    await engine.withStateWrite(async () => {
      const project = projectForCommand();
      console.log(`Forking ${project.id}/${env} → ${arg}`);
      const preview = await engine.forkEnv(project.id, env, arg);
      console.log(color(32, `env forked in ${seconds(preview.readySeconds)}`));
      for (const svc of Object.values(preview.services)) {
        console.log(`  ${svc.name.padEnd(12)} ${seconds(svc.forkSeconds)}${svc.url ? ` · https://${svc.url}` : ""}`);
      }
    });
    return;
  }
  if (command === "down") {
    const start = performance.now();
    await engine.withStateWrite(() => engine.deleteEnv(projectForCommand().id, env));
    console.log(color(32, `Removed ${env} in ${elapsed(start)}`));
    return;
  }
  const project = projectForCommand();
  if (command === "logs") {
    process.stdout.write(await engine.serviceLogs(project.id, env, arg) || "No runtime logs yet.\n");
  } else if (command === "sql") {
    const db = Object.values(project.envs[env]?.services || {}).find((svc) => svc.type === "postgres");
    if (!db) throw new Error(`No Postgres service in ${env}`);
    const { ok, output } = await engine.sql(project.id, env, db.name, arg);
    (ok ? process.stdout : process.stderr).write(output);
    if (!ok) process.exitCode = 1;
  }
}

try {
  await main();
} catch (err) {
  console.error(`spur: ${err.message}`);
  process.exitCode = 1;
}
