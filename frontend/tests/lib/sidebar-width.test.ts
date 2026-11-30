import { describe, expect, test } from 'bun:test';
import { clampSidebarWidth, parseStoredSidebarWidth, SIDEBAR_COLLAPSED, SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN, sidebarCssWidth } from '../../src/lib/sidebarWidth';

// Phase S, PS2: the sidebar is 12rem to 30rem wide, 16rem by default, 4rem collapsed
describe('sidebar width', () => {
  test('limits are 192, 480 and 256 px', () => {
    expect([SIDEBAR_MIN, SIDEBAR_MAX, SIDEBAR_DEFAULT, SIDEBAR_COLLAPSED]).toEqual([192, 480, 256, 64]);
  });

  test('a dragged width stays within the limits and is whole pixels', () => {
    expect(clampSidebarWidth(20)).toBe(192);
    expect(clampSidebarWidth(900)).toBe(480);
    expect(clampSidebarWidth(333.6)).toBe(334);
  });

  test('a stored width that is missing or damaged falls back to the default', () => {
    expect(parseStoredSidebarWidth(null)).toBe(256);
    expect(parseStoredSidebarWidth('wide')).toBe(256);
    expect(parseStoredSidebarWidth('9999')).toBe(480);
    expect(parseStoredSidebarWidth('300')).toBe(300);
  });

  test('collapsed is always the icon bar', () => {
    expect(sidebarCssWidth(true, 400)).toBe('64px');
    expect(sidebarCssWidth(false, 400)).toBe('400px');
  });

  test('the sidebar never takes more than half a narrow window', () => {
    expect(clampSidebarWidth(480, 700)).toBe(350);
    expect(clampSidebarWidth(480, 300)).toBe(192);
    expect(clampSidebarWidth(300, 1400)).toBe(300);
  });
});
