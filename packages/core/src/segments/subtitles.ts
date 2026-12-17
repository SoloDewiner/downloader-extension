// Subtitle sidecars: a WebVTT/SRT file, or an HLS playlist of WebVTT segments merged into one
// file (later segments lose their header; cue order is kept).

/** Joins WebVTT segment bodies under one header. */
export function mergeVtt(parts: string[]): string {
  const cues: string[] = [];
  let header = 'WEBVTT';
  parts.forEach((raw, i) => {
    const text = raw.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
    const split = text.indexOf('\n\n');
    const head = split < 0 ? text : text.slice(0, split);
    const body = split < 0 ? '' : text.slice(split + 2);
    if (!head.startsWith('WEBVTT')) {
      cues.push(text.trim());
      return;
    }
    // X-TIMESTAMP-MAP describes one segment's MPEG-TS mapping; it can't describe the merge.
    if (i === 0)
      header = head
        .split('\n')
        .filter((l) => !l.startsWith('X-TIMESTAMP-MAP'))
        .join('\n');
    if (body.trim()) cues.push(body.trim());
  });
  return `${header}\n\n${cues.join('\n\n')}\n`;
}

/** Extension for a subtitle body: vtt, srt, or ttml. */
export function subtitleExt(text: string): 'vtt' | 'srt' | 'ttml' {
  const t = text.replace(/^﻿/, '').trimStart();
  if (t.startsWith('WEBVTT')) return 'vtt';
  if (t.startsWith('<')) return 'ttml';
  return 'srt';
}

/** WebVTT → SubRip (plan 060): numbered cues, comma milliseconds, no styling blocks or tags. */
export function vttToSrt(vtt: string): string {
  const text = vtt.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const blocks = text.split(/\n{2,}/);
  const out: string[] = [];
  const time = (t: string) => {
    // "mm:ss.mmm" or "hh:mm:ss.mmm" → "hh:mm:ss,mmm"
    const [hms, ms = '000'] = t.trim().split('.') as [string, string?];
    const parts = hms.split(':');
    while (parts.length < 3) parts.unshift('00');
    return `${parts.map((p) => p.padStart(2, '0')).join(':')},${ms.padEnd(3, '0').slice(0, 3)}`;
  };
  for (const block of blocks) {
    const lines = block.split('\n').filter((l) => l.length);
    const at = lines.findIndex((l) => l.includes('-->'));
    if (at < 0) continue; // header, NOTE, STYLE, REGION
    const [start, rest = ''] = (lines[at] as string).split('-->');
    const end = rest.trim().split(/\s+/)[0] ?? '';
    const body = lines
      .slice(at + 1)
      .map((l) => l.replace(/<(?!\/?[biu]>)[^>]+>/g, ''))
      .join('\n')
      .trim();
    if (!body) continue;
    out.push(`${out.length + 1}\n${time(start ?? '')} --> ${time(end)}\n${body}`);
  }
  return `${out.join('\n\n')}\n`;
}

/** SubRip → WebVTT: a header and dot milliseconds. */
export function srtToVtt(srt: string): string {
  const text = srt.replace(/^﻿/, '').replace(/\r\n?/g, '\n').trim();
  const body = text
    .split(/\n{2,}/)
    .map((b) =>
      b
        .split('\n')
        .filter((l, i) => !(i === 0 && /^\d+$/.test(l.trim())))
        .map((l) => (l.includes('-->') ? l.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2') : l))
        .join('\n'),
    )
    .join('\n\n');
  return `WEBVTT\n\n${body}\n`;
}

const entities = (s: string) =>
  s
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(Number.parseInt(n, 16)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

const stamp = (ms: number) => {
  const t = Math.max(0, Math.round(ms));
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(Math.floor(t / 3_600_000))}:${p(Math.floor(t / 60_000) % 60)}:${p(Math.floor(t / 1000) % 60)}.${p(t % 1000, 3)}`;
};

/** "00:01:02.500", "62.5s", "1500ms" or plain seconds → milliseconds. */
function clock(v: string | undefined): number | undefined {
  if (!v) return undefined;
  const c = /^(?:(\d+):)?(\d+):(\d+(?:[.,]\d+)?)$/.exec(v.trim());
  if (c)
    return (Number(c[1] ?? 0) * 3600 + Number(c[2]) * 60 + Number(c[3]?.replace(',', '.'))) * 1000;
  const n = /^(\d+(?:\.\d+)?)(ms|s)?$/.exec(v.trim());
  return n ? Number(n[1]) * (n[2] === 'ms' ? 1 : 1000) : undefined;
}

/**
 * XML captions → WebVTT (plan 097): YouTube's own formats (`<p t d>` in milliseconds with word
 * spans, `<text start dur>` in seconds) and TTML (`<p begin end|dur>`). Rolling captions overlap
 * in the source: a cue ends where the next begins. Undefined when the XML carries no cue.
 */
export function xmlToVtt(xml: string): string | undefined {
  const cues: { start: number; end: number; text: string }[] = [];
  const attr = (attrs: string, name: string) =>
    new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attrs)?.[1];
  for (const m of xml.matchAll(/<(p|text)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/g)) {
    const attrs = m[2] ?? '';
    const seconds = m[1] === 'text';
    const t = attr(attrs, 't');
    const start =
      t !== undefined
        ? Number(t)
        : seconds
          ? Number(attr(attrs, 'start')) * 1000
          : clock(attr(attrs, 'begin'));
    if (start === undefined || Number.isNaN(start)) continue;
    const d = attr(attrs, 'd');
    const dur =
      d !== undefined
        ? Number(d)
        : seconds
          ? Number(attr(attrs, 'dur')) * 1000
          : clock(attr(attrs, 'dur'));
    const end = clock(attr(attrs, 'end')) ?? start + (dur && !Number.isNaN(dur) ? dur : 2000);
    const text = entities((m[3] ?? '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ''))
      .split('\n')
      .map((l) => l.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .join('\n');
    if (text) cues.push({ start, end, text });
  }
  if (!cues.length) return undefined;
  cues.sort((a, b) => a.start - b.start);
  const body = cues.map((c, i) => {
    const next = cues[i + 1];
    const end = next && next.start > c.start && next.start < c.end ? next.start : c.end;
    return `${stamp(c.start)} --> ${stamp(end)}\n${c.text}`;
  });
  return `WEBVTT\n\n${body.join('\n\n')}\n`;
}
