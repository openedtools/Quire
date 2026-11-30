import { describe, expect, test } from 'bun:test';
import { nextPreview, type LivePreview } from '../../src/lib/livePreview';

// Live words as they are spoken (plan PP6)
const p = (generation: number, text: string, start = 4): LivePreview => ({ generation, text, audio_start_time: start });

describe('nextPreview', () => {
  test('a newer preview of the same line replaces the last one', () => {
    expect(nextPreview(p(3, 'the roof'), { kind: 'preview', preview: p(3, 'the roof leaks') })).toEqual(p(3, 'the roof leaks'));
  });

  test('a preview from a line that already closed is ignored', () => {
    expect(nextPreview(p(5, 'next line'), { kind: 'preview', preview: p(4, 'old line') })).toEqual(p(5, 'next line'));
  });

  test('a final line clears the preview', () => {
    expect(nextPreview(p(3, 'the roof leaks'), { kind: 'final' })).toBeNull();
  });

  test('stopping clears it', () => {
    expect(nextPreview(p(3, 'x'), { kind: 'stop' })).toBeNull();
  });

  test('blank text shows nothing', () => {
    expect(nextPreview(null, { kind: 'preview', preview: p(1, '   ') })).toBeNull();
  });
});
