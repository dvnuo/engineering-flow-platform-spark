// node --test tools/smoke/topic-picker.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { topicMatches, topicQuery } from '../../frontend/src/components/chat/topicQuery.ts';

const atEnd = (s) => topicQuery(s, s.length);

test('a topic is offered at a bare hash, after Chinese words or punctuation, and before a preserved suffix', () => {
  assert.deepEqual(atEnd('#'), { start: 0, end: 1, query: '' });
  assert.deepEqual(atEnd('继续＃发版'), { start: 2, end: 5, query: '发版' });
  assert.deepEqual(atEnd('先看，#Spark'), { start: 3, end: 9, query: 'Spark' });
  const text = '📌 Compare #Portal with billing';
  const { start, end, query } = topicQuery(text, text.indexOf(' with'));
  assert.equal(query, 'Portal');
  assert.equal(text.slice(0, start) + text.slice(end), '📌 Compare  with billing');
});

test('hashes for source code, links, issue numbers and headings remain plain text', () => {
  for (const text of [
    'C#', 'PR #345', 'https://example.org/a#section', '##', '# Heading', '#! /bin/sh',
    '`go #build', '```sh\n#comment', '~~~sh\n#comment', 'path/#index', 'a\\#escaped',
  ]) assert.equal(atEnd(text), undefined, text);
  assert.equal(atEnd('```sh\n#comment\n```\n#billing').query, 'billing');
});

test('search looks beyond recent topics, ranks titles above summaries and preserves recency within matches', () => {
  const topics = Array.from({ length: 10 }, (_, i) => ({ title: 'Topic ' + i, summary: 'billing' }));
  const late = { title: 'Work on Billing', summary: 'deployed' };
  const first = { title: 'Billing', summary: 'review' };
  topics.push(late, first);
  assert.deepEqual(topicMatches(topics, ''), topics.slice(0, 8));
  assert.deepEqual(topicMatches(topics, 'bILL'), [first, late, ...topics.slice(0, 10)]);
  assert.deepEqual(topicMatches(topics, 'deploy'), [late]);
  assert.deepEqual(topicMatches(topics, '不存在'), []);
});
