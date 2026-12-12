// node --test tools/smoke/topic-index.test.mjs
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { serializePastes } from '../../frontend/src/pastedText.ts';
import { serializeQuotes } from '../../frontend/src/quotes.ts';
import { topicQuote } from '../../frontend/src/topics.ts';

// Resolve the frontend's extensionless sibling imports as Vite does.
const hook = registerHooks({
  resolve(name, context, next) {
    return next(/^\.\/\w+$/.test(name) ? name + '.ts' : name, context);
  },
});
const { indexTopics } = await import('../../frontend/src/topicIndex.ts');
hook.deregister();

const message = (n, role, text, ...parts) => ({
  id: 'm' + n, created: n, sessionId: 's', role, completed: n + 1,
  parts: [...(text ? [{ type: 'text', text }] : []), ...parts],
});
const ask = (n, text, ...parts) => message(n, 'user', text, ...parts);
const answer = (n, text, ...parts) => message(n, 'assistant', text, ...parts);
const ids = (topic) => topic.entries.map((e) => e.id);
const report = (n, id, title, text) => ask(n, '', {
  type: 'text', by: 'errand', text: 'Errand ' + id + ' is done.',
  errand: { id, agent: 'worker', title, state: 'done' },
}, { type: 'note', text });

test('switch projects, switch subjects in a project, then go back and follow up without naming it', () => {
  const transcript = [
    ask(1, 'Spark 这次发版还差什么？'), answer(2, '还差一次升级验证。'),
    ask(3, '顺便查一下 Portal 登录为什么超时。'),
    ask(4, '请帮我看看 Spark 登录超时。'),
    ask(5, '说回 Spark 发版，验证过了吗？'), answer(6, '**验证通过**。下一步是发版。'),
    ask(7, '好，上面的建议先做。'), answer(8, '正在发布。'),
  ];
  const before = structuredClone(transcript);
  const topics = indexTopics(transcript);
  assert.deepEqual(topics.map((t) => t.title), ['Spark 发版', 'Spark 登录超时', 'Portal 登录超时']);
  assert.deepEqual(ids(topics[0]), ['m1', 'm2', 'm5', 'm6', 'm7', 'm8']);
  assert.equal(topics[0].id, 'm1');
  assert.equal(topics[0].summary, '正在发布');
  assert.deepEqual(transcript, before);
  assert.deepEqual(indexTopics(transcript.slice(0, 6))[0].summary, '验证通过');
});

test('a shared name does not merge different requests, and a short reply follows the last request', () => {
  const topics = indexTopics([
    ask(1, 'Please help me check the Spark release.'), answer(2, 'The package is ready.'),
    ask(3, 'Could you check Spark installation?'), ask(4, 'Any updates on the Spark release?'),
    ask(5, 'Go ahead.'), ask(6, 'Review billing ticket #41'), ask(7, 'Review billing ticket #42'),
  ]);
  assert.deepEqual(topics.map(ids), [['m7'], ['m6'], ['m1', 'm2', 'm4', 'm5'], ['m3']]);
  assert.equal(topics[2].title, 'Spark release');
});

test('greetings do not create topics and a short Chinese subject can return to one unambiguous discussion', () => {
  const topics = indexTopics([
    ask(1, '你好！'), answer(2, '你好！'), ask(3, '您好！请问发版计划？'),
    ask(4, 'Hi, what is on my calendar?'), ask(5, '发版进展如何？'), ask(6, '为什么？'),
  ]);
  assert.deepEqual(topics.map((t) => t.title), ['发版计划', 'calendar']);
  assert.deepEqual(ids(topics[0]), ['m3', 'm5', 'm6']);
});

test('explicit references take priority, support comparison, and never copy previous excerpts into new ones', () => {
  const history = [ask(1, 'Portal 登录'), answer(2, '请先检查回调地址。'), ask(3, '产品周报'), ask(4, 'Spark 发版')];
  const [release, report, login] = indexTopics(history);
  const next = [
    ...history,
    ask(5, serializeQuotes('产品周报', [topicQuote(login)])),
    ask(6, serializeQuotes('对比一下', [topicQuote(release), topicQuote(login), topicQuote(login)])),
    answer(7, '两边都缺一次验证。'), ask(8, '明天的会议有哪些？'),
  ];
  const index = new Map(indexTopics(next).map((t) => [t.id, t]));
  assert.deepEqual(ids(index.get(login.id)), ['m1', 'm2', 'm5', 'm6', 'm7']);
  assert.deepEqual(ids(index.get(release.id)), ['m4', 'm6', 'm7']);
  assert.deepEqual(ids(index.get(report.id)), ['m3']);
  assert.deepEqual(ids(index.get('m8')), ['m8']);
  assert.equal(topicQuote(index.get(login.id)).match(/Spark topic/g).length, 1);
  assert.equal(indexTopics([ask(1, serializeQuotes('', [topicQuote(release)]))]).length, 0);
});

test('out-of-order errand reports use their receipts or title, never the latest unrelated question', () => {
  const list = [
    ask(1, 'Portal 登录'),
    answer(2, '', { type: 'tool', tool: 'bash', output: 'Handed to portal as errand ab12cd "check redirect". Spark sends its reply later.' }),
    ask(3, '产品周报'), answer(4, '定在周五。'),
    report(5, 'ab12cd', 'check redirect', '以下是助手「portal」的话。\n\n缺少回调地址。'),
    answer(6, '请确认登录回调地址。'), ask(7, '继续。'),
    report(8, 'old', 'Portal 登录', '回调已配置。'),
    report(9, 'unknown', 'Unrelated event', 'No source request.'), answer(10, 'Other report.'),
  ];
  const [login, weekly] = indexTopics(list);
  assert.deepEqual(ids(login), ['m1', 'm5', 'm6', 'm8']);
  assert.deepEqual(ids(weekly), ['m3', 'm4', 'm7']);
  assert.equal(login.summary, '回调已配置');
  assert.equal(weekly.summary, '定在周五');
  assert.equal(login.entries[1].role, 'errand');
  assert.match(login.entries[1].text, /ab12cd.*\s+缺少回调地址/);
  assert.doesNotMatch(topicQuote(login), /Handed to|以下是助手|周五/);
});

test('topic history excludes Spark events, summaries, hidden work, attachments, quotes and pastes', () => {
  const paste = [{ id: 'p', name: 'Pasted text #1', content: 'a pasted item' }];
  const userText = serializePastes(serializeQuotes('查询税率', ['a quotation']), paste) + '\n\n附带的文件：\n- /uploads/a.csv';
  const result = indexTopics([
    ask(1, userText),
    answer(2, '税率是 19%。', { type: 'reasoning', text: 'thinking' }, { type: 'tool', output: 'diagnostics' }),
    { ...answer(3, 'made-up summary'), summary: true },
    ask(4, '', { type: 'text', schedule: { id: 's', name: 'daily' }, text: 'daily' }), answer(5, 'scheduled'),
    ask(6, '', { type: 'text', by: 'system', text: 'other event' }), answer(7, 'from event'),
    ask(8, 'Weekly check.\n\n(Sent by the schedule “weekly”, 2026-01-12 11:54 Mon, Hong Kong time.)'), answer(9, 'older run'),
    ask(10, serializePastes('', paste)), ask(11, '> a quotation'), ask(12, 'Attached files:\n- /uploads/a.csv'),
    ask(13, '/compact'), ask(14, '', { type: 'note', text: 'unmarked old report' }),
  ]);
  assert.equal(result.length, 1);
  assert.deepEqual(result[0].entries.map((e) => e.text), ['查询税率', '税率是 19%。']);
});

test('ordinary password questions stay, but credential lines stay out of titles, summaries and references', () => {
  const topics = indexTopics([
    ask(1, 'Portal 登录密码怎么重置？\npassword=PRIVATE-value'), answer(2, 'API key: PRIVATE-value\n请使用重置链接。'),
    ask(3, 'Authorization: Bearer PRIVATE-value'), ask(4, '密碼：PRIVATE-value'),
    ask(5, 'Token:\nPRIVATE-value'), ask(6, 'https://user:PRIVATE-value@local/path'),
    ask(7, '-----BEGIN PRIVATE KEY-----\nPRIVATE-value\n-----END PRIVATE KEY-----'),
    ask(8, 'Spark 发版'), report(9, 'id', 'Spark 发版', 'Bearer PRIVATE-value\n包已上传。'),
  ]);
  assert.equal(topics.length, 2);
  assert.doesNotMatch(JSON.stringify(topics), /PRIVATE/);
  assert.match(topicQuote(topics[1]), /登录密码/);
  assert.equal(topics[1].summary, '请使用重置链接');
  assert.equal(topics[0].summary, '包已上传');
});

test('a direct reference still reaches an old topic in a long conversation containing similar names', () => {
  const history = Array.from({ length: 1200 }, (_, n) => ask(n, 'Review billing ticket #' + n));
  const [first] = indexTopics(history.slice(0, 1));
  history.push(ask(1200, serializeQuotes('继续。', [topicQuote(first)])));
  const topics = indexTopics(history);
  assert.equal(topics.length, 1200);
  assert.deepEqual(ids(topics[0]), ['m0', 'm1200']);
});
