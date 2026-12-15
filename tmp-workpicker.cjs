// Scratch: work-picker account refresh on focus (test #152). Deleted after triage.
const path = require('node:path');
const fs = require('node:fs');
const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome'].find(p => fs.existsSync(p));
(async () => {
  const browser = await require('puppeteer-core').launch({ executablePath: CHROME, headless: true, pipe: true });
  const page = await browser.newPage(); await page.setViewport({ width: 1100, height: 900 });
  await page.setContent('<h1>Synthetic job page</h1>');
  await page.evaluate(() => {
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function(o) { const r = attach.call(this, o); if (this.hasAttribute('data-qts-page-launcher')) window.testRoot = r; return r; };
    window.calls = []; window.accountFetchCounts = {}; window.clockOffset = 0; window.resolveAccounts = null;
    window.realNow = Date.now.bind(Date); Date.now = () => window.realNow() + window.clockOffset;
    window.store = { authToken: 'synthetic', authExpiresAt: Date.now() + 3600000, qtsSessionUser: { id: 'manager', role: 'manager' } };
    window.chrome = { runtime: { id: 'local-fixture', getURL: p => 'https://extension.test/' + p, onMessage: { addListener() {}, removeListener() {} }, sendMessage: async message => {
      window.calls.push(message);
      if (message.type === 'QTS_GET_LAUNCHER_STATE') return { active: true };
      if (message.type === 'CHECK_EXTENSION_PAGE_ALLOWED') return { ok: true, excluded: false };
      if (message.type === 'GET_MANAGER_EXTENSION_FEATURES') return { ok: true, canUseApply: true, canUseAutoApply: true, features: {} };
      if (message.type === 'QTS_DAILY_COUNTS') return { ok: true, urls: 1, jobs: 2, applied: 3 };
      if (message.type === 'QTS_WORK_ITEMS') {
        window.accountFetchCounts[message.mode] = (window.accountFetchCounts[message.mode] || 0) + 1;
        return new Promise(resolve => { window.resolveAccounts = () => resolve({ ok: true, accounts: [
          { id: '11111111-1111-4111-8111-111111111111', categoryName: 'Engineering', name: 'Jordan Taylor', category: 'Platform', categoryColor: '#2563eb', counts: { generation: 8, apply: 2, auto_apply: 2 } },
        ] }); });
      }
      return { ok: true };
    } }, storage: { local: { get: async keys => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(k => [k, window.store[k]])), set: async v => Object.assign(window.store, v) }, onChanged: { addListener(l) { window.storageChangeListener = l; }, removeListener() {} } } };
  });
  await page.addScriptTag({ path: path.resolve('extension/content/page-launcher.js') });
  await page.waitForFunction(() => Boolean(window.__qtsPageLauncher));
  await page.evaluate(() => window.__qtsPageLauncher.setOpen(true));
  await page.waitForFunction(() => getComputedStyle(document.body).paddingRight === '384px');
  const C = '[data-work-candidate]';
  console.log('select present:', await page.evaluate(C => Boolean(window.testRoot.querySelector(C)), C));
  await page.evaluate(C => window.testRoot.querySelector(C).focus(), C);
  console.log('after focus option0:', await page.evaluate(C => window.testRoot.querySelector(C)?.options[0]?.textContent, C), 'fetch:', await page.evaluate(() => JSON.stringify(window.accountFetchCounts)));
  await page.evaluate(() => window.resolveAccounts());
  await page.waitForFunction(C => window.testRoot.querySelector(C).options.length > 1, {}, C);
  console.log('loaded options:', await page.evaluate(C => [...window.testRoot.querySelector(C).options].map(o => o.textContent), C));
  await page.evaluate(C => { window.clockOffset = 31000; const s = window.testRoot.querySelector(C); s.blur(); s.focus(); }, C);
  await new Promise(r => setTimeout(r, 500));
  console.log('after expired focus option0:', await page.evaluate(C => window.testRoot.querySelector(C)?.options[0]?.textContent, C), 'fetch:', await page.evaluate(() => JSON.stringify(window.accountFetchCounts)));
  await browser.close();
})();
