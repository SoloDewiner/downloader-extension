// Saving a blob URL with its real name. Chrome ignores the `filename` of a blob download
// (Chromium 579563), and `onDeterminingFilename` never fires for one, so the document that owns
// the blob must name it: an anchor's `download` attribute is the only place Chrome takes it.
// That click happens in the offscreen document (it owns the blob URLs); the download id is read
// in the worker, because an offscreen document has no `chrome.downloads` API.

/** Click a hidden anchor for `url`; Chrome's download starts from `download`. */
export function clickBlobUrl(url: string, filename: string): void {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.split('/').at(-1) ?? filename;
  a.style.display = 'none';
  document.body.append(a);
  a.click();
  a.remove();
}
