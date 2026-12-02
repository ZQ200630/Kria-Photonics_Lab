import { version as clientVersion } from "../../src-tauri/tauri.conf.json";
import { PA_SCHED_CMD_ABORT_AND_PARK, PA_SCHED_CMD_STOP } from "../utils/paScheduler";

const CLIENT = { id: "kria-tauri", version: clientVersion, protocol: 1 } as const;
export const KNOWN_PANEL_FEATURES = new Set([
  "feature.monitor", "feature.tec", "feature.laser", "feature.locking", "feature.ada", "feature.pam",
]);

export type BoardSystemInfo = {
  schema: 1;
  protocol: number;
  compatibility: "compatible" | "incompatible";
  minimum_client_version?: string | null;
  device: { service: string; app: string | null; build_sha256: string | null;
    id?: string | null; version?: string | null; features?: string[] | null };
};

export type CapabilityObservation = {
  status: string;
  code?: string | null;
  evidence?: Record<string, unknown> | null;
};

export type CapabilityNode = {
  id: string;
  expected: string | null;
  observation: CapabilityObservation | null;
  invalidation?: string | null;
  availability: string;
  prerequisites: string[];
  optional_prerequisites?: string[];
  source: string;
};

export type CapabilityBoard = {
  id: string;
  identity: { id: string; revision: string };
  display_name: string;
  definition_inventory: "complete" | "incomplete" | "unknown";
  assembly_inventory: "complete" | "incomplete" | "unknown";
  definition_source: string;
  assembly_source: string;
  definition_inventory_source: string | null;
  assembly_inventory_source: string | null;
};

export type CapabilitySnapshot = {
  schema: 1;
  mode?: string;
  generation: number;
  graph_sha256: string | null;
  identity: { boot_id: string; pl_generation: string; config_generation: string } | null;
  nodes: CapabilityNode[];
  boards?: CapabilityBoard[];
  bindings: Record<string, string>;
  causes: Array<{ id: string; paths: string[][] }>;
  stage?: string;
  failure?: { code: string; message: string };
};

export type CapabilityResult = (
  | { status: "available"; source: "primary" | "fallback"; snapshot: CapabilitySnapshot }
  | { status: "unverified"; source: "fallback"; snapshot: CapabilitySnapshot }
  | { status: "stale"; source: "primary" | "fallback"; snapshot: CapabilitySnapshot }
  | { status: "legacy-observed"; source: "fallback"; snapshot: CapabilitySnapshot }
  | { status: "legacy" }
  | { status: "offline" }
  | { status: "incompatible"; system: BoardSystemInfo }
) & { system?: BoardSystemInfo; declaredBoards?: CapabilityBoard[] };

export function featureAvailability(snapshot: CapabilitySnapshot, feature: string): string {
  return snapshot.nodes.find((node) => node.id === feature)?.availability ?? "unknown";
}

export function blocksFeature(result: CapabilityResult, feature: string): boolean {
  if (result.status !== "available" || result.source !== "primary") return true;
  const availability = featureAvailability(result.snapshot, feature);
  return availability !== "ready";
}

export function blocksPam(result: CapabilityResult): boolean {
  return blocksFeature(result, "feature.pam");
}

export function recognizesControlApi(result: CapabilityResult): boolean {
  return result.status === "legacy" || result.status === "legacy-observed" ||
    (result.status === "available" && result.source === "primary");
}

const STOP_PATHS = new Set([
  "/api/stop-all", "/api/tec/stop", "/api/tec/ramp-stop", "/api/laser/off", "/api/laser/stop",
  "/api/laser/stop-scan", "/api/laser/estop", "/api/laser/lock-hold", "/api/laser/acquire-cancel",
  "/api/ada/stop", "/api/pa/stop", "/api/pa/disconnect",
]);
const LOCK_PATHS = new Set([
  "/api/laser/fine-scan", "/api/laser/lock-start", "/api/laser/lock-params",
  "/api/laser/lock-clear", "/api/laser/acquire-template", "/api/laser/acquire-arm",
]);

export function permitsBoardPost(result: CapabilityResult, path: string, body: Record<string, unknown> = {}): boolean {
  if (path === "/api/client/heartbeat" || path === "/api/client/disconnect") return true;
  if (STOP_PATHS.has(path) || (path === "/api/pa/scheduler/command" &&
    (body.command === PA_SCHED_CMD_STOP || body.command === PA_SCHED_CMD_ABORT_AND_PARK))) return true;
  if (result.status === "legacy" || result.status === "legacy-observed") return false;
  if (!recognizesControlApi(result)) return false;
  const group = path.split("/")[2];
  if (group === "pa") return !blocksPam(result);
  if (LOCK_PATHS.has(path)) return !blocksFeature(result, "feature.locking");
  if (group === "ada" || group === "tec" || group === "laser") return !blocksFeature(result, `feature.${group}`);
  // Settings and diagnostic mutations keep the board service's own admission rules.
  return true;
}

export function sessionFetch(fetcher: typeof fetch, baseUrl: string, token: string): typeof fetch {
  const origin = new URL(baseUrl).origin;
  return (input, init) => {
    const target = new URL(input instanceof Request ? input.url : String(input), baseUrl);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (target.origin === origin && token) headers.set("X-Kria-Session", token);
    else headers.delete("X-Kria-Session");
    return fetcher(input, { ...init, headers, redirect: "error" });
  };
}

function isSnapshot(value: unknown): value is CapabilitySnapshot {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<CapabilitySnapshot>;
  const identity = item.identity;
  const validIdentity = identity === null || (!!identity && typeof identity.boot_id === "string" &&
    typeof identity.pl_generation === "string" && typeof identity.config_generation === "string");
  return item.schema === 1 && Number.isSafeInteger(item.generation) && (item.generation ?? -1) >= 0 &&
    (item.graph_sha256 === null || (typeof item.graph_sha256 === "string" && /^[0-9a-f]{64}$/.test(item.graph_sha256))) &&
    validIdentity && (item.boards === undefined || (Array.isArray(item.boards) && item.boards.every((board) =>
      !!board && typeof board.id === "string" && typeof board.display_name === "string" &&
      !!board.identity && typeof board.identity.id === "string" && typeof board.identity.revision === "string" &&
      ["complete", "incomplete", "unknown"].includes(board.definition_inventory) &&
      ["complete", "incomplete", "unknown"].includes(board.assembly_inventory) &&
      typeof board.definition_source === "string" && typeof board.assembly_source === "string" &&
      (board.definition_inventory_source === null || typeof board.definition_inventory_source === "string") &&
      (board.assembly_inventory_source === null || typeof board.assembly_inventory_source === "string")))) &&
    Array.isArray(item.nodes) && Array.isArray(item.causes) && !!item.bindings &&
    typeof item.bindings === "object" && Object.values(item.bindings).every((v) => typeof v === "string") &&
    item.nodes.every((node) => !!node && typeof node.id === "string" && typeof node.availability === "string" &&
      typeof node.source === "string" && (node.expected === null || typeof node.expected === "string") &&
      Array.isArray(node.prerequisites) && node.prerequisites.every((p) => typeof p === "string") &&
      (node.observation === null || (!!node.observation && typeof node.observation.status === "string"))) &&
    item.causes.every((cause) => !!cause && typeof cause.id === "string" && Array.isArray(cause.paths) &&
      cause.paths.every((path) => Array.isArray(path) && path.every((node) => typeof node === "string")));
}

function sameIdentity(previous: CapabilitySnapshot, current: CapabilitySnapshot): boolean {
  const old = previous.identity;
  const next = current.identity;
  return !!old && !!next && !!previous.graph_sha256 && previous.graph_sha256 === current.graph_sha256 &&
    old.boot_id === next.boot_id && old.pl_generation === next.pl_generation &&
    old.config_generation === next.config_generation;
}

function sameSession(previous: CapabilitySnapshot, current: CapabilitySnapshot): boolean {
  return sameIdentity(previous, current) && current.generation >= previous.generation;
}

function boardBase(baseUrl: string): URL | null {
  try {
    const base = new URL(baseUrl);
    return ["http:", "https:"].includes(base.protocol) && !base.username && !base.password && !base.search && !base.hash
      ? base : null;
  } catch {
    return null;
  }
}

function primaryUrl(base: URL, path: string): URL {
  return new URL(base.toString().replace(/\/+$/, "") + path);
}

function diagnosticUrl(base: URL): URL {
  const fallback = new URL("/api/capabilities", base);
  fallback.port = "8081";
  return fallback;
}

async function request(url: string, fetcher: typeof fetch, timeoutMs = 4_000) {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetcher(url, { method: "GET", signal: controller.signal, redirect: "error", cache: "no-store" });
    const value: unknown = response.ok ? await response.json() : undefined;
    return { status: response.status, ok: response.ok, value };
  } finally {
    globalThis.clearTimeout(timer);
  }
}

export async function fetchCapabilities(
  baseUrl: string,
  fetcher: typeof fetch = fetch,
  previous?: CapabilitySnapshot,
): Promise<CapabilityResult> {
  const base = boardBase(baseUrl);
  if (!base) return { status: "offline" };
  const primary = primaryUrl(base, "/api/capabilities");
  let primaryIsLegacy = false;
  try {
    const response = await request(primary.toString(), fetcher);
    primaryIsLegacy = response.status === 404;
    if (response.ok) {
      const { value } = response;
      if (!isSnapshot(value)) return { status: "offline" };
      if (previous && sameIdentity(previous, value) && value.generation < previous.generation) {
        return { status: "stale", source: "primary", snapshot: value };
      }
      return { status: "available", source: "primary", snapshot: value };
    }
  } catch {
    // The independent service may still have a pre-start failure snapshot.
  }
  return fallbackCapabilities(base, fetcher, previous, primaryIsLegacy);
}

async function fallbackCapabilities(
  base: URL, fetcher: typeof fetch, previous?: CapabilitySnapshot, primaryIsLegacy = false,
): Promise<CapabilityResult> {
  try {
    const response = await request(diagnosticUrl(base).toString(), fetcher);
    if (!response.ok) return primaryIsLegacy ? { status: "legacy" } : { status: "offline" };
    const { value } = response;
    if (!isSnapshot(value)) return primaryIsLegacy ? { status: "legacy" } : { status: "offline" };
    if (primaryIsLegacy && value.mode === "legacy_observation") return { status: "legacy-observed", source: "fallback", snapshot: value };
    if (!previous) return { status: "unverified", source: "fallback", snapshot: value };
    if (!sameSession(previous, value)) return { status: "stale", source: "fallback", snapshot: value };
    return { status: "available", source: "fallback", snapshot: value };
  } catch {
    return primaryIsLegacy ? { status: "legacy" } : { status: "offline" };
  }
}


async function legacyBoardDeclarations(base: URL, fetcher: typeof fetch): Promise<CapabilityBoard[] | undefined> {
  try {
    const { value } = await request(diagnosticUrl(base).toString(), fetcher, 700);
    if (isSnapshot(value) && value.mode === "legacy_observation" && value.boards?.length) return value.boards;
  } catch {
    // The independently installed diagnostic service is optional.
  }
}

export async function fetchBoardConnection(
  baseUrl: string,
  fetcher: typeof fetch = fetch,
  previous?: CapabilitySnapshot,
  installedVersion: string = CLIENT.version,
): Promise<CapabilityResult> {
  const base = boardBase(baseUrl);
  if (!base) return { status: "offline" };
  const url = primaryUrl(base, "/api/system-info");
  url.searchParams.set("client", CLIENT.id);
  url.searchParams.set("client_version", installedVersion);
  url.searchParams.set("protocol", String(CLIENT.protocol));

  try {
    const { status, ok, value } = await request(url.toString(), fetcher);
    if (status === 404) return fetchCapabilities(baseUrl, fetcher, previous);
    if (!ok) return fallbackCapabilities(base, fetcher, previous);
    if (!value || typeof value !== "object") return { status: "offline" };

    const info = value as Partial<BoardSystemInfo> & { client?: Partial<typeof CLIENT>; capabilities?: unknown };
    const { device, protocol, compatibility } = info;
    if (info.schema !== 1 || typeof protocol !== "number" || !Number.isSafeInteger(protocol) || protocol < 1 ||
      !device || typeof device.service !== "string" ||
      (device.app !== null && typeof device.app !== "string") ||
      (device.id != null && (typeof device.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(device.id))) ||
      (device.version != null && (typeof device.version !== "string" || !/^[A-Za-z0-9][A-Za-z0-9.+_-]{0,63}$/.test(device.version))) ||
      (device.features != null && (!Array.isArray(device.features) || device.features.length > 128 ||
        device.features.some((feature) => typeof feature !== "string" || !/^feature\.[a-z][a-z0-9_.-]{0,63}$/.test(feature)) ||
        new Set(device.features).size !== device.features.length)) ||
      (device.build_sha256 !== null && (typeof device.build_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(device.build_sha256)))) {
      return { status: "offline" };
    }
    if (compatibility !== "compatible" && compatibility !== "incompatible") return { status: "offline" };
    if (info.minimum_client_version != null && (typeof info.minimum_client_version !== "string" ||
        !/^(?:0|[1-9][0-9]{0,8})(?:\.(?:0|[1-9][0-9]{0,8})){2}$/.test(info.minimum_client_version))) return { status: "offline" };
    const system: BoardSystemInfo = { schema: 1, protocol, device, compatibility,
      minimum_client_version: info.minimum_client_version };
    if (protocol !== CLIENT.protocol || compatibility === "incompatible") {
      return { status: "incompatible", system };
    }
    if (info.client?.id !== CLIENT.id || info.client.version !== installedVersion || info.client.protocol !== CLIENT.protocol ||
      !isSnapshot(info.capabilities)) return { status: "offline" };

    const snapshot = info.capabilities;
    if (previous && sameIdentity(previous, snapshot) && snapshot.generation < previous.generation) {
      return { status: "stale", source: "primary", snapshot, system };
    }
    const declaredBoards = snapshot.mode === "runtime_readiness" && !snapshot.boards?.length && base.pathname === "/"
      ? await legacyBoardDeclarations(base, fetcher) : undefined;
    return { status: "available", source: "primary", snapshot, system, declaredBoards };
  } catch {
    return fallbackCapabilities(base, fetcher, previous);
  }
}
