// node --test tools/smoke/app-draft-chat.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { draftProgress, editorDraft } from '../../frontend/src/store/draftChat.ts';

const a = { agent: 'main', id: 'a', folder: 'app-a', session: 'home', starter: true };
const b = { ...a, id: 'b', folder: 'app-b', starter: false };
const state = {
  view: 'agents', panel: 'app', agent: 'main', session: 'home',
  trial: a, making: [a, b], agents: [{ name: 'main', main: true, mainSession: 'home' }],
};
const idle = { permissions: [], questions: [], busy: false };

test('the visible draft determines the target even in a shared conversation', () => {
  assert.equal(editorDraft(state), 'a');
  assert.equal(editorDraft({ ...state, trial: b }), 'b');
  for (const changed of [
    { panel: null }, { panel: 'files' }, { view: 'apps' }, { trial: null },
    { trial: { ...a, agent: 'other' } }, { trial: { ...a, folder: 'unknown' } },
    { agent: 'other' }, { session: 'other' },
  ]) assert.equal(editorDraft({ ...state, ...changed }), undefined);
});

test('old drafts and drafts whose session was removed accept the next message in the new chat', () => {
  const old = { ...state, agents: [{ name: 'main' }], session: '' };
  for (const session of [undefined, '']) {
    const making = [{ ...a, session }];
    assert.equal(editorDraft({ ...old, making }), 'a');
    assert.equal(editorDraft({ ...old, making, session: 'unrelated' }), undefined);
    assert.equal(editorDraft({ ...state, making }), 'a'); // main always reuses its own chat
  }
  assert.equal(editorDraft(old), undefined);
  assert.equal(editorDraft({ ...old, session: 'home' }), 'a');
});

test('only the app owning a shared turn gets the busy or waiting status', () => {
  const working = { ...idle, busy: true, activeApp: 'a' };
  assert.equal(draftProgress(a, working, true), 'working');
  assert.equal(draftProgress(b, working, true), 'preview');
  for (const prompt of [{ permissions: [{}] }, { questions: [{}] }]) {
    const waiting = { ...working, ...prompt, activeApp: 'b' };
    assert.equal(draftProgress(a, waiting, true), 'started');
    assert.equal(draftProgress(b, waiting, true), 'waiting');
  }
  assert.equal(draftProgress(b, { ...idle, busy: true }, true), 'preview');
  assert.equal(draftProgress(b, { ...idle, busy: true }, false), 'working');
});

test('a conversation counts as started even when the assistant has yet to change the starter page', () => {
  assert.equal(draftProgress(a, idle, false), 'started');
  assert.equal(draftProgress({ ...a, session: '' }, idle, false), 'starter');
});
