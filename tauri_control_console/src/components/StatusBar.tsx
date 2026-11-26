import { useEffect, useRef, useState } from "react";
import type { CapabilityResult } from "../api/capabilities";
import type { ApiClient } from "../api/client";
import type { AppState } from "../state/store";
import type { CommandRunner } from "./types";

type Props = {
  state: AppState;
  client: ApiClient;
  command: CommandRunner;
  setBackendUrl: (url: string) => void;
  disconnectBackend: () => void;
  boardReport?: CapabilityResult;
};

export type ConnectionButtonAction = "connect" | "disconnect" | "wait";

export function connectionButtonAction(connected: boolean, connecting: boolean): ConnectionButtonAction {
  if (connecting) return "wait";
  return connected ? "disconnect" : "connect";
}

export function connectionButtonState(connected: boolean, connecting: boolean) {
  if (connecting) {
    return {
      label: "Connecting...",
      className: "connection-button connecting",
      disabled: true,
    };
  }
  if (connected) {
    return {
      label: "Connected",
      className: "connection-button connected",
      disabled: false,
    };
  }
  return {
    label: "Disconnected",
    className: "connection-button disconnected",
    disabled: false,
  };
}

export default function StatusBar({ state, client, command, setBackendUrl, disconnectBackend, boardReport }: Props) {
  const [url, setUrl] = useState(state.backendUrl);
  const [connecting, setConnecting] = useState(false);
  const reconnectTimer = useRef<number | undefined>();
  const connectionButton = connectionButtonState(state.connected, connecting);
  const device = boardReport?.system?.device;
  const declaredBoard = boardReport?.status === "available" || boardReport?.status === "legacy-observed"
    ? boardReport.snapshot.boards?.[0] ?? boardReport.declaredBoards?.[0] : undefined;
  const identity = declaredBoard?.display_name ?? device?.app ?? device?.service;

  useEffect(() => {
    setUrl(state.backendUrl);
  }, [state.backendUrl]);

  useEffect(() => {
    if (state.connected) setConnecting(false);
  }, [state.connected]);

  useEffect(() => {
    return () => {
      if (reconnectTimer.current !== undefined) window.clearTimeout(reconnectTimer.current);
    };
  }, []);

  const handleConnectionClick = () => {
    const action = connectionButtonAction(state.connected, connecting);
    if (action === "wait") return;
    if (action === "disconnect") {
      if (reconnectTimer.current !== undefined) window.clearTimeout(reconnectTimer.current);
      setConnecting(false);
      disconnectBackend();
      return;
    }

    setConnecting(true);
    setBackendUrl(url);
    if (reconnectTimer.current !== undefined) window.clearTimeout(reconnectTimer.current);
    reconnectTimer.current = window.setTimeout(() => setConnecting(false), 1200);
  };

  return (
    <header className="status-bar">
      <div className="brand">
        <strong>Butterfly Laser Control</strong>
        <input className="backend-url" value={url} onChange={(event) => setUrl(event.target.value)} />
        <button className={connectionButton.className} disabled={connectionButton.disabled} onClick={handleConnectionClick}>
          {connectionButton.label}
        </button>
        {boardReport?.status === "incompatible" ? <span className="board-connection-label" role="status" title="Incompatible board protocol">Protocol mismatch</span>
          : identity && <span className="board-connection-label" title={device?.build_sha256 ?? identity}>{identity}{declaredBoard &&
            declaredBoard.identity.revision !== "unverified" && ` · Rev ${declaredBoard.identity.revision}`}</span>}
      </div>
      <button className="command danger" onClick={() => command("Emergency Stop", () => client.stopAll())}>
        Emergency Stop
      </button>
    </header>
  );
}
