import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';

const MOCK = path.join(__dirname, 'mock-tauri.js');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

async function openNotes(page: Page) {
  await page.addInitScript({ path: MOCK });
  await page.goto('/meeting-details?id=meeting-1');
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(800);
}

test('an image added to My notes is saved, shown in the notes, and not copied as a path', async ({ page }) => {
  await openNotes(page);
  const picker = page.getByLabel('Choose an image for the notes');
  await picker.setInputFiles({ name: 'screenshot.png', mimeType: 'image/png', buffer: PNG });
  const notes = page.locator('.quire-notes');
  // The mock returns a path with no file behind it, so the picture itself does not load: check the link
  await expect(notes.locator('img')).toHaveCount(1);
  await expect(notes.locator('img').first()).toHaveAttribute('src', /note-images\/meeting-1\/screenshot\.png/);
  const saved = await page.evaluate(() => (window as unknown as { __noteImages: Array<{ noteKey: string; fileName: string }> }).__noteImages);
  expect(saved).toHaveLength(1);
  expect(saved[0].noteKey).toBe('meeting-1');
  expect(saved[0].fileName).toBe('screenshot.png');
});

test('a file that is not an image is refused without saving', async ({ page }) => {
  await openNotes(page);
  await page.getByLabel('Choose an image for the notes').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hi') });
  await page.waitForTimeout(500);
  const saved = await page.evaluate(() => (window as unknown as { __noteImages?: unknown[] }).__noteImages ?? []);
  expect(saved).toHaveLength(0);
});
