import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

type UpdatePreview = {
  id: number;
  version: string;
  notes: string | null;
  source: "online" | "file";
  verified: boolean;
};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function updateBlockReason(boardConnected: boolean, captureMayBeRunning: boolean): string {
  return boardConnected || captureMayBeRunning
    ? "Stop acquisition and disconnect from the board before installing an update."
    : "";
}

export default function UpdatePanel({ boardConnected, captureMayBeRunning }:
  { boardConnected: boolean; captureMayBeRunning: boolean }) {
  const [version, setVersion] = useState("Unknown");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<UpdatePreview | null>(null);
  const [message, setMessage] = useState("Check the release source or inspect an update file.");
  const blockReason = updateBlockReason(boardConnected, captureMayBeRunning);

  useEffect(() => {
    invoke<string>("desktop_current_version").then(setVersion).catch(() => {});
  }, []);

  const inspect = async (command: "desktop_check_update" | "desktop_inspect_update_file") => {
    setBusy(true);
    setPreview(null);
    try {
      const result = await invoke<UpdatePreview | null>(command);
      setPreview(result);
      setMessage(result ? "Update candidate found." : command === "desktop_check_update"
        ? "No newer update was found."
        : "Update file selection cancelled.");
    } catch (error) {
      setMessage(`Update check failed: ${errorText(error)}`);
    } finally {
      setBusy(false);
    }
  };

  const install = async () => {
    if (!preview || blockReason || busy) return;
    if (!window.confirm(`Install Kria Remote Control ${preview.version}? The application may need to restart.`)) return;
    setBusy(true);
    setMessage(preview.source === "online" ? "Downloading, verifying, and installing the update..." : "Installing the verified update...");
    try {
      await invoke("desktop_install_update", { id: preview.id, boardConnected, captureMayBeRunning });
      setPreview(null);
      setMessage("Update installed. Restart Kria Remote Control to use it.");
    } catch (error) {
      setPreview(null);
      setMessage(`Update installation failed: ${errorText(error)}. Check the update again before retrying.`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="settings-section" aria-label="Software updates">
      <h3>Software Updates</h3>
      <p>Installed version: {version}</p>
      <div className="button-row">
        <button type="button" className="command" disabled={busy} onClick={() => void inspect("desktop_check_update")}>
          Check for Updates
        </button>
        <button type="button" className="command" disabled={busy} onClick={() => void inspect("desktop_inspect_update_file")}>
          Inspect Update File
        </button>
      </div>
      <p role="status">{message}</p>
      {preview && <p>Version {preview.version} · {preview.verified ? "Signature verified" : "Signature not yet verified"}
        {preview.notes ? ` · ${preview.notes}` : ""}</p>}
      {preview && <button type="button" className="command primary" disabled={busy || Boolean(blockReason)}
        onClick={() => void install()}>Install Update</button>}
      <p>{blockReason || "Stop acquisition and disconnect from the board before installing an update."}</p>
    </section>
  );
}
