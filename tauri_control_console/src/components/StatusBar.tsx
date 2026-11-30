import { useEffect, useState } from "react";
import type { ApiClient } from "../api/client";
import type { AppState } from "../state/store";
import type { CommandRunner } from "./types";

type Props = {
  state: AppState;
  client: ApiClient;
  command: CommandRunner;
  setBackendUrl: (url: string) => Promise<void>;
  disconnectBackend: () => Promise<void>;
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

export default function StatusBar({ state, client, command, setBackendUrl, disconnectBackend }: Props) {
  const [url, setUrl] = useState(state.backendUrl);
  const [connecting, setConnecting] = useState(false);
  const connectionButton = connectionButtonState(state.connected, connecting);

  useEffect(() => {
    setUrl(state.backendUrl);
  }, [state.backendUrl]);

  useEffect(() => {
    if (state.connected) setConnecting(false);
  }, [state.connected]);

  const handleConnectionClick = async () => {
    const action = connectionButtonAction(state.connected, connecting);
    if (action === "wait") return;
    if (action === "disconnect") {
      setConnecting(true);
      try {
        await disconnectBackend();
      } finally {
        setConnecting(false);
      }
      return;
    }

    setConnecting(true);
    try {
      await setBackendUrl(url);
    } finally {
      setConnecting(false);
    }
  };

  return (
    <header className="status-bar">
      <div className="brand">
        <strong>Butterfly Laser Control</strong>
        <input className="backend-url" value={url} onChange={(event) => setUrl(event.target.value)} />
        <button className={connectionButton.className} disabled={connectionButton.disabled} onClick={handleConnectionClick}>
          {connectionButton.label}
        </button>
      </div>
      <button className="command danger" onClick={() => command("Emergency Stop", () => client.stopAll())}>
        Emergency Stop
      </button>
    </header>
  );
}
