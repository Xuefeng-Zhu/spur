import React, { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Database, GitBranch, Globe, Plus, Trash2, X, Play, Terminal, Boxes, GitFork, Loader2, ExternalLink, RefreshCw, Github, Zap, Layers3, Network, Route } from "lucide-react";
import "./index.css";

const api = async (method, url, body) => {
  const r = await fetch(url, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const ct = r.headers.get("content-type") || "";
  const result = ct.includes("json") ? await r.json() : await r.text();
  if (r.status === 202 && result.job) {
    await new Promise(resolve => setTimeout(resolve, 1000));
    return api("GET", "/api/jobs/" + result.job);
  }
  if (!r.ok) throw new Error(result?.error || result?.output || result || `Request failed (${r.status})`);
  return result;
};

function useSpur() {
  const [state, setState] = useState(null);
  const [logs, setLogs] = useState([]);
  useEffect(() => {
    const es = new EventSource("/api/events");
    es.addEventListener("state", (e) => setState(JSON.parse(e.data)));
    es.addEventListener("log", (e) => setLogs((l) => [...l.slice(-1500), JSON.parse(e.data)]));
    const poll = () => api("GET", "/api/state").then(setState).catch(() => {});
    poll();
    const timer = setInterval(poll, 5000);
    return () => { clearInterval(timer); es.close(); };
  }, []);
  return { state, logs, setState };
}

const statusColor = {
  running: "bg-emerald-400",
  paused: "bg-amber-400",
  pending: "bg-amber-400 animate-pulse",
  deploying: "bg-amber-400 animate-pulse",
  forking: "bg-violet-400 animate-pulse",
  failed: "bg-rose-500",
  deleting: "bg-zinc-500 animate-pulse",
};

function Dot({ status }) {
  return <span className={`inline-block w-2 h-2 rounded-full ${statusColor[status] || "bg-zinc-500"}`} />;
}

const time = (seconds) => `${Number(seconds).toFixed(1)}s`;
const serviceStatus = (svc) => svc.status === "running" ? svc.sandboxStatus || svc.status : svc.status;

const readOnly = { disabled: true, title: "Editing is available on live demo-* previews only" };

function App() {
  const { state, logs, setState } = useSpur();
  const demo = state?.demo;
  const projects = Object.values(state?.projects || {});
  const [pid, setPid] = useState(null);
  const project = state?.projects?.[pid] || projects[0];
  const [envName, setEnvName] = useState("production");
  const env = project?.envs[envName] || project?.envs.production;
  const locked = demo && !(state.online && env?.relay);
  const [selected, setSelected] = useState(null);
  const [modal, setModal] = useState(null);
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);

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
    } catch (err) {
      setError(err.message);
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <div className="workspace">
      <header className={demo ? "topbar demo-bar" : "topbar"}>
        <div className="wordmark"><span className="brand-mark"><Route size={17} /></span> Spur</div>
        {project && <label className="project-picker">
          <Layers3 size={15} />
          <select aria-label="Project" value={project.id} onChange={(e) => { setPid(e.target.value); selectEnv("production"); }}>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>}
        {demo && <span className="demo-badge">{state.online ? "Live demo · 30 min previews" : "Control plane offline - read-only"}</span>}
        <button className="btn-ghost ml-auto" onClick={refresh} disabled={refreshing} aria-label="Refresh sandbox status">
          <RefreshCw size={15} className={refreshing ? "animate-spin" : ""} />
        </button>
      </header>

      <div className={project ? "workspace-body" : "workspace-body workspace-empty"}>
        {project && <nav className="sidebar" aria-label="Environments">
          <h2>Environments</h2>
          {Object.values(project.envs).map((item) => (
            <button key={item.name} className="environment-link" aria-current={env.name === item.name ? "page" : undefined} onClick={() => selectEnv(item.name)}>
              {item.name === "production" ? <Zap size={15} /> : <GitBranch size={15} />}
              <span>{item.name}</span>
              {demo && <span className="ml-auto flex" title={`Status · ${item.status}`} aria-label={item.status}><Dot status={item.status} /></span>}
              {item.status === "forking" && <Loader2 size={13} className="animate-spin" />}
            </button>
          ))}
        </nav>}

        <main className="workspace-main">
          {error && <p className="workspace-error" role="alert">{error}</p>}
          {!state && <p className="empty-message"><Loader2 size={18} className="animate-spin" /> Connecting to Spur</p>}
          {state && !project && <div className="empty-message">
            <Boxes size={26} />
            <h1>No projects yet</h1>
            <button className="btn-primary" onClick={async () => {
              const name = prompt("Project name");
              if (!name?.trim()) return;
              try { await api("POST", "/api/projects", { name }); } catch (err) { setError(err.message); }
            }}><Plus size={16} /> New project</button>
          </div>}

          {env && <>
            <div className="canvas-header">
              <div className="environment-heading">
                <h1>{env.name}</h1>
                {env.forkedFrom && <p><GitBranch size={14} /> Forked from <button className="text-link" onClick={() => selectEnv(env.forkedFrom)}>{env.forkedFrom}</button></p>}
              </div>
              <div className="canvas-actions">
                <button className="btn-ghost add-service" {...(demo && readOnly)} onClick={() => setModal("new")}><Plus size={16} /> Add service</button>
                <button className="btn-fork" onClick={() => setModal("fork")} disabled={env.status === "forking" || !Object.keys(env.services).length} {...(demo && !state.online && readOnly)}>
                  <GitFork size={17} /> Fork environment
                </button>
              </div>
            </div>

            <div className="canvas-frame">
              <div className="canvas-toolbar">
                <span><Network size={15} /> Services <small>{Object.keys(env.services).length}</small></span>
                {demo && !env.relay && <strong title="Recorded time from fork request to healthy preview"><GitFork size={16} /> pr-1 live in {time(project.envs["pr-1"].readySeconds)}</strong>}
                {(!demo || env.relay) && env.readySeconds != null && <strong><GitFork size={14} /> Live in {time(env.readySeconds)}</strong>}
                {env.status === "forking" && <strong role="status"><Loader2 size={14} className="animate-spin" /> Forking</strong>}
                {env.status === "failed" && <strong className="text-rose-300">{demo ? "Health check failed" : "Fork failed"}</strong>}
              </div>
              <Canvas services={Object.values(env.services)} selected={selected} onSelect={setSelected} />
              {env.error && <p className="workspace-error" role="alert">{env.error}</p>}
            </div>
            {env.forkedFrom && env.status !== "forking" && <div className="environment-footer">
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
      </div>
      {selected && env?.services[selected] && <Panel locked={locked} demo={demo} key={`${project.id}/${env.name}/${selected}`} project={project} env={env} svc={env.services[selected]} logs={logs} onClose={() => setSelected(null)} />}
      {modal === "new" && <NewModal project={project} env={env} onClose={() => setModal(null)} />}
      {modal === "fork" && <ForkModal demo={demo} logs={logs} project={project} env={env} onClose={() => setModal(null)} onForked={(name) => { selectEnv(name); setModal(null); }} />}
    </div>
  );
}

function Canvas({ services, selected, onSelect }) {
  const apps = services.filter((s) => s.type === "app");
  const databases = services.filter((s) => s.type === "postgres");
  const connected = apps.length > 0 && databases.length > 0;
  const cards = (items) => items.map((svc) => <Card key={svc.name} svc={svc} active={selected === svc.name} onClick={() => onSelect(svc.name)} />);
  return (
    <div className="service-canvas">
      {services.length ? <div className="service-layout">
        {apps.length > 0 && <div className="service-column">{cards(apps)}</div>}
        {connected && <div className="service-edge"><span>TLS tunnel</span></div>}
        {databases.length > 0 && <div className="service-column">{cards(databases)}</div>}
      </div> : <div className="empty-message"><Boxes size={24} /><p>Use Add service to deploy an app or Postgres.</p></div>}
    </div>
  );
}

function Card({ svc, active, onClick }) {
  const db = svc.type === "postgres";
  const Icon = db ? Database : Globe;
  const status = serviceStatus(svc);
  const deploySeconds = svc.deploys?.[0]?.seconds;
  const timing = svc.forkSeconds != null ? `Forked in ${time(svc.forkSeconds)}` : deploySeconds != null ? `Deployed in ${time(deploySeconds)}` : "";
  return (
    <button type="button" onClick={onClick} className="service-card" aria-pressed={active}>
      <div className="service-card-header">
        <span className={db ? "service-icon service-icon-db" : "service-icon"}><Icon size={19} /></span>
        <div><strong>{svc.name}</strong><p>{db ? "PostgreSQL 17" : "Web service"}</p></div>
      </div>
      <div className="service-endpoint" title={svc.url || svc.host}>
        {svc.url || (db ? "TLS tunnel" : "Waiting for endpoint")}
      </div>
      <div className="service-card-footer">
        <span className="service-status"><Dot status={status} /> {status}</span>
        {timing && <span>{timing}</span>}
      </div>
    </button>
  );
}

function Panel({ locked, demo, project, env, svc, logs, onClose }) {
  const [tab, setTab] = useState(svc.type === "postgres" ? "data" : "deployments");
  const [error, setError] = useState("");
  const [deploying, setDeploying] = useState(false);
  const base = `/api/projects/${project.id}/envs/${env.name}/services/${svc.name}`;
  const tabs = svc.type === "postgres" ? ["data", "logs", "settings"] : ["deployments", "variables", "logs", "settings"];
  return (
    <aside className="service-panel" aria-label={`${svc.name} service`}>
      <div className="px-5 pt-4 pb-3 border-b border-white/5">
        <div className="flex items-center gap-2">
          {svc.type === "postgres" ? <Database size={18} className="text-sky-300" /> : <Globe size={18} className="text-violet-300" />}
          <h2 className="font-semibold text-lg">{svc.name}</h2>
          <Dot status={serviceStatus(svc)} />
          <span className="text-xs text-zinc-500">{env.name}</span>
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
          <button className="btn-ghost" aria-label="Close service details" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        {svc.url && <div className="text-xs text-zinc-400 mt-1 font-mono break-all">https://{svc.url}</div>}
        <div className="flex gap-4 mt-3 text-sm" aria-label="Service views">
          {tabs.map((t) => (
            <button key={t} aria-pressed={tab === t} onClick={() => setTab(t)} className={`capitalize pb-1 border-b-2 ${tab === t ? "border-indigo-300 text-white" : "border-transparent text-zinc-400 hover:text-zinc-200"}`}>
              {t}
            </button>
          ))}
        </div>
      </div>
      <div className="flex-1 overflow-auto p-5">
        {error && <p className="field-error" role="alert">{error}</p>}
        {tab === "deployments" && <Deployments project={project.id} svc={svc} env={env} logs={logs} />}
        {tab === "variables" && <Variables demo={locked} preview={demo && !locked} base={base} svc={svc} env={env} />}
        {tab === "logs" && <RuntimeLogs base={base} />}
        {tab === "data" && <Data preview={demo && !locked} demo={demo} base={base} key={env.name} />}
        {tab === "settings" && <SettingsTab svc={svc} />}
      </div>
    </aside>
  );
}

function Deployments({ project, svc, env, logs }) {
  const mine = useMemo(() => {
    const live = logs.filter((l) => l.project === project && l.env === env.name && l.service === svc.name);
    return live.length ? live : svc.logs || [];
  }, [logs, project, svc, env.name]);
  const ref = useRef();
  useEffect(() => { ref.current?.scrollTo(0, 1e9); }, [mine.length]);
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        {(svc.deploys || []).slice(0, 4).map((d) => (
          <div key={d.id} className="rounded-lg border border-white/10 bg-white/[0.02] px-3 py-2 text-sm flex items-center gap-2">
            <Dot status={d.status === "success" ? "running" : d.status === "building" ? "deploying" : "failed"} />
            <span className="font-mono text-xs text-zinc-300">{d.source}</span>
            {d.note && <span className="text-xs text-violet-300">{d.note}</span>}
            <div className="flex-1" />
            <span className="text-xs text-zinc-500">{d.seconds ? `${d.seconds}s` : d.status}</span>
          </div>
        ))}
      </div>
      <LogBox ref={ref} lines={mine.map((l) => l.line)} />
    </div>
  );
}

const LogBox = React.forwardRef(({ lines, empty = "No build logs yet." }, ref) => (
  <div ref={ref} className="rounded-lg bg-black/50 border border-white/5 p-3 font-mono text-[12px] leading-5 h-[55vh] overflow-auto">
    {lines.map((l, i) => (
      <div key={i} className={l.startsWith("$ ") ? "text-violet-300 mt-1" : l.startsWith("ERROR") ? "text-rose-400" : /Deployed|Live at|Forked/.test(l) ? "text-emerald-300" : "text-zinc-300"}>
        {l}
      </div>
    ))}
    {!lines.length && <div className="text-zinc-400">{empty}</div>}
  </div>
));

function Variables({ demo, preview, base, svc, env }) {
  const [keyName, setKeyName] = useState(preview ? "BANNER" : "");
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const vars = svc.vars || {};
  const injected = { PORT: "8080", SPUR_ENVIRONMENT: env.name, DATABASE_URL: Object.values(env.services).some((s) => s.type === "postgres") ? "postgresql://postgres:••••@127.0.0.1:5432/postgres" : undefined };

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
      {preview && <p className="text-zinc-400">BANNER appears on the public guestbook. Use sample text only.</p>}
      {Object.entries(vars).map(([key, val]) => (
        <div key={key} className="variable-row">
          <span className="text-indigo-300 truncate">{key}</span>
          <span className="truncate">{val}</span>
          <button aria-label={`Remove ${key}`} disabled={busy || demo} onClick={() => save({ [key]: null })} className="btn-ghost"><Trash2 size={13} /></button>
        </div>
      ))}
      <form className="variable-row" title={demo ? readOnly.title : undefined} onSubmit={async (e) => {
        e.preventDefault();
        if (await save({ [keyName]: value })) { setKeyName(preview ? "BANNER" : ""); setValue(""); }
      }}>
        <input disabled={demo || preview} aria-label="Variable name" className="input font-mono" placeholder="KEY" required pattern="[A-Za-z_][A-Za-z0-9_]*" value={keyName} onChange={(e) => setKeyName(e.target.value.toUpperCase())} />
        <input disabled={demo} maxLength={preview ? 120 : undefined} aria-label="Variable value" className="input font-mono" placeholder="Value" required value={value} onChange={(e) => setValue(e.target.value)} />
        <button className="btn-primary" disabled={busy} {...(demo && readOnly)}>Save</button>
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
      {preview && <button className="btn-ghost" type="button" onClick={() => setQuery("INSERT INTO notes (name, body) VALUES ('Judge', 'Preview only');")}>Use sample INSERT</button>}
      <label htmlFor="sql-query" className="text-sm font-medium">SQL query</label>
      {demo && <p className="text-xs text-zinc-400">{preview ? "SELECT, INSERT, UPDATE or DELETE on notes · one statement · 3s timeout" : "One SELECT on notes · 200 rows · 3s timeout"}</p>}
      <textarea id="sql-query" className="input w-full h-28 font-mono text-xs" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); runQuery(); }
      }} />
      <button className="btn-primary" disabled={busy || !query.trim()}>{busy ? <Loader2 size={14} className="animate-spin" /> : <Terminal size={14} />} Run query</button>
      <pre aria-live="polite" className={`rounded-lg bg-black/35 border border-white/10 p-3 text-xs overflow-auto max-h-[50vh] ${out && !out.ok ? "text-rose-300" : "text-zinc-200"}`}>{out?.output || "Query results appear here."}</pre>
    </form>
  );
}

function SettingsTab({ svc }) {
  return (
    <div className="space-y-2 font-mono text-xs text-zinc-400 break-all">
      <div><span className="text-zinc-500 w-32 inline-block">archil sandbox</span>{svc.sandboxId || (svc.runtimeLogs != null ? "Hidden" : "Pending")}</div>
      <div><span className="text-zinc-500 w-32 inline-block">sandbox state</span>{serviceStatus(svc)}</div>
      {svc.source && <div><span className="text-zinc-500 w-32 inline-block">source</span>{svc.source.repo ? `${svc.source.repo} @ ${svc.source.branch || "main"} ${svc.source.rootDir || ""}` : svc.source.dir}</div>}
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
        <label>Repository URL<input className="input" type="url" required value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="https://github.com/owner/repo" /></label>
        <div className="grid grid-cols-2 gap-2">
          <label>Branch<input className="input" value={branch} onChange={(e) => setBranch(e.target.value)} placeholder="main" /></label>
          <label>Root directory<input className="input" value={rootDir} onChange={(e) => setRootDir(e.target.value)} placeholder="." /></label>
        </div>
        <label>Service name<input className="input" required value={name} onChange={(e) => setName(e.target.value)} /></label>
        <button className="btn-primary justify-center" disabled={busy}>Deploy</button>
      </form>
      <button className="btn-ghost mt-4 w-full justify-center border border-white/10" disabled={busy} onClick={() => add("postgres", {})}>
        <Database size={16} /> Add PostgreSQL
      </button>
      {error && <p className="field-error" role="alert">{error}</p>}
    </Modal>
  );
}

function ForkModal({ demo, logs, project, env, onClose, onForked }) {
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
  const target = name.startsWith("demo-") ? name : "demo-" + name;
  const progress = logs.findLast(log => log.env === target) ||
    project.envs[target]?.services.web?.logs?.at(-1);
  const hasRepo = Object.values(env.services).some((s) => s.source?.repo);

  useEffect(() => {
    if (started === null) return;
    const timer = setInterval(() => setElapsed((performance.now() - started) / 1000), 100);
    return () => clearInterval(timer);
  }, [started]);

  async function fork(event) {
    event.preventDefault();
    setError("");
    setElapsed(0);
    setStarted(performance.now());
    try {
      const result = await api("POST", `/api/projects/${project.id}/envs/${env.name}/fork`, { name, branch });
      onForked(result.name);
    } catch (err) {
      setError(err.message);
    } finally {
      setStarted(null);
    }
  }

  return (
    <Modal title="Fork environment" onClose={onClose} busy={started !== null}>
      <p className="mb-4 text-sm text-zinc-300">Create an isolated copy of {env.name} with its own service URLs and database.</p>
      {demo && <p className="text-sm mb-3">Public demo-* preview · expires in 30 min. Use sample data only.</p>}
      {demo && started && progress && <p role="status">{progress.env} · {progress.line}</p>}
      <form className="modal-form" onSubmit={fork}>
        <label>Environment name<input className="input" required value={name} disabled={started !== null} onChange={(e) => setName(e.target.value)} /></label>
        {hasRepo && <label>Branch (optional)<input className="input" value={branch} disabled={started !== null} onChange={(e) => setBranch(e.target.value)} /></label>}
        <button className="btn-fork justify-center" disabled={started !== null || !name.trim()}>
          {started === null ? <><GitFork size={16} /> Fork environment</> : <><Loader2 size={16} className="animate-spin" /> Forking · {time(elapsed)}</>}
        </button>
      </form>
      {error && <p className="field-error" role="alert">{error}</p>}
    </Modal>
  );
}

function Modal({ title, children, onClose, busy = false }) {
  const ref = useRef();
  useEffect(() => { ref.current.showModal(); }, []);
  return (
    <dialog ref={ref} className="workspace-dialog" aria-label={title} onCancel={(e) => {
      e.preventDefault();
      if (!busy) onClose();
    }}>
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-semibold">{title}</h2>
        <button className="btn-ghost" aria-label="Close dialog" onClick={onClose} disabled={busy}><X size={16} /></button>
      </div>
      {children}
    </dialog>
  );
}

createRoot(document.getElementById("root")).render(<App />);
