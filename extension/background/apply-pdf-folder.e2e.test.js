// Real MV3 worker, launcher, Apply PDFs folder page, Chrome downloads, file URLs and form uploads.
// Chrome downloads into a temporary folder (like D:\QTS); QTS finds QTS_Resume there by itself, with
// no folder picker and no "Allow", and Apply reads the PDFs from it after a Chrome restart. Mock API only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const CHROME = [process.env.QTS_CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome'].find((p) => p && fs.existsSync(p));
const paths = {
  // Named after the candidate, as Generation names them (Apply attaches only those).
  resumePath: 'QTS_Resume/Manager/Casey Example/Run/Casey Example.pdf',
  coverLetterPath: 'QTS_Resume/Manager/Casey Example/Run/Casey Example_Cover_Letter.pdf',
};
const resume = [...Buffer.from('%PDF-1.7\nOriginal resume\n'), 0, 255, 128, 42];
const cover = [...Buffer.from('%PDF-1.7\nOriginal cover letter\n'), 255, 0, 128, 17];

async function until(label, check, timeout = 30000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function clickFolderTool(page) {
  const client = await page.createCDPSession();
  try {
    const find = (node) => {
      const index = node.attributes?.indexOf('data-action');
      if (index >= 0 && node.attributes[index + 1] === 'apply_pdf_folder') return node;
      for (const child of [...(node.children || []), ...(node.shadowRoots || [])]) {
        const match = find(child);
        if (match) return match;
      }
      return null;
    };
    const node = await until('the visible Apply PDFs folder tool', async () => {
      const { root } = await client.send('DOM.getDocument', { depth: -1, pierce: true });
      const candidate = find(root);
      if (!candidate) return null;
      await client.send('DOM.scrollIntoViewIfNeeded', { nodeId: candidate.nodeId });
      const { model } = await client.send('DOM.getBoxModel', { nodeId: candidate.nodeId }).catch(() => ({}));
      return model?.width ? model : null;
    });
    const [x1, y1, , , x3, y3] = node.content;
    await page.mouse.click((x1 + x3) / 2, (y1 + y3) / 2);
  } finally {
    await client.detach();
  }
}

test('the Apply PDFs folder sets itself up in one click, survives a restart, and both Apply modes upload its exact original bytes', { skip: !CHROME, timeout: 240000 }, async () => {
  const canUseApply = true;
  const queue = [], requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    requests.push({ path: pathname, body });
    if (pathname === '/job' || pathname === '/form') {
      res.setHeader('Content-Type', 'text/html');
      res.end(pathname === '/job' ? '<h1>Synthetic job</h1>' : `<h1>Apply for Engineer</h1><form onsubmit="event.preventDefault()">
        <label for="first">First name</label><input id="first" required>
        <label for="last">Last name</label><input id="last" required>
        <label for="email">Email</label><input id="email" type="email" required>
        <label for="resume">Resume</label><input id="resume" type="file" required>
        <label for="cover">Cover letter</label><input id="cover" type="file">
        <button type="submit">Submit application</button></form>`);
      return;
    }
    let reply = { success: true, rules: [], exclusions: [], features: { canUseApply, canUseAutoApply: canUseApply, autoApplyParallelLimit: 1 }, leaseSeconds: 120 };
    if (pathname === '/api/extension/apply/claim') reply = { success: true, application: queue.shift() || null };
    if (pathname === '/api/extension/apply/documents') reply = { success: true, documents: paths };
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(reply));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'qts-apply-folder-profile-'));
  const downloads = fs.mkdtempSync(path.join(os.tmpdir(), 'qts-apply-folder-downloads-'));
  const root = path.join(downloads, 'QTS_Resume');
  const moved = fs.mkdtempSync(path.join(os.tmpdir(), 'qts-apply-folder-moved-'));
  fs.mkdirSync(path.join(profile, 'Default'), { recursive: true });
  fs.writeFileSync(path.join(profile, 'Default', 'Preferences'), JSON.stringify({ download: { default_directory: downloads, prompt_for_download: false, directory_upgrade: true } }));
  const launch = () => require('puppeteer-core').launch({ executablePath: CHROME, headless: true, pipe: true, userDataDir: profile, enableExtensions: [path.resolve('extension')], args: ['--no-first-run'] });
  let browser;
  try {
    console.log('[folder setup] launching Chrome');
    browser = await launch();
    let worker = await (await browser.waitForTarget((t) => t.type() === 'service_worker')).worker();
    const panelUrl = await worker.evaluate(() => chrome.runtime.getURL('settings/apply-pdf-folder-panel.html'));
    await worker.evaluate(async (base) => {
      await chrome.storage.local.set({ qtsServerUrl: base });
      await self.__qtsAccountAuth.storeAuth('synthetic-token', { id: 'manager', role: 'manager' }, Date.now() + 3600000);
    }, base);
    const action = (page, name) => page.evaluate((action) => chrome.runtime.sendMessage({ type: 'QTS_PAGE_ACTION', action }), name);

    // One click on QTS › Apply PDFs folder: the panel finds the folder by itself.
    const job = await browser.newPage();
    await job.goto(`${base}/job`);
    await job.bringToFront();
    const jobTabId = await until('job tab', () => worker.evaluate(async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id, `${base}/job`));
    await until('supported Manager launcher', () => job.$('[data-qts-page-launcher]'));
    await worker.evaluate(async (id) => {
      await getManagerExtensionFeatures(true);
      await chrome.scripting.executeScript({ target: { tabId: id }, func: async () => {
        await globalThis.__qtsPageLauncher.syncTextHighlightAction(true);
        globalThis.__qtsPageLauncher.setOpen(true);
      } });
    }, jobTabId);
    await clickFolderTool(job);
    const folderPanel = await until('in-panel folder settings', () => job.frames().find((frame) => frame.url() === panelUrl));
    await folderPanel.waitForFunction(() => !document.getElementById('ready-view').hidden, { timeout: 30000 });
    assert.equal(await folderPanel.$eval('#ready-path', (p) => p.textContent), root, 'the folder Chrome really downloads to');
    assert.equal(await folderPanel.$eval('#open-extension-details', (b) => b.hidden), true, 'file URLs already on');
    assert.deepEqual(fs.readdirSync(root), [], 'QTS_Resume made, the check file deleted');
    console.log('[folder setup] one click: found', root);

    // Generation's PDFs, as Chrome saved them.
    for (const [name, bytes] of [[paths.resumePath, resume], [paths.coverLetterPath, cover]]) {
      const file = path.join(downloads, ...name.split('/'));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, Buffer.from(bytes));
    }

    // A full Chrome restart: the folder is still set up, nothing asks again.
    await browser.close();
    browser = await launch();
    console.log('[folder setup] Chrome restarted');
    worker = await (await browser.waitForTarget((t) => t.type() === 'service_worker')).worker();
    let settings = await browser.newPage();
    await settings.goto(panelUrl);
    await settings.waitForFunction(() => !document.getElementById('ready-view').hidden);
    assert.equal(await settings.$eval('#ready-path', (p) => p.textContent), root);
    const read = await worker.evaluate(async (paths) => {
      const saved = await self.__qtsScannerDocumentStore.getSetting(self.__qtsApplyFileAccess.SETTING_KEY);
      const documents = await self.__qtsApplyFileAccess.readDocuments(saved.value, paths);
      return { resume: documents.resume.base64, coverLetter: documents.coverLetter.base64 };
    }, paths);
    assert.deepEqual([...Buffer.from(read.resume, 'base64')], resume);
    assert.deepEqual([...Buffer.from(read.coverLetter, 'base64')], cover);
    console.log('[folder setup] exact bytes read after the restart');

    for (const [index, mode] of ['apply', 'auto_apply'].entries()) {
      if (index > 0) {
        // Each mode in a freshly started Chrome: the folder is still there, nothing asks again.
        await browser.close();
        browser = await launch();
        worker = await (await browser.waitForTarget((t) => t.type() === 'service_worker')).worker();
        settings = await browser.newPage();
        await settings.goto(panelUrl);
        await settings.waitForFunction(() => !document.getElementById('ready-view').hidden);
      }
      queue.push({
        attemptId: `11111111-1111-4111-8111-11111111111${index}`, aiMode: 'chatgpt', autoSubmit: false, reviewMode: 'every_step',
        // Auto Apply runs only with Super Admin's Auto Apply with APIs (PDF names checked against the candidate's).
        autoApplyApi: mode === 'auto_apply',
        job: { id: `22222222-2222-4222-8222-22222222222${index}`, url: `${base}/form?mode=${mode}`, title: 'Engineer', company: 'Fixture', resumeFolder: 'QTS_Resume/Manager/Casey Example/Run', resumeText: 'Saved resume', coverLetterText: 'Saved letter' },
        candidate: { firstName: 'Casey', lastName: 'Example', email: 'casey@example.test' },
        profileDetails: { experiences: [], educations: [] }, savedAnswers: [], rememberedChoices: [], exchangeRates: null, answerPrompt: null, siteAccountPassword: null,
      });
      await worker.evaluate(() => chrome.storage.local.set({ qtsAutoApplyAi: 'off' }));
      assert.equal((await action(settings, mode)).ok, true, `${mode} starts after authorization`);
      console.log(`[folder setup] started ${mode}`);
      const form = await until(`${mode} form`, async () => (await browser.pages()).find((p) => p.url().startsWith(`${base}/form?mode=${mode}`)));
      await form.waitForFunction(() => document.getElementById('resume').files.length === 1 && document.getElementById('cover').files.length === 1, { timeout: 45000, polling: 250 }); // A background tab never redraws.
      const uploaded = await form.evaluate(async () => {
        const file = async (id) => { const f = document.getElementById(id).files[0]; return { name: f.name, bytes: [...new Uint8Array(await f.arrayBuffer())] }; };
        return { resume: await file('resume'), cover: await file('cover') };
      });
      assert.deepEqual(uploaded.resume, { name: 'Casey Example.pdf', bytes: resume });
      assert.deepEqual(uploaded.cover, { name: 'Casey Example_Cover_Letter.pdf', bytes: cover });
      console.log(`[folder setup] original bytes uploaded by ${mode}`);
      assert.equal((await action(settings, 'cancel_status')).ok, true);
      await until(`${mode} stopped`, async () => (await worker.evaluate(() => chrome.storage.local.get('qtsExtensionStatus'))).qtsExtensionStatus == null);
    }
    assert.equal(requests.filter((r) => r.path === '/api/extension/apply/documents').length, 2);
    // (Auto Apply may ask the server's AI, /apply/answers: answered by this mock, not part of the folder.)
    assert.equal(requests.some((r) => r.path === '/api/pdf/print' || /\/generation\/|\/submitted$|\/result$/.test(r.path)), false, 'no PDF rendering, Generation or submission');

    // Reset forgets the folder and does not find it again by itself; Find the folder does.
    await settings.click('#reset-folder');
    await settings.click('#reset-folder');
    await settings.waitForFunction(() => !document.getElementById('setup-view').hidden);
    assert.match(await settings.$eval('#folder-status', (s) => s.textContent), /Forgotten/);
    assert.equal(await worker.evaluate(async () => (await self.__qtsScannerDocumentStore.getSetting(self.__qtsApplyFileAccess.SETTING_KEY)).value), null);
    await settings.click('#find-folder');
    await settings.waitForFunction(() => !document.getElementById('ready-view').hidden, { timeout: 30000 });
    assert.equal(await settings.$eval('#ready-path', (p) => p.textContent), root);
    console.log('[folder setup] Reset, then Find the folder');

    // Change location opens Chrome's Downloads settings in a new tab; back on the panel QTS finds
    // QTS_Resume where Chrome saves now. Left as it was, the panel says nothing changed.
    const changeLocation = async () => {
      await settings.bringToFront();
      await settings.click('#change-location');
      const chromeSettings = await until('Chrome\'s Downloads settings', async () => (await browser.pages()).find((p) => p.url().startsWith('chrome://settings/downloads')));
      await chromeSettings.bringToFront();
      return chromeSettings;
    };
    await changeLocation();
    await settings.bringToFront();
    await settings.waitForFunction(() => document.getElementById('folder-status').dataset.state === 'unchanged', { timeout: 30000 });
    assert.equal(await settings.$eval('#ready-path', (p) => p.textContent), root);
    console.log('[folder setup] Change location, nothing changed: says so');

    // Another location, as Location › Change saves it (Chrome lets no script change it, so it is set in
    // the profile while Chrome is closed). The panel still shows the saved folder until Change location.
    await browser.close();
    const prefsFile = path.join(profile, 'Default', 'Preferences');
    const prefs = JSON.parse(fs.readFileSync(prefsFile, 'utf8'));
    prefs.download = { ...prefs.download, default_directory: moved };
    fs.writeFileSync(prefsFile, JSON.stringify(prefs));
    browser = await launch();
    worker = await (await browser.waitForTarget((t) => t.type() === 'service_worker')).worker();
    settings = await browser.newPage();
    await settings.goto(panelUrl);
    await settings.waitForFunction(() => !document.getElementById('ready-view').hidden);
    await changeLocation();
    await settings.bringToFront();
    const movedRoot = path.join(moved, 'QTS_Resume');
    await settings.waitForFunction((r) => document.getElementById('ready-path').textContent === r, { timeout: 30000 }, movedRoot);
    assert.match(await settings.$eval('#folder-status', (s) => s.textContent), /^Changed\./);
    assert.equal((await worker.evaluate(async () => (await self.__qtsScannerDocumentStore.getSetting(self.__qtsApplyFileAccess.SETTING_KEY)).value)).rootPath, movedRoot);
    assert.deepEqual(fs.readdirSync(movedRoot), [], 'QTS_Resume made in the new place, the check file deleted');
    assert.ok(fs.existsSync(path.join(downloads, ...paths.resumePath.split('/'))), 'the old résumés are left alone');
    console.log('[folder setup] Change location: found', movedRoot);
  } catch (error) {
    try { const w = await (await browser.waitForTarget((t) => t.type() === 'service_worker')).worker(); console.error('[folder setup] Apply state', JSON.stringify(await w.evaluate(async () => { const all = await chrome.storage.local.get(null); return Object.fromEntries(Object.entries(all).filter(([k]) => /apply|notice|stop|panel/i.test(k)).map(([k, v]) => [k, JSON.stringify(v).slice(0, 600)])); }))); } catch (e) { console.error('[folder setup] no Apply state', e.message); }
    console.error('[folder setup] diagnostic', JSON.stringify({ lastRequests: requests.slice(-8).map((r) => r.path), targets: browser?.targets().map((t) => t.url()) }));
    throw error;
  } finally {
    await browser?.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(profile, { recursive: true, force: true });
    fs.rmSync(downloads, { recursive: true, force: true });
    fs.rmSync(moved, { recursive: true, force: true });
  }
});
