import React, { useState } from "react";
import { FlaskConical, GitFork, Loader2, Play, Check, X, Circle } from "lucide-react";
import { Badge } from "./ui/badge";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "./ui/dialog";

export function Verdict({status}) {
  if (!status) return null;
  return <Badge variant="outline" className="qa-verdict" data-result={status}>
    <FlaskConical size={13}/> QA {status}
  </Badge>;
}

function describe(step) {
  if (step.action === "sql") return step.query;
  if (step.action === "http") return "GET " + step.path;
  return step.form == null ? "Visit " + step.path : "Submit form " + (step.form+1) + " on " + step.path;
}
function expectation(e) {
  if (e.status) return "HTTP " + e.status;
  if (e.contains) return "Shows “" + e.contains + "”";
  if (e.count != null) return "Row count equals " + e.count;
  return "More rows than step " + (e.increasedFrom + 1);
}

function Scenario({item}) {
  return <article className="qa-card">
    <div className="flex gap-2 items-start">
      <h3 className="grow font-medium">{item.title}</h3>
      <span className="qa-state" data-result={item.status}>{item.status}</span>
    </div>
    <div className="qa-meta"><GitFork size={13}/><code>{item.fork}</code> · {item.kind}
      {item.seconds != null && <span className="ml-auto">{item.seconds}s</span>}</div>
    <ol>{item.steps.map((s,i) => <li key={i}>{i+1}. {describe(s)}</li>)}</ol>
    {item.expect.map((e,i) => {
      const pass = item.results?.[i];
      const Icon = pass == null ? Circle : pass ? Check : X;
      return <p className="flex items-center gap-2" key={i}>
        <Icon size={14} data-result={pass == null ? "" : pass ? "pass" : "fail"}/>{expectation(e)}
      </p>;
    })}
    {item.reason && <p role="alert" data-result="fail">{item.reason}</p>}
    {item.hint && <p className="text-zinc-300">Possible cause · {item.hint}</p>}
    {item.screenshot && <Dialog>
      <DialogTrigger className="qa-shot"><img src={item.screenshot} alt={item.title + " screenshot"}/></DialogTrigger>
      <DialogContent aria-describedby={undefined} className="sm:max-w-4xl">
        <DialogTitle>{item.title}</DialogTitle>
        <img src={item.screenshot} alt={item.fork}/>
      </DialogContent>
    </Dialog>}
    {(item.excerpt || item.observed) && <details>
      <summary>Results and logs</summary>
      <pre>{item.observed?.map((o,i) => "Step "+(i+1)+" · "+JSON.stringify(o)).join("\n")}{"\n"}{item.excerpt}</pre>
    </details>}
  </article>;
}

export function QA({ env, allowed, submit }) {
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const run = env.qaRuns?.[0];
  const running = busy || ["planning","running"].includes(run?.status);
  async function start() {
    setBusy(true);
    setError("");
    try { await submit(); } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  return <section className="qa">
    <div className="flex gap-3 flex-wrap items-center">
      <h2>Scenarios</h2>
      {run?.status === "planning" && <span aria-live="polite">Planning…</span>}
      <span className="qa-meta" aria-live="polite">{run ?
        [run.commit?.slice(0,8),run.planner,run.parallel && run.parallel+" parallel",run.seconds != null && run.seconds+"s"].filter(Boolean).join(" · ")
        : busy ? "Planning…" : allowed ? "Each test runs in a temporary copy of this environment." : "Open a demo or PR preview to run QA."}</span>
      <button className="btn-primary ml-auto" disabled={running || !allowed || !env.services.web?.url} onClick={start}>
        {running ? <Loader2 className="animate-spin" size={15}/> : <Play size={15}/>} Run QA
      </button>
    </div>
    {run?.fallbackReason && <p className="qa-meta">planner fell back: {run.fallbackReason}</p>}
    {run?.plannerLog?.length > 0 && <details>
      <summary>Planner log</summary>
      <pre>{run.plannerLog.join("\n")}</pre>
    </details>}
    {(error || run?.reason) && <p className="field-error" role="alert">{error || run.reason}</p>}
    <div className="qa-grid">{run?.scenarios.map(item => <Scenario key={item.fork} item={item}/>)}</div>
  </section>;
}
