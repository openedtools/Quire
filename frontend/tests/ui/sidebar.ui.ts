import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';

// Phase S: drag meetings into folders and out of them (PS1), and a sidebar you can widen (PS2).
// Made-up data from mock-tauri.js: folders Planning (meeting-1, meeting-2) and People, and
// meeting-3 in no folder.
const OUT = path.join(__dirname, 'screenshots');
const MOCK = path.join(__dirname, 'mock-tauri.js');

type Call = [string, Record<string, unknown>];

async function open(page: Page, url = '/') {
  await page.addInitScript({ path: MOCK });
  await page.goto(url);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(800);
  const toggle = page.getByRole('button', { name: 'Show meeting list' });
  if (await toggle.count()) await toggle.click();
}

const moves = async (page: Page) =>
  (await page.evaluate(() => (window as unknown as { __mockArgs: Call[] }).__mockArgs)).filter(([c]) => c === 'api_move_meeting_to_folder').map(([, a]) => a);

const sidebar = (page: Page) => page.getByRole('complementary', { name: 'Meetings sidebar' });
const folder = (page: Page, name: string) => sidebar(page).locator('[aria-expanded]').filter({ hasText: new RegExp(`^${name}`) }).first();
const meeting = (page: Page, title: string) => sidebar(page).getByRole('button', { name: title, exact: false }).filter({ hasText: title }).first();

test('drag a meeting into a closed folder: it moves and the folder opens (PS1)', async ({ page }) => {
  await open(page);
  const people = folder(page, 'People');
  await expect(people).toHaveAttribute('aria-expanded', 'false');
  await meeting(page, 'Course design sync').dragTo(people);
  await expect.poll(() => moves(page)).toEqual([{ meetingId: 'meeting-3', folderId: 'f2' }]);
  await expect(people).toHaveAttribute('aria-expanded', 'true');
  await page.screenshot({ path: path.join(OUT, `40-sidebar-dropped-${test.info().project.name}.png`) });
});

test('drop on the Meeting notes heading takes a meeting out of its folder (PS1)', async ({ page }) => {
  await open(page);
  await folder(page, 'Planning').click();
  await meeting(page, 'Weekly planning').dragTo(sidebar(page).getByTestId('unfile-drop'));
  await expect.poll(() => moves(page)).toEqual([{ meetingId: 'meeting-1', folderId: null }]);
});

test('dropping a meeting on its own folder does nothing (PS1)', async ({ page }) => {
  await open(page);
  const planning = folder(page, 'Planning');
  await planning.click();
  await meeting(page, 'Budget review with finance').dragTo(planning);
  await page.waitForTimeout(300);
  expect(await moves(page)).toEqual([]);
});

test('the folder under a dragged meeting is highlighted (PS1)', async ({ page }) => {
  await open(page);
  const source = (await meeting(page, 'Course design sync').boundingBox())!;
  const target = (await folder(page, 'People').boundingBox())!;
  await page.mouse.move(source.x + 20, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + 30, target.y + target.height / 2, { steps: 10 });
  await expect(folder(page, 'People')).toHaveAttribute('data-drop-target', 'true');
  await page.mouse.up();
});

async function dragEdgeTo(page: Page, x: number) {
  const edge = page.getByRole('separator', { name: 'Resize sidebar' });
  const box = (await edge.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(x, box.y + 200, { steps: 8 });
  await page.mouse.up();
  return edge;
}

const sidebarWidth = async (page: Page) => (await sidebar(page).boundingBox())!.width;

test('the sidebar edge drags from about 190 to 480 px, is remembered, and resets (PS2)', async ({ page }) => {
  await open(page);
  await dragEdgeTo(page, 400);
  await expect.poll(async () => Math.abs((await sidebarWidth(page)) - 400)).toBeLessThan(6);
  // The page beside it follows
  const main = (await page.getByRole('main').boundingBox())!;
  expect(main.x).toBeGreaterThanOrEqual(394);
  await page.screenshot({ path: path.join(OUT, `41-sidebar-wide-${test.info().project.name}.png`) });

  await dragEdgeTo(page, 900);
  await expect.poll(async () => Math.round(await sidebarWidth(page))).toBe(480);
  await dragEdgeTo(page, 20);
  await expect.poll(async () => Math.round(await sidebarWidth(page))).toBe(192);

  await page.reload();
  await page.waitForLoadState('networkidle');
  const toggle = page.getByRole('button', { name: 'Show meeting list' });
  if (await toggle.count()) await toggle.click();
  await expect.poll(async () => Math.round(await sidebarWidth(page))).toBe(192);

  await page.getByRole('separator', { name: 'Resize sidebar' }).dblclick();
  await expect.poll(async () => Math.round(await sidebarWidth(page))).toBe(256);
});

test('collapsing gives the icon bar and expanding returns to the chosen width (PS2)', async ({ page }) => {
  await open(page);
  await dragEdgeTo(page, 360);
  await page.getByRole('button', { name: /Hide meeting list|Collapse/ }).first().click();
  await expect.poll(async () => Math.round(await sidebarWidth(page))).toBe(64);
  await expect(page.getByRole('separator', { name: 'Resize sidebar' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Show meeting list' }).click();
  await expect.poll(async () => Math.abs((await sidebarWidth(page)) - 360)).toBeLessThan(6);
});

test('holding a meeting over a closed folder opens it before the drop (PS1)', async ({ page }) => {
  await open(page);
  const people = folder(page, 'People');
  const source = (await meeting(page, 'Course design sync').boundingBox())!;
  const target = (await people.boundingBox())!;
  await page.mouse.move(source.x + 20, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + 30, target.y + target.height / 2, { steps: 10 });
  await page.mouse.move(target.x + 32, target.y + target.height / 2);
  await expect(people).toHaveAttribute('aria-expanded', 'true', { timeout: 2000 });
  await page.mouse.up();
});

test('Escape cancels a drag and nothing moves (PS1)', async ({ page }) => {
  await open(page);
  const source = (await meeting(page, 'Course design sync').boundingBox())!;
  const target = (await folder(page, 'People').boundingBox())!;
  await page.mouse.move(source.x + 20, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + 30, target.y + target.height / 2, { steps: 10 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await page.waitForTimeout(300);
  expect(await moves(page)).toEqual([]);
  await expect(page).toHaveURL(/\/$/);
});

test('finishing a drag does not also open the meeting (PS1)', async ({ page }) => {
  await open(page);
  await meeting(page, 'Course design sync').dragTo(folder(page, 'People'));
  await expect.poll(() => moves(page)).toHaveLength(1);
  await expect(page).not.toHaveURL(/meeting-details/);
});

test('a plain click on the sidebar edge leaves the width alone (PS2)', async ({ page }) => {
  await open(page);
  const before = Math.round(await sidebarWidth(page));
  const edge = (await page.getByRole('separator', { name: 'Resize sidebar' }).boundingBox())!;
  await page.mouse.click(edge.x + edge.width - 1, edge.y + 200);
  await page.waitForTimeout(200);
  expect(Math.round(await sidebarWidth(page))).toBe(before);
});

// New meeting in a folder (F-NM-8, AC-NM-5)
test('New meeting in a folder files the new meeting there and opens it (F-NM-8)', async ({ page }) => {
  await open(page);
  const planning = folder(page, 'Planning');
  await planning.hover();
  await sidebar(page).getByRole('button', { name: 'New meeting in Planning', exact: true }).click();
  await expect(page).toHaveURL(/meeting-details\?id=meeting-new-/);
  await expect.poll(() => moves(page)).toHaveLength(1);
  const [move] = await moves(page);
  expect(move).toMatchObject({ folderId: 'f1' });
  expect(String(move.meetingId)).toMatch(/^meeting-new-/);
  await expect(folder(page, 'Planning')).toHaveAttribute('aria-expanded', 'true');
  const started = (await page.evaluate(() => (window as unknown as { __mockArgs: Call[] }).__mockArgs)).filter(([c]) => c.startsWith('start_'));
  expect(started).toEqual([]);
  await expect(page.getByText('No recording yet')).toBeVisible();
});

test('the folder button is reachable from the keyboard (F-NM-8)', async ({ page }) => {
  await open(page);
  const button = sidebar(page).getByRole('button', { name: 'New meeting in Planning', exact: true });
  await button.focus();
  await expect(button).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/meeting-details\?id=meeting-new-/);
});
