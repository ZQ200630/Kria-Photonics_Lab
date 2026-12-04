import { memo, startTransition, useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { ApiClient, DEFAULT_BACKEND_URL, normalizeBackendUrl, SessionError } from "./api/client";
import { paReceiverStopWithTimeout } from "./utils/paStreamReceiver";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { parseDeepLink, validateRequestedApp, type BoardLaunchRequest } from "./deepLink";
import { beginBoardConnection, endBoardSession, finishBoardConnection, initializeActivity, UNCONFIRMED_SESSION_KEY } from "./utils/deviceActivity";
import {
  blocksFeature, blocksPam, fetchBoardConnection, permitsBoardPost, recognizesControlApi, sessionFetch,
  type CapabilityResult, type CapabilitySnapshot,
} from "./api/capabilities";
import { BackendEventStream } from "./api/events";
import { initialState, reducer } from "./state/store";
import { flushLatest } from "./utils/renderThrottle";
import { pushBoundedMonitorSample, statusEventToMonitorSample, statusToMonitorSample, type MonitorSample } from "./utils/monitorSamples";
import { DEFAULT_PD_ZERO_ADC_CODE, DEFAULT_TZ_OHM, normalizePdZeroAdcCode, normalizeTzOhm } from "./utils/ada4355";
import type { Spectrum, SystemStatus } from "./api/types";
import type { AppState } from "./state/store";
import StatusBar from "./components/StatusBar";
import TecPanel from "./components/TecPanel";
import LaserPanel from "./components/LaserPanel";
import LockPanel from "./components/LockPanel";
import AdaPanel from "./components/AdaPanel";
import PaImagingPanel from "./components/PaImagingPanel";
import SettingsPanel from "./components/SettingsPanel";
import DebugPanel from "./components/DebugPanel";
import MonitorPanel from "./components/MonitorPanel";
import { CapabilityPanel } from "./components/CapabilityPanel";
import CompatibilityNotice from "./components/CompatibilityNotice";

const tabs = ["Monitor", "TEC", "Laser", "Lock", "ADA", "PA Imaging", "Hardware", "Settings", "Debug"] as const;
type Tab = (typeof tabs)[number];

const panelFeature: Partial<Record<Tab, string>> = {
  Monitor: "feature.monitor", TEC: "feature.tec", Laser: "feature.laser", Lock: "feature.locking",
  ADA: "feature.ada", "PA Imaging": "feature.pam",
};

export function visibleTabsForCapabilities(result: CapabilityResult): Tab[] {
  const device = result.system?.device;
  if (result.status !== "available" || result.source !== "primary" || !device?.id) return [...tabs];
  return tabs.filter((tab) => {
    if (device.id === "FMC01-PAM" && tab === "Monitor") return false;
    return !device.features || !panelFeature[tab] || device.features.includes(panelFeature[tab]!);
  });
}
type PendingStatus = { timestamp: number; status: SystemStatus };
type PendingSpectrum = { spectrum: Spectrum };

const STATUS_RENDER_INTERVAL_MS = 100;
const SPECTRUM_RENDER_INTERVAL_MS = 200;
const EVENT_STATUS_HZ = 50;
const EVENT_SPECTRUM_HZ = 5;
const EVENT_SPECTRUM_POINTS = 16384;

const MemoMonitorPanel = memo(MonitorPanel);
const MemoTecPanel = memo(TecPanel);
const MemoLaserPanel = memo(LaserPanel);
const MemoLockPanel = memo(LockPanel);
const MemoAdaPanel = memo(AdaPanel);
const MemoPaImagingPanel = memo(PaImagingPanel);
const MemoSettingsPanel = memo(SettingsPanel);
const MemoDebugPanel = memo(DebugPanel);

export function ignoreExpectedDisconnectEnd(token: string, reason: string | undefined, requestedToken: string): boolean {
  return Boolean(token) && token === requestedToken && reason !== "replaced";
}

export function resolvePanelState<TabKey extends string, State>(
  panel: TabKey,
  activePanel: TabKey,
  state: State,
  cache: Partial<Record<TabKey, State>>,
): State {
  if (panel === activePanel) {
    cache[panel] = state;
    return state;
  }
  if (Object.prototype.hasOwnProperty.call(cache, panel)) {
    return cache[panel] as State;
  }
  cache[panel] = state;
  return state;
}

export function runBackgroundUiUpdate(update: () => void, scheduler: (update: () => void) => void = startTransition) {
  scheduler(update);
}

export function shouldPrimeInitialSpectrum(state: Pick<AppState, "connected" | "lastSpectrum">, requestInFlight: boolean): boolean {
  return state.connected && state.lastSpectrum === null && !requestInFlight;
}

export type PaImagingPanelStateCache = {
  key?: string;
  state?: AppState;
};

function paImagingStatusKey(status: SystemStatus | null): string {
  const pa = status?.pa;
  const scheduler = status?.pa_scheduler;
  return JSON.stringify({
    pa: pa
      ? {
          connected: pa.connected,
          running: pa.running,
          stop_requested: pa.stop_requested,
          last_error: pa.last_error,
          transport_error: pa.transport_error,
          frames_sent: pa.frames_sent,
          expected_frames: pa.expected_frames,
          end_reason: pa.end_reason,
          connection_count: pa.connection_count,
        }
      : null,
    scheduler: scheduler
      ? {
          available: scheduler.available,
          mode: scheduler.mode,
          mode_name: scheduler.mode_name,
          active: scheduler.active,
          capture_required: scheduler.capture_required,
          fault_latched: scheduler.fault_latched,
          current_x: scheduler.current_x,
          current_y: scheduler.current_y,
          shot_count: scheduler.shot_count,
          capture_count: scheduler.capture_count,
          last_error: scheduler.last_error,
        }
      : null,
  });
}

export function resolvePaImagingPanelState(state: AppState, cache: PaImagingPanelStateCache): AppState {
  const key = JSON.stringify({
    backendUrl: state.backendUrl,
    connected: state.connected,
    stale: state.stale,
    status: paImagingStatusKey(state.lastStatus),
  });
  if (cache.key === key && cache.state) return cache.state;
  const nextState: AppState = {
    backendUrl: state.backendUrl,
    connected: state.connected,
    stale: state.stale,
    lastStatus: state.lastStatus
      ? {
          tec: {},
          laser: {},
          ada4355: {},
          pa: state.lastStatus.pa,
          pa_scheduler: state.lastStatus.pa_scheduler,
        }
      : null,
    lastSpectrum: null,
    selectedLockPoint: null,
    commandLog: [],
    trend: [],
  };
  cache.key = key;
  cache.state = nextState;
  return nextState;
}

const OFFLINE_BOARD: CapabilityResult = { status: "offline" };
type BoardReport = { key: string; result: CapabilityResult };

export default function App() {
  const savedUrl = normalizeBackendUrl(localStorage.getItem("backendUrl") || DEFAULT_BACKEND_URL);
  const [state, dispatch] = useReducer(reducer, savedUrl, initialState);
  const [tab, setTab] = useState<Tab>("Monitor");
  const [connectionEnabled, setConnectionEnabled] = useState(false);
  const [session, setSession] = useState<{ url: string; token: string } | null>(null);
  const revoked = useRef(false);
  const activeToken = useRef("");
  const requestedDisconnectToken = useRef("");
  const sessionCleanup = useRef<Promise<void>>(Promise.resolve());
  const connecting = useRef(false);
  const initialAttempted = useRef(false);
  const initialHasDeepLink = useRef(false);
  const [launchReady, setLaunchReady] = useState(false);
  const [launchRequest, setLaunchRequest] = useState<BoardLaunchRequest | null>(null);
  const activityReady = useRef<Promise<void> | null>(null);
  const [boardReport, setBoardReport] = useState<BoardReport | null>(null);
  const currentBoardReport = useRef<BoardReport | null>(null);
  const [connectNonce, setConnectNonce] = useState(0);
  const [tzOhmText, setTzOhmTextState] = useState(() => localStorage.getItem("adaTzOhm") || String(DEFAULT_TZ_OHM));
  const [pdZeroAdcCodeText, setPdZeroAdcCodeTextState] = useState(
    () => localStorage.getItem("pdZeroAdcCode") || String(DEFAULT_PD_ZERO_ADC_CODE),
  );
  const pendingStatus = useRef<PendingStatus | null>(null);
  const pendingSpectrum = useRef<PendingSpectrum | null>(null);
  const initialSpectrumRequestInFlight = useRef(false);
  const monitorSamplesRef = useRef<MonitorSample[]>([]);
  const panelStateCache = useRef<Partial<Record<Tab, typeof state>>>({});
  const paImagingStateCache = useRef<PaImagingPanelStateCache>({});
  const connectionKey = `${connectNonce}:${state.backendUrl}`;
  const capabilities = connectionEnabled && boardReport?.key === connectionKey ? boardReport.result : OFFLINE_BOARD;
  const visibleTabs = visibleTabsForCapabilities(capabilities);
  const controlConnection = connectionEnabled && !!session?.token && recognizesControlApi(capabilities);
  const spectrumEnabled = controlConnection && !blocksFeature(capabilities, "feature.ada");
  const sessionEnded = useCallback((token: string, reason?: string) => {
    if (!token || activeToken.current !== token || revoked.current) return;
    if (ignoreExpectedDisconnectEnd(token, reason, requestedDisconnectToken.current)) return;
    revoked.current = true;
    activeToken.current = "";
    localStorage.setItem("manualConnectionRequired", "1");
    setConnectionEnabled(false);
    setSession(null);
    pendingStatus.current = null;
    pendingSpectrum.current = null;
    initialSpectrumRequestInFlight.current = false;
    dispatch({ type: "connection", connected: false });
    if (reason === "replaced") localStorage.removeItem(UNCONFIRMED_SESSION_KEY);
    sessionCleanup.current = Promise.all([
      paReceiverStopWithTimeout().catch(() => {}),
      endBoardSession(reason === "replaced").catch(() => {}),
    ]).then(() => {});
    window.alert(reason === "replaced"
      ? "Another device took over this connection. Connect again to request control."
      : "The device connection ended. Connect again to request control.");
  }, []);
  useEffect(() => {
    if (!visibleTabs.includes(tab)) setTab("Settings");
  }, [tab, visibleTabs.join("|")]);
  const client = useMemo(() => {
    const api = new ApiClient(state.backendUrl, (path, body) => {
      const report = currentBoardReport.current;
      return permitsBoardPost(report?.key === connectionKey ? report.result : OFFLINE_BOARD, path, body);
    }, sessionEnded);
    if (session?.url === state.backendUrl) api.sessionToken = session.token;
    return api;
  }, [state.backendUrl, session, connectionKey, sessionEnded]);
  const tzOhm = normalizeTzOhm(Number(tzOhmText));
  const pdZeroAdcCode = normalizePdZeroAdcCode(Number(pdZeroAdcCodeText));

  const ensureActivityReady = useCallback(() => {
    if (!activityReady.current) {
      activityReady.current = initializeActivity(localStorage.getItem(UNCONFIRMED_SESSION_KEY) !== "1");
    }
    return activityReady.current;
  }, []);

  useEffect(() => {
    void ensureActivityReady().catch((error) => {
      dispatch({ type: "log", message: `Update safety initialization failed: ${String(error)}` });
    });
  }, [ensureActivityReady]);

  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;
    let previous: CapabilitySnapshot | undefined;
    if (!connectionEnabled || !client.sessionToken) return;
    const refresh = async () => {
      let result: CapabilityResult;
      try {
        const version = isTauri() ? await invoke<string>("desktop_current_version") : undefined;
        result = await fetchBoardConnection(state.backendUrl, sessionFetch(fetch, state.backendUrl, client.sessionToken), previous, version);
      } catch {
        result = OFFLINE_BOARD;
      }
      if (stopped) return;
      if (result.status === "available" && result.source === "primary") previous = result.snapshot;
      const report = { key: connectionKey, result };
      currentBoardReport.current = report;
      setBoardReport(report);
      timer = window.setTimeout(refresh, 5_000);
    };
    void refresh();
    return () => {
      stopped = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [state.backendUrl, connectionKey, connectionEnabled, client]);

  const setTzOhmText = useCallback((value: string) => {
    setTzOhmTextState(value);
    localStorage.setItem("adaTzOhm", value);
  }, []);

  const setPdZeroAdcCodeText = useCallback((value: string) => {
    setPdZeroAdcCodeTextState(value);
    localStorage.setItem("pdZeroAdcCode", value);
  }, []);

  const refreshStatus = useCallback(async () => {
    const payload = await client.status();
    if (!client.sessionToken || activeToken.current !== client.sessionToken) return payload.status;
    const report = currentBoardReport.current;
    if (report?.key !== connectionKey || !recognizesControlApi(report.result)) return payload.status;
    const receivedAt = Date.now() / 1000;
    pushBoundedMonitorSample(monitorSamplesRef.current, statusToMonitorSample(receivedAt, payload.status));
    dispatch({ type: "status", timestamp: receivedAt, status: payload.status });
    return payload.status;
  }, [client, connectionKey]);

  useEffect(() => {
    if (!controlConnection) {
      pendingStatus.current = null;
      pendingSpectrum.current = null;
      dispatch({ type: "connection", connected: false });
      return;
    }

    dispatch({ type: "connection", connected: false });
    dispatch({ type: "log", message: `Connecting to ${state.backendUrl}` });
    pendingStatus.current = null;
    pendingSpectrum.current = null;
    monitorSamplesRef.current = [];

    const stream = new BackendEventStream(state.backendUrl, {
      statusHz: EVENT_STATUS_HZ,
      spectrumHz: spectrumEnabled ? EVENT_SPECTRUM_HZ : 0,
      spectrumPoints: EVENT_SPECTRUM_POINTS,
      session: client.sessionToken,
    });
    stream.on("status", (payload) => {
      if (activeToken.current !== client.sessionToken) return;
      const receivedAt = Date.now() / 1000;
      pushBoundedMonitorSample(monitorSamplesRef.current, statusEventToMonitorSample(payload, receivedAt));
      pendingStatus.current = { timestamp: receivedAt, status: payload.status };
    });
    stream.on("spectrum", (payload) => {
      if (activeToken.current !== client.sessionToken) return;
      pendingSpectrum.current = { spectrum: payload.spectrum };
    });
    stream.on("fault", () => dispatch({ type: "log", message: "Fault state changed" }));
    stream.on("session_ended", (event) => {
      stream.close();
      sessionEnded(client.sessionToken, event.reason);
    });
    stream.on("error", (payload) => {
      dispatch({ type: "connection", connected: false });
      dispatch({ type: "log", message: `SSE: ${payload.error}` });
    });
    stream.connect();
    return () => stream.close();
  }, [state.backendUrl, connectNonce, controlConnection, spectrumEnabled, client, sessionEnded]);

  useEffect(() => {
    if (!connectionEnabled || !client.sessionToken) return;
    let stopped = false;
    const beat = async () => {
      try {
        await client.post("/api/client/heartbeat");
      } catch (error) {
        if (!stopped && error instanceof SessionError && error.code === "session_ended" && !revoked.current) {
          sessionEnded(client.sessionToken, error.reason);
        }
      }
    };
    const timer = window.setInterval(beat, 3000);
    return () => { stopped = true; window.clearInterval(timer); };
  }, [client, connectionEnabled, sessionEnded]);

  useEffect(() => {
    const id = window.setInterval(() => {
      const nextStatus = flushLatest(pendingStatus);
      if (nextStatus) {
        runBackgroundUiUpdate(() => dispatch({ type: "status", timestamp: nextStatus.timestamp, status: nextStatus.status }));
      }
    }, STATUS_RENDER_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [connectNonce]);

  useEffect(() => {
    const id = window.setInterval(() => {
      const nextSpectrum = flushLatest(pendingSpectrum);
      if (nextSpectrum) {
        runBackgroundUiUpdate(() => dispatch({ type: "spectrum", spectrum: nextSpectrum.spectrum }));
      }
    }, SPECTRUM_RENDER_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [connectNonce]);

  useEffect(() => {
    if (!spectrumEnabled || !shouldPrimeInitialSpectrum(state, initialSpectrumRequestInFlight.current)) return;
    initialSpectrumRequestInFlight.current = true;
    client
      .spectrum(EVENT_SPECTRUM_POINTS)
      .then((payload) => {
        const report = currentBoardReport.current;
        if (report?.key === connectionKey && !blocksFeature(report.result, "feature.ada")) {
          runBackgroundUiUpdate(() => dispatch({ type: "spectrum", spectrum: payload.spectrum }));
        }
      })
      .catch((error) => {
        dispatch({ type: "log", message: `Initial spectrum sync failed: ${(error as Error).message}` });
      })
      .finally(() => {
        initialSpectrumRequestInFlight.current = false;
      });
  }, [client, state, connectionKey, spectrumEnabled]);

  useEffect(() => {
    if (!controlConnection) return;
    let cancelled = false;
    const poll = () => {
      refreshStatus().catch((error) => {
        if (!cancelled) {
          dispatch({ type: "connection", connected: false });
          dispatch({ type: "log", message: `Status sync failed: ${(error as Error).message}` });
        }
      });
    };
    poll();
    const id = window.setInterval(poll, 1000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [refreshStatus, connectNonce, controlConnection]);

  useEffect(() => {
    if (!controlConnection) return;
    refreshStatus().catch((error) => {
      dispatch({ type: "connection", connected: false });
      dispatch({ type: "log", message: `Tab status sync failed: ${(error as Error).message}` });
    });
  }, [tab, refreshStatus, controlConnection]);

  const command = useCallback(async (label: string, action: () => Promise<unknown>) => {
    try {
      await action();
      await refreshStatus();
      dispatch({ type: "log", message: `${label}: ok, readback synced` });
    } catch (error) {
      dispatch({ type: "log", message: `${label}: ${(error as Error).message}` });
    }
  }, [refreshStatus]);

  const tryConnect = useCallback(async (url: string, offerTakeover: boolean, requestedApp: string | null = null) => {
    if (connecting.current) return;
    connecting.current = true;
    const nextUrl = normalizeBackendUrl(url);
    const candidate = new ApiClient(nextUrl);
    const previousMarker = localStorage.getItem(UNCONFIRMED_SESSION_KEY);
    let gateClaimed = false;
    let acquiredToken = "";
    try {
      await sessionCleanup.current;
      await ensureActivityReady();
      await beginBoardConnection();
      gateClaimed = true;
      localStorage.setItem(UNCONFIRMED_SESSION_KEY, "1");
      let result: { ok: true; token: string };
      try {
        result = await candidate.post("/api/client/connect");
      } catch (error) {
        if (!(error instanceof SessionError) || error.code !== "occupied") throw error;
        if (!offerTakeover) return;
        if (!window.confirm(`The device is connected to ${error.owner || "another computer"}. Disconnect it and take control?`)) return;
        result = await candidate.post("/api/client/connect", { expected_generation: error.generation }, { timeoutMs: 25_000 });
      }
      acquiredToken = result.token;
      if (requestedApp) {
        candidate.sessionToken = result.token;
        const version = isTauri() ? await invoke<string>("desktop_current_version") : undefined;
        const report = await fetchBoardConnection(nextUrl, sessionFetch(fetch, nextUrl, result.token), undefined, version);
        if (!validateRequestedApp(requestedApp, report.system?.device.id)) {
          throw new Error(`The board did not confirm the requested App ${requestedApp}. Check the App Manager and try again.`);
        }
      }
      await finishBoardConnection(true);
      gateClaimed = false;
      revoked.current = false;
      activeToken.current = result.token;
      localStorage.removeItem("manualConnectionRequired");
      localStorage.setItem("backendUrl", nextUrl);
      setSession({ url: nextUrl, token: result.token });
      dispatch({ type: "backendUrl", backendUrl: nextUrl });
      setConnectNonce((value) => value + 1);
      setConnectionEnabled(true);
    } catch (error) {
      if (gateClaimed && acquiredToken) {
        candidate.sessionToken = acquiredToken;
        try {
          await candidate.post("/api/client/disconnect", {}, { timeoutMs: 20_000 });
          acquiredToken = "";
        } catch {
          // Keep the persisted unknown-session marker if cleanup cannot be confirmed.
        }
      }
      if (offerTakeover) window.alert(`Could not connect: ${(error as Error).message}`);
      else dispatch({ type: "log", message: `Automatic connection failed: ${(error as Error).message}` });
    } finally {
      if (gateClaimed) {
        await finishBoardConnection(false).catch(() => {});
        if (!acquiredToken && previousMarker !== "1") localStorage.removeItem(UNCONFIRMED_SESSION_KEY);
      }
      connecting.current = false;
    }
  }, [ensureActivityReady]);

  const connectBackend = useCallback((url: string) => tryConnect(url, true), [tryConnect]);

  useEffect(() => {
    if (!isTauri()) { setLaunchReady(true); return; }
    let disposed = false;
    let receivedEvent = false;
    let unlisten: (() => void) | undefined;
    const receive = (urls: string[] | null) => {
      if (!urls?.length || disposed) return;
      initialHasDeepLink.current = true;
      const request = urls.length === 1 ? parseDeepLink(urls[0]) : null;
      if (request) setLaunchRequest(request);
      else window.alert("The requested board link is invalid. No connection was made.");
    };
    void (async () => {
      try {
        unlisten = await listen<string[]>("deep-link://new-url", (event) => {
          receivedEvent = true;
          receive(event.payload);
        });
        if (disposed) { unlisten(); return; }
        const current = await invoke<string[] | null>("plugin:deep-link|get_current");
        if (!receivedEvent) receive(current);
      } catch (error) {
        initialHasDeepLink.current = true;
        dispatch({ type: "log", message: `Could not check launch link: ${String(error)}` });
      } finally {
        if (!disposed) setLaunchReady(true);
      }
    })();
    return () => { disposed = true; unlisten?.(); };
  }, []);

  useEffect(() => {
    if (!launchReady || initialAttempted.current) return;
    initialAttempted.current = true;
    if (initialHasDeepLink.current || localStorage.getItem("manualConnectionRequired") === "1") return;
    void tryConnect(savedUrl, false);
  }, [savedUrl, tryConnect, launchReady]);

  const disconnectBackend = useCallback(async () => {
    requestedDisconnectToken.current = client.sessionToken;
    try {
      await client.post("/api/client/disconnect", {}, { timeoutMs: 20_000 });
      await endBoardSession(true);
      localStorage.removeItem(UNCONFIRMED_SESSION_KEY);
      activeToken.current = "";
      localStorage.setItem("manualConnectionRequired", "1");
      setConnectionEnabled(false);
      setSession(null);
      setConnectNonce((value) => value + 1);
      pendingStatus.current = null;
      pendingSpectrum.current = null;
      initialSpectrumRequestInFlight.current = false;
      dispatch({ type: "connection", connected: false });
      dispatch({ type: "log", message: "Disconnected by user" });
      try {
        const receiver = await paReceiverStopWithTimeout();
        if (receiver.running || receiver.connected || receiver.stop_requested) {
          throw new Error("PA receiver did not stop");
        }
      } catch (error) {
        if (isTauri()) window.alert(`Board disconnected, but the PA receiver did not stop: ${String(error)}`);
      }
    } catch (error) {
      if (error instanceof SessionError && error.code === "session_ended") {
        requestedDisconnectToken.current = "";
        sessionEnded(client.sessionToken, error.reason);
      } else {
        window.alert(`Disconnect failed: ${(error as Error).message}`);
      }
    } finally {
      requestedDisconnectToken.current = "";
    }
  }, [client, sessionEnded]);
  const tabPanelClass = (item: Tab) => `tab-panel ${item === tab ? "active" : ""}`;
  const stateForPanel = (item: Tab) => resolvePanelState(item, tab, state, panelStateCache.current);
  const stateForPaImagingPanel = () =>
    resolvePanelState("PA Imaging", tab, resolvePaImagingPanelState(state, paImagingStateCache.current), panelStateCache.current);

  return (
    <div className="app">
      {launchRequest && <section role="dialog" aria-label="Board connection request" className="deep-link-request">
        <strong>Connect to a Kria board?</strong>
        <p>Address: <code>{launchRequest.backendUrl}</code>{launchRequest.appId ? <> · Requested App: <code>{launchRequest.appId}</code></> : null}</p>
        <p>{session ? "Disconnect the current board before connecting to another board." : "The running App and its compatibility will be checked after connecting."}</p>
        <button type="button" className="command primary" disabled={Boolean(session)} onClick={() => {
          const { backendUrl, appId } = launchRequest;
          setLaunchRequest(null);
          void tryConnect(backendUrl, true, appId);
        }}>Connect</button>{" "}
        <button type="button" className="command" onClick={() => setLaunchRequest(null)}>Cancel</button>
      </section>}
      <StatusBar state={state} client={client} command={command} setBackendUrl={connectBackend}
        disconnectBackend={disconnectBackend} boardReport={capabilities} sessionOwned={Boolean(session)} />
      <CompatibilityNotice result={capabilities} openSettings={() => setTab("Settings")} />
      <nav className="tabs">
        {visibleTabs.map((item) => (
          <button key={item} className={item === tab ? "active" : ""} onClick={() => setTab(item)}>
            {item}
          </button>
        ))}
      </nav>
      <main className="tab-panels">
        {visibleTabs.includes("Monitor") && <div className={tabPanelClass("Monitor")} data-tab="Monitor" aria-hidden={tab !== "Monitor"}>
          <MemoMonitorPanel
            state={stateForPanel("Monitor")}
            client={client}
            command={command}
            active={tab === "Monitor"}
            tzOhm={tzOhm}
            pdZeroAdcCode={pdZeroAdcCode}
            monitorSamplesRef={monitorSamplesRef}
            showTemperature={visibleTabs.includes("TEC")}
          />
        </div>}
        {visibleTabs.includes("TEC") && <div className={tabPanelClass("TEC")} data-tab="TEC" aria-hidden={tab !== "TEC"}>
          <MemoTecPanel
            state={stateForPanel("TEC")}
            client={client}
            command={command}
            active={tab === "TEC"}
            capabilityBlocked={blocksFeature(capabilities, "feature.tec")}
            monitorSamplesRef={monitorSamplesRef}
          />
        </div>}
        {visibleTabs.includes("Laser") && <div className={tabPanelClass("Laser")} data-tab="Laser" aria-hidden={tab !== "Laser"}>
          <MemoLaserPanel state={stateForPanel("Laser")} client={client} command={command} active={tab === "Laser"}
            capabilityBlocked={blocksFeature(capabilities, "feature.laser")} />
        </div>}
        {visibleTabs.includes("Lock") && <div className={tabPanelClass("Lock")} data-tab="Lock" aria-hidden={tab !== "Lock"}>
          <MemoLockPanel
            state={stateForPanel("Lock")}
            client={client}
            command={command}
            active={tab === "Lock"}
            capabilityBlocked={blocksFeature(capabilities, "feature.locking")}
            tzOhm={tzOhm}
            pdZeroAdcCode={pdZeroAdcCode}
            monitorSamplesRef={monitorSamplesRef}
          />
        </div>}
        {visibleTabs.includes("ADA") && <div className={tabPanelClass("ADA")} data-tab="ADA" aria-hidden={tab !== "ADA"}>
          <MemoAdaPanel
            state={stateForPanel("ADA")}
            client={client}
            command={command}
            active={tab === "ADA"}
            capabilityBlocked={blocksFeature(capabilities, "feature.ada")}
            tzOhm={tzOhm}
            tzOhmText={tzOhmText}
            setTzOhmText={setTzOhmText}
            pdZeroAdcCode={pdZeroAdcCode}
            pdZeroAdcCodeText={pdZeroAdcCodeText}
            setPdZeroAdcCodeText={setPdZeroAdcCodeText}
          />
        </div>}
        {visibleTabs.includes("PA Imaging") && <div className={tabPanelClass("PA Imaging")} data-tab="PA Imaging" aria-hidden={tab !== "PA Imaging"}>
          <MemoPaImagingPanel
            state={stateForPaImagingPanel()}
            client={client}
            command={command}
            active={tab === "PA Imaging"}
            capabilityBlocked={blocksPam(capabilities)}
            tzOhm={tzOhm}
            pdZeroAdcCode={pdZeroAdcCode}
          />
        </div>}
        <div className={tabPanelClass("Hardware")} data-tab="Hardware" aria-hidden={tab !== "Hardware"}>
          <CapabilityPanel result={capabilities} />
        </div>
        <div className={tabPanelClass("Settings")} data-tab="Settings" aria-hidden={tab !== "Settings"}>
          <MemoSettingsPanel
            state={stateForPanel("Settings")}
            client={client}
            command={command}
            active={tab === "Settings"}
          />
        </div>
        <div className={tabPanelClass("Debug")} data-tab="Debug" aria-hidden={tab !== "Debug"}>
          <MemoDebugPanel state={stateForPanel("Debug")} client={client} command={command} active={tab === "Debug"} />
        </div>
      </main>
    </div>
  );
}
