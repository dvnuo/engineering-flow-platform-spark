import assert from 'node:assert/strict';
import { test } from 'node:test';
import { editedWord, readVoiceSettings, rememberEdit, saveVoiceSettings, validCorrection, voiceTerms }
  from '../../frontend/src/components/chat/voicePreferences.ts';
import { voiceRenderer, voiceScript } from '../../frontend/src/components/chat/voiceText.ts';
import { formatVoiceText } from '../../frontend/src/components/chat/voiceFormat.ts';

const data = new Map();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k) => data.get(k) ?? null,
    removeItem: (k) => data.delete(k),
    setItem: (k, v) => data.set(k, v),
  },
});
const profile = (terms, scope = 'first') => voiceTerms({ terms, scope });
const settings = readVoiceSettings('test', false);
const render = async (custom = {}, terms = profile([])) => {
  const options = { ...settings, ...custom };
  return voiceRenderer(options, terms, await voiceScript(options.script), formatVoiceText);
};

test('Portal spelling overrides a default alias, is available offline and clears on refresh', async () => {
  const list = profile([{ term: 'LoriKit', aliases: ['洛里卡'] }, { term: 'DevCloud', aliases: ['dev cloud'] }]);
  assert.deepEqual(profile(null), list);
  assert.equal(profile(null, 'second').some((t) => t.term === 'LoriKit'), false);
  const text = await render({}, list);
  assert.equal(text('启动洛里卡然后打开DEV  CLOUD', true), '启动LoriKit，然后打开DevCloud。');
  assert.equal(text('打开罗里卡', false), '打开Lorica');
  assert.equal(profile([]).some((t) => t.term === 'LoriKit'), false);
  assert.deepEqual(profile(null), profile([]));
});

test('shared and personal aliases respect word boundaries, longest matches and literal code', async () => {
  const text = await render({ punctuation: false, corrections: [
    { from: 'spark plug', to: 'SparkPlug' }, { from: '斯帕克', to: 'Spark UI' }, { from: 'Jira', to: 'JIRA' },
    { from: 'Spark UI', to: 'must not chain' }, { from: 'c++', to: 'C++' },
  ] });
  assert.equal(text('lorica SPARK jen kins ji ra 吉拉系统', false), 'Lorica Spark Jenkins JIRA JIRA系统');
  assert.equal(text('斯帕克 spark plug sparkler sparks c++', true), 'Spark UI SparkPlug sparkler sparks C++');
  const code = 'https://spark.test/jira spark@mail.test abc_spark v1.2.3 \x60jira\x60 JIRA-22 C:\\spark\\jira';
  assert.equal(text(code, true), code);
  assert.equal(text('\uE000 spark', true), '\uE000 Spark');
});

test('Hong Kong speech keeps Cantonese vocabulary and exact names and leaves technical 系 alone', async () => {
  const text = await render({ script: 'hk', corrections: [{ from: '雲端', to: 'Cloud' }] });
  assert.equal(text('两只小企鹅都有嘢食', false), '兩隻小企鵝都有嘢食');
  assert.equal(text('系唔系用詹金斯检查云端系统', false), '係唔係用Jenkins檢查Cloud系統');
  assert.equal(text('有无人知道湾仔活道系点去', false), '有冇人知道灣仔活道係點去');
  assert.equal(text('用spark开会', true), '用Spark開會。');
  assert.equal((await render({ script: 'simplified' }))('開發項目', true), '开发项目。');
  assert.equal((await render())('開發項目', false), '開發項目');
});

test('no punctuation or numbers on partials and no reformatting a protected term', async () => {
  const text = await render({}, profile([{ term: '五月一号', aliases: ['五月项目'] }]));
  assert.equal(text('成本百分之十二', false), '成本百分之十二');
  assert.equal(text('五月项目成本百分之十二', true), '五月一号成本12%。');
  assert.equal((await render({ numbers: false, punctuation: false }))('成本百分之十二', true), '成本百分之十二');
});

test('a full Portal list matches without compiling a giant regular expression', async () => {
  const word = (i) => 'group ' + String(i).padStart(4, '0') + ' word'.repeat(10);
  const entries = Array.from({ length: 256 }, (_, i) => ({
    term: word(9 * i), aliases: Array.from({ length: 8 }, (_, j) => word(9 * i + j + 1)),
  }));
  const text = await render({}, profile(entries, 'large'));
  assert.equal(text(word(2303), false), word(2295));
  assert.equal(text('https://spark.example/jira', true), 'https://spark.example/jira');
  const custom = await render({}, profile([{ term: 'Dev-Hub', aliases: ['dev.hub'] }]));
  assert.equal(custom('dev.hub', true), 'Dev-Hub');
});

test('learning uses a whole corrected word and skips additions, numbers and unrelated rewrites', () => {
  assert.deepEqual(editedWord('打开gitlab。', '打开GitLab。'), { from: 'gitlab', to: 'GitLab' });
  assert.deepEqual(editedWord('check Jenkis.', 'check Jenkins.'), { from: 'Jenkis', to: 'Jenkins' });
  assert.deepEqual(editedWord('查一下发版。', '查一下发布。'), undefined);
  assert.deepEqual(editedWord('试试捷拉。', '试试Jira。'), { from: '捷拉', to: 'Jira' });
  for (const [a, b] of [['time', 'time now'], ['打开', '打开一个'], ['测试', ''], ['123', '234'],
      ['hello', 'hello!'], ['用 Spark', '用 Spark'], ['今天开会', '改成明天，发邮件']]) {
    assert.equal(editedWord(a, b), undefined);
  }
  for (const invalid of ['', 'a\nb', '/undo', '\u200D', 'x'.repeat(65)]) assert.equal(validCorrection(invalid, 'Spark'), false);
});

test('only two matching edits promote a local entry, with per-member scope and an opt-out', async () => {
  const rule = { from: 'devlop', to: 'Develop' };
  const scope = 'member';
  assert.equal(await rememberEdit(scope, true, rule), false);
  assert.equal([...data.values()].some((v) => v.includes('devlop')), false);
  assert.equal(await rememberEdit('someone-else', false, rule), false);
  assert.equal(await rememberEdit(scope, true, rule), true);
  const options = readVoiceSettings(scope, false);
  assert.equal(options.script, 'hk');
  assert.deepEqual(options.corrections, [rule]);
  assert.equal(await rememberEdit(scope, true, rule), false);
  assert.equal((await render(options))('devlop', false), 'Develop');
  saveVoiceSettings(scope, { ...options, corrections: [], learn: false });
  assert.deepEqual(readVoiceSettings(scope, true).corrections, []);
  assert.equal(await rememberEdit(scope, true, rule), false);
  assert.equal(await rememberEdit(scope, true, rule), false);
  assert.deepEqual(readVoiceSettings('someone-else', false).corrections, []);
});
