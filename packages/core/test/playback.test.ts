// Plan 125: what the extension's own player gets — one address per kind, its qualities, and
// a plain reason when it cannot play there at all.
import { describe, expect, test } from 'vitest';
import { type Media, specFor } from '../src/index.ts';

const media = (over: Partial<Media> = {}): Media => ({
  id: 'm1',
  key: 'https://site.test/watch',
  kind: 'file',
  title: 'A Fixture Show',
  drm: false,
  sources: [
    {
      id: 's1',
      kind: 'file',
      url: 'https://cdn.test/video.mp4',
      key: 'https://cdn.test/video.mp4',
      role: 'primary',
      headers: { referer: 'https://site.test/watch' },
      evidence: [],
      container: 'mp4',
    },
  ],
  renditions: [],
  tracks: [],
  frames: [0],
  firstSeen: 0,
  lastSeen: 0,
  ...over,
});

describe('specFor', () => {
  test('a plain file plays as it is, with the page’s headers', () => {
    const spec = specFor(media());
    expect(spec.kind).toBe('file');
    expect(spec.url).toBe('https://cdn.test/video.mp4');
    expect(spec.headers.referer).toBe('https://site.test/watch');
    expect(spec.qualities.map((q) => q.label)).toEqual(['Original']);
    expect(spec.blocked).toBeUndefined();
  });

  test('a file offered in several qualities starts at the one picked', () => {
    const spec = specFor(
      media({
        renditions: [
          { id: 'file:720', uri: 'https://cdn.test/720.mp4', width: 1280, height: 720 },
          { id: 'file:360', uri: 'https://cdn.test/360.mp4', width: 640, height: 360 },
        ],
      }),
      'file:360',
    );
    expect(spec.qualities.map((q) => q.label)).toEqual(['720p', '360p']);
    expect(spec.start).toBe('file:360');
    expect(spec.qualities[1]?.url).toBe('https://cdn.test/360.mp4');
    // What plays is the one picked, not the best one.
    expect(spec.url).toBe('https://cdn.test/360.mp4');
  });

  test('an HLS stream plays its master address; hls.js picks the quality', () => {
    const spec = specFor(
      media({
        kind: 'hls',
        sources: [
          {
            id: 's1',
            kind: 'hls',
            url: 'https://cdn.test/master.m3u8',
            key: 'https://cdn.test/master.m3u8',
            role: 'primary',
            headers: {},
            evidence: [],
          },
        ],
        renditions: [
          { id: 'r1', uri: 'https://cdn.test/1080.m3u8', width: 1920, height: 1080 },
          { id: 'r2', uri: 'https://cdn.test/720.m3u8', width: 1280, height: 720 },
        ],
      }),
      'r2',
    );
    expect(spec.kind).toBe('hls');
    expect(spec.url).toBe('https://cdn.test/master.m3u8');
    expect(spec.qualities.map((q) => q.label)).toEqual(['1080p', '720p']);
    expect(spec.start).toBe('r2');
  });

  test('a DASH stream plays its manifest', () => {
    const spec = specFor(
      media({
        kind: 'dash',
        sources: [
          {
            id: 's1',
            kind: 'dash',
            url: 'https://cdn.test/manifest.mpd',
            key: 'https://cdn.test/manifest.mpd',
            role: 'primary',
            headers: {},
            evidence: [],
          },
        ],
      }),
    );
    expect(spec.kind).toBe('dash');
    expect(spec.url).toBe('https://cdn.test/manifest.mpd');
  });

  test('what cannot play here says so instead of spinning', () => {
    expect(specFor(media({ kind: 'mse' })).blocked).toMatch(/download it instead/);
    expect(specFor(media({ kind: 'canvas' })).blocked).toMatch(/cannot play here/);
    expect(specFor(media({ drm: true })).blocked).toMatch(/DRM/);
    expect(
      specFor(
        media({
          sources: [
            {
              id: 's1',
              kind: 'file',
              url: 'https://cdn.test/pic.jpg',
              key: 'https://cdn.test/pic.jpg',
              role: 'primary',
              headers: {},
              evidence: [],
              mime: 'image/jpeg',
            },
          ],
        }),
      ).blocked,
    ).toBe('This is not a video.');
  });

  test('a live stream is marked live', () => {
    expect(specFor(media({ kind: 'hls', live: true })).live).toBe(true);
  });
});
