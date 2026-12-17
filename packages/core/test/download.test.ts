import { describe, expect, test } from 'vitest';
import {
  asciiFilename,
  backoff,
  inFolder,
  languageLabel,
  mediaExtensionOf,
  plainFilename,
  planParts,
  renderFilename,
  sanitize,
  shortSide,
  titleFor,
  withType,
} from '../src/index.ts';

describe('filenames', () => {
  test('template fills, drops empty groups, keeps the extension', () => {
    expect(renderFilename('{title} [{height}p]', { title: 'Clip', height: 720, ext: 'mp4' })).toBe(
      'Clip [720p].mp4',
    );
    expect(renderFilename('{title} [{height}p]', { title: 'Clip', ext: 'webm' })).toBe('Clip.webm');
    expect(
      renderFilename('{site} - {title} ({date})', { title: 'A', site: 'x.test', ext: 'mp3' }),
    ).toBe('x.test - A.mp3');
  });
  test('a known audio language is always in the name (plan 095)', () => {
    const f = { title: 'Clip', height: 1080, ext: 'mp4' };
    expect(renderFilename('{title} [{height}p]', { ...f, language: 'Spanish' })).toBe(
      'Clip [1080p] [Spanish].mp4',
    );
    expect(renderFilename('{title} ({language})', { ...f, language: 'Spanish' })).toBe(
      'Clip (Spanish).mp4',
    );
    expect(renderFilename('{title} ({language})', f)).toBe('Clip.mp4');
    expect(renderFilename('{title}', { title: 'Song', ext: 'm4a', language: 'Persian' })).toBe(
      'Song [Persian].m4a',
    );
    expect(languageLabel('es')).toBe('Spanish');
    expect(languageLabel('fa')).toBe('Persian');
    expect(languageLabel('en-US')).toBe('English (United States)');
    expect(languageLabel('und')).toBeUndefined();
    expect(languageLabel(undefined, 'Main')).toBeUndefined();
    expect(languageLabel('qaa', 'Original')).toBe('Original');
  });
  test('sanitize strips reserved characters and names', () => {
    expect(sanitize('a/b\\c:d*e?f"g<h>i|j')).toBe('a b c d e f g h i j');
    expect(sanitize('  ..hidden.. ')).toBe('hidden');
    expect(sanitize('CON')).toBe('video-CON');
    expect(sanitize('x'.repeat(300))).toHaveLength(150);
    expect(sanitize('line\nbreak\ttab')).toBe('line break tab');
    // A zero-width joiner stays in the title; the fallback strips it only if Chrome refuses.
    expect(sanitize('می‌رود')).toBe('می‌رود');
  });
  test('ASCII fallback keeps meaning where it can', () => {
    expect(asciiFilename('Progressive files — downloader-extension fixture - video.mp4')).toBe(
      'Progressive files - downloader-extension fixture - video.mp4',
    );
    expect(asciiFilename('Café déjà vu.webm')).toBe('Cafe deja vu.webm');
    expect(asciiFilename('ویدیو.mp4')).toBe('video.mp4');
    // Before that: the same words without the invisible characters a browser refuses.
    expect(plainFilename('چرا نفت گران می\u200cشود\u200f ~.mp4')).toBe('چرا نفت گران میشود.mp4');
    expect(plainFilename('plain name.mp4')).toBe('plain name.mp4');
  });
  test('title falls back to the URL basename', () => {
    expect(titleFor('https://x.test/media/My%20Video.mp4')).toBe('My Video');
    expect(titleFor('https://x.test/watch.php?id=7', '', 'Page')).toBe('Page');
    expect(titleFor('https://x.test/')).toBe('video');
  });

  test('string heights are parsed so filenames show one quality suffix (regression)', () => {
    expect(shortSide({ height: '1080p' })).toBe(1080);
    expect(shortSide({ height: '1080p', width: '1920p' })).toBe(1080);
    expect(shortSide({ width: '720', height: '1280' })).toBe(720);
    // The number shortSide produces from a string height is what renderFilename formats
    // (it never parses): with the parsed number the suffix is single, not "[1080pp]".
    expect(
      renderFilename('{title} [{height}p]', {
        title: 'Movie Title',
        height: 1080,
        ext: 'mp4',
      }),
    ).toBe('Movie Title [1080p].mp4');
  });
});

describe('ranges and retries', () => {
  test('small files get one part, big ones are split evenly and cover every byte', () => {
    expect(planParts(500_000, 4)).toEqual([{ start: 0, end: 499_999, done: false }]);
    const parts = planParts(10_000_001, 4);
    expect(parts).toHaveLength(4);
    expect(parts[0]?.start).toBe(0);
    expect(parts.at(-1)?.end).toBe(10_000_000);
    for (let i = 1; i < parts.length; i++)
      expect(parts[i]?.start).toBe((parts[i - 1]?.end ?? 0) + 1);
  });
  test('backoff grows, is capped, and jitters within [half, full]', () => {
    expect(backoff(1, 500, 15_000, () => 0)).toBe(250);
    expect(backoff(3, 500, 15_000, () => 1)).toBe(2000);
    expect(backoff(10, 500, 15_000, () => 1)).toBe(15_000);
  });
});

test('files go into a safe subfolder of Downloads', () => {
  expect(inFolder('a.mp4', '')).toBe('a.mp4');
  expect(inFolder('a.mp4', 'Videos/Anime')).toBe('Videos/Anime/a.mp4');
  expect(inFolder('a.mp4', '\\\\Videos\\..\\x:y/')).toBe('Videos/xy/a.mp4');
  expect(inFolder('a.mp4', '../..')).toBe('a.mp4');
});

// Plan 127: the saved name always carries the type the engine really writes.
describe('withType', () => {
  test('a wrong or page extension is replaced by the real one', () => {
    expect(withType('Episode 7.php', 'mp4')).toBe('Episode 7.mp4');
    expect(withType('Episode 7.mkv', 'mp4')).toBe('Episode 7.mp4');
    expect(withType('Clip.MP4', 'webm')).toBe('Clip.webm');
  });

  test('a name that only looks like it has a type keeps its words', () => {
    expect(withType('Episode.7', 'mp4')).toBe('Episode.7.mp4');
    expect(withType('One Piece', 'mkv')).toBe('One Piece.mkv');
  });

  test('never empty, never a page type', () => {
    expect(withType('Clip', '')).toBe('Clip.mp4');
    expect(withType('Clip', 'vtt')).toBe('Clip.vtt');
  });
});

// Plan 127: a page address is not a file type.
describe('mediaExtensionOf', () => {
  test('only a real media type is taken from the address', () => {
    expect(mediaExtensionOf('https://cdn.test/ep/7.mp4')).toBe('mp4');
    expect(mediaExtensionOf('https://cdn.test/ep/7.WEBM')).toBe('webm');
    expect(mediaExtensionOf('https://cdn.test/ep/7.ts')).toBe('ts');
    expect(mediaExtensionOf('https://cdn.test/play.php?id=7')).toBeUndefined();
    expect(mediaExtensionOf('https://cdn.test/get.aspx')).toBeUndefined();
    expect(mediaExtensionOf('https://cdn.test/stream/12345')).toBeUndefined();
  });
});
