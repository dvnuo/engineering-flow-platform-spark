import type { Api, VoiceMode, VoiceResult } from '../../api';

// 128 ms per bridge call. The Web Audio graph handles resampling to 16 kHz.
const FRAME = 2048;

/** Accumulates audio render quanta, including the short last frame. */
export function pcmWriter(write: (chunk: string) => void) {
  const bytes = new Uint8Array(FRAME * 2);
  let length = 0;
  const flush = () => {
    if (!length) return;
    const chunk = btoa(String.fromCharCode(...bytes.subarray(0, length)));
    length = 0;
    write(chunk);
  };
  return {
    push(samples: Float32Array) {
      for (const sample of samples) {
        const n = Math.min(32767, Math.max(-32768, Math.round(sample * 32768)));
        bytes[length++] = n & 255;
        bytes[length++] = n >> 8;
        if (length === bytes.length) flush();
      }
    },
    flush,
  };
}

/** Keep typed words and preserve punctuation and spacing supplied by the recognizer. */
export function appendSpeech(text: string, words: string) {
  if (!words.trim()) return text;
  const separate = text && !/[\s，。！？、；：]$/.test(text) && !/^[\s,.!?;:，。！？、；：]/.test(words);
  return text + (separate ? ' ' : '') + words;
}

type VoiceApi = Pick<Api, 'StartVoice' | 'VoiceAudio' | 'StopVoice'>;

/** One recognizer stream. Calls to Wails can finish out of order, so never have two in flight. */
export function voiceStream(
  api: VoiceApi, mode: VoiceMode, result: (value: VoiceResult) => void, failed: (error: unknown) => void,
) {
  // randomUUID is not exposed by older WebKit versions.
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, '0')).join('');
  const ready = api.StartVoice(mode, id);
  let tail = ready;
  let stopping: Promise<void> | undefined;
  let queued = 0;
  let broken = false;
  const fail = (error: unknown) => {
    broken = true;
    failed(error);
  };
  return {
    ready,
    push(chunk: string) {
      if (broken || stopping) return;
      // A slow machine must not accumulate minutes of audio in memory.
      if (queued >= 32) return fail(new Error('voiceBacklog'));
      queued++;
      tail = tail.then(async () => {
        if (!broken) result(await api.VoiceAudio(id, chunk));
        queued--;
      }).catch(fail);
    },
    stop() {
      return stopping ??= tail.then(async () => {
        const last = await api.StopVoice(id);
        if (!broken) result(last);
      });
    },
  };
}
