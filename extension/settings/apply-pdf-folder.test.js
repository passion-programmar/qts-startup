// Apply PDFs folder page (apply-pdf-folder.js): set up shows the folder and Reset; not set up, QTS finds
// the folder by itself as the page opens (no picker). Fake page, store and worker; nothing real.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'apply-pdf-folder.js'), 'utf8');
const FILE_KEY = 'applyPdfFileAccessV1';
const PICKER_KEY = 'applyPdfDownloadsDirectoryV1';
const settle = async () => { for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

function element(id) {
  const handlers = {};
  return {
    id, hidden: false, disabled: false, textContent: '', title: '', className: '', dataset: {}, children: [],
    addEventListener: (type, handler) => { handlers[type] = handler; },
    replaceChildren(...children) { this.children = children; },
    click: () => handlers.click?.(),
  };
}

function page({ saved = {}, fileUrls = true, embedded = true, find = async () => ({ ok: true, rootPath: 'D:\\QTS\\QTS_Resume' }) } = {}) {
  const settings = { ...saved };
  const messages = [];
  const opened = [];
  const ids = ['ready-view', 'setup-view', 'ready-path', 'ready-lines', 'reset-folder', 'open-extension-details', 'find-folder', 'folder-status', 'change-location', 'setup-change-location'];
  const elements = Object.fromEntries(ids.map((id) => [id, element(id)]));
  const on = {};
  const windowObject = { dispatchEvent: () => {}, addEventListener: (type, handler) => { on[`window:${type}`] = handler; } };
  windowObject.top = embedded ? {} : windowObject;
  const documentObject = {
    getElementById: (id) => elements[id],
    createElement: () => ({ textContent: '', className: '' }),
    documentElement: { classList: { toggle: () => {} } },
    addEventListener: (type, handler) => { on[`document:${type}`] = handler; },
    visibilityState: 'visible',
  };
  // The person switching tabs (hidden, then visible again), or another window taking focus.
  const tab = (state) => { documentObject.visibilityState = state; on['document:visibilitychange']?.(); };
  const windowEvent = (type) => on[`window:${type}`]?.();
  const context = vm.createContext({
    window: windowObject,
    document: documentObject,
    Event: function Event(type) { this.type = type; },
    setTimeout, clearTimeout,
    chrome: {
      runtime: {
        id: 'qts',
        sendMessage: async (message) => {
          messages.push(message.type);
          const answer = await find();
          if (answer?.ok) settings[FILE_KEY] = { mode: 'file-url', rootPath: answer.rootPath };
          return answer;
        },
      },
      tabs: { create: async (options) => { opened.push(options.url); } },
    },
    __qtsApplyFileAccess: { SETTING_KEY: FILE_KEY, permissionGranted: async () => fileUrls },
    __qtsApplyLocalPdfs: { SETTING_KEY: PICKER_KEY },
    __qtsScannerDocumentStore: {
      getSetting: async (key) => ({ key, value: settings[key] ?? null }),
      putSetting: async (key, value) => { settings[key] = value; },
    },
  });
  vm.runInContext(source, context);
  return { el: elements, settings, messages, opened, tab, windowEvent };
}

const lines = (el) => el['ready-lines'].children.map((item) => [item.textContent, item.className !== 'off']);

test('not set up: opening the page finds the folder by itself and shows it ready', async () => {
  const { el, messages } = page();
  await settle();
  assert.deepEqual(messages, ['QTS_FIND_RESUME_FOLDER'], 'no picker, one find');
  assert.equal(el['ready-view'].hidden, false);
  assert.equal(el['setup-view'].hidden, true);
  assert.equal(el['ready-path'].textContent, 'D:\\QTS\\QTS_Resume');
  assert.equal(el['open-extension-details'].hidden, true);
  assert.ok(lines(el).every(([, on]) => on));
});

test('already set up: the folder shows at once, nothing is found again', async () => {
  const { el, messages } = page({ saved: { [FILE_KEY]: { mode: 'file-url', rootPath: 'C:\\Users\\King\\Downloads\\QTS_Resume' } } });
  await settle();
  assert.deepEqual(messages, []);
  assert.equal(el['ready-view'].hidden, false);
  assert.equal(el['ready-path'].textContent, 'C:\\Users\\King\\Downloads\\QTS_Resume');
  assert.equal(el['folder-status'].hidden, true, 'no status line under a ready folder');
  assert.equal(el['folder-status'].textContent, '');
});

test('an older chosen folder alone is moved to the found path', async () => {
  const { el, messages } = page({ saved: { [PICKER_KEY]: { name: 'QTS_Resume' } } });
  await settle();
  assert.deepEqual(messages, ['QTS_FIND_RESUME_FOLDER']);
  assert.equal(el['ready-view'].hidden, false);
});

test('file URLs off: the folder shows with what to turn on, and the button opens Chrome\'s QTS settings', async () => {
  const { el, opened } = page({ fileUrls: false });
  await settle();
  assert.equal(el['open-extension-details'].hidden, false);
  const [, restart] = lines(el);
  assert.match(restart[0], /Allow access to file URLs/);
  assert.equal(restart[1], false);
  el['open-extension-details'].click();
  await settle();
  assert.deepEqual(opened, ['chrome://extensions/?id=qts']);
});

test('a failed find says why; Find the folder tries again', async () => {
  let answer = { ok: false, error: 'Chrome asks where to save each download.' };
  const { el, messages } = page({ find: async () => answer });
  await settle();
  assert.equal(el['setup-view'].hidden, false);
  assert.equal(el['folder-status'].dataset.state, 'error');
  assert.equal(el['folder-status'].textContent, 'Chrome asks where to save each download.');
  assert.equal(el['find-folder'].disabled, false);
  answer = { ok: true, rootPath: 'E:\\Jobs\\QTS_Resume' };
  el['find-folder'].click();
  await settle();
  assert.equal(messages.length, 2);
  assert.equal(el['ready-view'].hidden, false);
  assert.equal(el['ready-path'].textContent, 'E:\\Jobs\\QTS_Resume');
});

test('Reset (two clicks) forgets the folder and waits for Find the folder', async () => {
  const saved = { [FILE_KEY]: { mode: 'file-url', rootPath: 'C:\\Q\\QTS_Resume' }, [PICKER_KEY]: { name: 'QTS_Resume' } };
  const { el, settings, messages } = page({ saved });
  await settle();
  el['reset-folder'].click();
  await settle();
  assert.equal(el['reset-folder'].textContent, 'Sure? Reset');
  assert.equal(settings[FILE_KEY].rootPath, 'C:\\Q\\QTS_Resume', 'one click forgets nothing');
  el['reset-folder'].click();
  await settle();
  assert.equal(settings[FILE_KEY], null);
  assert.equal(settings[PICKER_KEY], null);
  assert.equal(el['setup-view'].hidden, false);
  assert.equal(el['folder-status'].dataset.state, 'unconfigured');
  assert.match(el['folder-status'].textContent, /Forgotten/);
  assert.deepEqual(messages, [], 'not found again by itself');
  el['find-folder'].click();
  await settle();
  assert.deepEqual(messages, ['QTS_FIND_RESUME_FOLDER']);
  assert.equal(el['ready-view'].hidden, false);
});

test('Change location opens Chrome\'s Downloads settings; back on the page, QTS finds the folder in its new place', async () => {
  let answer = { ok: true, rootPath: 'D:\\QTS\\QTS_Resume' };
  const { el, settings, messages, opened, tab } = page({
    saved: { [FILE_KEY]: { mode: 'file-url', rootPath: 'C:\\Users\\King\\Downloads\\QTS_Resume' } },
    find: async () => answer,
  });
  await settle();
  el['change-location'].click();
  await settle();
  assert.deepEqual(opened, ['chrome://settings/downloads']);
  assert.match(el['folder-status'].textContent, /click Change/);
  assert.deepEqual(messages, [], 'nothing is found before the person comes back');
  tab('hidden');
  tab('visible');
  await settle();
  assert.deepEqual(messages, ['QTS_FIND_RESUME_FOLDER']);
  assert.equal(settings[FILE_KEY].rootPath, 'D:\\QTS\\QTS_Resume');
  assert.equal(el['ready-path'].textContent, 'D:\\QTS\\QTS_Resume');
  assert.equal(el['folder-status'].dataset.state, 'ready');
  assert.match(el['folder-status'].textContent, /Changed\. .*C:\\Users\\King\\Downloads\\QTS_Resume stay there/);
  // Coming back again later finds nothing more.
  tab('hidden');
  tab('visible');
  await settle();
  assert.equal(messages.length, 1);
});

test('Chrome\'s location left as it was: the page says the folder did not change', async () => {
  const { el, messages, tab } = page({
    saved: { [FILE_KEY]: { mode: 'file-url', rootPath: 'D:\\QTS\\QTS_Resume' } },
  });
  await settle();
  el['change-location'].click();
  await settle();
  tab('hidden');
  tab('visible');
  await settle();
  assert.equal(messages.length, 1);
  assert.equal(el['folder-status'].dataset.state, 'unchanged');
  assert.match(el['folder-status'].textContent, /did not change/);
});

test('inside the launcher a click elsewhere on the job page is not leaving; in its own window, another window is', async () => {
  const launcher = page({ saved: { [FILE_KEY]: { mode: 'file-url', rootPath: 'C:\\Q\\QTS_Resume' } } });
  await settle();
  launcher.el['change-location'].click();
  await settle();
  launcher.windowEvent('blur');
  launcher.windowEvent('focus');
  await settle();
  assert.deepEqual(launcher.messages, []);

  const own = page({ embedded: false, saved: { [FILE_KEY]: { mode: 'file-url', rootPath: 'C:\\Q\\QTS_Resume' } } });
  await settle();
  own.el['change-location'].click();
  await settle();
  own.windowEvent('blur');
  own.windowEvent('focus');
  await settle();
  assert.deepEqual(own.messages, ['QTS_FIND_RESUME_FOLDER']);
  assert.equal(own.el['ready-path'].textContent, 'D:\\QTS\\QTS_Resume');
});

test('not set up: Change location is there too, and finds the folder once back', async () => {
  let answer = { ok: false, error: 'Chrome asks where to save each download.' };
  const { el, messages, opened, tab } = page({ find: async () => answer });
  await settle();
  assert.equal(el['setup-view'].hidden, false);
  el['setup-change-location'].click();
  await settle();
  assert.deepEqual(opened, ['chrome://settings/downloads']);
  answer = { ok: true, rootPath: 'E:\\Jobs\\QTS_Resume' };
  tab('hidden');
  tab('visible');
  await settle();
  assert.equal(messages.length, 2);
  assert.equal(el['ready-view'].hidden, false);
  assert.equal(el['ready-path'].textContent, 'E:\\Jobs\\QTS_Resume');
});
