import { describe, expect, it, vi } from "vitest";
import { confirmPaStopped } from "../utils/paImaging";

describe("PA stop confirmation", () => {
  it("provides a stop confirmation helper", () => {
    expect(typeof confirmPaStopped).toBe("function");
  });
  it("accepts an already stopped worker without polling", async () => {
    const status = { connected: true, running: false, worker_alive: false, last_error: "" };
    const poll = vi.fn();
    await expect(confirmPaStopped(status, poll)).resolves.toEqual(status);
    expect(poll).not.toHaveBeenCalled();
  });

  it("waits for an in-progress stop before confirming it", async () => {
    const pending = { connected: true, running: true, worker_alive: true, last_error: "" };
    const stopped = { ...pending, running: false, worker_alive: false };
    const poll = vi.fn().mockResolvedValue(stopped);
    await expect(confirmPaStopped(pending, poll)).resolves.toEqual(stopped);
    expect(poll).toHaveBeenCalledOnce();
  });

  it("reports persistent running, contradictory state and backend failures", async () => {
    const pending = { connected: true, running: true, worker_alive: true, last_error: "" };
    await expect(confirmPaStopped(pending, async () => pending)).rejects.toThrow("did not stop");
    await expect(confirmPaStopped({ ...pending, running: false }, vi.fn())).rejects.toThrow("worker state");
    await expect(confirmPaStopped({ ...pending, running: false, worker_alive: false, last_error: "DMA failed" }, vi.fn()))
      .rejects.toThrow("DMA failed");
    await expect(confirmPaStopped({ ...pending, running: false, worker_alive: false, last_error: undefined as unknown as string }, vi.fn()))
      .rejects.toThrow("worker state");
    await expect(confirmPaStopped({ ...pending, running: false, worker_alive: false, hardware_stop_errors: ['DMA busy'] }, vi.fn()))
      .rejects.toThrow('DMA busy');
  });
});
