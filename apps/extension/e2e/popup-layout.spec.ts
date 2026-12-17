// Plan 051 (owner bug, msg 018): choosing a sound track on a YouTube video with many of them
// blanked the popup. A popup is its own small document: nothing the user clicks may scroll
// that document, the header must stay where it is, and the action must stay reachable.
import { expect, shoot, test } from './fixtures.ts';
import { popupIntact as intact } from './helpers.ts';

async function solo(context: import('@playwright/test').BrowserContext, id: string, theme: string) {
  const page = await context.newPage();
  await page.setViewportSize({ width: 420, height: 600 });
  await page.goto(`chrome-extension://${id}/board.html?page=solo&theme=${theme}`);
  await expect(page.getByTestId('media-card')).toHaveCount(1);
  return page;
}

for (const theme of ['light', 'dark'])
  test(`choosing a sound track far down the list keeps the popup in place (${theme})`, async ({
    context,
    extensionId,
  }) => {
    const page = await solo(context, extensionId, theme);
    const card = page.getByTestId('media-card');
    await shoot(page, `solo-${theme}-1-closed`);
    await card.getByTestId('primary').click();
    await page.waitForTimeout(350);
    await intact(page);
    await shoot(page, `solo-${theme}-2-options`);
    await card.getByText('Audio only', { exact: true }).click();
    await page.waitForTimeout(250);
    await intact(page);
    await shoot(page, `solo-${theme}-3-audio-only`);
    // The first track, then one far down (his steps: "English original", then "Arabic").
    await card.getByText('AAC 131 kbps', { exact: true }).click();
    await intact(page);
    const arabic = card.getByText('Arabic · AAC 129 kbps', { exact: true });
    await arabic.click();
    await page.waitForTimeout(250);
    await intact(page);
    await expect(card.getByRole('radio', { name: /Arabic/ })).toBeChecked();
    await shoot(page, `solo-${theme}-4-arabic-picked`);
    // The last one in the list, and every other kind of control.
    await card.getByRole('button', { name: /^All \d+ sound tracks$/ }).click();
    await intact(page);
    await card.getByText('Turkish · AAC 129 kbps', { exact: true }).click();
    await intact(page);
    await card.getByText('MP3', { exact: true }).click();
    await intact(page);
    await card.getByText('Persian (auto)', { exact: true }).click();
    await intact(page);
    await card.getByText('Ask me where to save this one').click();
    await intact(page);
    await page.getByTestId('limits-toggle').click();
    await page.waitForTimeout(300);
    await intact(page);
    await shoot(page, `solo-${theme}-5-limits-open`);
    // The action is on screen whatever the list's length.
    await expect(page.getByTestId('confirm')).toBeInViewport();
  });
