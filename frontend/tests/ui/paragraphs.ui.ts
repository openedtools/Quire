import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';

// Paragraphs (the owner's request, 2026-12-01) against mock-tauri.js's made-up "meeting-split":
// one person's talk cut into short lines at every pause, a longer pause, then a second person.
const OUT = path.join(__dirname, 'screenshots');

async function open(page: Page) {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.addInitScript({ path: path.join(__dirname, 'mock-tauri.js') });
  await page.goto('/meeting-details?id=meeting-split');
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(800);
}

test('short pauses read as one paragraph under one time; a longer pause or another speaker starts a new one', async ({ page }) => {
  await open(page);
  const paragraphs = page.getByTestId('transcript-paragraph');
  await expect(paragraphs).toHaveCount(3);
  await expect(paragraphs.nth(0)).toHaveText('We agreed to buy two benches for the pond before winter.');
  await expect(paragraphs.nth(1)).toHaveText('Sam will order them on Friday.');
  await expect(paragraphs.nth(2)).toHaveText('And the water tap?');
  // One time for the paragraph, not one per line
  await expect(page.getByText('[00:00]', { exact: true })).toHaveCount(1);
  await expect(page.getByText('[00:03]', { exact: true })).toHaveCount(0);
  await expect(page.getByText('[00:14]', { exact: true })).toHaveCount(1);
  await page.screenshot({ path: path.join(OUT, `58-paragraphs-${test.info().project.name}.png`) });
});

test('every line inside a paragraph can still be edited on its own', async ({ page }) => {
  await open(page);
  // The second line of the first paragraph has its own Edit, named by its own time
  await expect(page.getByRole('button', { name: 'Edit the line at [00:03]' })).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Edit the line at [00:06]' })).toHaveCount(1);
  await page.getByRole('button', { name: 'Edit the line at [00:03]' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Text of the line at [00:03]')).toHaveValue('to buy two benches');
});
