"use client";

// What a copied transcript contains (the owner's request, 2026-12-01): timestamps, speaker names
// and the title heading can each be left out, down to just the words. Kept between uses and shared
// by Copy and Copy notes + transcript.

import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { copyExample, readCopyOptions, writeCopyOptions, type CopyOptions } from '@/lib/copyOptions';

export function CopyOptionsMenu() {
  const [options, setOptions] = useState<CopyOptions>(() => readCopyOptions());

  const choose = (key: keyof CopyOptions, value: boolean) => {
    const next = { ...options, [key]: value };
    setOptions(next);
    writeCopyOptions(next);
  };

  const rows: [keyof CopyOptions, string, string][] = [
    ['timestamps', 'Timestamps', 'The time into the recording, like [01:05]'],
    ['speakers', 'Speaker names', 'Who said each line'],
    ['paragraphs', 'Join into paragraphs', 'Short lines of one speaker become one paragraph'],
    ['heading', 'Title and date', 'A heading above the transcript'],
  ];

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="px-1.5"
          aria-label="Choose what to copy"
          title="Choose what to copy: timestamps, speaker names, or just the words"
        >
          <ChevronDown size={14} aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 space-y-3 bg-paper" data-testid="copy-options">
        <p className="text-sm font-semibold text-ink">Copy the transcript with</p>
        <div className="space-y-2.5">
          {rows.map(([key, label, hint]) => (
            <label key={key} className="flex items-start gap-2.5 text-sm text-ink">
              <input
                type="checkbox"
                checked={options[key]}
                onChange={(e) => choose(key, e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-accent-strong"
              />
              <span>
                {label}
                <span className="block text-xs text-ink-muted">{hint}</span>
              </span>
            </label>
          ))}
        </div>
        <div className="rounded-md bg-surface px-3 py-2 text-xs text-ink" aria-live="polite">
          <span className="text-ink-muted">Each line will look like: </span>
          <span data-testid="copy-example">{copyExample(options)}</span>
        </div>
        <p className="text-xs text-ink-muted">Remembered for next time. Also used by Copy notes + transcript.</p>
      </PopoverContent>
    </Popover>
  );
}
