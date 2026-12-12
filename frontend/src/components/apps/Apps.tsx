// The Apps view: Spark apps, which run here, full-page, each in a frame of its
// own (apphost.ts). Drafts and apps on this computer are available even
// without the EFP Portal's list.

import { useRef, useState } from 'react';
import { api, type AppCard as Card } from '../../api';
import { useAppHost } from '../../apphost';
import { closeApp, fail, loadApps, openDialog, reloadApp, runApp, useStore, useT } from '../../store';
import type { Key } from '../../i18n';
import { IconAlert, IconBranch, IconChevron, IconFolder, IconGrid, IconMore, IconPlus, IconRefresh, IconShield } from '../../icons';
import { DraftRow, MakingSection } from './AppMake';
import { AppActions, SourceActions, SourceInfo, sourceLocation } from './AppSources';
import { Menu, Problem, Spinner, useShown } from '../Common';
import { Header } from '../chat/Chat';
import './apps.css';

const open = (address: string) => void api.OpenExternal(address).catch(fail);

const connectorNames: Record<string, string> = {
  jira: 'Jira', confluence: 'Confluence', jenkins: 'Jenkins', nexus: 'Nexus', heet: 'HEET', splunk: 'Splunk', aws: 'AWS',
};

/** A permission as a card names it, in a word. */
function permissionShort(t: (key: Key) => string, permission: string) {
  if (permission === 'files') return t('appPermFilesShort');
  if (permission === 'device') return t('appPermDeviceShort');
  if (permission === 'model') return t('appPermModelShort');
  if (permission === 'browser') return t('appPermBrowserShort');
  if (permission === 'assistant') return t('appPermAssistantShort');
  return connectorNames[permission.slice('connector:'.length)] ?? permission;
}

/** A permission in the member's words. */
export function permissionText(t: (key: Key, vars?: Record<string, string>) => string, permission: string) {
  if (permission === 'files') return t('appPermFiles');
  if (permission === 'device') return t('appPermDevice');
  if (permission === 'model') return t('appPermModel');
  if (permission === 'browser') return t('appPermBrowser');
  if (permission === 'assistant') return t('appPermAssistant');
  // The AWS connector is held to what reads (internal/apps/aws.go).
  if (permission === 'connector:aws') return t('appPermAWS');
  if (permission.startsWith('connector:')) {
    const id = permission.slice('connector:'.length);
    return t('appPermConnector', { name: connectorNames[id] ?? id });
  }
  return permission;
}

function AppIcon({ app, size = 18 }: { app: Card; size?: number }) {
  const icon = useStore((s) => s.icons[`${app.id}@${app.version}`]);
  if (icon) return <img className="app-icon" src={icon} alt="" width={size + 18} height={size + 18} />;
  const Icon = app.source === 'github' ? IconBranch : app.local ? IconFolder : IconGrid;
  return <span className="panel-icon"><Icon size={size} /></span>;
}

export function AppsPane() {
  const t = useT();
  const apps = useStore((s) => s.apps);
  const picked = useStore((s) => s.app);
  const running = useStore((s) => s.running);
  const making = useStore((s) => s.making);
  const sources = useStore((s) => s.sources);
  const list = apps.data?.apps ?? [];
  const mine = list.filter((a) => a.mine);
  const shared = list.filter((a) => !a.mine);
  const row = (a: Card) => (
    <div
      key={a.id} className={`nav-row${picked === a.id ? ' open' : ''}`} data-app={a.id}
      title={a.problem || (a.source ? sourceLocation(a) : a.name)}
      onClick={() => { if (!a.problem && running?.app.id !== a.id) void runApp(a); }}
    >
      <span className={`dot ${a.problem ? 'error' : running?.app.id === a.id ? 'ready' : 'stopped'}`} />
      {a.source === 'github' ? <IconBranch size={13} /> : a.source === 'folder' ? <IconFolder size={13} /> : null}
      <span className="agent-name">{a.name}</span>
    </div>
  );
  return (
    <aside className="pane">
      <div className="pane-head">
        <span className="pane-title">{t('apps')}</span>
        <span className="grow" />
        <button type="button" className="icon-btn sm" title={t('appNew')} data-action="app-new-pane" onClick={() => openDialog({ kind: 'app-new' })}>
          <IconPlus size={14} />
        </button>
        <button type="button" className="icon-btn sm" title={t('refresh')} disabled={apps.loading} onClick={() => void loadApps()}>
          <IconRefresh size={14} />
        </button>
      </div>
      <div className="side-scroll">
        {making.length > 0 && <div className="side-label"><span>{t('appsMaking')}</span></div>}
        {making.map((d) => <DraftRow key={d.id} draft={d} />)}
        {(sources.length > 0 || running?.app.local) && <div className="side-label"><span>{t('appsDevice')}</span></div>}
        {sources.map(row)}
        {running?.app.local && !sources.some((app) => app.id === running.app.id) && row(running.app)}
        {mine.length > 0 && <div className="side-label"><span>{t('appsMine')}</span></div>}
        {mine.map(row)}
        {shared.length > 0 && <div className="side-label"><span>{t('appsShared')}</span></div>}
        {shared.map(row)}
        {!running && !apps.loading && !list.length && !making.length && !sources.length && <div className="session-empty flat">{t('appsNone')}</div>}
      </div>
    </aside>
  );
}

/** The list of apps; nothing while one is open, which AppHost shows. */
export function AppsView() {
  const running = useStore((s) => s.running);
  return running ? null : <AppsList />;
}

/**
 * The open app, full-page. It stays on the page, hidden, while another view
 * is open, so that going back finds it as it was and its calls go on.
 */
export function AppHost() {
  const running = useStore((s) => s.running);
  const shown = useStore((s) => s.view === 'apps');
  if (!running) return null;
  return (
    <div className="app-host" hidden={!shown}>
      <AppFrame key={running.session} />
    </div>
  );
}

function AppsList() {
  const t = useT();
  const apps = useStore((s) => s.apps);
  const picked = useStore((s) => s.app);
  const opening = useStore((s) => s.opening);
  const making = useStore((s) => s.making);
  const sources = useStore((s) => s.sources);
  const sourceError = useStore((s) => s.sourceError);
  const signedIn = useStore((s) => s.tools?.signedIn === true);
  const list = apps.data?.apps ?? [];
  const mine = list.filter((a) => a.mine);
  const shared = list.filter((a) => !a.mine);
  const center = apps.data?.page ?? '';
  return (
    <>
      <Header title={t('apps')} />
      <div className="page">
        <div className="page-inner wide apps-page">
          {!list.length && !making.length && !sources.length && <p className="lead">{t('appsIntro')}</p>}
          <AppActions />
          <MakingSection />
          {sourceError && <Problem text={sourceError} retry={() => void loadApps()} />}
          {sources.length > 0 && <h2 className="page-section">{t('appsDevice')}</h2>}
          {sources.length > 0 && <div className="cards">{sources.map((a) => <AppCard key={a.id} app={a} picked={a.id === picked} busy={opening === a.id} />)}</div>}
          {signedIn && apps.error && <Problem text={apps.error} retry={() => void loadApps()} />}
          {signedIn && !apps.data && apps.loading && <Spinner />}
          {signedIn && apps.data && !apps.data.enabled && <div className="notice">{t('appsOff')}</div>}
          {mine.length > 0 && <h2 className="page-section">{t('appsMine')}</h2>}
          {mine.length > 0 && <div className="cards">{mine.map((a) => <AppCard key={a.id} app={a} picked={a.id === picked} busy={opening === a.id} />)}</div>}
          {shared.length > 0 && <h2 className="page-section">{t('appsShared')}</h2>}
          {shared.length > 0 && <div className="cards">{shared.map((a) => <AppCard key={a.id} app={a} picked={a.id === picked} busy={opening === a.id} />)}</div>}
          <p className="page-note">
            <span>{t('appsNote')}</span>
            {apps.data?.enabled && center && (
              <button type="button" className="link-btn" data-action="app-center" onClick={() => open(center)}>{t('appsOpenCenter')}</button>
            )}
          </p>
        </div>
      </div>
    </>
  );
}

function AppCard({ app, picked, busy }: { app: Card; picked: boolean; busy: boolean }) {
  const t = useT();
  const ref = useShown(picked);
  const [updating, setUpdating] = useState(false);
  const blocked = busy || updating || !!app.problem;
  return (
    <section
      ref={ref} className={`card${picked ? ' picked' : ''}`} data-panel={`app:${app.id}`} data-source={app.source}
      onClick={() => { if (!blocked) void runApp(app); }}
    >
      <div className="panel-head">
        <AppIcon app={app} />
        <div className="panel-title">
          <h1 title={app.name}>{app.name}</h1>
          <div className="panel-sub">
            {app.source ? <span className="tag">{app.source === 'github' ? 'GitHub' : t('appFromFolder')}</span> : !app.mine && <span className="tag">{t('appShared')}</span>}
            {app.permissions.length > 0 && (
              <span className="app-asks" title={app.permissions.map((p) => permissionText(t, p)).join('\n')}>
                <IconShield size={12} /> {app.permissions.map((p) => permissionShort(t, p)).join(' · ')}
              </span>
            )}
          </div>
        </div>
      </div>
      {app.problem ? (
        <p className="card-text draft-problem" title={app.problem}><IconAlert size={13} /> {app.problem}</p>
      ) : (
        <p className={`card-text${app.description ? '' : ' none'}`}>{app.description || t('appNoDescription')}</p>
      )}
      {app.source && <SourceInfo app={app} />}
      <div className="card-foot">
        {app.source ? (
          <SourceActions app={app} busy={busy} updating={updating} setUpdating={setUpdating} />
        ) : (
          <span className="card-owner">{app.mine ? t('you') : app.owner}</span>
        )}
        <span className="grow" />
        {app.mine && !app.local ? (
          <button
            type="button" className="link-btn" data-action="app-manage"
            onClick={(e) => { e.stopPropagation(); openDialog({ kind: 'app-manage', id: app.id, name: app.name }); }}
          >
            {t('appManage')}
          </button>
        ) : app.page ? (
          <button type="button" className="link-btn" onClick={(e) => { e.stopPropagation(); open(app.page); }}>{t('openOnPortal')}</button>
        ) : null}
        <button
          type="button" className="btn small primary" data-action="app-open" disabled={blocked}
          onClick={(e) => { e.stopPropagation(); void runApp(app); }}
        >
          {busy ? <Spinner /> : null} {t('appOpen')}
        </button>
      </div>
    </section>
  );
}

/** The open app: a bar of Spark's own, and the app's frame below it. */
function AppFrame() {
  const t = useT();
  const running = useStore((s) => s.running)!;
  const frame = useRef<HTMLIFrameElement>(null);
  useAppHost(frame, running);
  const app = running.app;
  const items = [
    { label: t('appReload'), onSelect: () => reloadApp() },
    { label: t('appGrants'), onSelect: () => openDialog({ kind: 'app-grants', app }) },
    ...(app.mine && !app.local ? [{ label: t('appManage'), onSelect: () => openDialog({ kind: 'app-manage', id: app.id, name: app.name }) }] : []),
    ...(app.page ? [{ label: t('openOnPortal'), onSelect: () => open(app.page) }] : []),
    { label: t('appClose'), onSelect: () => closeApp() },
  ];
  return (
    <>
      <header className="topbar app-bar">
        <button type="button" className="icon-btn app-back" title={t('appClose')} data-action="app-close" onClick={() => closeApp()}>
          <IconChevron />
        </button>
        <AppIcon app={app} size={12} />
        <div className="topbar-title" title={app.name}>{app.name}</div>
        <span className="app-owner" title={app.source && sourceLocation(app)}>{app.source === 'github' ? 'GitHub' : app.local ? t('appFromFolder') : app.mine ? t('you') : app.owner}</span>
        <span className="grow" />
        <Menu items={items} className="icon-btn" title={t('appMenu')} align="right">
          <IconMore />
        </Menu>
      </header>
      <div className="app-stage">
        {/* No allow-same-origin: the app's pages have no origin, and reach nothing of Spark's. */}
        <iframe
          ref={frame} className="app-frame" title={app.name} src={running.url}
          sandbox="allow-scripts allow-forms" referrerPolicy="no-referrer"
        />
      </div>
    </>
  );
}
