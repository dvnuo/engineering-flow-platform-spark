// Spark apps: opened full-page in the Apps view, and made and published here.

import { api, errorText, type AppCard, type AppDraft, type AppList, type AppVisibility, type PublishStep } from '../api';
import { ensureReady, patchAgent, selectAgent } from './agents';
import { putSession, sendTo } from './chats';
import { agentOf, chatOf, fail, set, shown, state, t, toast, type State } from './core';
import { tryDraft } from '../trial';
import { draftProgress } from './draftChat';
import { loadApps } from './portal';

// --- Spark apps: open full-page in the Apps view (apphost.ts carries their calls) ---

/** Opens an app; asks the member first when they have not allowed it what it asks for now. */
export async function runApp(card: AppCard) {
  if (state.opening) return;
  set({ app: card.id, opening: card.id });
  try {
    const opened = card.source ? await api.AppOpenSource(card.id)
      : card.local ? await api.AppOpenFolder(card.folder) : await api.AppOpen(card.id);
    if (opened.ask) {
      set({ dialog: { kind: 'app-allow', app: opened.app } });
      return;
    }
    if (state.running) void api.AppClose(state.running.session);
    set({ running: opened, view: 'apps' });
  } catch (e) {
    fail(e);
    void loadApps(); // an app no longer listed leaves the list too
  } finally {
    set({ opening: '' });
  }
}

// A slow read must not undo a later addition or removal.
let sourceRequest = 0;
export async function loadSources() {
  const request = ++sourceRequest;
  try {
    const sources = await api.AppSources();
    if (request === sourceRequest) set({ sources, sourceError: '' });
  } catch (e) {
    if (request === sourceRequest) set({ sourceError: errorText(e) });
  }
}

function rememberSource(card: AppCard) {
  sourceRequest++;
  set({ sources: [card, ...state.sources.filter((a) => a.id !== card.id)], sourceError: '', app: card.id });
  void loadSources();
  return card;
}

export async function addFolderSource() {
  const card = await api.AppAddFolder();
  return card.id ? rememberSource(card) : null;
}

export async function pullGitHubSource(repository: string, ref: string, dir: string) {
  return rememberSource(await api.AppPullGitHub(repository, ref, dir));
}

export async function updateSource(id: string) {
  return rememberSource(await api.AppUpdateSource(id));
}

export async function removeSource(id: string) {
  await api.AppRemoveSource(id);
  if (state.running?.app.id === id) closeApp();
  sourceRequest++;
  set({ sources: state.sources.filter((a) => a.id !== id), app: state.app === id ? '' : state.app });
  void loadSources();
}

/** Opens an app from a folder on this computer, for its author to try; '' asks for the folder. */
export async function runAppFolder(folder = '') {
  if (state.opening) return;
  set({ opening: folder ? `folder:${folder}` : 'folder' });
  try {
    const opened = await api.AppOpenFolder(folder);
    if (!opened.app.id) return; // the member cancelled
    if (opened.ask) {
      set({ dialog: { kind: 'app-allow', app: opened.app } });
      return;
    }
    if (state.running) void api.AppClose(state.running.session);
    set({ running: opened, app: opened.app.id, view: 'apps' });
  } catch (e) {
    fail(e);
  } finally {
    set({ opening: '' });
  }
}

/** The member allowed the app what it asks for: it opens. */
export async function allowApp(card: AppCard) {
  try {
    await api.AppAllow(card.id);
  } catch (e) {
    fail(e);
    return false;
  }
  set({ dialog: null });
  await runApp({ ...card, allowed: true });
  return true;
}

/** Closes the open app: its tools stop and the links it made stop working. */
export function closeApp() {
  const running = state.running;
  if (!running) return;
  set({ running: null });
  void api.AppClose(running.session).catch(() => undefined);
}

/** Opens the open app again, in a new session. */
export function reloadApp() {
  const running = state.running;
  if (!running) return;
  closeApp();
  void runApp(running.app);
}

/** Takes back what the member allowed the app; it closes, and asks again next time. */
export async function forgetApp(card: AppCard) {
  if (state.running?.app.id === card.id) closeApp();
  try {
    await api.AppForget(card.id);
  } catch (e) {
    fail(e);
  }
  set({ dialog: null });
  void loadApps();
}

// --- apps made here: in an assistant's project, then published from Spark (internal/desktop/appmake.go) ---

let makingRequest = 0;
export async function loadMaking() {
  const request = ++makingRequest;
  try {
    const making = await api.AppDrafts();
    if (request === makingRequest) set({ making });
  } catch (e) {
    fail(e);
  }
}

export function appDraftStatus(s: State, draft: AppDraft) {
  if (s.startingApps[draft.id]) return 'starting';
  const agent = agentOf(s, draft.agent);
  const session = agent?.main ? agent.mainSession : draft.session;
  const shared = !!agent?.main || s.making.some((d) => d.id !== draft.id && d.agent === draft.agent && d.session === session);
  return draftProgress(draft, chatOf(s, draft.agent, session || ''), shared);
}

export function bindDraftChat(id: string, session: string) {
  if (!state.making.some((d) => d.id === id && d.session !== session)) return;
  makingRequest++;
  set({ making: state.making.map((d) => d.id === id ? { ...d, session } : d) });
}

export function detachDraftChat(agent: string, session: string) {
  if (!session || !state.making.some((d) => d.agent === agent && d.session === session)) return;
  makingRequest++;
  set({ making: state.making.map((d) => d.agent === agent && d.session === session ? { ...d, session: '' } : d) });
}

/** A new app gets a conversation of its own except on the main assistant.
 * Never send unrelated text or attachments left in the composer. */
async function startDraft(draft: AppDraft) {
  const { agent, id, name } = draft;
  if (state.startingApps[id]) return;
  const from = { view: state.view, agent: state.agent, session: state.session, running: state.running };
  set({ startingApps: { ...state.startingApps, [id]: true } });
  try {
    await ensureReady(agent);
    const created = await api.CreateSession(agent);
    putSession(agent, created);
    const session = created.id;
    if (agentOf(state, agent)?.main) {
      patchAgent(agent, { mainSession: session });
      const chat = chatOf(state, agent, session);
      if (chat.busy || chat.questions.length || chat.permissions.length) {
        toast(t('appDraftBusy'), 'error');
        return;
      }
    }
    bindDraftChat(id, session);
    const stillHere = state.view === from.view && !state.dialog && (state.view === 'apps'
      ? state.running === from.running
      : state.agent === from.agent && state.session === from.session && state.trial?.folder === draft.folder);
    if (stillHere) {
      selectAgent(agent, session);
      void tryDraft(agent, draft.folder, draft.path);
    }
    const sent = await sendTo(agent, session, t('appNewPrompt', { name, what: draft.description || name }), [], id);
    if (sent) toast(t('appNewMade', { name, agent: shown(agent) }));
    else toast(t('appStartFailed'), 'error');
  } catch (e) {
    toast(t('appStartFailed') + ' ' + errorText(e), 'error');
  } finally {
    const startingApps = { ...state.startingApps };
    delete startingApps[id];
    set({ startingApps });
    void loadMaking();
  }
}

export async function makeApp(agent: string, name: string, what: string) {
  const made = await api.AppNew(agent, name, what);
  makingRequest++;
  set({ making: [made, ...state.making.filter((d) => d.id !== made.id)], dialog: null });
  await startDraft(made);
}

/** Return to the actual conversation and preview, without sending a second request. */
export async function keepMaking(draft: AppDraft, start = false) {
  const status = appDraftStatus(state, draft);
  if (status === 'starter' && !draft.session && start) return startDraft(draft);
  if (status === 'starting' && !draft.session) return;
  selectAgent(draft.agent, draft.session || '');
  await tryDraft(draft.agent, draft.folder, draft.path);
}

export async function forgetDraft(draft: AppDraft) {
  try {
    await api.AppDraftForget(draft.id);
    makingRequest++;
    set({ making: state.making.filter((d) => d.id !== draft.id) });
    toast(t('appDraftForgotten'));
  } catch (e) {
    fail(e);
  }
}

export function onPublishStep(step: PublishStep) {
  const run = state.publish;
  if (!run || run.draft !== step.draft) return;
  set({ publish: { ...run, steps: { ...run.steps, [step.step]: { state: step.state, note: step.note } } } });
}

/** Publishes an app being made; the Publish dialog shows each step. */
export async function publishApp(draft: AppDraft, visibility: AppVisibility | '') {
  if (state.publish?.busy) return;
  set({ publish: { draft: draft.id, steps: {}, busy: true, error: '', done: null } });
  try {
    const done = await api.AppPublish(draft.id, visibility);
    if (state.publish?.draft === draft.id) set({ publish: { ...state.publish, busy: false, done } });
    void loadApps();
  } catch (e) {
    if (state.publish?.draft === draft.id) set({ publish: { ...state.publish, busy: false, error: errorText(e) } });
  }
  void loadMaking();
}

export function endPublish() {
  if (!state.publish?.busy) set({ publish: null });
}

/** Fetches the icons of the listed apps that have one, once each. */
export async function loadIcons(list: AppList) {
  for (const app of list.apps) {
    if (!app.hasIcon || state.icons[`${app.id}@${app.version}`] !== undefined) continue;
    try {
      const url = await api.AppIcon(app.id);
      set({ icons: { ...state.icons, [`${app.id}@${app.version}`]: url } });
    } catch {
      set({ icons: { ...state.icons, [`${app.id}@${app.version}`]: '' } });
    }
  }
}
