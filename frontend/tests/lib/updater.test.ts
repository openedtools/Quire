import { describe, expect, test } from 'bun:test';
import { dueForAutoCheck } from '../../src/lib/updater';

const DAY = 24 * 60 * 60 * 1000;

describe('the automatic update check runs at most once a day', () => {
  test('never checked: due', () => expect(dueForAutoCheck(null, 1_000)).toBe(true));
  test('checked an hour ago: not due', () => expect(dueForAutoCheck(1_000, 1_000 + 3_600_000)).toBe(false));
  test('checked a day ago: due', () => expect(dueForAutoCheck(1_000, 1_000 + DAY)).toBe(true));
  test('a clock set back counts as due', () => expect(dueForAutoCheck(10_000_000, 1_000)).toBe(true));
  test('a damaged saved time counts as due', () => expect(dueForAutoCheck(Number.NaN, 1_000)).toBe(true));
});
