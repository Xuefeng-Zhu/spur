import React, { useState, useEffect } from "react";
import {
  Background,
  ReactFlow,
  Handle,
  Position,
  EdgeLabelRenderer,
  BaseEdge,
  getSmoothStepPath,
  useReactFlow,
  useViewport,
  MarkerType,
  Panel,
} from "@xyflow/react";
import {
  Boxes,
  Database,
  Globe,
  LockKeyhole,
  Minus,
  Plus,
  Scan,
  ChevronRight,
  MapPin,
  Clock3,
  Box,
} from "lucide-react";
import { Tooltip, TooltipTrigger, TooltipContent } from "./ui/tooltip";

export const serviceStatus = (svc) => (svc.status === "running" ? svc.sandboxStatus || svc.status : svc.status);

export function Dot({ status }) {
  return <span aria-hidden className="dot" data-status={status} />;
}

function Uptime({ since }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  const minutes = Math.floor((now - Date.parse(since)) / 60000);
  if (!(minutes >= 0)) return null;
  return (
    <span title={`Since deployment · ${since}`}>
      <Clock3 />
      {minutes >= 60 && Math.floor(minutes / 60) + "h "}
      {minutes ? (minutes % 60) + "m" : "<1m"} up
    </span>
  );
}

function Card({ svc, active, onClick, demo }) {
  const db = svc.type === "postgres";
  const Icon = db ? Database : Globe;
  const status = serviceStatus(svc);
  const endpoint = svc.url || (svc.host && svc.host + ":443");
  const region = svc.region || endpoint?.match(/aws-([a-z]{2}-[a-z-]+-\d+)/)?.[1];
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" onClick={onClick} className="service-card nodrag" aria-pressed={active}>
          <span className="node-header">
            <span className={db ? "service-icon" : "service-icon app-icon"}>
              <Icon size={22} strokeWidth={1.6} />
            </span>
            <span className="min-w-0">
              <strong>{svc.name}</strong>
              <small>{db ? "PostgreSQL 17" : "Web service"}</small>
            </span>
            <span className="service-status">
              <Dot status={status} />
              {status || "pending"}
            </span>
          </span>
          <span className="node-id">
            <Box size={14} />
            <span>
              {svc.sandboxId ||
                (endpoint?.length > 40 ? endpoint.slice(0, 16) + "…" + endpoint.slice(-16) : endpoint) ||
                (demo && db ? "Private database" : "Waiting for endpoint")}
            </span>
          </span>
          <span className="node-footer">
            {region && (
              <span>
                <MapPin />
                {region}
              </span>
            )}
            {status === "running" && <Uptime since={svc.deployedAt} />}
            <ChevronRight className="ml-auto" />
          </span>
        </button>
      </TooltipTrigger>
      {endpoint && <TooltipContent className="font-mono break-all">{endpoint}</TooltipContent>}
    </Tooltip>
  );
}

// Keep node measurements in React Flow when fresh worker snapshots arrive.
const ServiceContext = React.createContext(null);

function ServiceNode({ id, data: { vertical } }) {
  const { services, selected, onSelect, demo } = React.useContext(ServiceContext);
  const svc = services.find(s => s.name === id);
  return (
    <>
      {svc.type === "app" ? (
        <Handle type="source" position={vertical ? Position.Bottom : Position.Right} />
      ) : (
        <Handle type="target" position={vertical ? Position.Top : Position.Left} />
      )}
      {id === "web" && <Handle id="qa" type="source" position={Position.Left}/>}
      <Card svc={svc} demo={demo} active={selected === id} onClick={() => onSelect(id)} />
    </>
  );
}

function Tunnel(props) {
  const [path, x, y] = getSmoothStepPath(props);
  return (
    <>
      <BaseEdge path={path} markerEnd={props.markerEnd} />
      <EdgeLabelRenderer>
        <span className="tunnel" style={{ transform: `translate(-50%,-50%) translate(${x}px,${y}px)` }}>
          <LockKeyhole size={13} />
          TLS tunnel :5432
        </span>
      </EdgeLabelRenderer>
    </>
  );
}

function ForkNode({data}) {
  return <div className="qa-node">
    <Handle type="target" position={Position.Right}/>
    <Dot status="deploying"/>{data.fork}
  </div>;
}
const nodeTypes = { service: ServiceNode, qa: ForkNode };
const edgeTypes = { tunnel: Tunnel };
const fit = { padding: 0.1, maxZoom: 1 };

function Zoom() {
  const flow = useReactFlow();
  const { zoom } = useViewport();
  return (
    <Panel position="bottom-left" className="zoom">
      <button aria-label="Zoom out" onClick={() => flow.zoomOut()}>
        <Minus size={15} />
      </button>
      <button aria-label="Reset zoom" onClick={() => flow.zoomTo(1)}>
        {Math.round(zoom * 100)}%
      </button>
      <button aria-label="Zoom in" onClick={() => flow.zoomIn()}>
        <Plus size={15} />
      </button>
      <button aria-label="Fit services" onClick={() => flow.fitView(fit)}>
        <Scan size={15} />
      </button>
    </Panel>
  );
}

export function Canvas({ forks = [], demo, services, selected, onSelect }) {
  const [vertical, setVertical] = useState(window.innerWidth < 820);
  const [flow, setFlow] = useState(null);
  const ref = React.useRef(null);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      setVertical(entry.contentRect.width < 820);
      flow?.fitView(fit);
    });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [flow]);
  const apps = services.filter((s) => s.type === "app");
  const databases = services.filter((s) => s.type === "postgres");
  const nodes = [apps, databases].flatMap((items, col) =>
    items.map((svc, i) => {
      const offset = i - (items.length - 1) / 2;
      return {
        id: svc.name,
        type: "service",
        position: vertical ? { x: offset * 368, y: col * 244 } : { x: col * 592, y: offset * 248 },
        data: { vertical },
      };
    }),
  );
  const db = demo ? databases[0] : databases.find((s) => s.host);
  const edges = db
    ? apps.map((s) => ({
        id: s.name,
        source: s.name,
        target: db.name,
        type: "tunnel",
        markerEnd: { type: MarkerType.ArrowClosed, color: "#8396ac", width: 16, height: 16 },
      }))
    : [];
  forks.forEach(({fork}, i) => {
    nodes.push({ id:fork, type:"qa", position:{x:-300,y:56+(i-(forks.length-1)/2)*92}, data:{fork} });
    edges.push({id:fork,source:"web",sourceHandle:"qa",target:fork,animated:true});
  });
  return (
    <div ref={ref} className="service-canvas">
      <ServiceContext.Provider value={{ services, selected, onSelect, demo }}>
        <ReactFlow
          key={vertical + ":" + nodes.map((n) => n.id).join(",")}
          defaultNodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          fitView
          fitViewOptions={fit}
          minZoom={0.1}
          onInit={setFlow}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={false}
          nodesFocusable={false}
          edgesFocusable={false}
          zoomOnScroll={false}
          panOnDrag={!vertical}
          preventScrolling={false}
          proOptions={{ hideAttribution: true }}
        >
          <Background gap={22} size={1.25} color="#34383e" />
          {services.length > 0 && <Zoom />}
        </ReactFlow>
      </ServiceContext.Provider>
      {!services.length && (
        <div className="empty-message">
          <Boxes size={24} />
          <h2>No services</h2>
          <p>Use Add service to deploy an app or PostgreSQL.</p>
        </div>
      )}
    </div>
  );
}
