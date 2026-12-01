'use client';

// The people map (plan Phase G, PG1, PG3): people as dots, a solid line between two people for the
// meetings they were both in (thicker for more), a dashed line when one mentioned the other, who
// was not there. Filters for dates, a folder and a minimum of shared meetings, "Hide me", and a
// table of the same links for the keyboard and screen readers. Laid out once with d3-force (no
// animation) and drawn from the design tokens. Computed on this computer; nothing is sent.

import React, { useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { forceCenter, forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type SimulationNodeDatum } from 'd3-force';
import { Network, Table } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useSidebar } from '@/components/Sidebar/SidebarProvider';
import type { MapLink, PeopleMap } from '@/types';

const W = 760;
const H = 520;
const plural = (n: number, word: string) => `${n} ${n === 1 ? word : word === 'person' ? 'people' : `${word}s`}`;

function formatDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

interface Node extends SimulationNodeDatum {
  id: string;
  name: string;
  meetings: number;
}

const radius = (meetings: number) => 6 + Math.min(14, Math.sqrt(meetings) * 3);
const linkKey = (l: MapLink) => `${l.kind}:${l.a}:${l.b}`;

/** Positions for the people, the same every time for the same map (no random start, no animation). */
function layout(people: Node[], links: MapLink[]): Map<string, { x: number; y: number }> {
  const nodes = people.map((p, i) => {
    const angle = (2 * Math.PI * i) / Math.max(1, people.length);
    return { ...p, x: W / 2 + Math.cos(angle) * 180, y: H / 2 + Math.sin(angle) * 140 };
  });
  const edges = links.map((l) => ({ source: l.a, target: l.b, strength: l.kind === 'met' ? Math.min(1, 0.3 + l.meeting_ids.length * 0.15) : 0.1 }));
  const sim = forceSimulation(nodes)
    .force('link', forceLink<Node, { source: string; target: string; strength: number }>(edges).id((d) => d.id).distance(110).strength((e) => e.strength))
    .force('charge', forceManyBody().strength(-260))
    .force('collide', forceCollide<Node>().radius((d) => radius(d.meetings) + 28))
    .force('x', forceX(W / 2).strength(0.05))
    .force('y', forceY(H / 2).strength(0.07))
    .force('center', forceCenter(W / 2, H / 2))
    .stop();
  for (let i = 0; i < 300; i += 1) sim.tick();
  // Fit the drawing to the box: a small map is spread out (up to 2.5 times), a large one shrunk
  const xs = nodes.map((n) => n.x ?? W / 2);
  const ys = nodes.map((n) => n.y ?? H / 2);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const padX = 90;
  const padTop = 40;
  const padBottom = 50;
  const scale = Math.min(2.5, (W - 2 * padX) / Math.max(1, maxX - minX), (H - padTop - padBottom) / Math.max(1, maxY - minY));
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const midY = padTop + (H - padTop - padBottom) / 2;
  return new Map(nodes.map((n) => [n.id, { x: W / 2 + ((n.x ?? cx) - cx) * scale, y: midY + ((n.y ?? cy) - cy) * scale }]));
}

export function PeopleMapView({ onOpenPerson, onOpenMeeting }: { onOpenPerson: (id: string) => void; onOpenMeeting: (id: string, title: string) => void }) {
  const { folders } = useSidebar();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [folderId, setFolderId] = useState('');
  const [minShared, setMinShared] = useState(1);
  const [mentions, setMentions] = useState(true);
  const [hideMe, setHideMe] = useState(true);
  const [view, setView] = useState<'map' | 'table'>('map');
  const [map, setMap] = useState<PeopleMap | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    invoke<PeopleMap>('api_people_map', {
      filter: { from: from || null, to: to || null, folder_id: folderId || null, min_shared: minShared, include_mentions: mentions },
    })
      .then((found) => {
        if (cancelled) return;
        setMap(found);
        setFailed(null);
      })
      .catch((error) => !cancelled && setFailed(String(error)));
    return () => {
      cancelled = true;
    };
  }, [from, to, folderId, minShared, mentions]);

  const me = map?.people.find((p) => p.is_me);
  const { people, links } = useMemo(() => {
    if (!map) return { people: [], links: [] as MapLink[] };
    const hidden = hideMe && me ? me.id : null;
    const links = map.links.filter((l) => l.a !== hidden && l.b !== hidden);
    const linked = new Set(links.flatMap((l) => [l.a, l.b]));
    const people = map.people.filter((p) => p.id !== hidden && linked.has(p.id));
    return { people, links };
  }, [map, hideMe, me]);

  const positions = useMemo(() => layout(people.map((p) => ({ id: p.id, name: p.name, meetings: p.meetings })), links), [people, links]);
  const name = (id: string) => map?.people.find((p) => p.id === id)?.name ?? '';
  const meeting = (id: string) => map?.meetings.find((m) => m.id === id);
  const describe = (l: MapLink) =>
    l.kind === 'met'
      ? `${name(l.a)} and ${name(l.b)}: ${plural(l.meeting_ids.length, 'meeting')} together`
      : `${name(l.a)} and ${name(l.b)}: one mentioned the other in ${plural(l.meeting_ids.length, 'meeting')}`;
  const chosen = links.find((l) => linkKey(l) === selected) ?? null;

  const sortedLinks = useMemo(
    () => [...links].sort((a, b) => b.meeting_ids.length - a.meeting_ids.length || (a.kind === b.kind ? 0 : a.kind === 'met' ? -1 : 1)),
    [links],
  );

  return (
    <div className="max-w-5xl mx-auto p-6 space-y-4" data-testid="people-map">
      <div>
        <h2 className="text-2xl font-semibold text-ink flex items-center gap-2">
          <Network className="w-5 h-5 text-ink-muted" aria-hidden="true" />
          People map
        </h2>
        <p className="text-sm text-ink-muted mt-1">Who meets with whom, made from your meetings on this computer. Nothing is sent anywhere.</p>
      </div>

      <div className="flex flex-wrap items-end gap-3 text-sm" role="group" aria-label="Filters">
        <label className="flex flex-col gap-1 text-xs text-ink-muted">
          From
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="px-2 py-1.5 text-sm text-ink bg-paper border border-line-strong rounded-md" />
        </label>
        <label className="flex flex-col gap-1 text-xs text-ink-muted">
          To
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="px-2 py-1.5 text-sm text-ink bg-paper border border-line-strong rounded-md" />
        </label>
        <label className="flex flex-col gap-1 text-xs text-ink-muted">
          Folder
          <select value={folderId} onChange={(e) => setFolderId(e.target.value)} className="px-2 py-1.5 text-sm text-ink bg-paper border border-line-strong rounded-md">
            <option value="">All meetings</option>
            {folders.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-ink-muted">
          Together at least
          <select value={minShared} onChange={(e) => setMinShared(Number(e.target.value))} className="px-2 py-1.5 text-sm text-ink bg-paper border border-line-strong rounded-md">
            {[1, 2, 3, 5, 10].map((n) => (
              <option key={n} value={n}>
                {plural(n, 'meeting')}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 text-sm text-ink py-1.5">
          <input type="checkbox" checked={mentions} onChange={(e) => setMentions(e.target.checked)} className="accent-accent-strong" />
          Show mentions
        </label>
        <label className="flex items-center gap-2 text-sm text-ink py-1.5" title={me ? undefined : 'Mark yourself with "This is me" on your person page'}>
          <input type="checkbox" checked={hideMe && !!me} onChange={(e) => setHideMe(e.target.checked)} disabled={!me} className="accent-accent-strong" />
          Hide me{me ? ` (${me.name})` : ''}
        </label>
        <div className="ml-auto flex rounded-md border border-line-strong overflow-hidden" role="group" aria-label="View">
          {(['map', 'table'] as const).map((v) => (
            <button
              key={v}
              onClick={() => setView(v)}
              aria-pressed={view === v}
              className={cn('px-3 py-1.5 text-sm inline-flex items-center gap-1', view === v ? 'bg-accent-tint text-accent-strong' : 'text-ink-muted hover:bg-surface-hover')}
            >
              {v === 'map' ? <Network className="w-4 h-4" aria-hidden="true" /> : <Table className="w-4 h-4" aria-hidden="true" />}
              {v === 'map' ? 'Map' : 'Table'}
            </button>
          ))}
        </div>
      </div>

      {failed && <p className="text-sm text-danger">{failed}</p>}
      {map && (
        <p className="text-sm text-ink-muted" data-testid="map-coverage">
          {plural(people.length, 'person')} and {plural(links.length, 'link')} from {plural(map.meetings_in_range, 'meeting')}.
          {map.meetings_without_names > 0 && ` ${plural(map.meetings_without_names, 'meeting')} ${map.meetings_without_names === 1 ? 'has' : 'have'} no named speakers, so ${map.meetings_without_names === 1 ? 'it adds' : 'they add'} no one: name the speakers in a meeting to bring it in.`}
          {mentions && map.ambiguous_mentions > 0 && ` ${plural(map.ambiguous_mentions, 'mention')} used a name two people share and ${map.ambiguous_mentions === 1 ? 'is' : 'are'} not drawn.`}
        </p>
      )}

      {map && links.length === 0 && (
        <p className="text-sm text-ink bg-paper border border-line rounded-lg p-4">
          No links to show. Name the speakers in a few meetings (click a speaker label in the transcript), or loosen the filters.
        </p>
      )}

      {map && links.length > 0 && view === 'map' && (
        <div className="bg-paper border border-line rounded-lg">
          <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="group" aria-label="People map. Tab to a person or a line; the Table view lists the same links.">
            {links.map((l) => {
              const a = positions.get(l.a);
              const b = positions.get(l.b);
              if (!a || !b) return null;
              const key = linkKey(l);
              const active = key === selected;
              return (
                <g
                  key={key}
                  role="button"
                  tabIndex={0}
                  aria-label={describe(l)}
                  aria-pressed={active}
                  onClick={() => setSelected(active ? null : key)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelected(active ? null : key);
                    }
                  }}
                  className="cursor-pointer outline-none group"
                >
                  <title>{describe(l)}</title>
                  <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} className="stroke-transparent" strokeWidth={14} />
                  <line
                    x1={a.x}
                    y1={a.y}
                    x2={b.x}
                    y2={b.y}
                    className={cn(active ? 'stroke-accent-strong' : 'stroke-line-strong', 'group-hover:stroke-accent-strong group-focus-visible:stroke-accent-strong')}
                    strokeWidth={l.kind === 'met' ? 1.5 + Math.min(6, l.meeting_ids.length) : 1.5}
                    strokeDasharray={l.kind === 'mentioned' ? '5 5' : undefined}
                    strokeLinecap="round"
                  />
                </g>
              );
            })}
            {people.map((p) => {
              const at = positions.get(p.id);
              if (!at) return null;
              const r = radius(p.meetings);
              return (
                <g
                  key={p.id}
                  role="button"
                  tabIndex={0}
                  aria-label={`${p.name}, ${p.meetings > 0 ? plural(p.meetings, 'meeting') : 'mentioned only'}. Open their page.`}
                  onClick={() => onOpenPerson(p.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onOpenPerson(p.id);
                    }
                  }}
                  className="cursor-pointer outline-none group"
                >
                  <title>{p.name}</title>
                  <circle
                    cx={at.x}
                    cy={at.y}
                    r={r}
                    className={cn(p.meetings > 0 ? 'fill-accent' : 'fill-paper stroke-accent', 'group-hover:fill-accent-strong group-focus-visible:stroke-ink')}
                    strokeWidth={p.meetings > 0 ? 0 : 2}
                  />
                  <circle cx={at.x} cy={at.y} r={r + 4} className="fill-none stroke-transparent group-focus-visible:stroke-ink" strokeWidth={2} />
                  <text
                    x={at.x}
                    y={at.y + r + 15}
                    textAnchor="middle"
                    className="fill-ink stroke-paper text-[12px] font-medium pointer-events-none"
                    strokeWidth={4}
                    strokeLinejoin="round"
                    paintOrder="stroke"
                  >
                    {p.name}
                  </text>
                </g>
              );
            })}
          </svg>
          <div className="flex gap-4 px-4 py-2 border-t border-line text-xs text-ink-muted" aria-hidden="true">
            <span className="inline-flex items-center gap-1.5">
              <svg width="28" height="6"><line x1="0" y1="3" x2="28" y2="3" className="stroke-line-strong" strokeWidth={3} /></svg>
              Meetings together (thicker for more)
            </span>
            <span className="inline-flex items-center gap-1.5">
              <svg width="28" height="6"><line x1="0" y1="3" x2="28" y2="3" className="stroke-line-strong" strokeWidth={1.5} strokeDasharray="5 5" /></svg>
              Mentioned, not there
            </span>
            <span className="inline-flex items-center gap-1.5">
              <svg width="12" height="12"><circle cx="6" cy="6" r="5" className="fill-paper stroke-accent" strokeWidth={2} /></svg>
              Only mentioned
            </span>
          </div>
        </div>
      )}

      {map && links.length > 0 && view === 'table' && (
        <div className="bg-paper border border-line rounded-lg overflow-x-auto">
          <table className="w-full text-sm" data-testid="people-map-table">
            <caption className="sr-only">Links between people, most meetings first</caption>
            <thead>
              <tr className="text-left text-xs text-ink-muted">
                <th scope="col" className="px-4 py-2 font-medium">People</th>
                <th scope="col" className="px-4 py-2 font-medium">How</th>
                <th scope="col" className="px-4 py-2 font-medium">Meetings</th>
                <th scope="col" className="px-4 py-2 font-medium">Latest</th>
              </tr>
            </thead>
            <tbody>
              {sortedLinks.map((l) => {
                const key = linkKey(l);
                const latest = meeting(l.meeting_ids[0]);
                return (
                  <tr key={key} className={cn('border-t border-line', key === selected && 'bg-accent-tint')}>
                    <td className="px-4 py-2">
                      <button onClick={() => setSelected(key === selected ? null : key)} aria-pressed={key === selected} className="text-left text-ink font-medium hover:text-accent-strong underline-offset-2 hover:underline">
                        {name(l.a)} and {name(l.b)}
                      </button>
                    </td>
                    <td className="px-4 py-2 text-ink-muted">{l.kind === 'met' ? 'Met' : 'Mentioned'}</td>
                    <td className="px-4 py-2 text-ink">{l.meeting_ids.length}</td>
                    <td className="px-4 py-2 text-ink-muted">{latest ? formatDate(latest.created_at) : ''}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {chosen && (
        <section className="bg-paper border border-line rounded-lg" aria-live="polite" data-testid="link-meetings">
          <h3 className="text-sm font-semibold text-ink px-4 pt-4 pb-2">{describe(chosen)}</h3>
          <ul>
            {chosen.meeting_ids.map((id) => {
              const m = meeting(id);
              if (!m) return null;
              return (
                <li key={id}>
                  <button onClick={() => onOpenMeeting(m.id, m.title)} className="w-full text-left px-4 py-2.5 hover:bg-surface-hover border-t border-line flex items-baseline gap-3">
                    <span className="flex-1 min-w-0 truncate text-sm font-medium text-ink">{m.title}</span>
                    <span className="text-xs text-ink-muted flex-shrink-0">{formatDate(m.created_at)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
