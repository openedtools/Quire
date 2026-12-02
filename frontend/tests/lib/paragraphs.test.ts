import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { groupLines, joinedText, PARAGRAPH_RULES } from '../../src/lib/paragraphs';

// Paragraphs (the owner's request, 2026-12-01). The cases are shared with the iPhone's tests
// (docs/vault-fixtures/paragraphs.json), so both apps group the same way.
const fixture = JSON.parse(readFileSync(path.join(__dirname, '../../../docs/vault-fixtures/paragraphs.json'), 'utf8'));

describe('the shared paragraph cases', () => {
  test('the rules match the fixture', () => {
    expect(PARAGRAPH_RULES).toEqual(fixture.rules);
  });

  for (const c of fixture.cases) {
    test(c.name, () => {
      const lines = c.lines.map((l: any, i: number) => ({ id: `l${i}`, start: l.start, end: l.end, speaker: l.speaker, text: l.text }));
      const groups = groupLines(lines, { breaks: c.parts ?? [] }).map((g) => g.lines.map((l) => Number(l.id.slice(1))));
      expect(groups).toEqual(c.groups);
    });
  }
});

describe('what a paragraph shows', () => {
  const lines = [
    { id: 'a', start: 3, end: 6, speaker: 'S1', text: 'We agreed' },
    { id: 'b', start: 6.4, end: 9, speaker: 'S1', text: ' to buy two benches.  ' },
    { id: 'c', start: 9.2, end: 10, speaker: 'S1', text: '   ' },
  ];

  test('lines join with one space and blank ones add nothing', () => {
    const [g] = groupLines(lines);
    expect(g.start).toBe(3);
    expect(g.speaker).toBe('S1');
    expect(joinedText(g)).toBe('We agreed to buy two benches.');
  });

  test('a line that is being typed live is never joined to the ones before or after', () => {
    const groups = groupLines(lines, { isolate: (l) => l.id === 'b' });
    expect(groups.map((g) => g.lines.map((l) => l.id))).toEqual([['a'], ['b'], ['c']]);
  });

  test('a missing end time counts as the start', () => {
    const groups = groupLines([{ id: 'x', start: 0, speaker: 'S1', text: 'One.' }, { id: 'y', start: 2, speaker: 'S1', text: 'Two.' }, { id: 'z', start: 9, speaker: 'S1', text: 'Three.' }]);
    expect(groups.map((g) => g.lines.length)).toEqual([2, 1]);
  });
});
