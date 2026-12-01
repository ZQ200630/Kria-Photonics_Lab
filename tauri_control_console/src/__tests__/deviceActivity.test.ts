import { beforeEach, describe, expect, it, vi } from "vitest";

const tauri = vi.hoisted(() => ({ invoke: vi.fn(), isTauri: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => tauri);
import { beginBoardConnection, endBoardSession, finishBoardConnection, initializeActivity } from "../utils/deviceActivity";

describe("desktop update connection gate", () => {
  beforeEach(() => { tauri.invoke.mockReset(); tauri.isTauri.mockReset(); });

  it("uses the native gate when running as a desktop app", async () => {
    tauri.isTauri.mockReturnValue(true);
    await initializeActivity(true);
    await beginBoardConnection();
    await finishBoardConnection(true);
    await endBoardSession(false);
    expect(tauri.invoke.mock.calls).toEqual([
      ["desktop_initialize_activity", { confirmedSafe: true }],
      ["desktop_begin_board_connection"],
      ["desktop_finish_board_connection", { connected: true }],
      ["desktop_end_board_session", { confirmedSafe: false }],
    ]);
  });

  it("preserves browser previews without native commands", async () => {
    tauri.isTauri.mockReturnValue(false);
    await beginBoardConnection();
    await finishBoardConnection(false);
    await endBoardSession(true);
    expect(tauri.invoke).not.toHaveBeenCalled();
  });
});
