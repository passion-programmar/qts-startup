// A job site's verification page (a code or a link sent by email), done from the Manager's
// verification mailbox: the mailbox is looked at 0:30, 1:00, 2:00 and 3:00 after the page asks, all
// waiting applications of this Chrome in ONE request each time (the server reads the mailbox once);
// the code is typed into the page or the link opened in this Chrome, and Apply goes on. Nothing
// found, no mailbox saved, or no code box: the page stays for the Manager, as before.
// Both Normal Apply and Auto Apply call complete() where they meet such a page.

(function initializeQtsVerificationMail(global) {
  // Off 2026-12-06 (the Manager: "still not work well, later complete this"); was on since 2026-11-29. Off, nothing is
  // checked, asked or shown: complete() answers "not done" at once (the page stays for the Manager,
  // as with no mailbox) and the watcher does nothing.
  const ENABLED = false;
  // When the mailbox is looked at, counted from the moment a page asks for a code (2026-11-29, the
  // Manager's choice): 0:30, 1:00, 2:00 and 3:00; after the last, the page is the Manager's.
  const CHECK_AT_MS = [30_000, 60_000, 120_000, 180_000];
  const PAGE_MOVE_WAIT_MS = 15_000;
  // At most this many tries per application (a page that keeps asking is the Manager's).
  const TRIES_PER_APPLICATION = 4;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  // Development diagnostics (apply-runner.js's diag: off unless qtsApplyDebug), never the code or link itself.
  const note = (event, data) => { try { global.diag?.(event, data); } catch { /* diagnostics only */ } };
  const hostOf = (url) => { try { return new URL(url).hostname; } catch { return ''; } };

  async function onPage(tabId, func, args = []) {
    await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ['content/verification-code.js'] });
    const [result] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, func, args });
    return result?.result;
  }

  async function say(tabId, message, type = 'info', durationMs = 0) {
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      func: (text, kind, ms) => globalThis.__qtsPageToast?.show(text, { type: kind, ...(ms ? { durationMs: ms } : {}) }),
      args: [message, type, durationMs],
    }).catch(() => {});
  }

  /** Whether the page left the code step (another address, or no code box any more). */
  async function pageMovedOn(tabId, before) {
    for (let waited = 0; waited < PAGE_MOVE_WAIT_MS; waited += 1000) {
      await sleep(1000);
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab) return false;
      if (tab.status !== 'complete') continue;
      const now = await onPage(tabId, () => globalThis.__qtsVerificationCode.state()).catch(() => null);
      if (!now) continue;
      if (now.url !== before.url || !now.codeBox) return true;
    }
    return false;
  }

  /** Opens the link in a background tab of this Chrome, waits for it, closes it, reloads the page. */
  async function openLink(tabId, url) {
    const from = await chrome.tabs.get(tabId).catch(() => null);
    const opened = await chrome.tabs.create({ url, active: false, ...(from ? { windowId: from.windowId, openerTabId: tabId } : {}) }).catch(() => null);
    if (!opened?.id) return false;
    for (let waited = 0; waited < 20_000; waited += 500) {
      await sleep(500);
      const tab = await chrome.tabs.get(opened.id).catch(() => null);
      if (!tab || tab.status === 'complete') break;
    }
    await sleep(1500);
    await chrome.tabs.remove(opened.id).catch(() => {});
    await chrome.tabs.reload(tabId).catch(() => {});
    await sleep(3000);
    return true;
  }

  /**
   * Done when the page went past the code step: true. Otherwise false, with the reason shown on the
   * page (the Manager does it, as before).
   */
  // One search per tab at a time: Apply's own steps and the watcher below share it.
  const inFlight = new Map();
  // Per application: how many searches so far, and the codes and links already used.
  const perApplication = new Map();

  function complete(tabId, application, options = {}) {
    if (!ENABLED) return Promise.resolve(false);
    if (!application?.attemptId || tabId == null) return Promise.resolve(false);
    if (inFlight.has(tabId)) return inFlight.get(tabId);
    const run = search(tabId, application.attemptId, options).finally(() => inFlight.delete(tabId));
    inFlight.set(tabId, run);
    return run;
  }

  // ---- The shared check (2026-11-29): every application of this Chrome waiting for a code ----
  // Each waiting application is a "waiter" with its own schedule (CHECK_AT_MS from its own start). When
  // any waiter's check is due, ONE request goes to the server with EVERY waiter (those not due yet get an
  // early look for free; only a due check counts), and the server reads the mailbox once for all.
  const waiters = new Map();
  let checking = false;

  /** This waiter's next answer from the mailbox, or null after its last check (or when stopped). */
  function nextCheck(waiter) {
    if (waiter.checksDone >= (waiter.maxChecks || CHECK_AT_MS.length)) return Promise.resolve(null);
    return new Promise((resolve) => {
      waiter.resolve = resolve;
      waiters.set(waiter.attemptId, waiter);
    });
  }

  async function checkDue() {
    if (checking || !waiters.size) return;
    const now = Date.now();
    for (const waiter of [...waiters.values()]) {
      // (Its tab closed: no wait any more, 2026-12-06; an old wait held the next application up to 1.5 min.)
      const gone = !(await chrome.tabs.get(waiter.tabId).catch(() => null));
      if (gone || (waiter.stop && await waiter.stop().catch(() => false))) { waiters.delete(waiter.attemptId); waiter.resolve(null); }
    }
    const all = [...waiters.values()];
    const due = all.filter((waiter) => now - waiter.since >= CHECK_AT_MS[waiter.checksDone]);
    if (!due.length) return;
    checking = true;
    try {
      const reply = await workerApiRequest('POST', '/api/extension/apply/verification', {
        checks: all.map((waiter) => ({ attemptId: waiter.attemptId, since: waiter.mailSince || waiter.since, ...(waiter.linkSince ? { linkSince: waiter.linkSince } : {}), pageUrl: waiter.pageUrl, exclude: waiter.exclude })),
      }, { timeoutMs: 55_000 });
      for (const waiter of all) {
        const answer = reply?.success ? reply.results?.[waiter.attemptId] : { status: 'request_error', message: reply?.message };
        const isDue = due.includes(waiter);
        // Not due yet and nothing for it: it stays, its own check comes later.
        if (!isDue && (!answer || answer.status === 'not_yet')) continue;
        if (isDue) waiter.checksDone += 1;
        waiters.delete(waiter.attemptId);
        waiter.resolve({ ...(answer || { status: 'not_yet' }), lastCheck: waiter.checksDone >= (waiter.maxChecks || CHECK_AT_MS.length) });
      }
    } finally {
      checking = false;
    }
  }
  setInterval(() => { if (ENABLED) checkDue().catch(() => {}); }, 1000);

  // since: mail from then on (the account's creation, at most 10 minutes back); linkSince: an activation link from
  // the job site up to a day back too (never a code; the server decides); checks: fewer looks than the four.
  async function search(tabId, attemptId, { stop = null, since = null, linkSince = null, checks = CHECK_AT_MS.length } = {}) {
    const application = perApplication.get(attemptId) || { attemptId, verificationTries: 0, verificationUsed: [] };
    perApplication.set(attemptId, application);
    application.verificationTries += 1;
    if (application.verificationTries > TRIES_PER_APPLICATION) return false;
    const pageUrl = (await chrome.tabs.get(tabId).catch(() => null))?.url || '';
    // (From the account's creation when the caller knows it, at most 10 minutes back: Workday sends its link
    // then and asks for it only at the sign-in after, 2026-12-06.)
    const from = Number.isFinite(since) && since < Date.now() ? Math.max(since, Date.now() - 10 * 60_000) : Date.now();
    // (The mail sent a while ago: the first look after 5 s instead of 30 s, the rest 30 s earlier too.)
    const early = Date.now() - from > 20_000 || Number.isFinite(linkSince) ? 25_000 : 0;
    const waiter = { attemptId, tabId, since: Date.now() - early, mailSince: from, ...(Number.isFinite(linkSince) ? { linkSince } : {}), maxChecks: Math.max(1, Math.min(checks, CHECK_AT_MS.length)), pageUrl, exclude: application.verificationUsed, checksDone: 0, stop, resolve: () => {} };
    note('verification-wait', { host: hostOf(pageUrl), try: application.verificationTries });
    await say(tabId, waiter.maxChecks < CHECK_AT_MS.length ? 'QTS: looking for the link already in the verification mailbox…' : 'QTS: waiting for the code in the verification mailbox (checks at 0:30, 1:00, 2:00 and 3:00)…', 'info', 35_000);

    for (;;) {
      const answer = await nextCheck(waiter);
      if (!answer) break;
      note('verification-check', { status: answer.status, check: waiter.checksDone, code: Boolean(answer.code), link: Boolean(answer.link), seconds: Math.round((Date.now() - waiter.since) / 1000) });
      if (answer.status === 'request_error' || answer.status === 'not_held') {
        await say(tabId, `QTS could not read the verification mailbox${answer.message ? `: ${answer.message}` : ''}. Do the verification yourself.`, 'warn');
        return false;
      }
      if (answer.status === 'no_mailbox') {
        await say(tabId, 'Do the verification yourself. Tip: add a Verification mailbox in your QTS Profile and QTS types codes for you.', 'warn');
        return false;
      }
      if (answer.status === 'no_candidate_email') {
        await say(tabId, 'This candidate has no email in QTS, so QTS cannot find the code. Do the verification yourself.', 'warn');
        return false;
      }
      if (answer.status === 'mailbox_error') {
        await say(tabId, `${answer.message} Do the verification yourself.`, 'warn');
        return false;
      }
      if (answer.status !== 'found') {
        if (!answer.lastCheck) await say(tabId, 'QTS: no code yet, looking again soon…', 'info', 30_000);
        continue;
      }
      const before = await onPage(tabId, () => globalThis.__qtsVerificationCode.state()).catch(() => null);
      if (answer.code && before?.codeBox) {
        application.verificationUsed.push(answer.code);
        const typed = await onPage(tabId, (code) => globalThis.__qtsVerificationCode.fill(code), [answer.code]).catch(() => null);
        if (!typed?.ok) {
          await say(tabId, `QTS found the code ${answer.code} in email but could not type it (${typed?.reason || 'unknown'}). Type it yourself.`, 'warn', 60_000);
          return false;
        }
        await say(tabId, 'QTS: code found in email and typed.', 'success');
        const moved = await pageMovedOn(tabId, before);
        note('verification-code-typed', { movedOn: moved });
        if (moved) return true;
        // A wrong or old code: the next one, if any.
        continue;
      }
      if (answer.link) {
        application.verificationUsed.push(answer.link);
        await say(tabId, 'QTS: verification link found in email, opening it…', 'success');
        const opened = await openLink(tabId, answer.link);
        note('verification-link-opened', { host: hostOf(answer.link), opened });
        return opened;
      }
      if (answer.code) {
        // No box for it here (yet): the Manager sees it.
        await say(tabId, `Code from the verification mailbox: ${answer.code}. Type it where the site asks for it.`, 'warn', 120_000);
        return false;
      }
    }
    note('verification-none', { checks: waiter.checksDone });
    // (One quick look: the caller asks the site for a fresh mail next.)
    if (waiter.maxChecks < CHECK_AT_MS.length) return false;
    await say(tabId, 'No code or link came to the verification mailbox. Do the verification yourself.', 'warn');
    return false;
  }

  // The watcher: every few seconds, each tab of an application under way (Normal Apply and Auto
  // Apply) is checked; a page that waits for an emailed code or link is done from the mailbox, also
  // one that appears after the Manager's own click. Nothing is sent to the server for other pages.
  const WATCH_EVERY_MS = 4000;
  // A page already searched for (its address): not again unless it changes.
  const searchedPages = new Map();

  async function watch() {
    const tabs = global.__qtsApplyRunner?.applicationTabs?.() || [];
    const live = new Set(tabs.map((entry) => entry.tabId));
    for (const tabId of searchedPages.keys()) if (!live.has(tabId)) searchedPages.delete(tabId);
    for (const id of perApplication.keys()) if (!tabs.some((entry) => entry.attemptId === id)) perApplication.delete(id);
    for (const { tabId, attemptId } of tabs) {
      if (inFlight.has(tabId)) continue;
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab || tab.status !== 'complete' || !/^https?:\/\//i.test(tab.url || '')) continue;
      if (searchedPages.get(tabId) === tab.url) continue;
      const waits = await onPage(tabId, () => globalThis.__qtsVerificationCode.waitsForMail()).catch(() => false);
      if (!waits) continue;
      searchedPages.set(tabId, tab.url);
      complete(tabId, { attemptId }).then((done) => { if (done) searchedPages.delete(tabId); }).catch(() => {});
    }
  }

  let watching = false;
  setInterval(() => {
    if (!ENABLED || watching) return;
    watching = true;
    watch().catch(() => {}).finally(() => { watching = false; });
  }, WATCH_EVERY_MS);

  global.__qtsVerificationMail = { complete, enabled: ENABLED };
})(self);
