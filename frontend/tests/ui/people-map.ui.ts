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

test('the map draws who met whom and who mentioned whom, and a line lists its meetings (PG1, PG3)', async ({ page }) => {
  await open(page, '/people');
  await page.getByRole('button', { name: 'Map', exact: true }).click();
  await expect(page).toHaveURL(/view=map/);
  const map = page.getByTestId('people-map');
  await expect(map.getByRole('button', { name: 'Alex Morgan and Sam Lee: 2 meetings together' })).toBeVisible();
  await expect(map.getByRole('button', { name: /Sam Lee and Riley Chen: one mentioned the other/ })).toBeVisible();
  await expect(page.getByTestId('map-coverage')).toContainText('1 meeting has no named speakers');
  await expect(page.getByTestId('unmatched-owners')).toContainText('The treasurer');
  await page.screenshot({ path: path.join(OUT, `53-people-map-${test.info().project.name}.png`), fullPage: true });

  // People come before lines in the tab order
  await map.getByRole('button', { name: /^Alex Morgan,/ }).focus();
  await page.keyboard.press('Tab');
  await expect(page.locator(':focus')).toHaveAttribute('aria-label', /^(Sam Lee|Jordan Patel|Riley Chen),/);

  // A line, from the keyboard, lists the meetings behind it
  await map.getByRole('button', { name: 'Alex Morgan and Sam Lee: 2 meetings together' }).focus();
  await page.keyboard.press('Enter');
  const meetings = page.getByTestId('link-meetings');
  await expect(meetings).toContainText('Weekly planning');
  await expect(meetings).toContainText('Budget review with finance');

  // Filters: two shared meetings or more, no mentions
  await page.getByLabel('Together at least').selectOption('2');
  await expect(map.getByRole('button', { name: /Alex Morgan and Jordan Patel/ })).toHaveCount(0);
  await page.getByLabel('Show mentions').uncheck();
  await expect(map.getByRole('button', { name: /Riley Chen/ })).toHaveCount(0);

  // The table lists the same links
  await page.getByRole('button', { name: 'Table', exact: true }).click();
  await expect(page.getByTestId('people-map-table')).toContainText('Alex Morgan and Sam Lee');

  // A person on the map opens their page
  await page.getByRole('button', { name: 'Map', exact: true }).last().click();
  await map.getByRole('button', { name: /^Alex Morgan, 3 meetings/ }).click();
  await expect(page).toHaveURL(/id=p1/);
});

test('Hide me takes you, and only you, off the map (PG3)', async ({ page }) => {
  await open(page, '/people?id=p1');
  await page.getByRole('button', { name: 'This is me' }).click();
  await page.getByRole('button', { name: 'Map', exact: true }).click();
  const map = page.getByTestId('people-map');
  await expect(page.getByLabel(/Hide me \(Alex Morgan\)/)).toBeChecked();
  await expect(map.getByRole('button', { name: /^Alex Morgan,/ })).toHaveCount(0);
  await expect(map.getByRole('button', { name: /^Sam Lee,/ })).toBeVisible();
  await expect(map.getByRole('button', { name: /^Jordan Patel,/ }), 'someone linked only to you stays').toBeVisible();
  await page.getByLabel(/Hide me/).uncheck();
  await expect(map.getByRole('button', { name: /^Alex Morgan,/ })).toBeVisible();
});

test('topics: found on request, linked to people and meetings, renamed and removed (PG4)', async ({ page }) => {
  await open(page, '/people?view=map');
  await page.getByRole('button', { name: 'Topics', exact: true }).click();
  const panel = page.getByTestId('topics-panel');
  await expect(panel).toContainText('1 meeting here has not been looked at for topics yet');
  await expect(panel).toContainText('only when you press Find topics');
  await expect(panel.getByRole('button', { name: /^Board note/ })).toBeVisible();
  await page.screenshot({ path: path.join(OUT, `54-people-topics-${test.info().project.name}.png`), fullPage: true });

  await panel.getByRole('button', { name: 'Find topics' }).click();
  await expect(panel).toContainText('Every meeting here with a transcript has been looked at');
  const args = await page.evaluate(() => (window as unknown as { __mockArgs: [string, Record<string, unknown>][] }).__mockArgs);
  expect(args.filter(([c]) => c === 'api_find_topics').map(([, a]) => a)).toEqual([{ meetingId: 'meeting-3' }]);

  // A topic lists its meetings and people
  await panel.getByRole('button', { name: /^Board note/ }).click();
  await expect(panel).toContainText('Budget review with finance');
  await expect(panel.getByRole('button', { name: 'Alex Morgan, in 2 meetings on Board note' })).toBeVisible();

  // Rename merges into an existing topic; it reaches a meeting outside the filter, so it asks first
  await panel.getByRole('button', { name: 'Rename Board note' }).click();
  await page.getByLabel('New name for Board note').fill('Venue booking');
  await page.keyboard.press('Enter');
  const ask = page.getByRole('dialog', { name: 'Rename topic' });
  await expect(ask).toContainText('including 1 meeting outside these filters');
  await ask.getByRole('button', { name: 'Rename' }).click();
  await expect(panel.getByRole('button', { name: /^Board note/ })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: /^Venue booking/ })).toContainText('3 meetings');
  await expect(page.locator(':focus')).toHaveAccessibleName('Rename Venue booking');

  // Remove asks first, with the count
  await panel.getByRole('button', { name: 'Remove Venue booking' }).click();
  const removing = page.getByRole('dialog', { name: 'Remove topic' });
  await expect(removing).toContainText('from 3 meetings');
  await removing.getByRole('button', { name: 'Remove' }).click();
  await expect(panel).toContainText('No topics yet in these meetings');

  // Look again goes over every meeting here, after saying so
  await panel.getByRole('button', { name: 'Look again' }).click();
  await page.getByRole('dialog', { name: 'Look again' }).getByRole('button', { name: 'Look again' }).click();
  await expect(panel.getByRole('button', { name: 'Find topics' })).toBeVisible();
  const after = await page.evaluate(() => (window as unknown as { __mockArgs: [string, Record<string, unknown>][] }).__mockArgs);
  expect(after.filter(([c]) => c === 'api_find_topics').length).toBe(4);
});

test('a person page lists what they talk about (PG4)', async ({ page }) => {
  await open(page, '/people?id=p1');
  await expect(page.getByTestId('talks-about')).toContainText('Board note · 2');
});
