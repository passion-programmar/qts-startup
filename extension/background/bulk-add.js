// Bulk add (2026-12-22): the Manager pastes up to 50 job links on the Bulk add page; this reads each job
// without opening a tab (shared/bulk-job-reader.js), checks Jobs/Bids for each candidate (the manual
// Get JD check), ranks and ticks candidates with the category hint, and saves the jobs the Manager
// keeps with the same save as Get JD. One run at a time; its state survives a worker restart.
// Uses the service worker's workerApiRequest, applyCategoryHint and getJdProfileState.
(function initBulkAdd(root) {
  const STATE_KEY = 'qtsBulkAdd';
  const PAGE_FILE = 'bulk/bulk-add.html';
  const PARALLEL = 4;
  const SITE_GAP_MS = 1000;
  const FETCH_TIMEOUT_MS = 20_000;
  const FIXED_STATES = new Set(['applied', 'generation_running', 'works_here']);

  let state = null; // { runId, rows: [...], notes, saving }
  let loaded = null;
  let running = 0;
  const lastHit = new Map();
  const ashbyBoards = new Map();
  const companyNames = new Map();

  async function load() {
    if (!loaded) {
      loaded = chrome.storage.session.get([STATE_KEY]).then((stored) => {
        state = stored[STATE_KEY] || null;
        // A restart stops whatever was in flight: reading starts again, a save is offered again.
        for (const row of state?.rows || []) {
          if (row.status === 'reading') row.status = 'queued';
          if (row.status === 'tab_reading') row.status = 'tab_queued';
          if (row.status === 'saving') { row.status = 'ready'; row.message = 'Saving stopped. Press Save all again.'; }
        }
        if (state) state.saving = false;
      });
    }
    await loaded;
  }
  const persist = () => chrome.storage.session.set({ [STATE_KEY]: state }).catch(() => {});

  async function fetchWithTimeout(url, accept) {
    const response = await fetch(url, { credentials: 'omit', redirect: 'follow', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { Accept: accept } });
    return { status: response.status, body: await response.text(), url: response.url };
  }
  const fetchJson = async (url) => {
    const r = await fetchWithTimeout(url, 'application/json');
    let data = null; try { data = JSON.parse(r.body); } catch { /* not JSON */ }
    return { status: r.status, data };
  };
  const fetchText = async (url) => {
    const r = await fetchWithTimeout(url, 'text/html,application/xhtml+xml');
    return { status: r.status, text: r.body, url: r.url };
  };

  // One request per second per site, PARALLEL links at a time.
  async function waitForSite(url) {
    const host = new URL(url).hostname;
    for (;;) {
      const wait = (lastHit.get(host) || 0) + SITE_GAP_MS - Date.now();
      if (wait <= 0) { lastHit.set(host, Date.now()); return; }
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }

  function pump() {
    if (!state) return;
    while (running < PARALLEL) {
      const row = state.rows.find((r) => r.status === 'queued');
      if (!row) return;
      row.status = 'reading'; running += 1;
      readRow(state.runId, row).catch((error) => {
        row.status = 'error'; row.message = error instanceof Error ? error.message : 'Could not read this link.';
      }).finally(() => { running -= 1; persist(); pump(); pumpTabs(); });
    }
  }

  async function readRow(runId, row) {
    await waitForSite(row.url);
    const read = await root.__qtsBulkJobReader.readJobLink(row.url, { fetchJson, fetchText, ashbyBoards, companyNames })
      .catch(() => ({ status: 'needs_tab', message: 'This link could not be read: open it in a tab and use Get JD.' }));
    if (state?.runId !== runId) return;
    // A closed job leaves the list (the Manager asked, 2026-12-22); only its count is shown.
    if (read.status === 'closed') {
      state.rows = state.rows.filter((r) => r !== row);
      state.notes.closed = (state.notes.closed || 0) + 1;
      return;
    }
    if (read.status !== 'ok') {
      // A page that shows its job only in a browser waits for a hidden tab (LinkedIn never does).
      if (!read.manualOnly && typeof root.readJobInHiddenTab === 'function') {
        row.status = 'tab_queued'; row.message = '';
        return;
      }
      row.status = read.status === 'unreadable' ? 'needs_tab' : read.status;
      row.message = read.message || '';
      return;
    }
    row.job = read.job;
    await checkAndHint(runId, row);
  }

  // Hidden tabs, one at a time, so Chrome is not flooded with tabs and normal reading never waits.
  let tabBusy = false;
  function pumpTabs() {
    if (!state || tabBusy) return;
    const row = state.rows.find((r) => r.status === 'tab_queued');
    if (!row) return;
    tabBusy = true; row.status = 'tab_reading'; persist();
    readRowInTab(state.runId, row).catch(() => {
      row.status = 'needs_tab'; row.message = 'This page could not be read: open it in a tab and use Get JD.';
    }).finally(() => { tabBusy = false; persist(); pumpTabs(); });
  }

  async function readRowInTab(runId, row) {
    const reader = root.__qtsBulkJobReader;
    // An apply form is read from its job page (the form usually has no job text).
    const page = await root.readJobInHiddenTab(state.openerTabId ?? null, reader.descriptionUrlOf(row.url) || row.url);
    if (state?.runId !== runId || !state.rows.includes(row)) return;
    // A job shown in an embedded job board (iframe): that board's own job data is exact, so it is read first.
    for (const frameUrl of (Array.isArray(page?.frameUrls) ? page.frameUrls : []).slice(0, 2)) {
      const inFrame = await reader.readJobLink(frameUrl, { fetchJson, fetchText, ashbyBoards, companyNames, fromFrame: true }).catch(() => null);
      if (state?.runId !== runId || !state.rows.includes(row)) return;
      if (inFrame?.status === 'ok' && reader.FRAME_SOURCES.has(inFrame.source)) { row.job = inFrame.job; await checkAndHint(runId, row); return; }
      // The page's embedded board says the job is gone (Greenhouse shows its whole list instead).
      if ((inFrame?.status === 'closed' && reader.FRAME_SOURCES.has(inFrame.source)) || /greenhouse\.io\/.*[?&]error=true/.test(frameUrl)) {
        state.rows = state.rows.filter((r) => r !== row);
        state.notes.closed = (state.notes.closed || 0) + 1;
        return;
      }
    }
    // Else the job's text: when it sits in the embedded board, that part alone (the page around it is
    // the company's site).
    const [outer, inner = ''] = String(page?.description || '').split(/\n\nJob from the embedded job board:\n/);
    const text = reader.looksLikeJob(inner) ? inner : String(page?.description || '');
    if (!inner && reader.looksClosed(outer)) {
      state.rows = state.rows.filter((r) => r !== row);
      state.notes.closed = (state.notes.closed || 0) + 1;
      return;
    }
    if (!page || !reader.looksLikeJob(text)) {
      row.status = 'needs_tab';
      row.message = page && reader.looksBlocked(text)
        ? 'This site blocked the reading: open it in a tab and use Get JD.'
        : 'Even in a tab this page showed no job: open it and use Get JD.';
      return;
    }
    // Read from the page as a browser shows it: the title and company are checked against the job
    // text (a slogan heading or a link is never a title); unsure ones are marked for the Manager.
    const job = reader.verifyJob({
      title: String(page.title || ''), company: String(page.company || ''), location: String(page.location || ''),
      description: text, workplaceType: page.workplaceType || '', employmentType: page.employmentType || '',
    }, {
      url: row.url,
      titles: (Array.isArray(page.titles) ? page.titles : []).map((value) => ({ value, structured: false })),
      // (2026-12-24) The visible job's company names (job data, logo, "About …", copyright), then the site's name.
      companies: [...(Array.isArray(page.companies) ? page.companies : []), page.siteName].filter(Boolean),
    });
    row.job = { ...job, title: job.title.slice(0, 500), company: job.company.slice(0, 500) };
    delete row.job.titleStructured;
    await checkAndHint(runId, row);
  }

  // The manual Get JD check (who already has this job) and the category hint (who fits it best).
  async function checkAndHint(runId, row) {
    const check = await root.workerApiRequest('POST', '/api/extension/get-jd/check', {
      scope: 'manual',
      job: { jobUrl: row.url, jobTitle: row.job.title, company: row.job.company },
    });
    if (state?.runId !== runId) return;
    if (check?.success !== true) { row.status = 'error'; row.message = check?.message || 'QTS could not check this job.'; return; }
    const checked = (Array.isArray(check.profiles) ? check.profiles : []).filter((p) => p && typeof p.id === 'string');
    const hinted = await root.applyCategoryHint(checked, { title: row.job.title, description: row.job.description });
    row.hint = hinted.categoryHint;
    row.profiles = hinted.profiles.map((p) => ({
      id: p.id, name: p.name || 'Candidate', categoryId: p.categoryId || null, categoryName: p.categoryName || 'Global',
      label: p.label || null, labelColor: p.labelColor || null, state: root.getJdProfileState(p),
      hintRank: p.hintRank || null, hintTicked: p.hintTicked === true,
    }));
    row.ticked = hinted.tickedIds;
    const open = row.profiles.filter((p) => !FIXED_STATES.has(p.state) && p.state === 'available');
    row.status = 'ready';
    row.message = open.length ? '' : 'Every candidate already has this job.';
    row.include = row.ticked.length > 0;
  }

  function publicState() {
    if (!state) return null;
    return {
      runId: state.runId, notes: state.notes, saving: state.saving,
      rows: state.rows.map(({ job, ...row }) => ({ ...row, job: job ? { ...job, description: job.description.slice(0, 600), descriptionLength: job.description.length } : null })),
    };
  }

  async function signedInManager() {
    const stored = await chrome.storage.local.get(['authExpiresAt', 'qtsSessionUser']);
    return Number(stored.authExpiresAt) > Date.now() && stored.qtsSessionUser?.role === 'manager';
  }
  // Super Admin switches Bulk add on per Manager (Settings › Managers).
  async function allowed() {
    const result = await root.getManagerExtensionFeatures(true).catch(() => null);
    return result?.success === true && result.features?.canUseBulkAdd === true;
  }

  async function start(text, openerTabId = null) {
    if (!(await signedInManager())) return { ok: false, error: 'Sign in as a Manager to add jobs.' };
    if (!(await allowed())) return { ok: false, error: 'Bulk add is not turned on for you. Ask your Super Admin.' };
    if (state?.saving) return { ok: false, error: 'Saving is still running. Wait for it to finish.' };
    const cleaned = root.__qtsBulkJobReader.cleanLinks(text);
    if (!cleaned.urls.length) return { ok: false, error: 'Paste at least one job link (https://…).' };
    state = {
      runId: `bulk:${Date.now()}`,
      // Hidden tabs open next to the page Bulk add was started from.
      openerTabId,
      saving: false,
      notes: { duplicates: cleaned.duplicates.length, invalid: cleaned.invalid.length, tooMany: cleaned.tooMany, closed: 0 },
      rows: cleaned.urls.map((url, index) => ({ id: `r${index + 1}`, url, status: 'queued', message: '', include: false, ticked: [], profiles: [], hint: null, job: null })),
    };
    await persist();
    pump();
    return { ok: true };
  }

  function update(msg) {
    const row = state?.rows.find((r) => r.id === msg.rowId);
    if (!row || state.saving || !['ready', 'save_failed'].includes(row.status)) return { ok: false, error: 'This job cannot be changed now.' };
    if (Array.isArray(msg.ticked)) {
      const allowed = new Set(row.profiles.filter((p) => p.state === 'available').map((p) => p.id));
      row.ticked = [...new Set(msg.ticked.filter((id) => allowed.has(id)))];
      row.include = row.ticked.length > 0;
    }
    if (typeof msg.include === 'boolean') row.include = msg.include && row.ticked.length > 0;
    for (const field of ['title', 'company']) {
      if (typeof msg[field] === 'string' && row.job) row.job[field] = msg[field].replace(/\s+/g, ' ').trim().slice(0, 500);
      // The Manager has looked at them: no more "check" note.
      if (typeof msg[field] === 'string' && row.job) row.job.needsCheck = false;
    }
    persist();
    return { ok: true };
  }

  async function saveAll() {
    if (!state || state.saving) return { ok: false, error: 'Nothing to save right now.' };
    const rows = state.rows.filter((r) => r.include && ['ready', 'save_failed'].includes(r.status) && r.ticked.length);
    if (!rows.length) return { ok: false, error: 'Tick at least one candidate on a job to save.' };
    state.saving = true; await persist();
    try {
      for (const row of rows) {
        if (!row.job.title || !row.job.company) { row.status = 'save_failed'; row.message = 'Add the job title and company, then save again.'; continue; }
        row.status = 'saving'; persist();
        const response = await root.workerApiRequest('POST', '/api/extension/get-jd/save', {
          job: {
            jobUrl: row.url, title: row.job.title, company: row.job.company, description: row.job.description,
            location: row.job.location || '', workplaceType: row.job.workplaceType || '', employmentType: row.job.employmentType || '',
          },
          profileIds: row.ticked,
          manualEntry: true,
        }).catch((error) => ({ success: false, message: error instanceof Error ? error.message : 'Could not save.' }));
        if (response?.success === true) {
          row.saveResults = (response.results || []).map((r) => ({ profileId: r.profileId, status: r.status, message: r.message }));
          const failed = row.saveResults.filter((r) => r.status === 'failed').length;
          row.status = failed ? 'save_failed' : 'saved';
          row.message = failed ? `${failed} candidate(s) could not be saved. Press Save all to retry.` : `Saved for ${response.savedCount} candidate(s).`;
          if (!failed) row.include = false;
        } else {
          row.status = 'save_failed'; row.message = response?.message || 'Could not save this job.';
        }
        persist();
      }
    } finally {
      state.saving = false; await persist();
    }
    return { ok: true };
  }

  // (2026-12-22) Bulk add is its own full extension page (bulk/bulk-add.html), not a narrow panel: one
  // tab, opened next to the page the launcher was used on, or brought forward when already open.
  // Only one Bulk add page at a time: an open one is brought forward (any extra copy is closed).
  async function pageTabs() {
    const url = chrome.runtime.getURL(PAGE_FILE);
    const tabs = (await chrome.tabs.query({}).catch(() => [])).filter((t) => String(t.url || t.pendingUrl || '').startsWith(url));
    return tabs.sort((a, b) => a.id - b.id);
  }
  async function focusTab(tab) {
    await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
    if (tab.windowId != null) await Promise.resolve(chrome.windows?.update(tab.windowId, { focused: true })).catch(() => {});
  }
  async function openPage(fromTab) {
    const [first, ...extra] = await pageTabs();
    if (first) {
      for (const t of extra) await chrome.tabs.remove(t.id).catch(() => {});
      await focusTab(first);
      return first;
    }
    return chrome.tabs.create({ url: chrome.runtime.getURL(PAGE_FILE), active: true, ...(fromTab ? { windowId: fromTab.windowId, index: fromTab.index + 1, openerTabId: fromTab.id } : {}) });
  }

  // (2026-12-23) Scan from the QTS panel: the links pasted there are read; the Bulk add page opens (or comes
  // forward) to show them. A list already there keeps its jobs and gets only the new links.
  async function scan(text, fromTab) {
    if (!(await signedInManager())) return { ok: false, error: 'Sign in as a Manager to add jobs.' };
    if (!(await allowed())) return { ok: false, error: 'Bulk add is not turned on for you. Ask your Super Admin.' };
    if (state?.saving) return { ok: false, error: 'Saving is still running. Wait for it to finish.' };
    const cleaned = root.__qtsBulkJobReader.cleanLinks(text);
    if (!cleaned.urls.length) return { ok: false, error: 'Paste at least one job link (https://…).' };
    if (cleaned.tooMany) return { ok: false, error: `Only ${cleaned.urls.length} links can be scanned at once. Remove ${cleaned.tooMany}, then Scan.` };
    const page = await openPage(fromTab);
    if (state?.rows?.length) {
      const have = new Set(state.rows.map((r) => r.url));
      const fresh = cleaned.urls.filter((u) => !have.has(u));
      let next = state.rows.reduce((n, r) => Math.max(n, Number(String(r.id).slice(1)) || 0), 0);
      state.rows.push(...fresh.map((url) => ({ id: `r${(next += 1)}`, url, status: 'queued', message: '', include: false, ticked: [], profiles: [], hint: null, job: null })));
      state.notes.duplicates = (state.notes.duplicates || 0) + cleaned.duplicates.length + (cleaned.urls.length - fresh.length);
      state.notes.invalid = (state.notes.invalid || 0) + cleaned.invalid.length;
      state.notes.tooMany = (state.notes.tooMany || 0) + cleaned.tooMany;
      if (page?.id != null) state.openerTabId = page.id;
      await persist(); pump();
      return { ok: true, added: fresh.length };
    }
    return start(text, page?.id ?? null);
  }

  const HANDLERS = {
    QTS_BULK_ADD_SCAN: (msg, sender) => scan(String(msg.text || ''), sender.tab),
    QTS_OPEN_BULK_ADD: async (msg, sender) => {
      if (!(await signedInManager())) return { ok: false, error: 'Sign in as a Manager to add jobs.' };
      if (!(await allowed())) return { ok: false, error: 'Bulk add is not turned on for you. Ask your Super Admin.' };
      await openPage(sender.tab);
      return { ok: true };
    },
    // The page asks once when it opens: may this Manager use Bulk add?
    QTS_BULK_ADD_ACCESS: async (msg, sender) => {
      const [first] = await pageTabs();
      if (first && first.id !== sender.tab.id) {
        await focusTab(first);
        chrome.tabs.remove(sender.tab.id).catch(() => {});
        return { ok: false, duplicate: true, error: 'Bulk add is already open in another tab.' };
      }
      if (!(await signedInManager())) return { ok: false, error: 'Sign in to QTS as a Manager, then reload this page.' };
      if (!(await allowed())) return { ok: false, error: 'Bulk add is not turned on for you. Ask your Super Admin.' };
      return { ok: true };
    },
    QTS_BULK_ADD_STATE: async () => { pump(); pumpTabs(); return { ok: true, state: publicState() }; },
    // One job in full (the list carries only the start of each job's text).
    QTS_BULK_ADD_ROW: async (msg) => {
      const row = state?.rows.find((r) => r.id === msg.rowId);
      return row?.job ? { ok: true, description: row.job.description } : { ok: false, error: 'This job is no longer in the list.' };
    },
    QTS_BULK_ADD_START: (msg, sender) => start(msg.text, sender.tab.id),
    QTS_BULK_ADD_UPDATE: async (msg) => update(msg),
    QTS_BULK_ADD_SAVE: () => saveAll(),
    QTS_BULK_ADD_RETRY: async (msg) => {
      const row = state?.rows.find((r) => r.id === msg.rowId);
      if (!row || !['needs_tab', 'error'].includes(row.status)) return { ok: false, error: 'This job cannot be read again now.' };
      Object.assign(row, { status: 'queued', message: '', job: null, profiles: [], ticked: [], hint: null, include: false });
      await persist(); pump();
      return { ok: true };
    },
    QTS_BULK_ADD_REMOVE: async (msg) => {
      if (!state || state.saving) return { ok: false, error: 'Wait for saving to finish.' };
      state.rows = state.rows.filter((r) => r.id !== msg.rowId || r.status === 'reading');
      await persist();
      return { ok: true };
    },
    QTS_BULK_ADD_OPEN: async (msg) => {
      const row = state?.rows.find((r) => r.id === msg.rowId);
      if (!row) return { ok: false, error: 'This job is no longer in the list.' };
      await chrome.tabs.create({ url: row.url, active: true });
      return { ok: true };
    },
    QTS_BULK_ADD_CLEAR: async () => {
      if (state?.saving) return { ok: false, error: 'Wait for saving to finish.' };
      state = null; await chrome.storage.session.remove(STATE_KEY);
      return { ok: true };
    },
  };

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    const handler = HANDLERS[msg?.type];
    if (!handler) return false;
    // The launcher (a content script in a page's top frame) may only open the page; everything else
    // comes from the Bulk add page itself.
    const fromPage = String(sender?.url || '').startsWith(chrome.runtime.getURL(PAGE_FILE));
    const allowedSender = sender?.id === chrome.runtime.id && sender.tab?.id != null && sender.frameId === 0
      && (msg.type === 'QTS_OPEN_BULK_ADD' || msg.type === 'QTS_BULK_ADD_SCAN' || fromPage);
    if (!allowedSender) {
      sendResponse({ ok: false, error: 'Bulk add works from its own QTS page.' });
      return false;
    }
    load().then(() => handler(msg, sender)).then(sendResponse, (error) => sendResponse({ ok: false, error: error instanceof Error ? error.message : 'Bulk add failed.' }));
    return true;
  });

  root.__qtsBulkAdd = { cleanState: () => { state = null; loaded = null; }, publicState };
})(self);
