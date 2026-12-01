'use client';

// The person page's links (plan Phase G, PG2): who they meet with most, what they committed to in
// action items, and the meetings they were talked about in but not in. Computed on this computer
// from meetings already here; nothing is sent anywhere.

import React, { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { CheckSquare, Hash, MessageSquareQuote, Users } from 'lucide-react';
import type { PersonLinks } from '@/types';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function formatDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function formatClock(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return '';
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

const SHOWN = 8;

export function PersonLinksSections({
  personId,
  name,
  onOpenPerson,
  onOpenMeeting,
}: {
  personId: string;
  name: string;
  onOpenPerson: (id: string) => void;
  onOpenMeeting: (meetingId: string, title: string) => void;
}) {
  const [links, setLinks] = useState<PersonLinks | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [allCommitments, setAllCommitments] = useState(false);
  const [allMentions, setAllMentions] = useState(false);
  const [topics, setTopics] = useState<[string, number][]>([]);

  useEffect(() => {
    let cancelled = false;
    invoke<[string, number][]>('api_person_topics', { personId })
      .then((found) => !cancelled && setTopics(found))
      .catch(() => !cancelled && setTopics([]));
    return () => {
      cancelled = true;
    };
  }, [personId]);

  useEffect(() => {
    let cancelled = false;
    setLinks(null);
    invoke<PersonLinks>('api_person_links', { personId })
      .then((found) => !cancelled && setLinks(found))
      .catch((error) => !cancelled && setFailed(String(error)));
    return () => {
      cancelled = true;
    };
    // A rename changes which lines name them, so the links are found again
  }, [personId, name]);

  if (failed) return <p className="text-sm text-danger">{failed}</p>;
  if (!links) return <p className="text-sm text-ink-muted">Finding links…</p>;

  const commitments = allCommitments ? links.committed_to : links.committed_to.slice(0, SHOWN);
  const mentions = allMentions ? links.mentioned_in : links.mentioned_in.slice(0, SHOWN);

  return (
    <>
      <section className="bg-paper border border-line rounded-lg" aria-labelledby="meets-with-heading">
        <h3 id="meets-with-heading" className="text-sm font-semibold text-ink px-4 pt-4 pb-2 flex items-center gap-2">
          <Users className="w-4 h-4 text-ink-muted" aria-hidden="true" />
          Meets most with
        </h3>
        {links.meets_with.length === 0 ? (
          <p className="px-4 pb-4 text-sm text-ink-muted">No one else is named in {name}&apos;s meetings yet.</p>
        ) : (
          <ul data-testid="meets-with">
            {links.meets_with.slice(0, 12).map((m) => (
              <li key={m.person_id}>
                <button
                  onClick={() => onOpenPerson(m.person_id)}
                  className="w-full text-left px-4 py-2.5 hover:bg-surface-hover border-t border-line flex items-baseline gap-3"
                >
                  <span className="flex-1 min-w-0 truncate text-sm font-medium text-ink">{m.name}</span>
                  <span className="text-xs text-ink-muted flex-shrink-0">
                    {plural(m.meetings, 'meeting')} together · last {formatDate(m.last_met)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {topics.length > 0 && (
        <section className="bg-paper border border-line rounded-lg p-4" aria-labelledby="talks-about-heading">
          <h3 id="talks-about-heading" className="text-sm font-semibold text-ink mb-2 flex items-center gap-2">
            <Hash className="w-4 h-4 text-ink-muted" aria-hidden="true" />
            Talks about
          </h3>
          <ul className="flex flex-wrap gap-1.5" data-testid="talks-about">
            {topics.map(([topic, n]) => (
              <li key={topic} className="px-2 py-0.5 text-xs rounded-full bg-surface text-ink">
                {topic} · {n}
              </li>
            ))}
          </ul>
          <p className="text-xs text-ink-muted mt-2">Topics of the meetings {name} was in, from People, Map, Topics.</p>
        </section>
      )}

      <section className="bg-paper border border-line rounded-lg" aria-labelledby="committed-heading">
        <h3 id="committed-heading" className="text-sm font-semibold text-ink px-4 pt-4 pb-1 flex items-center gap-2">
          <CheckSquare className="w-4 h-4 text-ink-muted" aria-hidden="true" />
          Committed to
        </h3>
        <p className="px-4 pb-2 text-xs text-ink-muted">From the action items in meeting summaries that name {name} as the owner.</p>
        {links.committed_to.length === 0 ? (
          <p className="px-4 pb-4 text-sm text-ink-muted">No action items name {name} yet.</p>
        ) : (
          <ul data-testid="committed-to">
            {commitments.map((c, i) => (
              <li key={`${c.meeting_id}-${i}`}>
                <button
                  onClick={() => onOpenMeeting(c.meeting_id, c.meeting_title)}
                  className="w-full text-left px-4 py-2.5 hover:bg-surface-hover border-t border-line"
                >
                  <div className="text-sm text-ink">{c.task}</div>
                  <div className="text-xs text-ink-muted mt-0.5">
                    {c.due ? `Due ${c.due} · ` : ''}
                    {c.meeting_title} · {formatDate(c.meeting_created_at)}
                    {c.time ? ` · [${c.time}]` : ''}
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}
        {links.committed_to.length > SHOWN && (
          <button onClick={() => setAllCommitments((v) => !v)} className="px-4 py-2 text-xs text-accent-strong underline underline-offset-2">
            {allCommitments ? 'Show fewer' : `Show all ${links.committed_to.length}`}
          </button>
        )}
      </section>

      <section className="bg-paper border border-line rounded-lg" aria-labelledby="mentioned-heading">
        <h3 id="mentioned-heading" className="text-sm font-semibold text-ink px-4 pt-4 pb-1 flex items-center gap-2">
          <MessageSquareQuote className="w-4 h-4 text-ink-muted" aria-hidden="true" />
          Mentioned in
        </h3>
        <p className="px-4 pb-2 text-xs text-ink-muted">Meetings where someone named {name} while {name} was not there.</p>
        {links.mentioned_in.length === 0 ? (
          <p className="px-4 pb-4 text-sm text-ink-muted">Not mentioned in other meetings.</p>
        ) : (
          <ul data-testid="mentioned-in">
            {mentions.map((m) => (
              <li key={m.transcript_id}>
                <button
                  onClick={() => onOpenMeeting(m.meeting_id, m.meeting_title)}
                  className="w-full text-left px-4 py-2.5 hover:bg-surface-hover border-t border-line"
                >
                  <div className="text-xs text-ink-muted mb-0.5">
                    {m.meeting_title} · {formatDate(m.meeting_created_at)}
                    {m.audio_start_time != null && ` · [${formatClock(m.audio_start_time)}]`}
                    {m.speaker_name ? ` · ${m.speaker_name}` : ''}
                  </div>
                  <div className="text-sm text-ink">{m.text}</div>
                </button>
              </li>
            ))}
          </ul>
        )}
        {links.mentioned_in.length > SHOWN && (
          <button onClick={() => setAllMentions((v) => !v)} className="px-4 py-2 text-xs text-accent-strong underline underline-offset-2">
            {allMentions ? 'Show fewer' : `Show all ${links.mentioned_in.length}`}
          </button>
        )}
        {links.lines_capped && (
          <p className="px-4 pb-3 text-xs text-ink-muted">Only the most recent part of a very long history was searched for mentions.</p>
        )}
        {links.ambiguous_mentions > 0 && (
          <p className="px-4 pb-3 text-xs text-ink-muted" data-testid="ambiguous-mentions">
            {plural(links.ambiguous_mentions, 'other mention')} used a name {name} shares with someone else, so they are not counted.
          </p>
        )}
      </section>
    </>
  );
}
