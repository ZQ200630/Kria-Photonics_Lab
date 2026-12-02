import type { CapabilityResult } from "../api/capabilities";

export default function CompatibilityNotice({ result, openSettings }: {
  result: CapabilityResult;
  openSettings: () => void;
}) {
  if (result.status !== "incompatible") return null;
  return <section className="deep-link-request" role="alert">
    <strong>Software update may be required</strong>
    <p>This board App and Kria Remote Control are incompatible.
      {result.system.minimum_client_version && <> The board requires Kria Remote Control {result.system.minimum_client_version} or newer.</>}</p>
    <p>Stop acquisition and disconnect before installing an update. The board App may also need an update.</p>
    <button type="button" className="command primary" onClick={openSettings}>Open Update Settings</button>
  </section>;
}
