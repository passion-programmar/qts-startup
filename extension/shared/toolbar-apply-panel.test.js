const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../background/service-worker.js'), 'utf8');
const start = source.indexOf('const TOOLBAR_LAUNCHER_FILES');
const end = source.indexOf('// On owned Apply tabs', start);

function fixture(owned, missingLauncher = false) {
  const events = [];
  const context = { setTimeout, self: { __qtsApplyRunner: { toggleOwnedPanel: async (id) => { events.push(['apply', id]); return owned; } } },
    chrome: { tabs: { sendMessage: async (id, message) => { events.push(['launcher', id, message.type]); if (missingLauncher) { missingLauncher = false; throw new Error('No content script'); } return { ok: true }; } },
      scripting: { executeScript: async () => { events.push(['inject-launcher']); } } },
  };
  vm.runInNewContext(`${source.slice(start, end)}\nglobalThis.click = sendToolbarClick; globalThis.run = runToolbarAction;`, context);
  return {
    events,
    click: () => context.click({ id: 7, url: 'https://employer.test/apply' }),
    run: (source) => context.run({ id: 7, url: 'https://employer.test/apply' }, source),
  };
}

test('toolbar (Alt+Q) shows or hides the owned Apply panel instead of the launcher hidden behind it', async () => {
  const f = fixture(true); assert.equal((await f.click()).ok, true);
  assert.deepEqual(f.events, [['apply', 7]]);
});

test('unowned pages retain the existing launcher action and missing-script recovery', async () => {
  assert.ok(source.includes('for (let attempt = 0; attempt < 3; attempt += 1)'));
  const f = fixture(false); assert.equal((await f.click()).ok, true);
  assert.deepEqual(f.events, [['apply', 7], ['launcher', 7, 'QTS_TOOLBAR_ICON_CLICKED']]);
  const missing = fixture(false, true); assert.equal((await missing.click()).ok, true);
  assert.deepEqual(missing.events.map(([kind]) => kind), ['apply', 'launcher', 'inject-launcher', 'launcher']);
});

test('native action and Alt+Q fallback for one press do not toggle the toolbar twice', async () => {
  const f = fixture(false);
  assert.equal((await f.run('fallback')).ok, true);
  const duplicate = await f.run('native');
  assert.equal(duplicate.ok, true);
  assert.equal(duplicate.deduplicated, true);
  assert.deepEqual(f.events, [['apply', 7], ['launcher', 7, 'QTS_TOOLBAR_ICON_CLICKED']]);
});
