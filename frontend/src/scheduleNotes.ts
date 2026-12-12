// Proposals wait on their cards. Active schedules and runs needing attention
// share one line. A run's message and reply outlive the schedule itself.

import type { Message, ScheduleView } from './api';

/** A later skipped time can appear ahead of the run still in progress. */
export const activeRun = (s: ScheduleView) => s.runs.find((r) => r.outcome === 'running' || r.outcome === 'waiting');

/** An existing watch can keep running. A new watch needs its own run. */
export const watchStartBlocked = (s: ScheduleView) => (!s.on || s.rule.kind !== 'watch') && !!activeRun(s);

export type ScheduleShown = 'proposed' | 'active' | 'attention' | 'paused' | 'completed';

export function shownAs(s: ScheduleView): ScheduleShown {
  if (s.proposed) return 'proposed';
  // A once schedule switches off as soon as it comes due, before its reply.
  if (activeRun(s)) return 'active';
  const last = s.runs[0];
  // Editing or re-enabling a schedule keeps its history. Never offer to
  // retry an old failure using the member's new prompt or new due time.
  if (last && Date.parse(s.last) > Date.parse(last.started)) return s.on ? 'active' : 'paused';
  if (s.endedWhy === 'limit' || last?.outcome === 'failed' || last?.outcome === 'missed' ||
      last?.outcome === 'skipped' || (last?.outcome === 'stopped' && last.why !== 'off')) return 'attention';
  if (s.on) return 'active';
  return s.endedWhy === 'done' || (s.endedWhy === 'once' && last?.outcome === 'done') ? 'completed' : 'paused';
}

/** Dismissing a run leaves the schedule alone and never hides a later failure. */
export function followUps(list: ScheduleView[], dismissed: ReadonlySet<string>) {
  const active: ScheduleView[] = [], attention: ScheduleView[] = [];
  for (const s of list) {
    const status = shownAs(s);
    if (status === 'attention' && !dismissed.has(s.runs[0]?.id)) attention.push(s);
    else if (status === 'active' || (status === 'attention' && s.on)) active.push(s);
  }
  return { active, attention };
}

// --- the messages of scheduled runs ---

/** A message Spark sent for a scheduled run, as the conversation draws it. */
export interface RunEvent {
  /** The schedule: its id, or its name for a message sent before Spark marked them. */
  key: string;
  name: string;
  /** Which of the schedule's messages in this conversation it is, from 1. */
  n: number;
  /** What was sent, whole. */
  text: string;
}

// As internal/schedule and internal/desktop/words.go write them.
const watchAgain = 'Check it again now, and end with the `[DONE]` or `[WAITING]` line as before.';
const stamp = String.raw`\d{4}-\d\d-\d\d \d\d:\d\d [A-Z][a-z]{2}`;
const brief = String.raw`(?:\n\n---\nSpark asks this again every \d+ minutes, in this conversation, until you say it is over\. [^\n]+)?`;
const files = String.raw`(?:\n\n(?:Attached files:|附带的文件：|附帶的檔案：)(?:\n- [^\n]+)+)?`;
const sentBy = [
  String.raw`\(Sent by the schedule “(.+)”, ${stamp}, Hong Kong time\.\)`,
  String.raw`（由定时任务「(.+)」发送，香港时间 ${stamp}。）`,
  String.raw`（由定時任務「(.+)」發送，香港時間 ${stamp}。）`,
].map((line) => new RegExp(String.raw`\n\n${line}${brief}${files}$`));

/**
 * The schedule a message sent before Spark marked them came from, by its
 * text: words, then the line under a scheduled prompt as a paragraph of its
 * own, then nothing but a watch's brief and the files, as Spark adds them.
 */
function sentByName(text: string): string | undefined {
  for (const line of sentBy) {
    const m = line.exec(text);
    if (m && text.slice(0, m.index).trim()) return m[1];
  }
  return undefined;
}

/**
 * The scheduled runs the messages are, in order: undefined for any other. A
 * message is one by its mark; one sent before the mark by the line under its
 * prompt, and a watch's next check by its fixed words, after another run.
 */
export function runEvents(users: (Message | undefined)[]): (RunEvent | undefined)[] {
  const counts = new Map<string, number>();
  let last: { key: string; name: string } | undefined;
  return users.map((m) => {
    if (!m || m.role !== 'user') return undefined;
    const part = m.parts.find((p) => p.type === 'text' && p.schedule) ?? m.parts.find((p) => p.type === 'text');
    const text = part?.text ?? '';
    let who: { key: string; name: string } | undefined;
    if (part?.schedule) who = { key: part.schedule.id, name: part.schedule.name };
    else if (part?.errand || m.parts.some((p) => p.type === 'note')) who = undefined;
    else if (text.trim() === watchAgain) who = last;
    else {
      const name = sentByName(text);
      if (name) who = { key: `name:${name}`, name };
    }
    if (!who) return undefined;
    last = who;
    const n = (counts.get(who.key) ?? 0) + 1;
    counts.set(who.key, n);
    return { ...who, n, text };
  });
}

/** How a watch's check answered, by its last marked line: over, still waiting, or neither (news). */
export function verdict(reply: string): 'done' | 'waiting' | '' {
  const lines = reply.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim().replace(/^[*_`> ]+|[*_`> ]+$/g, '').toUpperCase();
    if (line.startsWith('[DONE]')) return 'done';
    if (line.startsWith('[WAITING]')) return 'waiting';
  }
  return '';
}

export interface TurnLike {
  user?: Message;
  replies: Message[];
}

export type Item =
  | { kind: 'turn'; index: number }
  | { kind: 'fold'; indexes: number[]; latest: number };

const going = (s: ScheduleView) => s.on || !!activeRun(s);

/**
 * Fold consecutive checks still waiting. A reply with news, a final result,
 * the member's message or another schedule's run breaks a fold. The latest
 * check stays visible while its schedule is going, or in a separate window
 * where the list of schedules is unknown.
 */
export function planTurns(
  turns: TurnLike[], schedules: ScheduleView[] | undefined,
): { items: Item[]; events: (RunEvent | undefined)[] } {
  const events = runEvents(turns.map((t) => t.user));
  const lastOf = new Map<string, number>();
  events.forEach((e, i) => e && lastOf.set(e.key, i));
  const goes = (key: string) => !schedules || schedules.some((s) => (s.id === key || `name:${s.name}` === key) && going(s));
  const said = (t: TurnLike) => t.replies.flatMap((m) => m.parts).filter((p) => p.type === 'text').map((p) => p.text ?? '').join('\n');
  const foldable = turns.map((t, i) => {
    const e = events[i];
    return !!e && verdict(said(t)) === 'waiting' && !(lastOf.get(e.key) === i && goes(e.key));
  });
  const items: Item[] = [];
  for (let i = 0; i < turns.length; ) {
    let j = i + 1;
    if (foldable[i]) while (j < turns.length && foldable[j] && events[j]?.key === events[i]?.key) j++;
    if (j - i >= 2) {
      const indexes = Array.from({ length: j - i }, (_, k) => i + k);
      items.push({ kind: 'fold', indexes, latest: turns[j - 1].user?.created ?? 0 });
    } else {
      items.push({ kind: 'turn', index: i });
      j = i + 1;
    }
    i = j;
  }
  return { items, events };
}

const lead = /^(\s*(?:>\s*)?)([*_`]*)\[(?:DONE|WAITING)\]([*_`]*)[ \t]*[:：-]?[ \t]*/i;
const tail = /[ \t]*([*_`]*)\[(?:DONE|WAITING)\]([*_`]*)\s*$/i;

/**
 * A reply of a watch's check as the conversation shows it: the [DONE] or
 * [WAITING] mark at the start or end of its first and last lines left out.
 * Only what is drawn changes: the stored text, and what the model reads,
 * keep the mark.
 */
export function withoutMarker(text: string): string {
  const lines = text.split('\n');
  const shown = (i: number) => {
    lines[i] = lines[i]
      .replace(lead, (_, quote: string, open: string, close: string) => quote + (open === close ? '' : open))
      .replace(tail, (_, open: string, close: string) => (open === close ? '' : close));
  };
  const filled = lines.flatMap((line, i) => (line.trim() ? [i] : []));
  if (!filled.length) return text;
  shown(filled[0]);
  if (filled[filled.length - 1] !== filled[0]) shown(filled[filled.length - 1]);
  return lines.filter((line, i) => line.trim() || !filled.includes(i)).join('\n').replace(/\n+$/, '');
}
