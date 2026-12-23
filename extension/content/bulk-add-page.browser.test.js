const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome'].find(p => fs.existsSync(p));
const PAGE = pathToFileURL(path.resolve('extension/bulk/bulk-add.html')).href;

// The Bulk add page (a full extension page): paste box, then the list on the left and the chosen job on
// the right; changes and Save all go to the service worker (here a fake one).
async function openPage(browser, { access = { ok: true } } = {}) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1400, height: 900 });
  await page.evaluateOnNewDocument((accessReply) => {
    window.calls = []; window.state = null;
    const row = (id, extra) => ({ id, url: `https://jobs.example.test/${id}`, message: '', include: false, ticked: [], profiles: [], hint: null, job: null, ...extra });
    const fake = { runtime: { sendMessage: async (m) => {
      window.calls.push(m);
      if (m.type === 'QTS_BULK_ADD_ACCESS') return accessReply;
      if (m.type === 'QTS_BULK_ADD_START') {
        window.state = { runId: 'r', saving: false, notes: { duplicates: 1, invalid: 0, tooMany: 0, closed: 2 }, rows: [
          row('r1', { status: 'ready', include: true, ticked: ['a', 'b'], hint: { category: 'DevOps / Cloud', subarea: 'Cloud Infrastructure & Architecture' },
            job: { title: 'Senior AWS DevOps Engineer', company: 'Acme', location: 'Remote', description: 'We run AWS…', descriptionLength: 3000 },
            profiles: [
              { id: 'a', name: 'Cleo', categoryName: 'DevOps / Cloud', label: 'DevOps', labelColor: '#2563eb', state: 'available', hintRank: 1, hintTicked: true },
              { id: 'b', name: 'Sam', categoryName: 'DevOps / Cloud', state: 'available', hintRank: 2, hintTicked: true },
              { id: 'c', name: 'Gil', categoryName: 'Global', state: 'available', hintRank: 3 },
              { id: 'e', name: 'Eve', categoryName: 'Backend', state: 'available' },
              { id: 'd', name: 'Ann', categoryName: 'AI / ML', state: 'applied' },
            ] }),
          row('r2', { status: 'ready', include: false, ticked: [], job: { title: '', company: 'Company', description: 'x', descriptionLength: 1, needsCheck: true }, profiles: [] }),
          row('r3', { status: 'needs_tab', message: 'This site needs a real page.' }),
          row('r4', { status: 'tab_reading' }),
        ] };
      }
      if (m.type === 'QTS_BULK_ADD_ROW') return { ok: true, description: 'We run AWS. The whole job text, all 3000 characters of it.' };
      if (m.type === 'QTS_BULK_ADD_UPDATE' && m.ticked) Object.assign(window.state.rows[0], { ticked: m.ticked, include: m.ticked.length > 0 });
      if (m.type === 'QTS_BULK_ADD_SAVE') Object.assign(window.state.rows[0], { status: 'saved', include: false, message: 'Saved for 3 candidate(s).' });
      return { ok: true, state: window.state };
    } } };
    Object.defineProperty(window, 'chrome', { value: fake, configurable: true });
  }, access);
  await page.goto(PAGE);
  return page;
}

test('bulk add page: paste, list on the left, the job on the right with every candidate and the whole text; Save all', { skip: !CHROME, timeout: 60000 }, async () => {
  const browser = await require('puppeteer-core').launch({ executablePath: CHROME, headless: true, pipe: true, args: ['--allow-file-access-from-files'] });
  try {
    const page = await openPage(browser);
    await page.waitForSelector('textarea');
    await page.type('textarea', 'https://jobs.example.test/r1');
    await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Read jobs').click());
    await page.waitForFunction(() => document.querySelectorAll('.row').length === 4);
    const view = () => page.evaluate(() => ({
      summary: document.querySelector('.summary').textContent,
      notes: document.querySelector('.notes').textContent,
      titles: [...document.querySelectorAll('.row .title')].map((e) => e.textContent),
      subs: [...document.querySelectorAll('.row .sub')].map((e) => e.textContent),
      heading: document.querySelector('.detail h2').textContent,
      hint: document.querySelector('.detail .category-hint')?.textContent,
      sections: [...document.querySelectorAll('.detail .section')].map((e) => e.textContent),
      checked: [...document.querySelectorAll('[data-profile-id]:checked')].map((e) => e.dataset.profileId),
      jd: document.querySelector('.detail .jd').textContent,
      footer: document.querySelector('.bottom .count').textContent,
    }));
    await page.waitForFunction(() => document.querySelector('.detail .jd').textContent.includes('whole job text'));
    const first = await view();
    assert.equal(first.summary, '4 jobs · ready 2 · need you 1');
    assert.match(first.notes, /2 closed job\(s\) removed · 1 duplicate link/);
    assert.deepEqual(first.titles, ['Senior AWS DevOps Engineer', 'https://jobs.example.test/r2', 'https://jobs.example.test/r3', 'https://jobs.example.test/r4']);
    assert.deepEqual(first.subs, ['Remote', 'Check the title and company', 'This site needs a real page.', 'Reading in a hidden tab…']);
    assert.equal(first.heading, 'Senior AWS DevOps Engineer');
    assert.equal(first.hint, 'Hint: DevOps / Cloud · Cloud Infrastructure & Architecture');
    // Every candidate is shown at once (no "All" button): Best fit, then each category.
    assert.deepEqual(first.sections.slice(0, 4), ['Best fit', 'AI / ML', 'Backend', 'Job description · 3,000 characters']);
    assert.deepEqual(first.checked, ['a', 'b', 'd']);
    assert.match(first.jd, /whole job text/);
    assert.equal(first.footer, '1 job(s) · 2 candidate pick(s)');
    assert.equal(await page.evaluate(() => document.body.textContent.includes('null')), false, 'no stray "null" text');
    // Tick Gil (#3), then Save all.
    await page.evaluate(() => document.querySelector('[data-profile-id="c"]').click());
    await page.waitForFunction(() => document.querySelector('.bottom .count').textContent.includes('3 candidate'));
    assert.deepEqual(await page.evaluate(() => window.calls.find((m) => m.type === 'QTS_BULK_ADD_UPDATE').ticked), ['a', 'b', 'c']);
    // The needs-tab job: Open in tab, Retry, Remove on the right.
    await page.evaluate(() => document.querySelectorAll('.row')[2].click());
    await page.waitForFunction(() => document.querySelector('.detail .row-actions'));
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.detail .row-actions button')].map((b) => b.textContent)), ['Open in tab', 'Retry', 'Remove']);
    await page.evaluate(() => [...document.querySelectorAll('.bottom button')].find((b) => b.textContent === 'Save all').click());
    await page.waitForFunction(() => document.querySelectorAll('.row .mark.good').length === 1);
    assert.equal(await page.evaluate(() => window.calls.filter((m) => m.type === 'QTS_BULK_ADD_SAVE').length), 1);
  } finally {
    await browser.close();
  }
});

test('bulk add page: a Manager without Bulk add sees why, and nothing else', { skip: !CHROME, timeout: 60000 }, async () => {
  const browser = await require('puppeteer-core').launch({ executablePath: CHROME, headless: true, pipe: true });
  try {
    const page = await openPage(browser, { access: { ok: false, error: 'Bulk add is not turned on for you. Ask your Super Admin.' } });
    await page.waitForSelector('.paste-card p');
    assert.match(await page.evaluate(() => document.querySelector('.paste-card p').textContent), /not turned on/);
    assert.equal(await page.evaluate(() => document.querySelector('textarea')), null);
    assert.deepEqual(await page.evaluate(() => window.calls.map((m) => m.type)), ['QTS_BULK_ADD_ACCESS']);
  } finally {
    await browser.close();
  }
});
