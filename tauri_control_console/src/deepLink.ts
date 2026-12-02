export type BoardLaunchRequest = { backendUrl: string; appId: string | null };

export function validateRequestedApp(expected: string | null, actual: string | null | undefined): boolean {
  return expected === null || expected === actual;
}

/** Treat links as untrusted requests; callers must ask before connecting. */
export function parseDeepLink(raw: string): BoardLaunchRequest | null {
  if (raw.length > 2048) return null;
  try {
    const link = new URL(raw);
    if (link.protocol !== "kria-remote:" || link.hostname !== "connect" || link.port ||
        link.username || link.password || (link.pathname !== "" && link.pathname !== "/") || link.hash) return null;
    const entries = [...link.searchParams.entries()];
    if (entries.some(([key]) => key !== "backend" && key !== "app") ||
        link.searchParams.getAll("backend").length !== 1 || link.searchParams.getAll("app").length > 1) return null;
    const backend = new URL(link.searchParams.get("backend")!);
    if (backend.protocol !== "http:" || !backend.hostname || backend.username || backend.password ||
        backend.pathname !== "/" || backend.search || backend.hash || backend.port === "0") return null;
    const appId = link.searchParams.get("app");
    if (appId !== null && !/^[A-Z][A-Z0-9-]{0,63}$/.test(appId)) return null;
    return { backendUrl: backend.origin, appId };
  } catch {
    return null;
  }
}
