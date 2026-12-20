// The résumé folder, found by QTS itself (2026-12-19, the Manager: "choose the folder once, not again
// and again"). QTS downloads a tiny marker into QTS_Resume exactly as Generation saves its PDFs, reads
// the full path Chrome saved it at, deletes it, and keeps that QTS_Resume path (Apply reads it through
// file URLs, apply-file-access.js). No folder picker and no "Allow": it works on any drive Chrome
// downloads to, and keeps working after Chrome restarts. It also makes QTS_Resume when it is missing.
(function initResumeFolder(global) {
  const MARKER = 'QTS_Resume/qts-folder-check.txt';
  const WAIT_MS = 20000;
  const ASK_WHERE = 'Chrome asks where to save each download, so QTS cannot find the folder. Turn off "Ask where to save each file before downloading" in Chrome › Settings › Downloads, then try again.';
  let finding = null;

  /** C:\Users\me\Downloads\QTS_Resume from a downloaded file's full path, or null. */
  function rootOf(filename) {
    const match = String(filename || '').match(/^(.*?[\\/]QTS_Resume)(?=[\\/])/i);
    return match ? match[1].replace(/\//g, '\\') : null;
  }

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  async function waitForDownload(downloads, id, ms) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const [item] = await downloads.search({ id });
      if (!item || item.state === 'complete' || item.state === 'interrupted') return item || null;
      await sleep(100);
    }
    return null;
  }

  async function findNow(waitMs) {
    const downloads = global.chrome?.downloads;
    const fileAccess = global.__qtsApplyFileAccess;
    if (!downloads?.download) throw new Error('This Chrome does not let QTS save files.');
    const id = await downloads.download({
      url: 'data:text/plain;charset=utf-8,QTS%20folder%20check',
      filename: MARKER,
      conflictAction: 'overwrite',
      saveAs: false,
    });
    let item = null;
    try {
      item = await waitForDownload(downloads, id, waitMs);
    } finally {
      // The marker never stays: on disk or in Chrome's download list.
      if (item?.state === 'complete') await downloads.removeFile(id).catch(() => {});
      else await downloads.cancel(id).catch(() => {});
      await downloads.erase({ id }).catch(() => {});
    }
    // Still waiting: Chrome's "Save as" box is open for it.
    if (!item) throw new Error(ASK_WHERE);
    if (item.state === 'interrupted') {
      throw new Error(item.error === 'USER_CANCELED'
        ? ASK_WHERE
        : `Chrome could not save into QTS_Resume (${item.error || 'unknown reason'}). Check Chrome's download location, then try again.`);
    }
    // Saved somewhere else through "Save as": not where Generation saves.
    const root = rootOf(item.filename);
    if (!root) throw new Error(ASK_WHERE);
    const config = fileAccess.configuration(root);
    await global.__qtsScannerDocumentStore.putSetting(fileAccess.SETTING_KEY, config);
    return { ok: true, rootPath: config.rootPath, fileAccess: await fileAccess.permissionGranted().catch(() => false) };
  }

  /** Finds QTS_Resume in Chrome's download location and saves it. { ok, rootPath, fileAccess } or throws. */
  function find({ waitMs = WAIT_MS } = {}) {
    if (!finding) finding = findNow(waitMs).finally(() => { finding = null; });
    return finding;
  }

  /**
   * A file Generation just saved ("…\\QTS_Resume\\…\\x.pdf"): when Chrome's download location changed
   * since the folder was found, the saved QTS_Resume path moves along, so Apply reads where Generation
   * saves. Returns the new path, or null when nothing changed.
   */
  async function follow(filename) {
    const root = rootOf(filename);
    if (!root) return null;
    const store = global.__qtsScannerDocumentStore;
    const fileAccess = global.__qtsApplyFileAccess;
    const saved = await store.getSetting(fileAccess.SETTING_KEY).catch(() => null);
    if (String(saved?.value?.rootPath || '').toLowerCase() === root.toLowerCase()) return null;
    const config = fileAccess.configuration(root);
    await store.putSetting(fileAccess.SETTING_KEY, config);
    return config.rootPath;
  }

  const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  /**
   * A removed job's PDFs ("QTS_Resume/…/x.pdf") deleted from this PC. A chosen folder that still has
   * Chrome's permission (older setups) deletes them as before; else the files this Chrome saved are
   * deleted through its download list, also those saved before Chrome's download location changed (any
   * "…\\QTS_Resume\\<that path>" it saved). One this Chrome did not save, or already gone, counts as missing.
   */
  async function deleteFiles(paths) {
    const store = global.__qtsScannerDocumentStore;
    const fileAccess = global.__qtsApplyFileAccess;
    const localPdfs = global.__qtsApplyLocalPdfs;
    const chosen = await store.getSetting(localPdfs.SETTING_KEY).catch(() => null);
    const chosenAccess = chosen?.value?.queryPermission
      ? await chosen.value.queryPermission({ mode: 'readwrite' }).catch(() => null)
      : null;
    if (chosenAccess === 'granted') return localPdfs.deleteJobFiles(chosen.value, paths);
    const typed = await store.getSetting(fileAccess.SETTING_KEY).catch(() => null);
    if (!typed?.value) return { ok: false, error: 'QTS has no résumé folder in this Chrome yet (QTS › Apply PDFs folder).' };
    const downloads = global.chrome.downloads;
    let deleted = 0;
    let missing = 0;
    for (const relative of [...new Set(paths)]) {
      try {
        fileAccess.pdfLocation(typed.value, relative); // Only a safe "QTS_Resume/…/x.pdf" path.
      } catch {
        missing += 1;
        continue;
      }
      const parts = relative.split('/');
      const tail = `\\${parts.join('\\')}`.toLowerCase(); // \qts_resume\msk\…\x.pdf
      const items = await downloads.search({ filenameRegex: `(?i)[\\\\/]${parts.map(escapeRegex).join('[\\\\/]')}$` }).catch(() => []);
      const saved = items.filter((item) => item.state === 'complete' && item.exists !== false
        && String(item.filename).replace(/\//g, '\\').toLowerCase().endsWith(tail));
      let removed = false;
      for (const item of saved) {
        if (await downloads.removeFile(item.id).then(() => true, () => false)) {
          removed = true;
          await downloads.erase({ id: item.id }).catch(() => {});
        }
      }
      if (removed) deleted += 1;
      else missing += 1;
    }
    return { ok: true, deleted, missing };
  }

  const api = { MARKER, find, follow, deleteFiles, rootOf };
  global.__qtsResumeFolder = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : self);
