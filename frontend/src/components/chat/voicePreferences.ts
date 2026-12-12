// Preferences stay in the desktop WebView. The Portal only supplies the
// shared terms. Its token, audio, and draft text are never saved here.
import type { VoiceTerm, VoiceVocabulary } from '../../api';

export type { VoiceTerm };
export interface Correction { from: string; to: string }
export interface VoiceSettings {
  script: 'original' | 'hk' | 'simplified';
  punctuation: boolean;
  numbers: boolean;
  learn: boolean;
  corrections: Correction[];
}

const key = (scope: string) => 'efp.voice.v1.' + scope;
const normal = (s: string) => s.trim().replace(/ +/g, ' ').toLowerCase();

export function validCorrection(from: string, to: string): boolean {
  const ok = (s: string) => typeof s === 'string' && s.trim().length > 0 && [...s].length <= 64 &&
    !/[\p{C}\p{Zl}\p{Zp}]/u.test(s) && !s.trim().startsWith('/') && /[\p{L}\p{N}]/u.test(s);
  return ok(from) && ok(to) && from.trim() !== to.trim();
}

function read(name: string) {
  try { return JSON.parse(localStorage.getItem(name) ?? 'null'); }
  catch { return null; }
}

export function readVoiceSettings(scope: string, hk: boolean): VoiceSettings {
  const value = read(key(scope));
  const corrections: Correction[] = [];
  const seen = new Set<string>();
  if (Array.isArray(value?.corrections)) {
    for (const rule of value.corrections.slice(0, 128)) {
      if (!validCorrection(rule?.from, rule?.to) || seen.has(normal(rule.from))) continue;
      corrections.push({ from: rule.from.trim(), to: rule.to.trim() });
      seen.add(normal(rule.from));
    }
  }
  return {
    script: ['original', 'hk', 'simplified'].includes(value?.script) ? value.script : hk ? 'hk' : 'original',
    punctuation: value?.punctuation !== false,
    numbers: value?.numbers !== false,
    learn: value?.learn !== false,
    corrections,
  };
}

export function saveVoiceSettings(scope: string, settings: VoiceSettings) {
  if (!settings.learn) localStorage.removeItem(key(scope) + '.recent');
  localStorage.setItem(key(scope), JSON.stringify(settings));
}

const defaults: VoiceTerm[] = [
  { term: 'Lorica', aliases: ['lo rica', 'lor ika', '洛里卡', '罗里卡', '羅里卡', '罗利卡', '羅利卡'] },
  { term: 'Spark', aliases: ['斯帕克', '斯巴克'] },
  { term: 'Jenkins', aliases: ['jen kins', '詹金斯', '詹肯斯'] },
  { term: 'Jira', aliases: ['ji ra', '吉拉'] },
];

function validTerm(word: unknown): word is string {
  return typeof word === 'string' && word.length <= 128 && [...word].length <= 64 &&
    /^[\p{L}\p{N}.][\p{L}\p{N} ._+#&'-]+$/u.test(word) && /[\p{L}\p{N}]/u.test(word);
}

// Only reuse the last list for an offline member. An empty live profile
// clears it, including when switching to a Portal without vocabulary support.
export function voiceTerms({ scope, terms }: VoiceVocabulary): VoiceTerm[] {
  const name = key(scope) + '.terms';
  const source = terms ?? read(name);
  const entries: VoiceTerm[] = [];
  if (Array.isArray(source)) {
    for (const entry of source.slice(0, 256)) {
      if (!validTerm(entry?.term) || !Array.isArray(entry.aliases) || entry.aliases.length > 8) continue;
      entries.push({ term: entry.term, aliases: entry.aliases.filter(validTerm) });
    }
  }
  if (terms !== null) {
    try {
      if (entries.length) localStorage.setItem(name, JSON.stringify(entries));
      else localStorage.removeItem(name);
    } catch { /* The current profile still works without a cache. */ }
  }
  const used = new Set(entries.flatMap((e) => [e.term, ...e.aliases]).map(normal));
  return [...entries, ...defaults.filter((d) => !used.has(normal(d.term))).map((d) => ({
    term: d.term, aliases: d.aliases.filter((a) => !used.has(normal(a))),
  }))];
}

// Learn only one short, unambiguous replacement inside the dictated suffix.
// A user writing more text, deleting a sentence, changing a number or
// correcting punctuation must not teach the recognizer a new rule.
export function editedWord(before: string, after: string): Correction | undefined {
  if (before === after || before.length > 4096 || after.length > 4096) return;
  const a = [...before], b = [...after];
  let left = 0, right = 0;
  const end = Math.min(a.length, b.length);
  while (left < end && a[left] === b[left]) left++;
  while (right < end - left && a.at(-1 - right) === b.at(-1 - right)) right++;
  const word = (c: string | undefined) => !!c && /[a-z'-]/i.test(c);
  // Keep whole English words, even when correcting a missing letter.
  while (left && word(a[left - 1]) && (word(a[left]) || word(b[left]))) left--;
  while (right && word(a.at(-right)) && (word(a.at(-right - 1)) || word(b.at(-right - 1)))) right--;
  const from = a.slice(left, a.length - right).join('').trim();
  const to = b.slice(left, b.length - right).join('').trim();
  const short = (s: string) => /^(?:[a-z][a-z'-]*(?: [a-z][a-z'-]*){0,2}|\p{Script=Han}{2,8})$/iu.test(s) &&
    s.length >= 2 && s.length <= 24;
  if (!short(from) || !short(to) || !validCorrection(from, to)) return;
  return { from, to };
}

// The first observation is stored only as a digest. The second successful
// submission of the same edit promotes it to an editable local entry.
export async function rememberEdit(scope: string, hk: boolean, rule: Correction): Promise<boolean> {
  if (!validCorrection(rule.from, rule.to)) return false;
  const source = normal(rule.from);
  const data = new TextEncoder().encode(JSON.stringify([scope, source, rule.to]));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  const id = Array.from(hash, (v) => v.toString(16).padStart(2, '0')).join('');
  const settings = readVoiceSettings(scope, hk);
  if (!settings.learn || settings.corrections.length >= 128 ||
      settings.corrections.some((item) => normal(item.from) === source)) return false;
  const name = key(scope) + '.recent';
  const raw = read(name);
  const recent: string[] = Array.isArray(raw) ? raw.filter((s) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)).slice(-48) : [];
  if (!recent.includes(id)) {
    localStorage.setItem(name, JSON.stringify([...recent.slice(-47), id]));
    return false;
  }
  saveVoiceSettings(scope, { ...settings, corrections: [...settings.corrections, rule] });
  localStorage.setItem(name, JSON.stringify(recent.filter((s) => s !== id)));
  return true;
}
