// Apps added on this computer. Adding a source never opens it or grants it access.
import { useState } from 'react';
import { errorText, type AppCard } from '../../api';
import { IconAlert, IconBranch, IconDownload, IconFolder, IconPlus, IconRefresh } from '../../icons';
import { addFolderSource, checkForUpdate, openConnector, openDialog, pullGitHubSource, removeSource, setView, toast, updateSource, useStore, useT } from '../../store';
import { Modal, Spinner } from '../Common';

function showConnector(id: string) {
  setView('connectors');
  openConnector(id);
}

// GitHubAccount reads the Portal account directly. The gh command may be
// switched off or still downloading without preventing a repository read.
function useGitHubSetup() {
  const t = useT();
  const tools = useStore((s) => s.tools);
  if (!tools?.signedIn) {
    return { hint: t('appGitHubSignIn'), label: t('portalSignInRow'), open: () => showConnector('portal') };
  }
  if (tools.outdated) {
    return { hint: t('updateRequired'), label: t('updateCheck'), open: () => void checkForUpdate() };
  }
  const github = tools.connectors.find((c) => c.id === 'github');
  if (!github) {
    return { hint: t('appGitHubMissing'), label: t('portal'), open: () => showConnector('portal') };
  }
  if (github.state === 'not_set_up' || (github.state === 'unavailable' && !github.source)) {
    return { hint: t('appGitHubSetup'), label: t('appGitHubSettings'), open: () => showConnector('tool:github') };
  }
  return null;
}

function sourceMessage(e: unknown, t: ReturnType<typeof useT>) {
  const reason = errorText(e);
  if (reason.includes('efp-app.json') || reason.includes('is not in the folder')) return t('appInvalidSource') + ' ' + reason;
  if (reason.includes('GitHub connector is not set up')) return t('appGitHubSetup');
  if (reason.includes('enter owner/repository') || reason.includes('could not find or read') ||
      reason.includes('has no branch, tag or commit')) return t('appCheckRepository') + ' ' + reason;
  return reason;
}

export function AppActions() {
  const t = useT();
  const [pull, setPull] = useState(false);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  const addFolder = async () => {
    setAdding(true);
    setError('');
    try {
      const app = await addFolderSource();
      if (app) toast(t('appSourceAdded', { name: app.name }));
    } catch (e) {
      setError(sourceMessage(e, t));
    } finally {
      setAdding(false);
    }
  };
  return (
    <>
      <div className="page-bar app-actions">
        <button type="button" className="btn primary" data-action="app-new" onClick={() => openDialog({ kind: 'app-new' })}>
          <IconPlus size={15} /> {t('appNew')}
        </button>
        <button type="button" className="btn" data-action="app-folder" title={t('appFolderHint')} disabled={adding} onClick={() => void addFolder()}>
          {adding ? <Spinner /> : <IconFolder size={15} />} {t('appAddFolder')}
        </button>
        <button type="button" className="btn" data-action="app-github" onClick={() => { setError(''); setPull(true); }}>
          <IconDownload size={15} /> {t('appFromGitHub')}
        </button>
      </div>
      {error && <div role="alert" className="callout error selectable page-callout"><IconAlert size={16} /><div>{error}</div></div>}
      {pull && <GitHubDialog close={() => setPull(false)} />}
    </>
  );
}

function GitHubDialog({ close }: { close: () => void }) {
  const t = useT();
  const setup = useGitHubSetup();
  const [repository, setRepository] = useState('');
  const [ref, setRef] = useState('');
  const [dir, setDir] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const valid = !!repository.trim() && !setup && !busy;
  const pull = async () => {
    if (!valid) return;
    setBusy(true);
    setError('');
    try {
      const app = await pullGitHubSource(repository.trim(), ref.trim(), dir.trim());
      toast(t('appSourceAdded', { name: app.name }));
      close();
    } catch (e) {
      setError(sourceMessage(e, t));
      setBusy(false);
    }
  };
  return (
    <Modal
      title={t('appFromGitHub')} onClose={close} busy={busy}
      footer={(
        <>
          <span className="grow" />
          <button type="button" className="btn" onClick={close} disabled={busy}>{t('cancel')}</button>
          {!setup ? (
            <button type="submit" form="app-github-form" className="btn primary" data-action="app-pull" disabled={!valid}>
              {busy ? <><Spinner /> {t('appPulling')}</> : t('appPull')}
            </button>
          ) : (
            <button type="button" className="btn primary" data-action="app-github-setup" disabled={busy} onClick={() => { close(); setup.open(); }}>
              {setup.label}
            </button>
          )}
        </>
      )}
    >
      <p className="lead">{t('appGitHubLead')}</p>
      {setup ? <div className="notice">{setup.hint}</div> : (
        <form id="app-github-form" autoComplete="off" onSubmit={(e) => { e.preventDefault(); void pull(); }}>
          <label className="field">
            <span>{t('appRepository')}</span>
            <input
              value={repository} onChange={(e) => setRepository(e.target.value)} placeholder="owner/repo" data-field="app-repository"
              spellCheck={false} disabled={busy} required data-autofocus
            />
          </label>
          <label className="field">
            <span>{t('appSourceRef')}</span>
            <input
              value={ref} onChange={(e) => setRef(e.target.value)} placeholder={t('appDefaultBranch')} data-field="app-ref"
              spellCheck={false} disabled={busy}
            />
          </label>
          <label className="field">
            <span>{t('appSourceDir')}</span>
            <input
              value={dir} onChange={(e) => setDir(e.target.value)} placeholder="apps/my-app" data-field="app-dir"
              spellCheck={false} disabled={busy}
            />
            <small>{t('appDirHint')}</small>
          </label>
          {error && <div role="alert" className="callout error selectable"><IconAlert size={16} /><div>{error}</div></div>}
        </form>
      )}
    </Modal>
  );
}

export function sourceLocation(app: AppCard) {
  return app.source === 'github' ? [app.repo, app.dir].filter(Boolean).join('/') : app.folder;
}

export function SourceInfo({ app }: { app: AppCard }) {
  const t = useT();
  const location = sourceLocation(app);
  return (
    <div className="app-source-info selectable" onClick={(e) => e.stopPropagation()}>
      <div title={location}>{location}</div>
      {app.source === 'github' && (
        <div className="app-source-version">
          <IconBranch size={12} />
          <span title={app.ref}>{app.ref || t('appDefaultBranch')}</span>
          {app.version && <code>{app.version}</code>}
        </div>
      )}
    </div>
  );
}

export function SourceActions({ app, busy, updating, setUpdating }: {
  app: AppCard; busy: boolean; updating: boolean; setUpdating: (value: boolean) => void;
}) {
  const t = useT();
  const setup = useGitHubSetup();
  const [removing, setRemoving] = useState(false);
  const update = async () => {
    setUpdating(true);
    try {
      const next = await updateSource(app.id);
      toast(t(next.version === app.version ? 'appSourceCurrent' : 'appSourceUpdated', { name: next.name, version: next.version }));
    } catch (e) {
      toast(sourceMessage(e, t), 'error');
    } finally {
      setUpdating(false);
    }
  };
  return (
    <div className="app-source-actions" onClick={(e) => e.stopPropagation()}>
      <button type="button" className="link-btn" data-action="app-remove" disabled={busy || updating} onClick={() => setRemoving(true)}>
        {t('appSourceRemove')}
      </button>
      {app.source === 'github' && (setup ? (
        <button
          type="button" className="btn small" data-action="app-github-setup" disabled={busy || updating}
          title={setup.hint} onClick={setup.open}
        >
          {setup.label}
        </button>
      ) : (
        <button
          type="button" className="btn small" data-action="app-update" disabled={busy || updating}
          title={t('appFromGitHub')} onClick={() => void update()}
        >
          {updating ? <Spinner size={12} /> : <IconRefresh size={12} />} {t('appSourceUpdate')}
        </button>
      ))}
      {removing && <RemoveDialog app={app} close={() => setRemoving(false)} />}
    </div>
  );
}

function RemoveDialog({ app, close }: { app: AppCard; close: () => void }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const remove = async () => {
    setBusy(true);
    try {
      await removeSource(app.id);
      toast(t('appSourceRemoved', { name: app.name }));
      close();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  return (
    <Modal
      title={t('appSourceRemoveTitle', { name: app.name })} onClose={close} busy={busy} className="app-source-remove"
      footer={(
        <>
          <span className="grow" />
          <button type="button" className="btn" onClick={close} disabled={busy} data-autofocus>{t('cancel')}</button>
          <button type="button" className="btn danger" data-action="app-remove-confirm" disabled={busy} onClick={() => void remove()}>
            {busy && <Spinner />} {t('appSourceRemove')}
          </button>
        </>
      )}
    >
      <p className="lead">{t(app.source === 'github' ? 'appRemoveGitHubNote' : 'appRemoveFolderNote')}</p>
      <p className="selectable">{sourceLocation(app)}</p>
      {error && <div role="alert" className="callout error selectable"><IconAlert size={16} /><div>{error}</div></div>}
    </Modal>
  );
}
