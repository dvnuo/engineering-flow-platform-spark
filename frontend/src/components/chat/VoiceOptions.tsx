import { useRef, useState } from 'react';
import { IconChevron, IconEdit, IconTrash, IconX } from '../../icons';
import { useT } from '../../store';
import { validCorrection, type VoiceSettings, type VoiceTerm } from './voicePreferences';

type Props = {
  settings: VoiceSettings;
  terms: VoiceTerm[];
  onChange: (settings: VoiceSettings) => void;
  disabled: boolean;
};

const scripts = { original: 'voiceOriginal', hk: 'voiceTraditional', simplified: 'voiceSimplified' } as const;
const switches = [['punctuation', 'voicePunctuation'], ['numbers', 'voiceNumbers'], ['learn', 'voiceLearn']] as const;

export function VoiceOptions({ settings, terms, onChange, disabled }: Props) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const open = expanded && !disabled;
  const { corrections } = settings;
  const [editing, setEditing] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [problem, setProblem] = useState<'voiceCorrectionInvalid' | 'voiceCorrectionDuplicate'>();
  const source = useRef<HTMLInputElement>(null);
  const full = !editing && corrections.length >= 128;

  function edit(before = '', after = '') {
    setEditing(before);
    setFrom(before);
    setTo(after);
    setProblem(undefined);
    requestAnimationFrame(() => source.current?.focus());
  }

  function save() {
    if (disabled || full) return;
    const next = { from: from.trim(), to: to.trim() };
    if (!validCorrection(next.from, next.to)) return setProblem('voiceCorrectionInvalid');
    const sourceKey = (value: string) => value.trim().replace(/ +/g, ' ').toLowerCase();
    if (corrections.some((c) => c.from !== editing && sourceKey(c.from) === sourceKey(next.from))) {
      return setProblem('voiceCorrectionDuplicate');
    }
    const list = editing ? corrections.map((c) => c.from === editing ? next : c) : [...corrections, next];
    onChange({ ...settings, corrections: list });
    edit();
  }

  return (
    <section className="voice-options">
      <button type="button" className="voice-disclosure" aria-expanded={open} disabled={disabled} onClick={() => setExpanded(!expanded)}>
        <IconChevron size={14} />{t('voiceOptions')}
        <span>{t(scripts[settings.script])}</span>
      </button>
      {open && <>
        <label className="field voice-script">
          <span>{t('voiceScript')}</span>
          <select value={settings.script} onChange={(e) => onChange({ ...settings, script: e.target.value as VoiceSettings['script'] })}>
            {Object.entries(scripts).map(([key, label]) => <option key={key} value={key}>{t(label)}</option>)}
          </select>
        </label>
        {switches.map(([name, label]) => (
          <label key={name} className="switch">
            <input type="checkbox" role="switch" checked={settings[name]} onChange={(e) => onChange({ ...settings, [name]: e.target.checked })} />
            <span className="switch-track" />
            <span>{t(label)}</span>
          </label>
        ))}
        <p className="voice-hint">{t('voiceLearnHint')}</p>
        <details>
          <summary className="voice-disclosure">
            <IconChevron size={14} />{t('voiceTerms')}<span>{terms.length}</span>
          </summary>
          {terms.length ? (
            <ul className="voice-entries selectable" aria-label={t('voiceTerms')} tabIndex={0}>
              {terms.map(({ term, aliases }) => (
                <li key={term}>
                  <span>{term}</span>
                  {!!aliases.length && <span className="voice-aliases">{t('voiceAliases')} · {aliases.join(' / ')}</span>}
                </li>
              ))}
            </ul>
          ) : <p className="voice-hint">{t('voiceNoTerms')}</p>}
        </details>
        <h3>{t('voiceDictionary')}<span>{corrections.length} / 128</span></h3>
        {full ? <p className="voice-hint">{t('voiceCorrectionFull')}</p> : (
          <form className="field voice-editor" autoComplete="off" onSubmit={(e) => { e.preventDefault(); save(); }}
            onChange={() => setProblem(undefined)}
            onPaste={(e) => {
              // A single-line input would silently join multiple pasted lines.
              if (/[\r\n]/.test(e.clipboardData.getData('text'))) {
                e.preventDefault();
                setProblem('voiceCorrectionInvalid');
              }
            }}
            onKeyDown={(e) => {
              if (e.key !== 'Escape') return;
              if (e.nativeEvent.isComposing || e.keyCode === 229) return e.stopPropagation();
              if (editing || from || to || problem) {
                e.stopPropagation();
                e.preventDefault();
                edit();
              }
            }}
          >
            <input ref={source} aria-label={t('voiceFrom')} placeholder={t('voiceFrom')} value={from} onChange={(e) => setFrom(e.target.value)} />
            <span aria-hidden="true">→</span>
            <input aria-label={t('voiceTo')} placeholder={t('voiceTo')} value={to} onChange={(e) => setTo(e.target.value)} />
            <button type="submit" className="btn small">{t(editing ? 'save' : 'voiceAdd')}</button>
            {editing && <button type="button" className="icon-btn sm" aria-label={t('cancel')} title={t('cancel')} onClick={() => edit()}><IconX size={14} /></button>}
            {problem && <small className="bad" role="alert">{t(problem)}</small>}
          </form>
        )}
        {!!corrections.length && (
          <ul className="voice-entries selectable" aria-label={t('voiceDictionary')}>
            {corrections.map((entry) => (
              <li key={entry.from} className={entry.from === editing ? 'editing' : ''}>
                <span>{entry.from}</span><span aria-hidden="true">→</span><span>{entry.to}</span>
                <button type="button" className="icon-btn sm" title={t('voiceEdit', { from: entry.from })} aria-label={t('voiceEdit', { from: entry.from })}
                  onClick={() => edit(entry.from, entry.to)}><IconEdit size={14} /></button>
                <button type="button" className="icon-btn sm" title={t('voiceRemove', { from: entry.from })} aria-label={t('voiceRemove', { from: entry.from })}
                  onClick={() => {
                    onChange({ ...settings, corrections: corrections.filter((c) => c !== entry) });
                    if (editing === entry.from) edit();
                    else setProblem(undefined);
                  }}><IconTrash size={14} /></button>
              </li>
            ))}
          </ul>
        )}
      </>}
    </section>
  );
}
