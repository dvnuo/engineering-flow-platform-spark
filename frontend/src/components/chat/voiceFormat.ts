/**
 * Local rules for a final utterance. Never translate a word or guess a missing
 * digit. Private-use characters are opaque names supplied by the caller.
 */
const digits: Record<string, string> = {
  零: '0', 〇: '0', 幺: '1', 一: '1', 二: '2', 两: '2', 兩: '2', 三: '3', 四: '4',
  五: '5', 六: '6', 七: '7', 八: '8', 九: '9', 廿: '2十', 卅: '3十', 萬: '万', 億: '亿',
};
const units: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
const numberChars = '[0-9零〇幺一二两兩三四五六七八九十百千万萬亿億廿卅]';

function integer(input: string): string | undefined {
  const raw = input.replace(/[^\d]/g, (s) => digits[s] ?? s);
  if (/^\d+$/.test(raw)) return raw; // preserve leading zeroes in IDs
  if (!raw || raw.length > 24) return;
  for (const [name, scale] of [['亿', 1e8], ['万', 1e4]] as const) {
    if (!raw.includes(name)) continue;
    const [high, low, extra] = raw.split(name);
    if (extra != null || !high || /^[1-9]$/.test(low)) return;
    const a = Number(integer(high)), b = low ? Number(integer(low)) : 0;
    const value = a * scale + b;
    return Number.isSafeInteger(value) && b < scale ? String(value) : undefined;
  }
  let sum = 0, last = 10000, n = '', zero = false;
  for (const ch of raw) {
    if (ch === '0' && !n) {
      zero = true;
    } else if (/\d/.test(ch)) {
      if (n) return; // refuse ambiguous ranges such as 两三百
      n = ch;
    } else {
      const unit = units[ch];
      if (!unit || unit >= last || (!n && (sum || unit !== 10))) return;
      sum += Number(n || 1) * unit;
      last = unit;
      n = '';
      zero = false;
    }
  }
  // 一百二 can mean 102 or 120. Only resolve an explicit 一百零二 or 一百二十.
  return n && last > 10 && !zero ? undefined : String(sum + Number(n));
}

const clockNumber = '(' + numberChars + '{1,4})';
const clock = new RegExp('(?<!星期|礼拜|禮拜|周|週)' + clockNumber + '[点點](半|正|钟|鐘|一刻|三刻|' + clockNumber + '分(?![钟鐘贝貝之])(?:' + clockNumber + '秒)?)', 'g');
const numeral = new RegExp('(百分之)?([负負]?)(' + numberChars + '+)((?:[点點.]' + numberChars + '+)*)', 'g');
const currencyBefore = /(?:人民币|人民幣|港币|港幣|美元|美金|欧元|歐元|\b(?:cny|hkd|usd)|[¥￥$])\s*$/i;
const timeBefore = /(?:早上|上午|中午|下午|下晝|晚上|凌晨|今晚|聽朝|听朝|朝早|晏晝|晏昼|夜晚|今日|今天|明天|明日|明早|听日|聽日|每日|每天|定在|改到|约在|約在|时间是|時間係)$/;
const idBefore = /(?:编号|編號|号码|號碼|電話|电话|手機|手机|验证码|驗證碼|工單|工单|訂單|订单|尾号|尾號|版本|端口|埠號|分機|分机|单号|單號|编号为|序號|序号|密码|密碼|\b(?:id|pr|issue|port|version))\s*(?:号|號)?(?:是|为|為|係|系)?[ \t:：]*$/i;
const unitAfter = /^(?:元|塊|块|蚊|美元|人民币|人民幣|港币|港幣|港元|美金|英镑|英鎊|欧元|歐元|公里|千米|厘米|公分|毫米|公斤|千克|毫克|毫升|公升|平方|立方|摄氏度|攝氏度|度|米|克|斤|升|分钟|分鐘|秒|小时|小時|毫秒|天|周|个月|個月|次|条|條|张|張|台|份|件|页|頁|行|章|项|項|步|字节|位数|位數|个|個|人|倍|%|％|[kmg]i?b\b|ms\b|km\b)/i;

function chineseNumbers(text: string): string {
  const timed = text.replace(clock, (full, hours, suffix, mins, seconds) => {
    const h = Number(integer(hours));
    const m = mins ? Number(integer(mins)) : ({ 半: 30, 一刻: 15, 三刻: 45 } as Record<string, number>)[suffix] ?? 0;
    const s = seconds ? Number(integer(seconds)) : 0;
    if (!(h >= 0 && h < 24 && m >= 0 && m < 60 && s >= 0 && s < 60)) return full;
    return h + ':' + String(m).padStart(2, '0') + (seconds ? ':' + String(s).padStart(2, '0') : '');
  });
  return timed.replace(numeral, (full, percent, sign, whole: string, tail: string, i: number) => {
    const left = timed.slice(Math.max(0, i - 32), i);
    const right = timed.slice(i + full.length, i + full.length + 24);
    const n = integer(whole);
    if (!n || /^(?:公司|科技|集团|集團|银行|銀行|重工|生肖|假期|劳动节|勞動節)/.test(right)) return full;
    const serial = idBefore.test(left);
    // Keep the scale separate: 三点五万元 = 3.5万元, never 3.50000元.
    const scale = tail.match(/[万萬亿億]$/)?.[0] ?? '';
    const decimal = scale ? tail.slice(0, -1) : tail;
    if (/[百千万萬亿億]/.test(decimal)) return full;
    const fraction = decimal ? decimal.slice(1).split(/[点點.]/).map(integer) : [];
    if (fraction.some(p => !p) || (fraction.length > 1 && !serial)) return full;
    if (percent) return scale ? full : (sign ? '-' : '') + [n, ...fraction].join('.') + '%';
    if (/(?:星期|礼拜|禮拜|周|週)$/.test(left)) return full;
    if (!sign && timeBefore.test(left.trimEnd()) && Number(n) < 24) {
      if (!tail && /^[点點]/.test(right)) return n;
      if (/^[点點]/.test(tail) && fraction.length === 1 && Number(fraction[0]) < 60 &&
          !scale && !unitAfter.test(right)) return n + ':' + String(fraction[0]).padStart(2, '0');
    }
    const date = /^年/.test(right) && /^[12]\d{3}$/.test(n)
      || /^月/.test(right) && Number(n) > 0 && Number(n) <= 12 && (/年$/.test(left) || /^月[零〇一二三四五六七八九十廿卅\d份]/.test(right))
      || /^[日号號]/.test(right) && Number(n) > 0 && Number(n) <= 31 && /(?:月|日期|今天|明天|今日|聽日|听日)$/.test(left);
    const sequence = /^[零〇幺一二三四五六七八九]{4,}$/.test(whole) && /^[\s:：]*$/.test(left) && (!right || /^[\s，。,.!?！？]/.test(right));
    if (!serial && !date && !sequence && !currencyBefore.test(left)) {
      if (/^(?:天地|行业|行業|步骤|步驟|项目|項目|页面|頁面)/.test(right)) return full;
      if (!unitAfter.test(right.trimStart()) &&
        !(fraction.length && (/价格|價格|價錢|数值|數值|温度|溫度|等于|等於/.test(left) || !left && !right))) return full;
      if (/^[一二两兩三四五六七八九]{2,3}$/.test(whole)) return full;
      if (whole === '一' && !tail && /^(?:个|個|行人|天到晚|次性|步到位|人一|件事|天比|块儿)/.test(right)) return full;
    }
    return (sign ? '-' : '') + [n, ...fraction].join('.') + scale;
  });
}

const enDigits = ['zero','one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve',
  'thirteen','fourteen','fifteen','sixteen','seventeen','eighteen','nineteen'];
const enTens = ['twenty','thirty','forty','fifty','sixty','seventy','eighty','ninety'];
const enWord = '(?:' + enDigits.concat(enTens, 'hundred', 'oh').join('|') + ')';
const enNumber = new RegExp('\\b' + enWord + '(?:[ -](?:(?:point|and) )?' + enWord + '){0,15}\\b', 'gi');

function englishNumbers(text: string): string {
  return text.replace(enNumber, (phrase, i: number) => {
    const left = text.slice(Math.max(0, i - 32), i), right = text.slice(i + phrase.length, i + phrase.length + 24);
    const serial = /\b(?:id|code|number|issue|pr|port|version|build|pin|phone)(?: is)?[ :]+$/i.test(left);
    const month = /\b(?:january|february|march|april|may|june|july|august|september|october|november|december) $/i.test(left);
    if (!serial && !month && !/^ (?:percent|dollars?|euros?|pounds?|seconds?|minutes?|hours?|kilometers?|miles?|meters?|kilograms?|degrees?|[kmg]b|ms|km|am|pm)\b/i.test(right)) return phrase;
    const [whole, after, extra] = phrase.toLowerCase().split(' point ');
    const digit = (word: string) => word === 'oh' ? 0 : enDigits.indexOf(word);
    const words: string[] = whole.split(/[ -]/);
    const decimals: number[] = after ? after.split(/[ -]/).map(digit) : [];
    if (extra != null || decimals.some(n => n < 0 || n > 9)) return phrase;
    const suffix = after ? '.' + decimals.join('') : '';
    if (serial && words.every(w => digit(w) >= 0 && digit(w) < 10)) return words.map(digit).join('') + suffix;
    if (!after && /^ (?:am|pm)\b/i.test(right) && words.length > 1 && digit(words[0]) > 0 && digit(words[0]) <= 12) {
      const hour = digit(words.shift()!);
      const tens = enTens.indexOf(words[0]);
      const min = tens >= 0 ? (tens + 2) * 10 : digit(words[0]);
      const unit = words.length === 2 ? digit(words[1]) : 0;
      if (words.length > 2 || min < 0 || min >= 60 || unit < 0 || unit > 9 || words.length === 2 && min && tens < 0) return phrase;
      return hour + ':' + String(min + unit).padStart(2, '0');
    }
    let n = 0;
    if (words[1] === 'hundred' && digit(words[0]) > 0 && digit(words[0]) < 10) {
      n = digit(words[0]) * 100;
      words.splice(0, words[2] === 'and' ? 3 : 2);
    }
    const tens = enTens.indexOf(words[0]);
    if (tens >= 0) {
      n += (tens + 2) * 10;
      words.shift();
    }
    if (words.length > 1 || words.length && (digit(words[0]) < 0 || (tens >= 0 && digit(words[0]) >= 10))) return phrase;
    n += words.length ? digit(words[0]) : 0;
    if (month && (n < 1 || n > 31 || after)) return phrase;
    return String(n) + suffix;
  }).replace(/\b(\d+(?:\.\d+)?) percent\b/gi, '$1%');
}

const spoken: Record<string, string> = {
  逗号: '，', 逗號: '，', 句号: '。', 句號: '。', 顿号: '、', 頓號: '、', 问号: '？', 問號: '？',
  冒号: '：', 冒號: '：', 分号: '；', 分號: '；', 感叹号: '！', 感嘆號: '！', 感歎號: '！', 驚嘆號: '！',
  comma: ',', 'full stop': '.', 'question mark': '?', 'exclamation point': '!', 'exclamation mark': '!', semicolon: ';', colon: ':', period: '.',
};
const command = /[ \t]{0,12}((?:逗|句|顿|頓|问|問|冒|分|感叹|感嘆|感歎|驚嘆)[号號][ \t]{0,12}|\b(?:comma|full stop|question mark|exclamation (?:point|mark)|semicolon|colon|period(?=$))\b)/gi;
const question = /(?:吗|嗎|呢|咩|嘛|咗未|好未|完未|得未|掂未|未呀|未啊|未吖|未呢|吖嘛|好吗|好嗎)[”’"'）)\]」』]*$|(?:有冇|係咪|系咪|怎[么麼樣样]|为什[么麼]|為什麼|几[点时多]|幾[點時多]|哪[里个裡個]|[點点][解樣样做算睇]|邊[個度]|边[个度]|乜[嘢野]|什[麼么]|能不能|可不可以|是不是|有没有|有沒有|可唔可以|得唔得|好唔好|行不行|[係系]唔[係系]|使唔使|需唔需要)/;
const englishQuestion = /^(?:how|what|why|which|where|when|who|whose|can|could|will|would|should|do|does|did|are|is|was|were|am|has|have|may)\b/i;
const endMark = /[.!?,;:。！？、，；：…][”’"'）)\]」』]*$/;

function punctuate(text: string, original: string): string {
  const result = text.replace(command, (match, word, i: number) => {
    const mark = spoken[word.trim().toLowerCase()];
    const before = text.slice(Math.max(0, i - 24), i);
    const after = text.slice(i + match.length, i + match.length + 18);
    if (!mark || !before || /(?:[个個的用是叫写寫]|\b(?:a|an|the|grace|trial|time|billing|reporting|this|last|that|same))$/i.test(before) ||
        /^(?:分隔|字符|符号|符號|键|鍵|键盘|表示|怎[么麼]|[- ]separated)/i.test(after)) return match;
    // Some recognizers transcribe both a command and its punctuation.
    return before.endsWith(mark) || after.startsWith(mark) ? '' : mark;
  }).replace(/([^，。！？、；：,.!?;:\s]{2})([ \t]*)(然后|然後|但是|所以|不过|不過|跟住|仲有)(?=[^，。！？、；：,.!?;:\s]{2})/g, '$1，$2$3')
    .replace(/([a-z0-9\uE000-\uF8FF])([ \t]+)(then|but|however)(?= [a-z\uE000-\uF8FF])/gi, '$1,$2$3');
  if (!result || endMark.test(result)) return result;
  const last = result.split(/[。！？!?]|\. +/).at(-1)?.trim() || result;
  const chinese = /\p{Script=Han}/u.test(last) ||
    (!/[a-z]/i.test(last) && /\p{Script=Han}/u.test(original));
  const ask = question.test(last) || englishQuestion.test(last);
  return result + (chinese ? (ask ? '？' : '。') : (ask ? '?' : '.'));
}

/** Apply optional writing conventions to finalized speech only. */
export function formatVoiceText(text: string, options: { punctuation: boolean; numbers: boolean }): string {
  if ((!options.punctuation && !options.numbers) || !text.trim()) return text;
  // In the app these are already protected by voiceRenderer. A literal passed
  // directly also must not gain a terminal dot or have its payload rewritten.
  if (/\x60|(?:https?:\/\/|www\.)/i.test(text)) return text;
  let result = text.trim();
  if (options.numbers) result = englishNumbers(chineseNumbers(result));
  if (options.punctuation) result = punctuate(result, text);
  return result;
}
