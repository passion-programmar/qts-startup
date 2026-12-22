const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome'].find(p => fs.existsSync(p));

// Get JD category hint in the manual review: the hint line, "Best fit" first with ① ② ③ (and a 4th near-tie),
// the hint's picks ticked, and the Manager can untick them or tick anyone else.
test('manual review shows the category hint, best fits first with badges, and its ticks can be changed', { skip: !CHROME, timeout: 60000 }, async () => {
  const browser = await require('puppeteer-core').launch({ executablePath: CHROME, headless: true, pipe: true });
  try {
    const page = await browser.newPage(); await page.setContent('<h1>Job</h1>');
    await page.evaluate(() => {
      const attach = Element.prototype.attachShadow;
      Element.prototype.attachShadow = function(options) { const root = attach.call(this, options); window.testRoot = root; return root; };
      window.__qtsPageLauncher = { setOpen() {}, syncModeActions: async () => {}, click: () => window.__qtsGetJdReview.openReview() };
      window.calls = [];
      window.chrome = { runtime: { id: 'test', getURL: p => p, onMessage: { addListener() {}, removeListener() {} }, sendMessage: async m => {
        window.calls.push(m);
        return { ok: true, selectedProfileIds: m.profileIds };
      } }, storage: { local: { get: async () => ({ authExpiresAt: Date.now() + 60000, qtsGetJdOn: true }) }, onChanged: { addListener() {}, removeListener() {} } } };
    });
    await page.addScriptTag({ path: path.resolve('extension/content/get-jd-review.js') });
    await page.waitForFunction(() => Boolean(window.__qtsGetJdReview));
    const show = (extra) => page.evaluate((more) => {
      window.result = { runId: `hint-${Math.random()}`, pageUrl: location.href, status: 'complete', evaluationMode: 'manual', classification: { job: { jobUrl: 'https://example.test/job', title: 'Senior AWS DevOps Engineer', company: 'Example' } }, jobDescription: 'JD', profiles: [
        { id: 'ai', name: 'Ann', categoryId: 'ai', categoryName: 'AI / ML', label: 'ML', labelColor: '#10b981' },
        { id: 'sre', name: 'Sam', categoryId: 'devops', categoryName: 'DevOps / Cloud', label: 'SRE', labelColor: '#0f172a', hintRank: 2, hintTicked: true },
        { id: 'cloud', name: 'Cleo', categoryId: 'devops', categoryName: 'DevOps / Cloud', label: 'Cloud', labelColor: '#0f172a', hintRank: 1, hintTicked: true },
        { id: 'k8s', name: 'Kai', categoryId: 'devops', categoryName: 'DevOps / Cloud', label: 'K8s', labelColor: '#0f172a', hintRank: 4, hintTicked: true },
        { id: 'web', name: 'Wes', categoryId: 'devops', categoryName: 'DevOps / Cloud', label: 'Web', labelColor: '#0f172a', hintRank: 5 },
        { id: 'any', name: 'Gil', categoryId: 'global', categoryName: 'Global', label: 'Any', labelColor: '#fef08a', hintRank: 3, hintTicked: true },
      ], selectedProfileIds: ['cloud', 'sre', 'any', 'k8s'], ...more };
      window.__qtsGetJdReview.applyResult(window.result);
    }, extra);
    await show({ categoryHint: { category: 'DevOps / Cloud', subarea: 'Cloud Infrastructure & Architecture', second: null } });
    await page.waitForFunction(() => window.testRoot.querySelector('.panel').getAttribute('aria-hidden') === 'false' && window.testRoot.querySelector('[data-profile-id]'));
    const view = () => page.evaluate(() => ({
      hint: window.testRoot.querySelector('.category-hint')?.textContent || null,
      headings: [...window.testRoot.querySelectorAll('.category-group-heading')].map(e => e.textContent),
      order: [...window.testRoot.querySelectorAll('[data-profile-id]')].map(e => e.dataset.profileId),
      badges: [...window.testRoot.querySelectorAll('.hint-rank')].map(e => e.textContent),
      checked: [...window.testRoot.querySelectorAll('[data-profile-id]:checked')].map(e => e.dataset.profileId),
    }));
    assert.deepEqual(await view(), {
      hint: 'Hint: DevOps / Cloud · Cloud Infrastructure & Architecture',
      headings: ['Best fit', 'AI / ML', 'DevOps / Cloud'],
      order: ['cloud', 'sre', 'any', 'k8s', 'ai', 'web'],
      badges: ['1', '2', '3', '4'],
      checked: ['cloud', 'sre', 'any', 'k8s'],
    });
    // The Manager unticks a pick and ticks someone else; the panel keeps their choice.
    for (const id of ['any', 'ai']) {
      await page.evaluate((profileId) => window.testRoot.querySelector(`[data-profile-id="${profileId}"]`).click(), id);
      await page.waitForFunction((profileId) => !window.testRoot.querySelector(`[data-profile-id="${profileId}"]`).disabled, {}, id);
    }
    assert.ok(await page.evaluate(() => window.calls.some(m => m.type === 'UPDATE_GET_JD_SELECTION' && m.profileIds.includes('ai') && !m.profileIds.includes('any'))));
    assert.deepEqual((await view()).checked, ['cloud', 'sre', 'k8s', 'ai']);
    // No hint: the review looks as before, with no hint line, no "Best fit" and no badges.
    await show({ categoryHint: null, profiles: undefined });
    await page.evaluate(() => {
      window.result.profiles = [{ id: 'ai', name: 'Ann', categoryId: 'ai', categoryName: 'AI / ML' }, { id: 'cloud', name: 'Cleo', categoryId: 'devops', categoryName: 'DevOps / Cloud' }];
      window.result.selectedProfileIds = []; window.result.runId = 'no-hint';
      window.__qtsGetJdReview.applyResult(window.result);
    });
    await page.waitForFunction(() => !window.testRoot.querySelector('.hint-rank') && window.testRoot.querySelectorAll('[data-profile-id]').length === 2);
    const plain = await view();
    assert.equal(plain.hint, null);
    assert.deepEqual(plain.headings, ['AI / ML', 'DevOps / Cloud']);
  } finally {
    await browser.close();
  }
});
