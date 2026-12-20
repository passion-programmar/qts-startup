// Apply PDFs folder (2026-12-19, the Manager: "set the folder once"): one view or the other.
// Set up: the saved QTS_Resume path, what works, Change location and Reset. Not set up: QTS finds the
// folder by itself as soon as this opens (resume-folder.js in the service worker): no folder picker and
// no "Allow". QTS_Resume always sits in Chrome's download location, so "Change location" opens Chrome's
// Downloads settings (Location › Change shows Windows' folder chooser, any drive) and, back here, QTS
// finds QTS_Resume in the new place by itself. After Reset it waits for "Find the folder".
(function initializeApplyPdfFolder() {
  const store = globalThis.__qtsScannerDocumentStore;
  const fileApi = globalThis.__qtsApplyFileAccess;
  const pickerKey = globalThis.__qtsApplyLocalPdfs.SETTING_KEY;
  const embedded = window.top !== window;
  // Inside the launcher the page sits on its dark panel; on its own it draws its own background.
  document.documentElement.classList.toggle('embedded', embedded);
  const $ = (id) => document.getElementById(id);
  const ready = $('ready-view');
  const setup = $('setup-view');
  const pathLine = $('ready-path');
  const lines = $('ready-lines');
  const reset = $('reset-folder');
  const details = $('open-extension-details');
  const find = $('find-folder');
  const changeButtons = [$('change-location'), $('setup-change-location')];
  const status = $('folder-status');
  let revision = 0;
  let finding = false;
  let autoFind = true;
  // While Chrome's Downloads settings are open: the path before, and whether the person left this page.
  let changing = null;

  const report = (text, state) => {
    status.textContent = text;
    status.dataset.state = state;
    status.hidden = !text;
  };

  const line = (text, on) => {
    const item = document.createElement('li');
    item.textContent = text;
    if (!on) item.className = 'off';
    return item;
  };

  // Nothing to say until something happens (never a leftover line under a ready folder).
  report('', '');

  const savedPath = async () => (await store.getSetting(fileApi.SETTING_KEY).catch(() => null))?.value?.rootPath || '';

  async function show() {
    const current = ++revision;
    let rootPath = '';
    let fileOn = false;
    try {
      rootPath = await savedPath();
      fileOn = rootPath ? await fileApi.permissionGranted().catch(() => false) : false;
    } catch {
      // Unreadable settings: the setup view shows.
    }
    if (current !== revision) return;
    if (!rootPath) {
      ready.hidden = true;
      setup.hidden = false;
      find.disabled = finding;
      if (autoFind) {
        autoFind = false;
        await findFolder();
      } else if (!finding && !changing && !['error', 'unconfigured'].includes(status.dataset.state)) {
        report('Not set up. Click Find the folder.', 'unconfigured');
      }
      return;
    }
    setup.hidden = true;
    ready.hidden = false;
    pathLine.textContent = rootPath;
    details.hidden = fileOn;
    lines.replaceChildren(
      line('Generation saves and Apply uploads résumés here', true),
      line(fileOn
        ? 'Keeps working after Chrome restarts'
        : 'Apply cannot read it yet: turn on "Allow access to file URLs" in Chrome\'s QTS settings', fileOn),
      line('Removing a job deletes the résumés this Chrome saved here', true),
    );
    // "Finding…" or "Not set up" no longer apply once the folder is ready.
    if (!finding && !changing && ['busy', 'unconfigured'].includes(status.dataset.state)) report('', '');
  }

  /** Finds QTS_Resume where Chrome saves downloads now. `before`: the path before Change location. */
  async function findFolder(before = null) {
    if (finding) return;
    finding = true;
    find.disabled = true;
    for (const button of changeButtons) button.disabled = true;
    report('Finding the QTS_Resume folder in Chrome\'s download location…', 'busy');
    let found = null;
    try {
      const response = await chrome.runtime.sendMessage({ type: 'QTS_FIND_RESUME_FOLDER' });
      if (response?.ok !== true) throw new Error(response?.error || 'QTS could not find the QTS_Resume folder.');
      found = response.rootPath || await savedPath();
    } catch (error) {
      report(error?.message || 'QTS could not find the QTS_Resume folder.', 'error');
    } finally {
      finding = false;
      find.disabled = false;
      for (const button of changeButtons) button.disabled = false;
    }
    if (!found) return;
    if (before === null) report('', '');
    else if (before && before.toLowerCase() === found.toLowerCase()) {
      report('Chrome still saves downloads to the same place, so the folder did not change. Click Change location, then Change next to Location in Chrome\'s settings.', 'unchanged');
    } else if (before) {
      report(`Changed. New résumés save here. Résumés already saved in ${before} stay there: move them into this folder if Apply should still upload them.`, 'ready');
    } else {
      report('Found.', 'ready');
    }
    window.dispatchEvent(new Event('qts-pdf-folder-updated'));
    await show();
  }

  find.addEventListener('click', () => { findFolder(); });

  async function changeLocation() {
    if (finding) return;
    changing = { before: await savedPath(), left: false };
    report('Chrome\'s Downloads settings opened in a new tab. Next to Location, click Change and choose a folder on any drive (for example D:\\QTS). Then come back here: QTS finds QTS_Resume there by itself.', 'busy');
    try {
      await chrome.tabs.create({ url: 'chrome://settings/downloads' });
    } catch {
      changing = null;
      report('Chrome did not open its settings. Open Chrome › Settings › Downloads, change Location, then come back and click Change location again.', 'error');
    }
  }
  for (const button of changeButtons) button.addEventListener('click', () => { changeLocation(); });

  details.addEventListener('click', () => {
    chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` }).catch(() => {});
  });

  // Two clicks (a page inside the launcher cannot always show Chrome's own confirm box).
  let armed = null;
  reset.addEventListener('click', async () => {
    if (!armed) {
      reset.textContent = 'Sure? Reset';
      reset.title = 'Forget the résumé folder in this Chrome. Find the folder sets it up again.';
      armed = setTimeout(() => { armed = null; reset.textContent = 'Reset'; }, 4000);
      return;
    }
    clearTimeout(armed);
    armed = null;
    reset.textContent = 'Reset';
    reset.disabled = true;
    try {
      await Promise.all([store.putSetting(pickerKey, null), store.putSetting(fileApi.SETTING_KEY, null)]);
      autoFind = false;
      changing = null;
      report('Forgotten. Click Find the folder to set it up again.', 'unconfigured');
      window.dispatchEvent(new Event('qts-pdf-folder-updated'));
    } finally {
      reset.disabled = false;
      await show();
    }
  });

  // Back from Chrome's settings: after Change location QTS finds the folder in its new place; after
  // switching on file URLs the new state shows.
  const back = () => {
    if (finding) return;
    if (changing?.left) {
      const { before } = changing;
      changing = null;
      findFolder(before);
      return;
    }
    show();
  };
  const left = () => { if (changing) changing.left = true; };
  // In its own window, Chrome's settings open in another window (this one blurs); in the launcher they
  // open in another tab (this page hides). A click elsewhere on the job page is not leaving.
  if (!embedded) window.addEventListener('blur', left);
  window.addEventListener('focus', back);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') left();
    else back();
  });
  show();
})();
