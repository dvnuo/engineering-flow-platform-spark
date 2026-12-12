// The browser demo only simulates downloading the optional models. It never
// publishes the microphone signal or claims to have recognized any speech.
import type { Api, VoiceStatus } from '../api';
import { emit, sleep } from './core';

export function demoVoice(signedIn: () => boolean): Pick<Api, 'VoiceStatus' | 'VoiceVocabulary' | 'PrepareVoice' | 'CancelVoiceDownload' | 'StartVoice' | 'VoiceAudio' | 'StopVoice'> {
  let standard = false;
  let accurate = false;
  let job: { total: number; done: number } | undefined;
  const status = (): VoiceStatus => ({
    signedIn: signedIn(), available: signedIn(),
    standard: { installed: standard, bytes: standard ? 0 : signedIn() ? 200 << 20 : -1 },
    accurate: { installed: accurate, bytes: accurate ? 0 : signedIn() ? (standard ? 160 : 360) << 20 : -1 },
    downloading: !!job, done: job?.done ?? 0, total: job?.total ?? 0,
  });
  return {
    async VoiceStatus() { return status(); },
    async VoiceVocabulary() {
      return signedIn() ? { scope: 'demo-member', terms: [{ term: 'DevCloud', aliases: ['dev cloud'] }] } : { scope: 'demo-local', terms: [] };
    },
    async PrepareVoice(mode) {
      const transfer = { total: status()[mode].bytes, done: 0 };
      job = transfer;
      for (let i = 1; i <= 10; i++) {
        await sleep(120);
        if (job !== transfer) return;
        transfer.done = i * transfer.total / 10;
        emit('voice:status', status());
      }
      standard = true;
      if (mode === 'accurate') accurate = true;
      job = undefined;
      emit('voice:status', status());
    },
    async CancelVoiceDownload() { job = undefined; emit('voice:status', status()); },
    async StartVoice() { throw new Error('Speech recognition requires the desktop app.'); },
    async VoiceAudio() { return { final: '', partial: '' }; },
    async StopVoice() { return { final: '', partial: '' }; },
  };
}
