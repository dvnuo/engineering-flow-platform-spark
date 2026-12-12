// The main assistant's topics, rebuilt from the visible conversation. The
// member's first message names a topic and gives it its stable identity.
// A reply may update one, but never starts one by itself.
import type { Message } from './api';
import { shorten } from './errandDoing';
import { errandEvent } from './errandEvents';
import { splitPastes } from './pastedText';
import { splitQuotes } from './quotes';
import { runEvents } from './scheduleNotes';
import { readTopicQuote, type Topic, type TopicEntry } from './topics';

const textOf = (m: Message) => m.parts.filter((p) => p.type === 'text').map((p) => p.text ?? '').join('').trim();
const files = /(?:^|\n\n)(?:Attached files:|附带的文件：|附帶的檔案：)(?:\n- \/[^\n]+)+$/;

// Don't repeat obvious credentials in a sidebar, or send them back with
// a reference. The conversation itself is left untouched. Keep ordinary
// questions about logins, password resets and configuring API keys.
const credential = /(?:password|passwd|passphrase|passcode|pwd|secret|token|api[ _-]?key|access[ _-]?key|authorization|cookie|密码|密碼|口令|令牌|密钥|密鑰|金鑰)["'*\x60\s]*(?:[:：=]|是|为|為|係|\bis\b)/i;
const token = /(?:\b(?:bearer|basic)\s+[\w.+~/-]{6,}|\b(?:gh[pousr]_|github_pat_|glpat-|sk[-_]|xox[abprs]-)[\w-]{12,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{6,}|:\/\/[^\s/:@]+:[^\s/]+@|(?:密码|密碼|口令|令牌|密钥|密鑰|金鑰|api[ _-]?key)\s+[!-~]{6,})/i;
function safeText(text: string): string {
  if (!credential.test(text) && !token.test(text) && !text.includes('PRIVATE KEY')) return text;
  if (/-----BEGIN [A-Z ]*PRIVATE KEY/.test(text)) return '';
  return text.split(/\r?\n/).filter((line, i, lines) =>
    !credential.test(line) && !token.test(line) && !(i && /[:：=]\s*$/.test(lines[i - 1]) && credential.test(lines[i - 1]))
  ).join('\n').trim();
}

// Keep the member's wording, minus greetings, a request to look into
// something, and trailing punctuation. Limit work even for a pasted log.
function line(text: string): string {
  return text.slice(0, 500).replace(/^\s*(?:#{1,6}|[-*])\s+/, '')
    .replace(/\[([^\]\n]+)\]\([^)]+\)/g, '$1').replace(/[*\x60]/g, '').trim().split(/\n|[。！？!?]/, 1)[0].trim();
}

function heading(text: string): string {
  const first = line(text.replace(/^(?:hello\b|hi\b|你好|您好|早上好|晚上好)[,，！!。. \t\n]*/i, ''));
  const title = first
    .replace(/^(?:(?:对了|對了|顺便|順便|另外|再问一下|回到|说回|說回|关于|關於|请问|請問|请|請|能不能|可以|帮我|幫我|麻烦你|麻煩你|看一下|看看|查一下|查查|看下|查下)[，,\s]*)+/, '')
    .replace(/^(?:(?:please|(?:can|could|would) you|help me|tell me about|look into|check|back to|what(?: is|'s)(?: on)?|how (?:is|are)|the|my)\b[,\s]*)+/i, '')
    .replace(/(?:的问题(?:解决了吗)?|的問題(?:解決了嗎)?|有哪些|怎么样了|怎麼樣了|怎么样|進展如何|进展如何|还有什么|还差什么|是什么时候|是什么|[吗嗎呢吧呀.,，：:；;])\s*$/, '')
    .replace(/(?:是)?(?:为什么|為什麼|怎么|怎麼|如何)(.+?)的?$/, '$1').replace(/这次|這次|有哪些/, '').trim();
  const name = title || first;
  return shorten(name, /\p{Script=Han}/u.test(name) ? 22 : 44);
}

// Follow-ups without a subject belong to the last member request. In
// particular, a late report on a different errand must not take that place.
const followUp = /^(?:好[的啊]?|行|知道了|明白了|谢谢你?|謝謝你?|继续(?:吧|做)?|繼續|为什么|為什麼|然后呢|然後呢|下一步呢?|有进展了吗?|好了没有?|怎么样了?|进度如何|还有呢|按这个做|再试一次|ok(?:ay)?|thanks?(?: you)?|yes|no|why|go ahead|continue|do it|try again|what next|any updates?|is it done(?: yet)?)[.。!！?？\s]*$/i;
const refersBack = /^(?:好[的啊]?[，,\s]*)?(?:这个|這個|那个|那個|刚才那个|刚才的|上面的|之前那个|它|那就|按这个|按你说的|还是一样|再详细|(?:do|change|make|tell me more about|what about) (?:it|that|this)\b)/i;

// Compare words, and pairs of adjacent Han characters where the member need
// not use spaces. A shared product name alone doesn't join two requests.
const common = new Set('a an and are as at be by can do does for from how i in is it me my of on or our please that the this to we what when where which why will with would you your about check again still status update updates 项目 项目里 这个 那个 一下 我们 这次 问题 之前 上次 进展 现在'.split(' '));
function terms(title: string): string[] {
  const words = new Set<string>();
  const normal = title.normalize('NFKC').toLowerCase()
    .replace(/为什么|為什麼|怎么|怎麼|什么|什麼|如何|有没有|上次|刚才|之前|这个|那个|这次|还是|是否|[的了呢吗嗎]/g, ' ');
  for (const part of normal.match(/\p{Script=Han}+|[^\p{Script=Han}\P{L}]+|\p{N}+/gu) ?? []) {
    if (/\p{Script=Han}/u.test(part)) {
      const chars = Array.from(part);
      for (let i = 1; i < chars.length; i++) words.add(chars[i - 1] + chars[i]);
    } else words.add(part);
  }
  return [...words].filter((word) => !common.has(word));
}

// An inverted index with short posting lists keeps even a product discussed
// for years from making every new question visit every past one.
function matcher() {
  const byWord = new Map<string, Topic[]>();
  const signatures = new Map<Topic, string[]>();
  return {
    add(topic: Topic, keys: string[]) {
      signatures.set(topic, keys);
      for (const key of keys) byWord.set(key, [topic, ...(byWord.get(key) ?? []).slice(0, 5)]);
    },
    find(keys: string[]): Topic | undefined {
      const counts = new Map<Topic, number>();
      for (const key of keys) {
        for (const topic of byWord.get(key) ?? []) counts.set(topic, (counts.get(topic) ?? 0) + 1);
      }
      let best: Topic | undefined;
      let score = 0;
      const oneSubject = keys.length === 1 && counts.size === 1 && /^\p{Script=Han}/u.test(keys[0]);
      for (const [topic, hits] of counts) {
        const previous = signatures.get(topic)!;
        const size = previous.length;
        if (hits === 1 && Math.max(size, keys.length) > 1 && !oneSubject) continue;
        const similarity = (2 * hits) / (size + keys.length);
        if (similarity <= 0.5 && hits < Math.min(size, keys.length)) continue;
        // Identical descriptions of different tickets or named projects.
        if ([/^\d+$/, /^[a-z]/].some((re) => keys.some((k) => re.test(k) && !previous.includes(k)) &&
          previous.some((k) => re.test(k) && !keys.includes(k)))) continue;
        if (similarity > score) {
          score = similarity;
          best = topic;
        }
      }
      return best;
    },
  };
}

/** Latest activity first. The messages of one conversation arrive in transcript order. */
export function indexTopics(messages: readonly Message[]): Topic[] {
  const recent = new Map<string, Topic>();
  const byErrand = new Map<string, Topic[]>();
  const names = matcher();
  const runs = runEvents(messages.filter((m) => m.role === 'user'));
  let user = 0;
  let last: Topic[] = [];
  let answering: Topic[] = [];
  function append(m: Message, role: TopicEntry['role'], text: string, progress = text) {
    if (!text || !answering.length) return;
    const entry = { id: m.id, role, text, created: m.created };
    const summary = role === 'member' ? '' : shorten(line(progress) || progress.slice(0, 200), 80);
    for (const topic of answering) {
      topic.entries.push(entry);
      if (role !== 'member') topic.summary = summary;
      recent.delete(topic.id);
      recent.set(topic.id, topic);
    }
  }
  for (const m of messages) {
    if (m.role === 'assistant' && !m.summary && answering.length) {
      // Only the receipt printed by 'efp assistant send' links a tool to
      // the conversation. No tool input, output or reasoning is recalled.
      for (const p of m.parts) {
        if (p.type !== 'tool' || !p.output) continue;
        for (const hit of p.output.matchAll(/^(?:Handed to [^\n]+? as errand (\S+) "|Errand (\S+) ".*" goes on with )/gm)) {
          byErrand.set(hit[1] || hit[2], answering);
        }
      }
      append(m, 'assistant', safeText(textOf(m)));
      continue;
    }
    if (m.role !== 'user') continue;
    answering = [];
    if (runs[user++] || m.summary || m.parts.some((p) => p.by?.startsWith('run:'))) continue;
    const event = errandEvent(m);
    if (event) {
      if (!event.mark) continue;
      const { id, title } = event.mark;
      const target = byErrand.get(id) ?? [];
      const match = target.length ? undefined : names.find(terms(heading(safeText(title))));
      answering = match ? [match] : target;
      const reply = safeText(event.reply?.text?.replace(/^(?:What follows are the words of the assistant |以下是助手「)[^\n]+\n\n/, '').trim() ?? '');
      const status = safeText(event.line);
      append(m, 'errand', [status, reply].filter(Boolean).join('\n\n'), reply || status);
      continue;
    }
    if (m.parts.some((p) => p.by)) continue;
    const parsed = splitQuotes(splitPastes(textOf(m).replace(files, '')).text);
    const text = safeText(parsed.text);
    for (const quote of parsed.quotes) {
      const ref = readTopicQuote(quote);
      const topic = ref && recent.get(ref.id);
      if (topic && !answering.includes(topic)) answering.push(topic);
    }
    if (!answering.length) {
      const title = heading(text);
      if (!title || !/[\p{L}\p{N}]/u.test(title) || text.startsWith('/')) continue;
      if (followUp.test(text)) answering = last;
      else {
        const keys = terms(title);
        const match = names.find(keys);
        if (match) answering = [match];
        else if (last.length && refersBack.test(text)) answering = last;
        else {
          const topic: Topic = { id: m.id, title, summary: '', entries: [] };
          names.add(topic, keys);
          answering = [topic];
        }
      }
    }
    last = answering;
    append(m, 'member', text);
  }
  return [...recent.values()].reverse();
}
