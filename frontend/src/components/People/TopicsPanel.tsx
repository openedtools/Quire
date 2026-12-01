'use client';

// Topics on the people map (plan Phase G, G5, PG4): what the meetings in the filter are about, with
// the people in them. Topics are found only when the person presses "Find topics", one meeting at a
// time with the summary model chosen in Settings, and can be renamed (merging into an existing
// topic) or removed. Stored on this computer.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { Check, Pencil, Sparkles, Trash2, X } from 'lucide-react';
import type { MapFilter, Topic, TopicsOverview } from '@/types';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function formatDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function TopicsPanel({
  filter,
  onOpenPerson,
  onOpenMeeting,
}: {
  filter: MapFilter;
  onOpenPerson: (id: string) => void;
  onOpenMeeting: (id: string, title: string) => void;
}) {
  const [overview, setOverview] = useState<TopicsOverview | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const stop = useRef(false);
  const filterKey = JSON.stringify(filter);

  const load = useCallback(async () => {
    try {
      setOverview(await invoke<TopicsOverview>('api_topics_overview', { filter: JSON.parse(filterKey) }));
      setFailed(null);
    } catch (error) {
      setFailed(String(error));
    }
  }, [filterKey]);

  useEffect(() => {
    void load();
  }, [load]);

  // Stop when the panel goes away
  useEffect(
    () => () => {
      stop.current = true;
    },
    [],
  );

  const findTopics = async () => {
    if (!overview) return;
    const todo = overview.not_looked_at;
    stop.current = false;
    setProgress({ done: 0, total: todo.length });
    let problem: string | null = null;
    for (let i = 0; i < todo.length && !stop.current; i += 1) {
      try {
        await invoke('api_find_topics', { meetingId: todo[i] });
      } catch (error) {
        problem = String(error);
        break;
      }
      setProgress({ done: i + 1, total: todo.length });
    }
    setProgress(null);
    if (problem) toast.error('Could not find topics', { description: problem });
    await load();
  };

  const rename = async (topic: Topic) => {
    const to = draft.trim();
    setEditing(null);
    if (!to || to === topic.topic) return;
    try {
      await invoke('api_rename_topic', { from: topic.topic, to });
      await load();
    } catch (error) {
      toast.error('Could not rename the topic', { description: String(error) });
    }
  };

  const remove = async (topic: Topic) => {
    try {
      await invoke('api_remove_topic', { topic: topic.topic });
      await load();
    } catch (error) {
      toast.error('Could not remove the topic', { description: String(error) });
    }
  };

  if (failed) return <p className="text-sm text-danger">{failed}</p>;
  if (!overview) return <p className="text-sm text-ink-muted">Loading topics…</p>;
  const meeting = (id: string) => overview.meetings.find((m) => m.id === id);
  const waiting = overview.not_looked_at.length;

  return (
    <div className="space-y-3" data-testid="topics-panel">
      <div className="bg-paper border border-line rounded-lg p-4 flex flex-wrap items-center gap-3">
        <div className="flex-1 min-w-[16rem] text-sm">
          <p className="text-ink">
            {waiting === 0
              ? 'Every meeting here with a transcript has been looked at for topics.'
              : `${plural(waiting, 'meeting')} here ${waiting === 1 ? 'has' : 'have'} not been looked at for topics yet.`}
          </p>
          <p className="text-xs text-ink-muted mt-0.5">
            Topics are found by the summary model chosen in Settings, one meeting at a time, only when you press Find topics. With a cloud model, each
            meeting&apos;s transcript is sent to that provider, as for a summary.
          </p>
        </div>
        {progress ? (
          <div className="flex items-center gap-3" role="status">
            <span className="text-sm text-ink">
              Looking at {progress.done + 1 > progress.total ? progress.total : progress.done + 1} of {progress.total}…
            </span>
            <button onClick={() => (stop.current = true)} className="px-3 py-1.5 text-sm border border-line-strong rounded-md text-ink hover:bg-surface-hover">
              Stop
            </button>
          </div>
        ) : (
          <button
            onClick={() => void findTopics()}
            disabled={waiting === 0}
            className="px-3 py-1.5 text-sm rounded-md bg-accent-strong text-on-accent hover:bg-accent-strong-hover disabled:bg-disabled inline-flex items-center gap-1.5"
          >
            <Sparkles className="w-4 h-4" aria-hidden="true" />
            Find topics
          </button>
        )}
      </div>

      {overview.topics.length === 0 ? (
        <p className="text-sm text-ink-muted">No topics yet in these meetings.</p>
      ) : (
        <ul className="bg-paper border border-line rounded-lg" aria-label="Topics, most meetings first">
          {overview.topics.map((t) => {
            const expanded = open === t.topic;
            return (
              <li key={t.topic} className="border-t border-line first:border-t-0 px-4 py-3">
                <div className="flex items-center gap-2">
                  {editing === t.topic ? (
                    <>
                      <input
                        autoFocus
                        value={draft}
                        maxLength={60}
                        onChange={(e) => setDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void rename(t);
                          if (e.key === 'Escape') setEditing(null);
                        }}
                        aria-label={`New name for ${t.topic}`}
                        className="flex-1 px-2 py-1 text-sm border border-line-strong rounded-md bg-paper text-ink"
                      />
                      <button onClick={() => void rename(t)} aria-label="Save the new name" className="p-1.5 rounded-md text-ink-muted hover:text-accent-strong hover:bg-accent-tint">
                        <Check className="w-4 h-4" />
                      </button>
                      <button onClick={() => setEditing(null)} aria-label="Cancel renaming" className="p-1.5 rounded-md text-ink-muted hover:bg-surface-hover">
                        <X className="w-4 h-4" />
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        onClick={() => setOpen(expanded ? null : t.topic)}
                        aria-expanded={expanded}
                        className="flex-1 min-w-0 text-left text-sm font-medium text-ink hover:text-accent-strong"
                      >
                        {t.topic}
                        <span className="ml-2 text-xs font-normal text-ink-muted">{plural(t.meeting_ids.length, 'meeting')}</span>
                      </button>
                      <button
                        onClick={() => {
                          setDraft(t.topic);
                          setEditing(t.topic);
                        }}
                        aria-label={`Rename ${t.topic}`}
                        title="Rename, or merge into another topic by giving it that name"
                        className="p-1.5 rounded-md text-ink-muted hover:text-accent-strong hover:bg-accent-tint"
                      >
                        <Pencil className="w-4 h-4" />
                      </button>
                      <button onClick={() => void remove(t)} aria-label={`Remove ${t.topic}`} className="p-1.5 rounded-md text-ink-muted hover:text-danger hover:bg-danger-tint">
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </>
                  )}
                </div>
                {t.people.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {t.people.slice(0, 8).map((p) => (
                      <button
                        key={p.id}
                        onClick={() => onOpenPerson(p.id)}
                        className="px-2 py-0.5 text-xs rounded-full bg-surface text-ink hover:bg-accent-tint hover:text-accent-strong"
                        aria-label={`${p.name}, in ${plural(p.meetings, 'meeting')} on ${t.topic}`}
                      >
                        {p.name} · {p.meetings}
                      </button>
                    ))}
                  </div>
                )}
                {expanded && (
                  <ul className="mt-2">
                    {t.meeting_ids.map((id) => {
                      const m = meeting(id);
                      if (!m) return null;
                      return (
                        <li key={id}>
                          <button onClick={() => onOpenMeeting(m.id, m.title)} className="w-full text-left py-1.5 flex items-baseline gap-3 hover:text-accent-strong">
                            <span className="flex-1 min-w-0 truncate text-sm text-ink">{m.title}</span>
                            <span className="text-xs text-ink-muted">{formatDate(m.created_at)}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
