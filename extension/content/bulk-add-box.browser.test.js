// The QTS panel's Bulk add paste box (2026-12-23): Bulk add opens it, Cancel brings the button back, Scan sends
// the links to the service worker (which opens the one Bulk add page). Synthetic Manager; nothing is read.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const CHROME = [process.env.QTS_CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome'].find((p) => p && fs.existsSync(p));

test('Bulk add in the QTS panel: paste box with Scan and Cancel', { skip: !CHROME, timeout: 60000 }, async () => {
  const browser = await require('puppeteer-core').launch({ executablePath: CHROME, headless: true, pipe: true });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    await page.setContent('<h1>Synthetic job page</h1>');
    await page.evaluate(() => {
      const attach = Element.prototype.attachShadow;
      Element.prototype.attachShadow = function (options) { const root = attach.call(this, options); window.testRoot = root; return root; };
      window.calls = []; window.scanReply = { ok: true };
      window.chrome = {
        runtime: { id: 'fixture', getURL: (p) => `https://extension.test/${p}`, onMessage: { addListener() {}, removeListener() {} },
          sendMessage: async (message) => {
            window.calls.push(message);
            if (message.type === 'QTS_GET_LAUNCHER_STATE') return { active: true };
            if (message.type === 'CHECK_EXTENSION_PAGE_ALLOWED') return { ok: true };
            if (message.type === 'GET_MANAGER_EXTENSION_FEATURES') return { ok: true, canUseBulkAdd: true, canUseApply: true, tabId: 1 };
            if (message.type === 'QTS_BULK_ADD_SCAN') return window.scanReply;
            return { ok: true, accounts: [], applications: [] };
          } },
        storage: { local: { get: async () => ({ authExpiresAt: Date.now() + 3600000, qtsSessionUser: { role: 'manager' } }) }, onChanged: { addListener() {}, removeListener() {} } },
      };
      window.__qtsInitializeGetJdReview = async () => {};
      window.__qtsGetJdReview = { openManagerSettings: async () => {} };
    });
    await page.addScriptTag({ path: path.resolve('extension/shared/runtime-config.js') });
    await page.addScriptTag({ path: path.resolve('extension/content/page-launcher.js') });
    await page.waitForFunction(() => Boolean(window.__qtsPageLauncher));
    await page.evaluate(() => window.__qtsPageLauncher.setOpen(true));
    await page.waitForFunction(() => window.testRoot.querySelector('[data-action="bulk_add"]') && !window.testRoot.querySelector('[data-action="bulk_add"]').hidden);
    const state = () => page.evaluate(() => {
      const b = window.testRoot.querySelector('[data-action="bulk_add"]'); const box = window.testRoot.querySelector('.bulk-box');
      return { button: !b.closest('.bulk-open') && getComputedStyle(b).display !== 'none', box: !box.hidden, count: box.querySelector('.bulk-box-count').textContent, error: box.querySelector('.bulk-box-error').textContent };
    });
    assert.deepEqual(await state(), { button: true, box: false, count: '0 links', error: '' });
    // Bulk add → the box, the button hidden.
    await page.evaluate(() => window.testRoot.querySelector('[data-action="bulk_add"]').click());
    await page.waitForFunction(() => !window.testRoot.querySelector('.bulk-box').hidden);
    assert.deepEqual((await state()).button, false);
    // Scan with nothing pasted: a message, nothing sent.
    await page.evaluate(() => window.testRoot.querySelector('.bulk-box-scan').click());
    assert.equal((await state()).error, 'Paste at least one job link.');
    assert.equal(await page.evaluate(() => window.calls.some((m) => m.type === 'QTS_BULK_ADD_SCAN')), false);
    // Cancel → the original button again, and the box empty (pasted links are cleared).
    await page.evaluate(() => { const t = window.testRoot.querySelector('.bulk-box-input'); t.value = 'https://jobs.ashbyhq.com/acme/9'; t.dispatchEvent(new Event('input')); });
    await page.evaluate(() => window.testRoot.querySelector('.bulk-box-cancel').click());
    assert.equal(await page.evaluate(() => window.testRoot.querySelector('.bulk-box-input').value), '');
    assert.deepEqual(await state(), { button: true, box: false, count: '0 links', error: '' });
    // Paste and Scan → the links go to the service worker; the panel closes.
    await page.evaluate(() => window.testRoot.querySelector('[data-action="bulk_add"]').click());
    await page.waitForFunction(() => !window.testRoot.querySelector('.bulk-box').hidden);
    await page.evaluate(() => { const t = window.testRoot.querySelector('.bulk-box-input'); t.value = 'AI / ML (2)\nhttps://jobs.ashbyhq.com/acme/1\nhttps://boards.greenhouse.io/acme/jobs/2\nGlobal (2)\nhttps://jobs.ashbyhq.com/acme/1?utm_source=x\nhttps://boards.greenhouse.io/acme/jobs/2/?origin=abc'; t.dispatchEvent(new Event('input')); });
    assert.equal((await state()).count, '2 links');
    if (process.env.QTS_SHOT) await page.screenshot({ path: process.env.QTS_SHOT });
    await page.evaluate(() => window.testRoot.querySelector('.bulk-box-scan').click());
    await page.waitForFunction(() => window.calls.some((m) => m.type === 'QTS_BULK_ADD_SCAN'));
    assert.match(await page.evaluate(() => window.calls.find((m) => m.type === 'QTS_BULK_ADD_SCAN').text), /greenhouse/);
    await page.waitForFunction(() => window.testRoot.querySelector('.bulk-box').hidden);
    assert.deepEqual(await state(), { button: true, box: false, count: '0 links', error: '' });
    // More than 50 links: an orange count, a warning, and Scan off until some are removed.
    await page.evaluate(() => { window.testRoot.querySelector('[data-action="bulk_add"]').click(); const t = window.testRoot.querySelector('.bulk-box-input'); t.value = Array.from({ length: 53 }, (_, i) => 'https://jobs.ashbyhq.com/acme/' + i).join('\n'); t.dispatchEvent(new Event('input')); });
    assert.deepEqual(await page.evaluate(() => ({ count: window.testRoot.querySelector('.bulk-box-count').textContent, over: window.testRoot.querySelector('.bulk-box-count').classList.contains('over'), scanOff: window.testRoot.querySelector('.bulk-box-scan').disabled, warn: window.testRoot.querySelector('.bulk-box-error').textContent })),
      { count: '53 links · max 50', over: true, scanOff: true, warn: 'Only 50 links can be scanned at once. Remove 3, then Scan; paste the rest in a second Scan.' });
    await page.evaluate(() => { const t = window.testRoot.querySelector('.bulk-box-input'); t.value = t.value.split('\n').slice(0, 50).join('\n'); t.dispatchEvent(new Event('input')); });
    assert.deepEqual(await page.evaluate(() => [window.testRoot.querySelector('.bulk-box-count').textContent, window.testRoot.querySelector('.bulk-box-scan').disabled]), ['50 links', false]);
    await page.evaluate(() => window.testRoot.querySelector('.bulk-box-cancel').click());
    // A refused Scan keeps the box open with the reason.
    await page.evaluate(() => { window.scanReply = { ok: false, error: 'Bulk add is not turned on for you. Ask your Super Admin.' }; window.testRoot.querySelector('[data-action="bulk_add"]').click(); });
    await page.evaluate(() => { const t = window.testRoot.querySelector('.bulk-box-input'); t.value = 'https://jobs.ashbyhq.com/acme/1'; t.dispatchEvent(new Event('input')); window.testRoot.querySelector('.bulk-box-scan').click(); });
    await page.waitForFunction(() => window.testRoot.querySelector('.bulk-box-error').textContent.includes('not turned on'));
    assert.equal((await state()).box, true);
  } finally {
    await browser.close();
  }
});
