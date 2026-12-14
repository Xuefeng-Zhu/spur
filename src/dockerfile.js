// Compile a small single-stage Dockerfile to commands for a fresh Archil VM.
// Only the sandbox executes repository commands. Context paths are quoted.
export function dockerPlan(text) {
  const quote = s => "'" + s.replaceAll("'", "'\\''") + "'";
  const steps = ["set -e", "cd /"];
  const runtime = ["set -e", "cd /"];
  let image, command, port = 8080;
  for (const raw of text.replace(/\\\r?\n/g, " ").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const [, instruction, value] = line.match(/^(\w+)\s+(.+)$/) || [];
    const op = instruction?.toUpperCase();
    const fail = () => { throw Error("Dockerfile: unsupported " + (op || "syntax")); };
    if (!image && op !== "FROM") fail();
    if (op === "FROM") {
      if (image || !/^[\w.-]+(?:\/[\w.-]+)*(?::[\w.-]+)?(?:@sha256:[a-f0-9]{64})?$/.test(value)) fail();
      image = value;
    } else if (op === "ENV" || op === "WORKDIR") {
      let script;
      if (op === "ENV") {
        const fields = value.split(/\s+/);
        if (!fields.every(s => /^[A-Za-z_]\w*=[^"'\s$\\]*$/.test(s))) fail();
        script = "export " + fields.map(quote).join(" ");
      } else {
        if (!/^[\w./-]+$/.test(value) || value.startsWith("-")) fail();
        script = "mkdir -p " + quote(value) + " && cd " + quote(value);
      }
      runtime.push(script);
      steps.push(script);
    } else if (op === "COPY") {
      const parts = value.split(/\s+/);
      const dest = parts.pop();
      if (!parts.length || !/^[\w./-]+$/.test(dest) || dest.startsWith("-")) fail();
      const dir = parts.length > 1 || dest.endsWith("/") || dest === ".";
      if (dir) steps.push("mkdir -p " + quote(dest));
      for (const src of parts) {
        if (!/^[\w.*\/-]+$/.test(src) || src.startsWith("-") || src.split("/").includes("..")) fail();
        const path = "/tmp/spur-context/" + src;
        steps.push('for file in ' + path + '; do if [ -d "$file" ]; then mkdir -p ' + quote(dest) +
          ' && cp -a "$file/." ' + quote(dest) + '; else cp -a "$file" ' + quote(dest) + '; fi; done');
      }
    } else if (op === "RUN" || op === "CMD") {
      if (/^(--|<<)/.test(value)) fail();
      let cmd = "sh -c " + quote(value);
      if (value.startsWith("[")) {
        const args = JSON.parse(value);
        if (!Array.isArray(args) || !args.length || args.some(s => typeof s !== "string")) fail();
        cmd = args.map(quote).join(" ");
      }
      if (op === "RUN") steps.push(cmd);
      else command = cmd;
    } else if (op === "EXPOSE") {
      if (!/^[1-9]\d{0,4}(\/tcp)?$/.test(value) || parseInt(value) > 65535) fail();
      port = parseInt(value);
    } else fail();
  }
  if (!image || !command) throw Error("Dockerfile: FROM and CMD required");
  return { image, port, build: steps.join("\n"), start: [...runtime, ". /opt/spur-env", "exec " + command].join("\n") };
}
