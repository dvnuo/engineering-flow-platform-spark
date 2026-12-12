import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { useT } from '../../store';
import { citeTopic, useTopics } from '../../store/topics';
import type { Topic } from '../../topics';
import { topicMatches, topicQuery } from './topicQuery';
import './topicPicker.css';

interface Trigger {
  text: string;
  start: number;
  end: number;
  query: string;
}

/** The textarea keeps focus while choosing. Opening from the button never edits the draft. */
export function useTopicPicker(agent: string, session: string, text: string, area: RefObject<HTMLTextAreaElement | null>) {
  const t = useT();
  const topics = useTopics(agent, session);
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const [trigger, setTrigger] = useState<Trigger>();
  const [pick, setPick] = useState(0);
  // An undo, recalled message or replacement draft invalidates the saved range.
  const active = topics.length && trigger?.text === text ? trigger : undefined;
  const matches = active ? topicMatches(topics, active.query) : [];
  const chosen = Math.min(pick, matches.length - 1);
  const close = () => setTrigger(undefined);

  useLayoutEffect(() => {
    if (!list.current) return;
    if (chosen <= 0) list.current.scrollTop = 0;
    else list.current.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [chosen, active]);

  const change = (el: HTMLTextAreaElement) => {
    if (!topics.length) return;
    const hit = topicQuery(el.value, el.selectionStart);
    setTrigger(hit && { ...hit, text: el.value });
    setPick(0);
  };

  const toggle = () => {
    const el = area.current;
    if (!el) return;
    el.focus();
    if (active) return close();
    const end = el.selectionEnd;
    const hit = topicQuery(text, end) ?? { start: end, end, query: '' };
    el.setSelectionRange(end, end);
    setTrigger({ ...hit, text });
    setPick(0);
  };

  const choose = (topic: Topic) => {
    if (!active) return;
    const { start, end } = active;
    close();
    citeTopic(topic, { start, end });
    area.current?.focus();
    // React applies the new value after the click. Stay at the removed hash,
    // including when a topic was picked in the middle of a sentence.
    requestAnimationFrame(() => area.current?.setSelectionRange(start, start));
  };

  const keyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!active) return false;
    if (e.key === 'Escape') close();
    else if (e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return false;
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!matches.length) return false;
      setPick((chosen + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length);
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      if (matches.length) choose(matches[chosen]);
      else close(); // A failed search should not accidentally send the draft.
    } else return false;
    e.preventDefault();
    return true;
  };

  const button = topics.length > 0 && (
    <button
      type="button" className="icon-btn topic-trigger" data-action="topic-picker"
      aria-label={t('topicReference')} title={t('topicReference') + ' (#)'} aria-haspopup="listbox"
      aria-expanded={!!active} aria-controls={active ? id : undefined}
      onMouseDown={(e) => e.preventDefault()} onClick={toggle}
    >#</button>
  );

  const menu = active && (
    <div
      ref={list} className="slash topic-picker" id={id} role="listbox"
      aria-label={t('topicReference')} onMouseDown={(e) => e.preventDefault()}
    >
      <div className="slash-title">
        {t(!matches.length ? 'topicNoResults' : active.query ? 'topicSearch' : 'topicRecent')}
      </div>
      {matches.map((topic, i) => (
        <button
          key={topic.id} id={id + '-' + i} type="button" role="option" tabIndex={-1}
          className={`slash-item${chosen === i ? ' active' : ''}`} aria-selected={chosen === i}
          data-topic={topic.id} title={topic.title + '\n' + topic.summary}
          onMouseMove={() => i !== chosen && setPick(i)} onClick={() => choose(topic)}
        >
          <span className="slash-name"># {topic.title}</span>
          {topic.summary && <span className="slash-desc">{topic.summary}</span>}
        </button>
      ))}
    </div>
  );

  const select = (el: HTMLTextAreaElement) => {
    if (active?.text === el.value && (el.selectionStart !== active.end || el.selectionEnd !== active.end)) close();
  };
  return {
    button, menu, change, keyDown, close, select,
    controls: active ? id : undefined,
    descendant: chosen >= 0 ? id + '-' + chosen : undefined,
  };
}
