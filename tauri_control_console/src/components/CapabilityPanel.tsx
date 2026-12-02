import { useState } from "react";
import { KNOWN_PANEL_FEATURES } from "../api/capabilities";
import type { BoardSystemInfo, CapabilityNode, CapabilityResult, CapabilitySnapshot } from "../api/capabilities";

function describe(node: CapabilityNode): string {
  if (!node.observation) return node.invalidation ? `not observed (${node.invalidation})` : "not observed";
  const code = node.observation.code ? `: ${node.observation.code}` : "";
  return `${node.observation.status}${code}`;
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

function NodeList({ nodes }: { nodes: CapabilityNode[] }) {
  return <ul>{nodes.map((node) => <li key={node.id}>
    <strong>{node.id}</strong>: {node.availability}; expected: {node.expected ?? "not applicable"}; observed: {describe(node)}
    <small> ({node.source})</small>
  </li>)}</ul>;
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
    <dt>Board service</dt><dd>{device.service}</dd>
    <dt>Loaded app</dt><dd>{device.id ?? device.app ?? "Unknown"}</dd>
    <dt>App version</dt><dd>{device.version ?? "Unknown"}</dd>
    <dt>App build</dt><dd>{device.build_sha256
      ? <code title={device.build_sha256}>{device.build_sha256.slice(0, 12)}</code> : "Unknown"}</dd>
    <dt>Control protocol</dt><dd>{protocol}</dd>
  </dl>;
}

export function CapabilityPanel({ result }: { result: CapabilityResult }) {
  const [view, setView] = useState<"features" | "boards">("features");
  if (result.status === "legacy") return <section><h2>Hardware diagnostics</h2><p>This App cannot report its capabilities. Feature controls are disabled until the board App is updated; stop commands remain available.</p></section>;
  if (result.status === "offline") return <section><h2>Hardware diagnostics</h2><p>Diagnostics are unavailable.</p></section>;
  if (result.status === "incompatible") return <section>
    <h2>Hardware diagnostics</h2>
    <SystemIdentity info={result.system} />
    <p role="alert">This board App and console are incompatible.
      {result.system.minimum_client_version && <> Required Kria Remote Control version: {result.system.minimum_client_version} or newer.</>}</p>
    <p>Stop acquisition and disconnect, then open Settings and select Check for Updates or install a local update file. The board App may also require an update.</p>
  </section>;
  const snapshot = result.snapshot;
  const boards = snapshot.boards?.length ? snapshot.boards : result.declaredBoards;
  const features = snapshot.nodes.filter((node) => node.id.startsWith("feature.") && node.id.split(".").length === 2);
  const unknownFeatures = result.source === "primary" && result.status === "available"
    ? result.system?.device.features?.filter((feature) => !KNOWN_PANEL_FEATURES.has(feature)) ?? [] : [];
  return <section className="capability-panel">
    <h2>Hardware diagnostics</h2>
    {result.system && <SystemIdentity info={result.system} />}
    {unknownFeatures.length > 0 && <p role="status">This App supports features not available in this version of Kria Remote Control:
      {" "}{unknownFeatures.join(", ")}. Open Settings and select Check for Updates.</p>}
    {snapshot.mode === "runtime_readiness"
      ? <p>Availability comes from the loaded app and its startup checks.</p>
      : <p>Source: {result.source}; generation: {snapshot.generation}</p>}
    {(result.status === "unverified" || result.status === "legacy-observed") && <p>Fallback identity is unverified; this report is informational.</p>}
    {result.status === "legacy-observed" && <p>Feature controls remain disabled until the board App can confirm its capabilities.</p>}
    {result.status === "stale" && <p>The report belongs to a different or older session.</p>}
    {result.status === "available" && result.source === "fallback" && <p>Session matches the last primary report; physical board identity is not verified by this report.</p>}
    {snapshot.stage && <p>Startup stage: {snapshot.stage}</p>}
    {snapshot.failure && <p>{snapshot.failure.code}: {snapshot.failure.message}</p>}
    {boards?.length ? <section aria-label="Declared boards">
      <h3>Declared boards</h3>
      {result.declaredBoards && <p>Hardware names from the read-only diagnostic service.</p>}
      <ul>{boards.map((board) => <li key={board.id}>
        <strong>{board.display_name}</strong> ({board.id}, revision {board.identity.revision}); definition: {board.definition_inventory};
        assembly: {board.assembly_inventory}
        {board.definition_inventory_source && <small> — {board.definition_inventory_source}</small>}
        {board.assembly_inventory_source && <small> — {board.assembly_inventory_source}</small>}
      </li>)}</ul>
    </section> : <p>The board did not report hardware revisions.</p>}
    <div>
      <button type="button" onClick={() => setView("features")}>By function</button>
      <button type="button" onClick={() => setView("boards")}>By board</button>
      <button type="button" onClick={() => download(snapshot)}>Export report</button>
    </div>
    {view === "features" ? <NodeList nodes={features} /> : groupByBoard(snapshot.nodes).map((board) =>
      <section key={board.id}><h3>{board.id}</h3><NodeList nodes={board.nodes} /></section>)}
    {snapshot.causes.map((cause) => <details key={cause.id} data-cause={cause.id}>
      <summary>{cause.id}</summary>
      <ul>{cause.paths.map((path) => <li key={path.join("/")}>{path.join(" → ")}</li>)}</ul>
      {snapshot.nodes.filter((node) => node.id === cause.id).map((node) => <p key={node.id}>
        Expected: {node.expected ?? "unknown"}; observed: {describe(node)}; source: {node.source}
        {node.observation?.evidence && <code> Evidence: {JSON.stringify(node.observation.evidence)}</code>}
      </p>)}
    </details>)}
  </section>;
}
