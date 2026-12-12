// run.ps1 -Script tools\smoke\app-sources.js -Pick examples\apps\hello
// Only the local example, the built-in demo and its GitHub are used.
(async () => {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  while (!window.go?.desktop?.Smoke) await sleep(100);
  const report = (line) => window.go.desktop.Smoke.Report(String(line));
  const one = (sel) => document.querySelector(sel);
  const all = (sel) => [...document.querySelectorAll(sel)];
  const expect = (value, what) => { if (!value) throw new Error(what); };
  const until = async (what, test) => {
    const end = Date.now() + 60000;
    do {
      const result = test();
      if (result) return result;
      const error = one('.modal [role="alert"], .toast.error, .trial-note.bad');
      if (error) throw new Error(what + ': ' + error.innerText);
      await sleep(150);
    } while (Date.now() < end);
    throw new Error('Timed out waiting for ' + what + ': ' + document.body.innerText.slice(0, 500));
  };
  const click = async (sel) => (await until(sel, () => one(sel + ':not(:disabled)'))).click();
  const field = (id) => one('[data-field="' + id + '"]');
  const fill = (id, value) => {
    const input = field(id);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const source = '.card[data-source="github"]';
  const local = '.card[data-source="folder"]';
  try {
    (await until('demo mode', () => all('button').find((b) => /演示|示範|demo/i.test(b.textContent)))).click();
    await until('a connected assistant', () => one('.pill.ready'));
    await click('.rail [data-nav="apps"]');
    await until('local apps without sign-in', () => one('[data-action="app-folder"]') && one('[data-action="app-new"]'));
    await click('[data-action="app-folder"]');
    const added = await until('the saved folder', () => one(local));
    expect(added.innerText.includes('Hello Spark'), 'missing local app name');
    expect(!one('.app-host, [data-action="app-allow"]'), 'adding a folder must not open the app');
    await click(local + ' [data-action="app-open"]');
    await click('[data-action="app-allow"]');
    await until('the local app', () => one('.app-host iframe.app-frame'));
    await click('[data-action="app-close"]');
    await click(local + ' [data-action="app-remove"]');
    await click('[data-action="app-remove-confirm"]');
    await until('the folder to disappear', () => !one(local) && !one('.modal'));
    await report('Local app added, opened and removed before sign-in');

    await click('[data-action="app-github"]');
    await click('[data-action="app-github-setup"]');
    await click('[data-action="portal-sign-in"]');
    await until('Portal sign-in', () => one('[data-action="portal-sign-out"]'));
    await click('.rail [data-nav="apps"]');
    await click('[data-action="app-github"]');
    await until('the GitHub form', () => field('app-repository'));
    fill('app-repository', 'https://github.com/demo-member/spark-examples');
    fill('app-ref', 'main');
    fill('app-dir', 'apps/hello');
    await click('[data-action="app-pull"]');
    const card = await until('the saved source', () => one(source));
    expect(card.innerText.includes('demo-member/spark-examples/apps/hello'), 'missing repository or directory');
    expect(card.innerText.includes('main') && card.querySelector('.app-source-version code')?.textContent, 'missing branch or version');
    expect(!one('.app-host, [data-action="app-allow"]'), 'pulling must not open the app');
    await click(source + ' [data-action="app-open"]');
    await click('[data-action="app-allow"]');
    await until('the GitHub app', () => one('.app-host iframe.app-frame'));
    await click('[data-action="app-close"]');
    const before = new Set(all('.toast'));
    await click(source + ' [data-action="app-update"]');
    await until('update result', () => all('.toast.info').find((item) => !before.has(item)));
    expect(all(source).length === 1, 'updating must not add a second card');
    await click(source + ' [data-action="app-remove"]');
    await click('[data-action="app-remove-confirm"]');
    await until('the source to disappear', () => !one(source) && !one('.modal'));
    await report('GitHub app pulled, opened, updated and removed');

    // Pick an example and start once. No second Send, and the build instructions stay out of chat.
    const app = window.go.desktop.App;
    const send = app.SendAppMessage.bind(app);
    const requests = [];
    app.SendAppMessage = (...args) => {
      requests.push(args);
      return send(...args);
    };
    await click('[data-action="app-new"]');
    await until('the examples', () => all('[data-action="app-example"]').length >= 2);
    all('[data-action="app-example"]')[1].click();
    const name = await until('the suggested name', () => field('app-name').value);
    const what = field('app-what').value;
    expect(what.length > 0, 'the example did not fill in the request');
    await click('[data-action="app-new-create"]');
    const request = await until('the sent request', () => all('.msg.user:not(.pending)').find((row) => row.innerText.includes(what)));
    expect(request.innerText.includes(name) && !/\/workspace\/|efp-app\.json|efp app|spark-apps\.md/i.test(request.innerText), 'unexpected user message');
    await until('the app preview beside the conversation', () => one('.trial .trial-slot') && one('.trial-host iframe.app-frame'));
    expect(all('.msg.user:not(.pending)').filter((row) => row.innerText.includes(what)).length === 1, 'request sent twice');
    await report('New app request sent once, preview opened');
    expect(requests.length === 1, 'unexpected number of app requests');
    const [draft, agent, session] = requests[0];
    await until('the assistant to finish', () => one('.composer .send:not(.stop):not(.steer)'));
    await click('.rail [data-nav="apps"]');
    const resume = await until('the draft to resume', () => one('.card[data-draft="' + draft + '"] :is([data-action="draft-continue"],[data-action="draft-try"]):not(:disabled)'));
    resume.click();
    await until('the original conversation and preview', () => one('.trial .trial-slot') && one('.composer textarea') &&
      all('.msg.user:not(.pending)').some((row) => row.innerText.includes(what)));
    expect(requests.length === 1, 'resuming a draft sent its initial request again');
    const box = one('.composer textarea');
    const followUp = 'Change the heading to Weekly notes';
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, followUp);
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await click('.composer .send:not(.stop):not(.steer)');
    await until('a follow-up request', () => all('.msg.user:not(.pending)').some((row) => row.innerText.includes(followUp)));
    expect(requests.length === 2 && requests[1][0] === draft && requests[1][1] === agent &&
      requests[1][2] === session && requests[1][3] === followUp, 'modification was not sent to the same draft and conversation');
    await report('Resuming did not resend the original request, modification reached the same draft');
    await report('PASSED');
  } catch (e) {
    await report('FAILED ' + (e.stack || e));
  }
  await sleep(1000);
  await report('DONE');
})();
