// Scratch: compare the launcher header with the Auto Apply panel header. Deleted after triage.
const path = require('node:path');
const fs = require('node:fs');
const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome'].find(p => fs.existsSync(p));
(async () => {
  const browser = await require('puppeteer-core').launch({ executablePath: CHROME, headless: true, pipe: true });
  const page = await browser.newPage(); await page.setViewport({ width: 1280, height: 900 });
  await page.setContent('<form><label>Example question<input value="Unchanged candidate answer"></label></form>');
  const logo = 'data:image/png;base64,' + fs.readFileSync(path.join('extension', 'assets/account-logo.png')).toString('base64');
  await page.evaluate(logo => {
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function(o) { return attach.call(this, { ...o, mode: 'open' }); };
    const stored = { authToken: 'synthetic', authExpiresAt: Date.now() + 3600000, qtsSessionUser: { id: 'manager', role: 'manager' } };
    window.sent = [];
    window.chrome = { runtime: { id: 'synthetic-extension', getURL: () => logo, onMessage: { addListener() {}, removeListener() {} }, sendMessage: async m => {
      if (m.type === 'QTS_GET_LAUNCHER_STATE') return { active: true };
      if (m.type === 'CHECK_EXTENSION_PAGE_ALLOWED') return { ok: true, excluded: false };
      if (m.type === 'GET_MANAGER_EXTENSION_FEATURES') return { ok: true, features: {} };
      window.sent.push(m); return { ok: true };
    } }, storage: { local: { get: async keys => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(k => [k, stored[k]])) }, onChanged: { addListener() {}, removeListener() {} } } };
    window.headerSnapshot = root => {
      const brand = root.querySelector('.brand'), img = brand.querySelector('img'), button = [...brand.querySelectorAll('button')].find(n => /[▴›]/.test(n.textContent)) || brand.querySelector('button');
      const style = getComputedStyle(brand);
      return { text: brand.textContent.replace('▴', '').replace('🗑', ''), height: Math.round(brand.getBoundingClientRect().height * 100) / 100, background: style.backgroundColor, padding: style.padding,
        logo: [img.alt, img.width, img.height, getComputedStyle(img).borderRadius],
        pills: [...brand.querySelectorAll('.pill')].map(n => [n.textContent, getComputedStyle(n).color, getComputedStyle(n).fontSize]),
        subline: [brand.querySelector('.subline').textContent, getComputedStyle(brand.querySelector('.subline')).fontSize],
        arrow: [button.textContent, button.offsetWidth, button.offsetHeight] };
    };
  }, logo);
  await page.addScriptTag({ path: path.join('extension/content', 'page-launcher.js') });
  await page.waitForFunction(() => window.__qtsPageLauncher);
  await page.evaluate(() => window.__qtsPageLauncher.setOpen(true));
  console.log('LAUNCHER:', JSON.stringify(await page.evaluate(() => window.headerSnapshot(document.querySelector('[data-qts-page-launcher]').shadowRoot))));
  await page.addScriptTag({ path: path.join('extension/content', 'apply-review.js') });
  const state = { auto: true, attemptId: 'synthetic', mode: 'review', final: true, candidate: 'Sample Candidate',
    job: { title: 'Staff Platform Engineer', company: 'Example', url: 'https://jobs.example.test/engineering', location: 'Remote' },
    resumeFolder: 'QTS_Resume/Sample Candidate', problems: [], unresolved: [], provisional: [],
    checklist: { items: [], totals: { verified: 12, optional_empty: 11 } },
    answers: [], references: { profile: { firstName: 'Sample', city: 'Example City' }, reusable: [], resumeText: '', coverLetterText: '' } };
  await page.evaluate(state => window.__qtsApplyReview.render(state), state);
  await page.waitForFunction(() => getComputedStyle(document.body).paddingRight === '384px');
  console.log('PANEL:', JSON.stringify(await page.evaluate(() => window.headerSnapshot(document.querySelector('[data-qts-apply-review]').shadowRoot))));
  await browser.close();
})();
