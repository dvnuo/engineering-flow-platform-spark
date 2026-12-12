// node --test tools/smoke/schedule-notes.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { en } from '../../frontend/src/i18n/en.ts';
import { hans } from '../../frontend/src/i18n/zh-Hans.ts';
import { hant } from '../../frontend/src/i18n/zh-Hant-HK.ts';
import { followUps, planTurns, runEvents, shownAs, verdict, watchStartBlocked, withoutMarker } from '../../frontend/src/scheduleNotes.ts';

const at = (hhmm) => Date.parse(`2026-12-10T${hhmm}:00+08:00`);
const sch = (id, more) => ({ id, name: id, on: false, proposed: false, runs: [], ...more });
const once = (outcome, why) => sch('once', { ended: new Date(at('09:00')).toISOString(), endedWhy: 'once', runs: [{ id: 'first', outcome, why }] });

test('no completed or paused lines accumulate below the conversation', () => {
  const proposed = sch('proposed', { proposed: true });
  const active = sch('on', { on: true });
  const paused = sch('paused');
  const done = sch('done', { ended: new Date(at('10:30')).toISOString(), endedWhy: 'done' });
  assert.equal(shownAs(proposed), 'proposed');
  assert.equal(shownAs(active), 'active');
  assert.equal(shownAs(paused), 'paused');
  assert.equal(shownAs(done), 'completed');
  assert.equal(shownAs(once('done')), 'completed');
  assert.equal(shownAs({ ...done, proposed: true }), 'proposed');
  assert.equal(shownAs({ ...done, on: true }), 'active');
  const resolved = [proposed, done, paused, ...Array.from({ length: 50 }, () => once('done'))];
  assert.deepEqual(followUps(resolved, new Set()), { active: [], attention: [] });
  assert.deepEqual(followUps([...resolved, active], new Set()), { active: [active], attention: [] });
});

test('a once schedule is off when due but its run may still be working or waiting', () => {
  for (const outcome of ['running', 'waiting']) {
    const s = once(outcome);
    assert.equal(shownAs(s), 'active');
    s.runs.unshift({ id: 'later', outcome: 'skipped' });
    assert.equal(shownAs(s), 'active');
  }
  for (const outcome of ['failed', 'missed', 'skipped', 'stopped']) assert.equal(shownAs(once(outcome)), 'attention');
  assert.equal(shownAs(once('stopped', 'off')), 'paused');
  assert.equal(shownAs(sch('watch', { endedWhy: 'limit' })), 'attention');
  assert.equal(shownAs(sch('watch', { runs: [{ outcome: 'failed' }] })), 'attention');
});

test('a watch starts only when the previous rule has finished', () => {
  const daily = sch('daily', { on: true, rule: { kind: 'daily' }, runs: [{ outcome: 'running' }] });
  assert.equal(watchStartBlocked(daily), true);
  const watch = { ...daily, rule: { kind: 'watch' } };
  assert.equal(watchStartBlocked(watch), false, 'an existing watch can be paused or edited');
  assert.equal(watchStartBlocked({ ...watch, on: false }), true, 'wait for the old run to stop before restarting');
  assert.equal(watchStartBlocked({ ...daily, runs: [{ outcome: 'done' }] }), false);
});

test('rescheduling a failed run does not offer to run the new schedule immediately', () => {
  const s = once('failed');
  s.runs[0].started = new Date(at('09:00')).toISOString();
  s.last = new Date(at('10:00')).toISOString();
  delete s.ended;
  delete s.endedWhy;
  assert.equal(shownAs(s), 'paused');
  s.on = true;
  assert.deepEqual(followUps([s], new Set()), { active: [s], attention: [] });
  s.runs[0].started = s.last;
  assert.equal(shownAs(s), 'attention');
});

test('dismissal is per run and an enabled recurring schedule stays visible', () => {
  const issue = once('failed');
  const recurring = sch('daily', { on: true, runs: [{ id: 'daily-1', outcome: 'failed' }] });
  const list = [issue, recurring];
  assert.deepEqual(followUps(list, new Set()), { active: [], attention: list });
  const dismissed = new Set(['first', 'daily-1']);
  assert.deepEqual(followUps(list, dismissed), { active: [recurring], attention: [] });
  issue.runs.unshift({ id: 'second', outcome: 'failed' });
  assert.deepEqual(followUps(list, dismissed), { active: [recurring], attention: [issue] });
});

test('the summary, exception controls and run events are translated', () => {
  for (const words of [en, hans, hant]) {
    for (const key of ['followUpsActive', 'followUpsAttention', 'schedulesCompleted']) assert.match(words[key], /\{count\}/, key);
    for (const key of ['followUpsDismiss', 'scheduleRunEvent', 'scheduleRunsFolded']) assert.ok(words[key], key);
    assert.doesNotMatch(words.scheduleRunsFolded, /still waiting|仍在等待/i);
  }
});

// --- the messages of scheduled runs ---

const again = 'Check it again now, and end with the `[DONE]` or `[WAITING]` line as before.';
const brief = '\n\n---\nSpark asks this again every 10 minutes, in this conversation, until you say it is over. Each time, check it now.';
const prompt = (name, lead = 'Check build #490.') => `${lead}\n\n(Sent by the schedule “${name}”, 2026-12-10 09:00 Thu, Hong Kong time.)${brief}`;
let clock = at('09:00');
const text = (t, mark) => ({ id: `p${clock}`, type: 'text', text: t, ...(mark ? { schedule: mark } : {}) });
const turn = (words, reply, mark) => {
  clock += 600000;
  return {
    user: { id: `u${clock}`, sessionId: 's', role: 'user', created: clock, completed: 0, parts: [text(words, mark)] },
    replies: [{ id: `a${clock}`, sessionId: 's', role: 'assistant', created: clock + 1000, completed: clock + 5000, parts: [text(reply)] }],
  };
};
const mark = { id: 'sch_490', run: 'run_1', name: 'release-build #490' };
const run = (reply, first = false) => turn(first ? prompt(mark.name) : again, reply, mark);
const waiting = '[WAITING] Still building.';
const shape = (items) => items.map((x) => (x.kind === 'turn' ? x.index : x.indexes));

test('a watch\'s checks still waiting fold; the final reply remains after the schedule is removed', () => {
  clock = at('09:00');
  const turns = [
    turn('Watch build #490 for me.', 'Proposed.'),
    run(waiting, true), run(waiting), run(`**${waiting}**`),
    run('The build moved to the test stage.'), // news
    run(waiting), run(waiting),
    run('Build #490 passed.\n\n[DONE] Build #490 passed.'),
    turn('Thanks.', 'You are welcome.'),
  ];
  const ended = sch('sch_490', { ended: new Date(turns[7].user.created + 30000).toISOString(), endedWhy: 'done' });
  const { items, events } = planTurns(turns, [ended]);
  assert.deepEqual(shape(items), [0, [1, 2, 3], 4, [5, 6], 7, 8]);
  assert.deepEqual(planTurns(turns, []), { items, events });
  assert.deepEqual(events.map((e) => e?.n), [undefined, 1, 2, 3, 4, 5, 6, 7, undefined]);
  assert.equal(events[1].name, 'release-build #490');
  assert.equal(events[1].text, prompt(mark.name));
  assert.equal(verdict('Done.\n> **[done]** it passed'), 'done');
  assert.equal(verdict('No marker here.'), '');
});

test('the latest check of a watch still going stays shown; completed checks fold', () => {
  clock = at('09:00');
  const turns = [run(waiting, true), run(waiting), run(waiting)];
  const on = sch('sch_490', { on: true, runs: [{ outcome: 'running' }] });
  assert.deepEqual(shape(planTurns(turns, [on]).items), [[0, 1], 2]);
  // A skipped due time goes ahead of a run that still waits for the member.
  const skipped = sch('sch_490', { on: false, runs: [{ outcome: 'skipped' }, { outcome: 'waiting' }] });
  assert.deepEqual(shape(planTurns(turns, [skipped]).items), [[0, 1], 2]);
  // Not known (a conversation's own window): the latest stays shown.
  assert.deepEqual(shape(planTurns(turns, undefined).items), [[0, 1], 2]);
  // Over (or gone), the last one folds too.
  assert.deepEqual(shape(planTurns(turns, []).items), [[0, 1, 2]]);
});

test('a run sent before Spark marked them is told by its text, in each language', () => {
  clock = at('09:00');
  const zh = `汇总昨天失败的构建。\n\n（由定时任务「每天早上汇总构建」发送，香港时间 2026-12-10 09:00 Thu。）\n\n附带的文件：\n- /workspace/uploads/build-owners.md`;
  const hk = `看看構建。\n\n（由定時任務「構建」發送，香港時間 2026-12-10 09:00 Thu。）`;
  const turns = [turn(prompt('nightly'), waiting), turn(again, waiting), turn(zh, 'ok'), turn(hk, 'ok')];
  const events = runEvents(turns.map((t) => t.user));
  assert.deepEqual(events.map((e) => e && [e.key, e.name, e.n]), [
    ['name:nightly', 'nightly', 1], ['name:nightly', 'nightly', 2], ['name:每天早上汇总构建', '每天早上汇总构建', 1], ['name:構建', '構建', 1],
  ]);
});

test('the member\'s own words that look like a run are theirs', () => {
  clock = at('09:00');
  const line = '(Sent by the schedule “nightly”, 2026-12-10 09:00 Thu, Hong Kong time.)';
  const looks = [
    again, // a check's words with no run before them
    line, // the line alone, with no prompt before it
    `Why does it say\n\n> ${line}`, // quoted
    `What is this?\n\n${line}\n\nAnd why?`, // words after it
    `Look:\n\n(Sent by the schedule “nightly”, yesterday, Hong Kong time.)`, // not Spark's time
    `Look: ${line}`, // not a paragraph of its own
  ];
  const events = runEvents(looks.map((t) => turn(t, 'ok').user));
  assert.deepEqual(events, looks.map(() => undefined));
  // An errand's outcome is never a run, whatever it says.
  const errand = turn(prompt('nightly'), 'ok').user;
  errand.parts[0].errand = { id: 'e', agent: 'x', title: 't', state: 'done' };
  assert.equal(runEvents([errand])[0], undefined);
});

test('a fold is broken by the member\'s own message between the checks', () => {
  clock = at('09:00');
  const turns = [run(waiting, true), run(waiting), turn('Any news?', 'Not yet.'), run(waiting), run(waiting)];
  assert.deepEqual(shape(planTurns(turns, []).items), [[0, 1], 2, [3, 4]]);
});

test('a check\'s reply is shown without its mark, and the stored text keeps it', () => {
  const stored = 'Build #490 passed: 1,212 tests.\n\n[DONE] Build #490 passed.';
  assert.equal(withoutMarker(stored), 'Build #490 passed: 1,212 tests.\n\nBuild #490 passed.');
  assert.equal(stored, 'Build #490 passed: 1,212 tests.\n\n[DONE] Build #490 passed.');
  assert.equal(verdict(stored), 'done', 'what is stored still reads as done');
  assert.equal(withoutMarker('[WAITING] Still building.'), 'Still building.');
  assert.equal(withoutMarker('**[WAITING]** Still building.'), 'Still building.');
  assert.equal(withoutMarker('**[waiting] Still building.**'), '**Still building.**');
  assert.equal(withoutMarker('`[DONE]`: it passed'), 'it passed');
  assert.equal(withoutMarker('It is still compiling. [WAITING]'), 'It is still compiling.');
  assert.equal(withoutMarker('Still going.\n\n[WAITING]'), 'Still going.');
  // A mark within the reply, not at a start or end, stays.
  assert.equal(withoutMarker('Line one.\nThe [DONE] list.\nLast line.'), 'Line one.\nThe [DONE] list.\nLast line.');
});
