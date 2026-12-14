import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { sandboxOf, closeTransport, listProjects, sql } from "../src/engine.js";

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
      "src/demo-query.js", "demo/state.json", "demo/package.json", "web/dist"]);
    await run(`mkdir -p ${dir}`);
    await sb.files.uploadFile(archive, dir + "/upload.tgz");
    stage = "installing demo dependencies";
    await run(`cd ${dir}
tar xzf upload.tgz
mv demo/package.json .
npm install --omit=dev --ignore-scripts --no-audit --no-fund`);

    const existing = await run(`archil services list | node -e '
      const services = JSON.parse(require("fs").readFileSync(0));
      console.log(services.some(s => s.name === "spur-demo"));
    '`);
    if (existing.trim() === "true") {
      stage = "restarting demo";
      await run("archil services restart spur-demo");
    } else {
      const secrets = {};
      for (const [name, variable] of [["production", "DEMO_PRODUCTION"], ["pr-1", "DEMO_PREVIEW"]]) {
        stage = "provisioning reader for " + name;
        secrets[variable] = randomBytes(32).toString("hex");
        const result = await sql("guestbook", name, "postgres", `
          BEGIN;
          CREATE ROLE spur_demo_reader LOGIN CONNECTION LIMIT 5 PASSWORD '${secrets[variable]}';
          ALTER ROLE spur_demo_reader SET default_transaction_read_only = on;
          GRANT SELECT ON public.notes TO spur_demo_reader;
          COMMIT;`);
        if (!result.ok) throw Error();
      }
      stage = "creating demo service";
      await run(`archil services create spur-demo --dir ${dir} --tcp-port 4400 \
        --env SPUR_DEMO=1 --env PORT=4400 --env NODE_ENV=production \
        --env "DEMO_PRODUCTION=$DEMO_PRODUCTION" --env "DEMO_PREVIEW=$DEMO_PREVIEW" \
        -- node src/server.js`, secrets);
    }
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
