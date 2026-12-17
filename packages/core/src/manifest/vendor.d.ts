// Minimal typings for the parts of the video.js parsers we use (they ship none).
declare module 'm3u8-parser' {
  export interface HlsKey {
    method: string;
    uri?: string;
    iv?: Uint32Array | Record<string, number>;
  }
  export interface HlsSegment {
    uri: string;
    duration: number;
    byterange?: { length: number; offset: number };
    key?: HlsKey;
    map?: { uri: string; byterange?: { length: number; offset: number } };
    discontinuity?: boolean;
    timeline?: number;
  }
  export interface HlsMediaGroupEntry {
    default?: boolean;
    autoselect?: boolean;
    language?: string;
    uri?: string;
    characteristics?: string;
    forced?: boolean;
  }
  export interface HlsManifest {
    playlists?: { uri: string; attributes: Record<string, unknown> }[];
    mediaGroups?: Record<string, Record<string, Record<string, HlsMediaGroupEntry>>>;
    segments: HlsSegment[];
    targetDuration?: number;
    mediaSequence?: number;
    discontinuityStarts: number[];
    dateRanges?: {
      id?: string;
      class?: string;
      startDate?: string;
      duration?: number;
      scte35Out?: string;
    }[];
    endList?: boolean;
    playlistType?: string;
  }
  export class Parser {
    manifest: HlsManifest;
    push(chunk: string): void;
    end(): void;
  }
}

declare module 'mpd-parser' {
  export interface DashSegment {
    uri: string;
    resolvedUri: string;
    duration: number;
    timeline: number;
    number?: number;
    map?: { uri: string; resolvedUri: string; byterange?: { length: number; offset: number } };
    byterange?: { length: number; offset: number };
  }
  export interface DashPlaylist {
    attributes: {
      NAME?: string;
      BANDWIDTH?: number;
      CODECS?: string;
      RESOLUTION?: { width: number; height: number };
      'FRAME-RATE'?: number;
      AUDIO?: string;
      SUBTITLES?: string;
      lang?: string;
    };
    uri: string;
    resolvedUri?: string;
    segments?: DashSegment[];
    sidx?: {
      uri: string;
      resolvedUri: string;
      byterange: { length: number; offset: number };
      map?: DashSegment['map'];
    };
    contentProtection?: Record<string, { attributes?: Record<string, string>; pssh?: unknown }>;
    discontinuityStarts?: number[];
    endList?: boolean;
    targetDuration?: number;
  }
  export interface DashMediaGroupEntry {
    language?: string;
    default?: boolean;
    autoselect?: boolean;
    uri?: string;
    playlists: DashPlaylist[];
  }
  export interface DashManifest {
    duration?: number;
    endList?: boolean;
    minimumUpdatePeriod?: number;
    playlists: DashPlaylist[];
    mediaGroups: {
      AUDIO?: Record<string, Record<string, DashMediaGroupEntry>>;
      SUBTITLES?: Record<string, Record<string, DashMediaGroupEntry>>;
    };
  }
  export function parse(text: string, options: { manifestUri: string }): DashManifest;
}
