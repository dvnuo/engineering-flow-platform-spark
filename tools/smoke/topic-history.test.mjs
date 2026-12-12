// node --test tools/smoke/topic-history.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { organizeTopics, parseTopicChanges, readTopicQuote, topicQuote } from '../../frontend/src/topics.ts';
import { serializeQuotes, splitQuotes } from '../../frontend/src/quotes.ts';

const turn = (created, role, text) => ({ id: 'msg_' + created, role, text, created });
const topic = (title, ...entries) => ({ id: entries[0].id, title, entries, summary: entries.at(-1).text });
const launch = topic('Spark 发版', turn(1, 'member', '还差什么？'), turn(2, 'assistant', '升级验证。'));
const login = topic('Portal 登录', turn(3, 'member', '为什么登录超时？'), turn(4, 'errand', '回调地址有误。'));
const ideas = topic('界面', turn(5, 'member', '第二栏还能放什么？'));

test('topic references survive the same round trip as queued messages, ordinary quotes and commands', () => {
  const quotes = [topicQuote(launch), 'a separate quote', topicQuote(login)];
  for (const text of ['把这两项写进周报。', '/review draft']) {
    const result = splitQuotes(serializeQuotes(text, quotes));
    assert.deepEqual(result, { text, quotes });
    assert.deepEqual(result.quotes.map(readTopicQuote), [
      { id: launch.id, title: launch.title }, undefined, { id: login.id, title: login.title },
    ]);
  }
  assert.equal(readTopicQuote('# Portal 登录'), undefined);
  assert.match(quotes[0], /升级验证/);
  assert.doesNotMatch(quotes[0], /回调地址/);
  assert.match(quotes[2], /Errand report.*回调地址/);
});

test('long topics keep their origin, the latest report, question and conclusion with a bounded quote', () => {
  const long = topic('Release', ...launch.entries, turn(3, 'errand', 'code 403'), turn(4, 'member', 'fix it'),
    ...Array.from({ length: 500 }, (_, i) => turn(i + 5, 'assistant', '😀'.repeat(1500) + ' end ' + i)));
  const quote = topicQuote(long);
  assert.match(quote, /还差什么/);
  assert.match(quote, /code 403/);
  assert.match(quote, /fix it/);
  assert.match(quote, /end 499$/);
  assert.ok(Array.from(quote).length < 2200);
  assert.ok(quote.isWellFormed());
});

test('only preferences are stored, and are applied to the current transcript without modifying it', () => {
  const index = [ideas, login, launch];
  const original = structuredClone(index);
  const edits = parseTopicChanges(JSON.stringify({
    msg_1: { title: '  Windows\n升级 ', pinned: true },
    msg_3: { archived: true },
  }));
  const list = organizeTopics(index, edits);
  assert.deepEqual(list.map((t) => t.title), ['Windows 升级', '界面', 'Portal 登录']);
  assert.ok(list[2].archived);
  assert.equal(readTopicQuote(topicQuote(list[0])).id, launch.id);
  assert.deepEqual(index, original);
  for (const bad of [null, '{', '[]', '{"msg_1":null}', '{"msg_1":{"title":2,"pinned":"true"}}']) {
    assert.deepEqual(organizeTopics(index, parseTopicChanges(bad)).map((t) => t.title), index.map((t) => t.title));
  }
});

test('merging follows chains, deduplicates shared turns and stays safe on rewind or corrupt preferences', () => {
  const common = turn(6, 'assistant', 'Compare both');
  const list = [{ ...ideas, entries: [...ideas.entries, common], summary: common.text },
    { ...login, entries: [...login.entries, common] }, launch];
  const changes = { msg_5: { mergeInto: 'msg_3' }, msg_3: { mergeInto: 'msg_1' } };
  const merged = organizeTopics(list, changes);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].title, launch.title);
  assert.equal(merged[0].summary, common.text);
  assert.deepEqual(merged[0].entries.map((e) => e.created), [1, 2, 3, 4, 5, 6]);
  assert.equal(organizeTopics([ideas], changes)[0].id, ideas.id);
  assert.equal(organizeTopics(list, { ...changes, msg_1: { mergeInto: 'msg_5' } }).length, 3);
});
