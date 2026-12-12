import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { api, errorText, on, type AgentView, type VoiceMode, type VoiceStatus } from '../../api';
import { chatKey, emptyDraft, getState, setDraft, toast, useStore, useT } from '../../store';
import { IconDownload, IconMic, IconStop } from '../../icons';
import { megabytes, Modal, Spinner } from '../Common';
import { canCapture, microphone } from './microphone';
import { appendSpeech, pcmWriter, voiceStream } from './voiceSession';
import { VoiceOptions } from './VoiceOptions';
import { editedWord, readVoiceSettings, rememberEdit, saveVoiceSettings, voiceTerms, type VoiceSettings } from './voicePreferences';
import { voiceRenderer, voiceScript } from './voiceText';
import { formatVoiceText } from './voiceFormat';
import './voice.css';

// The first click each run shows the setup. After that the microphone is a
// one-click toggle. The + menu can always reopen setup to change the mode.
let quickMode: VoiceMode | undefined;
const modes: VoiceMode[] = ['standard', 'accurate'];

async function preferences() {
  const vocabulary = await api.VoiceVocabulary();
  const scope = vocabulary.scope;
  const settings = readVoiceSettings(scope, getState().lang === 'zh-Hant-HK');
  return { scope, settings, terms: voiceTerms(vocabulary) };
}

function VoiceSetup({ start, close }: { start: (mode: VoiceMode) => void; close: () => void }) {
  const t = useT();
  const [mode, setMode] = useState<VoiceMode>(quickMode ?? 'standard');
  const [status, setStatus] = useState<VoiceStatus>();
  const [options, setOptions] = useState<Awaited<ReturnType<typeof preferences>>>();
  const [failed, setFailed] = useState('');
  const [preparing, setPreparing] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const load = () => api.VoiceStatus().then(setStatus).catch((e) => setFailed(errorText(e)));
  useEffect(() => {
    void load();
    void preferences().then(setOptions).catch((e) => setFailed(errorText(e)));
    return on<VoiceStatus>('voice:status', setStatus);
  }, []);

  const changeOptions = (settings: VoiceSettings) => {
    if (!options) return;
    try {
      saveVoiceSettings(options.scope, settings);
      setOptions({ ...options, settings });
      setFailed('');
    } catch {
      setFailed(t('voiceOptionsError'));
    }
  };

  const active = preparing || status?.downloading;
  const selected = status?.[mode];
  const install = async () => {
    setPreparing(true);
    setFailed('');
    try {
      await api.PrepareVoice(mode);
    } catch (error) {
      setFailed(errorText(error));
    } finally {
      await load();
      setPreparing(false);
    }
  };
  const leave = async () => {
    if (cancelling) return;
    if (active) {
      setCancelling(true);
      try {
        await api.CancelVoiceDownload();
      } catch (error) {
        setFailed(errorText(error));
        setCancelling(false);
        return;
      }
    }
    close();
  };

  const percent = status?.total ? Math.min(100, Math.floor(100 * status.done / status.total)) : 0;
  const canDownload = selected && selected.bytes >= 0 && status?.signedIn && status.available;
  const size = selected && selected.bytes > 0 ? megabytes(selected.bytes) : '';
  const footer = <>
    <button className="btn ghost" disabled={cancelling} onClick={() => void leave()}>{t('cancel')}</button>
    <span className="grow" />
    {!active && !selected && failed && <button className="btn" onClick={() => { setFailed(''); void load(); }}>{t('retry')}</button>}
    {!active && canDownload && (!selected.installed || size || selected.update) && (
      <button className={selected.installed ? 'btn' : 'btn primary'} data-action="voice-download" onClick={() => void install()}>
        <IconDownload size={14} />
        {failed ? t('retry') : size ? t(selected.installed ? 'voiceUpdate' : 'voiceDownload', { size }) : t('voiceUse')}
      </button>
    )}
    {!active && selected?.installed && (
      <button className="btn primary" data-action="voice-start" onClick={() => start(mode)}><IconMic size={15} />{t('voiceStart')}</button>
    )}
  </>;

  return createPortal(
    <Modal title={t('voiceTitle')} onClose={() => void leave()} footer={footer} busy={!!active} className="voice-setup">
      <p className="voice-intro">{t('voiceIntro')}</p>
      {status ? modes.map((key) => (
        <label key={key} className={'voice-option' + (mode === key ? ' chosen' : '')}>
          <input type="radio" name="voice-mode" value={key} checked={mode === key} disabled={!!active} onChange={() => { setMode(key); setFailed(''); }} />
          <span>
            <strong>{t(key === 'standard' ? 'voiceStandard' : 'voiceAccurate')}</strong>
            <small>{t(key === 'standard' ? 'voiceStandardHint' : 'voiceAccurateHint')}</small>
          </span>
          {status[key].installed && <span className="voice-installed">{t('voiceInstalled')}</span>}
        </label>
      )) : !failed && <Spinner />}
      {options && <VoiceOptions key={options.scope} settings={options.settings} terms={options.terms}
        disabled={!!active} onChange={changeOptions} />}
      {active && (
        <div role="progressbar" aria-label={t('voiceDownloadProgress')} aria-valuenow={percent}>
          <div className="progress"><span style={{ width: percent + '%' }} /></div>
          <div className="progress-note">{t('updateDownloading', { percent: String(percent) })}</div>
        </div>
      )}
      {failed ? <div className="callout error" role="alert">{failed}</div> :
        !active && status && !selected?.installed && !canDownload &&
        <p className="progress-note">{t(status.signedIn ? 'voiceUnavailable' : 'voiceSignIn')}</p>}
    </Modal>, document.body,
  );
}

type Phase = 'idle' | 'starting' | 'listening' | 'stopping';

export function useVoice(key: string, agent: AgentView, area: RefObject<HTMLTextAreaElement | null>) {
  const t = useT();
  const [setup, setSetup] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const [partial, setPartial] = useState('');
  const current = useRef<{ stop: (error?: unknown) => void } | null>(null);
  const blocked = useStore((s) => !!s.dialog || s.closeAsk || s.view !== 'agents' || !!s.single);
  const composing = useRef(false);
  const deferred = useRef('');
  const owner = useStore((s) => JSON.stringify([s.tools?.portal, s.tools?.signedIn, s.tools?.user]));
  const empty = useStore((s) => !s.drafts[key]?.text);
  const learning = useRef('');
  const dictated = useRef<{ scope: string; prefix: string; words: string } | undefined>(undefined);
  useLayoutEffect(() => {
    if (empty) dictated.current = undefined;
  }, [empty]);
  useLayoutEffect(() => {
    learning.current = '';
    dictated.current = undefined;
    current.current?.stop();
  }, [owner]);

  // Capture just the small correction in the callback. Queued messages may
  // be dropped or edited, and a failed send must not teach a replacement.
  const submitted = (text: string) => {
    const last = dictated.current;
    dictated.current = undefined;
    if (!last || !text.startsWith(last.prefix)) return;
    const edit = editedWord(last.words, text.slice(last.prefix.length));
    if (!edit) return;
    const scope = last.scope;
    const hk = getState().lang === 'zh-Hant-HK';
    return () => {
      void api.VoiceVocabulary().then(async (vocabulary) => {
        if (vocabulary.scope === scope && await rememberEdit(scope, hk, edit)) {
          toast(t('voiceLearned', { from: edit.from, to: edit.to }));
        }
      }).catch(() => toast(t('voiceOptionsError'), 'error'));
    };
  };

  const commit = (words: string) => {
    const state = getState();
    if (!words || chatKey(state.agent, state.session) !== key) return;
    if (composing.current) {
      deferred.current = appendSpeech(deferred.current, words);
      return;
    }
    const draft = state.drafts[key] ?? emptyDraft;
    const text = appendSpeech(draft.text, words);
    if (draft.text === text) return;
    const scope = learning.current;
    const previous = dictated.current;
    const prefix = previous?.scope === scope && previous.prefix + previous.words === draft.text
      ? previous.prefix : text.slice(0, text.length - words.length);
    dictated.current = scope && text.length <= 4096 ? { scope, prefix, words: text.slice(prefix.length) } : undefined;
    setDraft(key, { ...draft, text });
  };
  const compositionEnd = () => {
    composing.current = false;
    if (deferred.current) {
      const words = deferred.current;
      deferred.current = '';
      queueMicrotask(() => { if (area.current) commit(words); });
    }
  };
  const stop = () => current.current?.stop();
  const configure = () => {
    if (!canCapture()) return toast(t('voiceUnsupported'), 'error');
    setSetup(true);
  };

  const start = (mode: VoiceMode) => {
    if (current.current || blocked || document.hidden) return;
    setSetup(false);
    setPhase('starting');
    const controller = new AbortController();
    const run = { stop: (error?: unknown) => { void finish(error); } };
    current.current = run;
    let ready = false;
    let failure: unknown;
    let render: ReturnType<typeof voiceRenderer> | undefined;
    const stream = voiceStream(api, mode, (result) => {
      if (current.current !== run || !render) return;
      commit(render(result.final, true));
      setPartial(render(result.partial, false));
    }, run.stop);
    const writer = pcmWriter(stream.push);

    async function finish(error?: unknown) {
      if (error) failure = error;
      if (controller.signal.aborted) return;
      controller.abort(); // release the device synchronously, before flushing the queue
      if (current.current === run) setPhase('stopping');
      writer.flush();
      try {
        await stream.stop();
      } catch (error) {
        failure ??= error;
      }
      if (current.current !== run) return;
      current.current = null;
      setPhase('idle');
      setPartial('');
      if (failure) {
        quickMode = undefined;
        const code = failure instanceof DOMException ? failure.name : errorText(failure);
        switch (code) {
          case 'NotAllowedError':
          case 'SecurityError': return toast(t('voicePermission'), 'error');
          case 'NotFoundError':
          case 'NotReadableError':
          case 'voiceLost': return toast(t('voiceLost'), 'error');
          case 'NotSupportedError':
          case 'voiceUnsupported': return toast(t('voiceUnsupported'), 'error');
          case 'voiceBacklog': return toast(t('voiceBacklog'), 'error');
          default: toast(errorText(failure), 'error');
        }
      }
    }

    void Promise.all([
      stream.ready,
      microphone(controller.signal, (data) => { if (ready && !controller.signal.aborted) writer.push(data); },
        () => run.stop(new Error('voiceLost'))),
      preferences().then(async ({ scope, settings, terms }) => {
        const convert = await voiceScript(settings.script).catch(() => {
          toast(t('voiceScriptError'), 'error');
          return (s: string) => s;
        });
        if (controller.signal.aborted) return;
        render = voiceRenderer(settings, terms, convert, formatVoiceText);
        learning.current = settings.learn ? scope : '';
      }),
    ]).then(() => {
      if (controller.signal.aborted) return;
      if (document.hidden || !document.hasFocus()) return run.stop();
      ready = true;
      quickMode = mode;
      setPhase('listening');
      area.current?.focus();
    }).catch(run.stop);
  };

  // Changing chats unmounts this keyed composer. Retire its callbacks before
  // flushing so a delayed result cannot fill a newer draft or a sent one.
  useLayoutEffect(() => () => {
    const previous = current.current;
    current.current = null;
    previous?.stop();
  }, [key]);
  useEffect(() => {
    if (blocked || agent.state === 'error' || agent.state === 'stopped') stop();
  }, [blocked, agent.state]);
  useEffect(() => {
    if (phase === 'idle') return;
    const hide = () => { if (document.hidden) stop(); };
    window.addEventListener('pagehide', stop);
    document.addEventListener('visibilitychange', hide);
    // A native permission prompt may temporarily take focus while starting.
    if (phase === 'listening') window.addEventListener('blur', stop);
    return () => {
      window.removeEventListener('pagehide', stop);
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('blur', stop);
    };
  }, [phase]);

  const active = phase !== 'idle';
  const title = t(active ? 'voiceStop' : 'voiceTitle');
  return {
    active, stop, submitted, compositionStart: () => { composing.current = true; }, compositionEnd,
    configure,
    dialog: setup && !blocked && <VoiceSetup key={owner} start={start} close={() => { setSetup(false); area.current?.focus(); }} />,
    preview: active && (
      <div className="voice-preview">
        <span className="voice-state" role="status">
          {phase === 'listening' ? <i /> : <Spinner size={12} />}
          {t(phase === 'listening' ? 'voiceListening' : phase === 'starting' ? 'voiceStarting' : 'voiceFinishing')}
        </span>
        <span className="voice-words" ref={(el) => { if (el) el.scrollTop = el.scrollHeight; }}>{partial || (phase === 'listening' && t('voiceReview'))}</span>
      </div>
    ),
    button: (
      <button
        type="button" className={'icon-btn voice-btn' + (active ? ' on' : '')} data-action="voice-toggle"
        title={title} aria-label={title} aria-pressed={active} disabled={phase === 'stopping'}
        onClick={() => active ? stop() : quickMode ? start(quickMode) : configure()}
      >
        {active ? <><IconStop size={20} />{t('voiceStop')}</> : <IconMic size={18} />}
      </button>
    ),
  };
}
