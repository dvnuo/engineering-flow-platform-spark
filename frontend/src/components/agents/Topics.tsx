import { useState } from 'react';
import { IconBack, IconBox, IconCheck, IconChevron, IconEdit, IconLayers, IconMore, IconPushpin, IconSearch, IconX } from '../../icons';
import { chatKey, useStore, useT } from '../../store';
import { changeTopic, citeTopic, topicSelected, useTopics } from '../../store/topics';
import type { Topic } from '../../topics';
import { Menu, type MenuItem } from '../Common';
import './topics.css';

const pageSize = 20;

/** Topics select context for the draft. The conversation itself stays open. */
export function Topics({ name }: { name: string }) {
  const t = useT();
  const session = useStore((s) => s.session);
  const quotes = useStore((s) => s.drafts[chatKey(name, session)]?.quotes);
  const topics = useTopics(name, session, true);
  const [all, setAll] = useState(false);
  const [query, setQuery] = useState('');
  const active = topics.filter((topic) => !topic.archived);
  const words = query.trim().replace(/^[#＃]/, '').toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const matches = (topic: Topic) => {
    if (!words.length) return true;
    const text = (topic.title + ' ' + topic.summary).toLocaleLowerCase();
    return words.every((word) => text.includes(word));
  };
  const rows = all ? active.filter(matches) : active.slice(0, 4);
  const archived = all ? topics.filter((topic) => topic.archived && matches(topic)) : [];
  const close = () => {
    setAll(false);
    setQuery('');
  };
  return (
    <section className="topics" aria-label={t(all ? 'topicAll' : 'topicRecent')}>
      <div className="side-label topics-head">
        <b>{t(all ? 'topicAll' : 'topicRecent')}</b>
        <span className="grow" />
        {(all || topics.length > 0) && (
          <button
            type="button" className="topics-toggle" aria-expanded={all} title={t(all ? 'done' : 'topicAll')}
            onClick={all ? close : () => setAll(true)}
          >
            {all ? t('done') : t('topicAllShort')}{!all && <IconChevron size={12} />}
          </button>
        )}
      </div>
      {all && (
        <label className="side-search">
          <IconSearch size={14} />
          <input
            autoFocus value={query} placeholder={t('topicSearch')} aria-label={t('topicSearch')} spellCheck={false}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229 || e.key !== 'Escape') return;
              if (query) setQuery('');
              else close();
            }}
          />
          {query && <button type="button" className="chip-x" aria-label={t('clear')} onClick={() => setQuery('')}><IconX size={12} /></button>}
        </label>
      )}
      <div key={all ? 'all ' + query : 'recent'} className={all ? 'topics-list expanded' : 'topics-list'}>
        <TopicRows rows={rows} active={active} quotes={quotes} />
        {archived.length > 0 && (
          <>
            <div className="session-group flat">{t('topicArchived')}</div>
            <TopicRows rows={archived} active={active} quotes={quotes} />
          </>
        )}
        {!rows.length && !archived.length && (
          <div className="session-empty flat">{t(query.trim() ? 'topicNoResults' : 'topicEmpty')}</div>
        )}
      </div>
    </section>
  );
}

/** Search all topics, but only mount a page of each group until asked for more. */
function TopicRows({ rows, active, quotes }: { rows: Topic[]; active: Topic[]; quotes?: string[] }) {
  const t = useT();
  const [limit, setLimit] = useState(pageSize);
  const more = Math.min(pageSize, rows.length - limit);
  return (
    <>
      {rows.slice(0, limit).map((topic) => (
        <TopicRow key={topic.id} topic={topic} active={active} selected={topicSelected(quotes, topic.id)} />
      ))}
      {more > 0 && (
        <button type="button" className="session-more" onClick={() => setLimit(limit + pageSize)}>
          {t('showMore', { count: String(more) })}
        </button>
      )}
    </>
  );
}

type Edit = 'rename' | 'merge';

function TopicRow({ topic, active, selected }: { topic: Topic; active: Topic[]; selected: boolean }) {
  const t = useT();
  const [edit, setEdit] = useState<Edit | null>(null);
  const label = t(selected ? 'topicRemove' : 'topicReference') + ' · ' + topic.title;
  const items: MenuItem[] = [];
  if (!topic.archived) {
    items.push({
      label: t(topic.pinned ? 'topicUnpin' : 'topicPin'), icon: <IconPushpin size={16} />,
      onSelect: () => changeTopic(topic, { pinned: !topic.pinned }),
    });
  }
  items.push(
    { label: t('topicRename'), icon: <IconEdit size={16} />, onSelect: () => setEdit('rename') },
    { label: t('topicMerge'), icon: <IconLayers size={16} />, onSelect: () => setEdit('merge'), disabled: active.length <= (topic.archived ? 0 : 1) },
    {
      label: t(topic.archived ? 'topicRestore' : 'topicArchive'), icon: topic.archived ? <IconBack size={16} /> : <IconBox size={16} />,
      onSelect: () => changeTopic(topic, { archived: !topic.archived }),
    },
  );
  if (edit) return <TopicEdit topic={topic} mode={edit} active={active} close={() => setEdit(null)} />;
  return (
    <div
      className={selected ? 'topic-row selected' : 'topic-row'} data-topic={topic.id}
      data-archived={topic.archived || undefined} data-pinned={topic.pinned || undefined}
    >
      <button
        type="button" className="topic-reference" aria-label={label} aria-description={topic.summary} aria-pressed={selected}
        title={label + '\n' + topic.summary} onClick={() => citeTopic(topic)}
      >
        <span className="topic-mark" aria-hidden="true">{selected ? <IconCheck size={14} /> : '#'}</span>
        <span className="topic-copy">
          <span className="topic-title">
            <span>{topic.title}</span>
            {topic.pinned && !topic.archived && <IconPushpin size={12} />}
          </span>
          {topic.summary && <span className="topic-summary">{topic.summary}</span>}
        </span>
      </button>
      <Menu items={items} className="icon-btn sm row-more" title={topic.title} align="left"><IconMore size={16} /></Menu>
    </div>
  );
}

/** A merge requires choosing a destination and confirming it explicitly. */
function TopicEdit({ topic, mode, active, close }: { topic: Topic; mode: Edit; active: Topic[]; close: () => void }) {
  const t = useT();
  const merge = mode === 'merge';
  const [value, setValue] = useState(merge ? '' : topic.title);
  const targets = merge ? active.filter((other) => other.id !== topic.id) : [];
  const destination = targets.find((other) => other.id === value);
  const valid = merge ? !!destination : !!value.trim() && value.trim() !== topic.title;
  return (
    <form
      className="topic-edit"
      onKeyDown={(e) => {
        if (!e.nativeEvent.isComposing && e.keyCode !== 229 && e.key === 'Escape') close();
      }}
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        changeTopic(topic, merge ? { mergeInto: value } : { title: value.trim() });
        close();
      }}
    >
      <label className="field">
        <span title={topic.title}>{merge ? '#' + topic.title : t('topicRename')}</span>
        {merge ? (
          <select autoFocus aria-label={t('topicMergeInto')} value={value} onChange={(e) => setValue(e.target.value)}>
            <option value="" disabled>{t('topicMergeInto')}…</option>
            {targets.map((other) => <option key={other.id} value={other.id}>#{other.title}</option>)}
          </select>
        ) : (
          <input autoFocus maxLength={120} value={value} onFocus={(e) => e.target.select()} onChange={(e) => setValue(e.target.value)} />
        )}
        {destination?.summary && <small>{destination.summary}</small>}
      </label>
      <button type="button" className="btn small ghost" onClick={close}>{t('cancel')}</button>
      <button type="submit" className="btn small primary" disabled={!valid}>{t(merge ? 'topicMerge' : 'save')}</button>
    </form>
  );
}
