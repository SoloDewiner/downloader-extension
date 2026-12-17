// Plan 062: Pinterest pins from the page's own JSON — both shapes it has shipped (Redux state,
// relay responses), picked by pin id among related pins.
import { describe, expect, test } from 'vitest';
import { pinterestPin, pinterestPinId, pinterestVideoNames } from '../src/sites/pinterest.ts';

const script = (data: unknown, attrs = 'type="application/json"') =>
  `<script ${attrs}>${JSON.stringify(data)}</script>`;

describe('pinterestPinId', () => {
  test('pin URLs on any Pinterest domain, with or without a slug', () => {
    expect(pinterestPinId('https://www.pinterest.com/pin/123456789/')).toBe('123456789');
    expect(pinterestPinId('https://de.pinterest.de/pin/some-slug--987/')).toBe('987');
    expect(pinterestPinId('https://pinterest.co.uk/pin/42')).toBe('42');
    expect(pinterestPinId('https://www.pinterest.com/ideas/')).toBeUndefined();
    expect(pinterestPinId('https://example.com/pin/1/')).toBeUndefined();
  });
});

describe('pinterestPin', () => {
  test('Redux state: the video pin by id (MP4 first), not the related pin', () => {
    const html = script(
      {
        initialReduxState: {
          pins: {
            '111': {
              id: '111',
              title: 'A related pin',
              images: {
                orig: { url: 'https://i.pinimg.com/originals/r.jpg', width: 10, height: 10 },
              },
            },
            '222': {
              id: '222',
              grid_title: 'Cat jumps',
              images: {
                '236x': { url: 'https://i.pinimg.com/236x/c.jpg', width: 236, height: 420 },
                orig: { url: 'https://i.pinimg.com/originals/c.jpg', width: 720, height: 1280 },
              },
              videos: {
                video_list: {
                  V_HLSV4: {
                    url: 'https://v1.pinimg.com/videos/hls/c.m3u8',
                    width: 720,
                    height: 1280,
                    duration: 15000,
                  },
                  V_720P: {
                    url: 'https://v1.pinimg.com/videos/mc/720p/c.mp4',
                    width: 720,
                    height: 1280,
                    duration: 15000,
                  },
                  V_EXP3: {
                    url: 'https://v1.pinimg.com/videos/mc/expMp4/c_t3.mp4',
                    width: 360,
                    height: 640,
                  },
                },
              },
            },
          },
        },
      },
      'id="__PWS_INITIAL_PROPS__" type="application/json"',
    );
    const pin = pinterestPin(html, '222');
    expect(pin?.title).toBe('Cat jumps');
    expect(pin?.videos[0]).toEqual({
      url: 'https://v1.pinimg.com/videos/mc/720p/c.mp4',
      kind: 'file',
      width: 720,
      height: 1280,
      duration: 15,
    });
    expect(pin?.videos.at(-1)?.kind).toBe('hls');
    // A video pin's picture is its cover, not a separate download.
    expect(pin?.images).toEqual([]);
    expect(pin?.thumbnail).toBe('https://i.pinimg.com/originals/c.jpg');
  });

  test('relay response: an image pin at its original size', () => {
    const html =
      script({ unrelated: true }) +
      script(
        {
          response: {
            data: {
              v3GetPinQuery: {
                data: {
                  entityId: '333',
                  title: '',
                  description: 'Autumn living room ideas for a small flat',
                  imageSpec_orig: {
                    url: 'https://i.pinimg.com/originals/a.jpg',
                    width: 1000,
                    height: 1500,
                  },
                  imageSpec_236x: {
                    url: 'https://i.pinimg.com/236x/a.jpg',
                    width: 236,
                    height: 354,
                  },
                },
              },
            },
          },
        },
        'data-relay-response="true" type="application/json"',
      );
    const pin = pinterestPin(html, '333');
    expect(pin).toMatchObject({
      id: '333',
      title: 'Autumn living room ideas for a small flat',
      videos: [],
      images: [{ url: 'https://i.pinimg.com/originals/a.jpg', width: 1000, height: 1500 }],
    });
  });

  test('story pin: each page’s video or picture', () => {
    const html = script({
      pin: {
        id: '444',
        title: 'Recipe',
        images: {
          orig: { url: 'https://i.pinimg.com/originals/cover.jpg', width: 600, height: 900 },
        },
        story_pin_data: {
          pages: [
            {
              blocks: [
                {
                  video: {
                    video_list: {
                      V_EXP7: { url: 'https://v.pinimg.com/s1.mp4', width: 720, height: 1280 },
                    },
                  },
                },
              ],
            },
            {
              blocks: [
                {
                  image: {
                    images: {
                      originals: {
                        url: 'https://i.pinimg.com/originals/s2.jpg',
                        width: 900,
                        height: 1600,
                      },
                    },
                  },
                },
              ],
            },
          ],
        },
      },
    });
    const pin = pinterestPin(html, '444');
    expect(pin?.videos.map((v) => v.url)).toEqual(['https://v.pinimg.com/s1.mp4']);
    expect(pin?.images.map((i) => i.url)).toEqual(['https://i.pinimg.com/originals/s2.jpg']);
  });

  test('relay shape seen live (2026-10-03): images_orig without a size, videos null', () => {
    const html = script({
      data: {
        v3GetPinQueryv2: {
          data: {
            __typename: 'Pin',
            title: 'Import Pinterest Recipes',
            videoStatus: null,
            videos: null,
            id: 'UGluOjE4Mjk1ODgwMzU5Njk5Mjg0Mg==',
            entityId: '182958803596992842',
            pinJoin: { seoRelatedInterests: [{ name: 'Dessert Recipes' }] },
            images_orig: {
              __typename: 'ImageDetails',
              url: 'https://i.pinimg.com/originals/7d/bb.jpg',
            },
            seoAltText: 'an image of a web page with food on it',
            images_136x136: {
              height: 136,
              width: 136,
              url: 'https://i.pinimg.com/136x136/7d/bb.jpg',
            },
          },
        },
      },
    });
    expect(pinterestPin(html, '182958803596992842')).toEqual({
      id: '182958803596992842',
      title: 'Import Pinterest Recipes',
      videos: [],
      images: [{ url: 'https://i.pinimg.com/originals/7d/bb.jpg' }],
      thumbnail: 'https://i.pinimg.com/originals/7d/bb.jpg',
    });
  });

  test('pin JSON as the argument of a JS call (seen live: no JSON script tag)', () => {
    const data = {
      data: {
        entityId: '555',
        title: 'Taco Pizza',
        images_orig: { url: 'https://i.pinimg.com/originals/t.jpg' },
      },
    };
    const html = `<script nonce="">window.__PWS_RELAY_REGISTER_COMPLETED_REQUEST__('k{}', ${JSON.stringify(data)});</script>`;
    expect(pinterestPin(html, '555')?.images[0]?.url).toBe('https://i.pinimg.com/originals/t.jpg');
  });

  test('no pin with that id → undefined', () => {
    expect(pinterestPin(script({ pins: {} }), '999')).toBeUndefined();
  });
});

describe('pinterestVideoNames (plan 102)', () => {
  test('every video pin in a grid answer names its files by path', () => {
    const answer = {
      resource_response: {
        data: {
          results: [
            {
              id: '1',
              grid_title: 'Honey garlic noodles',
              images: {
                orig: { url: 'https://i.pinimg.com/originals/n.jpg', width: 9, height: 16 },
              },
              videos: {
                video_list: {
                  V_HLSV4: {
                    url: 'https://v1.pinimg.com/videos/iht/hls/aa/n.m3u8',
                    width: 720,
                    height: 1280,
                  },
                  V_720P: {
                    url: 'https://v1.pinimg.com/videos/mc/720p/aa/n.mp4',
                    width: 720,
                    height: 1280,
                  },
                },
              },
            },
            {
              id: '2',
              title: 'A picture pin',
              images: { orig: { url: 'https://i.pinimg.com/originals/p.jpg' } },
            },
            {
              id: '3',
              videos: {
                video_list: { V_HLSV4: { url: 'https://v1.pinimg.com/videos/iht/hls/bb/x.m3u8' } },
              },
            },
          ],
        },
      },
    };
    expect(pinterestVideoNames(answer)).toEqual([
      {
        path: '/videos/mc/720p/aa/n.mp4',
        title: 'Honey garlic noodles',
        thumbnail: 'https://i.pinimg.com/originals/n.jpg',
      },
      {
        path: '/videos/iht/hls/aa/n.m3u8',
        title: 'Honey garlic noodles',
        thumbnail: 'https://i.pinimg.com/originals/n.jpg',
      },
    ]);
  });
});

describe('pinterestPin: two copies of one pin (plan 102)', () => {
  test('the copy with the video wins over a picture-only copy, in another script too', () => {
    const light = {
      pins: { '9': { id: '9', images: { orig: { url: 'https://i.pinimg.com/originals/d.jpg' } } } },
    };
    const full = {
      x: {
        id: '9',
        closeup_unified_description: 'A pup at sunset',
        images: { orig: { url: 'https://i.pinimg.com/originals/d.jpg' } },
        videos: {
          video_list: {
            V_720P: {
              url: 'https://v1.pinimg.com/videos/iht/expMp4/d_720w.mp4',
              width: 720,
              height: 1280,
            },
          },
        },
      },
    };
    for (const html of [script({ a: light, b: full }), script(light) + script(full)]) {
      const pin = pinterestPin(html, '9');
      expect(pin?.videos.map((v) => v.url)).toEqual([
        'https://v1.pinimg.com/videos/iht/expMp4/d_720w.mp4',
      ]);
      expect(pin?.title).toBe('A pup at sunset');
    }
  });
});

test('"Pin on <board>" filler loses to the description (plan 102)', () => {
  const html = script({
    p: {
      id: '7',
      title: '',
      seo_title: 'Pin on Social',
      seoAltText: 'a white dog sitting on grass',
      description: 'The sunset and my pup',
      videos: { video_list: { V_720P: { url: 'https://v1.pinimg.com/videos/x_720w.mp4' } } },
    },
  });
  expect(pinterestPin(html, '7')?.title).toBe('The sunset and my pup');
});
