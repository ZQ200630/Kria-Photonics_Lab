import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import UpdatePanel, { updateBlockReason } from "../components/UpdatePanel";

describe("desktop update controls", () => {
  it("offers online check and local file inspection without requiring a board", () => {
    const html = renderToStaticMarkup(<UpdatePanel boardConnected={false} captureMayBeRunning={false} />);
    expect(html).toContain("Check for Updates");
    expect(html).toContain("Inspect Update File");
    expect(html).toContain("Stop acquisition and disconnect from the board");
  });

  it("blocks installation while connected or when last known PA capture was active", () => {
    expect(updateBlockReason(true, false)).toBeTruthy();
    expect(updateBlockReason(false, true)).toBeTruthy();
    expect(updateBlockReason(false, false)).toBe("");
  });
});
