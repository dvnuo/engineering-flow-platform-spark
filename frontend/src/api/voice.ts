export type VoiceMode = 'standard' | 'accurate';

interface VoicePack {
  installed: boolean;
  /** Selecting a new version can reuse every file already on disk. */
  update?: boolean;
  /** Bytes still needed, or -1 when the Portal doesn't offer this mode. */
  bytes: number;
}

export interface VoiceStatus {
  signedIn: boolean;
  available: boolean;
  standard: VoicePack;
  accurate: VoicePack;
  downloading: boolean;
  done: number;
  total: number;
}

export interface VoiceResult {
  /** Newly completed words only. */
  final: string;
  /** Still being recognized. Never sent or put into undo history. */
  partial: string;
}
