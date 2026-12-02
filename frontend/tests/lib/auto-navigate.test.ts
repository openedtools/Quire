import { describe, expect, test } from 'bun:test';
import { stillThere } from '../../src/lib/autoNavigate';

describe('automatic opening of a saved meeting', () => {
  const home = { pathname: '/', search: '' };
  test('happens when the person stayed where they pressed Stop', () => {
    expect(stillThere(home, { pathname: '/', search: '' })).toBe(true);
    expect(stillThere({ pathname: '/meeting-details', search: '?id=a' }, { pathname: '/meeting-details', search: '?id=a' })).toBe(true);
  });
  test('does not happen after moving to another screen', () => {
    expect(stillThere(home, { pathname: '/settings', search: '' })).toBe(false);
    expect(stillThere(home, { pathname: '/people', search: '?id=p1' })).toBe(false);
  });
  test('does not happen after opening another meeting', () => {
    expect(stillThere({ pathname: '/meeting-details', search: '?id=a' }, { pathname: '/meeting-details', search: '?id=b' })).toBe(false);
  });
});
