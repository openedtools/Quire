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
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';

/** Meetings being looked at now, across remounts, so one is never sent to the model twice. */
const inFlight = new Set<string>();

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
  const [stopping, setStopping] = useState(false);
  const [confirm, setConfirm] = useState<{ kind: 'remove'; topic: Topic } | { kind: 'rename'; topic: Topic; to: string } | { kind: 'again' } | null>(null);
  const seq = useRef(0);
  const findButton = useRef<HTMLButtonElement>(null);
  const focusAfter = useRef<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const stop = useRef(false);
  const filterKey = JSON.stringify(filter);

  // Only the latest request's answer is shown, so a slow or old one never replaces a newer one
  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const found = await invoke<TopicsOverview>('api_topics_overview', { filter: JSON.parse(filterKey) });
      if (mine !== seq.current) return;
      setOverview(found);
      setFailed(null);
    } catch (error) {
      if (mine === seq.current) setFailed(String(error));
    }
  }, [filterKey]);
  const latestLoad = useRef(load);
  latestLoad.current = load;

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

  // Focus goes back to the control the person used once the list has redrawn
  useEffect(() => {
    if (!focusAfter.current) return;
    const target = document.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(focusAfter.current)}"]`) ?? findButton.current;
    focusAfter.current = null;
    target?.focus();
  });

  const findTopics = async (ids: string[]) => {
    const todo = ids.filter((id) => !inFlight.has(id));
    stop.current = false;
    setStopping(false);
    setProgress({ done: 0, total: todo.length });
    let problem: string | null = null;
    for (let i = 0; i < todo.length && !stop.current; i += 1) {
      inFlight.add(todo[i]);
      try {
        await invoke('api_find_topics', { meetingId: todo[i] });
      } catch (error) {
        problem = String(error);
        break;
      } finally {
        inFlight.delete(todo[i]);
      }
      setProgress({ done: i + 1, total: todo.length });
    }
    setProgress(null);
    setStopping(false);
    if (problem) toast.error('Could not find topics', { description: problem });
    focusAfter.current = 'find';
    // The filter may have changed while the model worked: load for the filter shown now
    await latestLoad.current();
  };

  const rename = async (topic: Topic, to: string) => {
    focusAfter.current = `rename:${to}`;
    try {
      await invoke('api_rename_topic', { from: topic.topic, to });
      await load();
    } catch (error) {
      toast.error('Could not rename the topic', { description: String(error) });
    }
  };

  const askRename = (topic: Topic) => {
    const to = draft.trim();
    setEditing(null);
    if (!to || to === topic.topic) {
      focusAfter.current = `rename:${topic.topic}`;
      return;
    }
    // A change that reaches meetings outside the filter is said first
    if (topic.all_meetings > topic.meeting_ids.length) setConfirm({ kind: 'rename', topic, to });
    else void rename(topic, to);
  };

  const remove = async (topic: Topic) => {
    focusAfter.current = 'find';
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
        <div className="flex items-center gap-3" role="status" aria-live="polite">
          {progress && (
            <span className="text-sm text-ink">
              {stopping
                ? 'Stopping after this meeting…'
                : `Looking at ${Math.min(progress.done + 1, progress.total)} of ${progress.total}…`}
            </span>
          )}
          {progress ? (
            <button
              ref={findButton}
              onClick={() => {
                stop.current = true;
                setStopping(true);
              }}
              disabled={stopping}
              className="px-3 py-1.5 text-sm border border-line-strong rounded-md text-ink hover:bg-surface-hover disabled:text-ink-muted"
            >
              Stop
            </button>
          ) : (
            <>
              {waiting === 0 && overview.with_transcript.length > 0 && (
                <button onClick={() => setConfirm({ kind: 'again' })} className="text-sm text-accent-strong underline underline-offset-2">
                  Look again
                </button>
              )}
              <button
                ref={findButton}
                onClick={() => void findTopics(overview.not_looked_at)}
                disabled={waiting === 0}
                className="px-3 py-1.5 text-sm rounded-md bg-accent-strong text-on-accent hover:bg-accent-strong-hover disabled:bg-disabled inline-flex items-center gap-1.5"
              >
                <Sparkles className="w-4 h-4" aria-hidden="true" />
                Find topics
              </button>
            </>
          )}
        </div>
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
                          if (e.key === 'Enter') {
                            // The same key press must not also press the dialog's first button
                            e.preventDefault();
                            askRename(t);
                          }
                          if (e.key === 'Escape') {
                            setEditing(null);
                            focusAfter.current = `rename:${t.topic}`;
                          }
                        }}
                        aria-label={`New name for ${t.topic}`}
                        className="flex-1 px-2 py-1 text-sm border border-line-strong rounded-md bg-paper text-ink"
                      />
                      <button onClick={() => askRename(t)} aria-label="Save the new name" className="p-1.5 rounded-md text-ink-muted hover:text-accent-strong hover:bg-accent-tint">
                        <Check className="w-4 h-4" />
                      </button>
                      <button
                        onClick={() => {
                          setEditing(null);
                          focusAfter.current = `rename:${t.topic}`;
                        }}
                        aria-label="Cancel renaming" className="p-1.5 rounded-md text-ink-muted hover:bg-surface-hover">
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
                        data-focus-key={`rename:${t.topic}`}
                        title="Rename, or merge into another topic by giving it that name"
                        className="p-1.5 rounded-md text-ink-muted hover:text-accent-strong hover:bg-accent-tint"
                      >
                        <Pencil className="w-4 h-4" />
                      </button>
                      <button onClick={() => setConfirm({ kind: 'remove', topic: t })} aria-label={`Remove ${t.topic}`} className="p-1.5 rounded-md text-ink-muted hover:text-danger hover:bg-danger-tint">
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

      {confirm?.kind === 'remove' && (
        <ConfirmDialog
          title="Remove topic"
          body={`Remove "${confirm.topic.topic}" from ${plural(confirm.topic.all_meetings, 'meeting')}${confirm.topic.all_meetings > confirm.topic.meeting_ids.length ? `, including ${plural(confirm.topic.all_meetings - confirm.topic.meeting_ids.length, 'meeting')} outside these filters` : ''}? Finding topics again will not bring it back to them.`}
          confirmLabel="Remove"
          destructive
          onConfirm={() => {
            const topic = confirm.topic;
            setConfirm(null);
            void remove(topic);
          }}
          onClose={() => setConfirm(null)}
        />
      )}
      {confirm?.kind === 'rename' && (
        <ConfirmDialog
          title="Rename topic"
          body={`Rename "${confirm.topic.topic}" to "${confirm.to}" in all ${plural(confirm.topic.all_meetings, 'meeting')}, including ${plural(confirm.topic.all_meetings - confirm.topic.meeting_ids.length, 'meeting')} outside these filters? If "${confirm.to}" is already a topic, the two become one.`}
          confirmLabel="Rename"
          onConfirm={() => {
            const { topic, to } = confirm;
            setConfirm(null);
            void rename(topic, to);
          }}
          onClose={() => setConfirm(null)}
        />
      )}
      {confirm?.kind === 'again' && (
        <ConfirmDialog
          title="Look again"
          body={`Ask the summary model again for the topics of ${plural(overview.with_transcript.length, 'meeting')} here? Topics you renamed stay, and topics you removed do not come back. With a cloud model, each transcript is sent to that provider again.`}
          confirmLabel="Look again"
          onConfirm={() => {
            setConfirm(null);
            void findTopics(overview.with_transcript);
          }}
          onClose={() => setConfirm(null)}
        />
      )}
    </div>
  );
}
