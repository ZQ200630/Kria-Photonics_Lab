import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import StatusBar from "../components/StatusBar";
import type { ApiClient } from "../api/client";
import type { AppState } from "../state/store";

describe("Kria Remote Control branding", () => {
  it("uses the new visible name while preserving the installed app identity", () => {
    const config = JSON.parse(readFileSync(new URL("../../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
    const page = readFileSync(new URL("../../index.html", import.meta.url), "utf8");
    const html = renderToStaticMarkup(<StatusBar state={{ backendUrl: "", connected: false } as AppState}
      client={{} as ApiClient} command={async () => {}} setBackendUrl={async () => {}} disconnectBackend={async () => {}} />);
    expect(config.productName).toBe("Kria Remote Control");
    expect(config.app.windows[0].title).toBe("Kria Remote Control");
    expect(config.identifier).toBe("com.butterfly-laser.control-console");
    expect(page).toContain("<title>Kria Remote Control</title>");
    expect(html).toContain("Kria Remote Control");
  });
});
