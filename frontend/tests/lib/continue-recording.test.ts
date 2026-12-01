import { describe, expect, test } from 'bun:test';
import { continueRecording, continuedLabel, partAt } from '../../src/lib/continueRecording';
import { getRecordTarget } from '../../src/lib/notesFirst';
import { beginRecordingKind } from '../../src/lib/thoughts';

// Continue recording (2026-12-01): the start is set up for the usual auto-start, thoughts stay
// thoughts, and a divider marks where each continued part starts.

function memoryStore(): Storage {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (k: string) => { map.delete(k); },
    setItem: (k: string, v: string) => { map.set(k, String(v)); },
  };
}

describe('continueRecording', () => {
  test('sets the meeting as a continued target and asks for an auto-start', async () => {
    const store = memoryStore();
    const calls: [string, unknown][] = [];
    let went = '';
    const info = await continueRecording('meeting-1', {
      store,
      navigate: (url) => { went = url; },
      invoke: async <T,>(cmd: string, args?: Record<string, unknown>) => {
        calls.push([cmd, args]);
        return { id: 'meeting-1', title: 'Pond thoughts', kind: 'thoughts', transcript_only: false } as T;
      },
    });
    expect(calls).toEqual([['api_continue_prepare', { meetingId: 'meeting-1' }]]);
    expect(info.title).toBe('Pond thoughts');
    expect(getRecordTarget(store)).toEqual({ id: 'meeting-1', title: 'Pond thoughts', continue: true, kind: 'thoughts', transcriptOnly: false });
    expect(store.getItem('autoStartRecording')).toBe('true');
    expect(beginRecordingKind(store)).toBe('thoughts');
    expect(went).toBe('/');
  });

  test('a meeting that cannot be continued sets nothing up', async () => {
    const store = memoryStore();
    const failing = continueRecording('notes-only', {
      store,
      invoke: async () => { throw new Error('Only a meeting recorded on this computer can be continued.'); },
    });
    await expect(failing).rejects.toThrow('recorded on this computer');
    expect(getRecordTarget(store)).toBeNull();
    expect(store.getItem('autoStartRecording')).toBeNull();
  });
});

describe('dividers', () => {
  const parts = [{ part: 2, offset_s: 44, started_at: '2026-12-01T14:05:00Z' }, { part: 3, offset_s: 80, started_at: '2026-12-02T09:00:00Z' }];
  test('a divider goes above the first line of each part, once', () => {
    const starts = [0.5, 40, 44, 50, 80.2, 90];
    const shown = starts.map((s, i) => partAt(parts, s, i > 0 ? starts[i - 1] : null)?.part ?? null);
    expect(shown).toEqual([null, null, 2, null, 3, null]);
    expect(partAt([], 50, 40)).toBeNull();
    expect(partAt(parts, undefined, 40)).toBeNull();
  });

  test('the label says when the part was recorded', () => {
    const now = new Date('2026-12-01T18:00:00Z');
    expect(continuedLabel('2026-12-01T14:05:00Z', now)).toMatch(/^Continued at /);
    expect(continuedLabel('2026-11-28T14:05:00Z', now)).toMatch(/^Continued \d{1,2} [A-Za-z]{3}|^Continued [A-Za-z]{3} \d{1,2}/);
    expect(continuedLabel('not a date', now)).toBe('Continued');
  });
});
