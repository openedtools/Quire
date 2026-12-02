// The in-app updater (plan Phase U). Nothing here runs by itself: a check happens when the person
// presses "Check for updates", or at start-up once a day if they turned automatic checks on
// (off by default, spec NF-1). A check fetches one small file from this repository's latest
// release; nothing downloads before the person chooses to install.
import { check, type Update } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';

const AUTO_KEY = 'quire:auto-update-check';
const LAST_KEY = 'quire:last-update-check';
const DAY_MS = 24 * 60 * 60 * 1000;

export const readAutoCheck = (): boolean => {
  try { return localStorage.getItem(AUTO_KEY) === 'true'; } catch { return false; }
};
export const writeAutoCheck = (on: boolean): void => {
  try { localStorage.setItem(AUTO_KEY, on ? 'true' : 'false'); } catch { /* storage unavailable */ }
};

/** Automatic checks run at most once a day. */
export function dueForAutoCheck(lastCheckedMs: number | null, nowMs: number): boolean {
  return lastCheckedMs === null || !Number.isFinite(lastCheckedMs) || nowMs - lastCheckedMs >= DAY_MS || nowMs < lastCheckedMs;
}

export const lastChecked = (): number | null => {
  try {
    const v = localStorage.getItem(LAST_KEY);
    return v === null ? null : Number(v);
  } catch { return null; }
};
const markChecked = (): void => {
  try { localStorage.setItem(LAST_KEY, String(Date.now())); } catch { /* storage unavailable */ }
};

/** Asks the release for a newer version: null when this one is the latest. */
export async function checkForUpdate(): Promise<Update | null> {
  markChecked();
  return check();
}

/** Downloads, installs and restarts. On Windows the installer takes over and ends the app. */
export async function installUpdate(update: Update): Promise<void> {
  await update.downloadAndInstall();
  await relaunch();
}
