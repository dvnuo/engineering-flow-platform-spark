// node --test tools/smoke/voice.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendSpeech, pcmWriter, voiceStream } from '../../frontend/src/components/chat/voiceSession.ts';

test('mono Web Audio samples are clipped to signed little-endian PCM and the last frame is flushed once', () => {
  const chunks = [];
  const writer = pcmWriter((data) => chunks.push(Buffer.from(data, 'base64')));
  writer.push(new Float32Array(128));
  writer.push(new Float32Array(1920));
  writer.push(new Float32Array([-2, -1, -0.5, 0, 0.5, 1, 2]));
  assert.equal(chunks.length, 1);
  writer.flush();
  writer.flush();
  assert.deepEqual(chunks.map((data) => data.length), [4096, 14]);
  assert.deepEqual(Array.from({ length: 7 }, (_, i) => chunks[1].readInt16LE(2 * i)),
    [-32768, -32768, -16384, 0, 16384, 32767, 32767]);
});

test('a completed phrase preserves edits, including Chinese, Cantonese, English, and punctuation', () => {
  assert.equal(appendSpeech('', '唔好 merge'), '唔好 merge');
  assert.equal(appendSpeech('draft', '唔好 merge'), 'draft 唔好 merge');
  assert.equal(appendSpeech('GitHub ', 'PR'), 'GitHub PR');
  assert.equal(appendSpeech('请看\n', 'this PR'), '请看\nthis PR');
  assert.equal(appendSpeech('请看', '，先别发'), '请看，先别发');
  assert.equal(appendSpeech('开始。', '下一句。'), '开始。下一句。');
  assert.equal(appendSpeech('draft', ' '), 'draft');
});

test('audio is serialized, the final frame precedes stop, duplicate stops and late frames are ignored', async () => {
  const calls = [];
  const results = [];
  let token;
  let release;
  const first = new Promise((resolve) => { release = resolve; });
  const api = {
    async StartVoice(mode, session) { token = session; calls.push(mode); },
    async VoiceAudio(session, pcm) {
      assert.equal(token, session);
      calls.push(pcm);
      if (pcm === 'a') await first;
      return { partial: pcm, final: '' };
    },
    async StopVoice(session) {
      assert.equal(token, session);
      calls.push('stop');
      return { final: '唔好 merge', partial: '' };
    },
  };
  const stream = voiceStream(api, 'accurate', (r) => results.push(r), assert.fail);
  await stream.ready;
  stream.push('a');
  stream.push('b');
  const stopped = stream.stop();
  assert.equal(stopped, stream.stop());
  stream.push('late');
  await Promise.resolve();
  assert.deepEqual(calls, ['accurate', 'a']);
  release();
  await stopped;
  assert.deepEqual(calls, ['accurate', 'a', 'b', 'stop']);
  assert.deepEqual(results.map((r) => r.final), ['', '', '唔好 merge']);
});

test('a failed bridge call cancels queued audio, closes the recognizer and reports one error', async () => {
  const calls = [];
  const failures = [];
  const stream = voiceStream({
    async StartVoice() {},
    async VoiceAudio(_, pcm) { calls.push(pcm); throw new Error('device lost'); },
    async StopVoice() { calls.push('stop'); return { final: 'ignore', partial: '' }; },
  }, 'standard', assert.fail, (e) => failures.push(e.message));
  await stream.ready;
  stream.push('a');
  stream.push('b');
  await stream.stop();
  assert.deepEqual(calls, ['a', 'stop']);
  assert.deepEqual(failures, ['device lost']);
});

test('recognition cannot buffer unlimited microphone data', async () => {
  const errors = [];
  const stream = voiceStream({
    async StartVoice() {},
    async VoiceAudio() { assert.fail('abandoned queue'); },
    async StopVoice() { return { final: '', partial: '' }; },
  }, 'standard', assert.fail, (e) => errors.push(e.message));
  await stream.ready;
  for (let i = 0; i < 1000; i++) stream.push('signal');
  await stream.stop();
  assert.deepEqual(errors, ['voiceBacklog']);
});
