// Plan 079: X / Twitter posts from the app's GraphQL answers (shape seen 2026-10-03).
import { describe, expect, test } from 'vitest';
import { xPost, xStatusId, xVideoNames } from '../src/index.ts';

const v = (w: number, h: number, b: number) => ({
  content_type: 'video/mp4',
  bitrate: b,
  url: `https://video.twimg.com/amplify_video/1/vid/avc1/${w}x${h}/a.mp4?tag=16`,
});
const tweet = (id: string, text: string, media: unknown[]) => ({
  rest_id: id,
  core: { user_results: { result: { core: { screen_name: 'NASA' } } } },
  legacy: { full_text: text, extended_entities: { media } },
});
const answer = {
  data: {
    threaded_conversation_with_injections_v2: {
      instructions: [
        {
          entries: [
            {
              content: {
                itemContent: {
                  tweet_results: {
                    result: tweet('9', 'a reply', [
                      { type: 'photo', media_url_https: 'https://pbs.twimg.com/media/R.jpg' },
                    ]),
                  },
                },
              },
            },
            {
              content: {
                itemContent: {
                  tweet_results: {
                    result: {
                      __typename: 'TweetWithVisibilityResults',
                      tweet: tweet('5', 'Applications are open!\n\nmore https://t.co/abc', [
                        {
                          type: 'video',
                          media_url_https: 'https://pbs.twimg.com/media/P.jpg',
                          original_info: { width: 1920, height: 1080 },
                          video_info: {
                            duration_millis: 40240,
                            variants: [
                              {
                                content_type: 'application/x-mpegURL',
                                url: 'https://video.twimg.com/x.m3u8',
                              },
                              v(480, 270, 288000),
                              v(1920, 1080, 10368000),
                              v(1280, 720, 2176000),
                            ],
                          },
                        },
                        {
                          type: 'photo',
                          media_url_https: 'https://pbs.twimg.com/media/Q.png',
                          original_info: { width: 4000, height: 3000 },
                        },
                      ]),
                    },
                  },
                },
              },
            },
          ],
        },
      ],
    },
  },
};

describe('x', () => {
  test('post ids from status URLs', () => {
    expect(xStatusId('https://x.com/NASA/status/2106061652617568263')).toBe('2106061652617568263');
    expect(xStatusId('https://twitter.com/i/web/status/12/photo/1')).toBe('12');
    expect(xStatusId('https://x.com/NASA/media')).toBeUndefined();
    expect(xStatusId('https://example.com/a/status/1')).toBeUndefined();
  });

  test("the post's own media: every MP4 size best first, then the original picture", () => {
    const p = xPost(answer, '5');
    expect(p?.title).toBe('Applications are open!');
    expect(p?.author).toBe('NASA');
    expect(p?.media).toEqual([
      {
        kind: 'video',
        url: 'https://video.twimg.com/amplify_video/1/vid/avc1/1920x1080/a.mp4?tag=16',
        width: 1920,
        height: 1080,
        duration: 40.24,
        poster: 'https://pbs.twimg.com/media/P.jpg',
        variants: [
          { url: v(1920, 1080, 0).url, width: 1920, height: 1080, bitrate: 10368000 },
          { url: v(1280, 720, 0).url, width: 1280, height: 720, bitrate: 2176000 },
          { url: v(480, 270, 0).url, width: 480, height: 270, bitrate: 288000 },
        ],
      },
      {
        kind: 'image',
        url: 'https://pbs.twimg.com/media/Q?format=png&name=orig',
        width: 4000,
        height: 3000,
      },
    ]);
    expect(xPost(answer, '9')?.media.map((m) => m.kind)).toEqual(['image']);
    expect(xPost(answer, '7')).toBeUndefined();
  });
});

describe('timeline names (plan 102)', () => {
  test("each post's video addresses — playlist and MP4s — carry its words", () => {
    const hls = {
      content_type: 'application/x-mpegURL',
      url: 'https://video.twimg.com/amplify_video/7/pl/AbC.m3u8?tag=16',
    };
    const page = {
      timeline: [
        tweet('7', 'my cat at the door\nhttps://t.co/x', [
          {
            type: 'video',
            media_url_https: 'https://pbs.twimg.com/p.jpg',
            video_info: { variants: [hls, v(720, 1280, 1)] },
          },
        ]),
        tweet('8', 'just words', []),
      ],
    };
    const names = xVideoNames(page);
    expect(names.map((n) => n.path)).toEqual([
      '/amplify_video/7/pl/AbC.m3u8',
      '/amplify_video/1/vid/avc1/720x1280/a.mp4',
    ]);
    expect(new Set(names.map((n) => n.title))).toEqual(new Set(['my cat at the door']));
  });
});
