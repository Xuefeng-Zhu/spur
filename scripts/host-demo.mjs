import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { sandboxOf, closeTransport, listProjects } from "../src/engine.js";

const sandboxId = "01a275bc-1ce9-75fe-8c48-5e0fa578b2a4";
const dir = "/opt/spur-demo";
let stage = "checking production";
async function host() {
  const envs = listProjects().guestbook.envs;
  if (envs.production.services.web.sandboxId !== sandboxId) throw Error();
  const sb = await sandboxOf({ sandboxId });
  async function run(command, env = {}) {
    const result = await sb.exec("set -e\n" + command, { env, timeoutSeconds: 150 });
    if (result.exitCode !== 0) throw Error();
    return result.stdout;
  }
  try {
    if (sb.status !== "running") throw Error();
    stage = "uploading dashboard";
    const archive = execFileSync("tar", ["czf", "-", "src/server.js", "src/demo.js",
      "src/github.js", "src/demo-query.js", "src/relay.js", "src/policy.js", "src/repository.js", "demo/state.json", "demo/package.json", "web/dist"]);
    await run(`mkdir -p ${dir}`);
    await sb.files.uploadFile(archive, dir + "/upload.tgz");
    stage = "installing demo dependencies";
    await run(`cd ${dir}
tar xzf upload.tgz
mv demo/package.json .
npm install --omit=dev --ignore-scripts --no-audit --no-fund`);

    stage = "configuring relay";
    const token = readFileSync(".spur/relay-token", "utf8").trim();
    if (!/^[a-f0-9]{64}$/.test(token)) throw Error();
    // Reuse the reader credentials entirely inside the existing sandbox.
    // No service definitions or command output go to the deployment log.
    await run(`node <<'NODE'
const {execFileSync} = require("node:child_process");
const service = (...args) => execFileSync("archil", ["services", ...args], {stdio:["ignore","pipe","pipe"]});
const current = JSON.parse(service("list")).find(s => s.name === "spur-demo");
if (!current?.env.DEMO_PRODUCTION || !current.env.DEMO_PREVIEW) process.exit(1);
const create = env => service("create", "spur-demo", "--dir", "${dir}", "--tcp-port", "4400",
  ...Object.entries(env).flatMap(([key,value]) => ["--env", key + "=" + value]), "--", "node", "src/server.js");
if (current.env.SPUR_RELAY_TOKEN === process.env.RELAY) service("restart","spur-demo");
else {
  service("delete","spur-demo");
  try { create({...current.env, SPUR_RELAY_TOKEN: process.env.RELAY}); }
  catch { create(current.env); process.exit(1); }
}
NODE`, { RELAY: token });
    stage = "checking demo";
    await run("curl --retry 10 --retry-connrefused --retry-delay 1 -fsS http://localhost:4400/api/state >/dev/null");
    stage = "exposing dashboard";
    const port = (await sb.listPorts()).find(p => p.port === 4400);
    console.log("https://" + (port?.hostname || await sb.exposePort(4400)));
  } finally {
    await closeTransport(sb);
  }
}
host().catch(() => { console.error("Demo deployment failed while " + stage); process.exitCode = 1; });
