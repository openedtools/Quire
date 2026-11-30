'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { BRAND } from '@/lib/brand.generated';

/** The transcript can take from a fifth to four fifths of the meeting window (plan PP1). */
export const MIN_RATIO = 0.2;
export const MAX_RATIO = 0.8;

export const clampRatio = (value: number) => Math.min(MAX_RATIO, Math.max(MIN_RATIO, value));

function read(key: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Layout persistence is optional.
  }
}

/**
 * Where the divider between the transcript and the notes sits, and whether the transcript is
 * hidden. Both are remembered per screen ("meetingDetails" or "live").
 */
export function useSplitLayout(screen: 'meetingDetails' | 'live', defaultRatio: number) {
  const ratioKey = `${BRAND.slug}.${screen}.transcriptPaneRatio`;
  const hiddenKey = `${BRAND.slug}.${screen}.transcriptHidden`;
  const containerRef = useRef<HTMLDivElement>(null);
  const [ratio, setRatio] = useState(defaultRatio);
  const [hidden, setHiddenState] = useState(false);
  const dragging = useRef(false);

  useEffect(() => {
    const n = Number(read(ratioKey) ?? NaN);
    setRatio(Number.isFinite(n) && n >= MIN_RATIO && n <= MAX_RATIO ? n : defaultRatio);
    setHiddenState(read(hiddenKey) === '1');
  }, [ratioKey, hiddenKey, defaultRatio]);

  const setHidden = useCallback((value: boolean) => {
    setHiddenState(value);
    write(hiddenKey, value ? '1' : '0');
  }, [hiddenKey]);

  const commit = useCallback((value: number) => {
    setRatio(value);
    write(ratioKey, String(value));
  }, [ratioKey]);

  const onPointerDown = useCallback((event: React.PointerEvent) => {
    event.preventDefault();
    dragging.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
  }, []);

  const onPointerMove = useCallback((event: React.PointerEvent) => {
    if (!dragging.current || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    setRatio(clampRatio((event.clientX - rect.left) / rect.width));
  }, []);

  const onPointerUp = useCallback(() => {
    if (!dragging.current) return;
    dragging.current = false;
    setRatio((current) => {
      write(ratioKey, String(current));
      return current;
    });
  }, [ratioKey]);

  const onKeyDown = useCallback((event: React.KeyboardEvent) => {
    const next =
      event.key === 'ArrowLeft' ? clampRatio(ratio - 0.05) :
      event.key === 'ArrowRight' ? clampRatio(ratio + 0.05) :
      event.key === 'Home' ? MIN_RATIO :
      event.key === 'End' ? MAX_RATIO :
      null;
    if (next === null) return;
    event.preventDefault();
    commit(next);
  }, [ratio, commit]);

  const reset = useCallback(() => commit(defaultRatio), [commit, defaultRatio]);

  return {
    containerRef,
    ratio,
    hidden,
    setHidden,
    /** Spread on the element that holds both panes */
    containerProps: { onPointerMove, onPointerUp, onPointerCancel: onPointerUp },
    /** Spread on the separator */
    separatorProps: { onPointerDown, onKeyDown, onDoubleClick: reset },
  };
}

/** The draggable line between the transcript and the notes. */
export function SplitSeparator({ ratio, className = '', ...handlers }: {
  ratio: number;
  className?: string;
  onPointerDown: (event: React.PointerEvent) => void;
  onKeyDown: (event: React.KeyboardEvent) => void;
  onDoubleClick: () => void;
}) {
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-valuenow={Math.round(ratio * 100)}
      aria-valuemin={Math.round(MIN_RATIO * 100)}
      aria-valuemax={Math.round(MAX_RATIO * 100)}
      aria-valuetext={`Transcript panel ${Math.round(ratio * 100)} percent`}
      aria-label="Resize transcript and notes"
      title="Drag to resize. Double-click to reset."
      tabIndex={0}
      className={`group relative z-10 -mx-2 w-6 flex-shrink-0 cursor-col-resize items-stretch justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset ${className}`}
      {...handlers}
    >
      <div className="h-full w-px bg-line transition-[width,background-color] duration-150 ease-out group-hover:w-1 group-hover:bg-accent group-active:w-1 group-active:bg-accent-strong" />
    </div>
  );
}

/** Set by the screen's layout so a transcript toolbar can offer Hide transcript. */
export const HideTranscriptContext = createContext<(() => void) | null>(null);

/** Folds the transcript away; sits in the transcript's own toolbar. Renders nothing outside a
 *  layout that can hide it (and on narrow windows, where transcript and notes are tabs). */
export function HideTranscriptButton() {
  const onHide = useContext(HideTranscriptContext);
  if (!onHide) return null;
  return (
    <button
      type="button"
      onClick={onHide}
      aria-label="Hide transcript"
      title="Hide transcript"
      className="inline-flex h-8 w-8 items-center justify-center rounded-md text-ink-muted hover:bg-surface-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
    </button>
  );
}

/** A slim tab at the left edge that brings the transcript back. */
export function ShowTranscriptTab({ onShow }: { onShow: () => void }) {
  return (
    <button
      type="button"
      onClick={onShow}
      aria-label="Show transcript"
      title="Show transcript"
      className="flex w-9 flex-shrink-0 flex-col items-center gap-2 border-r border-line bg-paper pt-4 text-ink-muted hover:bg-surface-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
      <span className="text-xs [writing-mode:vertical-rl]">Transcript</span>
    </button>
  );
}
