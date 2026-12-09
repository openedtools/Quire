import { beforeEach, describe, expect, mock, test } from 'bun:test';

// A recording can start (from the tray) while an update downloads. Installing restarts Quire,
// so it checks again after the download and keeps the download for a later try.
const restarts: number[] = [];
mock.module('@tauri-apps/plugin-process', () => ({ relaunch: async () => { restarts.push(1); } }));
mock.module('@tauri-apps/plugin-updater', () => ({ check: async () => null }));
mock.module('@tauri-apps/api/core', () => ({ invoke: async () => false }));

const { installUpdate, RECORDING_BLOCKS_INSTALL } = await import('../../src/lib/updater');

function fakeUpdate() {
  const log: string[] = [];
  return { log, update: { download: async () => { log.push('download'); }, install: async () => { log.push('install'); } } };
}
const answers = (...values: boolean[]) => async () => values.shift() ?? false;

beforeEach(() => { restarts.length = 0; });

describe('installUpdate', () => {
  test('no recording: downloads, installs, restarts', async () => {
    const { log, update } = fakeUpdate();
    await installUpdate(update as never, answers(false, false));
    expect(log).toEqual(['download', 'install']);
    expect(restarts.length).toBe(1);
  });

  test('a recording at the start: nothing downloads', async () => {
    const { log, update } = fakeUpdate();
    await expect(installUpdate(update as never, answers(true))).rejects.toThrow(RECORDING_BLOCKS_INSTALL);
    expect(log).toEqual([]);
  });

  test('a recording that starts during the download: not installed, and the download is kept', async () => {
    const { log, update } = fakeUpdate();
    await expect(installUpdate(update as never, answers(false, true))).rejects.toThrow(RECORDING_BLOCKS_INSTALL);
    expect(log).toEqual(['download']);
    expect(restarts.length).toBe(0);
    await installUpdate(update as never, answers(false, false));
    expect(log).toEqual(['download', 'install']);
    expect(restarts.length).toBe(1);
  });
});
