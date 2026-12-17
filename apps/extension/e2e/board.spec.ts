// Plan 012: render the popup board on main (both themes) for the visual pass; the agent reads
// the screenshots (design 0-0-1, never on the Mac).
import { expect, shoot, test } from './fixtures.ts';

for (const theme of ['dark', 'light'] as const) {
  test(`board renders every popup state (${theme})`, async ({ context, extensionId }) => {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.setViewportSize({ width: 2400, height: 1400 });
    await page.goto(`chrome-extension://${extensionId}/board.html?theme=${theme}`);
    await expect(page.locator('[data-frame]')).toHaveCount(6);
    await page.waitForTimeout(400);
    await shoot(page, `board-popup-${theme}`);
    expect(errors).toEqual([]);
  });
}

for (const theme of ['dark', 'light'] as const) {
  test(`board renders every Downloads-page state (${theme})`, async ({ context, extensionId }) => {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.setViewportSize({ width: 1260, height: 2600 });
    await page.goto(`chrome-extension://${extensionId}/board.html?page=manager&theme=${theme}`);
    await expect(page.locator('[data-frame]')).toHaveCount(4);
    await page.waitForTimeout(400);
    await shoot(page, `board-manager-${theme}`);
    expect(errors).toEqual([]);
  });
}

for (const theme of ['dark', 'light'] as const) {
  test(`board renders every Settings state (${theme})`, async ({ context, extensionId }) => {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.setViewportSize({ width: 1120, height: 4300 });
    await page.goto(`chrome-extension://${extensionId}/board.html?page=options&theme=${theme}`);
    await expect(page.locator('[data-frame]')).toHaveCount(6);
    await page.waitForTimeout(500);
    await shoot(page, `board-options-${theme}`);
    expect(errors).toEqual([]);
  });
}

// Plan 055: look round two — today beside three directions, both themes.
for (const theme of ['dark', 'light'] as const) {
  test(`board renders the three popup looks (${theme})`, async ({ context, extensionId }) => {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.setViewportSize({ width: 1860, height: 1400 });
    await page.goto(`chrome-extension://${extensionId}/board.html?page=looks2&theme=${theme}`);
    await expect(page.locator('[data-frame]')).toHaveCount(6);
    await page.waitForTimeout(600);
    await shoot(page, `board-looks2-${theme}`);
    expect(errors).toEqual([]);
  });
}

// Plans 057, 058: the popup's filter bar.
for (const theme of ['dark', 'light'] as const) {
  test(`board renders the popup filters (${theme})`, async ({ context, extensionId }) => {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.setViewportSize({ width: 1440, height: 1100 });
    await page.goto(`chrome-extension://${extensionId}/board.html?page=filters&theme=${theme}`);
    await expect(page.locator('[data-frame]')).toHaveCount(3);
    await expect(page.getByTestId('filter-bar')).toHaveCount(3);
    await page.waitForTimeout(400);
    await shoot(page, `board-filters-${theme}`);
    expect(errors).toEqual([]);
  });
}
