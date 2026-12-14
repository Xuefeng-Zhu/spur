import React, { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Database, GitBranch, Globe, Plus, Trash2, X, Play, Terminal, Boxes, GitFork, Loader2, ExternalLink, RefreshCw, Github, Layers3, Network } from "lucide-react";
import { demoName, owned } from "../../src/policy.js";
import { repoError, projectId } from "../../src/repository.js";
import { toast } from "sonner";
import { QA, Verdict } from "./components/QA";
import { Canvas, Dot, serviceStatus } from "./components/Canvas";
import { Timeline, time } from "./components/Timeline";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Textarea } from "./components/ui/textarea";
import { Badge } from "./components/ui/badge";
import { Dialog, DialogContent, DialogTitle } from "./components/ui/dialog";
import { Tooltip, TooltipProvider, TooltipTrigger, TooltipContent } from "./components/ui/tooltip";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "./components/ui/select";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "./components/ui/tabs";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "./components/ui/table";
import { ScrollArea } from "./components/ui/scroll-area";
import { Toaster } from "./components/ui/sonner";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "@xyflow/react/dist/style.css";
import "./index.css";

const api = async (method, url, body) => {
  const r = await fetch(url, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const ct = r.headers.get("content-type") || "";
  const result = ct.includes("json") ? await r.json() : await r.text();
  if (!r.ok) throw new Error(result?.error || result?.output || result || `Request failed (${r.status})`);
  if (r.status === 202 && result.job) {
    await new Promise(resolve => setTimeout(resolve, 1000));
    return api("GET", "/api/jobs/" + result.job);
  }
  return result;
};

function useSpur() {
  const [offline, setOffline] = useState(false);
  const [state, setState] = useState(null);
  const [logs, setLogs] = useState([]);
  useEffect(() => {
    const es = new EventSource("/api/events");
    es.onopen = () => setOffline(false);
    es.onerror = () => setOffline(true);
    es.addEventListener("state", (e) => setState(JSON.parse(e.data)));
    es.addEventListener("log", (e) => setLogs((l) => [...l.slice(-1500), JSON.parse(e.data)]));
    // Some proxies buffer SSE. Keep the worker snapshot current there too.
    const poll = () => api("GET", "/api/state").then(snapshot => {
      setState(snapshot);
      setOffline(false);
    }).catch(() => setOffline(true));
    poll();
    const timer = setInterval(poll, 5000);
    return () => { clearInterval(timer); es.close(); };
  }, []);
  return { state, logs, offline, setState };
}

function Picker({ label, value, items, onChange, icon, onNew }) {
  return <Select value={value} onValueChange={v => v === "+new" ? onNew() : onChange(v)}>
    <SelectTrigger aria-label={label}>{icon}<SelectValue /></SelectTrigger>
    <SelectContent position="popper" align="start">
      {items.map(item => <SelectItem key={item.id || item.name} value={item.id || item.name}>{item.name}{item.pr && " · " + (item.pr.title.length > 36 ? item.pr.title.slice(0, 35) + "…" : item.pr.title)}</SelectItem>)}
      {onNew && <SelectItem className="border-t mt-1 text-primary" value="+new"><span className="flex items-center gap-2"><Plus size={15}/>New project</span></SelectItem>}
    </SelectContent>
  </Select>;
}

const readOnly = { disabled: true, title: "Editing is available on live demo-* previews only" };

function App() {
  const { state, logs, offline, setState } = useSpur();
  const demo = state?.demo;
  const projects = Object.values(state?.projects || {});
  const [pid, setPid] = useState(null);
  const project = state?.projects?.[pid] || projects[0];
  const [envName, setEnvName] = useState("production");
  const env = project?.envs[envName] || project?.envs.production;
  const locked = demo && !(state.online && (owned(env) || project?.relay));
  const [selected, setSelected] = useState(null);
  const [modal, setModal] = useState(null);
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  const [creating, setCreating] = useState(null);
  const [createError, setCreateError] = useState("");
  useEffect(() => {
    if (!creating) return;
    if (state?.projects[creating]) {
      setPid(creating);
      selectEnv("production");
      setModal(null);
      setCreating(null);
      return;
    }
    const timer = setInterval(() => api("GET", "/api/state").then(setState).catch(() => {}), 800);
    return () => clearInterval(timer);
  }, [creating, state]);

  async function create(data) {
    setCreating(data.id);
    setCreateError("");
    try {
      await api("POST", "/api/projects", data);
    } catch (err) {
      const snapshot = await api("GET", "/api/state").catch(() => null);
      if (snapshot?.projects[data.id]) {
        setState(snapshot);
        toast.error("Deployment failed. See the build logs.");
      } else {
        setCreateError(err.message);
        setCreating(null);
      }
      return;
    }
    await api("GET", "/api/state").then(setState).catch(() => {});

  }

  function newProject() {
    setCreateError("");
    setModal("project");
  }

  function selectEnv(name) {
    setEnvName(name);
    setSelected(null);
    setError("");
  }

  async function refresh() {
    setRefreshing(true);
    setError("");
    try {
      setState(await api("POST", "/api/refresh"));
      toast.success("Sandbox status refreshed");
    } catch (err) {
      setError(err.message);
    } finally {
      setRefreshing(false);
    }
  }

  const services = Object.values(env?.services || {});
  const canFork = (!demo || state.online) && env?.status !== "forking" &&
    services.length > 0 && services.every(s => s.status === "running") &&
    (!project.repository || env.services.web);
  const qa = env?.qaRuns?.[0];
  const fork = demo && !project?.relay && !owned(env) ? project?.envs["pr-1"] : env?.forkedFrom ? env : Object.values(project?.envs || {}).filter(e => !e.qa && e.forkedFrom === env?.name && e.readySeconds != null).at(-1);
  return (
    <div className="workspace">
      <header className="topbar">
        <div className="wordmark">
          <svg width="26" height="26" viewBox="0 0 32 32" fill="currentColor" aria-hidden="true"><path d="M11 2H31L27 9H7ZM6 13H26L22 20H2ZM5 24H18L14 31H1Z"/></svg>Spur
        </div>
        {project && <>
          <span className="slash">/</span>
          <Picker label="Project" onNew={!demo || state.online ? newProject : undefined} value={project.id} items={projects} icon={<Layers3/>} onChange={id => {setPid(id); selectEnv("production");}}/>
          <span className="slash">/</span>
          <Picker label="Environment" value={env.name} items={Object.values(project.envs).filter(e => !e.qa)} icon={<GitBranch/>} onChange={selectEnv}/>
        </>}
        <div className="ml-auto"/>
        {demo && <Badge variant="outline" className="demo-badge">{state.online ? <>Public demo<span> · previews auto-delete after 30 min</span></> : <>Control plane offline<span> · read-only</span></>}</Badge>}
        <Tooltip>
          <TooltipTrigger asChild><button className="btn-ghost" onClick={refresh} disabled={refreshing} aria-label="Refresh sandbox status">
            <RefreshCw size={15} className={refreshing ? "animate-spin" : ""} />
          </button></TooltipTrigger>
          <TooltipContent>Refresh sandbox status</TooltipContent>
        </Tooltip>
      </header>

        <main className="workspace-main">
          {error && <p className="workspace-error" role="alert">{error}</p>}
          {offline && <p className="workspace-error" role="alert">Connection lost. Reconnecting to Spur…</p>}
          {!state && !offline && <p className="empty-message"><Loader2 size={18} className="animate-spin" /> Connecting to Spur</p>}
          {state && !project && <div className="empty-message">
            <Boxes size={26} />
            <h1>No projects yet</h1>
            <button className="btn-primary" onClick={newProject}><Plus size={16} /> New project</button>
          </div>}

          {env && <>
            <div className="canvas-header">
              <div className="environment-heading">
                <h1><Network size={18}/>Services <span>{Object.keys(env.services).length}</span></h1>
                {env.forkedFrom && <p><GitBranch size={14} /> Forked from <button className="text-link" onClick={() => selectEnv(env.forkedFrom)}>{env.forkedFrom}</button></p>}
              </div>
              <div className="canvas-actions">
                {demo && !project.repository && <span className="text-xs text-zinc-400" title="Managed by the operator"><Github size={14} className="inline"/> {project.linked ? "Linked" : "Unlinked"}</span>}
                <button className="btn-ghost add-service" disabled={demo} title={demo ? "Adding services is unavailable in the public demo" : undefined} onClick={() => setModal("new")}><Plus size={16} /> Add service</button>
                <button className="btn-fork" onClick={() => setModal("fork")} disabled={!canFork}>
                  <GitFork size={17} /> Fork environment
                </button>
              </div>
            </div>

            <Canvas forks={qa?.scenarios.filter(s => ["forking","running"].includes(s.status))} demo={demo} services={services} selected={selected} onSelect={setSelected} />
            <Tabs key={project.id+"/"+env.name} defaultValue="overview" className="env-tabs">
              <TabsList variant="line" aria-label="Environment views">
                <TabsTrigger value="overview">Overview</TabsTrigger>
                <TabsTrigger value="qa">QA</TabsTrigger>
              </TabsList>
              <Verdict status={env.services.web?.deploys?.find(d => d.status === "success")?.qaStatus}/>
              <TabsContent value="qa">
                <QA env={env} allowed={!demo || !locked && (owned(env) || !!env.pr)}
                  submit={() => api("POST", `/api/projects/${project.id}/envs/${env.name}/qa`, {})}/>
              </TabsContent>
              <TabsContent value="overview">
            {project.repository && <BuildStatus project={project} env={env} logs={logs} demo={demo}/>}
            {!project.repository && (env.error || env.status === "failed") && <p className="workspace-error" role="alert">{env.error || (demo ? "Health check failed" : "Fork failed")}</p>}
            {fork?.readySeconds != null && <Timeline fork={fork} selectEnv={selectEnv}/>}
              </TabsContent>
            </Tabs>
            {project.repository && !env.forkedFrom && <div className="environment-footer">
              <button className="btn-ghost" disabled={locked} onClick={async () => {
                if (!confirm(`Delete ${project.id}, all previews and their data?`)) return;
                try {
                  await api("DELETE", `/api/projects/${project.id}`);
                  setState(await api("GET", "/api/state"));
                  setPid(null);
                  selectEnv("production");
                } catch (err) { setError(err.message); }
              }}><Trash2 size={14}/> Delete project</button>
            </div>}
            {env.forkedFrom && (!env.pr || !project.linked) && env.status !== "forking" && <div className="environment-footer">
              <button className="btn-ghost" {...(locked && readOnly)} onClick={async () => {
                if (!confirm(`Delete ${env.name} and its services?`)) return;
                try {
                  await api("DELETE", `/api/projects/${project.id}/envs/${env.name}`);
                  selectEnv("production");
                } catch (err) { setError(err.message); }
              }}><Trash2 size={14} /> Delete environment</button>
            </div>}
          </>}
        </main>
      {selected && env?.services[selected] && <Panel locked={locked} demo={demo} key={`${project.id}/${env.name}/${selected}`} project={project} env={env} svc={env.services[selected]} logs={logs} onClose={() => setSelected(null)} />}
      {modal === "project" && <ProjectModal demo={demo} busy={!!creating} error={createError} submit={create} onClose={() => setModal(null)}/>}
      {modal === "new" && <NewModal project={project} env={env} onClose={() => setModal(null)} />}
      {modal === "fork" && <ForkModal demo={demo} online={state.online} logs={logs} project={project} env={env} onClose={() => setModal(null)} onForked={async (name) => { await api("GET", "/api/state").then(setState).catch(() => {}); selectEnv(name); setModal(null); }} />}
    </div>
  );
}

function ProjectModal({ demo, busy, submit, error, onClose }) {
  const [repo, setRepo] = useState("https://github.com/Xuefeng-Zhu/spur");
  const [branch, setBranch] = useState("");
  const [rootDir, setRoot] = useState("examples/guestbook");
  const [postgres, setPostgres] = useState(true);
  const [validation, setValidation] = useState("");
  function deploy(event) {
    event.preventDefault();
    const data = { repo, branch, rootDir, postgres };
    const issue = repoError(data);
    setValidation(issue);
    if (!issue) submit({ ...data, id: projectId(repo, demo, crypto.randomUUID().slice(0, 8)) });
  }
  return <Modal title="New project" busy={busy} onClose={onClose}>
    <form onSubmit={deploy} className="modal-form" noValidate>
      <label><span className="flex gap-2 items-center"><Github size={16}/>Public GitHub repository URL</span>
        <Input className="input" type="url" autoComplete="off" value={repo} onChange={e => setRepo(e.target.value)}/>
      </label>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label>Branch<Input className="input" placeholder="Default branch" value={branch} onChange={e => setBranch(e.target.value)}/></label>
        <label>Root directory<Input className="input" placeholder="Repository root" value={rootDir} onChange={e => setRoot(e.target.value)}/></label>
      </div>
      <button type="button" disabled={busy} role="switch" aria-checked={postgres} aria-label="Add PostgreSQL" className="db-option" onClick={() => setPostgres(!postgres)}>
        <Database size={18}/> Add PostgreSQL <span/>
      </button>
      {demo && <p className="text-muted-foreground text-xs leading-5">Anyone can view, edit or delete this project. Use sample data only. Spur deletes the project and its previews after 30 minutes.</p>}
      {(validation || error) && <p className="field-error" role="alert">{validation || error}</p>}
      <button className="btn-primary justify-center" disabled={busy}>{busy ? <><Loader2 size={16} className="animate-spin"/>Checking repository…</> : <><Play size={15}/>Deploy project</>}</button>
    </form>
  </Modal>;
}

function useBuildLogs(project, env, svc, demo) {
  const [saved, setSaved] = useState([]);
  const path = svc && !demo && `/api/projects/${project}/envs/${env.name}/services/${svc.name}/build-logs`;
  useEffect(() => {
    setSaved([]);
    if (!path) return;
    let closed = false;
    const load = () => api("GET", path).then(rows => { if (!closed) setSaved(rows); }).catch(() => {});
    load();
    const timer = svc.status === "deploying" && setInterval(load, 1500);
    return () => { closed = true; clearInterval(timer); };
  }, [path, svc?.status]);
  return saved;
}

function BuildStatus({ project, env, demo, logs }) {
  const { web, postgres } = env.services;
  const [linking, setLinking] = useState(false);
  const latest = web?.deploys?.[0];
  async function link() {
    setLinking(true);
    try {
      await api("POST", "/api/projects/" + project.id + "/link", { enabled: !project.linked });
      toast.success(project.linked ? "GitHub disconnected" : "Watching pushes and pull requests");
    } catch (err) { toast.error(err.message); }
    finally { setLinking(false); }
  }
  const svc = web || postgres;
  const saved = useBuildLogs(project.id, env, svc, demo);
  const failed = svc?.status === "failed" || env.status === "failed";
  const live = !failed && web?.url && web.status === "running";
  const lines = demo ? svc?.logs || [] : [...saved, ...logs.filter(l =>
    l.project === project.id && l.env === env.name && l.service === svc?.name && (!saved.length || l.t > saved.at(-1).t))];
  const ref = useRef(null);
  useEffect(() => {
    const viewport = ref.current?.closest('[data-slot="scroll-area-viewport"]');
    if (viewport) viewport.scrollTop = viewport.scrollHeight;
  }, [lines.at(-1)?.t]);
  return <section className="deploy-status">
    <div className="timeline-title">
      <h2><Github size={17}/>{project.repository.repo.slice("https://github.com/".length)}</h2>
      <span className="lineage"><GitBranch size={14}/>{web?.source?.branch || project.repository.branch || "Default branch"}</span>
      {env.pr ? <a href={env.pr.url} className="text-link" target="_blank" rel="noreferrer">#{env.pr.number} {env.pr.title} ↗</a>
        : !env.forkedFrom && <button className="btn-ghost" onClick={link} disabled={linking || !live && !project.linked}
          title={project.linked ? "Disconnect automatic deploys and PR previews" : "Deploy pushes and run PR code with a copy of your data and variables"}>
          {linking ? <Loader2 size={14} className="animate-spin"/> : project.linked ? <Dot status="running"/> : <Github size={14}/>}
          {project.linked ? (demo ? "Linked · polling" : "Linked · disconnect") : "Link GitHub"}
        </button>}
      {env.pr && <Verdict status={latest?.qaStatus}/>}
      {latest?.docker && <Badge variant="outline">Dockerfile</Badge>}
      {!live && web?.url && web.status === "deploying" && <a className="text-link" href={"https://" + web.url} target="_blank" rel="noreferrer">Open previous app ↗</a>}
      {live && latest?.status === "failed" && <strong className="text-red-300">Build failed · previous app live</strong>}
      {live ? <a className="btn-primary ml-auto" href={"https://" + web.url} target="_blank" rel="noreferrer"><ExternalLink size={14}/>Open app</a>
        : failed ? <strong role="alert" className="ml-auto text-red-300">Deployment failed</strong>
        : <span className="total"><Loader2 size={15} className="animate-spin"/>{web ? "Deploying web" : "Provisioning services"}</span>}
    </div>
    {!project.linked && !env.forkedFrom && live && <p className="mt-2 text-xs text-zinc-400">Linking deploys pushes and runs pull requests with a copy of your data and variables. Only link repositories you trust.</p>}
    {!live && <LogBox ref={ref} lines={lines} empty="Waiting for deployment logs…"/>}
  </section>;
}

function Panel({ locked, demo, project, env, svc, logs, onClose }) {
  const [tab, setTab] = useState(svc.type === "postgres" ? "data" : "deployments");
  const [error, setError] = useState("");
  const [deploying, setDeploying] = useState(false);
  const base = `/api/projects/${project.id}/envs/${env.name}/services/${svc.name}`;
  const trigger = useRef(document.activeElement);
  const tabs = svc.type === "postgres" ? ["data", "logs", "settings"] : ["deployments", "variables", "logs", "settings"];
  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent className="service-panel" onCloseAutoFocus={e => { e.preventDefault(); trigger.current?.focus(); }} showCloseButton={false} aria-describedby={undefined}>
        <Tabs value={tab} onValueChange={setTab} className="h-full min-h-0">
      <div className="px-5 pt-4 pb-3 border-b border-white/5">
        <div className="panel-heading flex items-center gap-2 flex-wrap">
          {svc.type === "postgres" ? <Database size={18} className="text-foreground" /> : <Globe size={18} className="text-foreground" />}
          <DialogTitle className="break-all">{svc.name}</DialogTitle>
          <Dot status={serviceStatus(svc)} />
          <span className="text-xs text-zinc-400 break-all">{env.name}</span>
          <div className="flex-1" />
          {svc.url && (
            <a className="btn-ghost text-xs" href={`https://${svc.url}`} target="_blank" rel="noreferrer">
              <ExternalLink size={13} /> Open
            </a>
          )}
          {svc.type === "app" && (
            <button className="btn-ghost text-xs" disabled={deploying} {...(locked && readOnly)} onClick={async () => {
              setDeploying(true);
              setError("");
              try { await api("POST", `${base}/redeploy`); } catch (err) { setError(err.message); } finally { setDeploying(false); }
            }}>
              <Play size={13} /> Redeploy
            </button>
          )}
          <button className="btn-ghost panel-close" aria-label="Close service details" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        {svc.url && <div className="text-xs text-zinc-400 mt-1 font-mono break-all">https://{svc.url}</div>}
        <TabsList variant="line" aria-label="Service views">
          {tabs.map(t => <TabsTrigger key={t} value={t} className="capitalize">{t}</TabsTrigger>)}
        </TabsList>
      </div>
      {error && <p className="field-error" role="alert">{error}</p>}
      {tabs.map(t => (
        <TabsContent key={t} value={t} className="min-h-0 overflow-auto p-5">
          {t === "deployments" && <Deployments disabled={locked || deploying || svc.status === "deploying"} rollback={async id => {
            setDeploying(true);
            setError("");
            try { await api("POST", base + "/rollback", { id }); toast.success("App restored"); }
            catch (err) { setError(err.message); }
            finally { setDeploying(false); }
          }} project={project.id} svc={svc} env={env} logs={logs} />}
          {t === "variables" && <Variables custom={!!project.repository} locked={locked} demo={demo} base={base} svc={svc} env={env} />}
          {t === "logs" && <RuntimeLogs base={base} />}
          {t === "data" && <Data preview={demo && !locked} demo={demo} base={base} key={env.name} />}
          {t === "settings" && <SettingsTab svc={svc} />}
        </TabsContent>
      ))}
      </Tabs>
      </DialogContent>
    </Dialog>
  );
}

function Deployments({ project, svc, env, logs, disabled, rollback }) {
  const saved = useBuildLogs(project, env, svc, svc.runtimeLogs != null);
  const mine = useMemo(() => {
    const live = logs.filter((l) => l.project === project && l.env === env.name && l.service === svc.name);
    if (svc.logs?.length) return svc.logs;
    if (saved.length && (!live.length || saved.at(-1).t >= live.at(-1).t)) return saved;
    return live;
  }, [logs, project, svc, env.name, saved]);
  const ref = useRef();
  useEffect(() => { ref.current?.lastElementChild?.scrollIntoView({block:"nearest"}); }, [mine.length]);
  return (
    <div className="space-y-4">
      {svc.deploys?.some(d => d.checkpoint || d.sha) && <p className="text-xs text-zinc-400">Rollback restores the app and its variables. Database changes are preserved.</p>}
      <ol className="deploy-list">
        {(svc.deploys || []).map(d => <li key={d.id}>
          <Dot status={d.status === "success" ? "running" : d.status === "building" ? "deploying" : "failed"}/>
          <div className="min-w-0">
            <p className="truncate" title={d.message}>{d.message || d.source} {d.note}</p>
            <div className="flex flex-wrap gap-x-2 text-xs text-zinc-400">
              <code title={d.sha}>{d.sha?.slice(0, 8) || d.id}</code>
              <Verdict status={d.qaStatus}/>
              <span>{d.trigger || "manual"}</span>
              <time title={d.startedAt}>{new Date(d.startedAt).toLocaleString()}</time>
              <span>{d.seconds != null ? time(d.seconds) : d.status}</span>
            </div>
          </div>
          {(d.checkpoint || d.sha) && d.status === "success" && (d === svc.deploys.find(item => item.status === "success")
            ? <span className="text-xs text-emerald-300">Current</span>
            : <button className="btn-ghost" disabled={disabled} onClick={() => rollback(d.id)}>Rollback</button>)}
        </li>)}
      </ol>
      <LogBox ref={ref} lines={mine} />
    </div>
  );
}

const LogBox = React.forwardRef(({ lines, empty = "No build logs yet." }, ref) => (
  <ScrollArea className={lines.length ? "log-view" : "empty-logs"}>
    <div ref={ref} className="log-lines">
      {lines.map((entry, i) => {
        const raw = entry.line ?? entry;
        const stamp = raw.match(/^\d{4}-\d\d-\d\d[T ](\d\d:\d\d:\d\d(?:\.\d+)?)(?: UTC|Z)?\s+/);
        const timestamp = entry.t ? new Date(entry.t).toISOString().slice(11,23) : stamp?.[1];
        const line = stamp ? raw.slice(stamp[0].length) : raw;
        const level = /\b(ERROR|FATAL)\b/i.test(line) ? "error" : /\bWARN(ING)?\b/i.test(line) ? "warn" : line.startsWith("$ ") ? "cmd" : /Deployed|Live at|Forked/.test(line) ? "ok" : "info";
        return <div className="log-line" key={i}>
          {timestamp && <time>{timestamp}</time>}<b data-level={level}>{level}</b><span>{line}</span>
        </div>;
      })}
      {!lines.length && <div className="placeholder"><Terminal size={16}/>{empty}</div>}
    </div>
  </ScrollArea>
));

function Variables({ custom, locked, demo, base, svc, env }) {
  const [keyName, setKeyName] = useState(demo && !custom ? "BANNER" : "");
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const vars = svc.vars || {};
  const injected = { PORT: String(svc.port || 8080), SPUR_ENVIRONMENT: env.name, DATABASE_URL: Object.values(env.services).some((s) => s.type === "postgres") ? `postgresql://${demo && custom ? "spur_app" : "postgres"}:••••@127.0.0.1:5432/postgres` : undefined };

  async function save(vars) {
    setError("");
    setBusy(true);
    try {
      await api("POST", `${base}/vars`, { vars });
      return true;
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3 text-sm">
      {demo && !locked && <p>Variables are visible to the public app. Use sample text only.</p>}
      {Object.entries(vars).map(([key, val]) => (
        <div key={key} className="variable-row">
          <span className="text-foreground truncate">{key}</span>
          <span className="truncate">{val}</span>
          <button aria-label={`Remove ${key}`} disabled={busy || locked} onClick={() => save({ [key]: null })} className="btn-ghost"><Trash2 size={13} /></button>
        </div>
      ))}
      <form className="variable-row" title={locked ? readOnly.title : undefined} onSubmit={async (e) => {
        e.preventDefault();
        if (await save({ [keyName]: value })) { setKeyName(demo && !custom ? "BANNER" : ""); setValue(""); }
      }}>
        <Input disabled={locked || (demo && !custom)} aria-label="Variable name" className="input font-mono" placeholder="KEY" required pattern="[A-Za-z_][A-Za-z0-9_]*" value={keyName} onChange={(e) => setKeyName(e.target.value.toUpperCase())} />
        <Input disabled={locked} maxLength={demo ? 120 : undefined} aria-label="Variable value" className="input font-mono" placeholder="Value" required value={value} onChange={(e) => setValue(e.target.value)} />
        <button className="btn-primary" disabled={busy} {...(locked && readOnly)}>Save</button>
      </form>
      {error && <p className="field-error" role="alert">{error}</p>}
      <h3 className="pt-4 text-sm font-medium">Injected by Spur</h3>
      {Object.entries(injected).filter(([, x]) => x).map(([key, val]) => (
        <div key={key} className="variable-row">
          <span className="text-zinc-400 truncate">{key}</span>
          <span className="truncate" title={val}>{val}</span>
        </div>
      ))}
    </div>
  );
}

function RuntimeLogs({ base }) {
  const [lines, setLines] = useState([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let closed = false;
    let timer;
    async function load() {
      try {
        const text = await api("GET", `${base}/runtime-logs`);
        if (!closed) { setLines(text.trimEnd().split("\n").filter(Boolean)); setError(""); }
      } catch (err) {
        if (!closed) setError(err.message);
      } finally {
        if (!closed) { setLoading(false); timer = setTimeout(load, 4000); }
      }
    }
    load();
    return () => { closed = true; clearTimeout(timer); };
  }, [base]);
  return <>
    {error && <p className="field-error" role="alert">{error}</p>}
    <LogBox lines={lines} empty={loading ? "Loading runtime logs…" : "No runtime logs yet."} />
  </>;
}

function Data({ preview, demo, base }) {
  const [query, setQuery] = useState(demo ? "SELECT * FROM notes ORDER BY id DESC;" : "SELECT current_database(), now();");
  const [out, setOut] = useState(null);
  const [busy, setBusy] = useState(false);
  async function runQuery() {
    if (!query.trim() || busy) return;
    setBusy(true);
    try {
      setOut(await api("POST", `${base}/sql`, { query }));
    } catch (err) {
      setOut({ ok: false, output: err.message });
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); runQuery(); }}>
      <label htmlFor="sql-query" className="text-sm font-medium">SQL query</label>
      {preview && <button className="btn-ghost" type="button" onClick={() => setQuery("INSERT INTO notes (name, body) VALUES ('Judge', 'Preview only');")}>Use sample INSERT</button>}
      {demo && <p className="text-xs text-zinc-400">{preview ? "SELECT, INSERT, UPDATE or DELETE on notes · one statement · 3s timeout" : "One SELECT on notes · 200 rows · 3s timeout"}</p>}
      <Textarea spellCheck={false} id="sql-query" className="input w-full h-28 font-mono text-xs" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); runQuery(); }
      }} />
      <Button className="btn-primary" disabled={busy || !query.trim()}>{busy ? <Loader2 size={14} className="animate-spin" /> : <Terminal size={14} />} Run query</Button>
      <div aria-live="polite"><Results out={out} preview={preview}/></div>
    </form>
  );
}

function Results({out, preview}) {
  if (!out) return <div className="placeholder"><Database size={18}/>Run a query to view rows.</div>;
  // Preview queries run inside a transaction with a timeout and restricted role.
  const output = preview && out.ok
    ? out.output.replace(/^BEGIN\r?\nSET\r?\nSET\r?\n([\s\S]*?)\s+COMMIT\s*$/, "$1")
    : out.output;
  const lines = output.trimEnd().split(/\r?\n/);
  const count = lines.at(-1);
  const aligned = /^-+(?:\+-+)*$/.test(lines[1]) && lines.length >= 3;
  const rows = lines.slice(0,-1).filter((_, i) => !aligned || i !== 1)
    .map(line => line.split(aligned ? "|" : " | ").map(value => aligned ? value.trim() : value));
  const [columns, ...body] = rows;
  // Keep raw output for errors, multiple statements and ambiguous delimiters.
  if (!out.ok || !/^\(\d+ rows?\)$/.test(count) || body.length !== parseInt(count.slice(1)) || !columns || body.some(row => row.length !== columns.length))
    return <pre className={out.ok ? "raw" : "field-error"}>{output}</pre>;
  return <>
    <p className="text-xs text-zinc-400 my-2">{count.slice(1,-1)}</p>
    <Table><TableHeader><TableRow>{columns.map((col,i)=><TableHead key={i}>{col}</TableHead>)}</TableRow></TableHeader>
      <TableBody>{body.map((row,i)=><TableRow key={i}>{row.map((cell,j)=><TableCell key={j}>{cell}</TableCell>)}</TableRow>)}</TableBody>
    </Table>
  </>;
}

function SettingsTab({ svc }) {
  return (
    <div className="space-y-2 font-mono text-xs text-zinc-400 break-all">
      <div><span className="text-zinc-500 w-32 inline-block">archil sandbox</span>{svc.sandboxId || (svc.runtimeLogs != null ? "Hidden" : "Pending")}</div>
      <div><span className="text-zinc-500 w-32 inline-block">sandbox state</span>{serviceStatus(svc)}</div>
      {svc.source && <div><span className="text-zinc-500 w-32 inline-block">source</span>{svc.source.repo ? `${svc.source.repo} @ ${svc.source.branch || "default"} ${svc.source.rootDir || ""}` : svc.source.dir}</div>}
      {svc.host && <div><span className="text-zinc-500 w-32 inline-block">tcp endpoint</span>{svc.host}:443</div>}
    </div>
  );
}

function NewModal({ project, env, onClose }) {
  const [repo, setRepo] = useState("");
  const [branch, setBranch] = useState("");
  const [rootDir, setRootDir] = useState("");
  const [name, setName] = useState("web");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const base = `/api/projects/${project.id}/envs/${env.name}`;

  async function add(service, body) {
    setBusy(true);
    setError("");
    try {
      await api("POST", `${base}/${service}`, body);
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Add service" onClose={onClose}>
      <form className="modal-form" onSubmit={(event) => { event.preventDefault(); add("services", { name, repo, branch, rootDir }); }}>
        <h3 className="flex items-center gap-2 text-sm font-medium"><Github size={16} /> Deploy a GitHub repository</h3>
        <label>Repository URL<Input className="input" type="url" required value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="https://github.com/owner/repo" /></label>
        <div className="grid grid-cols-2 gap-2">
          <label>Branch<Input className="input" value={branch} onChange={(e) => setBranch(e.target.value)} placeholder="Default branch" /></label>
          <label>Root directory<Input className="input" value={rootDir} onChange={(e) => setRootDir(e.target.value)} placeholder="." /></label>
        </div>
        <label>Service name<Input className="input" required value={name} onChange={(e) => setName(e.target.value)} /></label>
        <button className="btn-primary justify-center" disabled={busy}>Deploy</button>
      </form>
      <button className="btn-ghost mt-4 w-full justify-center border border-white/10" disabled={busy} onClick={() => add("postgres", {})}>
        <Database size={16} /> Add PostgreSQL
      </button>
      {error && <p className="field-error" role="alert">{error}</p>}
    </Modal>
  );
}

function ForkModal({ demo, online, project, env, onClose, onForked, logs = [] }) {
  const [name, setName] = useState(() => {
    if (demo) return "demo-" + Math.random().toString(36).slice(2, 7);
    let number = 1;
    while (project.envs[`pr-${number}`]) number++;
    return `pr-${number}`;
  });
  const [branch, setBranch] = useState("");
  const [started, setStarted] = useState(null);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState("");
  const hasRepo = Object.values(env.services).some((s) => s.source?.repo);

  useEffect(() => {
    if (started === null) return;
    const timer = setInterval(() => setElapsed((performance.now() - started) / 1000), 100);
    return () => clearInterval(timer);
  }, [started]);

  const target = demo ? demoName(name) : name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-|-$/g, "").slice(0, 30);
  const preview = project.envs[target];
  const forkLogs = preview?.createdAt ? logs.filter(l => l.project === project.id && l.env === target && l.t >= preview.createdAt) : [];

  async function fork(event) {
    event.preventDefault();
    setError("");
    setElapsed(0);
    setStarted(performance.now());
    try {
      const result = await api("POST", `/api/projects/${project.id}/envs/${env.name}/fork`, { name, branch });
      await onForked(result.name);
    } catch (err) {
      setError(err.message);
    } finally {
      setStarted(null);
    }
  }

  return (
    <Modal title="Fork environment" onClose={onClose} busy={started !== null}>
      {started !== null ? <Timeline elapsed={elapsed} source={env} logs={forkLogs} fork={preview || {relay:demo, name:target, forkedFrom:env.name, services:{}}}/> : <>
      <p className="mb-4 text-sm text-zinc-300">Create an isolated copy of {env.name} with its own service URLs{env.services.postgres && " and database"}.</p>
      {demo && <p className="mb-4 text-sm">Public preview {target} · {project.relay ? "expires with this project" : "expires in 30 min"}. Use sample data only.</p>}
      <form className="modal-form" onSubmit={fork}>
        <label>Environment name<Input className="input" required value={name} disabled={started !== null} onChange={(e) => setName(e.target.value)} /></label>
        {hasRepo && <label>Branch (optional)<Input className="input" value={branch} disabled={started !== null} onChange={(e) => setBranch(e.target.value)} /></label>}
        <button className="btn-fork justify-center" disabled={!target || (demo && !online)}>
          <GitFork size={16} /> Fork environment
        </button>
      </form></>}
      {error && <p className="field-error" role="alert">{error}</p>}
    </Modal>
  );
}

function Modal({ title, children, onClose, busy = false }) {
  const trigger = useRef(document.activeElement);
  return <Dialog open onOpenChange={open => { if (!busy && !open) onClose(); }}>
    <DialogContent onCloseAutoFocus={e => { e.preventDefault(); trigger.current?.focus(); }} aria-describedby={undefined} showCloseButton={!busy} className="workspace-dialog">
      <DialogTitle>{title}</DialogTitle>
      {children}
    </DialogContent>
  </Dialog>;
}

createRoot(document.getElementById("root")).render(<TooltipProvider delayDuration={550}><App /><Toaster /></TooltipProvider>);
