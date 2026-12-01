import { describe, expect, it, vi } from "vitest";
import { isPaStorageFull, paStorageFullMessage, stopPaAfterStorageFailure } from "../utils/paStorageFailure";

describe("PA storage failures", () => {
  it("recognizes a full disk without misclassifying unrelated errors", () => {
    expect(isPaStorageFull("PA_STORAGE_FULL: write /data/legacy.bin")).toBe(true);
    expect(isPaStorageFull("create failed: No space left on device (os error 28)")).toBe(true);
    expect(isPaStorageFull("network request failed")).toBe(false);
    expect(paStorageFullMessage("/data/legacy.bin")).toContain("/data/legacy.bin");
    expect(paStorageFullMessage("/data/legacy.bin")).toContain("incomplete");
  });

  it("attempts both capture stop and scheduler park even if stop fails", async () => {
    const stop = vi.fn().mockRejectedValue(new Error("offline"));
    const park = vi.fn().mockResolvedValue(undefined);
    const errors = await stopPaAfterStorageFailure(stop, park);
    expect(stop).toHaveBeenCalledOnce();
    expect(park).toHaveBeenCalledOnce();
    expect(errors).toContain("offline");
  });
});
