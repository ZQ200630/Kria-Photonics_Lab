import type { FaultEvent, HeartbeatEvent, SpectrumEvent, StatusEvent } from "./types";
import { normalizeBackendUrl } from "./client";

export type BackendEvents = {
  status: StatusEvent;
  spectrum: SpectrumEvent;
  fault: FaultEvent;
  heartbeat: HeartbeatEvent;
  error: { timestamp?: number; error: string };
  session_ended: { reason: string };
};

type Handler<K extends keyof BackendEvents> = (payload: BackendEvents[K]) => void;

export type BackendEventStreamOptions = {
  statusHz?: number;
  spectrumHz?: number;
  spectrumPoints?: number;
  session?: string;
};

export class BackendEventStream {
  private source: EventSource | null = null;
  private handlers: Record<string, Array<(payload: unknown) => void>> = {};
  private baseUrl: string;

  constructor(
    baseUrl: string,
    private options: BackendEventStreamOptions = {},
  ) {
    this.baseUrl = normalizeBackendUrl(baseUrl);
  }

  on<K extends keyof BackendEvents>(event: K, handler: Handler<K>): void {
    const key = String(event);
    const list = this.handlers[key] ?? [];
    list.push(handler as (payload: unknown) => void);
    this.handlers[key] = list;
  }

  connect(): void {
    this.close();
    try {
      this.source = new EventSource(this.eventsUrl());
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.emit("error", { error: `Event stream connection failed: ${message}` });
      return;
    }
    (["status", "spectrum", "fault", "heartbeat", "error", "session_ended"] as const).forEach((event) => {
      this.source?.addEventListener(event, (message) => {
        const data = (message as MessageEvent).data;
        // EventSource's native network error has no MessageEvent data.
        if (typeof data !== "string") return;
        try {
          this.emit(event, JSON.parse(data));
        } catch {
          this.emit("error", { error: `Invalid ${event} event from board` });
        }
      });
    });
    this.source.onerror = () => {
      this.emit("error", { error: "Event stream disconnected" });
    };
  }

  close(): void {
    this.source?.close();
    this.source = null;
  }

  private eventsUrl(): string {
    const params = new URLSearchParams();
    if (this.options.statusHz !== undefined) params.set("status_hz", String(this.options.statusHz));
    if (this.options.spectrumHz !== undefined) params.set("spectrum_hz", String(this.options.spectrumHz));
    if (this.options.spectrumPoints !== undefined) params.set("spectrum_points", String(this.options.spectrumPoints));
    if (this.options.session) params.set("session", this.options.session);
    const query = params.toString();
    return `${this.baseUrl.replace(/\/+$/, "")}/api/events${query ? `?${query}` : ""}`;
  }

  private emit<K extends keyof BackendEvents>(event: K, payload: BackendEvents[K]): void {
    for (const handler of this.handlers[String(event)] ?? []) {
      handler(payload);
    }
  }
}
