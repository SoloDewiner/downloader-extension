// Open a saved file, or show it in its folder (plan 046) — one place for the popup and the
// Downloads page. Chrome only opens a download from a click, and only while the file exists.

/**
 * Throws, in words, when the file is gone. Chrome doesn't watch saved files: a search only
 * starts its check, so the answer is read from a second search a moment later (well inside
 * the click's few seconds of permission to open).
 */
async function existing(downloadId: number): Promise<void> {
  const [first] = await browser.downloads.search({ id: downloadId });
  if (!first)
    throw new Error(
      'Chrome no longer lists this download; the file may still be in your Downloads folder.',
    );
  // The check's answer arrives as an onChanged event when the file is gone; none within the
  // wait means it is still there (or Chrome hasn't looked yet — the second search says).
  const gone = await new Promise<boolean>((resolve) => {
    const done = (v: boolean) => {
      browser.downloads.onChanged.removeListener(listen);
      clearTimeout(timer);
      resolve(v);
    };
    const listen = (d: Browser.downloads.DownloadDelta) => {
      if (d.id === downloadId && d.exists) done(d.exists.current === false);
    };
    const timer = setTimeout(() => done(false), 700);
    browser.downloads.onChanged.addListener(listen);
  });
  const [item] = await browser.downloads.search({ id: downloadId });
  if (gone || !item?.exists)
    throw new Error('The file is no longer there: it was moved, renamed or deleted.');
}

/** Opens the file with the system's default app. Call straight from the click. */
export async function openFile(downloadId: number): Promise<void> {
  await existing(downloadId);
  try {
    await browser.downloads.open(downloadId);
  } catch (e) {
    throw new Error(`Chrome could not open the file (${String((e as Error).message ?? e)}).`);
  }
}

/** Shows the file in the system's file manager. */
export async function showFile(downloadId: number): Promise<void> {
  await existing(downloadId);
  browser.downloads.show(downloadId);
}
