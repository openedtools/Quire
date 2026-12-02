import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';

// Copy options (the owner's request, 2026-12-01) against mock-tauri.js's made-up meeting.
const OUT = path.join(__dirname, 'screenshots');

async function open(page: Page) {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.addInitScript({ path: path.join(__dirname, 'mock-tauri.js') });
  await page.goto('/meeting-details?id=meeting-1');
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(800);
}

const copied = (page: Page) => page.evaluate(() => navigator.clipboard.readText());

test('Copy keeps the full transcript until you choose otherwise', async ({ page }) => {
  await open(page);
  await page.getByTitle('Copy Transcript').click();
  const text = await copied(page);
  expect(text).toContain('# Transcript of the Meeting');
  expect(text).toMatch(/\[00:00\] Alex Morgan: Thanks for joining/);
});

test('turning timestamps, speakers and the heading off copies only the words, and it is remembered', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Choose what to copy' }).click();
  const menu = page.getByTestId('copy-options');
  await expect(menu.getByTestId('copy-example')).toHaveText('[00:05] Alex: We agreed to buy two benches for the pond before winter.');
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(OUT, `57-copy-options-${test.info().project.name}.png`) });

  await menu.getByLabel(/Timestamps/).uncheck();
  await expect(menu.getByTestId('copy-example')).toHaveText('Alex: We agreed to buy two benches for the pond before winter.');
  await menu.getByLabel(/Speaker names/).uncheck();
  await menu.getByLabel(/Title and date/).uncheck();
  await expect(menu.getByTestId('copy-example')).toHaveText('We agreed to buy two benches for the pond before winter.');
  await page.keyboard.press('Escape');

  await page.getByTitle('Copy Transcript').click();
  const text = await copied(page);
  expect(text).toContain('Thanks for joining. The goal today is to agree the plan for next month.');
  expect(text).not.toMatch(/\[\d\d:\d\d\]/);
  expect(text).not.toContain('Alex Morgan:');
  expect(text).not.toContain('# Transcript');
  expect(text.split('\n').every((line) => line.trim().length > 0)).toBe(true);

  // Remembered after a reload
  await page.reload();
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Choose what to copy' }).click();
  await expect(page.getByTestId('copy-options').getByLabel(/Timestamps/)).not.toBeChecked();
  await expect(page.getByTestId('copy-options').getByLabel(/Speaker names/)).not.toBeChecked();
});

test('speaker names alone, from the keyboard', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Choose what to copy' }).focus();
  await page.keyboard.press('Enter');
  const menu = page.getByTestId('copy-options');
  await menu.getByLabel(/Timestamps/).focus();
  await page.keyboard.press('Space');
  await expect(menu.getByLabel(/Timestamps/)).not.toBeChecked();
  await page.keyboard.press('Escape');
  await page.getByTitle('Copy Transcript').click();
  const text = await copied(page);
  expect(text).toMatch(/^# Transcript/);
  expect(text).toMatch(/Alex Morgan: Thanks for joining/);
  expect(text).not.toMatch(/\[\d\d:\d\d\]/);
});

test('short lines of one speaker are copied as a paragraph, and the choice can be turned off', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.addInitScript({ path: path.join(__dirname, 'mock-tauri.js') });
  await page.goto('/meeting-details?id=meeting-split');
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(800);
  await page.getByTitle('Copy Transcript').click();
  const joined = await copied(page);
  expect(joined).toMatch(/\[00:00\] Alex Morgan: We agreed to buy two benches for the pond before winter\./);

  await page.getByRole('button', { name: 'Choose what to copy' }).click();
  await page.getByTestId('copy-options').getByLabel(/Join into paragraphs/).uncheck();
  await page.keyboard.press('Escape');
  await page.getByTitle('Copy Transcript').click();
  const lines = await copied(page);
  expect(lines).toMatch(/Alex Morgan: We agreed\s*\n/);
});
