const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome'].find(p => fs.existsSync(p));

// Bulk add panel: paste box, then one row per job with its hint and Best fit ticks; changes and Save all
// go to the service worker.
test('bulk add panel: paste, review rows with hints and ticks, change a tick, Save all', { skip: !CHROME, timeout: 60000 }, async () => {
  const browser = await require('puppeteer-core').launch({ executablePath: CHROME, headless: true, pipe: true });
  try {
    const page = await browser.newPage(); await page.setContent('<h1>Any page</h1>');
    await page.evaluate(() => {
      const attach = Element.prototype.attachShadow;
      Element.prototype.attachShadow = function (options) { const root = attach.call(this, { ...options, mode: 'open' }); window.testRoot = root; return root; };
      window.calls = []; window.state = null;
      const row = (id, extra) => ({ id, url: `https://jobs.example.test/${id}`, message: '', include: false, ticked: [], profiles: [], hint: null, job: null, ...extra });
      window.chrome = { runtime: { sendMessage: async (m) => {
        window.calls.push(m);
        if (m.type === 'QTS_BULK_ADD_START') {
          window.state = { runId: 'r', saving: false, notes: { duplicates: 1, invalid: 0, tooMany: 0, closed: 2 }, rows: [
            row('r1', { status: 'ready', include: true, ticked: ['a', 'b'], hint: { category: 'DevOps / Cloud', subarea: 'Cloud Infrastructure & Architecture' },
              job: { title: 'Senior AWS DevOps Engineer', company: 'Acme', location: 'Remote', description: 'We run AWS…', descriptionLength: 3000 },
              profiles: [
                { id: 'a', name: 'Cleo', categoryName: 'DevOps / Cloud', state: 'available', hintRank: 1, hintTicked: true },
                { id: 'b', name: 'Sam', categoryName: 'DevOps / Cloud', state: 'available', hintRank: 2, hintTicked: true },
                { id: 'c', name: 'Gil', categoryName: 'Global', state: 'available', hintRank: 3 },
                { id: 'd', name: 'Ann', categoryName: 'AI / ML', state: 'applied' },
              ] }),
            row('r2', { status: 'needs_tab', message: 'This site needs a real page.' }),
            row('r4', { status: 'reading' }),
          ] };
        }
        if (m.type === 'QTS_BULK_ADD_UPDATE' && m.ticked) Object.assign(window.state.rows[0], { ticked: m.ticked, include: m.ticked.length > 0 });
        if (m.type === 'QTS_BULK_ADD_SAVE') Object.assign(window.state.rows[0], { status: 'saved', include: false, message: 'Saved for 2 candidate(s).' });
        return { ok: true, state: window.state };
      } } };
    });
    await page.addScriptTag({ path: path.resolve('extension/content/bulk-add-panel.js') });
    await page.evaluate(() => window.__qtsBulkAddPanel.open());
    await page.waitForFunction(() => window.testRoot?.querySelector('textarea'));
    await page.evaluate(() => { const area = window.testRoot.querySelector('textarea'); area.value = 'https://jobs.example.test/r1'; [...window.testRoot.querySelectorAll('button')].find((b) => b.textContent === 'Read jobs').click(); });
    await page.waitForFunction(() => window.testRoot.querySelectorAll('.job').length === 3);
    const view = () => page.evaluate(() => ({
      summary: window.testRoot.querySelector('.summary').textContent,
      hint: window.testRoot.querySelector('.category-hint')?.textContent,
      ranks: [...window.testRoot.querySelectorAll('.hint-rank')].map((e) => e.textContent),
      checked: [...window.testRoot.querySelectorAll('[data-profile-id]:checked')].map((e) => e.dataset.profileId),
      locked: window.testRoot.querySelector('.job .muted')?.textContent,
      buttons: [...window.testRoot.querySelectorAll('.row-actions button')].map((b) => b.textContent),
      footer: window.testRoot.querySelector('.actions .count').textContent,
    }));
    const first = await view();
    assert.equal(first.summary, '3 jobs · ready 1 · need you 1');
    assert.match(await page.evaluate(() => window.testRoot.querySelector('.content .muted').textContent), /2 closed job\(s\) removed · 1 duplicate link/);
    assert.equal(first.hint, 'Hint: DevOps / Cloud · Cloud Infrastructure & Architecture');
    assert.deepEqual(first.ranks, ['1', '2', '3']);
    assert.deepEqual(first.checked, ['a', 'b']);
    assert.match(first.locked, /Already has this job: Ann/);
    assert.deepEqual(first.buttons, ['Open in tab', 'Retry', 'Remove']);
    assert.equal(first.footer, '1 job(s) · 2 candidate pick(s)');
    assert.equal(await page.evaluate(() => window.testRoot.querySelector('.content').textContent.includes('null')), false, 'no stray "null" text');
    // Tick Gil (#3), then Save all.
    await page.evaluate(() => window.testRoot.querySelector('[data-profile-id="c"]').click());
    await page.waitForFunction(() => window.testRoot.querySelector('.actions .count').textContent.includes('3 candidate'));
    assert.deepEqual(await page.evaluate(() => window.calls.find((m) => m.type === 'QTS_BULK_ADD_UPDATE').ticked), ['a', 'b', 'c']);
    await page.evaluate(() => [...window.testRoot.querySelectorAll('.actions button')].find((b) => b.textContent === 'Save all').click());
    await page.waitForFunction(() => window.testRoot.querySelector('.msg.good')?.textContent === 'Saved for 2 candidate(s).');
    assert.equal(await page.evaluate(() => window.calls.filter((m) => m.type === 'QTS_BULK_ADD_SAVE').length), 1);
  } finally {
    await browser.close();
  }
});

test('bulk add panel: "‹ QTS" goes back to the QTS panel, and "All" shows every candidate, title and company', { skip: !CHROME, timeout: 60000 }, async () => {
  const browser = await require('puppeteer-core').launch({ executablePath: CHROME, headless: true, pipe: true });
  try {
    const page = await browser.newPage(); await page.setContent('<h1>Any page</h1>');
    await page.evaluate(() => {
      const attach = Element.prototype.attachShadow;
      Element.prototype.attachShadow = function (options) { const root = attach.call(this, { ...options, mode: 'open' }); window.testRoot = root; return root; };
      window.launcherOpen = false;
      window.__qtsPageLauncher = { setOpen: (v) => { window.launcherOpen = v; }, syncModeActions: async () => {} };
      const state = { runId: 'r', saving: false, notes: {}, rows: [{ id: 'r1', url: 'https://jobs.example.test/1', status: 'ready', message: '', include: true, ticked: ['a'],
        hint: { category: 'AI / ML', subarea: 'Data Science' }, job: { title: 'Senior Data Scientist', company: 'Beta', location: 'Berlin', description: 'Build models.', descriptionLength: 13 },
        profiles: [{ id: 'a', name: 'Matt', categoryName: 'AI / ML', label: 'Data/AI', labelColor: '#ef4444', state: 'available', hintRank: 1, hintTicked: true },
          { id: 'b', name: 'Denis', categoryName: 'DevOps / Cloud', label: 'DevOps', labelColor: '#2563eb', state: 'available' }] }] };
      window.chrome = { runtime: { sendMessage: async () => ({ ok: true, state }) } };
    });
    await page.addScriptTag({ path: path.resolve('extension/content/bulk-add-panel.js') });
    await page.evaluate(() => window.__qtsBulkAddPanel.open());
    await page.waitForFunction(() => window.testRoot?.querySelector('.job'));
    assert.deepEqual(await page.evaluate(() => ({
      back: window.testRoot.querySelector('.review-back').textContent,
      title: window.testRoot.querySelector('.review-title strong').textContent,
      sub: window.testRoot.querySelector('.job-sub').textContent,
      label: window.testRoot.querySelector('.candidate-label').textContent,
    })), { back: '‹ QTS', title: 'Bulk add', sub: 'Beta · Berlin', label: 'Data/AI' });
    // A finished list with no notes: no stray "null" text where the progress line would be.
    assert.equal(await page.evaluate(() => window.testRoot.querySelector('.content').textContent.includes('null')), false);
    await page.evaluate(() => [...window.testRoot.querySelectorAll('.more')][0].click());
    await page.waitForFunction(() => window.testRoot.querySelectorAll('.group-heading').length === 2);
    assert.deepEqual(await page.evaluate(() => [...window.testRoot.querySelectorAll('.group-heading')].map((h) => h.textContent)), ['Best fit', 'DevOps / Cloud']);
    assert.equal(await page.evaluate(() => window.testRoot.querySelector('input[aria-label="Company"]').value), 'Beta');
    await page.evaluate(() => window.testRoot.querySelector('.review-back').click());
    assert.equal(await page.evaluate(() => window.launcherOpen), true);
    assert.equal(await page.evaluate(() => document.getElementById('qts-bulk-add-panel')), null);
  } finally {
    await browser.close();
  }
});
