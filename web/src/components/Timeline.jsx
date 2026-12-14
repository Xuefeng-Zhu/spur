import React from "react";
import { ArrowRight, Check, ChevronDown, Database, GitFork, Globe, Activity, Timer } from "lucide-react";

export const time = (seconds) => `${Number(seconds).toFixed(1)}s`;

export function Timeline({ fork, source, elapsed, selectEnv, logs = [] }) {
  const [collapsed, setCollapsed] = React.useState(false);
  const pending = elapsed != null;
  const services = Object.values(source?.services || fork.services);
  const total = pending ? elapsed : fork.readySeconds;
  const hasApp = services.some((s) => s.type === "app");
  const hasDb = services.some((s) => s.type === "postgres");
  // State is saved before the parallel forks finish. Their log events arrive first.
  // Relay snapshots also carry sanitized progress when SSE is delayed.
  const events = [...logs, ...Object.values(fork.services).flatMap(s => s.logs || [])];
  const has = prefix => events.some(e => e.line.startsWith(prefix));
  const upload = events.find(e => e.line === "Uploading");
  const setupEnd = fork.forkSeconds ?? (upload && (Date.parse(upload.t) - Date.parse(fork.createdAt)) / 1000);
  const durations = new Map();
  for (const entry of logs) {
    const match = entry.line.match(/^Forked .* in ([\d.]+)s /);
    if (match) durations.set(entry.service, Number(match[1]));
  }
  const rebuild = fork.relay || services.some(s => s.source?.repo);
  const rows = services.filter(s => !(s.type === "app" && rebuild && !s.forkSeconds)).map(s => {
    const clean = fork.relay && s.type === "app";
    return {
      label: clean ? "Set up web" : `Fork ${s.name}`,
      Icon: s.type === "postgres" ? Database : Globe,
      start: 0,
      end: clean ? setupEnd : fork.services[s.name]?.forkSeconds ?? durations.get(s.name),
      state: clean ? (has("$ install private networking") ? "Networking" : "Creating") : "Forking",
    };
  });
  if (hasApp)
    rows.push({
      label: rebuild ? "Deploy & health check" : hasDb ? "Rewire & health check" : "Start & health check",
      state: has("$ healthcheck") ? "Checking" : has("$ start web") ? "Starting" :
        has("$ build") ? "Building" : upload ? "Uploading" : "Queued",
      Icon: Activity,
      start: setupEnd,
      end: fork.readySeconds,
    });
  const scale = Math.max(total, 0.1, ...rows.map(row => row.end ?? 0));
  const magnitude = 10 ** Math.floor(Math.log10(scale / 5));
  const step = [1, 2, 5, 10].find((n) => n * magnitude >= scale / 5) * magnitude;
  const ticks = [0];
  for (let tick = step; tick < scale * 0.92; tick += step) ticks.push(tick);
  ticks.push(scale);
  return (
    <section className="timeline" aria-label="Fork timeline">
      <div className="timeline-title">
        <h2>
          <GitFork size={17} />
          Fork timeline
        </h2>
        <div className="lineage">
          {fork.forkedFrom}
          <ArrowRight size={14} />
          {selectEnv ? <button onClick={() => selectEnv(fork.name)}>{fork.name}</button> : fork.name}
        </div>
        <span className="total" data-pending={pending}>
          <Timer size={15} />
          {pending ? "Elapsed" : "Ready in"} <b>{time(total)}</b>
        </span>
        {!pending && (
          <button
            className="btn-ghost"
            aria-label="Toggle timeline"
            aria-expanded={!collapsed}
            onClick={() => setCollapsed(!collapsed)}
          >
            <ChevronDown size={16} className={collapsed ? "rotate-180" : ""} />
          </button>
        )}
      </div>
      {!collapsed && (
        <div className="chart">
          <div className="scale">
            {ticks.map((tick) => (
              <span key={tick} style={{ left: (tick / scale) * 100 + "%" }}>
                {time(tick)}
              </span>
            ))}
          </div>
          {rows.map(({ label, Icon, start, end, state }) => (
            <div key={label} className="phase">
              <span>
                <Icon size={15} />
                {label}
              </span>
              <div className="track">
                {ticks.map((tick) => (
                  <span key={tick} style={{ left: (tick / scale) * 100 + "%" }} />
                ))}
                {start != null && (end != null || pending) && (
                  <i
                    style={{
                      left: (start / scale) * 100 + "%",
                      opacity: end == null ? 0.35 : 1,
                      width: (Math.max(0, (end ?? total) - start) / scale) * 100 + "%",
                    }}
                  />
                )}
              </div>
              <span>
                {end != null && start != null ? (
                  <>
                    {time(end - start)}
                    <Check size={15} />
                  </>
                ) : pending ? (
                  state
                ) : (
                  "—"
                )}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
