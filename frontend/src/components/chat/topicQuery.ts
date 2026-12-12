import type { Topic } from '../../topics';

/**
 * Only replace the hashtag immediately before the caret. A Chinese sentence
 * need not have spaces. Keep issue numbers, Markdown headings, URL fragments,
 * C# and code samples out of the picker.
 */
export function topicQuery(text: string, end: number) {
  const before = text.slice(0, end);
  const hit = /(?:^|[\s，。！？、：；（「『【(\p{Script=Han}])[#＃]([\p{L}\p{M}\p{N}_.-]*)$/u.exec(before);
  if (!hit || /^\d/u.test(hit[1])) return;
  const start = end - hit[1].length - 1;
  const prefix = before.slice(0, start);
  if ((prefix.match(/^ *(?:```|~~~)/gm)?.length ?? 0) % 2) return;
  if ((prefix.slice(prefix.lastIndexOf('\n') + 1).match(/`+/g)?.length ?? 0) % 2) return;
  return { start, end, query: hit[1] };
}

/** Most recent within each match kind. Search beyond the short initial list. */
export function topicMatches(topics: readonly Topic[], query: string): Topic[] {
  if (!query) return topics.slice(0, 8);
  const q = query.toLowerCase();
  const starts: Topic[] = [], contains: Topic[] = [], details: Topic[] = [];
  for (const topic of topics) {
    const title = topic.title.toLowerCase();
    if (title.startsWith(q)) starts.push(topic);
    else if (title.includes(q)) contains.push(topic);
    else if (topic.summary.toLowerCase().includes(q)) details.push(topic);
    if (starts.length === 24) break;
  }
  return [...starts, ...contains, ...details].slice(0, 24);
}
