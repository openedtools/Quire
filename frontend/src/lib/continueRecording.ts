/**
 * Continue recording (the owner's request, 2026-12-01): a new part recorded onto a finished
 * meeting. The meeting is set as the next recording's target, marked as a continuation, and the
 * recording starts through the usual auto-start, as a notes-first meeting does. Thoughts stay
 * thoughts (no consent reminder); a transcript-only meeting continues transcript only (the backend
 * sets that up in api_continue_prepare). The save then adds the part to the meeting.
 */
import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import { setRecordTarget, type RecordTarget } from './notesFirst';
import { requestThoughts, THOUGHTS } from './thoughts';

export interface ContinueInfo {
  id: string;
  title: string;
  kind: string | null;
  transcript_only: boolean;
}

export interface MeetingPart {
  part: number;
  offset_s: number;
  started_at: string;
}

type Invoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

/** Gets the next recording ready to continue `meetingId`, and asks the home page to start it. */
export async function continueRecording(
  meetingId: string,
  deps: { invoke?: Invoke; store?: Storage; navigate?: (url: string) => void } = {},
): Promise<ContinueInfo> {
  const invoke = deps.invoke ?? (tauriInvoke as Invoke);
  const store = deps.store ?? window.sessionStorage;
  const info = await invoke<ContinueInfo>('api_continue_prepare', { meetingId });
  const target: RecordTarget = { id: info.id, title: info.title, continue: true, kind: info.kind, transcriptOnly: info.transcript_only };
  setRecordTarget(target, store);
  if (info.kind === THOUGHTS) requestThoughts(store);
  store.setItem('autoStartRecording', 'true');
  deps.navigate?.('/');
  return info;
}

/** Where each continued part starts, for the dividers in the transcript. */
export function partAt(parts: MeetingPart[], start: number | null | undefined, previous: number | null | undefined): MeetingPart | null {
  if (start == null) return null;
  return parts.find((p) => start >= p.offset_s - 0.001 && (previous == null || previous < p.offset_s - 0.001)) ?? null;
}

/** "Continued 1 Dec, 14:05" */
export function continuedLabel(startedAt: string, now: Date = new Date()): string {
  const d = new Date(startedAt);
  if (Number.isNaN(d.getTime())) return 'Continued';
  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const sameDay = d.toDateString() === now.toDateString();
  const day = d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
  return sameDay ? `Continued at ${time}` : `Continued ${day}, ${time}`;
}
