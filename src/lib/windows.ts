// Which window this page is. Kladde can have several (a tab moved out into its own window), each with its own
// page, tabs and session file; the first one is "main" and the only one that quits Kladde, checks for updates
// and makes the start-up offers. See docs/architecture.md, "Windows".
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

export const MAIN_WINDOW = "main";

/** This window: for events that are meant for it alone (a global `listen` would also hear the other windows'). */
export const thisWindow = getCurrentWebviewWindow();

export const windowLabel = thisWindow.label;

export const isMainWindow = windowLabel === MAIN_WINDOW;
