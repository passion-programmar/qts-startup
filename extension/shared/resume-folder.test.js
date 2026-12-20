// The résumé folder found by QTS itself (resume-folder.js): a marker download tells where Chrome saves
// QTS_Resume; nothing is picked or allowed. Fake chrome.downloads and settings store; nothing real.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const fileAccess = require('./apply-file-access.js');
const localPdfs = require('./apply-local-pdfs.js');
const source = fs.readFileSync(path.join(__dirname, 'resume-folder.js'), 'utf8');

/** resume-folder.js with a fake Chrome. `saveAs(item)` decides what Chrome does with the marker. */
function setup({ saveAs = (item) => { item.state = 'complete'; item.filename = 'D:\\QTS\\QTS_Resume\\qts-folder-check.txt'; }, history = [], saved = {}, fileUrls = true } = {}) {
  const calls = [];
  const settings = { ...saved };
  const items = new Map(history.map((item) => [item.id, { state: 'complete', exists: true, ...item }]));
  let nextId = 100;
  const downloads = {
    download: async (options) => {
      calls.push(['download', options]);
      const item = { id: nextId++, state: 'in_progress', filename: '' };
      items.set(item.id, item);
      saveAs(item);
      return item.id;
    },
    search: async (query) => {
      calls.push(['search', query]);
      if (query.id != null) return items.has(query.id) ? [{ ...items.get(query.id) }] : [];
      const regex = new RegExp(query.filenameRegex.replace(/^\(\?i\)/, ''), 'i');
      return [...items.values()].filter((item) => regex.test(item.filename)).map((item) => ({ ...item }));
    },
    removeFile: async (id) => {
      calls.push(['removeFile', id]);
      if (!items.get(id) || items.get(id).exists === false) throw new Error('Download file already deleted');
      items.get(id).exists = false;
    },
    cancel: async (id) => { calls.push(['cancel', id]); items.get(id).state = 'interrupted'; },
    erase: async ({ id }) => { calls.push(['erase', id]); items.delete(id); },
  };
  const context = vm.createContext({
    setTimeout,
    chrome: { downloads, extension: { isAllowedFileSchemeAccess: async () => fileUrls } },
    __qtsScannerDocumentStore: {
      getSetting: async (key) => ({ key, value: settings[key] ?? null }),
      putSetting: async (key, value) => { settings[key] = value; },
    },
  });
  // The real helpers, inside the fake Chrome (file URLs ask its chrome.extension).
  for (const name of ['apply-file-access.js', 'apply-local-pdfs.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, name), 'utf8'), context);
  vm.runInContext(source, context);
  return { api: context.__qtsResumeFolder, calls, settings, items, context };
}

test('the folder is where Chrome saved the marker, on any drive, and the marker is deleted', async () => {
  const { api, calls, settings, items } = setup();
  const result = await api.find();
  assert.deepEqual({ ...result }, { ok: true, rootPath: 'D:\\QTS\\QTS_Resume', fileAccess: true });
  assert.deepEqual({ ...settings[fileAccess.SETTING_KEY] }, { mode: 'file-url', rootPath: 'D:\\QTS\\QTS_Resume' });
  const [, options] = calls.find(([name]) => name === 'download');
  assert.equal(options.filename, 'QTS_Resume/qts-folder-check.txt', 'saved like Generation saves its PDFs');
  assert.equal(options.saveAs, false);
  assert.ok(calls.some(([name]) => name === 'removeFile'), 'the marker file is deleted');
  assert.equal(items.size, 0, 'and taken off Chrome\'s download list');
});

test('file URLs off: the folder is still saved, and the answer says so', async () => {
  const { api, settings } = setup({ fileUrls: false });
  assert.equal((await api.find()).fileAccess, false);
  assert.equal(settings[fileAccess.SETTING_KEY].rootPath, 'D:\\QTS\\QTS_Resume');
});

test('Chrome asking where to save: nothing is saved, the marker is cancelled, and the answer says what to turn off', async () => {
  const { api, calls, settings, items } = setup({ saveAs: () => {} }); // The Save As box stays open.
  await assert.rejects(api.find({ waitMs: 300 }), /Ask where to save each file before downloading/);
  assert.equal(settings[fileAccess.SETTING_KEY], undefined);
  assert.ok(calls.some(([name]) => name === 'cancel'));
  assert.equal(items.size, 0);
});

test('a cancelled Save As, or one saved somewhere else, is refused the same way', async () => {
  for (const saveAs of [
    (item) => { item.state = 'interrupted'; item.error = 'USER_CANCELED'; },
    (item) => { item.state = 'complete'; item.filename = 'C:\\Users\\Me\\Desktop\\qts-folder-check.txt'; },
  ]) {
    const { api, settings } = setup({ saveAs });
    await assert.rejects(api.find(), /Ask where to save each file/);
    assert.equal(settings[fileAccess.SETTING_KEY], undefined);
  }
});

test('Chrome failing to save says why', async () => {
  const { api } = setup({ saveAs: (item) => { item.state = 'interrupted'; item.error = 'FILE_ACCESS_DENIED'; } });
  await assert.rejects(api.find(), /could not save into QTS_Resume \(FILE_ACCESS_DENIED\)/);
});

test('two finds at once make one marker download', async () => {
  const { api, calls } = setup();
  const [first, second] = await Promise.all([api.find(), api.find()]);
  assert.equal(first.rootPath, second.rootPath);
  assert.equal(calls.filter(([name]) => name === 'download').length, 1);
});

const root = 'D:\\QTS (2)\\QTS_Resume';
const typed = { [fileAccess.SETTING_KEY]: fileAccess.configuration(root) };

test('removing a job deletes the PDFs this Chrome saved; one it did not save counts as missing', async () => {
  const { api, calls, items } = setup({
    saved: typed,
    history: [
      { id: 1, filename: `${root}\\MSK\\Ana Pop\\2026-12-19_Dev_Acme\\Ana Pop.pdf` },
      { id: 2, filename: `${root}\\MSK\\Ana Pop\\2026-12-19_Dev_Acme\\Ana Pop.pdf.bak` }, // not that file
      { id: 3, filename: `${root}\\MSK\\Ana Pop\\2026-12-19_Dev_Acme\\Ana Pop_Cover_Letter.pdf`, exists: false },
    ],
  });
  const result = await api.deleteFiles([
    'QTS_Resume/MSK/Ana Pop/2026-12-19_Dev_Acme/Ana Pop.pdf',
    'QTS_Resume/MSK/Ana Pop/2026-12-19_Dev_Acme/Ana Pop_Cover_Letter.pdf', // already gone
    'QTS_Resume/MSK/Ana Pop/Other/Ana Pop.pdf', // saved by another Chrome
    'QTS_Resume/../secret.pdf', // never a path outside QTS_Resume
  ]);
  assert.deepEqual({ ...result }, { ok: true, deleted: 1, missing: 3 });
  assert.deepEqual(calls.filter(([name]) => name === 'removeFile').map(([, id]) => id), [1]);
  assert.equal(items.has(1), false, 'the deleted file leaves the download list');
  assert.equal(items.has(2), true);
});

test('a chosen folder with Chrome\'s permission (older setups) still deletes through it', async () => {
  const removed = [];
  const handle = { name: 'QTS_Resume', queryPermission: async () => 'granted' };
  const { api, context } = setup({ saved: { ...typed, [localPdfs.SETTING_KEY]: handle } });
  context.__qtsApplyLocalPdfs = { ...context.__qtsApplyLocalPdfs, deleteJobFiles: async (folder, paths) => { removed.push(folder, ...paths); return { ok: true, deleted: paths.length, missing: 0 }; } };
  assert.equal((await api.deleteFiles(['QTS_Resume/MSK/Ana/Run/Ana.pdf'])).deleted, 1);
  assert.deepEqual(removed, [handle, 'QTS_Resume/MSK/Ana/Run/Ana.pdf']);
});

test('no folder in this Chrome: nothing is deleted and the answer says why', async () => {
  const { api } = setup();
  const result = await api.deleteFiles(['QTS_Resume/MSK/Ana/Run/Ana.pdf']);
  assert.equal(result.ok, false);
  assert.match(result.error, /no résumé folder/);
});

test('rootOf keeps only the QTS_Resume part of a full path', () => {
  const { api } = setup();
  assert.equal(api.rootOf('E:/Work/QTS_Resume/MSK/a.pdf'), 'E:\\Work\\QTS_Resume');
  assert.equal(api.rootOf('C:\\Users\\Me\\Downloads\\other.pdf'), null);
});

test('a PDF Generation saved after Chrome\'s download location changed moves the saved folder along', async () => {
  const { api, settings } = setup({ saved: typed });
  assert.equal(await api.follow(`${root}\\MSK\\Ana\\Run\\Ana.pdf`), null, 'same folder: nothing changes');
  assert.equal(settings[fileAccess.SETTING_KEY].rootPath, root);
  assert.equal(await api.follow('E:\\Jobs\\QTS_Resume\\MSK\\Ana\\Run\\Ana.pdf'), 'E:\\Jobs\\QTS_Resume');
  assert.deepEqual({ ...settings[fileAccess.SETTING_KEY] }, { mode: 'file-url', rootPath: 'E:\\Jobs\\QTS_Resume' });
  assert.equal(await api.follow('E:\\Jobs\\other.pdf'), null, 'never a file outside QTS_Resume');
  assert.equal(settings[fileAccess.SETTING_KEY].rootPath, 'E:\\Jobs\\QTS_Resume');
});

test('removing a job also deletes its PDFs saved before Chrome\'s download location changed', async () => {
  const { api, items } = setup({
    saved: { [fileAccess.SETTING_KEY]: fileAccess.configuration('E:\\Jobs\\QTS_Resume') },
    history: [
      { id: 1, filename: `${root}\\MSK\\Ana\\Run\\Ana.pdf` }, // old location
      { id: 2, filename: 'E:\\Jobs\\QTS_Resume\\MSK\\Ana\\Run\\Ana_Cover_Letter.pdf' }, // new location
      { id: 3, filename: 'E:\\Jobs\\NotQTS_Resume\\MSK\\Ana\\Run\\Ana.pdf' }, // a look-alike folder
    ],
  });
  const result = await api.deleteFiles(['QTS_Resume/MSK/Ana/Run/Ana.pdf', 'QTS_Resume/MSK/Ana/Run/Ana_Cover_Letter.pdf']);
  assert.deepEqual({ ...result }, { ok: true, deleted: 2, missing: 0 });
  assert.equal(items.has(1), false);
  assert.equal(items.has(2), false);
  assert.equal(items.has(3), true);
});
