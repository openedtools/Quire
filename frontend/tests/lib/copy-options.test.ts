import { describe, expect, test } from 'bun:test';
import { buildCopyForAI } from '../../src/lib/copyForAI';
import { DEFAULT_COPY_OPTIONS, copyExample, formatTranscriptForCopy, readCopyOptions, writeCopyOptions } from '../../src/lib/copyOptions';

// Copy options (the owner's request, 2026-12-01): choose whether a copied transcript has
// timestamps, speaker names and the title heading, or is just the words. The default is what
// copying always produced.

const names = { S1: 'Ana', S2: 'Ben' } as Record<string, string>;
const lines = [
  { start: 3, fallback: '10:00:03', speaker: 'S1', text: 'The roof leaks over the hall.' },
  { start: 65.4, fallback: '10:01:05', speaker: 'S2', text: 'We have the budget for one fix.' },
  { start: undefined, fallback: '10:02:00', speaker: null, text: 'Thanks all.' },
];
const meeting = { title: 'Roof repair planning', id: 'meeting-1', date: new Date(2026, 2, 4, 9, 30) };

describe('formatTranscriptForCopy', () => {
  test('the default is exactly what copying always produced', () => {
    const out = formatTranscriptForCopy({ lines, speakerNames: names, options: DEFAULT_COPY_OPTIONS, meeting });
    expect(out).toBe(
      `# Transcript of the Meeting: meeting-1 - Roof repair planning\n\n## Date: ${meeting.date.toLocaleDateString()}\n\n` +
        '[00:03] Ana: The roof leaks over the hall.  \n[01:05] Ben: We have the budget for one fix.  \n10:02:00 Thanks all.  ',
    );
  });

  test('without timestamps and speakers it is only the words, one line each', () => {
    const out = formatTranscriptForCopy({ lines, speakerNames: names, options: { timestamps: false, speakers: false, heading: false, paragraphs: false }, meeting });
    expect(out).toBe('The roof leaks over the hall.\nWe have the budget for one fix.\nThanks all.');
  });

  test('each choice stands alone', () => {
    const off = { timestamps: false, speakers: false, heading: false, paragraphs: false };
    expect(formatTranscriptForCopy({ lines, speakerNames: names, options: { ...off, timestamps: true }, meeting }).split('\n')[0]).toBe('[00:03] The roof leaks over the hall.');
    expect(formatTranscriptForCopy({ lines, speakerNames: names, options: { ...off, speakers: true }, meeting }).split('\n')).toEqual([
      'Ana: The roof leaks over the hall.',
      'Ben: We have the budget for one fix.',
      'Thanks all.',
    ]);
    const heading = formatTranscriptForCopy({ lines, speakerNames: names, options: { ...off, heading: true, paragraphs: false }, meeting });
    expect(heading.startsWith('# Transcript of the Meeting: meeting-1 - Roof repair planning\n\n## Date:')).toBe(true);
    expect(heading).toContain('The roof leaks over the hall.');
    expect(heading).not.toContain('[00:03]');
  });

  test('empty lines are left out of the plain text', () => {
    const out = formatTranscriptForCopy({ lines: [...lines, { start: 90, fallback: '', speaker: 'S1', text: '   ' }], speakerNames: names, options: { timestamps: false, speakers: false, heading: false, paragraphs: false }, meeting });
    expect(out.split('\n')).toHaveLength(3);
  });

  test('the example shows what the choices do', () => {
    expect(copyExample(DEFAULT_COPY_OPTIONS)).toBe('[00:05] Alex: We agreed to buy two benches for the pond before winter.');
    expect(copyExample({ timestamps: false, speakers: true, heading: true, paragraphs: false })).toBe('Alex: We agreed to buy two benches.');
    expect(copyExample({ timestamps: true, speakers: false, heading: true, paragraphs: false })).toBe('[00:05] We agreed to buy two benches.');
    expect(copyExample({ timestamps: false, speakers: false, heading: true, paragraphs: false })).toBe('We agreed to buy two benches.');
  });
});

describe('paragraphs in the copy', () => {
  const short = [
    { start: 0, end: 2, speaker: 'S1', fallback: '', text: 'We agreed to buy two benches' },
    { start: 2.5, end: 5, speaker: 'S1', fallback: '', text: 'for the pond before winter.' },
    { start: 6, end: 8, speaker: 'S2', fallback: '', text: 'Sam will order them.' },
    { start: 30, end: 31, speaker: 'S2', fallback: '', text: 'Later on.' },
  ];
  const on = { timestamps: true, speakers: true, heading: false, paragraphs: true };

  test('short lines of one speaker are one paragraph under the first time', () => {
    const out = formatTranscriptForCopy({ lines: short, speakerNames: names, options: on, meeting });
    expect(out.split('\n')).toEqual([
      '[00:00] Ana: We agreed to buy two benches for the pond before winter.',
      '[00:06] Ben: Sam will order them.',
      '[00:30] Ben: Later on.',
    ]);
  });

  test('turned off, every line stands alone', () => {
    const out = formatTranscriptForCopy({ lines: short, speakerNames: names, options: { ...on, paragraphs: false }, meeting });
    expect(out.split('\n')).toHaveLength(4);
  });

  test('a paragraph never crosses a continued part', () => {
    const out = formatTranscriptForCopy({ lines: short, speakerNames: names, options: on, meeting, breaks: [2.5] });
    expect(out.split('\n')).toHaveLength(4);
  });

  test('lines with no recording time stand alone', () => {
    const out = formatTranscriptForCopy({ lines: [{ speaker: null, fallback: '10:00:00', text: 'One.' }, { speaker: null, fallback: '10:00:01', text: 'Two.' }], speakerNames: names, options: on, meeting });
    expect(out.split('\n')).toEqual(['10:00:00 One.', '10:00:01 Two.']);
  });

  test('a blank line sits inside its paragraph', () => {
    const withBlank = [
      { start: 0, end: 2, speaker: 'S1', fallback: '', text: 'One.' },
      { start: 2.1, end: 5, speaker: 'S1', fallback: '', text: ' ' },
      { start: 5.2, end: 7, speaker: 'S1', fallback: '', text: 'Two.' },
    ];
    expect(formatTranscriptForCopy({ lines: withBlank, speakerNames: names, options: { ...on, speakers: false }, meeting })).toBe('[00:00] One. Two.');
  });

  test('Copy notes + transcript joins them too', () => {
    const out = buildCopyForAI({ title: 't', date: new Date(2026, 2, 4), notes: null, speakerNames: names, lines: short }, on);
    expect(out).toContain('[00:00] Ana: We agreed to buy two benches for the pond before winter.\n[00:06] Ben: Sam will order them.');
  });
});

describe('remembered choices', () => {
  const store = () => {
    const map = new Map<string, string>();
    return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k) };
  };

  test('start as the default, and keep what was chosen', () => {
    const s = store();
    expect(readCopyOptions(s)).toEqual(DEFAULT_COPY_OPTIONS);
    writeCopyOptions({ timestamps: false, speakers: true, heading: false, paragraphs: false }, s);
    expect(readCopyOptions(s)).toEqual({ timestamps: false, speakers: true, heading: false, paragraphs: false });
  });

  test('damaged or partial saved choices fall back to the default for what is missing', () => {
    const s = store();
    s.setItem('quire:copy-options', '{"timestamps":false,"speakers":"yes"}');
    expect(readCopyOptions(s)).toEqual({ timestamps: false, speakers: true, heading: true, paragraphs: true });
    s.setItem('quire:copy-options', 'not json');
    expect(readCopyOptions(s)).toEqual(DEFAULT_COPY_OPTIONS);
    expect(readCopyOptions(null)).toEqual(DEFAULT_COPY_OPTIONS);
  });
});

describe('Copy notes + transcript follows the same choices', () => {
  const input = { title: 'Roof repair planning', date: new Date(2026, 2, 4, 9, 30), notes: '- Budget', speakerNames: names, lines: lines.map((l) => ({ start: l.start, speaker: l.speaker, text: l.text })) };

  test('unchanged without options', () => {
    const out = buildCopyForAI(input);
    expect(out).toContain('[00:03] Ana: The roof leaks over the hall.');
    expect(out).toContain('Speakers: Ana, Ben');
  });

  test('without timestamps or speakers the transcript block is the words only', () => {
    const out = buildCopyForAI(input, { timestamps: false, speakers: false, heading: true, paragraphs: false });
    expect(out).toContain('<transcript>\nThe roof leaks over the hall.\nWe have the budget for one fix.\nThanks all.\n</transcript>');
    expect(out).not.toContain('[00:03]');
    expect(out).not.toContain('Speakers: Ana, Ben');
  });
});
