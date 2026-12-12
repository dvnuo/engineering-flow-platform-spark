// Apps added on this computer. Adding a source never opens it or grants it access.
import { useState } from 'react';
import { errorText, type AppCard } from '../../api';
import { IconAlert, IconBranch, IconDownload, IconFolder, IconPlus, IconRefresh } from '../../icons';
import { addFolderSource, openConnector, openDialog, pullGitHubSource, removeSource, setView, toast, updateSource, useStore, useT } from '../../store';
import { Modal, Spinner } from '../Common';

function sourceMessage(e: unknown, t: ReturnType<typeof useT>) {
  const reason = errorText(e);
  if (reason.includes('efp-app.json') || reason.includes('is not in the folder')) return t('appInvalidSource') + ' ' + reason;
  if (reason.includes('GitHub connector is not set up')) return t('appGitHubSignIn');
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
  const signedIn = useStore((s) => s.tools?.signedIn === true);
  const [repository, setRepository] = useState('');
  const [ref, setRef] = useState('');
  const [dir, setDir] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const valid = !!repository.trim() && signedIn && !busy;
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
          {signedIn ? (
            <button type="submit" form="app-github-form" className="btn primary" data-action="app-pull" disabled={!valid}>
              {busy ? <><Spinner /> {t('appPulling')}</> : t('appPull')}
            </button>
          ) : (
            <button type="button" className="btn primary" onClick={() => { close(); setView('connectors'); openConnector('portal'); }}>
              {t('portalSignInRow')}
            </button>
          )}
        </>
      )}
    >
      <p className="lead">{t('appGitHubLead')}</p>
      {!signedIn ? <div className="notice">{t('appGitHubSignIn')}</div> : (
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
  const signedIn = useStore((s) => s.tools?.signedIn === true);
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
      {app.source === 'github' && (
        <button
          type="button" className="btn small" data-action="app-update" disabled={busy || updating || !signedIn}
          title={!signedIn ? t('appGitHubSignIn') : t('appFromGitHub')} onClick={() => void update()}
        >
          {updating ? <Spinner size={12} /> : <IconRefresh size={12} />} {t('appSourceUpdate')}
        </button>
      )}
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
