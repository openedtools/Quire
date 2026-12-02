/**
 * Paragraphs (the owner's request, 2026-12-01). The speech detector ends a line at every short
 * pause, so one sentence can arrive as several lines, each with its own time. For reading and
 * copying, consecutive lines of one speaker with short pauses between them are shown as one
 * paragraph under the first line's time. Nothing underneath changes: every line keeps its own
 * time, text, speaker and edit. The iPhone follows the same rules (`docs/vault-fixtures/paragraphs.json`).
 */

export interface ParagraphLine {
  id: string;
  /** Seconds from the start of the recording */
  start: number;
  end?: number;
  speaker?: string | null;
  text: string;
}

export interface Paragraph<T extends ParagraphLine = ParagraphLine> {
  lines: T[];
  /** The first line's start */
  start: number;
  speaker?: string | null;
}

/** A pause longer than this starts a new paragraph, as does a paragraph of a minute or 700 letters. */
export const PARAGRAPH_RULES = { maxGapSeconds: 2.5, maxSeconds: 60, maxCharacters: 700 } as const;

const same = (a?: string | null, b?: string | null) => (a || null) === (b || null);

export function groupLines<T extends ParagraphLine>(
  lines: T[],
  options: {
    /** Where continued parts start (seconds): a paragraph never crosses one */
    breaks?: number[];
    /** A line that stands alone (a line still being typed live) */
    isolate?: (line: T) => boolean;
  } = {},
): Paragraph<T>[] {
  const breaks = options.breaks ?? [];
  const out: Paragraph<T>[] = [];
  let current: Paragraph<T> | null = null;
  let characters = 0;
  let previous: T | null = null;

  for (const line of lines) {
    const length = line.text.trim().length;
    const join =
      current !== null &&
      previous !== null &&
      !options.isolate?.(line) &&
      !options.isolate?.(previous) &&
      same(line.speaker, current.speaker) &&
      line.start - (previous.end ?? previous.start) <= PARAGRAPH_RULES.maxGapSeconds &&
      (line.end ?? line.start) - current.start <= PARAGRAPH_RULES.maxSeconds &&
      characters + 1 + length <= PARAGRAPH_RULES.maxCharacters &&
      !breaks.some((b) => previous!.start < b - 0.001 && line.start >= b - 0.001);
    if (join && current) {
      current.lines.push(line);
      characters += 1 + length;
    } else {
      current = { lines: [line], start: line.start, speaker: line.speaker };
      out.push(current);
      characters = length;
    }
    previous = line;
  }
  return out;
}

/** The paragraph's words: its lines joined by one space, blank lines adding nothing. */
export function joinedText(paragraph: Paragraph): string {
  return paragraph.lines
    .map((l) => l.text.trim())
    .filter(Boolean)
    .join(' ');
}
