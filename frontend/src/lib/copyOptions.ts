/**
 * Copy options (the owner's request, 2026-12-01): what a copied transcript contains. Timestamps,
 * speaker names and the title heading can each be left out, down to just the words. The choices
 * are kept between uses; the default is what copying always produced. Nothing here sends
 * anything anywhere: copying is the person's own action.
 */
import { speakerPrefix } from '@/lib/speakers';

export interface CopyOptions {
  timestamps: boolean;
  speakers: boolean;
  /** The "# Transcript of the Meeting" title and date lines above the transcript */
  heading: boolean;
}

export const DEFAULT_COPY_OPTIONS: CopyOptions = { timestamps: true, speakers: true, heading: true };

const KEY = 'quire:copy-options';

type Store = Pick<Storage, 'getItem' | 'setItem'>;
const local = (): Store | null => (typeof window === 'undefined' ? null : window.localStorage);

export function readCopyOptions(store: Store | null = local()): CopyOptions {
  try {
    const saved = JSON.parse(store?.getItem(KEY) ?? '{}') as Partial<Record<keyof CopyOptions, unknown>>;
    const pick = (k: keyof CopyOptions) => (typeof saved[k] === 'boolean' ? (saved[k] as boolean) : DEFAULT_COPY_OPTIONS[k]);
    return { timestamps: pick('timestamps'), speakers: pick('speakers'), heading: pick('heading') };
  } catch {
    return { ...DEFAULT_COPY_OPTIONS };
  }
}

export function writeCopyOptions(options: CopyOptions, store: Store | null = local()): void {
  store?.setItem(KEY, JSON.stringify(options));
}

export interface CopyTranscriptLine {
  /** Seconds from the start of the recording */
  start?: number | null;
  /** The wall-clock time, for older lines saved without a recording time */
  fallback?: string;
  speaker?: string | null;
  text: string;
}

/** [mm:ss] */
function clock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const two = (n: number) => n.toString().padStart(2, '0');
  return `[${two(Math.floor(total / 60))}:${two(total % 60)}]`;
}

/** One sentence-long example of the current choices, shown beside them. */
export function copyExample(options: CopyOptions): string {
  return `${options.timestamps ? '[00:05] ' : ''}${options.speakers ? 'Alex: ' : ''}We agreed to buy two benches.`;
}

/**
 * The transcript as text. With the default choices this is the same text copying always gave: a
 * heading, then `[mm:ss] Name: words` lines ending in two spaces (a Markdown line break). Without
 * the heading the lines are plain, one per line.
 */
export function formatTranscriptForCopy(input: {
  lines: CopyTranscriptLine[];
  speakerNames: Record<string, string>;
  options: CopyOptions;
  meeting: { id: string; title: string; date: Date };
}): string {
  const { lines, speakerNames, options, meeting } = input;
  const body = lines
    .filter((line) => line.text.trim())
    .map((line) => {
      const time = !options.timestamps ? '' : `${line.start == null ? line.fallback ?? '' : clock(line.start)} `;
      const who = options.speakers ? speakerPrefix(line.speaker, speakerNames) : '';
      return `${time.trim() ? time : ''}${who}${line.text}${options.heading ? '  ' : ''}`;
    })
    .join('\n');
  if (!options.heading) return body;
  return `# Transcript of the Meeting: ${meeting.id} - ${meeting.title}\n\n## Date: ${meeting.date.toLocaleDateString()}\n\n${body}`;
}
