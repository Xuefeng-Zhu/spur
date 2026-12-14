import React, { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Database, GitBranch, Globe, Plus, Trash2, X, Play, Terminal, Settings2, Boxes, GitFork, Loader2, ExternalLink, RefreshCw, Github, Zap } from "lucide-react";
import "./index.css";

const api = async (method, url, body) => {
  const r = await fetch(url, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const ct = r.headers.get("content-type") || "";
  return ct.includes("json") ? r.json() : r.text();
};

function useSpur() {
  const [state, setState] = useState({ projects: {} });
  const [logs, setLogs] = useState([]);
  useEffect(() => {
    const es = new EventSource("/api/events");
    es.addEventListener("state", (e) => setState(JSON.parse(e.data)));
    es.addEventListener("log", (e) => setLogs((l) => [...l.slice(-1500), JSON.parse(e.data)]));
    return () => es.close();
  }, []);
  return { state, logs };
}

const statusColor = {
  running: "bg-emerald-400",
  deploying: "bg-amber-400 animate-pulse",
  forking: "bg-violet-400 animate-pulse",
  failed: "bg-rose-500",
  deleting: "bg-zinc-500 animate-pulse",
};

function Dot({ status }) {
  return <span className={`inline-block w-2 h-2 rounded-full ${statusColor[status] || "bg-zinc-500"}`} />;
}

function App() {
  const { state, logs } = useSpur();
  const projects = Object.values(state.projects || {});
  const [pid, setPid] = useState(null);
  const project = state.projects?.[pid] || projects[0];
  const [envName, setEnvName] = useState("production");
  const env = project?.envs?.[envName] || project?.envs?.production;
  const [selected, setSelected] = useState(null);
  const [modal, setModal] = useState(null);

  useEffect(() => {
    if (project && !project.envs[envName]) setEnvName("production");
  }, [project, envName]);

  if (!project)
    return (
      <Shell>
        <div className="h-[80vh] grid place-items-center">
          <div className="text-center">
            <div className="text-6xl mb-4">🛤️</div>
            <h1 className="text-3xl font-semibold mb-2">Spur</h1>
            <p className="text-zinc-400 mb-6">Railway-style deploys on Archil sandboxes. Every environment forks in seconds.</p>
            <button className="btn-primary" onClick={() => api("POST", "/api/projects", { name: prompt("Project name", "guestbook") || "guestbook" })}>
              <Plus size={16} /> New project
            </button>
          </div>
        </div>
      </Shell>
    );

  const services = Object.values(env?.services || {});
  const svc = selected && env?.services?.[selected];

  return (
    <Shell>
      <header className="flex items-center gap-3 px-5 h-14 border-b border-white/5 bg-[#13111c]/80 backdrop-blur sticky top-0 z-20">
        <span className="text-xl">🛤️</span>
        <span className="font-semibold">Spur</span>
        <span className="text-zinc-600">/</span>
        <select className="bg-transparent font-medium outline-none" value={project.id} onChange={(e) => setPid(e.target.value)}>
          {projects.map((p) => (
            <option key={p.id} value={p.id} className="bg-zinc-900">
              {p.name}
            </option>
          ))}
        </select>
        <span className="text-zinc-600">/</span>
        <EnvPicker project={project} env={envName} setEnv={(e) => { setEnvName(e); setSelected(null); }} />
        <div className="flex-1" />
        <button className="btn-ghost" onClick={() => api("POST", "/api/refresh")} title="Sync status from Archil">
          <RefreshCw size={15} />
        </button>
        <button className="btn-fork" onClick={() => setModal("fork")}>
          <GitFork size={15} /> Fork environment
        </button>
        <button className="btn-primary" onClick={() => setModal("new")}>
          <Plus size={15} /> New
        </button>
      </header>

      {env?.forkedFrom && (
        <div className="mx-5 mt-4 rounded-lg border border-violet-500/30 bg-violet-500/10 px-4 py-2 text-sm flex items-center gap-3">
          <GitBranch size={15} className="text-violet-300" />
          <span>
            <b>{env.name}</b> is a fork of <b>{env.forkedFrom}</b>
            {env.status === "forking" && <> · forking…</>}
            {env.forkSeconds && <> · sandboxes + database forked in <b className="text-violet-200">{env.forkSeconds}s</b>, live in <b className="text-violet-200">{env.readySeconds}s</b></>}
          </span>
          <div className="flex-1" />
          <button className="text-rose-300 hover:text-rose-200 flex items-center gap-1" onClick={() => { if (confirm(`Delete ${env.name}?`)) { api("DELETE", `/api/projects/${project.id}/envs/${env.name}`); } }}>
            <Trash2 size={14} /> Delete environment
          </button>
        </div>
      )}

      <Canvas services={services} selected={selected} onSelect={setSelected} env={env} />

      {svc && <Panel project={project} env={env} svc={svc} logs={logs} onClose={() => setSelected(null)} />}
      {modal === "new" && <NewModal project={project} env={env} onClose={() => setModal(null)} />}
      {modal === "fork" && <ForkModal project={project} env={env} onClose={() => setModal(null)} onForked={(n) => { setEnvName(n); setModal(null); }} />}
    </Shell>
  );
}

function Shell({ children }) {
  return <div className="min-h-screen text-zinc-100 bg-[#100e17] dotted">{children}</div>;
}

function EnvPicker({ project, env, setEnv }) {
  const envs = Object.values(project.envs);
  return (
    <div className="flex items-center gap-1">
      {envs.map((e) => (
        <button key={e.name} onClick={() => setEnv(e.name)} className={`px-3 py-1 rounded-full text-sm flex items-center gap-1.5 border ${env === e.name ? (e.name === "production" ? "border-emerald-500/50 bg-emerald-500/10" : "border-violet-500/50 bg-violet-500/15") : "border-white/10 text-zinc-400 hover:text-zinc-200"}`}>
          {e.name === "production" ? <Zap size={13} /> : <GitBranch size={13} />}
          {e.name}
          {e.status === "forking" && <Loader2 size={12} className="animate-spin" />}
        </button>
      ))}
    </div>
  );
}

function Canvas({ services, selected, onSelect, env }) {
  const db = services.filter((s) => s.type === "postgres");
  const apps = services.filter((s) => s.type === "app");
  if (!services.length)
    return (
      <div className="h-[70vh] grid place-items-center text-zinc-500">
        <div className="text-center">
          <Boxes className="mx-auto mb-3" />
          Empty environment. Click <b>New</b> to deploy a repo or add Postgres.
        </div>
      </div>
    );
  return (
    <div className="relative px-10 py-16 flex flex-wrap items-center justify-center gap-24 min-h-[70vh]">
      <svg className="absolute inset-0 w-full h-full pointer-events-none" />
      <div className="flex flex-col gap-8">{apps.map((s) => <Card key={s.name} s={s} active={selected === s.name} onClick={() => onSelect(s.name)} />)}</div>
      {apps.length > 0 && db.length > 0 && (
        <div className="flex items-center text-zinc-500 text-xs gap-2">
          <div className="w-16 border-t border-dashed border-zinc-600" />
          <span className="whitespace-nowrap">private tunnel</span>
          <div className="w-16 border-t border-dashed border-zinc-600" />
        </div>
      )}
      <div className="flex flex-col gap-8">{db.map((s) => <Card key={s.name} s={s} active={selected === s.name} onClick={() => onSelect(s.name)} />)}</div>
    </div>
  );
}

function Card({ s, active, onClick }) {
  const Icon = s.type === "postgres" ? Database : s.source?.repo ? Github : Globe;
  const last = s.deploys?.[0];
  return (
    <button onClick={onClick} className={`w-72 text-left rounded-xl border p-4 transition shadow-xl shadow-black/30 ${active ? "border-violet-400 bg-[#1d1a2b]" : "border-white/10 bg-[#181622] hover:border-white/25"}`}>
      <div className="flex items-center gap-2 mb-3">
        <div className={`w-8 h-8 rounded-lg grid place-items-center ${s.type === "postgres" ? "bg-sky-500/15 text-sky-300" : "bg-violet-500/15 text-violet-300"}`}>
          <Icon size={16} />
        </div>
        <div className="font-semibold">{s.name}</div>
        <div className="flex-1" />
        <Dot status={s.status} />
      </div>
      {s.type === "app" ? (
        <div className="text-xs text-zinc-400 truncate">{s.url ? s.url.split(".")[0] + ".archil.app" : "no domain yet"}</div>
      ) : (
        <div className="text-xs text-zinc-400">PostgreSQL 17 · data on Archil disk</div>
      )}
      <div className="mt-3 flex items-center gap-2 text-xs text-zinc-500">
        <span className="capitalize">{s.status}</span>
        {s.forkSeconds && <span className="text-violet-300">· forked in {s.forkSeconds}s</span>}
        {!s.forkSeconds && last?.seconds && <span>· deployed in {last.seconds}s</span>}
        {s.sandboxStatus && s.sandboxStatus !== "running" && <span className="text-amber-300">· {s.sandboxStatus} (wakes on request)</span>}
      </div>
    </button>
  );
}

function Panel({ project, env, svc, logs, onClose }) {
  const [tab, setTab] = useState(svc.type === "postgres" ? "data" : "deployments");
  useEffect(() => setTab(svc.type === "postgres" ? "data" : "deployments"), [svc.name, env.name]);
  const base = `/api/projects/${project.id}/envs/${env.name}/services/${svc.name}`;
  const tabs = svc.type === "postgres" ? ["data", "logs", "settings"] : ["deployments", "variables", "logs", "settings"];
  return (
    <aside className="fixed right-0 top-14 bottom-0 w-[620px] max-w-full bg-[#15131e] border-l border-white/10 z-30 flex flex-col shadow-2xl">
      <div className="px-5 pt-4 pb-3 border-b border-white/5">
        <div className="flex items-center gap-2">
          {svc.type === "postgres" ? <Database size={18} className="text-sky-300" /> : <Globe size={18} className="text-violet-300" />}
          <h2 className="font-semibold text-lg">{svc.name}</h2>
          <Dot status={svc.status} />
          <span className="text-xs text-zinc-500">{env.name}</span>
          <div className="flex-1" />
          {svc.url && (
            <a className="btn-ghost text-xs" href={`https://${svc.url}`} target="_blank">
              <ExternalLink size={13} /> Open
            </a>
          )}
          {svc.type === "app" && (
            <button className="btn-ghost text-xs" onClick={() => api("POST", `${base}/redeploy`)}>
              <Play size={13} /> Redeploy
            </button>
          )}
          <button className="btn-ghost" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        {svc.url && <div className="text-xs text-zinc-400 mt-1 font-mono">https://{svc.url}</div>}
        <div className="flex gap-4 mt-3 text-sm">
          {tabs.map((t) => (
            <button key={t} onClick={() => setTab(t)} className={`capitalize pb-1 border-b-2 ${tab === t ? "border-violet-400 text-white" : "border-transparent text-zinc-500 hover:text-zinc-300"}`}>
              {t}
            </button>
          ))}
        </div>
      </div>
      <div className="flex-1 overflow-auto p-5">
        {tab === "deployments" && <Deployments svc={svc} env={env} logs={logs} />}
        {tab === "variables" && <Variables base={base} svc={svc} env={env} />}
        {tab === "logs" && <RuntimeLogs base={base} />}
        {tab === "data" && <Data base={base} key={env.name} />}
        {tab === "settings" && <SettingsTab svc={svc} />}
      </div>
    </aside>
  );
}

function Deployments({ svc, env, logs }) {
  const mine = useMemo(() => {
    const live = logs.filter((l) => l.env === env.name && l.service === svc.name);
    return live.length ? live : svc.logs || [];
  }, [logs, svc, env.name]);
  const ref = useRef();
  useEffect(() => ref.current?.scrollTo(0, 1e9), [mine.length]);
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

const LogBox = React.forwardRef(({ lines }, ref) => (
  <div ref={ref} className="rounded-lg bg-black/50 border border-white/5 p-3 font-mono text-[12px] leading-5 h-[55vh] overflow-auto">
    {lines.map((l, i) => (
      <div key={i} className={l.startsWith("$ ") ? "text-violet-300 mt-1" : l.startsWith("ERROR") ? "text-rose-400" : /Deployed|Live at|Forked/.test(l) ? "text-emerald-300" : "text-zinc-300"}>
        {l}
      </div>
    ))}
    {!lines.length && <div className="text-zinc-600">No build logs in this session yet.</div>}
  </div>
));

function Variables({ base, svc, env }) {
  const [k, setK] = useState("");
  const [v, setV] = useState("");
  const vars = svc.vars || {};
  const injected = { PORT: "8080", SPUR_ENVIRONMENT: env.name, DATABASE_URL: Object.values(env.services).some((s) => s.type === "postgres") ? "postgresql://postgres:••••@127.0.0.1:5432/postgres" : undefined };
  return (
    <div className="space-y-3 text-sm">
      {Object.entries(vars).map(([key, val]) => (
        <div key={key} className="flex items-center gap-2 font-mono text-xs bg-white/[0.03] rounded px-3 py-2">
          <span className="text-violet-300 w-48 truncate">{key}</span>
          <span className="flex-1 truncate">{val}</span>
          <button onClick={() => api("POST", `${base}/vars`, { vars: { [key]: null } })} className="text-zinc-500 hover:text-rose-400">
            <Trash2 size={13} />
          </button>
        </div>
      ))}
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (k) api("POST", `${base}/vars`, { vars: { [k]: v } }); setK(""); setV(""); }}>
        <input className="input w-48 font-mono" placeholder="KEY" value={k} onChange={(e) => setK(e.target.value.toUpperCase())} />
        <input className="input flex-1 font-mono" placeholder="value" value={v} onChange={(e) => setV(e.target.value)} />
        <button className="btn-primary">Add</button>
      </form>
      <div className="pt-4 text-xs text-zinc-500 uppercase tracking-wide">Injected by Spur</div>
      {Object.entries(injected).filter(([, x]) => x).map(([key, val]) => (
        <div key={key} className="flex gap-2 font-mono text-xs text-zinc-400 px-3">
          <span className="w-48 text-zinc-500">{key}</span>
          <span className="truncate">{val}</span>
        </div>
      ))}
      <p className="text-xs text-zinc-500">Saving a variable rewires the running service without a rebuild.</p>
    </div>
  );
}

function RuntimeLogs({ base }) {
  const [text, setText] = useState("loading…");
  const load = () => api("GET", `${base}/runtime-logs`).then(setText);
  useEffect(() => { load(); const t = setInterval(load, 4000); return () => clearInterval(t); }, [base]);
  return <LogBox lines={String(text).split("\n")} />;
}

function Data({ base }) {
  const [q, setQ] = useState("SELECT id, name, body FROM notes ORDER BY id;");
  const [out, setOut] = useState(null);
  const [busy, setBusy] = useState(false);
  const runQ = async () => { setBusy(true); const r = await api("POST", `${base}/sql`, { query: q }); setOut(r); setBusy(false); };
  useEffect(() => { runQ(); }, [base]);
  return (
    <div className="space-y-3">
      <textarea className="input w-full h-24 font-mono text-xs" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") runQ(); }} />
      <div className="flex gap-2">
        <button className="btn-primary" onClick={runQ} disabled={busy}>{busy ? <Loader2 size={14} className="animate-spin" /> : <Terminal size={14} />} Run</button>
        <button className="btn-ghost text-xs" onClick={() => setQ("SELECT count(*) FROM notes;")}>count</button>
        <button className="btn-ghost text-xs" onClick={() => setQ("SELECT pg_size_pretty(pg_database_size('postgres')) AS size, now();")}>size</button>
      </div>
      <pre className={`rounded-lg bg-black/50 border border-white/5 p-3 text-[12px] overflow-auto max-h-[50vh] ${out && !out.ok ? "text-rose-300" : "text-zinc-200"}`}>{out ? out.output : "…"}</pre>
    </div>
  );
}

function SettingsTab({ svc }) {
  return (
    <div className="text-sm space-y-2 font-mono text-xs text-zinc-400">
      <div><span className="text-zinc-500 w-32 inline-block">archil sandbox</span>{svc.sandboxId}</div>
      <div><span className="text-zinc-500 w-32 inline-block">sandbox state</span>{svc.sandboxStatus || "running"}</div>
      {svc.source && <div><span className="text-zinc-500 w-32 inline-block">source</span>{svc.source.repo ? `${svc.source.repo} @ ${svc.source.branch || "main"} ${svc.source.rootDir || ""}` : svc.source.dir}</div>}
      {svc.host && <div><span className="text-zinc-500 w-32 inline-block">tcp endpoint</span>{svc.host}:443</div>}
      <p className="font-sans text-zinc-500 pt-3">Idle sandboxes pause on their own and wake on the next request, so unused previews cost nothing.</p>
    </div>
  );
}

function NewModal({ project, env, onClose }) {
  const [repo, setRepo] = useState("https://github.com/Xuefeng-Zhu/spur");
  const [branch, setBranch] = useState("main");
  const [rootDir, setRootDir] = useState("examples/guestbook");
  const [name, setName] = useState("web");
  const base = `/api/projects/${project.id}/envs/${env.name}`;
  return (
    <Modal title="Add to environment" onClose={onClose}>
      <div className="space-y-5">
        <div className="space-y-2">
          <div className="text-sm font-medium flex items-center gap-2"><Github size={15} /> Deploy a GitHub repo</div>
          <input className="input w-full" value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="https://github.com/owner/repo" />
          <div className="flex gap-2">
            <input className="input flex-1" value={branch} onChange={(e) => setBranch(e.target.value)} placeholder="branch" />
            <input className="input flex-1" value={rootDir} onChange={(e) => setRootDir(e.target.value)} placeholder="root directory" />
            <input className="input w-28" value={name} onChange={(e) => setName(e.target.value)} placeholder="service" />
          </div>
          <button className="btn-primary w-full justify-center" onClick={() => { api("POST", `${base}/services`, { name, repo, branch, rootDir }); onClose(); }}>Deploy</button>
        </div>
        <div className="border-t border-white/10 pt-4">
          <button className="w-full rounded-lg border border-sky-500/30 bg-sky-500/10 hover:bg-sky-500/20 p-3 flex items-center gap-3 text-left" onClick={() => { api("POST", `${base}/postgres`, {}); onClose(); }}>
            <Database className="text-sky-300" size={18} />
            <div><div className="font-medium">PostgreSQL</div><div className="text-xs text-zinc-400">Postgres 17 in its own sandbox, data on an Archil disk, forkable</div></div>
          </button>
        </div>
      </div>
    </Modal>
  );
}

function ForkModal({ project, env, onClose, onForked }) {
  const [name, setName] = useState("pr-" + Math.floor(Math.random() * 90 + 10));
  const [branch, setBranch] = useState("");
  const hasRepo = Object.values(env.services).some((s) => s.source?.repo);
  return (
    <Modal title={`Fork ${env.name}`} onClose={onClose}>
      <p className="text-sm text-zinc-400 mb-4">Copies every service in <b>{env.name}</b>, running processes and the database included, into a new isolated environment with its own URLs. Copy-on-write, so it takes seconds regardless of data size.</p>
      <div className="space-y-2">
        <input className="input w-full" value={name} onChange={(e) => setName(e.target.value)} placeholder="environment name" />
        {hasRepo && <input className="input w-full" value={branch} onChange={(e) => setBranch(e.target.value)} placeholder="deploy a branch into the fork (optional), e.g. feature/new-banner" />}
        <button className="btn-fork w-full justify-center" onClick={async () => { await api("POST", `/api/projects/${project.id}/envs/${env.name}/fork`, { name, branch }); setTimeout(() => onForked(name.toLowerCase().replace(/[^a-z0-9-]+/g, "-")), 400); }}>
          <GitFork size={15} /> Fork environment
        </button>
      </div>
    </Modal>
  );
}

function Modal({ title, children, onClose }) {
  return (
    <div className="fixed inset-0 bg-black/60 z-40 grid place-items-center" onClick={onClose}>
      <div className="w-[520px] rounded-xl border border-white/10 bg-[#181622] p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center mb-4"><h3 className="font-semibold">{title}</h3><div className="flex-1" /><button onClick={onClose}><X size={16} /></button></div>
        {children}
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")).render(<App />);
