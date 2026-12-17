// Plan 060: subtitles saved on their own — VTT ⇄ SRT.
import { describe, expect, test } from 'vitest';
import { srtToVtt, vttToSrt, xmlToVtt } from '../src/segments/subtitles.ts';
import { captionUrl } from '../src/sites/youtube.ts';

const VTT = `WEBVTT
Kind: captions

STYLE
::cue { color: yellow }

NOTE a note

intro
00:01.500 --> 00:03.000 align:start
<v Anna>Hello <i>there</i></v>

01:02:03.250 --> 01:02:05.000
Line one
Line two
`;

test('VTT → SRT: numbered, comma milliseconds, hours padded, tags dropped but b/i/u kept', () => {
  expect(vttToSrt(VTT)).toBe(
    '1\n00:00:01,500 --> 00:00:03,000\nHello <i>there</i>\n\n2\n01:02:03,250 --> 01:02:05,000\nLine one\nLine two\n',
  );
});

test('SRT → VTT and back keeps the cues', () => {
  const srt = '1\n00:00:01,500 --> 00:00:03,000\nHi\n\n2\n00:00:04,000 --> 00:00:05,000\nBye\n';
  const vtt = srtToVtt(srt);
  expect(vtt).toBe(
    'WEBVTT\n\n00:00:01.500 --> 00:00:03.000\nHi\n\n00:00:04.000 --> 00:00:05.000\nBye\n',
  );
  expect(vttToSrt(vtt)).toBe(srt);
});

// Plan 097: his Chrome got YouTube's XML (the page's caption address already said fmt=srv3) and
// the file was saved as it came.
describe('XML captions become WebVTT', () => {
  test('YouTube word-timed XML: rolling lines end where the next begins, empty lines dropped', () => {
    const xml = `<?xml version="1.0" encoding="utf-8" ?><timedtext format="3">
<body>
<p t="0" d="5480" w="1"><s>Hello</s><s t="440"> guys.</s></p>
<p t="1870" d="3610" w="1" a="1">
</p>
<p t="1880" d="5400" w="1"><s>about</s><s t="360"> Kimi &amp; K3</s></p>
</body></timedtext>`;
    expect(xmlToVtt(xml)).toBe(
      'WEBVTT\n\n00:00:00.000 --> 00:00:01.880\nHello guys.\n\n00:00:01.880 --> 00:00:07.280\nabout Kimi & K3\n',
    );
  });
  test('seconds-based XML and TTML', () => {
    expect(xmlToVtt('<transcript><text start="1.5" dur="2">It&#39;s on</text></transcript>')).toBe(
      "WEBVTT\n\n00:00:01.500 --> 00:00:03.500\nIt's on\n",
    );
    expect(
      xmlToVtt(
        '<tt><body><div><p begin="00:01:02.500" end="00:01:04.000">One<br/>two</p></div></body></tt>',
      ),
    ).toBe('WEBVTT\n\n00:01:02.500 --> 00:01:04.000\nOne\ntwo\n');
    expect(xmlToVtt('<html><body>nothing</body></html>')).toBeUndefined();
  });
  test('a caption address that already names a format asks for WebVTT once', () => {
    expect(captionUrl('https://y.test/api/timedtext?v=1&fmt=srv3&lang=en')).toBe(
      'https://y.test/api/timedtext?v=1&lang=en&fmt=vtt',
    );
    expect(captionUrl('https://y.test/api/timedtext?v=1&lang=en&fmt=srv3')).toBe(
      'https://y.test/api/timedtext?v=1&lang=en&fmt=vtt',
    );
    expect(captionUrl('https://y.test/api/timedtext?v=1')).toBe(
      'https://y.test/api/timedtext?v=1&fmt=vtt',
    );
  });
});
