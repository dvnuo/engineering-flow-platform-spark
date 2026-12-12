// Both the second column and the message box read the same index. Only the
// member's edits survive separately, scoped to the main conversation.
import { useMemo, useSyncExternalStore } from 'react';
import type { Message } from '../api';
import { indexTopics } from '../topicIndex';
import {
  organizeTopics, parseTopicChanges, readTopicQuote, topicQuote, type Topic, type TopicChange,
} from '../topics';
import { focusComposer, setDraft } from './composer';
import { agentOf, chatKey, emptyDraft, state, t, toast, useStore, type State } from './core';
import { shownMessages } from './slash';

const none: Topic[] = [];
const snapshots = new WeakMap<Message[], { revert?: string; topics: Topic[] }>();
// Only reuse the current turn. Keeping an index for each past request would
// retain every earlier version for as long as the conversation stays open.
let streaming: { request: Message; topics: Topic[] } | undefined;
const editsKey = (key: string) => 'efp.topics.' + key;

function rawEdits(key: string) {
  try { return key ? localStorage.getItem(editsKey(key)) : null; }
  catch { return null; }
}

function subscribe(refresh: () => void) {
  window.addEventListener('storage', refresh);
  window.addEventListener('spark:topics', refresh);
  return () => {
    window.removeEventListener('storage', refresh);
    window.removeEventListener('spark:topics', refresh);
  };
}

function mainKey(s: State, agent: string, session: string) {
  const a = agentOf(s, agent);
  return a?.main && session && a.mainSession === session ? chatKey(agent, session) : '';
}

function fromChat(s: State, key: string): Topic[] {
  const chat = key && s.chats[key];
  if (!chat || !chat.messages.length) return none;
  // While an answer streams the array changes on every token. Refresh when
  // a request or report arrives, and from the full snapshot once idle.
  const { messages } = chat;
  const revert = s.sessions[s.agent]?.list.find((session) => session.id === s.session)?.revert;
  const request = !revert && chat.busy && messages.findLast((m) => m.role === 'user');
  if (request && streaming?.request === request) return streaming.topics;
  let snapshot = snapshots.get(messages);
  if (!snapshot || snapshot.revert !== revert) {
    snapshot = { revert, topics: indexTopics(shownMessages(messages, revert)) };
    snapshots.set(messages, snapshot);
  }
  const { topics } = snapshot;
  streaming = request ? { request, topics } : undefined;
  return topics;
}

export function useTopics(agent: string, session: string, includeArchived = false): Topic[] {
  const key = useStore((s) => mainKey(s, agent, session));
  const index = useStore((s) => fromChat(s, key));
  const raw = useSyncExternalStore(subscribe, () => rawEdits(key));
  return useMemo(() => {
    const list = organizeTopics(index, parseTopicChanges(raw));
    return includeArchived ? list : list.filter((topic) => !topic.archived);
  }, [index, raw, includeArchived]);
}

export function changeTopic(topic: Topic, change: TopicChange) {
  const key = mainKey(state, state.agent, state.session);
  if (!key) return;
  const changes = parseTopicChanges(rawEdits(key));
  const list = organizeTopics(fromChat(state, key), changes);
  if (!list.some((item) => item.id === topic.id)) return;
  if (change.mergeInto && !list.some((item) => item.id === change.mergeInto && item.id !== topic.id)) return;
  changes[topic.id] = { ...changes[topic.id], ...change };
  try {
    localStorage.setItem(editsKey(key), JSON.stringify(changes));
    window.dispatchEvent(new Event('spark:topics'));
  } catch {
    toast(t('topicSaveFailed'), 'error');
  }
}

export function topicSelected(quotes: readonly string[] | undefined, id: string) {
  return !!quotes?.some((q) => readTopicQuote(q)?.id === id);
}

/** A click toggles the reference. Picking a completion only adds it and
 * consumes the matching #query. Both are one undoable change to this draft. */
export function citeTopic(topic: Topic, range?: { start: number; end: number }) {
  const key = mainKey(state, state.agent, state.session);
  if (!key) return;
  const list = organizeTopics(fromChat(state, key), parseTopicChanges(rawEdits(key)));
  const current = list.find((item) => item.id === topic.id);
  if (!current) return;
  const draft = state.drafts[key] ?? emptyDraft;
  const text = range ? draft.text.slice(0, range.start) + draft.text.slice(range.end) : draft.text;
  const quotes = (draft.quotes ?? []).filter((q) => readTopicQuote(q)?.id !== topic.id);
  if (range || !topicSelected(draft.quotes, topic.id)) {
    quotes.push(topicQuote(current, {
      history: t('topicHistory'), member: t('topicMember'), assistant: t('mainAssistant'), errand: t('topicReport'),
    }));
  }
  setDraft(key, { ...draft, text, quotes });
  if (!range) focusComposer();
}
