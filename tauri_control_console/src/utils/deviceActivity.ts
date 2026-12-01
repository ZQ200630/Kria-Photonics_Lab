import { invoke, isTauri } from "@tauri-apps/api/core";

export const UNCONFIRMED_SESSION_KEY = "kriaUnconfirmedBoardSession";

export const initializeActivity = (confirmedSafe: boolean): Promise<void> =>
  isTauri() ? invoke("desktop_initialize_activity", { confirmedSafe }) : Promise.resolve();

export const beginBoardConnection = (): Promise<void> =>
  isTauri() ? invoke("desktop_begin_board_connection") : Promise.resolve();

export const finishBoardConnection = (connected: boolean): Promise<void> =>
  isTauri() ? invoke("desktop_finish_board_connection", { connected }) : Promise.resolve();

export const endBoardSession = (confirmedSafe: boolean): Promise<void> =>
  isTauri() ? invoke("desktop_end_board_session", { confirmedSafe }) : Promise.resolve();
