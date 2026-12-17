// Output filenames: a user template (settings, plan 014) filled from the media and page, then
// made safe for every OS. Groups whose tokens are empty vanish: "{title} [{height}p]" → "title".

export interface FilenameFields {
  title?: string;
  height?: number;
  width?: number;
  site?: string;
  date?: string;
  id?: string;
  /** The saved sound's language, as a word ("Spanish"): see `languageLabel`. */
  language?: string;
  ext: string;
}

export const DEFAULT_TEMPLATE = '{title} [{height}p]';

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** Removes characters no filesystem accepts, collapses whitespace, trims dots/spaces. */
export function sanitize(name: string, max = 150): string {
  let s = name
    // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (s.length > max) s = s.slice(0, max).trim();
  if (!s || RESERVED.test(s)) s = `video${s ? `-${s}` : ''}`;
  return s;
}

/** Fills a template; `[…]`/`(…)` groups with an empty token are dropped whole. */
export function renderFilename(template: string, f: FilenameFields): string {
  const value = (token: string): string => {
    const v = (f as unknown as Record<string, unknown>)[token];
    return v === undefined || v === null || v === '' ? '' : String(v);
  };
  const groups = template.replace(/[[(][^[\]()]*[\])]/g, (group) => {
    const tokens = [...group.matchAll(/\{(\w+)\}/g)].map((m) => m[1] ?? '');
    return tokens.some((t) => !value(t)) ? '' : group;
  });
  const filled = groups.replace(/\{(\w+)\}/g, (_, t: string) => value(t));
  // Plan 095: a known audio language is always in the name — a dub and its original must not
  // share one. A template without {language} gets it at the end.
  const tagged =
    f.language && !template.includes('{language}') ? `${filled} [${f.language}]` : filled;
  const base = sanitize(tagged) || 'video';
  return `${base}.${f.ext.replace(/[^a-z0-9]/gi, '') || 'mp4'}`;
}

/**
 * A language code as the word a file name carries: "es" → "Spanish", "pt-BR" → "Portuguese
 * (Brazil)". Unknown codes fall back to the track's own name, then the code; no code, or
 * "und", is no language.
 */
export function languageLabel(lang?: string, name?: string): string | undefined {
  const code = lang?.trim();
  if (!code || /^(und|zxx|mul|mis)$/i.test(code)) return undefined;
  try {
    const word = new Intl.DisplayNames(['en'], {
      type: 'language',
      languageDisplay: 'standard',
    }).of(code);
    if (word && word.toLowerCase() !== code.toLowerCase()) return word;
  } catch {
    // not a well-formed tag: the track's own name, below
  }
  return name?.trim() || code;
}

/** Title fallback chain: media title → page title → last URL path segment. */
export function titleFor(url: string, ...candidates: (string | undefined)[]): string {
  for (const c of candidates) if (c?.trim()) return c.trim();
  try {
    const last = new URL(url).pathname.split('/').filter(Boolean).at(-1) ?? '';
    return decodeURIComponent(last).replace(/\.[a-z0-9]{2,4}$/i, '') || 'video';
  } catch {
    return 'video';
  }
}

/**
 * First fallback when the browser rejects a name ("Invalid filename"): the same words without
 * the invisible characters it refuses (zero-width joiners in Persian/Arabic text, direction
 * marks) and without `~`. Returns the name unchanged when there is nothing to remove.
 */
export function plainFilename(name: string): string {
  const dot = name.lastIndexOf('.');
  const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  const plain = base
    .replace(/[\u200b-\u200f\u202a-\u202e\u202f\u205f\u2060\uFEFF]/gu, '')
    .replace(/[\p{Cf}\p{Co}\p{Cn}~]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  return plain ? `${sanitize(plain)}${ext}` : name;
}

/**
 * The same base name carrying `ext` (plan 127). A trailing media type is replaced; anything
 * else is kept as part of the name, so "Episode.7" does not lose its ".7" to a ".mp4".
 */
export function withType(name: string, ext: string): string {
  const type = ext.replace(/[^a-z0-9]/gi, '') || 'mp4';
  const m = /^(.*)\.([a-z0-9]{1,5})$/i.exec(name);
  const base = m && MEDIA_TYPES.has((m[2] ?? '').toLowerCase()) ? (m[1] as string) : name;
  return `${base}.${type}`;
}

const MEDIA_TYPES = new Set([
  'mp4',
  'm4v',
  'm4a',
  'mov',
  'webm',
  'mkv',
  'flv',
  'avi',
  'ts',
  'm2ts',
  '3gp',
  'mp3',
  'aac',
  'ogg',
  'oga',
  'ogv',
  'opus',
  'wav',
  'flac',
  'vtt',
  'srt',
  'ass',
  'php',
  'aspx',
  'html',
  'htm',
  'js',
]);

/** ASCII-only fallback for systems that reject the name ("Invalid filename"). */
export function asciiFilename(name: string): string {
  const dot = name.lastIndexOf('.');
  const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  const folded = base
    .normalize('NFKD')
    .replace(/[\u2010-\u2015]/g, '-')
    .replace(/[\u200b-\u200f\u202a-\u202e\u202f\u205f\u2060\uFEFF]/gu, '')
    .replace(/[^\x20-\x7e]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return `${sanitize(folded || 'video')}${ext}`;
}

/** "Videos/Anime" + name → "Videos/Anime/name" (a subfolder of Downloads; unsafe parts dropped). */
export function inFolder(name: string, folder: string): string {
  const parts = folder
    .split(/[\\/]+/)
    .map((p) =>
      // biome-ignore lint/suspicious/noControlCharactersInRegex: dropping control characters is the point
      p.trim().replace(/[<>:"|?*\u200b-\u200f\u202a-\u202e\u202f\u205f\u2060\u0000-\u001f]/g, ''),
    )
    .filter((p) => p && p !== '.' && p !== '..');
  return parts.length ? `${parts.join('/')}/${name}` : name;
}
