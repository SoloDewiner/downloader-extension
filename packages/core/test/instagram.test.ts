// Plan 028: Instagram reels/posts — the page's own JSON carries a DASH manifest.
import { describe, expect, test } from 'vitest';
import {
  findInstagramItem,
  instagramCode,
  instagramFromItem,
  instagramGridPosts,
  instagramHighlight,
  instagramManifestUrl,
  instagramPost,
  instagramPreloadNames,
  instagramProfile,
  instagramReel,
  instagramReelFromPage,
  instagramStoryId,
  instagramStoryUser,
  instagramUserStory,
  instagramUserStoryFromPage,
} from '../src/index.ts';

const mpd =
  '<?xml version="1.0"?>\n<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT17.5S"><Period><AdaptationSet><Representation id="1" bandwidth="1" width="720" height="1280"><BaseURL>https://cdn.example/v.mp4</BaseURL></Representation></AdaptationSet></Period></MPD>\n';
const lit = (s: string) => JSON.stringify(s).slice(1, -1).replace(/\//g, '\\/');
// A neighbour post first (as "More posts from …" puts them), then ours.
const neighbour = `{"code":"Other111","caption":{"text":"Not this one"},"user":{"username":"x"},"video_dash_manifest":"${lit(mpd.replace('17.5', '9'))}"}`;
const html = `<script type="application/json">{"other":[${neighbour}]}</script><script type="application/json">{"items":[${neighbour},{"code":"Dd9RyBWBVih","user":{"pk":"1","username":"instagram"},"caption":{"pk":"9","text":"${lit('DIY fish squishy 🐟\n\nmore text')}"},"image_versions2":{"candidates":[{"width":640,"url":"${lit('https://cdn.example/cover.jpg?a=1&b=2')}"}]},"video_dash_manifest":"${lit(mpd)}","comments":[{"text":"nice","user":{"username":"someone"}}]}]}</script>`;

describe('instagram', () => {
  test('shortcodes from reel, post and profile-reel URLs', () => {
    expect(instagramCode('https://www.instagram.com/reel/Dd9RyBWBVih/')).toBe('Dd9RyBWBVih');
    expect(instagramCode('https://www.instagram.com/p/Dd9RyBWBVih/?img_index=1')).toBe(
      'Dd9RyBWBVih',
    );
    expect(instagramCode('https://www.instagram.com/instagram/reel/Dd7CJkhPvHf/')).toBe(
      'Dd7CJkhPvHf',
    );
    expect(instagramCode('https://www.instagram.com/instagram/reels/')).toBeUndefined();
    expect(instagramCode('https://example.com/reel/x/')).toBeUndefined();
  });

  test("a post's manifest, title, author, cover and length come from the page JSON", () => {
    const p = instagramPost(html, 'Dd9RyBWBVih');
    expect(p?.mpd).toBe(mpd);
    expect(p?.title).toBe('DIY fish squishy 🐟');
    expect(p?.author).toBe('instagram');
    expect(p?.thumbnail).toBe('https://cdn.example/cover.jpg?a=1&b=2');
    expect(p?.duration).toBe(17.5);
    expect(instagramPost(html, 'other')).toBeUndefined();
  });

  test('the manifest travels as a data: URL that decodes back to itself', async () => {
    const p = instagramPost(html, 'Dd9RyBWBVih');
    if (!p?.mpd) throw new Error('no post');
    const url = instagramManifestUrl({ mpd: p.mpd });
    expect(url.startsWith('data:application/dash+xml')).toBe(true);
    expect(await (await fetch(url)).text()).toBe(mpd);
  });

  // Plan 077: photos, carousels, stories (shapes as seen in the logged-in app, 2026-10-03).
  const img = (w: number, h: number, name: string) => ({
    width: w,
    height: h,
    url: `https://cdn.example/${name}.jpg`,
  });
  test('a photo post is one picture, the biggest candidate', () => {
    const page = `<script type="application/json">${JSON.stringify({ items: [{ code: 'Ph0to', media_type: 1, original_width: 2000, original_height: 2500, caption: { text: 'bedazzle' }, user: { username: 'instagram' }, image_versions2: { candidates: [img(640, 800, 's'), img(2000, 2500, 'big')] } }] })}</script>`;
    const p = instagramPost(page, 'Ph0to');
    expect(p?.mpd).toBeUndefined();
    expect(p?.media).toEqual([
      { kind: 'image', url: 'https://cdn.example/big.jpg', width: 2000, height: 2500 },
    ]);
    expect(p?.title).toBe('bedazzle');
  });

  test('a carousel lists every picture and video in order', () => {
    const api = {
      items: [
        {
          code: 'Car0',
          pk: '39',
          carousel_media: [
            { media_type: 1, image_versions2: { candidates: [img(1080, 1350, 'one')] } },
            {
              media_type: 2,
              video_versions: [{ width: 720, height: 1280, url: 'https://cdn.example/two.mp4' }],
              image_versions2: { candidates: [img(720, 1280, 'two-cover')] },
            },
            {
              media_type: 2,
              video_dash_manifest: mpd,
              original_width: 720,
              original_height: 1280,
              image_versions2: { candidates: [img(720, 1280, 'three-cover')] },
            },
          ],
          user: { username: 'x' },
        },
      ],
    };
    const item = findInstagramItem(api, { code: 'Car0' });
    const p = item && instagramFromItem(item, 'Car0');
    expect(p?.media.map((m) => m.kind)).toEqual(['image', 'video', 'dash']);
    expect(p?.media[1]).toEqual({
      kind: 'video',
      url: 'https://cdn.example/two.mp4',
      width: 720,
      height: 1280,
    });
    expect(p?.mpd).toBe(mpd);
    expect(p?.title).toBe('Instagram reel by @x');
  });

  test('a story item is found by the id in its URL, not a neighbour', () => {
    expect(
      instagramStoryId('https://www.instagram.com/stories/instagram/3994871258327437143/'),
    ).toBe('3994871258327437143');
    expect(instagramStoryId('https://www.instagram.com/p/x/')).toBeUndefined();
    const reels = {
      reels: {
        '25': {
          items: [
            {
              pk: '111',
              id: '111_25',
              image_versions2: { candidates: [img(1080, 1920, 'first')] },
            },
            {
              pk: '222',
              id: '222_25',
              video_versions: [{ width: 1080, height: 1920, url: 'https://cdn.example/s.mp4' }],
              image_versions2: { candidates: [img(1080, 1920, 'cover')] },
            },
          ],
        },
      },
    };
    const item = findInstagramItem(reels, { pk: '222' });
    expect(item && instagramFromItem(item, '222')?.media).toEqual([
      { kind: 'video', url: 'https://cdn.example/s.mp4', width: 1080, height: 1920 },
    ]);
  });

  test('a highlight is its reel: every frame, by the reel id in the URL', () => {
    expect(
      instagramHighlight('https://www.instagram.com/stories/highlights/18029499352961095/'),
    ).toBe('highlight:18029499352961095');
    const api = {
      data: {
        xdt_api__v1__feed__reels_media__connection: {
          edges: [
            {
              node: {
                id: 'highlight:1',
                items: [{ pk: '9', image_versions2: { candidates: [img(1, 1, 'no')] } }],
              },
            },
            {
              node: {
                id: 'highlight:2',
                title: "what's new",
                user: { username: 'instagram' },
                items: [
                  {
                    pk: '5',
                    user: { username: 'instagram' },
                    image_versions2: { candidates: [img(1080, 1920, 'a')] },
                  },
                  {
                    pk: '6',
                    video_versions: [
                      { width: 720, height: 1280, url: 'https://cdn.example/b.mp4' },
                    ],
                  },
                ],
              },
            },
          ],
        },
      },
    };
    const p = instagramReel(api, 'highlight:2');
    expect(p?.media.map((m) => m.kind)).toEqual(['image', 'video']);
    expect(p?.title).toBe("what's new — story by @instagram");
    expect(instagramReel(api, 'highlight:3')).toBeUndefined();
  });

  test("a user's story at /stories/<user>/ is that user's reel (plan 077)", () => {
    expect(instagramStoryUser('https://www.instagram.com/stories/natgeo/')).toBe('natgeo');
    expect(instagramStoryUser('https://www.instagram.com/stories/natgeo/3712/')).toBeUndefined();
    expect(instagramStoryUser('https://www.instagram.com/stories/highlights/')).toBeUndefined();
    const api = {
      reels: {
        '111': {
          id: '111',
          user: { username: 'someone' },
          items: [{ pk: '1', image_versions2: { candidates: [img(1080, 1920, 'x')] } }],
        },
        '787132': {
          id: '787132',
          user: { username: 'natgeo' },
          items: [
            { pk: '2', image_versions2: { candidates: [img(1080, 1920, 'n')] } },
            {
              pk: '3',
              video_versions: [{ width: 720, height: 1280, url: 'https://cdn.example/s.mp4' }],
            },
          ],
        },
      },
    };
    const p = instagramUserStory(api, 'natgeo');
    expect(p?.code).toBe('story:natgeo');
    expect(p?.media.map((m) => m.kind)).toEqual(['image', 'video']);
    expect(p?.title).toBe('story by @natgeo');
    expect(instagramUserStory(api, 'nobody')).toBeUndefined();
    const page = `<script type="application/json">${JSON.stringify(api)}</script>`;
    expect(instagramUserStoryFromPage(page, 'natgeo')?.media).toHaveLength(2);
  });

  test('a highlight opened directly is read from the page JSON', () => {
    const page = `<script type="application/json">${JSON.stringify({ x: { id: 'highlight:7', title: 'tips', items: [{ pk: '1', user: { username: 'a' }, image_versions2: { candidates: [img(1080, 1920, 'p')] } }] } })}</script>`;
    expect(instagramReelFromPage(page, 'highlight:7')?.title).toBe('tips — story by @a');
    expect(instagramReelFromPage(page, 'highlight:8')).toBeUndefined();
  });
});

describe('profile pages (plan 090)', () => {
  test('profile URLs, not other pages', () => {
    expect(instagramProfile('https://www.instagram.com/nasa/')).toBe('nasa');
    expect(instagramProfile('https://www.instagram.com/nasa/reels/')).toBe('nasa');
    expect(instagramProfile('https://www.instagram.com/explore/')).toBeUndefined();
    expect(instagramProfile('https://www.instagram.com/p/Abc/')).toBeUndefined();
  });

  test('every preloadable file named by its post: MP4s, DASH picture and sound', () => {
    const mpd =
      '<MPD><Period><AdaptationSet contentType="video"><Representation><BaseURL>https://c.fbcdn.net/o1/v/v1.mp4?a=1&amp;b=2</BaseURL></Representation></AdaptationSet>' +
      '<AdaptationSet contentType="audio"><Representation><BaseURL>https://c.fbcdn.net/o1/v/a1.mp4?x=1</BaseURL></Representation></AdaptationSet></Period></MPD>';
    const answer = {
      data: {
        items: [
          {
            code: 'C1',
            caption: { text: 'Saturn rings\nmore' },
            image_versions2: { candidates: [{ url: 'https://c.fbcdn.net/cover.jpg' }] },
            carousel_media: [
              { image_versions2: { candidates: [{ url: 'https://c.fbcdn.net/p1.jpg' }] } },
              {
                video_dash_manifest: mpd,
                image_versions2: { candidates: [{ url: 'https://c.fbcdn.net/p2.jpg' }] },
              },
            ],
          },
          {
            code: 'C2',
            caption: { text: 'Launch' },
            video_versions: [{ url: 'https://c.fbcdn.net/o1/v/m.mp4?z=1' }],
          },
        ],
      },
    };
    expect(instagramPreloadNames(answer)).toEqual([
      { path: '/o1/v/v1.mp4', title: 'Saturn rings (2)', thumbnail: 'https://c.fbcdn.net/p2.jpg' },
      {
        path: '/o1/v/a1.mp4',
        title: 'Saturn rings (2) (sound)',
        thumbnail: 'https://c.fbcdn.net/p2.jpg',
      },
      { path: '/o1/v/m.mp4', title: 'Launch' },
    ]);
  });

  test('plan 091: every post of an answer, in order; other owners left out; sizes as variants', () => {
    const answer = {
      data: {
        edges: [
          {
            node: {
              code: 'G1',
              user: { username: 'nasa' },
              caption: { text: 'Launch' },
              video_duration: 12.5,
              video_versions: [
                { url: 'https://c.fbcdn.net/v/small.mp4', width: 360, height: 640 },
                { url: 'https://c.fbcdn.net/v/big.mp4', width: 720, height: 1280 },
                { url: 'https://c.fbcdn.net/v/big2.mp4', width: 720, height: 1280 },
              ],
              image_versions2: { candidates: [{ url: 'https://c.fbcdn.net/c1.jpg' }] },
            },
          },
          {
            node: {
              code: 'G2',
              user: { username: 'nasa' },
              caption: { text: 'Moon' },
              image_versions2: {
                candidates: [{ url: 'https://c.fbcdn.net/moon.jpg', width: 1080, height: 1350 }],
              },
            },
          },
          {
            node: {
              code: 'G3',
              user: { username: 'someoneelse' },
              image_versions2: { candidates: [{ url: 'https://c.fbcdn.net/x.jpg' }] },
            },
          },
          { node: { code: 'G1', video_versions: [{ url: 'https://c.fbcdn.net/v/dup.mp4' }] } },
        ],
      },
    };
    const posts = instagramGridPosts(answer, 'nasa');
    expect(posts.map((p) => [p.code, p.title, p.duration])).toEqual([
      ['G1', 'Launch', 12.5],
      ['G2', 'Moon', undefined],
    ]);
    expect(posts[0]?.media).toEqual([
      {
        kind: 'video',
        url: 'https://c.fbcdn.net/v/big.mp4',
        width: 720,
        height: 1280,
        variants: [
          { url: 'https://c.fbcdn.net/v/big.mp4', width: 720, height: 1280 },
          { url: 'https://c.fbcdn.net/v/small.mp4', width: 360, height: 640 },
        ],
      },
    ]);
    expect(posts[1]?.media[0]?.kind).toBe('image');
    // a tagged tab lists other people's posts too
    expect(instagramGridPosts(answer).map((p) => p.code)).toEqual(['G1', 'G2', 'G3']);
  });
});
