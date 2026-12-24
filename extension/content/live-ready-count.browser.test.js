// The panel's "all N" while Auto Apply works (2026-12-24): when an Auto Apply job ends, Today's counts are
// asked again with ready: true and the chip shows the fresh count; in a job list already opened, a submitted
// job leaves the list at once (one that was not submitted stays). Synthetic Manager; nothing is read.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const CHROME = [process.env.QTS_CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome'].find((p) => p && fs.existsSync(p));

test('Auto Apply: the ready count moves as jobs end, with no extra request', { skip: !CHROME, timeout: 60000 }, async () => {
  const browser = await require('puppeteer-core').launch({ executablePath: CHROME, headless: true, pipe: true });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    await page.setContent('<h1>Synthetic job page</h1>');
    await page.evaluate(() => {
      const attach = Element.prototype.attachShadow;
      Element.prototype.attachShadow = function (options) { const root = attach.call(this, options); window.testRoot = root; return root; };
      window.calls = []; window.storageListeners = [];
      window.ready = { 'acc-1': { generation: 0, apply: 4, auto_apply: 31 } };
      const account = { id: 'acc-1', name: 'Test One', category: '', categoryName: 'Global', linkedinStatus: 'live', djinniStatus: 'none', counts: { generation: 0, apply: 4, auto_apply: 31 } };
      window.chrome = {
        runtime: { id: 'fixture', getURL: (p) => `https://extension.test/${p}`, onMessage: { addListener() {}, removeListener() {} },
          sendMessage: async (message) => {
            window.calls.push(message);
            if (message.type === 'QTS_GET_LAUNCHER_STATE') return { active: true };
            if (message.type === 'CHECK_EXTENSION_PAGE_ALLOWED') return { ok: true };
            if (message.type === 'GET_MANAGER_EXTENSION_FEATURES') return { ok: true, canUseApply: true, tabId: 1 };
            if (message.type === 'QTS_DAILY_COUNTS') return { ok: true, urls: 1, jobs: 2, applied: 3, ...(message.ready ? { ready: window.ready } : {}) };
            if (message.type === 'QTS_WORK_ITEMS' && message.mode === 'all') return { ok: true, accounts: [account] };
            if (message.type === 'QTS_WORK_ITEMS' && message.mode === 'auto_apply') {
              return { ok: true, hasMore: false, jobs: [
                { id: 'j1', title: 'Backend Engineer', company: 'Acme', candidateName: 'Test One' },
                { id: 'j2', title: 'Platform Engineer', company: 'Beta', candidateName: 'Test One' },
              ] };
            }
            return { ok: true, accounts: [], applications: [], jobs: [] };
          } },
        storage: {
          local: { get: async () => ({ authExpiresAt: Date.now() + 3600000, qtsSessionUser: { role: 'manager' } }), set: async () => {} },
          onChanged: { addListener(fn) { window.storageListeners.push(fn); }, removeListener() {} },
        },
      };
      window.endJob = (last, before = null) => {
        for (const fn of window.storageListeners) fn({ qtsAutoApplyState: { oldValue: { runs: [], last: before }, newValue: { runs: [], last } } }, 'local');
      };
      window.__qtsInitializeGetJdReview = async () => {};
      window.__qtsGetJdReview = { openManagerSettings: async () => {} };
    });
    await page.addScriptTag({ path: path.resolve('extension/shared/runtime-config.js') });
    await page.addScriptTag({ path: path.resolve('extension/content/page-launcher.js') });
    await page.waitForFunction(() => Boolean(window.__qtsPageLauncher));
    // Opened from the toolbar, as the Manager does: the accounts load once.
    await page.evaluate(() => window.__qtsPageLauncher.toggleFromToolbar());
    const chip = () => page.evaluate(() => window.testRoot.querySelector('[data-work-toggle="auto_apply"] .pick-count')?.textContent);
    await page.waitForFunction(() => window.testRoot.querySelector('[data-work-toggle="auto_apply"] .pick-count')?.textContent === 'all 31');

    // A job ends: Today's counts are asked with ready: true, and the chip follows the fresh count.
    await page.evaluate(() => { window.ready = { 'acc-1': { generation: 0, apply: 4, auto_apply: 30 } }; window.endJob({ endedAt: 111, submitted: true, jobId: 'jX' }); });
    await page.waitForFunction(() => window.testRoot.querySelector('[data-work-toggle="auto_apply"] .pick-count')?.textContent === 'all 30', { timeout: 12000 });
    assert.ok(await page.evaluate(() => window.calls.some((m) => m.type === 'QTS_DAILY_COUNTS' && m.ready === true)), 'Today\'s counts are asked with ready: true');
    assert.equal(await page.evaluate(() => window.calls.filter((m) => m.type === 'QTS_WORK_ITEMS' && m.mode === 'all').length), 1, 'the accounts are not loaded again');

    // A job list already opened: a submitted job leaves it at once; one that was not submitted stays.
    await page.evaluate(() => window.testRoot.querySelector('[data-work-toggle="auto_apply"]').click());
    await page.waitForFunction(() => window.testRoot.querySelector('[data-work-toggle="auto_apply"] .pick-count')?.textContent === 'all 2');
    await page.evaluate(() => window.endJob({ endedAt: 222, submitted: true, jobId: 'j1' }, { endedAt: 111 }));
    assert.equal(await chip(), 'all 1');
    await page.evaluate(() => window.endJob({ endedAt: 333, submitted: false, jobId: 'j2' }, { endedAt: 222 }));
    assert.equal(await chip(), 'all 1');
  } finally {
    await browser.close();
  }
});
