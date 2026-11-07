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

export type CapabilityResult =
  | { status: "available"; source: "primary" | "fallback"; snapshot: CapabilitySnapshot }
  | { status: "unverified"; source: "fallback"; snapshot: CapabilitySnapshot }
  | { status: "stale"; source: "primary" | "fallback"; snapshot: CapabilitySnapshot }
  | { status: "legacy-observed"; source: "fallback"; snapshot: CapabilitySnapshot }
  | { status: "legacy" }
  | { status: "offline" };

export function featureAvailability(snapshot: CapabilitySnapshot, feature: string): string {
  return snapshot.nodes.find((node) => node.id === feature)?.availability ?? "unknown";
}

export function blocksFeature(result: CapabilityResult, feature: string): boolean {
  if (result.status === "legacy" || result.status === "legacy-observed") return false;
  if (result.status !== "available" || result.source !== "primary") return true;
  return featureAvailability(result.snapshot, feature) !== "ready";
}

export function blocksPam(result: CapabilityResult): boolean {
  return blocksFeature(result, "feature.pam");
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
    item.nodes.every((node) => typeof node.id === "string" && typeof node.availability === "string" &&
      typeof node.source === "string" && (node.expected === null || typeof node.expected === "string") &&
      Array.isArray(node.prerequisites) && node.prerequisites.every((p) => typeof p === "string") &&
      (node.observation === null || (!!node.observation && typeof node.observation.status === "string"))) &&
    item.causes.every((cause) => typeof cause.id === "string" && Array.isArray(cause.paths) &&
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

async function request(url: string, fetcher: typeof fetch): Promise<Response> {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), 4_000);
  try {
    return await fetcher(url, { method: "GET", signal: controller.signal, redirect: "error", cache: "no-store" });
  } finally {
    globalThis.clearTimeout(timer);
  }
}

export async function fetchCapabilities(
  baseUrl: string,
  fetcher: typeof fetch = fetch,
  previous?: CapabilitySnapshot,
): Promise<CapabilityResult> {
  let base: URL;
  try {
    base = new URL(baseUrl);
    if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash) return { status: "offline" };
  } catch {
    return { status: "offline" };
  }
  const primary = new URL(base.toString().replace(/\/+$/, "") + "/api/capabilities");
  let primaryIsLegacy = false;
  try {
    const response = await request(primary.toString(), fetcher);
    primaryIsLegacy = response.status === 404;
    if (response.ok) {
      const value: unknown = await response.json();
      if (!isSnapshot(value)) return { status: "offline" };
      if (previous && sameIdentity(previous, value) && value.generation < previous.generation) {
        return { status: "stale", source: "primary", snapshot: value };
      }
      return { status: "available", source: "primary", snapshot: value };
    }
  } catch {
    // The independent service may still have a pre-start failure snapshot.
  }
  const fallback = new URL("/api/capabilities", base);
  fallback.port = "8081";
  try {
    const response = await request(fallback.toString(), fetcher);
    if (!response.ok) return primaryIsLegacy ? { status: "legacy" } : { status: "offline" };
    const value: unknown = await response.json();
    if (!isSnapshot(value)) return primaryIsLegacy ? { status: "legacy" } : { status: "offline" };
    if (primaryIsLegacy && value.mode === "legacy_observation") return { status: "legacy-observed", source: "fallback", snapshot: value };
    if (!previous) return { status: "unverified", source: "fallback", snapshot: value };
    if (!sameSession(previous, value)) return { status: "stale", source: "fallback", snapshot: value };
    return { status: "available", source: "fallback", snapshot: value };
  } catch {
    return primaryIsLegacy ? { status: "legacy" } : { status: "offline" };
  }
}
