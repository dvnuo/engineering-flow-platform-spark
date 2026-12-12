import type { VoiceSettings, VoiceTerm } from './voicePreferences';

type Convert = (s: string) => string;
type Format = (s: string, settings: VoiceSettings) => string;
const converters = new Map<string, Convert>();

// Cantonese ASR often writes the copula as 系. Do not replace it globally:
// both 關係 and 系統 are common in engineering requests.
function cantonese(s: string) {
  return s.replace(/[係系]唔[係系]/g, '係唔係')
    .replace(/系(?=咪|咩|乜|點(?:去|樣|做|解)|邊(?:個|度)|咁|佢|嗰|呢個)/gu, '係')
    .replace(/(唔|佢哋|我哋|你哋|佢|就)系(?!統|列|數|所|組|別|名)/gu, '$1係')
    .replace(/有無人(?=.{0,16}(?:嘢|喺|啲|點去|咩|唔))/gu, '有冇人');
}

// Load the local dictionaries only on first use. Reuse the converter for all
// subsequent utterances, including the short live previews.
export async function voiceScript(script: VoiceSettings['script']): Promise<Convert> {
  if (script === 'original') return (text) => text;
  const cached = converters.get(script);
  if (cached) return cached;
  const { Converter } = await import('opencc-js');
  const convert = Converter(script === 'hk' ? { from: 'cn', to: 'hk' } : { from: 'hk', to: 'cn' });
  const run = script === 'hk' ? (text: string) => cantonese(convert(text)) : convert;
  converters.set(script, run);
  return run;
}

const normal = (s: string) => s.toLowerCase().replace(/ +/g, ' ');
const latin = /[\p{Script=Latin}\p{N}_]/u;
const literal = /\x60[^\x60\n]+\x60|(?:https?:\/\/|www\.|[a-z]:[\\/]|(?:\.\.?|~)?\/)[^\s，。！？；、]+|[a-z0-9_.+-]+@[\w.-]+\.[a-z]+|\b(?:[a-z0-9_]+[._/-])+[a-z0-9_]+\b/giu;
const marker = /[\uE000-\uF8FF]/g;

// Group by first character and possible lengths. This bounds work at a
// position by the maximum alias length, regardless of dictionary size.
function matcher(entries: Map<string, string>) {
  const limits = new Map<string, number>();
  for (const key of entries.keys()) limits.set(key[0], Math.max(key.length, limits.get(key[0]) ?? 0));
  return (s: string, protect: Convert) => {
    let output = '', copied = 0;
    for (let i = 0; i < s.length; i++) {
      const limit = limits.get(s[i].toLowerCase());
      if (!limit || (i > 0 && latin.test(s[i]) && latin.test(s[i - 1]))) continue;
      let candidate = '', longest = '', end = i;
      for (let j = i; j < s.length && candidate.length < limit; j++) {
        if (s[j] === ' ' && s[j - 1] === ' ') continue;
        candidate += s[j].toLowerCase();
        const matched = entries.get(candidate);
        if (matched && !(latin.test(s[j]) && latin.test(s[j + 1] ?? ''))) {
          longest = matched;
          end = j + 1;
        }
      }
      if (longest) {
        output += s.slice(copied, i) + protect(longest);
        copied = end;
        i = end - 1;
      }
    }
    return output + s.slice(copied);
  };
}

// The model's best hypothesis is a string. Prefer exact aliases over fuzzy
// matching. Compile once per session, then protect each replacement so no
// subsequent term, script conversion or number rule can rewrite it.
export function voiceRenderer(settings: VoiceSettings, terms: VoiceTerm[], convert: Convert, format: Format) {
  const entries = new Map<string, string>();
  const personal = new Map(settings.corrections.map((r) => [normal(r.from), r.to]));
  for (const { term, aliases } of terms) {
    const canonical = personal.get(normal(term)) ?? term;
    for (const key of [term, ...aliases]) entries.set(normal(key), canonical);
  }
  for (const [key, value] of personal) entries.set(key, value);
  const spell = matcher(entries);

  return (text: string, final: boolean): string => {
    if (!text) return '';
    const kept = new Map<string, string>();
    let index = 0xe000;
    function protect(value: string) {
      while (index <= 0xf8ff && text.includes(String.fromCharCode(index))) index++;
      if (index > 0xf8ff) return value;
      const code = String.fromCharCode(index++);
      kept.set(code, value);
      return code;
    }
    const masked = text.replace(literal, (value) => protect(entries.get(normal(value)) ?? value));
    const original = spell(masked, protect);
    const converted = convert(original);
    // A correction can be entered in the preferred script, even when the
    // recognizer returns a different one.
    const corrected = converted === original ? original : spell(converted, protect);
    const literalOnly = masked.trim().length === 1 && kept.has(masked.trim());
    const result = final && !literalOnly ? format(corrected, settings) : corrected;
    return result.replace(marker, (code) => kept.get(code) ?? code);
  };
}
