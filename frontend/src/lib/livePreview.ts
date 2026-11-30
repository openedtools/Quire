/**
 * Live words as they are spoken (plan PP6). While someone talks, the engine sends a preview of
 * the open line about once a second; the final line replaces it. Previews are only shown, never
 * saved, copied or sent to Ask or the summary.
 */
import { useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';

export interface LivePreview {
  text: string;
  /** Seconds from the start of the recording */
  audio_start_time: number;
  /** Which open line this is; a lower one is out of date */
  generation: number;
}

export type PreviewEvent =
  | { kind: 'preview'; preview: LivePreview }
  | { kind: 'final' }
  | { kind: 'stop' };

export function nextPreview(current: LivePreview | null, event: PreviewEvent): LivePreview | null {
  switch (event.kind) {
    case 'final':
    case 'stop':
      return null;
    case 'preview': {
      if (!event.preview.text.trim()) return current;
      if (current && event.preview.generation < current.generation) return current;
      return event.preview;
    }
  }
}

/** The preview to show at the end of the live transcript, or null. */
export function useLivePreview(isRecording: boolean): LivePreview | null {
  const [preview, setPreview] = useState<LivePreview | null>(null);

  useEffect(() => {
    if (!isRecording) {
      setPreview((p) => nextPreview(p, { kind: 'stop' }));
      return;
    }
    let cancelled = false;
    const offs: Array<() => void> = [];
    const keep = (off: () => void) => (cancelled ? off() : offs.push(off));
    listen<LivePreview>('transcript-preview', (e) => setPreview((p) => nextPreview(p, { kind: 'preview', preview: e.payload })))
      .then(keep)
      .catch(() => {});
    listen('transcript-update', () => setPreview((p) => nextPreview(p, { kind: 'final' })))
      .then(keep)
      .catch(() => {});
    // A line closed with no text (a cough, a filtered line): its preview goes too
    listen('transcript-preview-clear', () => setPreview((p) => nextPreview(p, { kind: 'final' })))
      .then(keep)
      .catch(() => {});
    return () => {
      cancelled = true;
      offs.forEach((off) => off());
    };
  }, [isRecording]);

  return preview;
}
