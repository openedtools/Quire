import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';

// The people map (plan Phase G) against mock-tauri.js's made-up people: Alex Morgan and Sam Lee met
// twice, Alex and Jordan Patel once, and Sam mentioned Riley Chen, who was not there.
const OUT = path.join(__dirname, 'screenshots');

async function open(page: Page, url: string) {
  await page.addInitScript({ path: path.join(__dirname, 'mock-tauri.js') });
  await page.goto(url);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(600);
}

test('a person page shows who they meet with, what they committed to and where they were mentioned (PG2)', async ({ page }) => {
  await open(page, '/people?id=p1');
  await expect(page.getByRole('heading', { name: 'Meets most with' })).toBeVisible();
  await expect(page.getByTestId('meets-with')).toContainText('Sam Lee');
  await expect(page.getByTestId('meets-with')).toContainText('2 meetings together');
  await expect(page.getByTestId('committed-to')).toContainText('Book the venue for the March workshop');
  await expect(page.getByTestId('committed-to')).toContainText('Due Friday');
  await expect(page.getByTestId('mentioned-in')).toContainText('check with Alex first');
  await expect(page.getByTestId('mentioned-in')).toContainText('Jordan Patel');
  await expect(page.getByTestId('ambiguous-mentions')).toContainText('1 other mention');
  await page.getByRole('heading', { name: 'Meets most with' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(OUT, `52-person-links-${test.info().project.name}.png`) });

  // A person in "Meets most with" opens their own page
  await page.getByTestId('meets-with').getByRole('button', { name: /Sam Lee/ }).click();
  await expect(page).toHaveURL(/id=p2/);
});

test('This is me is a toggle that marks one person as yourself (PG3)', async ({ page }) => {
  await open(page, '/people?id=p1');
  const me = page.getByRole('button', { name: 'This is me' });
  await expect(me).toHaveAttribute('aria-pressed', 'false');
  await me.click();
  await expect(me).toHaveAttribute('aria-pressed', 'true');
  const args = await page.evaluate(() => (window as unknown as { __mockArgs: [string, Record<string, unknown>][] }).__mockArgs);
  expect(args.find(([c]) => c === 'api_set_me')?.[1]).toEqual({ personId: 'p1' });
});
