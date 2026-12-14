// This function also runs inside the sandbox. Keep detection independent of the worker.
export function detect(files, pkg = {}, procfile = "", python = "") {
  const has = name => files.includes(name);
  const web = procfile.match(/^web:[ \t]*(.+)$/m)?.[1].trim();
  const steps = [];
  let kind, start;
  if (has("package.json")) {
    kind = "Node.js";
    steps.push(has("package-lock.json") || has("npm-shrinkwrap.json") ? "npm ci" : "npm install");
    if (pkg.scripts?.build) steps.push("npm run build");
    if (pkg.scripts?.start) start = "npm start";
    else if (pkg.main || has("server.js") || has("index.js"))
      start = 'node -- "$(node -p \'require("./package.json").main || (require("fs").existsSync("server.js") ? "server.js" : "index.js")\')"';
  } else if (has("requirements.txt") || has("pyproject.toml") || has("app.py") || has("main.py")) {
    kind = "Python";
    steps.push("python3 -m venv /opt/spur-venv", ". /opt/spur-venv/bin/activate");
    if (has("requirements.txt")) steps.push("pip install -r requirements.txt");
    else if (has("pyproject.toml")) steps.push("pip install .");
    const module = has("app.py") ? "app" : has("main.py") ? "main" : null;
    if (module) start = /FastAPI\s*\(|Starlette\s*\(/.test(python)
      ? 'uvicorn ' + module + ':app --host 0.0.0.0 --port "$PORT"' : "python " + module + ".py";
  }
  if (!start && has("index.html")) {
    kind ||= "Static";
    start = 'python3 -m http.server "$PORT"';
  }
  if (!web && !start) throw Error("No start command found. Check the root directory or add web: to Procfile.");
  return { kind: kind || "Procfile", steps, start: web || start };
}

export const build = `set -e
cd /app
node <<'NODE'
const fs = require("fs");
const detect = ${detect.toString()};
const files = fs.readdirSync(".");
const read = file => files.includes(file) ? fs.readFileSync(file, "utf8") : "";
const plan = detect(files, JSON.parse(read("package.json") || "{}"), read("Procfile"), read("app.py") || read("main.py"));
console.log("Detected " + plan.kind);
fs.writeFileSync("/tmp/spur-build", plan.steps.join("\\n"));
fs.writeFileSync("/opt/spur-start", (plan.kind === "Python" ? ". /opt/spur-venv/bin/activate\\n" : "") + plan.start);
NODE
if grep -q venv /tmp/spur-build; then
  apt-get update -qq && apt-get install -y -qq python3-venv >/dev/null
fi
export npm_config_audit=false npm_config_fund=false
bash -ex /tmp/spur-build
echo "Build complete"`;
