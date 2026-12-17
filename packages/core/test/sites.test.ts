// Plan 015: site extractors read the player data a page already holds.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  androidVrPlayerRequest,
  MediaRegistry,
  type PlayerResponse,
  tiktokItem,
  tiktokPhotos,
  tiktokVideoId,
  youtubeAudioTrack,
  youtubeDirectFormats,
  youtubeDirectKey,
  youtubeFormatKey,
  youtubeItag,
  youtubeMedia,
  youtubeQuality,
} from '../src/index.ts';
import { filePieces, planFiles } from '../src/segments/index.ts';

const zoo = JSON.parse(
  readFileSync(join(import.meta.dirname, 'data/youtube-player-response.json'), 'utf8'),
) as PlayerResponse;

describe('YouTube', () => {
  test('a real player response becomes a Media: title, duration, qualities, captions', () => {
    const m = youtubeMedia(zoo);
    expect(m?.site).toEqual({ name: 'youtube', id: 'jNQXAC9IVRw' });
    expect(m?.url).toBe('https://www.youtube.com/watch?v=jNQXAC9IVRw');
    expect(m?.title).toBe('Me at the zoo');
    expect(m?.duration).toBe(19);
    expect(m?.live).toBe(false);
    expect(m?.drm).toBe(false);
    expect(m?.blocked).toBeUndefined();
    const heights = m?.renditions.map((r) => r.height) ?? [];
    expect(heights.length).toBeGreaterThan(0);
    expect(heights).toEqual([...heights].sort((a, b) => (b ?? 0) - (a ?? 0)));
    // One rendition per format (itag): every codec at every height is its own choice.
    const itags = m?.renditions.map((r) => youtubeItag(r.uri)) ?? [];
    expect(itags.every((i) => typeof i === 'number')).toBe(true);
    expect(new Set(itags).size).toBe(itags.length);
    const audio = m?.tracks.filter((t) => t.type === 'audio') ?? [];
    expect(audio.length).toBeGreaterThan(1);
    expect(audio.filter((t) => t.isDefault)).toHaveLength(1);
    expect(audio[0]?.isDefault).toBe(true);
    // Stable-volume twins share an itag but are their own choice.
    expect(new Set(audio.map((t) => t.id)).size).toBe(audio.length);
    expect(audio.some((t) => t.name?.includes('stable volume'))).toBe(true);
    expect(audio[0]?.name).not.toContain('stable volume');
    expect(m?.thumbnail).toMatch(/^https:\/\/i\.ytimg\.com\//);
  });

  test('captions and multi-language audio become tracks', () => {
    const r: PlayerResponse = {
      videoDetails: { videoId: 'x', title: 't', lengthSeconds: '5' },
      streamingData: {
        adaptiveFormats: [
          {
            itag: 1,
            mimeType: 'video/mp4; codecs="avc1.4d401f"',
            height: 720,
            width: 1280,
            fps: 30,
            bitrate: 1,
          },
          {
            itag: 2,
            mimeType: 'audio/mp4; codecs="mp4a.40.2"',
            bitrate: 1,
            audioTrack: { id: 'en.4', displayName: 'English original', audioIsDefault: true },
          },
          {
            // The voice-boost twin of the original: same itag and language (plan 054).
            itag: 2,
            mimeType: 'audio/mp4; codecs="mp4a.40.2"',
            bitrate: 1,
            isVb: true,
            audioTrack: { id: 'en.4', displayName: 'English original', audioIsDefault: true },
          },
          {
            // A dub shares its itag with the original (plan 054).
            itag: 2,
            mimeType: 'audio/mp4; codecs="mp4a.40.2"',
            bitrate: 1,
            audioTrack: { id: 'fa.3', displayName: 'Persian' },
          },
        ],
      },
      captions: {
        playerCaptionsTracklistRenderer: {
          captionTracks: [
            {
              baseUrl: 'https://www.youtube.com/api/timedtext?v=x&lang=en',
              languageCode: 'en',
              name: { simpleText: 'English' },
            },
            {
              baseUrl: 'https://www.youtube.com/api/timedtext?v=x&lang=fa',
              languageCode: 'fa',
              kind: 'asr',
              name: { runs: [{ text: 'Persian' }] },
            },
          ],
        },
      },
    };
    const m = youtubeMedia(r);
    const audio = m?.tracks.filter((t) => t.type === 'audio') ?? [];
    expect(audio.map((t) => [t.lang, t.name, !!t.isDefault])).toEqual([
      ['en', 'English original · AAC 0 kbps', true],
      ['en', 'English original · AAC 0 kbps · voice boost', false],
      ['fa', 'Persian · AAC 0 kbps', false],
    ]);
    // Same itag, different language or twin: one choice each, own id, all of it in the uri.
    expect(new Set(audio.map((t) => t.id)).size).toBe(3);
    expect(audio.map((t) => t.uri)).toEqual([
      'yt:itag:2;at=en.4',
      'yt:itag:2:vb;at=en.4',
      'yt:itag:2;at=fa.3',
    ]);
    expect(audio.map((t) => youtubeAudioTrack(t.uri))).toEqual(['en.4', 'en.4', 'fa.3']);
    expect(audio.map((t) => youtubeFormatKey(t.uri))).toEqual(['2', '2:vb', '2']);
    const subs = m?.tracks.filter((t) => t.type === 'subtitle') ?? [];
    expect(subs.map((t) => t.name)).toEqual(['English', 'Persian (auto)']);
    expect(subs[0]?.uri).toBe('https://www.youtube.com/api/timedtext?v=x&lang=en&fmt=vtt');
  });

  test('unplayable and live responses are labelled', () => {
    expect(
      youtubeMedia({
        ...zoo,
        playabilityStatus: { status: 'LOGIN_REQUIRED', reason: 'Sign in to confirm your age' },
      })?.blocked,
    ).toBe('Sign in to confirm your age');
    const live = youtubeMedia({ ...zoo, videoDetails: { ...zoo.videoDetails, isLive: true } });
    expect(live?.live).toBe(true);
    expect(live?.duration).toBeUndefined();
  });

  test('quality labels the player understands', () => {
    expect([2160, 1440, 1080, 720, 480, 360, 240, 144].map(youtubeQuality)).toEqual([
      'hd2160',
      'hd1440',
      'hd1080',
      'hd720',
      'large',
      'medium',
      'small',
      'tiny',
    ]);
  });

  test("a site Media keeps its identity and absorbs the frame's MSE sessions", () => {
    const r = new MediaRegistry();
    const ev = { via: 'hook' as const, at: 1, frameId: 0 };
    r.add({ url: 'blob:https://www.youtube.com/1', kind: 'mse', evidence: ev });
    const site = r.add({
      url: 'https://www.youtube.com/watch?v=x',
      kind: 'mse',
      evidence: ev,
      site: { name: 'youtube', id: 'x' },
    });
    // An MSE session created before the extractor reported is folded in…
    expect(r.list()).toHaveLength(1);
    expect(site.sources.map((s) => s.url)).toContain('blob:https://www.youtube.com/1');
    // …and one created after it joins it too.
    r.add({ url: 'blob:https://www.youtube.com/2', kind: 'mse', evidence: ev });
    expect(r.list()).toHaveLength(1);
    expect(r.list()[0]?.sources).toHaveLength(3);
  });
});

describe('YouTube direct formats (plan 030)', () => {
  test('ANDROID_VR request reuses the page context with the VR client', () => {
    const body = androidVrPlayerRequest(
      { client: { hl: 'en', visitorData: 'v', clientName: 'WEB' }, user: {} },
      'abc',
      20723,
    ) as {
      context: { client: Record<string, unknown>; user: unknown };
      videoId: string;
      playbackContext: unknown;
    };
    expect(body.videoId).toBe('abc');
    expect(body.context.client).toMatchObject({
      hl: 'en',
      visitorData: 'v',
      clientName: 'ANDROID_VR',
    });
    expect(body.context.user).toEqual({});
    expect(body.playbackContext).toEqual({ contentPlaybackContext: { signatureTimestamp: 20723 } });
  });

  test('only formats with a URL are direct; itags parse from uris', () => {
    const f = youtubeDirectFormats({
      streamingData: {
        adaptiveFormats: [
          {
            itag: 137,
            url: 'https://x/137',
            mimeType: 'video/mp4',
            contentLength: '10',
            height: 1080,
          },
          { itag: 140, mimeType: 'audio/mp4' },
        ],
      },
    });
    expect(f).toEqual([
      { itag: 137, url: 'https://x/137', mimeType: 'video/mp4', contentLength: 10, height: 1080 },
    ]);
    expect(
      youtubeDirectFormats({
        streamingData: {
          adaptiveFormats: [
            { itag: 251, url: 'https://x/a', mimeType: 'audio/webm', audioTrack: { id: 'ar.3' } },
          ],
        },
      })[0]?.audioTrack,
    ).toBe('ar.3');
    expect(youtubeItag('yt:itag:251;at=ar.3')).toBe(251);
    expect(youtubeFormatKey('yt:itag:140:drc;at=en.4')).toBe('140:drc');
    expect(youtubeAudioTrack('yt:itag:251')).toBeUndefined();
    expect(youtubeFormatKey('yt:itag:251:vb;at=en-US.4')).toBe('251:vb');
    expect(youtubeAudioTrack('yt:itag:251:drc:vb;at=en-US.4')).toBe('en-US.4');
    expect(youtubeDirectKey({ itag: 251, vb: true })).toBe('251:vb');
    expect(youtubeItag('yt:itag:251')).toBe(251);
    expect(youtubeItag('yt:itag:140:drc')).toBe(140);
    expect(youtubeFormatKey('yt:itag:140:drc')).toBe('140:drc');
    expect(youtubeItag('https://x')).toBeUndefined();
  });

  test('files are planned as ranges; video-only and audio-only drop the other', () => {
    expect(filePieces('u', 20)).toEqual([{ url: 'u', range: { offset: 0, length: 20 } }]);
    expect(filePieces('u', 20, 8).map((p) => p.range)).toEqual([
      { offset: 0, length: 8 },
      { offset: 8, length: 8 },
      { offset: 16, length: 4 },
    ]);
    expect(filePieces('u', undefined)).toEqual([{ url: 'u' }]);
    const sel = {
      format: 'files' as const,
      video: 'v',
      audio: { uri: 'a' },
      sizes: { v: 5, a: 3 },
    };
    expect(planFiles(sel).map((t) => t.take)).toEqual([['video'], ['audio']]);
    expect(planFiles({ ...sel, videoOnly: true }).map((t) => t.take)).toEqual([['video']]);
    // A plain file being converted holds both in one: one fetch, the wanted tracks taken.
    const one = { format: 'files' as const, video: 'https://x/v.mp4', muxed: true };
    expect(planFiles(one).map((t) => t.take)).toEqual([['video', 'audio']]);
    expect(planFiles({ ...one, audioOnly: true }).map((t) => t.take)).toEqual([['audio']]);
    expect(planFiles({ ...sel, audioOnly: true }).map((t) => t.take)).toEqual([['audio']]);
  });
});

describe('TikTok (plan 078)', () => {
  const id = '7692114317151423775';
  const page = {
    __DEFAULT_SCOPE__: {
      'webapp.video-detail': {
        itemInfo: {
          itemStruct: {
            id,
            desc: 'Make your day   #fyp',
            author: { uniqueId: 'tiktok', nickname: 'TikTok' },
            video: {
              duration: 65,
              width: 720,
              height: 1280,
              cover: 'https://p16.example/cover.jpg',
              playAddr: 'https://v16-webapp-prime.tiktok.com/video/a.mp4',
              bitrateInfo: [
                {
                  Bitrate: 900000,
                  PlayAddr: {
                    UrlList: ['https://v16-webapp-prime.tiktok.com/video/a.mp4'],
                    DataSize: 15062406,
                  },
                },
              ],
            },
          },
        },
      },
      // A neighbour on the page must not be taken.
      related: [{ id: '1', desc: 'other', video: { playAddr: 'https://x/b.mp4' } }],
    },
  };

  test('video id from a video URL', () => {
    expect(tiktokVideoId(`https://www.tiktok.com/@tiktok/video/${id}?lang=en`)).toBe(id);
    expect(tiktokVideoId('https://www.tiktok.com/@tiktok')).toBeUndefined();
  });

  test('the item by id: caption title, author, cover, play address and its size', () => {
    expect(tiktokItem([page], id)).toEqual({
      id,
      title: 'Make your day #fyp',
      author: 'tiktok',
      cover: 'https://p16.example/cover.jpg',
      duration: 65,
      url: 'https://v16-webapp-prime.tiktok.com/video/a.mp4',
      width: 720,
      height: 1280,
      size: 15062406,
    });
  });

  test('no item → nothing', () => {
    expect(tiktokItem([page], '999')).toBeUndefined();
  });

  test('a photo post lists its pictures in order, titled by the caption', () => {
    const answer = {
      itemList: [
        {
          id: '42',
          desc: 'Three  frames from the trip',
          author: { uniqueId: 'someone' },
          video: {},
          imagePost: {
            images: [
              {
                imageURL: { urlList: ['https://p16.tiktokcdn.com/a.jpeg'] },
                imageWidth: 1080,
                imageHeight: 1440,
              },
              { imageURL: { urlList: ['https://p16.tiktokcdn.com/b.jpeg'] } },
              { imageURL: { urlList: ['https://p16.tiktokcdn.com/a.jpeg'] } },
            ],
          },
        },
      ],
    };
    expect(tiktokVideoId('https://www.tiktok.com/@someone/photo/42')).toBe('42');
    expect(tiktokPhotos([answer], '42')).toEqual({
      id: '42',
      title: 'Three frames from the trip',
      author: 'someone',
      images: [
        { url: 'https://p16.tiktokcdn.com/a.jpeg', width: 1080, height: 1440 },
        { url: 'https://p16.tiktokcdn.com/b.jpeg' },
      ],
    });
    // A photo post is not a video; a video item is not a photo post.
    expect(tiktokItem([answer], '42')).toBeUndefined();
    expect(tiktokPhotos([page], id)).toBeUndefined();
  });

  test('every encode the page lists is a quality, best first, with its real size', () => {
    const many = structuredClone(page);
    const v = many.__DEFAULT_SCOPE__['webapp.video-detail'].itemInfo.itemStruct.video;
    const rate = (
      name: string,
      codec: string,
      w: number,
      h: number,
      bps: number,
      size: string,
    ) => ({
      Bitrate: bps,
      CodecType: codec,
      GearName: name,
      PlayAddr: {
        UrlList: [`https://v16.example/${name}.mp4`],
        DataSize: size,
        Width: w,
        Height: h,
      },
    });
    (v.bitrateInfo as unknown[]) = [
      rate('lower_540_1', 'h264', 576, 1024, 600_000, '4875000'),
      rate('adapt_lowest_1080_1', 'h265_hvc1', 1080, 1920, 1_500_000, '12187500'),
      rate('normal_720_0', 'h264', 720, 1280, 900_000, '7312500'),
      rate('normal_720_0', 'h264', 720, 1280, 900_000, '7312500'),
    ];
    expect(tiktokItem([many], id)?.variants).toEqual([
      {
        url: 'https://v16.example/adapt_lowest_1080_1.mp4',
        width: 1080,
        height: 1920,
        bitrate: 1_500_000,
        size: 12187500,
        codecs: 'hvc1',
      },
      {
        url: 'https://v16.example/normal_720_0.mp4',
        width: 720,
        height: 1280,
        bitrate: 900_000,
        size: 7312500,
        codecs: 'avc1',
      },
      {
        url: 'https://v16.example/lower_540_1.mp4',
        width: 576,
        height: 1024,
        bitrate: 600_000,
        size: 4875000,
        codecs: 'avc1',
      },
    ]);
  });
});
