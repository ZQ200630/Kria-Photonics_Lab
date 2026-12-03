import { useState } from "react";
import { KNOWN_PANEL_FEATURES } from "../api/capabilities";
import type { BoardSystemInfo, CapabilityNode, CapabilityResult, CapabilitySnapshot } from "../api/capabilities";

const FEATURE_NAMES: Record<string, string> = {
  "feature.monitor": "Monitoring", "feature.tec": "TEC control", "feature.laser": "Laser driver",
  "feature.locking": "Laser locking", "feature.ada": "ADA acquisition", "feature.pam": "PAM scan",
};

function nameFor(id: string): string {
  return FEATURE_NAMES[id] ?? id.replace(/^feature\./, "").replace(/[._-]+/g, " ").replace(/^./, (s) => s.toUpperCase());
}

function describe(node: CapabilityNode): string {
  if (!node.observation) return node.invalidation ? `not observed (${node.invalidation})` : "not observed";
  const code = node.observation.code ? `: ${node.observation.code}` : "";
  return `${node.observation.status}${code}`;
}

function stateFor(value: string): { label: string; kind: string } {
  if (value === "ready") return { label: "Available", kind: "ready" };
  if (["blocked", "unavailable", "failed", "fault"].includes(value)) return { label: "Unavailable", kind: "blocked" };
  return { label: value === "unknown" ? "Unknown" : value.replace(/_/g, " "), kind: "unknown" };
}

export function groupByBoard(nodes: CapabilityNode[]): Array<{ id: string; nodes: CapabilityNode[] }> {
  const groups = new Map<string, CapabilityNode[]>();
  for (const node of nodes) {
    if (node.id.startsWith("feature.")) continue;
    const id = node.id.includes(".") ? node.id.split(".")[0] : "unassigned";
    groups.set(id, [...(groups.get(id) ?? []), node]);
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([id, members]) => ({
    id, nodes: members.sort((a, b) => a.id.localeCompare(b.id)),
  }));
}

function NodeList({ nodes, snapshot }: { nodes: CapabilityNode[]; snapshot: CapabilitySnapshot }) {
  return <ul className="hardware-feature-list">{nodes.map((node) => {
    const status = stateFor(node.availability);
    const related = snapshot.causes.flatMap((cause) => cause.paths
      .filter((path) => path[0] === node.id)
      .map((path) => ({ id: cause.id, path, origin: snapshot.nodes.find((item) => item.id === cause.id) })));
    return <li key={node.id}>
      <details className="hardware-node">
        <summary>
          <span className="hardware-node-name"><strong>{nameFor(node.id)}</strong><small>{node.id}</small></span>
          <span className={`hardware-state ${status.kind}`}><span aria-hidden="true" />{status.label}</span>
          <span className="hardware-chevron" aria-hidden="true">⌄</span>
        </summary>
        <div className="hardware-node-detail">
          {related.map((cause) => <div className="hardware-linked-cause" key={cause.path.join("/")}>
            <strong>Reported cause</strong>
            <p>{cause.path.map(nameFor).join(" → ")}</p>
            {cause.origin && <p>{cause.origin.id}: {describe(cause.origin)} · {cause.origin.source}</p>}
          </div>)}
          {node.prerequisites.length > 0 && <p>Dependencies: {node.prerequisites.join(", ")}</p>}
          <details className="hardware-technical"><summary>Technical details</summary>
            <dl><div><dt>Expected</dt><dd>{node.expected ?? "Not applicable"}</dd></div>
              <div><dt>Observed</dt><dd>{describe(node)}</dd></div>
              <div><dt>Source</dt><dd>{node.source}</dd></div></dl>
            {node.observation?.evidence && <pre>{JSON.stringify(node.observation.evidence, null, 2)}</pre>}
          </details>
        </div>
      </details>
    </li>;
  })}</ul>;
}

function download(snapshot: CapabilitySnapshot) {
  const data = new Blob([JSON.stringify(snapshot, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(data);
  const link = document.createElement("a");
  link.href = url;
  link.download = "capability-diagnostics.json";
  link.click();
  URL.revokeObjectURL(url);
}

function SystemIdentity({ info }: { info: BoardSystemInfo }) {
  const { device, protocol } = info;
  return <dl className="board-identity">
    <div><dt>Board service</dt><dd>{device.service}</dd></div>
    <div><dt>Loaded app</dt><dd>{device.id ?? device.app ?? "Unknown"}</dd></div>
    <div><dt>App version</dt><dd>{device.version ?? "Unknown"}</dd></div>
    <div><dt>App build</dt><dd>{device.build_sha256
      ? <code title={device.build_sha256}>{device.build_sha256.slice(0, 12)}</code> : "Unknown"}</dd></div>
    <div><dt>Control protocol</dt><dd>{protocol}</dd></div>
  </dl>;
}

export function CapabilityPanel({ result }: { result: CapabilityResult }) {
  const [view, setView] = useState<"features" | "boards">("features");
  if (result.status === "legacy") return <section className="capability-panel"><h2>Hardware diagnostics</h2><p className="hardware-notice">This App cannot report its capabilities. Feature controls are disabled until the board App is updated; stop commands remain available.</p></section>;
  if (result.status === "offline") return <section className="capability-panel"><h2>Hardware diagnostics</h2><p className="hardware-notice">Diagnostics are unavailable.</p></section>;
  if (result.status === "incompatible") return <section className="capability-panel">
    <h2>Hardware diagnostics</h2>
    <SystemIdentity info={result.system} />
    <p role="alert" className="hardware-notice">This board App and console are incompatible.
      {result.system.minimum_client_version && <> Required Kria Remote Control version: {result.system.minimum_client_version} or newer.</>}</p>
    <p>Stop acquisition and disconnect, then open Settings and select Check for Updates or install a local update file. The board App may also require an update.</p>
  </section>;
  const snapshot = result.snapshot;
  const boards = snapshot.boards?.length ? snapshot.boards : result.declaredBoards;
  const features = snapshot.nodes.filter((node) => node.id.startsWith("feature.") && node.id.split(".").length === 2);
  const sortedFeatures = [...features].sort((a, b) => {
    const rank = (node: CapabilityNode) => stateFor(node.availability).kind === "blocked" ? 0 : stateFor(node.availability).kind === "unknown" ? 1 : 2;
    return rank(a) - rank(b) || nameFor(a.id).localeCompare(nameFor(b.id));
  });
  const available = features.filter((node) => node.availability === "ready").length;
  const blocked = features.filter((node) => stateFor(node.availability).kind === "blocked").length;
  const unknownFeatures = result.source === "primary" && result.status === "available"
    ? result.system?.device.features?.filter((feature) => !KNOWN_PANEL_FEATURES.has(feature)) ?? [] : [];
  return <section className="capability-panel">
    <div className="hardware-page-heading"><div><span className="hardware-eyebrow">DEVICE OVERVIEW</span>
      <h2>Hardware diagnostics</h2><p>Check available functions and trace issues to their source.</p></div>
      <button type="button" className="hardware-export" onClick={() => download(snapshot)}>Export report <span aria-hidden="true">↗</span></button>
    </div>
    {unknownFeatures.length > 0 && <p role="status" className="hardware-notice">This App supports features not available in this version of Kria Remote Control:
      {" "}{unknownFeatures.join(", ")}. Open Settings and select Check for Updates.</p>}
    {(result.status === "unverified" || result.status === "legacy-observed") && <p className="hardware-notice">Fallback identity is unverified; this report is informational.</p>}
    {result.status === "legacy-observed" && <p className="hardware-notice">Feature controls remain disabled until the board App can confirm its capabilities.</p>}
    {result.status === "stale" && <p className="hardware-notice">The report belongs to a different or older session.</p>}
    {result.status === "available" && result.source === "fallback" && <p className="hardware-notice">Session matches the last primary report; physical board identity is not verified by this report.</p>}
    {snapshot.stage && <p className="hardware-notice">Startup stage: {snapshot.stage}</p>}
    {snapshot.failure && <p className="hardware-notice">{snapshot.failure.code}: {snapshot.failure.message}</p>}
    <div className="hardware-overview">
      <section className="hardware-summary-card"><span className="hardware-card-label">BOARD APPLICATION</span>
        <strong>{result.system?.device.id ?? result.system?.device.app ?? "Unknown App"}</strong>
        <p>{result.system?.device.version ? `Version ${result.system.device.version}` : "Version unavailable"}</p>
      </section>
      <section className="hardware-summary-card"><span className="hardware-card-label">FUNCTIONS</span>
        <strong>{available} <small>/ {features.length} available</small></strong>
        <p>{blocked ? `${blocked} unavailable` : "No unavailable functions reported"}</p>
      </section>
      <section className="hardware-summary-card"><span className="hardware-card-label">BOARD PROFILE</span>
        <strong>{boards?.length ? boards.map((b) => b.display_name).join(" · ") : "Not reported"}</strong>
        <p>{snapshot.mode === "runtime_readiness" ? "Startup checks" : `Source: ${result.source} · generation ${snapshot.generation}`}</p>
      </section>
    </div>
    {result.system && <details className="hardware-identity"><summary>Application details</summary><SystemIdentity info={result.system} /></details>}
    {boards?.length ? <details className="hardware-identity"><summary>Declared boards</summary>
      {result.declaredBoards && <p>Hardware names from the read-only diagnostic service.</p>}
      <ul>{boards.map((board) => <li key={board.id}>
        <strong>{board.display_name}</strong> ({board.id}, revision {board.identity.revision}); definition: {board.definition_inventory};
        assembly: {board.assembly_inventory}
        {board.definition_inventory_source && <small> — {board.definition_inventory_source}</small>}
        {board.assembly_inventory_source && <small> — {board.assembly_inventory_source}</small>}
      </li>)}</ul>
    </details> : <p className="hardware-subtle">The board did not report hardware revisions.</p>}
    <section className="hardware-functions">
      <div className="hardware-section-heading"><div><h3>Function status</h3><p>Select a function to view its details.</p></div>
        <div className="hardware-view-toggle" aria-label="Diagnostic view">
          <button type="button" aria-pressed={view === "features"} onClick={() => setView("features")}>By function</button>
          <button type="button" aria-pressed={view === "boards"} onClick={() => setView("boards")}>By board</button>
        </div>
      </div>
      {view === "features" ? (features.length ? <NodeList nodes={sortedFeatures} snapshot={snapshot} /> : <p className="hardware-empty">No functions reported.</p>) :
        groupByBoard(snapshot.nodes).map((board) => <section key={board.id} className="hardware-board-group"><h4>{board.id}</h4><NodeList nodes={board.nodes} snapshot={snapshot} /></section>)}
    </section>
    {snapshot.causes.length > 0 && <section className="hardware-causes"><h3>Diagnostic causes</h3>
      {snapshot.causes.map((cause) => <details key={cause.id} data-cause={cause.id}>
        <summary>{cause.id}</summary>
        <ul>{cause.paths.map((path) => <li key={path.join("/")}>{path.join(" → ")}</li>)}</ul>
        {snapshot.nodes.filter((node) => node.id === cause.id).map((node) => <p key={node.id}>
          Expected: {node.expected ?? "unknown"}; observed: {describe(node)}; source: {node.source}
          {node.observation?.evidence && <code> Evidence: {JSON.stringify(node.observation.evidence)}</code>}
        </p>)}
      </details>)}
    </section>}
  </section>;
}
