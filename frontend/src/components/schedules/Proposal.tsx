// The card of a schedule the assistant proposed in this conversation
// (efp schedule add): it does nothing until the member confirms it here, or
// in the Scheduled view, where it can be changed first.

import { useState } from 'react';
import type { ScheduleView } from '../../api';
import { confirmSchedule, openSchedule, removeSchedule, runScheduleNow, saveSettings, useStore, useT } from '../../store';
import { IconAlert, IconChevron, IconClock } from '../../icons';
import { Spinner } from '../Common';
import { activeRun, followUps } from '../../scheduleNotes';
import { ruleText, shown } from './when';

/** The schedules the assistant proposed in this conversation, confirmed or not, oldest first. */
export function useProposals(agent: string, session: string): ScheduleView[] {
  const list = useStore((s) => s.schedules.data?.schedules);
  return (list ?? []).filter((s) => s.agent === agent && !!session && s.origin === session);
}

/** Only unresolved follow-ups take space below the replies. */
export function FollowUps({ schedules, busy }: { schedules: ScheduleView[]; busy: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set());
  if (busy) return null;
  const { active, attention } = followUps(schedules, dismissed);
  if (!active.length && !attention.length) return null;
  const dismiss = (id: string) => setDismissed((old) => new Set(old).add(id));
  return (
    <section className="follow-ups" data-follow-ups="">
      <button type="button" className="notice follow-ups-head" aria-expanded={open} data-action="toggle-follow-ups" onClick={() => setOpen(!open)}>
        {active.length > 0 && <span><IconClock size={14} />{t('followUpsActive', { count: String(active.length) })}</span>}
        {attention.length > 0 && <span className="follow-ups-alert"><IconAlert size={14} />{t('followUpsAttention', { count: String(attention.length) })}</span>}
        <IconChevron size={14} />
      </button>
      {open && (
        <div className="follow-ups-list">
          {attention.map((s) => <FollowUp key={s.id} schedule={s} dismiss={dismiss} />)}
          {active.map((s) => <FollowUp key={s.id} schedule={s} />)}
        </div>
      )}
    </section>
  );
}

function FollowUp({ schedule: s, dismiss }: { schedule: ScheduleView; dismiss?: (id: string) => void }) {
  const t = useT();
  const lang = useStore((x) => x.lang);
  const [starting, setStarting] = useState(false);
  const current = activeRun(s);
  const last = s.runs[0];
  const status = () => {
    if (dismiss) {
      if (s.endedWhy === 'limit' || last?.why === 'gaveup') return t('whyGaveUp');
      if (last?.why === 'limit') return t('whyLimit');
      if (last?.outcome === 'skipped') return t('runSkipped');
      if (last?.outcome === 'missed') return t('runMissed');
      return t(last?.outcome === 'stopped' ? 'runStopped' : 'runFailed');
    }
    if (current?.outcome === 'waiting') return t('scheduleWaiting');
    if (current?.nextCheck) return t('scheduleWatchNext', { at: shown(lang, current.nextCheck, false) });
    return current ? t('scheduleRunning') : ruleText(t, lang, s.rule);
  };
  const retry = async () => {
    setStarting(true);
    await runScheduleNow(s.id);
    setStarting(false);
  };
  return (
    <div className="follow-up" data-schedule-note={s.id}>
      <span className="follow-up-name" title={s.name}>{s.name}</span>
      <span className={dismiss ? 'follow-ups-alert' : undefined}>{status()}</span>
      <div className="follow-up-actions">
        {dismiss && (
          <>
            <button type="button" className="link-btn" disabled={starting} onClick={() => void retry()}>{t('retry')}</button>
            {last && <button type="button" className="link-btn" disabled={starting} onClick={() => dismiss(last.id)}>{t('followUpsDismiss')}</button>}
          </>
        )}
        <button type="button" className="link-btn" onClick={() => openSchedule(s.id)}>{t('proposalOpen')}</button>
      </div>
    </div>
  );
}

export function ProposalCard({ schedule: s }: { schedule: ScheduleView }) {
  const t = useT();
  const lang = useStore((x) => x.lang);
  const env = useStore((x) => x.env);
  const [busy, setBusy] = useState('');
  const replaced = useStore((x) => x.schedules.data?.schedules.find((o) => o.id === s.replaces));
  // The first time each day the member is at the computer needs Spark running then.
  const signInHint = s.rule.kind === 'firstuse' && !!env?.signIn && !env.settings.startAtSignIn;
  const act = async (what: string, run: () => Promise<unknown>) => {
    setBusy(what);
    await run();
    setBusy('');
  };
  return (
    <div className="permission proposal" role="group" aria-label={t('proposalTitle')} data-proposal={s.id}>
      <div className="permission-head">
        <IconClock size={16} />
        <b>{t('proposalTitle')}</b>
        <span className="permission-tool" title={s.name}>{s.name}</span>
      </div>
      <div className="permission-text">
        {ruleText(t, lang, s.rule)}
        {' · '}
        {t(s.session ? 'proposalReplyHere' : 'proposalReplyNew')}
        {replaced && <> · {t('proposalReplaces', { name: replaced.name })}</>}
      </div>
      <pre className="permission-detail proposal-prompt">{s.prompt}</pre>
      {s.files.length > 0 && <div className="proposal-files">{s.files.map((f) => f.path).join('  ')}</div>}
      {signInHint && (
        <div className="proposal-hint" data-proposal-hint>
          <span>{t('proposalSignInHint')}</span>
          <button
            type="button" className="link-btn" data-action="proposal-sign-in" disabled={!!busy}
            onClick={() => void act('sign-in', () => saveSettings({ ...env.settings, startAtSignIn: true }))}
          >
            {t('proposalSignInOn')}
          </button>
        </div>
      )}
      <div className="permission-actions">
        <button type="button" className="btn primary" data-action="proposal-confirm" disabled={!!busy} onClick={() => void act('confirm', () => confirmSchedule(s.id))}>
          {t('scheduleConfirm')}
        </button>
        <button type="button" className="btn" data-action="proposal-edit" disabled={!!busy} onClick={() => openSchedule(s.id)}>
          {t('proposalEdit')}
        </button>
        {busy && <Spinner />}
        <span className="grow" />
        <button type="button" className="btn ghost" data-action="proposal-decline" disabled={!!busy} onClick={() => void act('decline', () => removeSchedule(s.id))}>
          {t('proposalDecline')}
        </button>
      </div>
    </div>
  );
}
