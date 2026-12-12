// Making and publishing Spark apps in Spark (internal/desktop/appmake.go): a new app is a
// folder of an assistant's project, which the assistant writes; publishing
// sends it to a private repository of the member's on GitHub and has the EFP
// Portal deploy it; managing it (who may open it, its versions, deleting it)
// happens here too. Nothing of it needs the Portal's pages.

import { useEffect, useState, type ReactNode } from 'react';
import { api, errorText, type AppDraft, type AppRelease, type AppVisibility, type ManagedView, type PublishReady, type PublishStep } from '../../api';
import {
  appDraftStatus, endPublish, fail, forgetDraft, keepMaking, loadApps, loadMaking, makeApp, openDialog, publishApp, runApp, toast, useStore, useT,
} from '../../store';
import type { Key } from '../../i18n';
import { IconAlert, IconBuilding, IconCheck, IconEdit, IconMore, IconShield, IconUsers, IconX } from '../../icons';
import { Menu, Modal, Spinner } from '../Common';
import { nameAmong, shownName } from '../../names';

const close = () => openDialog(null);

/** When something happened, in the member's words. */
function useWhen() {
  const lang = useStore((s) => s.lang);
  return (at: number | string) => {
    const date = new Date(at);
    return Number.isNaN(date.getTime()) || !at ? '' : date.toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' });
  };
}

// --- the apps being made, in the Apps view ---

export const draftLabels = {
  started: 'appDraftStarted',
  starting: 'appDraftStarting', working: 'appDraftWorking', waiting: 'appDraftWaiting', starter: 'appDraftStarter', preview: 'appDraftPreview',
} as const;

export function DraftRow({ draft }: { draft: AppDraft }) {
  const t = useT();
  const status = useStore((s) => appDraftStatus(s, draft));
  const shown = useStore((s) => s.trial?.agent === draft.agent && s.trial.folder === draft.folder);
  return (
    <div
      className={`nav-row${shown ? ' open' : ''}`} data-draft={draft.id} title={draft.problem || t(draftLabels[status])}
      onClick={() => { if (!draft.problem) void keepMaking(draft); }}
    >
      <span className={`dot ${draft.problem ? 'error' : shown || status === 'preview' ? 'ready' : 'stopped'}`} />
      <span className="agent-name">{draft.name}</span>
    </div>
  );
}

export function MakingSection() {
  const t = useT();
  const making = useStore((s) => s.making);
  if (making.length === 0) return null;
  return (
    <>
      <h2 className="page-section">{t('appsMaking')}</h2>
      <div className="cards">{making.map((d) => <DraftCard key={d.id} draft={d} />)}</div>
    </>
  );
}

function DraftCard({ draft }: { draft: AppDraft }) {
  const t = useT();
  const when = useWhen();
  const trying = useStore((s) => s.trial?.agent === draft.agent && s.trial.folder === draft.folder && s.trial.busy);
  const who = useStore((s) => nameAmong(s.agents, draft.agent));
  const status = useStore((s) => appDraftStatus(s, draft));
  const signedIn = useStore((s) => s.tools?.signedIn === true);
  const portal = useStore((s) => s.apps.data?.enabled === true);
  const active = status === 'starting' || status === 'working';
  const ready = !draft.problem && status === 'preview' && !draft.starter;
  const action = ready ? 'appTry' : active ? 'appDraftProgress' : status === 'waiting' ? 'appDraftReply' : 'appContinue';
  const resume = () => {
    if (!draft.problem && !trying) void keepMaking(draft);
  };
  const items = [
    ...(ready ? [{
      label: t(draft.appId ? 'appPublishAgain' : 'appPublish'), name: 'draft-publish', disabled: !signedIn || !portal,
      title: !signedIn ? t('appPublishSignIn') : !portal ? t('appsOff') : undefined,
      onSelect: () => openDialog({ kind: 'app-publish', draft }),
    }] : []),
    ...(draft.appId && signedIn && portal ? [{ label: t('appManage'), onSelect: () => openDialog({ kind: 'app-manage', id: draft.appId, name: draft.name }), name: 'draft-manage' }] : []),
    { label: t('appDraftForget'), onSelect: () => void forgetDraft(draft), name: 'draft-forget' },
  ];
  return (
    <section className="card" data-draft={draft.id} data-status={draft.problem ? 'problem' : status} onClick={resume}>
      <div className="panel-head">
        <span className="panel-icon"><IconEdit size={18} /></span>
        <div className="panel-title">
          <h1 title={draft.name}>{draft.name}</h1>
          <div className="panel-sub">
            <span className="app-asks" title={draft.folder}>{t('appMadeWith', { agent: who })}</span>
          </div>
        </div>
        <span className="grow" />
        <span onClick={(e) => e.stopPropagation()}>
          <Menu items={items} className="icon-btn sm" title={t('appMenu')} align="right" data={{ 'data-action': 'draft-menu' }}>
            <IconMore />
          </Menu>
        </span>
      </div>
      {draft.problem ? (
        <p className="card-text draft-problem"><IconAlert size={13} /> {draft.missing ? t('appMissing') : draft.problem}</p>
      ) : (
        <p className={`card-text${draft.description ? '' : ' none'}`}>{draft.description || t('appNoDescription')}</p>
      )}
      <div className="card-foot">
        <span className={`app-draft-state${draft.problem ? ' bad' : ''}`}>
          {active && !draft.problem && <Spinner size={12} />}
          {t(draft.problem ? 'appDraftProblem' : draftLabels[status])}
        </span>
        {!!draft.published && <span className="card-owner">{t('appPublishedAt', { time: when(draft.published) })}</span>}
        <span className="grow" />
        <button
          type="button" className="btn small primary" data-action={ready ? 'draft-try' : 'draft-continue'} disabled={!!draft.problem || trying}
          onClick={(e) => { e.stopPropagation(); void keepMaking(draft, true); }}
        >
          {trying ? <Spinner /> : null} {t(action)}
        </button>
      </div>
    </section>
  );
}

// --- a new app ---

/** A short first phrase until the member gives it a name of their own. */
function suggestedName(what: string) {
  const phrase = what.trim().split(/[\r\n。，！？；,!?;]|\.\s|\.$/u, 1)[0].trim() || what.trim();
  const short = Array.from(phrase).slice(0, 32).join('');
  return phrase.length > short.length ? short.replace(/\s+\S*$/, '').trim() : short;
}

export function NewAppDialog() {
  const t = useT();
  const all = useStore((s) => s.agents);
  const usable = useStore((s) => !!s.env && (!!s.env.lorPath || s.env.settings.demo));
  const agents = all.filter((a) => a.managed && a.sandbox !== 'missing').sort((a, b) => Number(a.main) - Number(b.main));
  const picked = useStore((s) => s.agent);
  const [choice, setChoice] = useState('');
  const agent = agents.find((a) => a.name === choice) ?? agents.find((a) => a.name === picked && !a.main) ?? agents[0];
  const [what, setWhat] = useState('');
  const [manualName, setManualName] = useState<string | null>(null);
  const examples = [
    { name: t('appExampleImages'), what: t('appExampleImagesWhat') },
    { name: t('appExampleReport'), what: t('appExampleReportWhat') },
    { name: t('appExampleChecklist'), what: t('appExampleChecklistWhat') },
  ];
  const name = manualName ?? examples.find((example) => example.what === what)?.name ?? suggestedName(what);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const valid = !!agent && !!what.trim() && !!name.trim();
  const create = async () => {
    if (busy || !valid) return;
    setBusy(true);
    setError('');
    try {
      await makeApp(agent.name, name.trim(), what.trim());
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  return (
    <Modal
      title={t('appNewTitle')} onClose={close} busy={busy}
      footer={
        <>
          <span className="grow" />
          <button type="button" className="btn" onClick={close} disabled={busy}>{t('cancel')}</button>
          {agent ? (
            <button type="button" className="btn primary" data-action="app-new-create" onClick={() => void create()} disabled={busy || !valid}>
              {busy ? <Spinner /> : null} {t('appNewCreate')}
            </button>
          ) : usable ? (
            <button type="button" className="btn primary" onClick={() => openDialog({ kind: 'new-agent' })}>{t('newAgent')}</button>
          ) : (
            <button type="button" className="btn primary" onClick={() => openDialog({ kind: 'settings' })}>{t('settings')}</button>
          )}
        </>
      }
    >
      <p className="lead">{t('appNewLead')}</p>
      {!agent ? (
        <div className="notice">{t(usable ? 'appNewNoAgents' : 'lorNotFound')}</div>
      ) : (
        <>
          <label className="field">
            <span>{t('appNewWhat')}</span>
            <textarea
              rows={4} value={what} onChange={(e) => setWhat(e.target.value)} placeholder={t('appNewWhatHint')}
              disabled={busy} maxLength={2000} data-autofocus data-field="app-what"
            />
          </label>
          <div className="app-examples">
            <span>{t('appExampleLabel')}</span>
            {examples.map((example) => (
              <button
                key={example.name} type="button" className="btn small" data-action="app-example" title={example.what}
                aria-pressed={what === example.what} disabled={busy} onClick={() => setWhat(example.what)}
              >
                {example.name}
              </button>
            ))}
          </div>
          <label className="field">
            <span>{t('appNewName')}</span>
            <input
              value={name} onChange={(e) => setManualName(e.target.value)} onBlur={() => { if (!name.trim()) setManualName(null); }}
              placeholder={t('appNewNameHint')} disabled={busy} maxLength={80} data-field="app-name"
            />
          </label>
          <details className="app-advanced">
            <summary>{t('appNewAdvanced')} · {shownName(agent)}</summary>
            <label className="field">
              <span>{t('appNewAgent')}</span>
              <select value={agent.name} onChange={(e) => setChoice(e.target.value)} disabled={busy} data-field="app-agent">
                {agents.map((a) => <option key={a.name} value={a.name}>{shownName(a)}{a.main ? ` · ${t('mainAssistant')}` : ''}</option>)}
              </select>
              <small>{t('appNewAgentHint')}</small>
            </label>
          </details>
        </>
      )}
      {error && <div role="alert" className="callout error"><IconAlert size={16} /><div>{error}</div></div>}
    </Modal>
  );
}

// --- publishing ---

/** Who may open an app, as the member picks it. */
function visibilityChoices(t: (key: Key) => string): Array<{ value: AppVisibility; icon: ReactNode; label: string; hint: string }> {
  return [
    { value: 'private', icon: <IconShield size={16} />, label: t('visPrivate'), hint: t('visPrivateHint') },
    { value: 'public', icon: <IconUsers size={16} />, label: t('visPublic'), hint: t('visPublicHint') },
    { value: 'platform', icon: <IconBuilding size={16} />, label: t('visPlatform'), hint: t('visPlatformHint') },
  ];
}

function VisibilityPicker(props: { value: AppVisibility; offered: AppVisibility[]; disabled: boolean; busy?: AppVisibility | ''; onPick: (v: AppVisibility) => void }) {
  const t = useT();
  return (
    <div className="choices" role="radiogroup" aria-label={t('appPublishWho')}>
      {visibilityChoices(t).filter((o) => props.offered.includes(o.value)).map((o) => (
        <label key={o.value} className="choice share-choice">
          <input
            type="radio" name="app-visibility" value={o.value} checked={props.value === o.value} disabled={props.disabled}
            onChange={() => props.onPick(o.value)}
          />
          <span className="share-choice-icon">{o.icon}</span>
          <span className="share-choice-text">
            <span>{o.label}</span>
            <small>{o.hint}</small>
          </span>
          {props.busy === o.value && <Spinner size={12} />}
        </label>
      ))}
    </div>
  );
}

const stepOrder: PublishStep['step'][] = ['check', 'repository', 'push', 'invite', 'register', 'deploy'];
const stepWords: Record<PublishStep['step'], Key> = {
  check: 'stepCheck', repository: 'stepRepository', push: 'stepPush', invite: 'stepInvite', register: 'stepRegister', deploy: 'stepDeploy',
};

export function PublishDialog({ draft }: { draft: AppDraft }) {
  const t = useT();
  const run = useStore((s) => (s.publish?.draft === draft.id ? s.publish : null));
  const [ready, setReady] = useState<PublishReady | null>(null);
  const [visibility, setVisibility] = useState<AppVisibility>('private');
  const again = draft.appId !== '';
  useEffect(() => {
    endPublish(); // a publication of another app that ended is not shown here
    api.AppPublishReady().then(setReady, (e) => setReady({ ready: false, problem: errorText(e), githubHost: '', account: '', serviceAccount: '', visibilities: [] }));
  }, [draft.id]);
  const busy = !!run?.busy;
  const done = run?.done ?? null;
  const shut = () => {
    if (busy) return;
    endPublish();
    close();
  };
  const note = (step: PublishStep['step'], text: string) => {
    if (step === 'push') return text === 'unchanged' ? t('pushUnchanged') : text ? t('pushSent', { count: text }) : '';
    if (step === 'check' || step === 'register') return '';
    return text;
  };
  const openIt = () => {
    if (!done) return;
    shut();
    void runApp({
      id: done.app.id, name: done.app.name, description: done.app.description, owner: '', mine: true, version: done.release.commit.slice(0, 12),
      permissions: [], hasIcon: false, page: '', allowed: false, local: false, folder: '',
    });
  };
  return (
    <Modal
      title={t('appPublishTitle', { name: draft.name })} onClose={shut} busy={busy} wide
      footer={
        <>
          <span className="grow" />
          {done ? (
            <>
              <button type="button" className="btn" onClick={shut}>{t('close')}</button>
              <button type="button" className="btn primary" data-action="publish-open" onClick={openIt} data-autofocus>{t('appPublishOpen')}</button>
            </>
          ) : (
            <>
              <button type="button" className="btn" onClick={shut} disabled={busy}>{t('cancel')}</button>
              <button
                type="button" className="btn primary" data-action="publish-go" disabled={busy || !ready?.ready}
                onClick={() => void publishApp(draft, again ? '' : visibility)}
              >
                {busy ? <Spinner /> : null} {again ? t('appPublishAgain') : t('appPublish')}
              </button>
            </>
          )}
        </>
      }
    >
      {!ready && <div className="share-loading"><Spinner /> {t('appPublishChecking')}</div>}
      {ready && !ready.ready && <div className="callout error"><IconAlert size={16} /><div>{ready.problem}</div></div>}
      {ready?.ready && (
        <p className="lead">
          {again ? t('appPublishAgainLead', { repo: `${ready.githubHost}/${draft.repo}` }) : t('appPublishLead', { host: ready.githubHost, account: ready.serviceAccount })}
        </p>
      )}
      {ready?.ready && !again && !run && (
        <>
          <p className="field-label">{t('appPublishWho')}</p>
          <VisibilityPicker value={visibility} offered={ready.visibilities} disabled={busy} onPick={setVisibility} />
        </>
      )}
      {run && (
        <ol className="publish-steps" data-publish={draft.id}>
          {stepOrder.map((step) => {
            const at = run.steps[step];
            const state = at?.state ?? 'waiting';
            const said = at ? note(step, at.note) : '';
            return (
              <li key={step} className={`publish-step ${state}`} data-step={step} data-state={state}>
                <span className="publish-step-mark">
                  {state === 'running' ? <Spinner size={12} /> : state === 'done' ? <IconCheck size={13} /> : state === 'failed' ? <IconX size={13} /> : <span className="dot stopped" />}
                </span>
                <span className="publish-step-name">{t(stepWords[step])}</span>
                {said && state !== 'failed' && <span className="publish-step-note">{said}</span>}
              </li>
            );
          })}
        </ol>
      )}
      {run?.error && <div className="callout error"><IconAlert size={16} /><div>{run.error}</div></div>}
      {done && <div className="notice good" data-done="publish">{t('appPublishDone', { name: done.app.name })}</div>}
    </Modal>
  );
}

// --- managing a published app ---

function releaseWord(t: (key: Key) => string, r: AppRelease) {
  if (r.status === 'failed') return t('releaseFailed');
  if (r.status === 'running') return t('releaseRunning');
  if (r.status === 'queued') return t('releaseQueued');
  return r.current ? t('appVersionCurrent') : '';
}

type Busy = '' | 'load' | 'deploy' | 'rollback' | 'delete' | AppVisibility;

export function ManageDialog({ id, name }: { id: string; name: string }) {
  const t = useT();
  const when = useWhen();
  const [view, setView] = useState<ManagedView | null>(null);
  const [busy, setBusy] = useState<Busy>('load');
  const [error, setError] = useState('');
  const [deleting, setDeleting] = useState(false);
  useEffect(() => {
    api.AppManage(id).then(setView, (e) => setError(errorText(e))).finally(() => setBusy(''));
  }, [id]);
  const working = busy !== '';
  const act = async (kind: Busy, work: () => Promise<ManagedView>) => {
    setBusy(kind);
    setError('');
    try {
      setView(await work());
      void loadApps();
    } catch (e) {
      setError(errorText(e));
      api.AppManage(id).then(setView, () => undefined); // what it is now, whatever went wrong
    } finally {
      setBusy('');
    }
  };
  const share = (visibility: AppVisibility) => {
    if (!view || visibility === view.app.visibility) return;
    void act(visibility, async () => ({ ...view, app: await api.AppSetVisibility(id, visibility) }));
  };
  const remove = async () => {
    setBusy('delete');
    setError('');
    try {
      await api.AppDelete(id);
      close();
      toast(t('appDeleted', { name: view?.app.name ?? name }));
      void loadApps();
      void loadMaking();
    } catch (e) {
      setError(errorText(e));
      setBusy('');
    }
  };
  const app = view?.app;
  return (
    <Modal
      title={t('appManageTitle', { name: app?.name ?? name })} onClose={close} busy={busy === 'delete'} wide
      footer={
        deleting ? (
          <>
            <span className="foot-note danger-text">{t('appDeleteConfirm')}</span>
            <span className="grow" />
            <button type="button" className="btn" onClick={() => setDeleting(false)} disabled={working}>{t('cancel')}</button>
            <button type="button" className="btn danger" data-action="manage-delete-yes" onClick={() => void remove()} disabled={working}>
              {busy === 'delete' ? <Spinner /> : null} {t('appDeleteYes')}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn ghost danger-text" data-action="manage-delete" onClick={() => setDeleting(true)} disabled={working || !app}>
              {t('appDelete')}
            </button>
            <span className="grow" />
            <button type="button" className="btn primary" onClick={close} disabled={busy === 'delete'} data-autofocus>{t('done')}</button>
          </>
        )
      }
    >
      {busy === 'load' && <div className="share-loading"><Spinner /></div>}
      {error && <div className="callout error"><IconAlert size={16} /><div>{error}</div></div>}
      {app && (
        <>
          {app.repo && (
            <p className="lead manage-repo">
              {t('appRepo')}:{' '}
              <button type="button" className="link-btn" onClick={() => void api.OpenExternal(app.repo).catch(fail)}>{app.repo.replace(/^https?:\/\//, '')}</button>
            </p>
          )}
          <p className="field-label">{t('appPublishWho')}</p>
          <VisibilityPicker
            value={app.visibility} offered={['private', 'public', 'platform']} disabled={working}
            busy={busy === 'private' || busy === 'public' || busy === 'platform' ? busy : ''} onPick={share}
          />
          <div className="manage-versions-head">
            <p className="field-label">{t('appVersions')}</p>
            <span className="grow" />
            <button type="button" className="btn small" data-action="manage-rollback" disabled={working || !app.canRollBack} onClick={() => void act('rollback', () => api.AppRollBack(id))}>
              {busy === 'rollback' ? <Spinner /> : null} {t('appRollBack')}
            </button>
            <button type="button" className="btn small" data-action="manage-deploy" disabled={working} onClick={() => void act('deploy', () => api.AppDeploy(id))}>
              {busy === 'deploy' ? <Spinner /> : null} {t('appDeployLatest')}
            </button>
          </div>
          {view.releases.length === 0 ? (
            <p className="manage-none">{t('appNoVersions')}</p>
          ) : (
            <ul className="manage-versions" data-versions={view.releases.length}>
              {view.releases.map((r) => (
                <li key={r.id} className={`manage-version ${r.status}${r.current ? ' current' : ''}`} title={r.error || undefined}>
                  <code>{r.commit.slice(0, 7)}</code>
                  <span className="manage-version-text">
                    {r.kind === 'rollback' && <span className="tag">{t('appVersionRollback')}</span>} {r.message}
                  </span>
                  <span className="manage-version-when">{when(r.finished || r.started)}</span>
                  {releaseWord(t, r) && <span className={`tag${r.status === 'failed' ? ' bad' : ''}`}>{releaseWord(t, r)}</span>}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Modal>
  );
}
