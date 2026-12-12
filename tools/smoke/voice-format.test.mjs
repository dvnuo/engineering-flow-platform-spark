// node --test tools/smoke/voice-format.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatVoiceText as format } from '../../frontend/src/components/chat/voiceFormat.ts';

const marks = { numbers: false, punctuation: true };
const nums = { numbers: true, punctuation: false };
const both = { numbers: true, punctuation: true };

function check(options, examples) {
  for (const [source, expected] of examples) {
    const actual = format(source, options);
    assert.equal(actual, expected, source);
    assert.equal(format(actual, options), expected, 'second pass on ' + actual);
  }
}

test('formatting is opt-in, with independent preferences', () => {
  const raw = '  有十二个任务  ';
  check({ numbers: false, punctuation: false }, [[raw, raw]]);
  check(nums, [[raw, '有12个任务']]);
  check(marks, [[raw, '有十二个任务。']]);
  check(both, [[raw, '有12个任务。'], ['', ''], [' \t', ' \t'], ['第一行\n  第二行', '第1行\n  第2行。']]);
});

test('language-sensitive final marks, questions and commas', () => {
  check(marks, [
    ['要先部署吗', '要先部署吗？'],
    ['怎么做', '怎么做？'],
    ['先看日志然后修复问题但是别提交', '先看日志，然后修复问题，但是别提交。'],
    ['帮我检查一下 API', '帮我检查一下 API。'],
    ['呢個功能有冇問題', '呢個功能有冇問題？'],
    ['幫我睇下呢個 PR', '幫我睇下呢個 PR。'],
    ['睇吓先跟住開會得唔得', '睇吓先，跟住開會得唔得？'],
    ['係咪做完未', '係咪做完未？'],
    ['你點睇', '你點睇？'],
    ['Can you check the logs', 'Can you check the logs?'],
    ['compile then deploy', 'compile, then deploy.'],
    ['已经完成。', '已经完成。'],
    ['他说「好！」', '他说「好！」'],
    ['等等…', '等等…'],
    ['finished!', 'finished!'],
    ['等等，', '等等，'],
  ]);
});

test('spoken marks are distinct from discussion of punctuation', () => {
  check(marks, [
    ['你好 逗号 大家好 句号', '你好，大家好。'],
    ['完成未問號', '完成未？'],
    ['你好句号。', '你好。'],
    ['結果冒號成功感嘆號', '結果：成功！'],
    ['hello comma world full stop', 'hello, world.'],
    ['how are you question mark', 'how are you?'],
    ['use a comma here', 'use a comma here.'],
    ['extend the trial period', 'extend the trial period.'],
    ['请写一个问号', '请写一个问号。'],
    ['请用逗号分隔', '请用逗号分隔。'],
  ]);
});

test('dates, times, Cantonese expressions and numeric identifiers', () => {
  check(nums, [
    ['二零二六年十二月十三号下午两点零五分', '2026年12月13号下午2:05'],
    ['十二月廿三日朝早九點半', '12月23日朝早9:30'],
    ['聽日朝早十點一刻', '聽日朝早10:15'],
    ['星期三下午三点开会', '星期三下午3点开会'],
    ['今晚七点四十五见', '今晚7:45见'],
    ['星期五九點鐘', '星期五9:00'],
    ['三点十五分五秒', '3:15:05'],
    ['验证码零一二三四五', '验证码012345'],
    ['電話號碼係九八七六五四三二', '電話號碼係98765432'],
    ['版本二点三点一', '版本2.3.1'],
    ['端口八零八零', '端口8080'],
    ['零二三四五六七八九零一二三四五六七八九', '0234567890123456789'],
  ]);
});

test('explicit measurements, amounts and percentages', () => {
  check(nums, [
    ['兩百五十蚊', '250蚊'],
    ['廿五個任務', '25個任務'],
    ['一万零三百二十元', '10320元'],
    ['港幣三千五百', '港幣3500'],
    ['預算三點五萬元', '預算3.5萬元'],
    ['百分之3.5', '3.5%'],
    ['路程三點五公里', '路程3.5公里'],
    ['摄氏负三点零五度', '摄氏-3.05度'],
    ['提升百分之零点五', '提升0.5%'],
    ['增长百分之二十三点五', '增长23.5%'],
    ['百分之九十九', '99%'],
    ['第十三台服务器', '第13台服务器'],
    ['前十二个文件', '前12个文件'],
    ['one hundred and five dollars', '105 dollars'],
    ['increase by twenty five point five percent', 'increase by 25.5%'],
    ['code zero one two oh', 'code 0120'],
    ['version two point five', 'version 2.5'],
    ['meet at three pm', 'meet at 3 pm'],
    ['meet on July twenty three at four thirty five pm', 'meet on July 23 at 4:35 pm'],
    ['eight oh five am', '8:05 am'],
  ]);
});

test('leave names, idioms, literal code and ambiguous readings alone', () => {
  for (const text of [
    '等一会', '我有一点信心', '星期一', '礼拜三', '五一快乐', '十二生肖', '一个项目',
    '三一重工', '三五科技', '五一公司', '一件事', '一行人', '一百二元', '两三个小时',
    'OneDrive', 'OnePlus', 'one more thing', 'Twenty One Pilots',
    'https://example.org/十二个', '\x60echo twenty percent\x60', 'v1.2.3', 'PR_One_Two',
  ]) assert.equal(format(text, nums), text);
});

test('opaque terms are not modified and still participate in sentence boundaries', () => {
  check(both, [
    ['幫我睇下 \ue000 有冇兩個錯誤', '幫我睇下 \ue000 有冇2個錯誤？'],
    ['请检查 \ue000 和 \uf8ff', '请检查 \ue000 和 \uf8ff。'],
    ['百分之十二', '12%。'],
    ['Can you check \uf8ff', 'Can you check \uf8ff?'],
    ['wait twenty five minutes then call \ue111', 'wait 25 minutes, then call \ue111.'],
    ['二十個任務然後交俾 \ueaaa', '20個任務，然後交俾 \ueaaa。'],
  ]);
});
