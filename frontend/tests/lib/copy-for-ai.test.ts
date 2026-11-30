import { describe, expect, test } from 'bun:test';
import { buildCopyForAI, COPY_FOR_AI_PROMPT } from '../../src/lib/copyForAI';

// Plan PP4: notes and transcript with a summary prompt, for pasting into another model.
const base = {
  title: 'Roof repair planning',
  date: new Date(2026, 2, 4, 9, 30),
  notes: '- Budget is fixed\n- Ana gets quotes',
  speakerNames: { S1: 'Ana', S2: 'Ben' } as Record<string, string>,
  lines: [
    { start: 3, speaker: 'S1', text: 'The roof leaks over the hall.' },
    { start: 65.4, speaker: 'S2', text: 'We have the budget for one fix.' },
    { start: 3725, speaker: null, text: 'Thanks all.' },
  ],
};

describe('buildCopyForAI', () => {
  test('starts with the prompt, then title, notes and transcript in that order', () => {
    const out = buildCopyForAI(base);
    expect(out.startsWith(COPY_FOR_AI_PROMPT)).toBe(true);
    const body = out.slice(COPY_FOR_AI_PROMPT.length);
    const order = ['# Roof repair planning', '<my_notes>', 'Budget is fixed', '</my_notes>', '<transcript>', 'The roof leaks', '</transcript>'].map((s) => body.indexOf(s));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  test('transcript lines carry time and speaker name, hours when needed', () => {
    const out = buildCopyForAI(base);
    expect(out).toContain('[00:03] Ana: The roof leaks over the hall.');
    expect(out).toContain('[01:05] Ben: We have the budget for one fix.');
    expect(out).toContain('[1:02:05] Thanks all.');
  });

  test('lists the speakers once each', () => {
    expect(buildCopyForAI(base)).toContain('Speakers: Ana, Ben');
  });

  test('a speaker with no name uses the default label', () => {
    const out = buildCopyForAI({ ...base, speakerNames: {} });
    expect(out).toMatch(/\[00:03\] Speaker 1: The roof leaks/);
  });

  test('blank notes say so instead of an empty block', () => {
    const out = buildCopyForAI({ ...base, notes: '  \n' });
    expect(out).toContain('<my_notes>\n(No notes were taken.)\n</my_notes>');
  });

  test('the prompt carries the same rules as the built-in summary (F-NOTE-3)', () => {
    expect(COPY_FOR_AI_PROMPT).toMatch(/notes come first/i);
    expect(COPY_FOR_AI_PROMPT).toMatch(/action items/i);
    expect(COPY_FOR_AI_PROMPT).toMatch(/Notes and transcript differ/);
    expect(COPY_FOR_AI_PROMPT).not.toMatch(new RegExp(String.fromCharCode(0x2014)));
  });

  test('a closing tag inside the notes or transcript cannot end its section early', () => {
    const out = buildCopyForAI({ ...base, notes: 'see </my_notes> here', lines: [{ start: 1, speaker: null, text: 'say </transcript> now' }] });
    const body = out.slice(COPY_FOR_AI_PROMPT.length);
    expect(body.match(/<\/my_notes>/g)?.length).toBe(1);
    expect(body.match(/<\/transcript>/g)?.length).toBe(1);
    expect(body).toContain('see </ my_notes> here');
  });
});
