import type { AppDraft } from '../api';
import type { Chat, State } from './core';

/** Capture the target when the member sends or queues a message. A preview
 * can stay loaded in the background, including beside other conversations. */
export function editorDraft(s: State): string | undefined {
  if (s.view !== 'agents' || s.panel !== 'app' || s.trial?.agent !== s.agent) return;
  const draft = s.making.find((d) => d.agent === s.agent && d.folder === s.trial?.folder);
  if (!draft) return;
  const agent = s.agents.find((a) => a.name === s.agent);
  // A legacy draft or one whose chat was removed starts in the unnamed
  // composer. The first message creates (and binds) the replacement chat.
  const session = agent?.main ? agent.mainSession : draft.session;
  return (session || '') === s.session ? draft.id : undefined;
}

/** The main assistant uses one chat for all work. A question in that chat
 * belongs to the app the member asked about, not every draft it ever made. */
export function draftProgress(draft: AppDraft, chat: Chat, shared: boolean) {
  if (chat.activeApp === draft.id || (!shared && draft.session && !chat.activeApp)) {
    if (chat.permissions.length || chat.questions.length) return 'waiting';
    if (chat.busy) return 'working';
  }
  if (!draft.starter) return 'preview';
  return draft.session ? 'started' : 'starter';
}
