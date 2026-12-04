import { describe, expect, it, vi } from "vitest";
import { BackendEventStream } from "../api/events";

class MockEventSource {
  static last: MockEventSource | null = null;
  listeners = new Map<string, (event: MessageEvent) => void>();
  onerror: (() => void) | null = null;

  constructor(public url: string) {
    MockEventSource.last = this;
  }

  addEventListener(name: string, cb: EventListener): void {
    this.listeners.set(name, cb as (event: MessageEvent) => void);
  }

  close = vi.fn();

  emit(name: string, payload: unknown): void {
    this.listeners.get(name)?.({ data: JSON.stringify(payload) } as MessageEvent);
  }
}

describe("BackendEventStream", () => {
  it("connects to /api/events and dispatches status payloads", () => {
    vi.stubGlobal("EventSource", MockEventSource);
    const stream = new BackendEventStream("http://board:8080/");
    const status = vi.fn();
    stream.on("status", status);
    stream.connect();
    expect(MockEventSource.last?.url).toBe("http://board:8080/api/events");
    MockEventSource.last?.emit("status", { timestamp: 1, status: { tec: {}, laser: {}, ada4355: {} } });
    expect(status).toHaveBeenCalledOnce();
    stream.close();
  });

  it("adds SSE rate options to the event stream URL", () => {
    vi.stubGlobal("EventSource", MockEventSource);
    const stream = new BackendEventStream("http://board:8080/", {
      statusHz: 50,
      spectrumHz: 5,
      spectrumPoints: 16384,
    });
    stream.connect();
    expect(MockEventSource.last?.url).toBe("http://board:8080/api/events?status_hz=50&spectrum_hz=5&spectrum_points=16384");
    stream.close();
  });

  it("passes the session and delivers takeover notifications", () => {
    vi.stubGlobal("EventSource", MockEventSource);
    const stream = new BackendEventStream("http://board:8080", { session: "client-token" });
    const ended = vi.fn();
    stream.on("session_ended", ended);
    stream.connect();
    expect(MockEventSource.last?.url).toBe("http://board:8080/api/events?session=client-token");
    MockEventSource.last?.emit("session_ended", { reason: "replaced" });
    expect(ended).toHaveBeenCalledWith({ reason: "replaced" });
    stream.close();
    expect(MockEventSource.last?.close).toHaveBeenCalledOnce();
  });

  it("handles a native network error without parsing it as a server message", () => {
    vi.stubGlobal("EventSource", MockEventSource);
    const stream = new BackendEventStream("http://board:8080", { session: "client-token" });
    const error = vi.fn();
    stream.on("error", error);
    stream.connect();
    expect(() => MockEventSource.last?.listeners.get("error")?.({} as MessageEvent)).not.toThrow();
    MockEventSource.last?.onerror?.();
    expect(error).toHaveBeenCalledWith({ error: "Event stream disconnected" });
    stream.close();
  });

  it("normalizes whitespace in the backend URL before opening the event stream", () => {
    vi.stubGlobal("EventSource", MockEventSource);
    const stream = new BackendEventStream(" http://192.168.8.156 :8080 ");
    stream.connect();
    expect(MockEventSource.last?.url).toBe("http://192.168.8.156:8080/api/events");
    stream.close();
  });

  it("reports an invalid event stream URL without crashing the UI", () => {
    class ThrowingEventSource {
      constructor() {
        throw new SyntaxError("The string did not match the expected pattern");
      }
    }
    vi.stubGlobal("EventSource", ThrowingEventSource);
    const stream = new BackendEventStream("not a URL");
    const error = vi.fn();
    stream.on("error", error);

    expect(() => stream.connect()).not.toThrow();
    expect(error).toHaveBeenCalledWith({
      error: "Event stream connection failed: The string did not match the expected pattern",
    });
  });
});
