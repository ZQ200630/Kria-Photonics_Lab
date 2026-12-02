import { version } from "../../src-tauri/tauri.conf.json";
import { describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import { blocksFeature, fetchBoardConnection, permitsBoardPost, sessionFetch } from "../api/capabilities";

function reply(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status });
}

const node = (id: string, availability: string) => ({
  id, availability, expected: null, observation: null, prerequisites: [], source: "test",
});

const snapshot = {
  schema: 1, generation: 1, graph_sha256: null, identity: null, bindings: {}, causes: [],
  nodes: [node("feature.pam", "blocked"), node("feature.ada", "ready"), node("feature.locking", "ready")],
};

const info = {
  schema: 1, protocol: 1, compatibility: "compatible",
  client: { id: "kria-tauri", version, protocol: 1 },
  device: { service: "Kria/1.0", app: "demo1013-fmc", id: "FMC01-BASIC", version: "1.2.3",
    features: ["feature.monitor", "feature.ada"], build_sha256: "a".repeat(64) },
  capabilities: snapshot,
};

describe("board connection", () => {
  it("sends the exclusive session only to the configured control origin", async () => {
    const fetcher = vi.fn().mockResolvedValue(reply({}));
    const authorized = sessionFetch(fetcher, "http://board:8080/control", "secret-token");
    await authorized("http://board:8080/control/api/system-info");
    await authorized("http://board:8081/api/capabilities");
    await authorized("http://other:8080/control/api/system-info");
    expect(new Headers(fetcher.mock.calls[0][1].headers).get("X-Kria-Session")).toBe("secret-token");
    expect(new Headers(fetcher.mock.calls[1][1]?.headers).has("X-Kria-Session")).toBe(false);
    expect(new Headers(fetcher.mock.calls[2][1]?.headers).has("X-Kria-Session")).toBe(false);
  });

  it("allows ownership heartbeats and disconnect even before capability discovery", () => {
    expect(permitsBoardPost({ status: "offline" }, "/api/client/heartbeat")).toBe(true);
    expect(permitsBoardPost({ status: "offline" }, "/api/client/disconnect")).toBe(true);
    expect(permitsBoardPost({ status: "offline" }, "/api/laser/on")).toBe(false);
  });
  it("sends the Tauri identity and admits only the graph's available features", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(reply(info));
    const result = await fetchBoardConnection("http://board:8080/control", fetcher);
    const url = new URL(fetcher.mock.calls[0][0]);
    expect(url.pathname).toBe("/control/api/system-info");
    expect(url.searchParams.get("client")).toBe("kria-tauri");
    expect(url.searchParams.get("client_version")).toMatch(/^\d+\.\d+\.\d+/);
    expect(url.searchParams.get("protocol")).toBe("1");
    expect(result.system?.device.app).toBe("demo1013-fmc");
    expect(result.system?.device.id).toBe("FMC01-BASIC");
    expect(result.system?.device.version).toBe("1.2.3");
    expect(result.system?.device.features).toEqual(["feature.monitor", "feature.ada"]);
    expect(blocksFeature(result, "feature.pam")).toBe(true);
    expect(blocksFeature(result, "feature.ada")).toBe(false);
    expect(blocksFeature(result, "feature.locking")).toBe(false);
    expect(permitsBoardPost(result, "/api/pa/start")).toBe(false);
    expect(permitsBoardPost(result, "/api/ada/start")).toBe(true);
    expect(permitsBoardPost(result, "/api/laser/lock-start")).toBe(true);
    expect(permitsBoardPost(result, "/api/pa/stop")).toBe(true);
  });

  it("rejects malformed advertised feature lists", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(reply({ ...info, device: { ...info.device, features: ["feature.ada", 3] } }));
    expect((await fetchBoardConnection("http://board:8080", fetcher)).status).toBe("offline");
  });

  it("uses the installed native version in the identity handshake", async () => {
    const nativeInfo = { ...info, client: { ...info.client, version: '2.3.4' } };
    const fetcher = vi.fn().mockResolvedValueOnce(reply(nativeInfo));
    const result = await fetchBoardConnection('http://board:8080', fetcher, undefined, '2.3.4');
    expect(new URL(fetcher.mock.calls[0][0]).searchParams.get('client_version')).toBe('2.3.4');
    expect(result.status).toBe('available');
  });

  it("keeps the version visible and blocks controls when the protocol is incompatible", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(reply({ ...info, protocol: 2, compatibility: "incompatible", capabilities: null }));
    const result = await fetchBoardConnection("http://board:8080", fetcher);
    expect(result.status).toBe("incompatible");
    expect(result.system?.protocol).toBe(2);
    expect(permitsBoardPost(result, "/api/laser/on")).toBe(false);
    expect(permitsBoardPost(result, "/api/stop-all")).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("reports the board's minimum client version when an update is required", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(reply({ ...info, compatibility: "incompatible",
      minimum_client_version: "1.1.0", capabilities: null }));
    const result = await fetchBoardConnection("http://board:8080", fetcher);
    expect(result.status).toBe("incompatible");
    expect(result.system?.minimum_client_version).toBe("1.1.0");
    expect(permitsBoardPost(result, "/api/laser/on")).toBe(false);
  });

  it("uses existing diagnostics for servers that explicitly lack the handshake", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(reply({}, 404)).mockResolvedValueOnce(reply(snapshot));
    const result = await fetchBoardConnection("http://board:8080", fetcher);
    expect(result.status).toBe("available");
    expect(fetcher.mock.calls[1][0]).toBe("http://board:8080/api/capabilities");
  });

  it("blocks unknown readiness while preserving safe stop operations", async () => {
    const capabilities = { ...snapshot, mode: "runtime_readiness", nodes: [
      node("feature.ada", "ready"), node("feature.pam", "blocked"), node("feature.locking", "unknown"),
    ] };
    const result = await fetchBoardConnection("http://board:8080", vi.fn().mockResolvedValueOnce(reply({ ...info, capabilities })));
    expect(permitsBoardPost(result, "/api/pa/start")).toBe(false);
    expect(permitsBoardPost(result, "/api/laser/lock-start")).toBe(false);
    expect(permitsBoardPost(result, "/api/laser/lock-hold")).toBe(true);
    expect(permitsBoardPost(result, "/api/stop-all")).toBe(true);
  });

  it("fails closed when a successful handshake response is malformed", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(reply({ ...info, capabilities: { ...snapshot, nodes: [null] } }));
    const result = await fetchBoardConnection("http://board:8080", fetcher);
    expect(result.status).toBe("offline");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

it("uses legacy declarations for labels only when a primary readiness report lacks revisions", async () => {
  const legacy = {
    ...snapshot, mode: "legacy_observation", nodes: [node("feature.pam", "ready")],
    boards: [{
      id: "carrier0", identity: { id: "carrier", revision: "unverified" }, display_name: "Carrier 1.0",
      definition_inventory: "incomplete", assembly_inventory: "incomplete",
      definition_source: "user project name", assembly_source: "not provided",
      definition_inventory_source: null, assembly_inventory_source: null,
    }],
  };
  const fetcher = vi.fn()
    .mockResolvedValueOnce(reply({ ...info, capabilities: { ...snapshot, mode: "runtime_readiness" } }))
    .mockResolvedValueOnce(reply(legacy));
  const result = await fetchBoardConnection("http://board:8080", fetcher);
  expect(result.declaredBoards?.[0].display_name).toBe("Carrier 1.0");
  expect(blocksFeature(result, "feature.pam")).toBe(true);
  expect(fetcher.mock.calls[1][0]).toBe("http://board:8081/api/capabilities");
});

it("rejects a handshake that does not acknowledge this console's identity", async () => {
  const result = await fetchBoardConnection("http://board:8080", vi.fn().mockResolvedValueOnce(reply({
    ...info, client: { ...info.client, version: "different-build" },
  })));
  expect(result.status).toBe("offline");
});

it("keeps independent startup diagnostics visible while the control server is down", async () => {
  const fetcher = vi.fn().mockRejectedValueOnce(new Error("connection refused"))
    .mockResolvedValueOnce(reply({ ...snapshot, stage: "probe-failed" }));
  const result = await fetchBoardConnection("http://board:8080", fetcher);
  expect(result.status).toBe("unverified");
  expect(permitsBoardPost(result, "/api/ada/start")).toBe(false);
  expect(fetcher.mock.calls[1][0]).toBe("http://board:8081/api/capabilities");
});

it("rejects a blocked write before it reaches the network and retains stop", async () => {
  const result = await fetchBoardConnection("http://board:8080", vi.fn().mockResolvedValueOnce(reply(info)));
  const client = new ApiClient("http://board:8080", (path, body) => permitsBoardPost(result, path, body));
  const fetcher = vi.fn().mockResolvedValue(reply({ ok: true }));
  vi.stubGlobal("fetch", fetcher);
  try {
    await expect(client.post("/api/pa/start")).rejects.toThrow("Command unavailable");
    expect(fetcher).not.toHaveBeenCalled();
    await client.stopAll();
    expect(fetcher.mock.calls[0][0]).toBe("http://board:8080/api/stop-all");
  } finally {
    vi.unstubAllGlobals();
  }
});
