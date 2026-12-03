import { describe, expect, test } from 'bun:test';
import { imagesAsText } from '../../src/components/Notes/NotesEditor';

describe('images in My notes stay out of the Markdown copy and the summary', () => {
  test('an image link becomes [image] and no path survives', () => {
    const md = 'Before\n\n![](file:///Users/me/Library/Application%20Support/com.openedtools.notes/note-images/m1/a.png)\n\nAfter';
    const out = imagesAsText(md);
    expect(out).toContain('[image]');
    expect(out).not.toContain('/Users/');
    expect(out).toContain('Before');
    expect(out).toContain('After');
  });
  test('text without images is unchanged', () => {
    expect(imagesAsText('- point one\n- point two')).toBe('- point one\n- point two');
  });
});
