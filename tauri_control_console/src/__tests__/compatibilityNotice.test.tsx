import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import CompatibilityNotice from "../components/CompatibilityNotice";

it("prominently guides an incompatible connection to update settings", () => {
  const system = { schema: 1 as const, protocol: 1, compatibility: "incompatible" as const,
    minimum_client_version: "1.1.0", device: { service: "service", app: "board", build_sha256: null } };
  const html = renderToStaticMarkup(<CompatibilityNotice result={{ status: "incompatible", system }} openSettings={() => {}} />);
  expect(html).toContain("1.1.0");
  expect(html).toContain("disconnect");
  expect(html).toContain("Open Update Settings");
});
