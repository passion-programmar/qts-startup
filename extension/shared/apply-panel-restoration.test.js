const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../background/apply-runner.js'), 'utf8');
const tabsStart = source.indexOf('const tabsOf = (review) =>');
const navigationStart = source.indexOf('// The tab a link or pop-up was really opened from', tabsStart);
const toggleStart = source.indexOf('async function toggleOwnedPanel(', navigationStart);
const updatedListener = source.indexOf('\nchrome.tabs.onUpdated.addListener(async (tabId, change)', toggleStart);
const tabsHelper = source.slice(tabsStart, navigationStart);
const toggleHelper = source.slice(toggleStart, updatedListener);

function fixture({ review = null, stopped = {}, pageResult = [{ result: true }] } = {}) {
  const calls = { scripts: [], shown: [] };
  const context = {
    activeReviews: new Map(review ? [[review.attemptId, review]] : []),
    AUTO_STOPPED_KEY: 'stopped-tabs',
    chrome: { storage: { local: { get: async (key) => ({ [key]: stopped }) } } },
    pageScript: async (request) => { calls.scripts.push(request); return pageResult; },
    showReviewPanel: async (...args) => { calls.shown.push(args); },
  };
  vm.createContext(context);
  vm.runInContext(`${tabsHelper}\n${toggleHelper}\nglobalThis.toggle = toggleOwnedPanel;`, context);
  return { calls, toggle: (tabId) => context.toggle(tabId) };
}

test('unowned tabs do not invoke the page or render an Apply panel', async () => {
  const f = fixture();
  assert.equal(await f.toggle(42), false);
  assert.equal(f.calls.scripts.length, 0);
  assert.equal(f.calls.shown.length, 0);
});

test('an owned Auto Apply tab toggles its existing page panel without refilling', async () => {
  const review = { attemptId: 'attempt', auto: true, tabIds: new Set([7]), panel: { attemptId: 'attempt' } };
  const f = fixture({ review });
  assert.equal(await f.toggle(7), true);
  assert.equal(f.calls.scripts.length, 1);
  assert.equal(f.calls.shown.length, 0);
});

test('an owned tab with a missing panel restores it in reveal mode', async () => {
  const review = { attemptId: 'attempt', auto: true, tabIds: new Set([7]), panel: { attemptId: 'attempt' } };
  const f = fixture({ review, pageResult: [null] });
  assert.equal(await f.toggle(7), true);
  assert.equal(f.calls.shown.length, 1);
  assert.equal(f.calls.shown[0][0], 7);
  assert.equal(f.calls.shown[0][1], review.panel);
  assert.equal(f.calls.shown[0][2].reveal, true);
});

test('a retained stopped tab can toggle its already-mounted panel without claiming a live review', async () => {
  const f = fixture({ stopped: { 7: { state: { attemptId: 'stopped' } } }, pageResult: [{ result: false }] });
  assert.equal(await f.toggle(7), true);
  assert.equal(f.calls.shown.length, 0);
  assert.equal(f.calls.scripts.length, 1);
});
