import { describe, expect, it } from "vitest";
import { ignoreExpectedDisconnectEnd } from "../App";

describe("session end during a requested disconnect", () => {
  it("suppresses the expected end for the session being disconnected", () => {
    expect(ignoreExpectedDisconnectEnd("session-1", "unknown", "session-1")).toBe(true);
  });
  it("still reports a takeover or another session's end", () => {
    expect(ignoreExpectedDisconnectEnd("session-1", "replaced", "session-1")).toBe(false);
    expect(ignoreExpectedDisconnectEnd("session-2", "unknown", "session-1")).toBe(false);
    expect(ignoreExpectedDisconnectEnd("session-1", "expired", "")).toBe(false);
  });
});
