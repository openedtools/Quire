import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';

// Continue recording (the owner's request, 2026-12-01) against mock-tauri.js's made-up meetings:
// Weekly planning was continued once, 38 s in.
const OUT = path.join(__dirname, 'screenshots');

async function open(page: Page, url: string) {
  await page.addInitScript({ path: path.join(__dirname, 'mock-tauri.js') });
  await page.goto(url);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(800);
}

const calls = (page: Page) => page.evaluate(() => (window as unknown as { __mockArgs: [string, Record<string, unknown>][] }).__mockArgs);

test('a continued meeting shows a divider where the new part starts', async ({ page }) => {
  await open(page, '/meeting-details?id=meeting-1');
  const divider = page.getByTestId('continued-divider');
  await expect(divider).toHaveCount(1);
  await expect(divider).toHaveAttribute('role', 'separator');
  await expect(divider).toContainText(/Continued/);
  await divider.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(OUT, `55-continued-divider-${test.info().project.name}.png`) });
});

test('Continue on a meeting starts a recording added to it', async ({ page }) => {
  await open(page, '/meeting-details?id=meeting-1');
  await page.getByTitle('Record more onto this meeting').click();
  await page.waitForURL((url) => url.pathname === '/');
  await page.waitForTimeout(1500);
  const sent = await calls(page);
  expect(sent.find(([c]) => c === 'api_continue_prepare')?.[1]).toEqual({ meetingId: 'meeting-1' });
  expect(sent.some(([c]) => c === 'start_recording_with_devices_and_meeting'), 'the recording started').toBeTruthy();
  const target = await page.evaluate(() => sessionStorage.getItem('quire_record_into_meeting'));
  expect(JSON.parse(target ?? '{}')).toMatchObject({ id: 'meeting-1', continue: true });
});

test('Home offers to continue the most recent recording', async ({ page }) => {
  await open(page, '/');
  const button = page.getByRole('button', { name: 'Continue “Weekly planning”' });
  await expect(button).toBeVisible();
  await page.screenshot({ path: path.join(OUT, `56-home-continue-${test.info().project.name}.png`) });
  await button.click();
  await page.waitForTimeout(1500);
  const sent = await calls(page);
  expect(sent.some(([c]) => c === 'api_continue_prepare')).toBeTruthy();
  expect(sent.some(([c]) => c === 'start_recording_with_devices_and_meeting'), 'the recording started').toBeTruthy();
});
