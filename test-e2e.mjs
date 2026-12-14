import * as S from "./src/engine.js";
S.bus.on("log", (l) => console.log(`[${l.env}/${l.service}] ${l.line}`));
const step = process.argv[2];
if (step === "up") {
  S.createProject("guestbook");
  await S.addPostgres("guestbook", "production");
  await S.deployApp("guestbook", "production", "web", { dir: "./examples/guestbook" });
}
if (step === "sql") console.log((await S.sql("guestbook", process.argv[3] || "production", "postgres", process.argv[4])).output);
if (step === "fork") { const e = await S.forkEnv("guestbook", "production", process.argv[3] || "pr-1"); console.log(e.forkSeconds, e.readySeconds); }
if (step === "del") await S.deleteEnv("guestbook", process.argv[3]);
