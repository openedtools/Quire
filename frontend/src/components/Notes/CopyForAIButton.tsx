'use client';

import { useEffect, useState } from 'react';
import { Check, ClipboardCopy } from 'lucide-react';
import { toast } from 'sonner';
import { invoke } from '@tauri-apps/api/core';
import { buildCopyForAI, type CopyForAIInput, type CopyLine } from '@/lib/copyForAI';
import { readCopyOptions } from '@/lib/copyOptions';
import { loadMeetingNotes } from '@/lib/userNotes';
import { fetchSpeakerNames } from '@/lib/speakers';
import type { MeetingPart } from '@/lib/continueRecording';
import type { Transcript } from '@/types';

/**
 * "Copy notes + transcript" (plan PP4): copies a summary prompt, the notes and the transcript as
 * one block to paste into any AI chat. `gather` is read on click, so the copy is always current.
 */
export function CopyForAIButton({ gather }: { gather: () => Promise<CopyForAIInput> }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);

  const copy = async () => {
    try {
      const input = await gather();
      if (!input.lines.length && !input.notes?.trim()) {
        toast.info('There are no notes or transcript to copy yet');
        return;
      }
      const text = buildCopyForAI(input, readCopyOptions());
      await navigator.clipboard.writeText(text);
      setCopied(true);
      const words = text.split(/\s+/).filter(Boolean).length;
      toast.success(`Copied with a summary prompt (${words.toLocaleString()} words). Paste it into any AI chat.`);
    } catch {
      toast.error('The notes and transcript could not be copied');
    }
  };

  return (
    <button
      type="button"
      onClick={copy}
      aria-label={copied ? 'Notes and transcript copied' : 'Copy notes and transcript for another AI'}
      title="Copy your notes and the transcript with a prompt to summarise them, for pasting into another AI"
      className="inline-flex min-h-6 items-center gap-1 whitespace-nowrap text-xs text-ink hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {copied ? <Check className="h-3 w-3" aria-hidden="true" /> : <ClipboardCopy className="h-3 w-3" aria-hidden="true" />}
      {copied ? 'Copied' : 'Copy notes + transcript'}
    </button>
  );
}

/** Everything for a saved meeting, straight from the database (not the paged view). */
export async function gatherSavedMeeting(meetingId: string, title: string, createdAt: string): Promise<CopyForAIInput> {
  const first = await invoke<{ total_count: number }>('api_get_meeting_transcripts', { meetingId, limit: 1, offset: 0 });
  const all = first.total_count
    ? await invoke<{ transcripts: Transcript[] }>('api_get_meeting_transcripts', { meetingId, limit: first.total_count, offset: 0 })
    : { transcripts: [] };
  const [notes, speakerNames, parts] = await Promise.all([
    loadMeetingNotes(meetingId).catch(() => null),
    fetchSpeakerNames(meetingId),
    invoke<MeetingPart[]>('api_meeting_parts', { meetingId }).catch(() => [] as MeetingPart[]),
  ]);
  const lines: CopyLine[] = all.transcripts.map((t) => ({ start: t.audio_start_time, end: t.audio_end_time, speaker: t.speaker, text: t.text }));
  return { title, date: new Date(createdAt), notes: notes?.body_markdown, lines, speakerNames, breaks: (parts ?? []).filter((p) => p.offset_s > 0).map((p) => p.offset_s) };
}
