const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

// Bulk add in the service worker, against a fake Chrome, a fake network and a fake QTS server.
const LONG = 'Requirements: 5+ years with AWS, Kubernetes and Terraform. You will own our cloud platform. '.repeat(6);
const LAUNCHER = { id: 'qts', tab: { id: 4, index: 2, windowId: 7 }, frameId: 0, url: 'https://jobs.example.test/somewhere' };
function setup({ signedIn = true, assigned = true, hiddenTab = null } = {}) {
  const session = {}; const listeners = []; const api = []; const tabs = []; const openTabs = []; const focused = []; const removed = [];
  const ctx = {
    console, URL, AbortSignal, setTimeout, clearTimeout, Promise, Map, Set, JSON, Date, Math, Error,
    fetch: async (url) => {
      const jobs = { 'https://api.ashbyhq.com/posting-api/job-board/acme?includeCompensation=true': { jobs: [{ id: 'j1', title: 'Senior DevOps Engineer', location: 'Remote', descriptionPlain: LONG }] } };
      if (jobs[url]) return { status: 200, text: async () => JSON.stringify(jobs[url]) };
      // A site that draws its job with JavaScript: the page itself is an empty shell.
      if (url.startsWith('https://careers.app.test/')) return { status: 200, url, text: async () => '<html><body><div id="root"></div></body></html>' };
      return { status: 404, text: async () => '' };
    },
    chrome: {
      runtime: { id: 'qts', getURL: (p) => `chrome-extension://qts/${p}`, onMessage: { addListener: (fn) => listeners.push(fn) } },
      storage: {
        session: { get: async (keys) => Object.fromEntries(keys.filter((k) => k in session).map((k) => [k, session[k]])), set: async (o) => Object.assign(session, JSON.parse(JSON.stringify(o))), remove: async (k) => { delete session[k]; } },
        local: { get: async () => (signedIn ? { authExpiresAt: Date.now() + 60_000, qtsSessionUser: { role: 'manager' } } : {}) },
      },
      tabs: {
        create: async (o) => { tabs.push(o); const t = { id: 9, url: o.url }; if (String(o.url).includes('/bulk/')) openTabs.push(t); return t; },
        query: async (q = {}) => (q.url ? openTabs.filter((t) => t.url === q.url) : openTabs),
        remove: async (id) => { removed.push(id); },
        update: async (id, o) => { focused.push([id, o]); return { id }; },
      },
      windows: { update: async () => ({}) },
      scripting: { executeScript: async () => [] },
    },
    workerApiRequest: async (method, route, body) => {
      api.push(JSON.parse(JSON.stringify({ method, route, body })));
      if (route.endsWith('/check')) return { success: true, exists: false, profiles: [
        { id: 'p1', name: 'Cleo', categoryName: 'DevOps / Cloud', state: 'available' },
        { id: 'p2', name: 'Sam', categoryName: 'DevOps / Cloud', state: 'available' },
        { id: 'p3', name: 'Ann', categoryName: 'AI / ML', state: 'applied' },
      ] };
      if (route.endsWith('/save')) return { success: true, savedCount: body.profileIds.length, results: body.profileIds.map((id) => ({ profileId: id, status: 'saved', message: 'Saved to Jobs.' })) };
      return { success: false };
    },
    applyCategoryHint: async (profiles) => ({
      profiles: profiles.map((p, i) => ({ ...p, hintRank: i + 1, ...(p.id === 'p1' ? { hintTicked: true } : {}) })),
      tickedIds: ['p1'],
      categoryHint: { category: 'DevOps / Cloud', subarea: 'Cloud Infrastructure & Architecture', second: null },
    }),
    getJdProfileState: (p) => p.state || 'available',
    getManagerExtensionFeatures: async () => ({ success: true, features: { canUseBulkAdd: assigned } }),
    ...(hiddenTab ? { readJobInHiddenTab: hiddenTab } : {}),
  };
  ctx.self = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const file of ['bulk-job-reader.js', '../background/bulk-add.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, file), 'utf8'), ctx, { filename: file });
  // Messages come from the Bulk add page (its own tab, id 1); the launcher is a content script on a web page.
  const send = (msg, sender = { id: 'qts', tab: { id: 1 }, frameId: 0, url: 'chrome-extension://qts/bulk/bulk-add.html' }) => new Promise((resolve) => {
    // Copied out of the sandbox, so plain comparisons work.
    const handled = listeners.some((fn) => fn(msg, sender, (r) => resolve(r === undefined ? r : JSON.parse(JSON.stringify(r)))) === true);
    if (!handled) resolve(undefined);
  });
  const until = async (check) => { for (let i = 0; i < 100; i += 1) { const r = await send({ type: 'QTS_BULK_ADD_STATE' }); if (check(r.state)) return r.state; await new Promise((s) => setTimeout(s, 20)); } throw Error('timed out'); };
  return { send, until, api, tabs, session, openTabs, focused, removed };
}

test('paste â†’ read â†’ check â†’ hint â†’ change ticks â†’ Save all saves the ticked candidates', async () => {
  const { send, until, api } = setup();
  const started = await send({ type: 'QTS_BULK_ADD_START', text: 'https://jobs.ashbyhq.com/acme/j1\nhttps://jobs.ashbyhq.com/acme/j1?utm_source=x\nhttps://jobs.ashbyhq.com/acme/gone\nhttps://www.linkedin.com/jobs/view/5' });
  assert.equal(started.ok, true);
  const ready = await until((s) => s.rows.every((r) => !['queued', 'reading'].includes(r.status)));
  assert.equal(ready.notes.duplicates, 1);
  // The closed job left the list; only its count stays.
  assert.equal(ready.notes.closed, 1);
  assert.equal(ready.rows.length, 2);
  const [job, linkedin] = ready.rows;
  assert.deepEqual([job.status, job.job.title, job.job.company, job.hint.category, job.ticked, job.include], ['ready', 'Senior DevOps Engineer', 'Acme', 'DevOps / Cloud', ['p1'], true]);
  assert.equal(job.profiles.find((p) => p.id === 'p3').state, 'applied');
  assert.equal(linkedin.status, 'needs_tab');
  assert.deepEqual(api[0].body, { scope: 'manual', job: { jobUrl: 'https://jobs.ashbyhq.com/acme/j1', jobTitle: 'Senior DevOps Engineer', company: 'Acme' } });
  // The Manager adds Sam, tries to tick the applied Ann (refused), and fixes the company name.
  assert.equal((await send({ type: 'QTS_BULK_ADD_UPDATE', rowId: job.id, ticked: ['p1', 'p2', 'p3'], company: 'Acme Labs' })).ok, true);
  assert.equal((await send({ type: 'QTS_BULK_ADD_SAVE' })).ok, true);
  const save = api.find((c) => c.route.endsWith('/save'));
  assert.deepEqual(save.body.profileIds, ['p1', 'p2']);
  assert.equal(save.body.manualEntry, true);
  assert.equal(save.body.job.company, 'Acme Labs');
  assert.ok(save.body.job.description.length > 200);
  const after = await until((s) => s.rows[0].status === 'saved');
  assert.equal(after.rows[0].include, false);
  assert.match(after.rows[0].message, /Saved for 2/);
  // Nothing left to save.
  assert.equal((await send({ type: 'QTS_BULK_ADD_SAVE' })).ok, false);
});

test('signed out: nothing starts; other senders are refused; Clear empties the list', async () => {
  const out = setup({ signedIn: false });
  assert.match((await out.send({ type: 'QTS_BULK_ADD_START', text: 'https://jobs.ashbyhq.com/acme/j1' })).error, /Sign in/);
  // Not switched on by Super Admin: the panel does not open and nothing starts.
  const off = setup({ assigned: false });
  assert.match((await off.send({ type: 'QTS_OPEN_BULK_ADD' }, LAUNCHER)).error, /not turned on/);
  assert.match((await off.send({ type: 'QTS_BULK_ADD_ACCESS' })).error, /not turned on/);
  assert.match((await off.send({ type: 'QTS_BULK_ADD_START', text: 'https://jobs.ashbyhq.com/acme/j1' })).error, /not turned on/);
  const { send, until, tabs } = setup();
  assert.equal((await send({ type: 'QTS_BULK_ADD_START', text: 'no links here' })).ok, false);
  assert.match((await send({ type: 'QTS_BULK_ADD_STATE' }, { id: 'other', tab: { id: 1 }, frameId: 0, url: 'chrome-extension://qts/bulk/bulk-add.html' })).error, /its own QTS page/);
  // A web page's content script may open the page, but never read or change the list.
  assert.match((await send({ type: 'QTS_BULK_ADD_STATE' }, LAUNCHER)).error, /its own QTS page/);
  assert.match((await send({ type: 'QTS_BULK_ADD_START', text: 'https://jobs.ashbyhq.com/acme/j1' }, LAUNCHER)).error, /its own QTS page/);
  await send({ type: 'QTS_BULK_ADD_START', text: 'https://www.linkedin.com/jobs/view/5' });
  const s = await until((st) => st.rows[0].status === 'needs_tab');
  await send({ type: 'QTS_BULK_ADD_OPEN', rowId: s.rows[0].id });
  assert.equal(tabs[0].url, 'https://www.linkedin.com/jobs/view/5');
  await send({ type: 'QTS_BULK_ADD_CLEAR' });
  assert.equal((await send({ type: 'QTS_BULK_ADD_STATE' })).state, null);
});


test('pages that need a browser are read in a hidden tab, one at a time; LinkedIn is never opened', async () => {
  const opened = []; let open = 0; let most = 0;
  const hiddenTab = async (openerTabId, url) => {
    opened.push([openerTabId, url]); open += 1; most = Math.max(most, open);
    await new Promise((r) => setTimeout(r, 30)); open -= 1;
    if (url.includes('gone')) return { title: '', company: '', location: '', workplaceType: '', employmentType: '', description: 'This job is no longer available.' };
    return { title: 'AI Engineer', company: 'Playrix', location: 'Remote', workplaceType: '', employmentType: '', description: LONG + LONG };
  };
  const { send, until } = setup({ hiddenTab });
  await send({ type: 'QTS_BULK_ADD_START', text: 'https://careers.app.test/job/1\nhttps://careers.app.test/job/2\nhttps://careers.app.test/job/gone\nhttps://www.linkedin.com/jobs/view/7' });
  const s = await until((st) => st.rows.every((r) => !['queued', 'reading', 'tab_queued', 'tab_reading'].includes(r.status)));
  assert.deepEqual(s.rows.map((r) => [r.status, r.job?.company || null]), [['ready', 'Playrix'], ['ready', 'Playrix'], ['needs_tab', null]]);
  assert.equal(s.notes.closed, 1);
  assert.equal(most, 1, 'one hidden tab at a time');
  assert.equal(opened.some(([, u]) => u.includes('linkedin')), false);
  assert.equal(opened[0][0], 1, 'opened next to the Bulk add page');
  assert.match(s.rows[2].message, /LinkedIn/);
});

test('the launcher opens Bulk add as its own page next to the tab, or brings the open one forward', async () => {
  const { send, tabs, openTabs, focused, removed } = setup();
  assert.equal((await send({ type: 'QTS_OPEN_BULK_ADD' }, LAUNCHER)).ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(tabs[0])), { url: 'chrome-extension://qts/bulk/bulk-add.html', active: true, windowId: 7, index: 3, openerTabId: 4 });
  openTabs.push({ id: 12, windowId: 7, url: 'chrome-extension://qts/bulk/bulk-add.html' });
  assert.equal((await send({ type: 'QTS_OPEN_BULK_ADD' }, LAUNCHER)).ok, true);
  assert.equal(tabs.length, 1, 'no second Bulk add tab');
  // The open page (9) comes forward; an extra copy (12) is closed: one Bulk add page only.
  assert.deepEqual(JSON.parse(JSON.stringify(focused)), [[9, { active: true }]]);
  assert.deepEqual(JSON.parse(JSON.stringify(removed)), [12]);
  // The open page itself may use Bulk add.
  assert.equal((await send({ type: 'QTS_BULK_ADD_ACCESS' }, { id: 'qts', tab: { id: 9 }, frameId: 0, url: 'chrome-extension://qts/bulk/bulk-add.html' })).ok, true);
});

test('hidden tab: a job inside an embedded job board is read from the board, or from the frame\'s text alone', async () => {
  const hiddenTab = async (openerTabId, url) => (url.endsWith('/1')
    ? { frameUrls: ['https://jobs.ashbyhq.com/acme/j1'], titles: ['Careers'], title: '', company: '', location: '', description: 'Careers at Acme\n\nJob from the embedded job board:\n' + LONG }
    : { frameUrls: ['https://boards.example-ats.test/x'], titles: ['Join us', 'Platform Engineer'], title: '', company: 'Beta', location: '', description: 'Menu\nAbout Beta\nNews\n\nJob from the embedded job board:\nPlatform Engineer\nBeta\n' + LONG + LONG });
  const { send, until } = setup({ hiddenTab });
  await send({ type: 'QTS_BULK_ADD_START', text: 'https://careers.app.test/job/1\nhttps://careers.app.test/job/2' });
  const s = await until((st) => st.rows.every((r) => r.status === 'ready'));
  assert.deepEqual(s.rows.map((r) => [r.job.title, r.job.company]), [['Senior DevOps Engineer', 'Acme'], ['Platform Engineer', 'Beta']]);
  assert.match(s.rows[1].job.description, /^Platform Engineer/);
});

test('hidden tab: a company page whose embedded Greenhouse board says the job is gone (error=true) is closed', async () => {
  const hiddenTab = async () => ({ frameUrls: ['https://job-boards.eu.greenhouse.io/embed/job_board?for=spektrum&error=true'], titles: ['Jobs'], title: '', company: '', location: '', description: 'Jobs\n\nJob from the embedded job board:\n112 jobs\n' + LONG });
  const { send, until } = setup({ hiddenTab });
  await send({ type: 'QTS_BULK_ADD_START', text: 'https://careers.app.test/jobs?gh_jid=5059041101' });
  const s = await until((st) => st.rows.length === 0);
  assert.equal(s.notes.closed, 1);
});

test('Scan from the QTS panel: one Bulk add page shows the links; a second Scan adds only new links there; a second page copy closes', async () => {
  const { send, until, tabs, openTabs, focused, removed } = setup();
  const first = await send({ type: 'QTS_BULK_ADD_SCAN', text: 'https://jobs.ashbyhq.com/acme/j1' }, LAUNCHER);
  assert.equal(first.ok, true);
  assert.equal(tabs.length, 1, 'the Bulk add page opened');
  assert.equal(tabs[0].url, 'chrome-extension://qts/bulk/bulk-add.html');
  await until((st) => st.rows[0].status === 'ready');
  // Scan again: the same tab comes forward; only the new link is added.
  const second = await send({ type: 'QTS_BULK_ADD_SCAN', text: 'https://jobs.ashbyhq.com/acme/j1\nhttps://www.linkedin.com/jobs/view/5' }, LAUNCHER);
  assert.deepEqual([second.ok, second.added], [true, 1]);
  assert.equal(tabs.length, 1, 'no second Bulk add page');
  assert.equal(JSON.parse(JSON.stringify(focused)).at(-1)[0], 9);
  const s2 = await until((st) => st.rows.length === 2 && st.rows[1].status === 'needs_tab');
  assert.equal(s2.rows[0].status, 'ready', 'the first job kept');
  // A second copy of the page (opened by hand) hands over to the first and closes.
  openTabs.push({ id: 15, url: 'chrome-extension://qts/bulk/bulk-add.html' });
  const copy = await send({ type: 'QTS_BULK_ADD_ACCESS' }, { id: 'qts', tab: { id: 15 }, frameId: 0, url: 'chrome-extension://qts/bulk/bulk-add.html' });
  assert.equal(copy.duplicate, true);
  assert.deepEqual(JSON.parse(JSON.stringify(removed)), [15]);
  // More than 50: refused (the panel blocks it too).
  assert.match((await send({ type: 'QTS_BULK_ADD_SCAN', text: Array.from({ length: 52 }, (_, i) => 'https://jobs.ashbyhq.com/acme/x' + i).join('\n') }, LAUNCHER)).error, /Only 50 links .* Remove 2/);
  // Nothing to scan: refused, no page.
  assert.match((await send({ type: 'QTS_BULK_ADD_SCAN', text: 'no links' }, LAUNCHER)).error, /Paste at least one job link/);
});
