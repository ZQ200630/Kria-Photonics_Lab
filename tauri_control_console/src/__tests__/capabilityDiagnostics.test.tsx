import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CapabilityPanel } from "../components/CapabilityPanel";
import { fetchCapabilities, featureAvailability, blocksPam, type CapabilitySnapshot } from "../api/capabilities";

const snapshot: CapabilitySnapshot = {
  schema: 1, generation: 4, graph_sha256: "a".repeat(64),
  identity: { boot_id: "boot1", pl_generation: "pl1", config_generation: "c1" },
  bindings: { "pam.galvo": "fmc0.galvo" },
  nodes: [
    { id: "feature.pam", expected: null, observation: null, availability: "blocked", prerequisites: ["fmc0.galvo"], source: "profile" },
    { id: "feature.ada", expected: null, observation: null, availability: "ready", prerequisites: [], source: "profile" },
    { id: "feature.locking", expected: null, observation: null, availability: "ready", prerequisites: [], source: "profile" },
    { id: "fmc0.galvo", expected: "fitted", observation: { status: "probe_failed", code: "spi_timeout", evidence: { method: "spi" } }, availability: "unavailable", prerequisites: [], source: "fmc/board.yaml" },
  ],
  causes: [{ id: "fmc0.galvo", paths: [["feature.pam", "fmc0.galvo"]] }],
};

const response = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });

describe("capability diagnostics", () => {
  it("guides an incompatible client to the signed update controls", () => {
    const system = { schema: 1 as const, protocol: 1, compatibility: "incompatible" as const,
      minimum_client_version: "1.1.0", device: { service: "service", app: "board", build_sha256: null } };
    const html = renderToStaticMarkup(<CapabilityPanel result={{ status: "incompatible", system }} />);
    expect(html).toContain("1.1.0");
    expect(html).toContain("Check for Updates");
    expect(html).toContain("disconnect");
  });
  it("explains when an App supports features this console does not yet implement", () => {
    const system = { schema: 1 as const, protocol: 1, compatibility: "compatible" as const,
      device: { service: "service", app: "board", id: "FMC01-NEW", version: "2.0.0", build_sha256: null,
        features: ["feature.ada", "feature.future_processing"] } };
    const html = renderToStaticMarkup(<CapabilityPanel result={{ status: "available", source: "primary", snapshot, system }} />);
    expect(html).toContain("FMC01-NEW");
    expect(html).toContain("2.0.0");
    expect(html).toContain("feature.future_processing");
    expect(html).toContain("Check for Updates");
  });
  it("shows the failed PAM path without calling a timeout an absent device", () => {
    const html = renderToStaticMarkup(<CapabilityPanel result={{ status: "available", source: "primary", snapshot }} />);
    expect(html).toContain("feature.pam");
    expect(html).toContain("spi_timeout");
    expect(html).toContain("fmc0.galvo");
    expect(html).toContain("feature.ada");
    expect(html).toContain("feature.locking");
    expect(html).not.toContain("confirmed absent");
    expect(featureAvailability(snapshot, "feature.pam")).toBe("blocked");
    expect(featureAvailability(snapshot, "feature.ada")).toBe("ready");
  });

  it("keeps shared causes as one cause with both affected paths", () => {
    const shared = { ...snapshot, causes: [{ id: "clock0", paths: [["feature.ada", "clock0"], ["feature.locking", "clock0"]] }] };
    const html = renderToStaticMarkup(<CapabilityPanel result={{ status: "available", source: "primary", snapshot: shared }} />);
    expect((html.match(/data-cause="clock0"/g) || []).length).toBe(1);
    expect(html).toContain("feature.ada → clock0");
    expect(html).toContain("feature.locking → clock0");
  });

  it("treats a fallback without verified prior identity as informational", async () => {
    const fetcher = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(response(snapshot));
    const result = await fetchCapabilities("http://192.168.1.2:8080", fetcher);
    expect(fetcher.mock.calls[1][0]).toBe("http://192.168.1.2:8081/api/capabilities");
    expect(result.status).toBe("unverified");
  });

  it("rejects stale fallback generations or mismatched identities", async () => {
    const fetcher = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(response({ ...snapshot, generation: 3 }));
    const result = await fetchCapabilities("http://board:8080", fetcher, snapshot);
    expect(result.status).toBe("stale");
  });

  it("preserves old servers without a capability API", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response({ error: "unknown endpoint" }, 404));
    const result = await fetchCapabilities("http://board:8080", fetcher);
    expect(result.status).toBe("legacy");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});


describe("PAM presentation gate", () => {
  it("blocks unavailable, unverified, or legacy feature controls", () => {
    expect(blocksPam({ status: "available", source: "primary", snapshot })).toBe(true);
    expect(blocksPam({ status: "unverified", source: "fallback", snapshot })).toBe(true);
    expect(blocksPam({ status: "legacy" })).toBe(true);
    const ready = { ...snapshot, nodes: snapshot.nodes.map((n) => n.id === "feature.pam" ? { ...n, availability: "ready" } : n) };
    expect(blocksPam({ status: "available", source: "primary", snapshot: ready })).toBe(false);
  });
});

describe("snapshot validation", () => {
  it("rejects malformed nodes instead of rendering a misleading report", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response({ ...snapshot, nodes: [{ id: "feature.pam", availability: "ready" }] }));
    const result = await fetchCapabilities("http://board:8080", fetcher);
    expect(result.status).toBe("offline");
  });

  it("rejects a generation rollback within the primary session", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response({ ...snapshot, generation: 3 }));
    const result = await fetchCapabilities("http://board:8080", fetcher, snapshot);
    expect(result.status).toBe("stale");
  });

  it("displays original observation evidence without interpreting it as absence", () => {
    const html = renderToStaticMarkup(<CapabilityPanel result={{ status: "available", source: "primary", snapshot }} />);
    expect(html).toContain("method");
    expect(html).toContain("spi");
  });
});

it("groups physical nodes by board instance for the board view", async () => {
  const { groupByBoard } = await import("../components/CapabilityPanel");
  const groups = groupByBoard(snapshot.nodes);
  expect(groups.map((group) => group.id)).toEqual(["fmc0"]);
  expect(groups[0].nodes.map((node) => node.id)).toEqual(["fmc0.galvo"]);
});

it("explains invalidated evidence without treating it as a missing component", () => {
  const invalidated = { ...snapshot, nodes: snapshot.nodes.map((node) => node.id === "fmc0.galvo"
    ? { ...node, observation: null, availability: "unknown", invalidation: "PL reset" } : node) };
  const html = renderToStaticMarkup(<CapabilityPanel result={{ status: "available", source: "primary", snapshot: invalidated }} />);
  expect(html).toContain("PL reset");
  expect(html).not.toContain("confirmed absent");
});

it("keeps a configured reverse-proxy path for the primary capability request", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(response(snapshot));
  await fetchCapabilities("http://board:8080/prefix", fetcher);
  expect(fetcher.mock.calls[0][0]).toBe("http://board:8080/prefix/api/capabilities");
});

it("shows named boards with incomplete inventories even if no devices are listed", () => {
  const named = { ...snapshot, boards: [
    { id: "carrier0", identity: { id: "carrier", revision: "1.0" }, display_name: "Carrier 1.0",
      definition_inventory: "incomplete", assembly_inventory: "incomplete",
      definition_source: "carrier/definition.yaml", assembly_source: "carrier/assembly.yaml",
      definition_inventory_source: "physical revision unconfirmed", assembly_inventory_source: "BOM unavailable" },
    { id: "fmc0", identity: { id: "pam", revision: "1.0" }, display_name: "PAM 1.0",
      definition_inventory: "incomplete", assembly_inventory: "incomplete",
      definition_source: "pam/definition.yaml", assembly_source: "pam/assembly.yaml",
      definition_inventory_source: "physical revision unconfirmed", assembly_inventory_source: "BOM unavailable" },
  ] };
  const html = renderToStaticMarkup(<CapabilityPanel result={{ status: "available", source: "primary", snapshot: named }} />);
  expect(html).toContain("Carrier 1.0");
  expect(html).toContain("PAM 1.0");
  expect(html).toContain("BOM unavailable");
  expect(html).toContain("incomplete");
});


it("shows legacy observations while keeping unverified controls disabled", async () => {
  const legacy = { ...snapshot, mode: "legacy_observation", graph_sha256: null, identity: null,
    nodes: snapshot.nodes.map((n) => ({ ...n, availability: "unknown" })) };
  const fetcher=vi.fn().mockResolvedValueOnce(response({},404)).mockResolvedValueOnce(response(legacy));
  const result=await fetchCapabilities("http://board:8080",fetcher);
  expect(result.status).toBe("legacy-observed");
  expect(blocksPam(result)).toBe(true);
  const html=renderToStaticMarkup(<CapabilityPanel result={result} />);
  expect(html).toContain("informational");
  expect(html).toContain("feature.pam");
});

it("does not grant legacy controls when primary is offline", async () => {
  const legacy={...snapshot,mode:"legacy_observation",graph_sha256:null,identity:null};
  const fetcher=vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(response(legacy));
  const result=await fetchCapabilities("http://board:8080",fetcher);
  expect(result.status).toBe("unverified");
  expect(blocksPam(result)).toBe(true);
});
