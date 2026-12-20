// Apply PDFs folder (2026-12-19, the Manager: "set the folder once"): one view or the other.
// Set up: the saved QTS_Resume path, what works, and Reset. Not set up: QTS finds the folder by itself
// as soon as this opens (resume-folder.js in the service worker): no folder picker and no "Allow".
// After Reset it waits for "Find the folder", so Reset really forgets (e.g. before moving Chrome's
// download location to another drive).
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
  const status = $('folder-status');
  let revision = 0;
  let finding = false;
  let autoFind = true;

  const report = (text, state) => {
    status.textContent = text;
    status.dataset.state = state;
  };

  const line = (text, on) => {
    const item = document.createElement('li');
    item.textContent = text;
    if (!on) item.className = 'off';
    return item;
  };

  async function show() {
    const current = ++revision;
    let rootPath = '';
    let fileOn = false;
    try {
      rootPath = (await store.getSetting(fileApi.SETTING_KEY))?.value?.rootPath || '';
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
      } else if (!finding && !['error', 'unconfigured'].includes(status.dataset.state)) {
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
  }

  async function findFolder() {
    if (finding) return;
    finding = true;
    find.disabled = true;
    report('Finding the QTS_Resume folder in Chrome\'s download location…', 'busy');
    let found = false;
    try {
      const response = await chrome.runtime.sendMessage({ type: 'QTS_FIND_RESUME_FOLDER' });
      if (response?.ok !== true) throw new Error(response?.error || 'QTS could not find the QTS_Resume folder.');
      found = true;
    } catch (error) {
      report(error?.message || 'QTS could not find the QTS_Resume folder.', 'error');
    } finally {
      finding = false;
      find.disabled = false;
    }
    if (found) {
      window.dispatchEvent(new Event('qts-pdf-folder-updated'));
      await show();
    }
  }

  find.addEventListener('click', () => { findFolder(); });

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
      report('Forgotten. Click Find the folder to set it up again, for example after changing Chrome\'s download location.', 'unconfigured');
      window.dispatchEvent(new Event('qts-pdf-folder-updated'));
    } finally {
      reset.disabled = false;
      await show();
    }
  });

  // Coming back from Chrome's settings (file URLs switched on) shows the new state.
  window.addEventListener('focus', () => { if (!finding) show(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !finding) show();
  });
  show();
})();
