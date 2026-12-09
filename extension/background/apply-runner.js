// Apply with Manager review: takes Generation-completed jobs from the server one at a time (one per
// Chrome), fills each step of the form in a tab of the Manager's current window, and waits for the Manager on every
// step. The Manager clicks the site's Submit and answers "Submitted successfully?": Yes makes the
// bid. Loaded by the service worker with importScripts; it uses the worker's shared helpers
// (workerApiRequest, getTab, sleep, tabOwnership, openDownloadedFolder, the ChatGPT helpers) at call time.
//
// Rules (docs/architecture.md): the candidate's profile and saved answers fill what they can, each
// answer checked against what the site accepts; everything else, and any profile answer the site
// rejects, goes to ChatGPT with Super Admin's answer prompt (its tab shown while it writes), with
// one follow-up for answers that do not fit. Account secrets, verification codes, and CAPTCHA stay
// with the Manager; application answers are filled for the Manager to review before submission.

const APPLY_QUEUE_ALARM = 'qts-apply-queue';
const APPLY_WINDOW_KEY = 'qtsApplyWindowId';
const APPLY_CHAT_TAB_KEY = 'qtsApplyChatTab';
// Test mode: fills everything, then stops right before Submit and gives the job back.
const APPLY_DRY_RUN_KEY = 'qtsApplyDryRun';
const APPLY_HEARTBEAT_MS = 30 * 1000;
// Auto Apply looks every 15 seconds whether its hold is due, and renews it every 30 seconds while
// filling and every 60 seconds while the Manager reviews (2026-11-27: it renewed every 15 seconds the
// whole time, about 240 calls an hour per open job). A Stop all on the Jobs page still reaches it
// within 30 seconds through the Chrome's own heartbeat (service-worker.js sendBrowserHeartbeat).
const AUTO_APPLY_HEARTBEAT_MS = 15 * 1000;
const AUTO_APPLY_RENEW_MS = 30 * 1000;
const AUTO_APPLY_WAITING_RENEW_MS = 60 * 1000;
const APPLY_FORM_WAIT_MS = 25 * 1000;
const APPLY_MAX_FORM_PAGES = 5;
// Questions a page shows only after earlier answers (Teamtailor unlocks its form after the requirement
// questions) are filled in further rounds, until no new question appears.
const APPLY_FILL_ROUNDS = 5;
// Auto Apply never goes past this many form steps by itself.
const AUTO_APPLY_MAX_STEPS = 12;
// The longest Apply waits for the AI's answers through the QTS server.
const APPLY_AI_TIMEOUT_MS = 120 * 1000;
// Clicks to reach the form from a job page: "Apply for this job", then perhaps "Apply manually".
const APPLY_START_STEPS = 8;
const APPLY_START_WAIT_MS = 15 * 1000;
// Normal Apply looks at its open pages again this often, besides page events.
const ASSIST_RECHECK_MS = 15 * 1000;
let applyLoopRunning = false;
// The running queue's wait for new jobs, cut short when the Manager opens QTS (wakeApplyQueue): only
// the Manager's own action wakes it, never the 30-second alarms, so the 2-minute wait still saves calls.
let applyQueueWake = null;
function wakeApplyQueue() {
  const wake = applyQueueWake;
  applyQueueWake = null;
  wake?.();
}

// Development diagnostics: off unless chrome.storage.local has qtsApplyDebug: true (set it from the
// service worker's console). Shown in that console only. Never the candidate's facts, the résumé,
// or written answers: those appear as their source and length.
const APPLY_DEBUG_KEY = 'qtsApplyDebug';
let applyDebug = false;
async function loadApplyDebug() {
  applyDebug = (await chrome.storage.local.get(APPLY_DEBUG_KEY))[APPLY_DEBUG_KEY] === true;
}
function diag(event, data) {
  if (applyDebug) console.debug(`[QTS Apply] ${event}`, data);
}
/** An answer as diagnostics show it: an AI's pick from a list as its option text; anything else redacted. */
function redacted(answer, field) {
  const value = answerText(answer?.value);
  if (typeof answer?.value === 'boolean') return value;
  if (answer?.source === 'ai' && !answer?.fact && field?.options?.length) return value.slice(0, 80);
  return `[${answer?.source || 'value'}, ${value.length} characters]`;
}

class ApplyStop extends Error {
  // A reason to give the job back before Submit: skip=true leaves it for the Manager for good.
  // pageType: what the page was (classifyPage) when that is why Apply stopped.
  constructor(message, { skip = true, keepTab = true, dryRun = false, pageType = null } = {}) {
    super(message);
    this.name = 'ApplyStop';
    this.skip = skip;
    this.dryRun = dryRun;
    this.keepTab = keepTab;
    this.pageType = pageType;
  }
}

async function isApplyOn() {
  const stored = await chrome.storage.local.get(EXTENSION_STATUS_KEY);
  return stored[EXTENSION_STATUS_KEY] === 'apply';
}

async function syncApplyQueueAlarm() {
  if (await isApplyOn()) {
    if (!(await chrome.alarms.get(APPLY_QUEUE_ALARM))) {
      await chrome.alarms.create(APPLY_QUEUE_ALARM, { delayInMinutes: 0.5, periodInMinutes: 0.5 });
    }
  } else {
    await chrome.alarms.clear(APPLY_QUEUE_ALARM);
  }
}

async function notifyApply(message) {
  await new Promise((resolve) => {
    chrome.notifications.create(
      { type: 'basic', iconUrl: chrome.runtime.getURL('assets/icon128.png'), title: 'QTS Apply', message: String(message).slice(0, 300) },
      () => resolve(),
    );
  });
}

/**
 * The window Apply opens its tabs in: the one it used last while that is still open, else the
 * Manager's current one. Only Apply's own tabs there are marked as Apply's, never the window.
 */
async function applyWindowId() {
  const stored = await chrome.storage.session.get(APPLY_WINDOW_KEY);
  const existing = stored[APPLY_WINDOW_KEY];
  if (Number.isInteger(existing)) {
    const window = await chrome.windows.get(existing).catch(() => null);
    if (window) return window.id;
  }
  const windowId = await currentWorkWindowId();
  await chrome.storage.session.set({ [APPLY_WINDOW_KEY]: windowId });
  return windowId;
}

// The form is shown while Apply fills it. active: false opens it behind the Manager's tab.
async function openApplyTab(url, { active = true } = {}) {
  const windowId = await applyWindowId();
  // Always the window's last tab (the Manager's choice, 2026-11-25): job tabs line up in the order they
  // opened, never between the tabs already there. Never with an opener: a job tab opened beside another
  // job's page would otherwise count as that page's continuation and take over its application.
  // (No index and no opener: Chrome adds the tab at the end of the window.)
  const tab = await chrome.tabs.create({ windowId, url, active });
  await tabOwnership.markTab(tab.id, 'apply');
  // (2026-12-09) Chrome's Memory Saver never unloads an application tab: an unloaded tab stopped its fill.
  await chrome.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
  return tab;
}

/**
 * (2026-12-09, "jobs at once is 2, but many tabs": 7 tabs of one Greenhouse job, forms empty.) A tab QTS
 * opened for this job earlier that no application works in now (its run ended before its first step was
 * saved, e.g. a worker restart while the page loaded): the job is opened in it again, never in one more tab.
 */
async function leftoverJobTab(urls) {
  const wanted = new Set(urls.filter(Boolean).map((url) => String(url).split('#')[0]));
  if (!wanted.size) return null;
  const inUse = new Set([...activeReviews.values()].map((review) => review.tabId).filter((id) => id != null));
  for (const tab of await chrome.tabs.query({}).catch(() => [])) {
    if (inUse.has(tab.id) || !wanted.has(String(tab.url || tab.pendingUrl || '').split('#')[0])) continue;
    if (await tabOwnership.ownerOf(tab.id, tab.windowId).catch(() => null) !== 'apply') continue;
    return tab;
  }
  return null;
}

/** A fresh chat in Apply's ChatGPT tab (its Project URL loaded again), ready for the next job. */
async function startNewChatGptChat(chatTabId, chatGptUrl) {
  // The page now showing is marked, so the readiness check never takes it for the new one (2026-11-29:
  // instead of a fixed 1.5 s wait), then ready as soon as the new chat's message box shows.
  await pageScript({ target: { tabId: chatTabId }, func: () => { globalThis.__qtsOldChatPage = true; } }).catch(() => {});
  await chrome.tabs.update(chatTabId, { url: chatGptUrl });
  await ensureChatGptReady(chatTabId, { fast: true });
}

/**
 * A new run (Start of Apply or Auto Apply, 2026-11-29): the ChatGPT tab of an earlier run is closed and
 * forgotten, so this run opens ONE fresh tab with its first job and keeps it to the end.
 */
async function freshChatTab() {
  const saved = (await chrome.storage.session.get(APPLY_CHAT_TAB_KEY).catch(() => ({})))[APPLY_CHAT_TAB_KEY];
  await chrome.storage.session.remove(APPLY_CHAT_TAB_KEY).catch(() => {});
  if (Number.isInteger(saved?.id)) await chrome.tabs.remove(saved.id).catch(() => {});
}

/** Apply's ChatGPT tab stays open for the whole run; each job gets one fresh chat from its Project URL. */
async function applyChatTab(attemptId = null, onTab = () => {}) {
  const stored = await chrome.storage.session.get(APPLY_CHAT_TAB_KEY);
  const saved = stored[APPLY_CHAT_TAB_KEY];
  // The same job's chat (opened in advance, or its earlier round) is kept whatever the uses count
  // (2026-11-29: a chat prepared as the 10th use was thrown away by that job's own Ask AI).
  if (saved && Number.isInteger(saved.id) && attemptId != null && saved.attemptId === attemptId && await getTab(saved.id)) {
    await onTab(saved.id);
    return saved.id;
  }
  // One ChatGPT tab for the whole run (2026-11-29, the Manager's rule): every job uses it, a new chat
  // each; a new tab only when Start is pressed (freshChatTab) or when this one was closed.
  if (saved && Number.isInteger(saved.id) && await getTab(saved.id)) {
    // onTab: the tab is known before it is made ready (Auto Apply may show it meanwhile).
    await onTab(saved.id);
    const sameJob = attemptId != null && saved.attemptId === attemptId;
    if (!sameJob) {
      const chatGptUrl = saved.chatGptUrl || await getManagerChatGptUrl();
      await startNewChatGptChat(saved.id, chatGptUrl);
      await chrome.storage.session.set({
        [APPLY_CHAT_TAB_KEY]: { id: saved.id, uses: saved.uses + 1, chatGptUrl, ...(attemptId ? { attemptId } : {}) },
      });
    }
    return saved.id;
  }
  if (saved?.id != null) await chrome.tabs.remove(saved.id).catch(() => {});
  const windowId = await applyWindowId();
  const chatGptUrl = await getManagerChatGptUrl();
  const tab = await chrome.tabs.create({ windowId, url: chatGptUrl, active: false, pinned: true });
  await tabOwnership.markTab(tab.id, 'apply');
  // Saved before it is made ready: when ChatGPT does not get ready (a security check, no network), the
  // next round reuses this tab instead of opening one more pinned tab per job (2026-11-29 review).
  await chrome.storage.session.set({
    [APPLY_CHAT_TAB_KEY]: { id: tab.id, uses: 1, chatGptUrl, ...(attemptId ? { attemptId } : {}) },
  });
  await onTab(tab.id);
  await ensureChatGptReady(tab.id, { fast: true });
  return tab.id;
}

/**
 * Auto Apply (2026-11-25): a page is looked at as soon as it is usable (its content read, the browser's
 * "interactive" stage), not after every image, video and tracker has loaded; the finder then keeps
 * looking while the page draws. from: the address before QTS started this navigation, so the page
 * still on screen is never taken for the new one (the new one counts once the tab shows its address).
 * Not for reloads (the old page then has the same address): those wait for the full load.
 */
async function waitForTabUsable(tabId, timeoutMs, { from = '' } = {}) {
  const deadline = Date.now() + timeoutMs;
  const fromUrl = String(from || '').split('#')[0];
  const begun = Date.now();
  for (;;) {
    const tab = await getTab(tabId);
    // A closed page never loads: the wait ends at once.
    if (!tab) return false;
    const url = String(tab.url || '').split('#')[0];
    const moved = !fromUrl || url !== fromUrl;
    // Loaded; or no new page came (the click changed this one, or was refused): looked at after 2 s.
    if (tab.status === 'complete' && (moved || Date.now() - begun > 2000)) return true;
    if (tab.status === 'loading' && moved) {
      const [hit] = await pageScript({
        target: { tabId, frameIds: [0] },
        injectImmediately: true,
        func: () => ({ state: document.readyState, href: location.href, parts: document.body ? document.body.childElementCount : 0 }),
      }).catch(() => []);
      const look = hit?.result;
      const at = String(look?.href || '').split('#')[0];
      if (look && look.state !== 'loading' && /^https?:/i.test(at) && (!fromUrl || at !== fromUrl) && look.parts > 0) return true;
    }
    if (Date.now() >= deadline) return false;
    await sleep(250);
  }
}

/**
 * A form address worked out from the job link shows the application: a form, a sign-in or account
 * page, a human check, or an Apply / Continue button (the finder goes on from there). False for a page
 * that settled with none of these (a "not found" page) or nothing within maxMs.
 */
async function directFormShows(tabId, maxMs = 8000) {
  const started = Date.now();
  for (;;) {
    const page = await inForm(tabId, () => globalThis.__qtsApplyForm.classifyPage()).catch(() => null);
    if (['application_form', 'partial_application_form', 'application_navigation', 'email_first_application', 'authentication_required',
      'registration_required', 'verification_required', 'captcha_required'].includes(page?.type)) return true;
    // A page saying the job is gone ("The page you are looking for doesn't exist", 2026-12-06: Workday waited
    // its full 15 s): no form here; the job page is looked at, where the closed job is ended.
    if (page?.type === 'application_closed') return false;
    const waited = Date.now() - started;
    if (waited >= 3000 && await inForm(tabId, () => globalThis.__qtsApplyForm.pageSettledWithText()).catch(() => false)) {
      // Finished drawing with no form: one last look for a start button (classified as something else).
      const probe = await inForm(tabId, () => globalThis.__qtsApplyForm.clickStart([], { assistant: true, probe: true, apiFlow: true })).catch(() => null);
      return probe?.ok === true;
    }
    if (waited >= maxMs) return false;
    await sleep(300);
  }
}

// ---- Learned form routes (2026-11-25): per site, the ending that turns a job link into its form ----
// When the finder reaches the form at the job's own address plus a fixed ending ("/apply",
// "/applications/new"), that ending is kept for the site (30 days, this Chrome); the next job there opens
// its form directly, with the job page as the fallback (a route that fails is forgotten).
const FORM_ROUTES_KEY = 'qtsLearnedFormRoutes';
const FORM_ROUTE_DAYS = 30;
async function readFormRoutes() {
  const stored = (await chrome.storage.local.get(FORM_ROUTES_KEY).catch(() => ({})))[FORM_ROUTES_KEY];
  return stored && typeof stored === 'object' ? stored : {};
}
async function learnedRecipe(recipe, jobUrl) {
  if (!recipe || recipe.unsupported || recipe.direct || recipe.site !== 'other') return recipe;
  let url;
  try { url = new URL(jobUrl); } catch { return recipe; }
  const route = (await readFormRoutes())[url.host];
  if (!route?.suffix || !(route.at > Date.now() - FORM_ROUTE_DAYS * 24 * 3600 * 1000)) return recipe;
  const path = url.pathname.replace(/\/+$/, '');
  if (!path || path.endsWith(route.suffix)) return recipe;
  return { ...recipe, formUrl: `${url.origin}${path}${route.suffix}${url.search}`, jobUrl: url.href, direct: true, learned: true };
}
async function rememberFormRoute(jobUrl, formUrl) {
  let job;
  let form;
  try { job = new URL(jobUrl); form = new URL(formUrl); } catch { return; }
  if (job.host !== form.host) return;
  const base = job.pathname.replace(/\/+$/, '');
  const formPath = form.pathname.replace(/\/+$/, '');
  if (!base || !formPath.startsWith(`${base}/`)) return;
  const suffix = formPath.slice(base.length);
  // A fixed ending only, never another job's or person's id.
  if (suffix.length > 40 || /\d{3,}|[0-9a-f]{8}-[0-9a-f]{4}/i.test(suffix)) return;
  const routes = await readFormRoutes();
  routes[job.host] = { suffix, at: Date.now() };
  const keep = Object.entries(routes).sort((a, b) => b[1].at - a[1].at).slice(0, 300);
  await chrome.storage.local.set({ [FORM_ROUTES_KEY]: Object.fromEntries(keep) }).catch(() => {});
  diag('form-route-learned', { host: job.host, suffix });
}
// (2026-12-04, the Manager: "recognize the sites already read, click directly quickly") Each site's way from a
// job page to its form: the start buttons clicked in order, saved when the form is reached. On that site's next
// job each saved button is clicked as soon as it shows (no waiting for the page to settle); a site that changed
// falls back to the usual search and its new way is saved. Kept in this Chrome: 300 sites, 60 days.
const SITE_ROUTES_KEY = 'qtsSiteRoutesV1';
const SITE_ROUTE_DAYS = 60;
async function readSiteRoute(host) {
  if (!host) return null;
  const routes = (await chrome.storage.local.get(SITE_ROUTES_KEY).catch(() => ({})))[SITE_ROUTES_KEY] || {};
  const route = routes[host];
  return route?.steps?.length && route.at > Date.now() - SITE_ROUTE_DAYS * 24 * 3600 * 1000 ? route : null;
}
async function saveSiteRoute(host, steps) {
  if (!host || !steps.length || steps.length > 5) return;
  const routes = (await chrome.storage.local.get(SITE_ROUTES_KEY).catch(() => ({})))[SITE_ROUTES_KEY] || {};
  routes[host] = { steps: steps.map((text) => String(text).slice(0, 80)), at: Date.now() };
  const keep = Object.entries(routes).sort((a, b) => b[1].at - a[1].at).slice(0, 300);
  await chrome.storage.local.set({ [SITE_ROUTES_KEY]: Object.fromEntries(keep) }).catch(() => {});
  diag('site-route-saved', { host, steps: routes[host].steps });
}

async function forgetFormRoute(jobUrl) {
  let url;
  try { url = new URL(jobUrl); } catch { return; }
  const routes = await readFormRoutes();
  if (!routes[url.host]) return;
  delete routes[url.host];
  await chrome.storage.local.set({ [FORM_ROUTES_KEY]: routes }).catch(() => {});
}

async function waitForTabComplete(tabId, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const tab = await getTab(tabId);
    // A closed page never loads: the wait ends at once.
    if (!tab) return false;
    if (tab.status === 'complete') return true;
    await sleep(300);
  }
  return false;
}

// The form engine is sent to a page once: each tab's document that already has it (its id). An ask
// goes only to that same document; a new page (a load, a reload) has another id, so Chrome refuses
// the ask there and the engine is sent first. (Counted for speed checks: asks and engine sends.)
const formEngineDocuments = new Map();
const pageTrips = { asks: 0, engineSends: 0 };
globalThis.__qtsPageTrips = pageTrips;
chrome.tabs.onRemoved.addListener((tabId) => { formEngineDocuments.delete(tabId); });
chrome.webNavigation?.onCommitted?.addListener(({ tabId, frameId }) => { if (frameId === 0) formEngineDocuments.delete(tabId); });
const DOCUMENT_GONE = /no document|document with id|document .*(not found|no longer)|frame .*(removed|not found)|no frame|invalid document/i;

/**
 * A page read tried once more, 0.8 s later, when it fails (2026-12-01): a page between two addresses (the
 * site's own step change, a reload) made such a read throw, and the whole application stopped. Still
 * failing: the fallback.
 */
async function inFormOnceMore(tabId, func, args = [], fallback = null) {
  try {
    return await inForm(tabId, func, args);
  } catch {
    await sleep(800);
    try {
      return await inForm(tabId, func, args);
    } catch {
      return fallback;
    }
  }
}

/**
 * chrome.scripting.executeScript with a time limit (2026-12-09): a page that never answers (frozen,
 * blocked by a dialog, stuck mid-load) rejects after 90 s instead of holding the application forever.
 */
function pageScript(injection, limitMs = 90 * 1000) {
  let timer = null;
  return Promise.race([
    chrome.scripting.executeScript(injection),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('The page did not answer QTS for 90 seconds.')), limitMs); }),
  ]).finally(() => clearTimeout(timer));
}

// (2026-12-09, "sometimes autofilling stopped") A page that never answers (a frozen or blocked tab, a
// dialog, a page stuck mid-load) used to hold the application forever with no message. Every ask now
// gives up after this long: the step fails like any other page error (tried once more where it is),
// and the engine is sent to the page again on the next ask. The longest normal ask is a few seconds.
const PAGE_ASK_TIMEOUT_MS = 90 * 1000;
async function inForm(tabId, func, args = []) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      formEngineDocuments.delete(tabId);
      reject(new Error('The page did not answer QTS for 90 seconds.'));
    }, PAGE_ASK_TIMEOUT_MS);
  });
  try {
    return await Promise.race([inFormNow(tabId, func, args), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function inFormNow(tabId, func, args = []) {
  const known = formEngineDocuments.get(tabId);
  if (known) {
    try {
      pageTrips.asks += 1;
      const [result] = await pageScript({ target: { tabId, documentIds: [known] }, func, args });
      return result?.result;
    } catch (error) {
      // Only a page that is no longer that document is asked again (with the engine sent first);
      // anything else the ask itself did is passed on as it is.
      if (!DOCUMENT_GONE.test(String(error?.message || error))) throw error;
      formEngineDocuments.delete(tabId);
    }
  }
  pageTrips.engineSends += 1;
  const [sent] = await pageScript({ target: { tabId, frameIds: [0] }, files: ['content/apply-form.js'] });
  pageTrips.asks += 1;
  const [result] = await pageScript({ target: { tabId, frameIds: [0] }, func, args });
  if (sent?.documentId && result?.documentId === sent.documentId) formEngineDocuments.set(tabId, sent.documentId);
  return result?.result;
}

/**
 * QTS's own click on the site's Next, and the wait after it (2026-11-29: was a fixed 2.5 s after every
 * click): goes on as soon as the page shows it moved (another address, other boxes or error marks) and
 * has been still for a moment. A page that shows no move waits the 2.5 s as before. The next step's own
 * read still waits for that step to finish drawing (stepReady), so nothing is read half-drawn.
 */
async function clickNextAndWait(tabId, maxMs = 2500) {
  const look = async () => {
    const url = (await getTab(tabId))?.url || '';
    const key = await inForm(tabId, () => globalThis.__qtsApplyForm.stepGlance?.()?.key ?? null).catch(() => null);
    return key === null ? null : `${url}#${key}`;
  };
  const before = await look();
  await inForm(tabId, () => globalThis.__qtsApplyForm.clickButton('next'));
  const started = Date.now();
  while (Date.now() - started < maxMs) {
    await sleep(200);
    const now = await look();
    if (before !== null && now !== null && now !== before) {
      await inForm(tabId, () => globalThis.__qtsApplyForm.settled({ quietMs: 400, maxMs: 2000 })).catch(() => false);
      return true;
    }
  }
  return false;
}

/** The form's fields once the page has built them (Ashby fetches its form after loading). */
async function waitForFormFields(tabId, { minFields = 3, pollMs = 1000, steadyPolls = 1 } = {}) {
  const deadline = Date.now() + APPLY_FORM_WAIT_MS;
  let previous = -1;
  let steady = 0;
  while (Date.now() < deadline) {
    const fields = await inForm(tabId, () => globalThis.__qtsApplyForm.scanForm()).catch(() => null);
    const visible = (fields || []).filter((field) => !field.hidden && !field.disabled);
    const page = await inForm(tabId, (current) => globalThis.__qtsApplyForm.classifyPage(current), [fields || []]).catch(() => null);
    if (['email_first_application', 'authentication_required', 'registration_required', 'verification_required', 'captcha_required'].includes(page?.type)) return fields || [];
    // Two scans in a row with the same number of fields: the form is built. A later step (the form
    // already open) may hold a single question, such as a consent box before Submit; so may the first
    // step of a multi-step form whose later steps are already in the page (name and email only).
    const needed = page?.multiStep ? 1 : minFields;
    steady = visible.length === previous ? steady + 1 : 0;
    if (visible.length >= needed && steady >= steadyPolls) return fields;
    previous = visible.length;
    await sleep(pollMs);
  }
  throw await pageStop(tabId, 'The application form did not appear on the page.');
}

/** An application form is showing: an email field next to a name field or an upload. */
async function applicationFormShown(tabId) {
  const fields = await inForm(tabId, () => globalThis.__qtsApplyForm.scanForm()).catch(() => null);
  const page = await inForm(tabId, (current) => globalThis.__qtsApplyForm.classifyPage(current), [fields || []]).catch(() => null);
  return ['application_form', 'partial_application_form'].includes(page?.type);
}

/**
 * Auto Apply: the account page's details: its email option opened when the form is behind one
 * ("Sign in with email"; never Google, Apple, LinkedIn or another social sign-in), the candidate's
 * email, the saved site password (and name on a registration), and its agreements ticked (one the
 * site ignores a simulated click on gets a real one). { ok, reason, pageType, agreed, notTicked }.
 */
async function fillAccountDetails(tabId, application) {
  const values = {
    email: application.candidate.email,
    firstName: application.candidate.firstName,
    lastName: application.candidate.lastName,
    password: application.siteAccountPassword,
  };
  const fill = () => inForm(tabId, (given) => globalThis.__qtsApplyForm.fillAccountForm(given), [values]).catch(() => null);
  let account = await fill();
  // Boxes that empty themselves when set (ADP's "Email or Mobile Number", 2026-12-08): typed with Chrome's own keyboard,
  // then the page filled again (those boxes now hold their values and are left as they are).
  if (!account?.ok && account?.typeReal?.length) {
    const fullName = [values.firstName, values.lastName].filter(Boolean).join(' ');
    for (const { id, detail } of account.typeReal) {
      const value = detail === 'fullName' ? fullName : values[detail];
      if (value) await realTypeBox(tabId, id, value).catch(() => null);
    }
    await releaseDebugger(tabId).catch(() => {});
    account = await fill();
    diag('account-real-typed', { boxes: account?.typeReal?.length ?? 0, ok: Boolean(account?.ok) });
  }
  if (!account?.ok) {
    let opened = await inForm(tabId, () => globalThis.__qtsApplyForm.clickEmailSignIn()).catch(() => null);
    // A sign-in box still drawing (Workday shows loading dots ~13 s before "Sign in with email", 2026-12-01):
    // its email way or its email box is waited for, at most 20 s.
    for (let waited = 0; waited < 20000 && !opened?.ok && !account?.ok && /no recognized email/i.test(account?.reason || ''); waited += 1000) {
      await sleep(1000);
      account = await fill();
      if (!account?.ok) opened = await inForm(tabId, () => globalThis.__qtsApplyForm.clickEmailSignIn()).catch(() => null);
    }
    if (opened?.ok && !account?.ok) {
      // The email form appears on the same page, or after a short load.
      for (let waited = 0; waited < 10000; waited += 500) {
        await sleep(500);
        account = await fill();
        if (account?.ok) break;
      }
    }
    // (For the development log: the boxes the page had when none was taken for the email, names only, never values.)
    if (!account?.ok && /no recognized email/i.test(account?.reason || '')) {
      const boxes = await inForm(tabId, () => globalThis.__qtsApplyForm.pageInputs().filter((input) => input.type !== 'hidden').slice(0, 12)
        .map((input) => `${input.type}:${String(input.name || input.id || '').slice(0, 30)}:${input.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) ? 'seen' : 'hidden'}`)).catch(() => []);
      diag('account-no-email', { boxes, type: (await inForm(tabId, () => globalThis.__qtsApplyForm.classifyPage()).catch(() => null))?.reason || '' });
    }
  }
  let agreed = account?.agreed || [];
  let notTicked = [];
  if (account?.ok && account.agreeLeft?.length) {
    for (const box of account.agreeLeft) if (Number.isFinite(box.x)) await realClick(tabId, box).catch(() => {});
    await sleep(300);
    const again = await inForm(tabId, () => globalThis.__qtsApplyForm.tickAccountAgreements()).catch(() => null);
    agreed = [...agreed, ...account.agreeLeft.map((box) => box.label).filter((label) => !(again?.left || []).some((left) => left.label === label))];
    notTicked = (again?.left || []).map((box) => box.label);
    await releaseDebugger(tabId).catch(() => {});
  }
  return { ok: Boolean(account?.ok), reason: account?.reason || 'QTS could not fill this account page.', pageType: account?.pageType || null, agreed, notTicked, emailFirst: Boolean(account?.emailFirst) };
}

// What a site says after Create account or Sign in.
// (Never a page's own words such as "Already have an account? Sign in" or the label "Verify New
// Password": only what says the account exists, or asks for a code or a link.)
const ACCOUNT_EXISTS = /already (exists|registered|in use|taken)|account (already )?exists|e-?mail (address )?(is )?already (registered|in use|taken|exists|used)|an account with (this|that|the) e-?mail|user already exists/i;
const ACCOUNT_VERIFY = /verify your (e-?mail|account|identity|address)|verification (code|link|e-?mail)|confirm your (e-?mail|account|address)|check your (e-?mail|inbox)|we('ve| have)? (just )?sent (you )?(a |an |the )?(code|link|e-?mail|verification)|enter (the )?(\d+[- ]digit )?(code|verification)|one[- ]time (code|password|passcode)|activation (link|code|e-?mail)|activate your account/i;
const ACCOUNT_REFUSED = /incorrect|invalid (e-?mail|password|credentials|username|login)|wrong (e-?mail|password)|(password|e-?mail|credentials).{0,30}(doesn't|does not|did not|don't|do not) match|not recogni[sz]ed|(account|user) (is )?(locked|disabled|blocked)|too many (attempts|tries|requests)|try again later|password (must|should|needs)|not (strong|long) enough/i;
/** The line of the page that says it (its alert first), for the panel. */
function accountSaid(seen, pattern) {
  const line = [...(seen?.alerts || []), ...String(seen?.text || '').split(/(?<=[.!?])\s+|\n/)].find((text) => pattern.test(text));
  return line ? String(line).trim().slice(0, 240) : '';
}

/** Waits (up to 20 s) until the page moves on after an account action: another address, another kind of page, or a message. */
async function waitForAccountChange(tabId, before) {
  for (let waited = 0; waited < 20000; waited += 500) {
    await sleep(500);
    const tab = await getTab(tabId);
    if (!tab) return null;
    if (tab.status !== 'complete') continue;
    const look = await inForm(tabId, () => globalThis.__qtsApplyForm.accountLook()).catch(() => null);
    const page = look ? { type: look.type } : null;
    const seen = look;
    if ((tab.url || '') !== before.url || page?.type !== before.type) return { page, seen };
    if (seen && JSON.stringify(seen.alerts) !== JSON.stringify(before.alerts || [])) return { page, seen };
  }
  return { page: await inForm(tabId, () => globalThis.__qtsApplyForm.classifyPage()).catch(() => null), seen: await inForm(tabId, () => globalThis.__qtsApplyForm.accountMessage()).catch(() => null) };
}

/**
 * An emailed verification (code or link) done from the Manager's verification mailbox. The mail is looked for
 * from the account's creation in this application (the site sent it then); an account made before, or nothing
 * found: the page's "Resend ... verification" is clicked once per site and the mail looked for from that click
 * (2026-12-06, Workday: "Verify your account before you sign in or request a verification email.").
 */
async function verifyByMail(tabId, application, tries) {
  const mail = self.__qtsVerificationMail;
  // (Off: no "Resend" either, the Manager does the whole verification, 2026-12-06.)
  if (!mail?.complete || mail.enabled === false) return false;
  const resend = async () => {
    if (tries.resentAt) return false;
    const sent = await inForm(tabId, () => globalThis.__qtsApplyForm.clickResendVerification()).catch(() => null);
    if (!sent?.ok) return false;
    tries.resentAt = Date.now();
    diag('verification-resend', { text: String(sent.text || '').slice(0, 60) });
    await sleep(1500);
    return true;
  };
  // Before any resend (which may end the older link): an activation link already in the mailbox counts too, up to a
  // day back (an account made in an earlier application, 2026-12-06: its 13:30 link was never looked at). With a
  // resend way and no account made now, that is one quick look, then a fresh mail is asked for.
  const canResend = !tries.resentAt && Boolean((await inForm(tabId, () => globalThis.__qtsApplyForm.clickResendVerification({ dryRun: true })).catch(() => null))?.ok);
  if (!tries.resentAt) {
    const options = { ...(tries.createdAt ? { since: tries.createdAt } : {}), linkSince: Date.now() - 24 * 60 * 60_000, ...(!tries.createdAt && canResend ? { checks: 1 } : {}) };
    if (await mail.complete(tabId, application, options)) return true;
  }
  if (canResend && await resend()) return mail.complete(tabId, application, { since: tries.resentAt });
  return false;
}

/**
 * Auto Apply on an account page: Create account first (the candidate may never have signed up here),
 * then signs in the natural way. "Sign up", "Register" and "Create account" are one step; "Sign in",
 * "Log in" and "Login" are the other. QTS types the candidate's email and the saved password, ticks
 * the agreements, and clicks the page's own button. An account that already exists: Sign in instead.
 * At most one Create account and one Sign in per site in an application; a password is never tried
 * again. A verification code or link, a human check, a refusal, or anything QTS does not know is the
 * Manager's: { manager: message }. { reached: true } once the page is past the account step.
 */
async function autoAccountSteps(tabId, application) {
  const sessions = self.__qtsSiteSessions;
  const site = sessions.siteOf(sessions.hostOf((await getTab(tabId))?.url || ''));
  application.accountTries ||= new Map();
  const tries = application.accountTries.get(site) || { created: false, exists: false, signedIn: false, openedCreate: false };
  application.accountTries.set(site, tries);
  const verifyMessage = (said) => `${said ? `The site says: "${said}". ` : ''}Do the verification yourself (the code or the link sent to ${application.candidate.email || 'the candidate\'s email'}). QTS goes on to the form when the page moves on.`;
  const yourself = (text) => `${text} Finish this account step yourself with ${application.candidate.email || 'this candidate\'s email'} (never another candidate's account); QTS goes on to the form when the page moves on.`;
  // After QTS's Sign in, before saying it did not go through: up to 15 s for the form or the site's message, once
  // per site (2026-12-06, Palo Alto and Cloudera: Workday's apply page showed its Create Account box a few seconds
  // before the form, and QTS had already given the step to the Manager).
  const settled = async () => {
    if (!tries.signedIn || tries.settled) return false;
    tries.settled = true;
    for (let waited = 0; waited < 15000; waited += 1000) {
      await sleep(1000);
      const look = await inForm(tabId, () => globalThis.__qtsApplyForm.accountLook()).catch(() => null);
      if (['application_form', 'partial_application_form', 'application_navigation'].includes(look?.type) || (look?.alerts || []).length) {
        diag('account-settled', { type: look.type, waited: waited + 1000, alerts: (look.alerts || []).length });
        return true;
      }
    }
    return false;
  };
  // (12 rounds, 2026-12-07: was 8; Workday's open sign-up, create, sign in, and a page drawn blank once used them up.)
  for (let round = 0; round < 12; round += 1) {
    // (A product tour over the sign-in, Pendo on ADP 2026-12-08: closed first, else its boxes read as hidden.)
    if (await inForm(tabId, () => globalThis.__qtsApplyForm.closeProductTour?.() ?? false).catch(() => false)) await sleep(600);
    // (And a privacy notice over it to agree to, ADP's "Consent & Continue" 2026-12-08: agreed, as the account page's
    // other agreements are.)
    const consented = await inForm(tabId, () => globalThis.__qtsApplyForm.acceptPrivacyNotice?.() || '').catch(() => '');
    if (consented) { diag('privacy-notice', { clicked: consented }); await sleep(800); }
    const page = await inForm(tabId, () => globalThis.__qtsApplyForm.classifyPage()).catch(() => null);
    const type = page?.type || '';
    if (['application_form', 'partial_application_form', 'application_navigation'].includes(type)) return { reached: true };
    // A human check that clears by itself (MDLZ's Workday right after Create Account, 2026-12-06: the Manager was
    // called, then the page moved on alone): up to 10 s, once per site, before it is the Manager's.
    if (type === 'captcha_required' && !tries.captchaWaited) {
      tries.captchaWaited = true;
      for (let waited = 0; waited < 10000; waited += 1000) {
        await sleep(1000);
        const look = await inForm(tabId, () => globalThis.__qtsApplyForm.classifyPage()).catch(() => null);
        if (look?.type && look.type !== 'captcha_required') {
          diag('captcha-cleared', { waited: waited + 1000, type: look.type });
          break;
        }
      }
      continue;
    }
    // A way without an account (also on a Sign in or Create account page) always comes first.
    if (!tries.guestTexts) tries.guestTexts = [];
    const guestBefore = { url: (await getTab(tabId))?.url || '', type, alerts: [] };
    const guestClick = noteTabClick(tabId, 'start');
    // (A sign-in window with its own password box is this step's form: filled, never closed, 2026-12-06.)
    const guest = await inForm(tabId, (skip) => globalThis.__qtsApplyForm.clickGuestWay(skip, { keepAccountWindows: true }), [tries.guestTexts]).catch(() => null);
    if (!guest?.ok) forgetTabClick(tabId, guestClick);
    if (guest?.ok) {
      tries.guestTexts.push(guest.text);
      diag('guest-way', { text: String(guest.text || '').slice(0, 60), from: 'account page' });
      await waitForAccountChange(tabId, guestBefore);
      continue;
    }
    let seen = await inForm(tabId, () => globalThis.__qtsApplyForm.accountMessage()).catch(() => null);
    // The site's answer to a Create account / Sign in click can come a few seconds after the page changed
    // (2026-12-06, Workday: "Verify your account before you sign in or request a verification email." ~3 s after
    // its sign-in page drew; QTS had already said "Creating the account did not go through"). Once per click.
    const clicks = Number(tries.created) + Number(tries.signedIn) + (tries.verifiedLinks || 0);
    if (clicks > (tries.awaitedClicks || 0) && !(seen?.alerts || []).length) {
      tries.awaitedClicks = clicks;
      for (let waited = 0; waited < 4000 && !(seen?.alerts || []).length; waited += 500) {
        await sleep(500);
        const look = await inForm(tabId, () => globalThis.__qtsApplyForm.accountLook()).catch(() => null);
        if (['application_form', 'partial_application_form', 'application_navigation'].includes(look?.type)) return { reached: true };
        if (look) seen = look;
      }
    }
    // The site's refusal, kept for the panel (its alert can be gone when QTS looks again).
    const refusedAlert = (seen?.alerts || []).find((text) => ACCOUNT_REFUSED.test(text));
    if (refusedAlert) tries.said = String(refusedAlert).trim().slice(0, 240);
    if (['verification_required', 'captcha_required'].includes(type)) {
      // A code or a link sent by email: read from the Manager's verification mailbox when there is one
      // (only where that feature is in the extension).
      if (type === 'verification_required' && await verifyByMail(tabId, application, tries)) continue;
      return { manager: type === 'captcha_required' ? yourself('The site shows a human check (CAPTCHA).') : verifyMessage(accountSaid(seen, ACCOUNT_VERIFY)) };
    }
    if (ACCOUNT_VERIFY.test([...(seen?.alerts || []), seen?.text || ''].join(' ')) && (tries.created || tries.signedIn)) {
      if (await verifyByMail(tabId, application, tries)) {
        // Verified by the emailed link: the sign-in that was refused for it is tried once more (once per site).
        if (!tries.verifiedLinks) { tries.verifiedLinks = 1; tries.signedIn = false; }
        continue;
      }
      return { manager: verifyMessage(accountSaid(seen, ACCOUNT_VERIFY)) };
    }
    let kind = type === 'registration_required' ? 'create' : ['authentication_required', 'email_first_application'].includes(type) ? 'sign_in' : '';
    // (Never on a Google, Microsoft, LinkedIn or Okta sign-in, 2026-12-01: nothing typed, the Manager's.)
    const sso = ssoSignInPage((await getTab(tabId))?.url || '');
    if (sso) return { manager: `This is a ${sso} sign-in (the company's own login). QTS never signs in there: apply by hand.` };
    if (!kind) {
      // Only "Sign in with email" beside the social ones: opened, then looked at again. (2026-11-29: each
      // option once per site, as the guest ways: a page that still shows it after the click is not
      // clicked round after round.)
      if (!tries.emailTexts) tries.emailTexts = [];
      const opened = await inForm(tabId, (skip) => globalThis.__qtsApplyForm.clickEmailSignIn(skip), [tries.emailTexts]).catch(() => null);
      if (opened?.ok) { tries.emailTexts.push(opened.text); await sleep(1500); continue; }
      // A sign-in or sign-up box still drawing (Workday's loading dots, 2026-12-07): up to 15 s, once per site, until
      // the page says what it is; never the Manager's for that alone.
      if (!tries.waitedDrawing) {
        tries.waitedDrawing = true;
        for (let waited = 0; waited < 15000; waited += 1000) {
          await sleep(1000);
          const look = await inForm(tabId, () => globalThis.__qtsApplyForm.classifyPage()).catch(() => null);
          if (look?.type && look.type !== type) break;
        }
        continue;
      }
      return { reached: true };
    }
    // A sign-in page whose Create account shows only behind its email way (Workday: "Sign in with email",
    // then "Create Account", 2026-12-01): the email way opened first and the page looked at again, so the
    // account is created before any sign-in. A box still drawing (loading dots) is waited for, at most 20 s.
    if (kind === 'sign_in' && !tries.created && !tries.exists && !tries.openedCreate && !tries.emailFirst
      && !(await inForm(tabId, () => globalThis.__qtsApplyForm.hasAccountSwitch('create')).catch(() => false))) {
      tries.emailFirst = true;
      if (!tries.emailTexts) tries.emailTexts = [];
      const boxesShown = () => inForm(tabId, () => globalThis.__qtsApplyForm.pageInputs().some((input) => input.type !== 'hidden' && input.checkVisibility?.())).catch(() => true);
      let opened = null;
      for (let waited = 0; waited < 20000; waited += 1000) {
        opened = await inForm(tabId, (skip) => globalThis.__qtsApplyForm.clickEmailSignIn(skip), [tries.emailTexts]).catch(() => null);
        if (opened?.ok || await boxesShown()) break;
        await sleep(1000);
      }
      if (opened?.ok) { tries.emailTexts.push(opened.text); await sleep(1500); continue; }
    }
    // Create account first: a sign-in page that offers it, while this site has not had one made.
    if (kind === 'sign_in' && !tries.created && !tries.exists && !tries.openedCreate
      && await inForm(tabId, () => globalThis.__qtsApplyForm.hasAccountSwitch('create')).catch(() => false)) {
      tries.openedCreate = true;
      const before = { url: (await getTab(tabId))?.url || '', type, alerts: seen?.alerts || [] };
      noteTabClick(tabId, 'start');
      await inForm(tabId, () => globalThis.__qtsApplyForm.clickAccountSwitch('create')).catch(() => null);
      await waitForAccountChange(tabId, before);
      continue;
    }
    // Made already (or it exists): Sign in instead, from the page's own Sign in / Log in.
    if (kind === 'create' && (tries.created || tries.exists)) {
      // (Once per site, 2026-12-07: a sign-in page still read as a sign-up had its "Sign In" clicked round after round.)
      if (!tries.signedIn && !tries.openedSignIn && await inForm(tabId, () => globalThis.__qtsApplyForm.hasAccountSwitch('sign_in')).catch(() => false)) {
        tries.openedSignIn = true;
        const before = { url: (await getTab(tabId))?.url || '', type, alerts: seen?.alerts || [] };
        noteTabClick(tabId, 'start');
        await inForm(tabId, () => globalThis.__qtsApplyForm.clickAccountSwitch('sign_in')).catch(() => null);
        await waitForAccountChange(tabId, before);
        continue;
      }
    }
    // Already on the sign-in page, read as a sign-up (2026-12-06, Cloudera: Workday's sign-in page also says "Create
    // Account", and no "Sign in" switch was left to click): its own Sign In button is used.
    if (kind === 'create' && (tries.created || tries.exists) && !tries.signedIn
      && (await inForm(tabId, () => globalThis.__qtsApplyForm.clickAccountAction('authentication_required', { dryRun: true })).catch(() => null))?.ok) {
      kind = 'sign_in';
    }
    if (kind === 'create' && (tries.created || tries.exists)) {
      if (await settled()) continue;
      const said = accountSaid(seen, ACCOUNT_REFUSED) || accountSaid(seen, ACCOUNT_EXISTS) || tries.said || '';
      // (QTS signed in and the site said no, its sign-in box read as a Create Account page, NVIDIA 2026-12-06.)
      if (tries.signedIn) return { manager: yourself(said ? `Signing in did not go through. The site says: "${said}". QTS does not try the password again.` : 'Signing in did not go through, and QTS does not try the password again.') };
      return { manager: yourself(said ? `The site says: "${said}".` : 'Creating the account did not go through.') };
    }
    if (kind === 'sign_in' && tries.signedIn) {
      if (!(seen?.alerts || []).length && await settled()) continue;
      const said = accountSaid(seen, ACCOUNT_REFUSED) || tries.said || '';
      // (The account exists with another password: its reset is a link sent by email, the Manager's part, 2026-12-07.)
      return { manager: yourself(`${said ? `Signing in did not go through. The site says: "${said}".` : 'Signing in did not go through.'} QTS does not try the password again. If the password is wrong, use the site's "Forgot password" and the link sent to ${application.candidate.email || 'the candidate\'s email'}, and set the saved QTS password.`) };
    }
    // A sign-in or sign-up page drawn without its boxes (2026-12-06, Workday after Create Account on an account that
    // exists: argenx, i2 Group, Cloudera, Quickbase showed only the header and footer; the same address opened again
    // draws them in 4 s): up to 8 s, then its email way once, then opened again once.
    // (Inside the page's own frames too: iCIMS draws its sign-in in a frame of the same site, 2026-12-08.)
    const boxesNow = () => inForm(tabId, () => globalThis.__qtsApplyForm.pageInputs().some((input) => !['hidden', 'checkbox', 'radio', 'submit', 'button'].includes(input.type)
      && input.checkVisibility?.() && !/beecatcher/i.test(input.getAttribute('data-automation-id') || ''))).catch(() => true);
    if (!(await boxesNow())) {
      // Its email way, when the page shows one, at once: its boxes come only after it (Palo Alto's Workday
      // 2026-12-06 waited 8 s for boxes first, every time after Create Account).
      if (!tries.emailTexts) tries.emailTexts = [];
      const emailWay = await inForm(tabId, (skip) => globalThis.__qtsApplyForm.clickEmailSignIn(skip), [tries.emailTexts]).catch(() => null);
      if (emailWay?.ok) { tries.emailTexts.push(emailWay.text); await sleep(1500); continue; }
      let shown = false;
      const blankFrom = Date.now();
      for (let waited = 0; waited < 8000 && !shown; waited += 1000) { await sleep(1000); shown = await boxesNow(); }
      diag('account-blank', { kind, shown, waited: Date.now() - blankFrom });
      if (!shown) {
        if (!tries.emailTexts) tries.emailTexts = [];
        const opened = await inForm(tabId, (skip) => globalThis.__qtsApplyForm.clickEmailSignIn(skip), [tries.emailTexts]).catch(() => null);
        if (opened?.ok) { tries.emailTexts.push(opened.text); await sleep(1500); continue; }
        if (!tries.reopenedBlank) {
          tries.reopenedBlank = true;
          diag('account-blank-reload', { kind });
          await chrome.tabs.reload(tabId).catch(() => {});
          await waitForTabUsable(tabId, 20 * 1000).catch(() => {});
          // Until its boxes (or a form) are drawn, at most 15 s: a page still drawing was read as "no account
          // step" and taken for the form (MDLZ 2026-12-06: 88 s lost before it was looked at again).
          for (let waited = 0; waited < 15000; waited += 1000) {
            await sleep(1000);
            if (await boxesNow()) break;
            const look = await inForm(tabId, () => globalThis.__qtsApplyForm.classifyPage()).catch(() => null);
            if (['application_form', 'partial_application_form', 'application_navigation', 'captcha_required'].includes(look?.type)) break;
          }
          continue;
        }
        // Still no boxes after opening it again: the site's own words when it shows an error (Relativity's Workday
        // 2026-12-06: "Something went wrong. Please refresh the page and then try again.", also with its data
        // cleared), not "no recognized email field".
        const broken = await inForm(tabId, () => {
          const text = String(document.body?.innerText || '');
          const match = text.match(/[^\n]*\b(something went wrong|please refresh the page|try again later|temporarily unavailable|an error (has )?occurred)\b[^\n]*(\n[^\n]{0,80})?/i);
          return match ? match[0].replace(/\s+/g, ' ').trim().slice(0, 160) : '';
        }).catch(() => '');
        if (broken) return { manager: yourself(`The site's ${kind === 'create' ? 'sign-up' : 'sign-in'} did not load; it says: "${broken}". Try again later, or open it yourself.`) };
      }
    }
    const filled = await fillAccountDetails(tabId, application);
    diag('account-step', { kind, ok: filled.ok, agreed: filled.agreed.length, notTicked: filled.notTicked.length });
    if (!filled.ok) return { manager: yourself(filled.reason) };
    // Its email typed and Next clicked once already, and the page still asks for it (a CAPTCHA behind Next, iCIMS
    // 2026-12-08): the Manager's.
    if (filled.emailFirst && tries.emailEntered) return { manager: yourself('QTS typed the email and clicked Next, but the page did not move on (it may show a security check).') };
    if (filled.notTicked.length) {
      return { manager: yourself(`QTS typed the details, but the site did not take its tick on ${filled.notTicked.map((label) => `"${label}"`).join(', ')}: tick it, then click ${kind === 'create' ? 'Create account' : 'Sign in'}.`) };
    }
    const before = { url: (await getTab(tabId))?.url || '', type, alerts: seen?.alerts || [] };
    noteTabClick(tabId, 'start');
    // The step's own kind decides the button when the box's look says the other one (2026-12-06, Workday: its Sign
    // In box also says "Don't have an account yet? Create Account" and was read as a sign-up, so no Create
    // account button was found in it; a sign-up box says "Already have an account? Sign In").
    const looked = filled.pageType || type;
    const actionType = kind === 'sign_in' && looked === 'registration_required' ? 'authentication_required'
      : kind === 'create' && looked === 'authentication_required' ? 'registration_required' : looked;
    const action = await inForm(tabId, (pageType) => globalThis.__qtsApplyForm.clickAccountAction(pageType), [actionType]).catch(() => null);
    if (!action?.ok) {
      diag('account-action', { kind, type: filled.pageType || type, candidates: action?.candidates || [], controls: action?.controls ?? null, ...(action?.greyed ? { greyed: action.greyed } : {}) });
      if (action?.greyed) return { manager: yourself(`QTS typed ${application.candidate.email || 'the email'}, but the site keeps "${String(action.greyed).slice(0, 40)}" greyed out (it may wait for a hidden security check). Click it yourself once it turns on.`) };
      return { manager: `QTS typed ${application.candidate.email || 'the email'} and the saved password${filled.agreed.length ? ` and ticked ${filled.agreed.map((label) => `"${label}"`).join(', ')}` : ''}, but found no single ${kind === 'create' ? 'Create account' : 'Sign in'} button. Click it yourself; QTS goes on to the form when the page moves on.` };
    }
    // (Its email way may be needed once more to sign in after creating, Workday's Sign In pop-up, 2026-12-01.)
    if (kind === 'create') { tries.created = true; tries.createdAt = Date.now(); tries.emailTexts = []; }
    // (Only the email went in: the password, or the sign-up, comes on the next page, signed in from there.)
    else if (filled.emailFirst) tries.emailEntered = true;
    else tries.signedIn = true;
    // Signed up or in by QTS with this candidate's email: this site's account is theirs.
    application.verifiedSites?.add(site);
    const after = await waitForAccountChange(tabId, before);
    if (!after) return { manager: yourself('The page closed.') };
    const words = [...(after.seen?.alerts || []), after.seen?.text || ''].join(' ');
    // (What the site answered, for the development log: the page's kind, its address path and alerts, emails hidden.)
    diag('account-after', { kind, type: after.page?.type || '', path: (() => { try { return new URL(after.seen?.url || '').pathname.slice(0, 80); } catch { return ''; } })(), alerts: (after.seen?.alerts || []).map((text) => String(text).replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '<email>').slice(0, 160)) });
    // A security check after the email's Next, on the same address (iCIMS's hCaptcha, 2026-12-08: drawn ~2 s after the
    // click, so the sign-in page was taken for the form and filled): the Manager's; QTS goes on once the page moves on.
    if (filled.emailFirst) {
      for (let waited = 0; waited < 4000; waited += 500) {
        if (((await getTab(tabId))?.url || '') !== before.url) break;
        const blocked = await inForm(tabId, () => globalThis.__qtsApplyForm.detectBlockers?.() || []).catch(() => []);
        if ((blocked || []).includes('captcha')) return { manager: yourself('QTS typed the email and clicked Next, and the site shows a security check (CAPTCHA): solve it on the page.') };
        await sleep(500);
      }
    }
    if (kind === 'create' && ACCOUNT_EXISTS.test(words)) {
      tries.exists = true;
      continue;
    }
    if (ACCOUNT_VERIFY.test(words) && !['application_form', 'partial_application_form'].includes(after.page?.type)) {
      if (await verifyByMail(tabId, application, tries)) {
        if (kind === 'sign_in' && !tries.verifiedLinks) { tries.verifiedLinks = 1; tries.signedIn = false; }
        continue;
      }
      return { manager: verifyMessage(accountSaid(after.seen, ACCOUNT_VERIFY)) };
    }
    if (ACCOUNT_REFUSED.test((after.seen?.alerts || []).join(' ')) && after.page?.type === type) {
      return { manager: yourself(`The site says: "${accountSaid(after.seen, ACCOUNT_REFUSED)}".${kind === 'sign_in' ? ' QTS does not try the password again.' : ''}`) };
    }
  }
  return { manager: yourself('QTS could not get past the account step.') };
}

/**
 * From a job page to its application form, the way a person gets there: click "Apply" (and a
 * following "Apply manually"), follow a new tab or page, or open an embedded job-site form.
 * onTab hears about a new tab so the caller keeps the right one. Returns the tab with the form.
 */
// Auto Apply: the Manager's Alt+S while QTS looks for the form. The page is the Manager's until
// they press Alt+F (or Fill again): nothing more is clicked, typed or opened there.
// Sites whose application steps Auto Apply moves on by itself (Next / "Save & Continue", never Submit):
// only the ones the Manager named (2026-11-22: Dropbox's own careers site).
const AUTO_NEXT_SITES = /(^|\.)dropbox\.jobs$/i;
const MANAGER_STOPPED_FINDING = 'You stopped QTS (Alt+S): it no longer looks for the form on this page. Alt+F (or Fill again) goes on.';

/**
 * Why a job's link that landed on the company's job list says the job is closed, or ''. Greenhouse sends
 * a closed job to its board with "?error=true"; Lever, Ashby, Workday and others go up from the job's own
 * address to the list's (2026-12-01). Same site only; never the site's home page alone.
 */
function redirectedToJobList(opened, now) {
  try {
    const [from, to] = [new URL(opened), new URL(now)];
    if (from.hostname !== to.hostname) return '';
    if (/^(1|true)$/i.test(to.searchParams.get('error') || '') && !from.searchParams.has('error')) return 'its link opens the job list with an error';
    const [a, b] = [from.pathname.replace(/\/+$/, ''), to.pathname.replace(/\/+$/, '')];
    const JOB_IN_PATH = /\/(jobs?|j|o|postings?|positions?|vacanc(y|ies))\/[^/]+|\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\/\d{5,}/i;
    if (b && a !== b && a.startsWith(`${b}/`) && JOB_IN_PATH.test(a) && !JOB_IN_PATH.test(b)) return 'its link now opens the company’s job list';
    // (Or to the site's own careers list elsewhere on it: Cribl's /job-detail/<id> now opens /careers/, 2026-12-08;
    // its header's product "Log in" was clicked next.)
    if (a !== b && JOB_IN_PATH.test(a) && !JOB_IN_PATH.test(b)
      && /^(\/[a-z]{2}([-_][a-z]{2})?)?\/(careers?|jobs?|job-?search|vacancies|openings|open-positions|positions|join-us|work-with-us)$/i.test(b)) return 'its link now opens the company’s job list';
    return '';
  } catch {
    return '';
  }
}

// Job boards whose own Apply needs no account (the job opens its form in a pop-up or a new tab): never
// signed in on, even when no start is seen (2026-12-01, the Manager: "on justjoin, should not login").
const NO_SIGN_IN_BOARDS = /(^|\.)justjoin\.it$/i;
const siteHost = (address) => { try { return new URL(address).hostname; } catch { return ''; } };

/** The single sign-on a page belongs to (Google, Microsoft, LinkedIn, Okta), or ''. */
function ssoSignInPage(address) {
  try {
    const url = new URL(address);
    if (url.hostname === 'accounts.google.com') return 'Google';
    if (/^login\.(microsoftonline|live|windows)\.(com|net)$/.test(url.hostname)) return 'Microsoft';
    if (/(^|\.)linkedin\.com$/.test(url.hostname) && /^\/(login|checkpoint|uas\/login|oauth)/.test(url.pathname)) return 'LinkedIn';
    if (/\.okta\.com$/.test(url.hostname)) return 'Okta';
    return '';
  } catch {
    return '';
  }
}

/** Greenhouse's embedded form address ("embed/job_app?for=board&token=id") as the job's own page, or ''. */
function greenhouseHostedForm(address) {
  try {
    const url = new URL(address);
    if (!/(^|\.)greenhouse\.io$/.test(url.hostname) || !/\/embed\/job_app\/?$/.test(url.pathname)) return '';
    const [board, token] = [url.searchParams.get('for'), url.searchParams.get('token')];
    return board && /^[\w-]+$/.test(board) && /^\d+$/.test(token || '') ? `https://job-boards.greenhouse.io/${board}/jobs/${token}` : '';
  } catch {
    return '';
  }
}

async function reachApplicationForm(tab, onTab, application, { handleAccountSteps = true, stop = null, managerStop = null } = {}) {
  // Alt+S (managerStop): checked after every wait and before every click, so nothing runs on after it.
  const halt = () => {
    if (managerStop?.()) throw new ApplyStop(MANAGER_STOPPED_FINDING, { skip: false, keepTab: true, pageType: 'manager_stopped' });
  };
  const pause = async (ms) => { await sleep(ms); halt(); };
  // Auto Apply with APIs: a way on without an account (Apply, Continue, Apply as guest) comes first,
  // even beside Sign in or Register. Signing in happens only when nothing else leads on.
  const guestFirst = application.apiFlow === true;
  const seeksGuestWay = !handleAccountSteps || guestFirst;
  const tick = guestFirst ? 300 : 1000;
  // A site error page ("Something went wrong…") is opened again once per application.
  let siteErrorReloaded = false;
  // Auto Apply: a page is looked at once usable (waitForTabUsable); Normal Apply waits for the full load.
  const waitReady = (id, ms, from = '') => (guestFirst ? waitForTabUsable(id, ms, { from }) : waitForTabComplete(id, ms));
  const clicked = [];
  // What was clicked, by page (2026-11-29): an "Apply now" clicked on the company's page is still the
  // way on from the job site's own page that says "Apply now" too; only on the same page is it not
  // clicked again. (clicked keeps the whole list, for the report.)
  const clickedOn = new Map();
  const pageKey = (url) => {
    const [base, hash = ''] = String(url || '').split('#');
    return /^[!/]/.test(hash) ? `${base}#${hash}` : base;
  };
  const clickedHere = async () => clickedOn.get(pageKey((await getTab(tab.id))?.url)) || [];
  const noteClicked = (url, text) => {
    clicked.push(text);
    const key = pageKey(url);
    clickedOn.set(key, [...(clickedOn.get(key) || []), text]);
  };
  // A start the page showed but QTS held back (boxes beside it, or Apply words it does not know as a
  // start), for the report when no way on is found.
  let heldBack = null;
  // Auto Apply with APIs: the pages passed through, for the failure report and to stop a loop.
  const trail = [];
  const visited = new Set();
  // Pop-ups closed on the way to the form (closeBlockingPopup), at most 3.
  let popupsClosed = 0;
  // The address an account step QTS finished was on, opened again once when the site then shows no way on.
  let reopenAfterAccount = '';
  let reopenedAfterAccount = false;
  let bounces = 0;
  // Before QTS signs in or creates an account on a page (2026-11-29, the Manager: "apply as guest, not
  // login or register, if possible"): one more look at that page once it has finished drawing, for an
  // Apply or guest button that came late. Once per page address, at most about 4 s.
  const lookedAgainOn = new Set();
  const lookAgainFirst = async () => {
    const here = String((await getTab(tab.id))?.url || '').split('#')[0];
    if (lookedAgainOn.has(here)) return false;
    lookedAgainOn.add(here);
    await inForm(tab.id, () => globalThis.__qtsApplyForm.settled({ quietMs: 1500, maxMs: 4000 })).catch(() => false);
    halt();
    diag('look-again', { host: (() => { try { return new URL(here).hostname; } catch { return ''; } })() });
    return true;
  };
  // Auto Apply: a start / continue button seen twice in a row on a page that has stopped changing is
  // clicked at once (about half a second), not after 2 s. The same buttons, the same order; only the
  // wait is shorter. Off switch: qtsAutoApplySpeedOff in local storage brings back the 2 s wait.
  const steadyClicks = guestFirst && (await chrome.storage.local.get('qtsAutoApplySpeedOff').catch(() => ({}))).qtsAutoApplySpeedOff !== true;
  // (2026-12-04) The site's saved route (Auto Apply): its next button is clicked as soon as it shows; the
  // buttons that reached the form are saved for the site's next job.
  const routeHost = guestFirst ? siteHost((await getTab(tab.id))?.url || '') : '';
  const route = guestFirst ? await readSiteRoute(routeHost).catch(() => null) : null;
  let routeStep = 0;
  const routeNext = () => route?.steps?.[routeStep] || '';
  const reached = (form) => {
    if (guestFirst && clicked.length) saveSiteRoute(routeHost, clicked).catch(() => {});
    return form;
  };
  if (route) diag('site-route', { host: routeHost, steps: route.steps });
  for (let step = 0; step < APPLY_START_STEPS; step += 1) {
    if (stop?.()) throw new ApplyStop('Application continued in another tab.', { skip: false, keepTab: false });
    halt();
    if (guestFirst) {
      const here = String((await getTab(tab.id))?.url || '').split('#')[0];
      if (self.__qtsApplyRecipes.hostedBoardApply(here)) throw self.__qtsAutoApplyApi.hostedApplyStop(here);
      if (here && trail.at(-1) !== here) {
        if (visited.has(here)) bounces += 1;
        visited.add(here);
        trail.push(here);
      }
      if (bounces >= 2) throw new ApplyStop(await self.__qtsAutoApplyApi.describeNoRoute(tab.id, clicked, trail, 'QTS kept being sent back to the same pages'), { skip: false });
    }
    await inForm(tab.id, () => globalThis.__qtsApplyForm.declineCookies()).catch(() => false);
    // Pages often build their content after loading; give the form a few seconds to appear. A page
    // still empty (Workday draws everything with JavaScript) gets up to 20 s; one whose Apply button
    // has appeared goes on to it at once.
    let page = null;
    let startSeen = 0;
    let closedCheckedAt = 0;
    let typeSeen = '';
    let captchaSince = null;
    let reloadedThisLook = false;
    for (let waited = 0; waited < 20000; waited += tick) {
      page = await inForm(tab.id, () => globalThis.__qtsApplyForm.classifyPage()).catch(() => null);
      if ((page?.type || 'none') !== typeSeen) {
        typeSeen = page?.type || 'none';
        diag('find-look', { step, waited, type: typeSeen, reason: String(page?.reason || '').slice(0, 80) });
      }
      if (['application_form', 'partial_application_form'].includes(page?.type)) return reached(tab);
      // The saved route's next button is on the page: clicked at once (no waiting for the page to settle).
      if (routeNext() && ['application_navigation', 'unsupported_page'].includes(page?.type)) {
        const hit = await inForm(tab.id, (skip, prefer) => globalThis.__qtsApplyForm.clickStart(skip, { assistant: true, probe: true, apiFlow: true, prefer }), [await clickedHere(), routeNext()]).catch(() => null);
        if (hit?.preferred) break;
      }
      // A job the site says is gone ("The page you are looking for doesn't exist", "no longer available"):
      // given back at once (2026-11-30: was only after the whole search, ~90 s on a dead Workday link).
      // (Only a page with no Apply and no form, 2026-12-01: a job page that can still be applied to is never
      // ended as closed by words in its description.)
      // (A page the engine already reads as closed: ended at once, 2026-12-06, was after a 6 s wait.)
      if (page?.type === 'application_closed') {
        const closedNow = await inForm(tab.id, () => globalThis.__qtsApplyForm.jobClosed()).catch(() => '');
        if (closedNow) throw new ApplyStop(`The job is closed on the site ("${closedNow}").`);
      }
      if (page?.type === 'unsupported_page' && waited >= 900 && Date.now() - closedCheckedAt >= 900) {
        closedCheckedAt = Date.now();
        const look = await inForm(tab.id, () => {
          // The site's own error instead of the page ("Something went wrong. Please refresh the page and then try
          // again. Error Code: VPS|…", Centific's Workday 2026-12-06, on an application saved earlier).
          const text = String(document.body?.innerText || '');
          const error = text.match(/[^\n]*\b(something went wrong|please refresh the page|an error (has )?occurred)\b[^\n]*(\n[^\n]{0,80})?/i)?.[0] || '';
          // (Or nothing but its header and footer: Workday's apply page drawn empty, the same day.)
          const blank = text.replace(/\s+/g, ' ').trim().length < 250 && ![...document.querySelectorAll('input, textarea, select')].some((box) => box.type !== 'hidden' && box.checkVisibility?.());
          return { closed: globalThis.__qtsApplyForm.jobClosed(), applied: globalThis.__qtsApplyForm.appliedBefore?.() || '', error: error.replace(/\s+/g, ' ').trim().slice(0, 160), blank };
        }).catch(() => null);
        if (look?.closed) throw new ApplyStop(`The job is closed on the site ("${look.closed}").`);
        if (look?.blank && !look.error && waited >= 8000 && !siteErrorReloaded) {
          siteErrorReloaded = true;
          diag('blank-page-reload', { step });
          reloadedThisLook = true;
          await chrome.tabs.reload(tab.id).catch(() => {});
          await waitForTabUsable(tab.id, 20 * 1000).catch(() => {});
          waited = 0;
          continue;
        }
        if (look?.error && waited >= 3000) {
          // Opened again once; the same error then is the Manager's, in the site's words.
          if (!siteErrorReloaded) {
            siteErrorReloaded = true;
            diag('site-error-reload', { error: look.error.slice(0, 80) });
            reloadedThisLook = true;
            await chrome.tabs.reload(tab.id).catch(() => {});
            await waitForTabUsable(tab.id, 20 * 1000).catch(() => {});
            waited = 0;
            continue;
          }
          throw new ApplyStop(`The site shows an error: "${look.error}". Try again later, or open the application yourself.`, { skip: false, keepTab: true });
        }
        // (2026-12-06, Lyten's Workday: "You applied for this job on December 4, 2026." after signing in.)
        if (look?.applied) {
          throw new ApplyStop(`The site says this candidate already applied for this job ("${String(look.applied).slice(0, 90)}"). If that is this bid, click Submitted; otherwise Skip.`, { skip: false, keepTab: true, pageType: 'already_applied' });
        }
      }
      // A security check that may clear by itself (Workday's job page while loading: Genesys, FICO, Flowable
      // 2026-12-06 called the Manager, then moved on alone): up to 10 s before it is the Manager's.
      if (page?.type === 'captcha_required') {
        captchaSince ??= waited;
        if (waited - captchaSince >= 10000) break;
        await pause(tick);
        continue;
      }
      if (['email_first_application', 'authentication_required', 'registration_required',
        'verification_required'].includes(page?.type)) break;
      startSeen =page?.type === 'application_navigation' ? startSeen + 1 : 0;
      // Steady: seen twice in a row, and the page quiet for 0.4 s (still drawing: an embedded form
      // may be on its way, so the usual wait applies).
      if (steadyClicks && startSeen >= 1
        && await inForm(tab.id, () => globalThis.__qtsApplyForm.settled({ quietMs: 300, maxMs: 700 })).catch(() => false)) break;
      if (page?.type === 'application_navigation' && waited >= 2000) break;
      if (guestFirst && page?.type === 'unsupported_page' && waited >= (steadyClicks ? 600 : 1500)) {
        const found = await inForm(tab.id, (skip) => globalThis.__qtsApplyForm.clickStart(skip, { assistant: true, probe: true, apiFlow: true }), [await clickedHere()]).catch(() => null);
        if (found?.ok) break;
        // Finished drawing, and no way on: no reason to wait out the full time.
        // (Not right after QTS opened the page again: Workday draws a saved application slowly, Centific 2026-12-06.)
        if (waited >= 3000 && !reloadedThisLook && await inForm(tab.id, () => globalThis.__qtsApplyForm.pageSettledWithText()).catch(() => false)) break;
      }
      if (waited >= 6000 && page && page.type !== 'unsupported_page') break;
      await pause(tick);
    }
    page ||= await inForm(tab.id, () => globalThis.__qtsApplyForm.classifyPage()).catch(() => null);
    // A code or a link sent by email: read from the Manager's verification mailbox when there is one.
    if (page?.type === 'verification_required'
      && await self.__qtsVerificationMail.complete(tab.id, application, { stop: stop || managerStop ? async () => Boolean(stop?.() || managerStop?.()) : null })) continue;
    halt();
    if (['captcha_required', 'verification_required'].includes(page?.type)) {
      throw await pageStop(tab.id, page.reason || 'The site needs a manual security or verification step.');
    }
    // Normal Apply: a start / continue / guest signal beside the sign-in or register form wins (QTS
    // clicks it below); only a page offering nothing but signing in waits for the Manager.
    let accountEscape = false;
    if (seeksGuestWay && ['email_first_application', 'authentication_required', 'registration_required'].includes(page?.type)) {
      const probe = await inForm(tab.id, (skip, apiFlow) => globalThis.__qtsApplyForm.clickStart(skip, { assistant: true, probe: true, apiFlow }), [await clickedHere(), guestFirst]).catch(() => null);
      accountEscape = probe?.ok === true;
    }
    // Auto Apply with APIs: a way without an account comes first, on every page, also beside a Sign
    // in or Create account form ("Continue as guest", "Apply without an account", a guest choice,
    // "Not now" on a sign-in pop-up). QTS takes it, follows a tab it opens, and looks again.
    if (guestFirst && !['application_form', 'partial_application_form'].includes(page?.type)) {
      const knownTabs = new Set((await chrome.tabs.query({})).map((entry) => entry.id));
      halt();
      const guestClick = noteTabClick(tab.id, 'start');
      const [guestTab, guestFrom] = [tab.id, (await getTab(tab.id))?.url || ''];
      // (On an account page a sign-in window holding its password box is the account form, never closed.)
      const keepAccountWindows = ['email_first_application', 'authentication_required', 'registration_required'].includes(page?.type);
      const guest = await inForm(tab.id, (skip, keep) => globalThis.__qtsApplyForm.clickGuestWay(skip, { keepAccountWindows: keep }), [await clickedHere(), keepAccountWindows]).catch(() => null);
      if (!guest?.ok) forgetTabClick(tab.id, guestClick);
      if (guest?.ok) {
        noteClicked(guestFrom, guest.text);
        diag('guest-way', { text: String(guest.text || '').slice(0, 60), then: guest.then || null, closed: Boolean(guest.closed) });
        // (2026-11-29) A sign-in pop-up closed ("Not now", "×"): no page or tab comes of it, so the page
        // behind it is looked at again at once, not after 3 s.
        if (guest.closed) {
          await pause(300);
          continue;
        }
        for (let waited = 0; waited < 3000; waited += 300) {
          await pause(300);
          const opened = (await chrome.tabs.query({})).find((entry) => !knownTabs.has(entry.id) && (entry.openerTabId === tab.id || navigationSources.get(entry.id) === tab.id));
          if (opened) {
            const jobPage = tab;
            tab = opened;
            onTab(tab);
            await tabOwnership.markTab(tab.id, 'apply');
            if (handleAccountSteps) chrome.tabs.remove(jobPage.id).catch(() => {});
            break;
          }
          if ((await getTab(tab.id))?.status === 'loading') break;
        }
        await waitReady(tab.id, 20000, tab.id === guestTab ? guestFrom : '').catch(() => {});
        continue;
      }
    }
    // Auto Apply with APIs: a page offering only signing in (also one showing only "Sign in with
    // email" beside Google, Apple, LinkedIn): Create account first, then Sign in, by QTS itself.
    const accountPage =['email_first_application', 'authentication_required', 'registration_required'].includes(page?.type);
    if (guestFirst && !accountEscape && handleAccountSteps && !['application_form', 'partial_application_form'].includes(page?.type)
      && (accountPage || await inForm(tab.id, () => globalThis.__qtsApplyForm.hasEmailSignIn()).catch(() => false))) {
      const start = accountPage ? null : await inForm(tab.id, (skip) => globalThis.__qtsApplyForm.clickStart(skip, { assistant: true, probe: true, apiFlow: true }), [await clickedHere()]).catch(() => null);
      // (2026-11-29: an Apply the page shows but held back by a box beside it is no reason for the
      // account steps either; the start search below says what it saw.)
      if (!start?.ok && !start?.blockedBy) {
        // A late Apply or guest button first: the account is the last way.
        if (await lookAgainFirst()) { step -= 1; continue; }
        // Create account first, then Sign in, the natural way; the Manager takes over for a code or an error.
        halt();
        const accountFrom = (await getTab(tab.id))?.url || '';
        const done = await autoAccountSteps(tab.id, application);
        if (done.reached) {
          if (!reopenedAfterAccount) reopenAfterAccount = accountFrom;
          continue;
        }
        throw new ApplyStop(done.manager, { skip: false, keepTab: true, pageType: 'account_needs_you' });
      }
    }
    if (!accountEscape && ['email_first_application', 'authentication_required', 'registration_required'].includes(page?.type)) {
      if (!handleAccountSteps) {
        throw new ApplyStop('Only signing in or creating an account is offered here: do that yourself on the employer site. QTS continues to the form when the page advances.', {
          skip: false, keepTab: true, pageType: 'account_needs_you',
        });
      }
      halt();
      // (Its email way opened first when the form is behind one, "Sign in with email" beside Google: Workday, 2026-12-01.)
      const account = await fillAccountDetails(tab.id, application)
        .catch(() => ({ ok: false, reason: 'QTS could not inspect the account form. Review it manually.' }));
      if (!account?.ok) {
        throw new ApplyStop(account?.reason || 'Review the account form and continue manually.', {
          skip: false, keepTab: true, pageType: 'account_needs_you',
        });
      }
      // Signed in here by QTS, with this candidate's email: this site's account is known to be theirs.
      if (guestFirst) application.verifiedSites?.add(self.__qtsSiteSessions.siteOf(self.__qtsSiteSessions.hostOf((await getTab(tab.id))?.url || '')));
      const knownTabs = new Set((await chrome.tabs.query({})).map((entry) => entry.id));
      const beforeUrl = (await getTab(tab.id))?.url;
      halt();
      noteTabClick(tab.id, 'start');
      const action = await inForm(tab.id, (type) => globalThis.__qtsApplyForm.clickAccountAction(type), [account.pageType])
        .catch(() => ({ ok: false, error: 'QTS could not continue the account form. Review it manually.' }));
      if (!action?.ok) {
        throw new ApplyStop(action?.error || 'Review the account form and continue manually.', {
          skip: false, keepTab: true, pageType: 'account_needs_you',
        });
      }
      let advanced = false;
      for (let waited = 0; waited < APPLY_START_WAIT_MS; waited += tick) {
        await pause(tick);
        const opened = (await chrome.tabs.query({})).find((entry) => !knownTabs.has(entry.id) && (entry.openerTabId === tab.id || navigationSources.get(entry.id) === tab.id));
        if (opened) {
          const previousTab = tab;
          tab = opened;
          onTab(tab);
          await tabOwnership.markTab(tab.id, 'apply');
          chrome.tabs.remove(previousTab.id).catch(() => {});
          await waitReady(tab.id, 45 * 1000);
          advanced = true;
          break;
        }
        const current = await inForm(tab.id, () => globalThis.__qtsApplyForm.classifyPage()).catch(() => null);
        if (current?.type !== account.pageType || (await getTab(tab.id))?.url !== beforeUrl) {
          advanced = true;
          break;
        }
      }
      if (!advanced) {
        throw new ApplyStop('QTS filled the account details, but the site did not continue. Check the page and continue manually.', {
          skip: false, keepTab: true, pageType: 'account_needs_you',
        });
      }
      continue;
    }
    const knownTabs = new Set((await chrome.tabs.query({})).map((entry) => entry.id));
    if (stop?.()) throw new ApplyStop('Application continued in another tab.', { skip: false, keepTab: false });
    halt();
    noteTabClick(tab.id, 'start');
    const startFrom = (await getTab(tab.id))?.url || '';
    // (2026-12-01, justjoin.it) A cookie banner is declined before the job's own start is looked for.
    if (guestFirst) await inForm(tab.id, () => globalThis.__qtsApplyForm.declineCookies()).catch(() => false);
    // A closed or dead job page (Timeleft's "404: Not found", 2026-12-01) ends here, before any click (its
    // header's "Sign up" was clicked instead).
    const closedFirst = await inForm(tab.id, () => globalThis.__qtsApplyForm.jobClosed()).catch(() => '');
    if (closedFirst) throw new ApplyStop(`The job is closed on the site ("${String(closedFirst).slice(0, 60)}").`);
    let start = await inForm(tab.id, (skip, assistant, apiFlow, realStart, prefer) => globalThis.__qtsApplyForm.clickStart(skip, { assistant, apiFlow, realStart, prefer }),
      [await clickedHere(), seeksGuestWay, guestFirst, await realStartFirst(tab.id), routeNext()]).catch(() => null);
    if (start?.ok && routeNext() && start.text === routeNext()) {
      diag('site-route-step', { host: routeHost, step: routeStep, text: start.text });
      routeStep += 1;
    }
    // A pop-up hiding the job page ("We see you're back!", an open menu: the rest marked aria-hidden) is closed,
    // and the page looked at again (at most 3 times), before anything else (2026-12-01, justjoin.it).
    if (guestFirst && !start?.ok && !start?.email && popupsClosed < 3
      && await inForm(tab.id, () => globalThis.__qtsApplyForm.closeBlockingPopup?.() ?? false).catch(() => false)) {
      popupsClosed += 1;
      await pause(500);
      step -= 1;
      continue;
    }
    // Nothing leads on without an account: only now the site's own Sign in or Register, and only after
    // one more look at the finished page (it used to click Sign in at once, before the look below).
    // (Never on a job board whose Apply needs no account: justjoin.it, the Manager's rule of 2026-12-01.)
    if (guestFirst && !start?.ok && !start?.email && !NO_SIGN_IN_BOARDS.test(siteHost(startFrom))) {
      if (await lookAgainFirst()) { step -= 1; continue; }
      halt();
      // (2026-11-29) Never while the page shows a start QTS held back (boxes beside it, blockedBy): that
      // page ends with what was seen, not on a sign-in page.
      if (!start?.blockedBy) start = await inForm(tab.id, (skip) => globalThis.__qtsApplyForm.clickStart(skip, { assistant: false, apiFlow: true }), [await clickedHere()]).catch(() => null);
    }
    heldBack = start?.blockedBy ? start : null;
    if (start?.email) throw new ApplyStop('This job takes applications by email; apply by hand.');
    if (!start?.ok) {
      // A control the page draws a moment later gets one more look, once.
      if (guestFirst && await lookAgainFirst()) {
        step -= 1;
        continue;
      }
      // Signed in, then sent to the site's own home ("Candidate Home", Workday 2026-12-06, Lyten): the address
      // the sign-in was on is opened again, once, as a person goes back to the job's Apply.
      const here = String((await getTab(tab.id))?.url || '').split('#')[0];
      if (guestFirst && reopenAfterAccount && !reopenedAfterAccount && here && here !== reopenAfterAccount.split('#')[0]) {
        reopenedAfterAccount = true;
        diag('reopen-after-account', { host: siteHost(reopenAfterAccount) });
        await chrome.tabs.update(tab.id, { url: reopenAfterAccount });
        await pause(300);
        await waitReady(tab.id, 45 * 1000, here);
        step -= 1;
        continue;
      }
      break;
    }
    if (start.frameUrl) {
      const frameFrom = (await getTab(tab.id))?.url || '';
      // (A Greenhouse form embedded with its board named: the job's own Greenhouse page, 2026-12-01.)
      await chrome.tabs.update(tab.id, { url: greenhouseHostedForm(start.frameUrl) || start.frameUrl });
      await pause(300);
      await waitReady(tab.id, 45 * 1000, frameFrom);
      continue;
    }
    // Auto Apply: the start link read instead of clicked: its address opens in this tab (no new tab to
    // wait for or judge); the next look finds the form, a sign-in, or another start control there.
    if (start.navigate && start.href) {
      noteClicked(startFrom, start.text);
      diag('apply-start-link', { host: (() => { try { return new URL(start.href).hostname; } catch { return ''; } })() });
      const linkFrom = (await getTab(tab.id))?.url || '';
      await chrome.tabs.update(tab.id, { url: start.href });
      await pause(300);
      await waitReady(tab.id, 45 * 1000, linkFrom);
      continue;
    }
    noteClicked(startFrom, start.text);
    const urlBefore = (await getTab(tab.id))?.url;
    // The button may open a new tab, load another page, or show the form on this one: 'form' when the
    // form shows on this page, otherwise whether the click led anywhere.
    const followStart = async () => {
      let led = false;
      for (let waited = 0; waited < (guestFirst ? 8000 : APPLY_START_WAIT_MS); waited += tick) {
        await pause(tick);
        if (stop?.()) throw new ApplyStop('Application continued in another tab.', { skip: false, keepTab: false });
        const opened = (await chrome.tabs.query({})).find((entry) => !knownTabs.has(entry.id) && (entry.openerTabId === tab.id || navigationSources.get(entry.id) === tab.id));
        if (opened) {
          const jobPage = tab;
          tab = opened;
          onTab(tab);
          await tabOwnership.markTab(tab.id, 'apply');
          if (handleAccountSteps) chrome.tabs.remove(jobPage.id).catch(() => {});
          await waitReady(tab.id, 45 * 1000);
          return true;
        }
        if (await applicationFormShown(tab.id)) return 'form';
        const currentPage = await inForm(tab.id, () => globalThis.__qtsApplyForm.classifyPage()).catch(() => null);
        if (['email_first_application', 'authentication_required', 'registration_required',
          'verification_required', 'captcha_required'].includes(currentPage?.type)) return true;
        if ((await getTab(tab.id))?.url !== urlBefore) led = true;
        if (guestFirst && led) {
          await waitReady(tab.id, 45 * 1000, urlBefore || '');
          return true;
        }
      }
      return led;
    };
    // A site learned to need it gets the real click at once (start.real: clickStart left the button for it).
    if (start.real && start.box) await realClick(tab.id, start.box).catch(() => {});
    let led = await followStart();
    if (led === 'form') return reached(tab);
    // (2026-12-01, justjoin.it) An Apply button that opens the employer's page with window.open: Chrome's
    // pop-up blocker stops it after a simulated click, and nothing happens. The same button gets one real
    // mouse click, as a person's, and the site is remembered: its next jobs get the real click at once.
    if (!led && !start.real && !start.href) {
      const box = await inForm(tab.id, () => globalThis.__qtsApplyForm.startBox?.() ?? null).catch(() => null);
      if (box) {
        diag('apply-start-real-click', { text: String(start.text || '').slice(0, 40) });
        await realClick(tab.id, box).catch(() => {});
        led = await followStart();
        if (led === 'form') {
          await rememberRealInputSite(tab.id, 'start', siteHost(startFrom));
          return reached(tab);
        }
        if (led) await rememberRealInputSite(tab.id, 'start', siteHost(startFrom));
      }
    }
    const movedOn = Boolean(led);
    // A link the page caught instead of following (Jobgether's sign-up box when not signed in):
    // its address is opened directly, as a person would by opening the link.
    if (!movedOn && start.href) {
      const caughtFrom = (await getTab(tab.id))?.url || '';
      await chrome.tabs.update(tab.id, { url: start.href });
      await pause(300);
      await waitReady(tab.id, 45 * 1000, caughtFrom);
    }
    if (start.action === 'account') return tab;
  }
  if (await applicationFormShown(tab.id)) return reached(tab);
  const closed = await inForm(tab.id, () => globalThis.__qtsApplyForm.jobClosed()).catch(() => '');
  if (closed) throw new ApplyStop(`The job is closed on the site ("${closed}").`);
  const blockers = await inForm(tab.id, () => globalThis.__qtsApplyForm.detectBlockers()).catch(() => []);
  if (blockers?.includes('captcha')) throw new ApplyStop('The site shows a security check (CAPTCHA) before the job page; open it in the Apply window and apply by hand.', { pageType: 'captcha_required' });
  // A whole page that is a human check, or a sign-in wall: said as it is (never gone around).
  const gate = await inForm(tab.id, () => globalThis.__qtsApplyForm.pageGate()).catch(() => null);
  if (gate?.kind === 'bot_check') throw new ApplyStop(`The site asked for a human check ("${String(gate.text).slice(0, 60)}"); QTS does not get around it. Open the job and apply by hand.`, { pageType: 'captcha_required' });
  // (Auto Apply, 2026-12-07: a sign-in wall is QTS's to do, Create account then Sign in; only a code or link sent by
  // email, a human check or the site's refusal is the Manager's.)
  if (gate?.kind === 'login' && guestFirst && handleAccountSteps) {
    halt();
    const done = await autoAccountSteps(tab.id, application);
    if (done.manager) throw new ApplyStop(done.manager, { skip: false, keepTab: true, pageType: 'account_needs_you' });
    if (await applicationFormShown(tab.id)) return reached(tab);
  }
  if (gate?.kind === 'login') throw new ApplyStop(`The site asks to sign in or create an account before applying ("${String(gate.text).slice(0, 60)}"); enter credentials yourself and continue.`, { pageType: 'authentication_required' });
  // (2026-11-29) A start the page showed but QTS held back is named, so the Manager knows what to click.
  const heldLead = heldBack?.text ? (heldBack.blockedBy === 'start'
    ? `"${String(heldBack.text).slice(0, 60)}" is on the page, but QTS does not know it as a way to the form, so it did not sign in or register instead`
    : `"${String(heldBack.text).slice(0, 60)}" is on the page, but QTS left it: boxes beside it look like questions of the application`) : undefined;
  throw await pageStop(tab.id, guestFirst ? await self.__qtsAutoApplyApi.describeNoRoute(tab.id, clicked, trail, heldLead) : 'No application form or Apply button was found on the job page; apply by hand.');
}

/**
 * Why a page is not an application form Apply fills, as a stop with the reason: an email-first step
 * (its Continue may send a sign-in code or open an account page), a human check, or the given reason.
 */
async function pageStop(tabId, otherwise) {
  const page = await inForm(tabId, () => globalThis.__qtsApplyForm.classifyPage()).catch(() => null);
  diag('page', page);
  const reasons = {
    email_first_application: 'The site asks for an email first; its next step may be a sign-in or a code sent by email. Apply by hand.',
    authentication_required: 'The site asks to sign in; enter credentials yourself, then continue.',
    registration_required: 'The site asks to create an account; enter account credentials yourself, then continue.',
    // (2026-12-07: was "apply by hand"; the panel stays and QTS goes on once the form shows.)
    verification_required: 'The site sent a code to the candidate\'s email or phone: type it (or open the link) on the page; QTS goes on by itself once the form shows, or click Continue.',
    account_needs_you: 'Complete this account step manually, then Continue in QTS to resume.',
    captcha_required: 'The site shows a security check (CAPTCHA): solve it on the page; QTS goes on by itself once it clears, or click Continue.',
    application_closed: 'The job is closed on the site.',
    application_submitted: 'The site says an application was already sent.',
  };
  return new ApplyStop(reasons[page?.type] || otherwise, { pageType: page?.type || null });
}

// Real input through Chrome's debugger, for dropdowns that ignore simulated events (Greenhouse's
// React Select, BambooHR's menus). Attached once per application tab while it is filled; Chrome
// shows its "being debugged" bar meanwhile. Detached when the application ends.
const debuggerTabs = new Set();
chrome.debugger?.onDetach?.addListener((source) => debuggerTabs.delete(source.tabId));
// A site's own alert box ("You have successfully uploaded your resume.", Veralto's Phenom 2026-12-08): while it
// shows, nothing on the page can be read, and QTS waited until the run timed out. An alert has only OK: pressed at
// once. (A question box, confirm or prompt, is never answered by QTS.)
chrome.debugger?.onEvent?.addListener((source, method, params) => {
  if (method !== 'Page.javascriptDialogOpening' || params?.type !== 'alert' || !debuggerTabs.has(source.tabId)) return;
  diag('page-alert-ok', { text: String(params.message || '').replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '<email>').slice(0, 120) });
  chrome.debugger.sendCommand({ tabId: source.tabId }, 'Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
});

async function debuggerSend(tabId, method, params = {}) {
  if (!debuggerTabs.has(tabId)) {
    await chrome.debugger.attach({ tabId }, '1.3');
    debuggerTabs.add(tabId);
    // (The page's alert boxes are heard from here on, above.)
    await chrome.debugger.sendCommand({ tabId }, 'Page.enable').catch(() => {});
    // Attached again (the Manager closed Chrome's debugging bar): a job tab kept at full speed is again.
    if (awakeTabs.has(tabId) && method !== 'Emulation.setFocusEmulationEnabled') {
      await chrome.debugger.sendCommand({ tabId }, 'Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
    }
  }
  if (!method.startsWith('Input.')) return chrome.debugger.sendCommand({ tabId }, method, params);
  // Debugger input is trusted too. Suppress only its immediate events, never the
  // waits for suggestions or AI replies, so real edits during those waits count.
  const mark = (delta) => pageScript({ target: { tabId }, func: (change) => {
    globalThis.__qtsAutomatedInputDepth = Math.max(0, (globalThis.__qtsAutomatedInputDepth || 0) + change);
  }, args: [delta] });
  await mark(1);
  try { return await chrome.debugger.sendCommand({ tabId }, method, params); }
  finally { await mark(-1).catch(() => {}); }
}

/**
 * Auto Apply's job tabs open in the background (2026-11-25), where Chrome slows a page down (its timers
 * at most once a second) and some lists close when the page is not focused. While QTS works in the tab,
 * Chrome treats it as shown and focused (focus emulation, through the debugger QTS already uses for
 * real clicks); it ends with the application, when the debugger is let go. Never fails the application.
 */
const awakeTabs = new Set();
async function keepTabAwake(tabId) {
  if (tabId == null || (awakeTabs.has(tabId) && debuggerTabs.has(tabId))) return;
  try {
    await debuggerSend(tabId, 'Emulation.setFocusEmulationEnabled', { enabled: true });
    awakeTabs.add(tabId);
  } catch { /* A page the debugger cannot reach (Chrome's own pages): it just runs as Chrome lets it. */ }
}
chrome.tabs.onRemoved.addListener((tabId) => awakeTabs.delete(tabId));

async function releaseDebugger(tabId) {
  awakeTabs.delete(tabId);
  if (debuggerTabs.delete(tabId)) await chrome.debugger.detach({ tabId }).catch(() => {});
}

async function realClick(tabId, { x, y }) {
  const at = { x, y, button: 'left', clickCount: 1 };
  await debuggerSend(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await debuggerSend(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', ...at });
  await debuggerSend(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', ...at });
}

async function realEscape(tabId) {
  const key = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 };
  await debuggerSend(tabId, 'Input.dispatchKeyEvent', { type: 'keyDown', ...key }).catch(() => {});
  await debuggerSend(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', ...key }).catch(() => {});
}

/** Opens a dropdown with a real click (typing into a search list first); false when it cannot. */
async function realOpen(tabId, field, typed = '') {
  const box = await inForm(tabId, (id) => globalThis.__qtsApplyForm.boxOf(id), [field.id]).catch(() => null);
  if (!box) return false;
  // A list an earlier attempt left open would count as "already showing" and be ignored: close it first.
  await realEscape(tabId);
  await sleep(100);
  // Still open (Workday's Degree ignores Escape, 2026-12-06: left open by the in-page try, the click below
  // closed it and no choice was read): closed with a click first, so the click below opens it.
  if (await inForm(tabId, (id) => globalThis.__qtsApplyForm.listOpen?.(id) || false, [field.id]).catch(() => false)) {
    await realClick(tabId, box);
    await sleep(250);
  }
  await inForm(tabId, () => globalThis.__qtsApplyForm.markShownChoices()).catch(() => false);
  await realClick(tabId, box);
  // Goes on as soon as THIS list shows its own choices (2026-11-29: was a fixed 0.5 s); at most 0.5 s.
  // (Not on "the list says it is open": a list still loading says so before any choice shows.)
  for (let waited = 0; waited < 500; waited += 100) {
    await sleep(100);
    const shown = await inForm(tabId, (id) => (globalThis.__qtsApplyForm.freshChoiceCount?.(id) ?? 0) > 0, [field.id]).catch(() => false);
    if (shown) break;
  }
  if (typed) {
    // Real key presses go wherever the cursor is: never into another question.
    if (!(await inForm(tabId, (id) => globalThis.__qtsApplyForm.cursorInField(id), [field.id]).catch(() => false))) return false;
    // Text left by an earlier simulated attempt would join what is typed ("NoNo"): select it all and delete it.
    const selectAll = { key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 };
    const backspace = { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 };
    for (const key of [selectAll, backspace]) {
      await debuggerSend(tabId, 'Input.dispatchKeyEvent', { type: 'keyDown', ...key });
      await debuggerSend(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', ...key });
    }
    await debuggerSend(tabId, 'Input.insertText', { text: typed });
    // (The search's results are looked for right after, every 0.1 s: was a fixed 0.9 s here.)
    await sleep(250);
  }
  return true;
}

/**
 * A dropdown's choices read after opening it with a real click, closed again with nothing picked;
 * a typed list's box is checked to be as it was. { options, partial, changed }.
 */
async function readChoicesWithRealClick(tabId, field) {
  const state = await inForm(tabId, (id) => globalThis.__qtsApplyForm.fieldStateOf(id), [field.id]).catch(() => null);
  try {
    if (!(await realOpen(tabId, field))) return { options: [], partial: false, changed: false };
    // A list that loads its choices after opening is given up to 1 s more to show them (read once they do).
    for (let waited = 0; waited < 1000; waited += 100) {
      if (await inForm(tabId, (id) => (globalThis.__qtsApplyForm.freshChoiceCount?.(id) ?? 0) > 0, [field.id]).catch(() => false)) break;
      await sleep(100);
    }
    const choices = await inForm(tabId, (id) => globalThis.__qtsApplyForm.shownChoiceTexts(id), [field.id]).catch(() => []) || [];
    await realEscape(tabId);
    await sleep(100);
    const changed = await inForm(tabId, (id, before) => globalThis.__qtsApplyForm.restoreFieldState(id, before), [field.id, state]).catch(() => false);
    return { options: choices, partial: choices.length >= 300, changed: Boolean(changed) };
  } catch {
    return { options: [], partial: false, changed: false };
  }
}

// ---- Inside the page first (2026-11-30, the Manager's choice) ----
// Site-made lists and search boxes are first answered with events sent inside the page (apply-form.js
// pickListInPage / suggestInPage: no real mouse or keys, ~0.05-0.6 s); real input, exactly as before, only
// when the site did not take that. A site that missed twice and never took it gets real input at once for
// that kind of box (kept while this worker runs), so its boxes do not wait on a try that fails there.
const inPageTries = new Map();
async function inPageKey(tabId, kind) {
  try {
    return `${new URL((await getTab(tabId))?.url || '').host}|${kind}`;
  } catch {
    return `|${kind}`;
  }
}
function inPageWorth(key) {
  const seen = inPageTries.get(key);
  return !seen || seen.taken > 0 || seen.missed < 2;
}
function noteInPage(key, kind, result) {
  diag('in-page', { kind, ok: Boolean(result?.ok), reason: result?.reason || (result ? '' : 'no answer from the page') });
  // (A box that was not there, or a search that answered "nothing found": no sign either way.)
  if (!result || /^(not shown|no answer|nothing found|real input only)$/.test(result.reason || '')) return;
  const seen = inPageTries.get(key) || { taken: 0, missed: 0 };
  if (result.ok) seen.taken += 1;
  else seen.missed += 1;
  inPageTries.delete(key);
  inPageTries.set(key, seen);
  if (inPageTries.size > 300) inPageTries.delete(inPageTries.keys().next().value);
}

/** Picks a dropdown's choice (each one, for a list that takes several) with real clicks; { ok } or { ok: false, error }. */
async function pickWithRealClick(tabId, field, value, { alternatives = [], force = false } = {}) {
  const values = [].concat(value).map((entry) => String(entry ?? '').trim()).filter(Boolean);
  if (!values.length) return { ok: false, error: 'no answer' };
  for (const wanted of values) {
    const result = await pickOneWithRealClick(tabId, field, wanted, values.length === 1 ? alternatives : [], { force });
    if (!result.ok) return result;
  }
  // A list taking several choices stays open after its picks (2026-12-05): closed, as a person closes it.
  if (field.multiple && await inForm(tabId, (id) => globalThis.__qtsApplyForm.listOpen?.(id) || false, [field.id]).catch(() => false)) await realEscape(tabId);
  return { ok: true };
}

// Whole words (accents aside): "+40" is in "Romania (+40)"; "No" is NOT in "Not applicable".
const wordsOf = (text) => String(text ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').match(/[\p{L}\p{N}]+/gu) || [];
/** Whether a field already shows this answer (2026-11-29): then it is left alone, never opened or typed in. */
function showsAnswer(shown, wanted) {
  const have = wordsOf(shown);
  const want = wordsOf(wanted);
  if (!have.length || !want.length) return false;
  // A short answer ("Yes", "No", "+40") counts only in a short value ("Romania (+40)", "No").
  if (want.length === 1 && want[0].length <= 3) return have.length <= 2 && have.includes(want[0]);
  // Every word of the answer, and not many more ("United States" is not "United States Minor Outlying Islands").
  return have.length <= want.length + 2 && want.every((word) => have.includes(word));
}

// Every country's English name (from Chrome's own list): a list showing mostly these is a country list.
let countryNamesKnown = null;
const squashPlace = (text) => String(text || '').toLowerCase().normalize('NFKD').replace(/[^a-z]+/g, '');
function countryList(choices) {
  if (!countryNamesKnown) {
    countryNamesKnown = new Set();
    try {
      const names = new Intl.DisplayNames(['en'], { type: 'region' });
      for (let a = 65; a <= 90; a += 1) for (let b = 65; b <= 90; b += 1) {
        const code = String.fromCharCode(a, b);
        const name = names.of(code);
        if (name && name !== code) countryNamesKnown.add(squashPlace(name));
      }
    } catch { /* no list: never a country list */ }
  }
  const shown = (choices || []).map((text) => squashPlace(text)).filter(Boolean);
  return shown.length >= 3 && shown.filter((text) => countryNamesKnown.has(text)).length >= shown.length * 0.7;
}

async function pickOneWithRealClick(tabId, field, wanted, alternatives = [], { force = false } = {}) {
  try {
    // Already showing this answer (a chip "Romania (+40)" for "+40", a site's own default that is the
    // answer): nothing is opened, typed or clicked (2026-11-29: the Country Phone Code list was opened
    // and "+40" typed again over its chosen "Romania (+40)"). (force: the site lost an answer it shows,
    // 2026-12-01: picked again with a real click all the same.)
    const before = await inForm(tabId, (id) => globalThis.__qtsApplyForm.shownValue(id), [field.id]).catch(() => '');
    if (!force && showsAnswer(before, wanted) && !/^(select|choose|please select|--)/i.test(String(before).trim())) return { ok: true };
    // A list taking several choices (2026-12-05): a choice it already shows is never clicked again (a second
    // click unticks it).
    if (field.multiple && await inForm(tabId, (id, text) => globalThis.__qtsApplyForm.choiceShown(id, text), [field.id, wanted]).catch(() => false)) return { ok: true };
    // Search lists and suggestion boxes get the answer's first part typed; menus are only opened.
    // Typed up to the first apostrophe, bracket, or slash: "Associate's" may be written "Associate’s".
    const typed = field.kind === 'combobox' || field.kind === 'text' || field.searchable
      ? wanted.split(',')[0].split(/['’(/]/)[0].trim().slice(0, 40)
      : '';
    // The answer, then the same answer in the list's other usual words (a rule's alternatives: "Mobile",
    // then "Mobile Phone", "Cell"…), all looked for in the ONE opening of the list (2026-11-29).
    const wordings = [wanted, ...alternatives.map((entry) => String(entry ?? '').trim()).filter((entry) => entry && entry !== wanted)].slice(0, 8);
    const findChoice = async (waitMs, exact) => {
      let found = null;
      // Every 0.1 s (2026-11-29: was 0.5 s): the choice is usually there 0.1-0.3 s after opening.
      for (let waited = 0; waited < waitMs && !found; waited += 100) {
        // (Also an option the site marks as nothing at all: the element that newly shows exactly the
        // answer's text, 2026-11-29; answerOptionBox.)
        found = await inForm(tabId, (texts, id, same) => {
          const engine = globalThis.__qtsApplyForm;
          // The answer itself first (closest allowed when not exact), then each other wording exactly.
          return engine.choiceBox(texts[0], id, same) || engine.answerOptionBox?.(id, texts[0])
            || texts.slice(1).map((text) => engine.choiceBox(text, id, true)).find(Boolean) || null;
        }, [wordings, field.id, exact]).catch(() => null);
        if (!found) await sleep(100);
      }
      return found;
    };
    // What already shows the answer's text before the list opens (a label, a summary) is never taken
    // for its option.
    await inForm(tabId, (text) => globalThis.__qtsApplyForm.markAnswerTargets?.(text) ?? 0, [wanted]).catch(() => 0);
    // Inside the page first (2026-11-30): opened and its option clicked by events in the page; taken = done.
    // (Not for a place answer: its one try is the real one.)
    if (field.kind !== 'text' && !field.oneTry) {
      // (A searchable list and a plain menu are learned apart: a site may take one and not the other.)
      const kind = typed ? 'search-list' : 'list';
      const key = await inPageKey(tabId, kind);
      if (inPageWorth(key)) {
        const inPage = await inForm(tabId, (id, texts, exact, many) => globalThis.__qtsApplyForm.pickListInPage?.(id, texts, exact, many) ?? null, [field.id, wordings, Boolean(typed), Boolean(field.multiple)]).catch(() => null);
        noteInPage(key, kind, inPage);
        if (inPage?.ok) return { ok: true };
        if (await managerEditedDuringFill(tabId, field)) return { preserved: true };
        // Taken all the same (a pick shown as a chip while its menu stayed open, 2026-12-08): never clicked
        // again, a second click unticks it.
        const now = await inForm(tabId, (id, text) => ({ value: globalThis.__qtsApplyForm.shownValue(id), chip: globalThis.__qtsApplyForm.choiceShown(id, text) }), [field.id, wanted]).catch(() => null);
        if (now && (now.chip || (showsAnswer(now.value, wanted) && !showsAnswer(before, wanted)))) return { ok: true };
      }
    }
    let choice = null;
    // Click first: a list that shows its choices when opened is picked from, with nothing typed. A
    // list that can be searched takes only the same choice then; a menu, which cannot, the closest.
    // A plain text box (Lever's location) shows suggestions only once typed.
    if (field.kind !== 'text') {
      if (!(await realOpen(tabId, field))) return { ok: false, error: 'the field is not on the screen' };
      choice = await findChoice(typed ? 1000 : 3000, Boolean(typed));
      // A place in the list's own words ("Rumunia" for "Romania"), in this same opening (2026-11-30: a
      // place gets one try, so it is not opened again for it).
      if (!choice && field.oneTry && field.placeFact) {
        const shownChoices = await inForm(tabId, (id) => globalThis.__qtsApplyForm.shownChoiceTexts(id), [field.id]).catch(() => []);
        const same = shownChoices?.length ? self.__qtsApplyAnswers?.sameFactOption?.(field.placeFact, String(field.placeMeant ?? wanted), shownChoices) : null;
        if (same) choice = await inForm(tabId, (text, id) => globalThis.__qtsApplyForm.choiceBox(text, id, true), [same, field.id]).catch(() => null);
      }
      // A list that opens with its own search box and the cursor in it ("Start typing your city",
      // Nebius, 2026-11-26): the answer's first part is typed there, then its match is picked.
      if (!choice && !typed && await inForm(tabId, () => globalThis.__qtsApplyForm.popupSearchFocused?.() || false).catch(() => false)) {
        await realPasteText(tabId, wanted.split(',')[0].split(/['’(/]/)[0].trim().slice(0, 40));
        choice = await findChoice(3000, false);
      }
    }
    // No choices shown, or not this one among them: typed to search. A search list may fetch its
    // results after typing.
    if (!choice && typed) {
      if (!(await realOpen(tabId, field, typed))) return { ok: false, error: 'the cursor could not be put in the field' };
      choice = await findChoice(3000, false);
    }
    if (!choice) {
      // What the list or suggestion box does offer goes to the AI as the field's choices.
      const choices = await inForm(tabId, (id) => globalThis.__qtsApplyForm.shownChoiceTexts(id), [field.id]).catch(() => []);
      // A list of countries only (kake.co's "Location", 2026-12-01, 246 countries, a few in view): the place's
      // country is picked from it, in this same opening (the one try).
      const country = field.oneTry && field.placeFact ? String(field.placeMeant ?? wanted).split(',').pop().trim() : '';
      if (country && squashPlace(country) !== squashPlace(wanted) && countryList(choices)) {
        const inList = choices.find((text) => squashPlace(text) === squashPlace(country))
          || self.__qtsApplyAnswers?.sameFactOption?.(field.placeFact, country, choices) || null;
        choice = inList ? await inForm(tabId, (text, id) => globalThis.__qtsApplyForm.choiceBox(text, id, true), [inList, field.id]).catch(() => null) : null;
        if (choice) wanted = inList;
      }
    }
    // The choice is there but out of a real click's reach (a fixed pop-up past the screen's edge, HiBob
    // 2026-12-04): pressed inside the page, then read back as after a real click.
    if (!choice) {
      const pressed = await inForm(tabId, (texts, id, exact) => globalThis.__qtsApplyForm.pressOffscreenChoice?.(texts, id, exact) || '', [wordings, field.id, Boolean(typed)]).catch(() => '');
      if (pressed) choice = { inPage: true, text: pressed };
    }
    if (!choice) {
      const choices = await inForm(tabId, (id) => globalThis.__qtsApplyForm.shownChoiceTexts(id), [field.id]).catch(() => []);
      await realEscape(tabId);
      // What was typed to search does not stay in the field.
      if (typed) await inForm(tabId, (id) => globalThis.__qtsApplyForm.clearField(id), [field.id]).catch(() => false);
      return { ok: false, error: `the list has no "${wanted}"`, choices: choices || [] };
    }
    if (await managerEditedDuringFill(tabId, field)) return { preserved: true };
    if (!choice.inPage) await realClick(tabId, choice);
    const squash = (text) => String(text).toLowerCase().replace(/[^a-z0-9À-ɏ]+/g, '');
    const picked = squash(choice.text);
    const holds = (text) => { const now = squash(text); return Boolean(now) && (now.includes(picked) || (now.length >= 2 && picked.includes(now))); };
    // Read back as soon as the field shows the pick (2026-11-29: was a fixed 0.4 s wait), at most 1 s.
    let shown = '';
    for (let waited = 0; waited < 1000; waited += 100) {
      await sleep(100);
      // The box's value, and (a list taking several choices) the pick shown as a chip beside it, in one look.
      const look = await inForm(tabId, (id, text) => ({ value: globalThis.__qtsApplyForm.shownValue(id), chip: globalThis.__qtsApplyForm.choiceShown(id, text) }), [field.id, choice.text]).catch(() => null);
      shown = look?.value || '';
      // A field may show the whole choice or a part of it (a phone country picker shows "+48" for "Poland +48").
      if (holds(shown) || look?.chip) return { ok: true };
    }
    // A list taking several choices shows each as a chip beside its box, which stays empty.
    const chip = await inForm(tabId, (id, text) => globalThis.__qtsApplyForm.choiceShown(id, text), [field.id, choice.text]).catch(() => false);
    return chip ? { ok: true } : { ok: false, error: `it shows "${String(shown).slice(0, 80)}"` };
  } catch (error) {
    return { ok: false, error: `real clicks failed: ${error instanceof Error ? error.message : error}` };
  }
}

// ---- Search and suggestion boxes (city, school, country, skills…): Chrome's own input, never letter by letter ----
// The whole text goes in at once as real input (as a paste), then one real Backspace and its last
// letter, which wakes a box that searches only on key presses. No suggestion: the same with only the
// first word. Still none: the box is left empty for the Manager ("pick it yourself"). Nothing is put
// in unless the cursor is in that box.
const REAL_KEYS = {
  selectAll: { key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 },
  backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
  enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
  tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
};
async function realKey(tabId, key) {
  await debuggerSend(tabId, 'Input.dispatchKeyEvent', { type: 'keyDown', ...key });
  await debuggerSend(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', ...key });
}
/** One real key press that types a character (keyDown with its text, then keyUp). */
async function realCharacter(tabId, character) {
  const upper = character.toUpperCase();
  const letter = /^[A-Z]$/.test(upper);
  const digit = /^[0-9]$/.test(character);
  const code = letter ? `Key${upper}` : digit ? `Digit${character}` : '';
  const virtual = letter || digit ? upper.charCodeAt(0) : 0;
  await debuggerSend(tabId, 'Input.dispatchKeyEvent', { type: 'keyDown', key: character, code, windowsVirtualKeyCode: virtual, text: character, unmodifiedText: character });
  await debuggerSend(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', key: character, code, windowsVirtualKeyCode: virtual });
}
/** The box emptied, then the whole text pasted in as real input, then Backspace and its last letter. */
async function realPasteText(tabId, text) {
  await realKey(tabId, REAL_KEYS.selectAll);
  await realKey(tabId, REAL_KEYS.backspace);
  await debuggerSend(tabId, 'Input.insertText', { text });
  const last = [...text].pop();
  if (last && last.trim()) {
    await realKey(tabId, REAL_KEYS.backspace);
    await realCharacter(tabId, last);
  }
}
// Up to the first space, comma or bracket: "C1(Fluent)" searches "C1" (Pinpoint lists "C1 (Fluent)").
const firstWordOf = (text) => String(text).trim().split(/[\s,;/()[\]]+/).filter(Boolean)[0] || '';

// ---- Dates typed in parts (Workday's "MM/YYYY", 2026-11-26) ----
// Each part (Month, Day, Year) is its own small box that keeps only key presses: a value set from a
// script shows "MM/2016" and "Error: Invalid Date". Each part is clicked, its digits typed with real
// key presses (the site moves on to the next part by itself), then read back from what the page
// shows; a part that did not take them is stepped with the arrow keys (a spin box moves one per press).
const DATE_KEYS = {
  up: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
  down: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
};

/**
 * An answer as a date for a date in parts: { y, m, d } read in the parts' own order ("11/2026" for
 * Month + Year, "11/26/2026" for Month + Day + Year), or written the usual ways ("2026-11-26",
 * "Nov 2026", "26 November 2026"). null when it is no date.
 */
function dateFromAnswer(value, order = []) {
  const text = String(Array.isArray(value) ? value[0] : value ?? '').trim();
  if (!text) return null;
  const valid = (date) => (date && date.y >= 1900 && date.y <= 2100 && date.m >= 1 && date.m <= 12 && date.d >= 1 && date.d <= 31 ? date : null);
  if (/^(today|now)$/i.test(text)) {
    const now = new Date();
    return { y: now.getFullYear(), m: now.getMonth() + 1, d: now.getDate() };
  }
  const iso = /^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?/.exec(text);
  if (iso) return valid({ y: Number(iso[1]), m: Number(iso[2]), d: Number(iso[3] || 1) });
  const numbers = text.match(/\d+/g) || [];
  const named = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
    .findIndex((month) => new RegExp(`\\b${month}`, 'i').test(text));
  if (named >= 0) {
    const year = numbers.find((number) => number.length === 4);
    const day = numbers.find((number) => number.length <= 2);
    return year ? valid({ y: Number(year), m: named + 1, d: Number(day || 1) }) : null;
  }
  if (order.length && numbers.length === order.length) {
    const date = { y: null, m: 1, d: 1 };
    order.forEach((part, index) => {
      const number = Number(numbers[index]);
      if (part === 'year') date.y = numbers[index].length <= 2 ? 2000 + number : number;
      else if (part === 'month') date.m = number;
      else date.d = number;
    });
    return valid(date);
  }
  // A year alone ("2016"), or month and year ("09/2016") for a date asking for more.
  if (numbers.length === 1 && numbers[0].length === 4) return valid({ y: Number(numbers[0]), m: 1, d: 1 });
  if (numbers.length === 2 && numbers[1].length === 4) return valid({ y: Number(numbers[1]), m: Number(numbers[0]), d: 1 });
  return null;
}

/**
 * A date in parts filled with real input, part by part, each read back. date: { y, m, d }.
 * { ok, value } | { ok: false, error } | { preserved }.
 */
async function fillDateParts(tabId, field, date) {
  const parts = await inForm(tabId, (id) => globalThis.__qtsApplyForm.datePartsOf(id), [field.id]).catch(() => null);
  if (!parts?.length) return { ok: false, error: 'the date is no longer on the page' };
  const read = (id) => inForm(tabId, (partId) => globalThis.__qtsApplyForm.datePartValue(partId), [id]).catch(() => null);
  const cursorIn = (id) => inForm(tabId, (partId) => globalThis.__qtsApplyForm.cursorInField(partId), [id]).catch(() => false);
  const digitsOf = (part, number) => String(number).padStart(part === 'year' ? 4 : 2, '0');
  let typed = false;
  for (const { part, id } of parts) {
    const target = part === 'year' ? date.y : part === 'month' ? date.m : (date.d || 1);
    if (!Number.isFinite(target)) continue;
    let now = await read(id);
    if (now === target) continue;
    if (await managerEditedDuringFill(tabId, field)) return { preserved: true };
    const point = await inForm(tabId, (partId) => globalThis.__qtsApplyForm.datePartPoint(partId), [id]).catch(() => null);
    if (!point) return { ok: false, error: `its ${part} box is not on the screen` };
    await realClick(tabId, point);
    await sleep(60);
    // Real key presses go wherever the cursor is: nothing is typed until it is in this part.
    if (!(await cursorIn(id))) return { ok: false, error: `the cursor could not be put in its ${part} box` };
    // A part already holding a number: selected, so the digits replace it.
    if (now !== null) await realKey(tabId, REAL_KEYS.selectAll);
    for (const digit of digitsOf(part, target)) await realCharacter(tabId, digit);
    typed = true;
    await sleep(120);
    now = await read(id);
    if (now !== target) {
      // Stepped instead: one arrow press per step from what it shows (an empty part takes a first
      // number with one press up), at most three rounds.
      if (!(await cursorIn(id))) return { ok: false, error: `the cursor could not be put back in its ${part} box` };
      if (now === null) {
        await realKey(tabId, DATE_KEYS.up);
        await sleep(60);
        now = await read(id);
      }
      for (let round = 0; round < 3 && now !== null && now !== target; round += 1) {
        const key = now < target ? DATE_KEYS.up : DATE_KEYS.down;
        for (let press = Math.min(Math.abs(target - now), 200); press > 0; press -= 1) await realKey(tabId, key);
        await sleep(100);
        now = await read(id);
      }
    }
    if (now !== target) return { ok: false, error: `its ${part} shows ${now === null ? 'nothing' : digitsOf(part, now)}, not ${digitsOf(part, target)}` };
  }
  // Left with Tab, so the site checks the whole date now (its "Invalid Date" shows at once if any).
  if (typed) {
    await realKey(tabId, DATE_KEYS.tab);
    await sleep(120);
  }
  const value = await inForm(tabId, (id) => globalThis.__qtsApplyForm.dateShown(id), [field.id]).catch(() => '');
  return { ok: true, value };
}

// ---- Workday's grouped prompt lists (2026-12-07, the Manager on Flowable: "job boards, then linkedin") ----
// The list opens on groups ("Job Boards", "Website"…) whose own choices ("Job Boards - LinkedIn") show when the group
// is clicked; clicking a group picks nothing. Read: each group opened in turn and its choices noted with it, then the
// list closed (Tab: Workday ignores Escape), so the AI gets the real choices. Fill: the box clicked, the choice's
// group, then the choice: real clicks only, nothing typed.
const workdayPromptTitleOf = (tabId, field) => inForm(tabId, (id) => globalThis.__qtsApplyForm.workdayPromptTitle?.(id) ?? null, [field.id]).catch(() => null);
const workdayPromptRows = (tabId, field) => inForm(tabId, (id) => globalThis.__qtsApplyForm.workdayPromptRead?.(id) ?? null, [field.id]).catch(() => null);
const workdayPromptPointOf = (tabId, field, text) => inForm(tabId, (id, row) => globalThis.__qtsApplyForm.workdayPromptPoint?.(id, row) ?? null, [field.id, text]).catch(() => null);
const squashWords = (text) => String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** The box's Workday list open at its top level (opened with a click, a group left with its back arrow). */
async function workdayPromptOpenTop(tabId, field) {
  let title = await workdayPromptTitleOf(tabId, field);
  if (title === null) {
    const box = await inForm(tabId, (id) => globalThis.__qtsApplyForm.boxOf(id), [field.id]).catch(() => null);
    if (!box) return false;
    await realClick(tabId, box);
    for (let waited = 0; waited < 2000 && title === null; waited += 150) {
      await sleep(150);
      title = await workdayPromptTitleOf(tabId, field);
    }
  }
  for (let steps = 0; title && steps < 3; steps += 1) {
    const back = await workdayPromptPointOf(tabId, field, 'back');
    if (!back) return false;
    await realClick(tabId, back);
    const from = title;
    for (let waited = 0; waited < 1500 && title === from; waited += 150) {
      await sleep(150);
      title = await workdayPromptTitleOf(tabId, field);
    }
  }
  return title === '';
}

/** One group of the open list opened (its title shown above its choices); false when it did not open. */
async function workdayPromptEnter(tabId, field, group) {
  const point = await workdayPromptPointOf(tabId, field, group);
  if (!point) return false;
  await realClick(tabId, point);
  for (let waited = 0; waited < 2000; waited += 150) {
    await sleep(150);
    const title = await workdayPromptTitleOf(tabId, field);
    if (title && squashWords(title) === squashWords(group)) return true;
  }
  return false;
}

/**
 * The list closed as a person moves on: Tab from its search box (2026-12-07: Workday ignores Escape, and Tab closes
 * it only from the box, so the cursor is put there first with a click on the box; the list stays open meanwhile).
 */
async function workdayPromptClose(tabId, field) {
  if ((await workdayPromptTitleOf(tabId, field)) === null) return;
  const cursorIn = () => inForm(tabId, (id) => globalThis.__qtsApplyForm.cursorInField(id), [field.id]).catch(() => false);
  if (!(await cursorIn())) {
    const box = await inForm(tabId, (id) => globalThis.__qtsApplyForm.boxOf(id), [field.id]).catch(() => null);
    if (box) {
      await realClick(tabId, box);
      for (let waited = 0; waited < 500 && !(await cursorIn()); waited += 100) await sleep(100);
    }
  }
  if (await cursorIn()) await realKey(tabId, REAL_KEYS.tab).catch(() => {});
  for (let waited = 0; waited < 600; waited += 150) {
    await sleep(150);
    if ((await workdayPromptTitleOf(tabId, field)) === null) return;
  }
  await realEscape(tabId);
}

/**
 * Every choice of a Workday prompt list, its groups opened in turn: { options, groups: { choice: its group } }, or
 * null (not a Workday list, a list too long to read: a search list such as a school or a phone code).
 */
async function readWorkdayPrompt(tabId, field, stop = null) {
  try {
    if (!(await workdayPromptOpenTop(tabId, field))) return null;
    const top = await workdayPromptRows(tabId, field);
    if (!top?.items?.length || top.partial) return null;
    const options = top.items.filter((item) => !item.group).map((item) => item.text);
    const groups = {};
    const allGroups = top.items.filter((item) => item.group);
    // Every group opened and read whole, or the read is partial (2026-12-07: one group of six read was remembered as
    // the whole list, and the AI got only "Contacted by Recruiter" choices).
    let complete = allGroups.length <= 12;
    for (const group of allGroups.slice(0, 12)) {
      if (stop && await stop()) throw new ApplyStop('Stopped.', { skip: false, keepTab: false });
      if (!(await workdayPromptEnter(tabId, field, group.text))) { complete = false; continue; }
      const inside = await workdayPromptRows(tabId, field);
      if (!inside?.items?.length || inside.partial) complete = false;
      // (A group inside a group is not read: none seen yet.)
      for (const choice of inside?.items || []) {
        if (choice.group) { complete = false; continue; }
        if (options.includes(choice.text)) continue;
        options.push(choice.text);
        groups[choice.text] = group.text;
      }
      if (!(await workdayPromptOpenTop(tabId, field))) { complete = false; break; }
    }
    diag('workday-prompt-read', { question: String(field.label || '').slice(0, 80), groups: Object.keys(groups).length ? new Set(Object.values(groups)).size : 0, options: options.length, complete });
    return options.length ? { options, groups, partial: !complete } : null;
  } finally {
    await workdayPromptClose(tabId, field);
  }
}

/**
 * One choice picked in a Workday prompt list with real clicks: at the top level, or inside its group (the group the
 * read noted, else the group whose name starts it: "Job Boards" for "Job Boards - LinkedIn"). { ok } | { preserved }
 * | { ok: false, choices } (then the search goes on as before).
 */
// A choice saying someone else brought the candidate ("Contacted by Recruiter", "Referral"), and one naming a job ad.
const WORKDAY_OTHERS_DID = /\b(contacted|recruiter|reached out|referr\w*|in-?mail|sourced|headhunt\w*|approached|agency|staffing|employee)\b/i;
const WORKDAY_JOB_AD = /\bjob\s*(post\w*|ad\w*|boards?|listing|sites?)|\bposting\b|\badvert\w*/i;
// Groups looked in first for an answer that is no choice's exact text (2026-12-07, the Manager: "job boards, then
// linkedin"): job boards and job sites, then online and social media, then websites and career pages, then the rest.
const workdayGroupRank = (name) => (/\bjob\s*(boards?|sites?|portals?)\b/i.test(name) ? 0 : /\b(online|internet|social)\b/i.test(name) ? 1
  : /\b(web\s*site|career)/i.test(name) ? 2 : WORKDAY_OTHERS_DID.test(name) ? 4 : 3);

async function pickWorkdayPrompt(tabId, field, wanted) {
  const text = String(wanted ?? '').trim();
  if (!text) return { ok: false };
  if (await managerEditedDuringFill(tabId, field)) return { preserved: true };
  let shown = [];
  // The row for the answer: its exact text, else (an answer such as "LinkedIn") the one choice holding it, a job ad's
  // before one saying someone else brought the candidate ("LinkedIn - Job Posting" before "LinkedIn - Contacted").
  const wantedWords = squashWords(text);
  const rowFor = (items) => {
    const leaves = (items || []).filter((item) => !item.group);
    const same = leaves.find((item) => squashWords(item.text) === wantedWords);
    if (same || wantedWords.length < 3) return same || null;
    const holding = leaves.filter((item) => squashWords(item.text).includes(wantedWords));
    const own = holding.filter((item) => !WORKDAY_OTHERS_DID.test(item.text));
    const pool = own.length ? own : holding;
    return pool.find((item) => WORKDAY_JOB_AD.test(item.text)) || pool[0] || null;
  };
  try {
    if (!(await workdayPromptOpenTop(tabId, field))) return { ok: false };
    const top = await workdayPromptRows(tabId, field);
    let target = rowFor(top?.items);
    shown = (top?.items || []).filter((item) => !item.group).map((item) => item.text);
    if (!target) {
      // The group the read noted for this choice, else the group whose name starts it ("Job Boards" for "Job Boards -
      // LinkedIn"), else the groups in the order above: each opened until one holds the answer (at most 8).
      const groupsShown = (top?.items || []).filter((item) => item.group).map((item) => item.text);
      const noted = field.promptGroups && field.promptGroups[text];
      const named = groupsShown.filter((name) => wantedWords.startsWith(squashWords(name))).sort((a, b) => b.length - a.length)[0];
      const order = noted || named ? [noted || named] : [...groupsShown].sort((a, b) => workdayGroupRank(a) - workdayGroupRank(b));
      for (const group of order.slice(0, 8)) {
        if (!(await workdayPromptEnter(tabId, field, group))) continue;
        const inside = await workdayPromptRows(tabId, field);
        target = rowFor(inside?.items);
        if (target) break;
        shown = [...shown, ...(inside?.items || []).filter((item) => !item.group).map((item) => item.text)];
        if (!(await workdayPromptOpenTop(tabId, field))) break;
      }
      if (!target) return { ok: false, choices: shown };
    }
    if (await managerEditedDuringFill(tabId, field)) return { preserved: true };
    const point = await workdayPromptPointOf(tabId, field, target.text);
    if (!point) return { ok: false, choices: shown };
    await realClick(tabId, point);
    for (let waited = 0; waited < 2000; waited += 150) {
      await sleep(150);
      if (await inForm(tabId, (id, value) => globalThis.__qtsApplyForm.choiceShown(id, value), [field.id, target.text]).catch(() => false)) {
        diag('workday-prompt-pick', { question: String(field.label || '').slice(0, 80), ok: true });
        return { ok: true };
      }
    }
    diag('workday-prompt-pick', { question: String(field.label || '').slice(0, 80), ok: false });
    return { ok: false, choices: shown };
  } finally {
    await workdayPromptClose(tabId, field);
  }
}

/**
 * One answer into a suggestion box: { ok } or { ok: false, error, pickYourself, choices }. A box
 * whose list closed under QTS (the site redrew that part of the form meanwhile: Oracle reloads its
 * address and phone rows after a Country pick) gets one more try after a short wait.
 */
// A ceiling on one box's searching (all its tries and the second round): a slow site search past it
// goes to the answer's fallback ("Other", the list's own words) or to the Manager.
const SUGGESTION_BUDGET_MS = 12000;

async function realSuggestionOne(tabId, field, wanted) {
  // An address, city, location or country (2026-11-30, the Manager's rule): ONE try. "City, Country"
  // pasted whole, Enter at once, the dropdown's match clicked if one shows. No in-page try before it, no
  // second round after it.
  if (field.oneTry) return realSuggestionOnce(tabId, { ...field, enterAtOnce: true }, wanted);
  // A chosen chip already holding the answer (Workday's Country Phone Code shows "Romania (+40)" for "+40",
  // set by the site from the Country, 2026-12-06): nothing typed or searched (was 1-3 s per form).
  const pills = await inForm(tabId, (id) => globalThis.__qtsApplyForm.pillsOf?.(id) ?? null, [field.id]).catch(() => null);
  // (A skills box: only a chip that is this skill, "Magento Go" is not "Go", 2026-12-06; noted as QTS's.)
  if (Array.isArray(pills) && field.multiple === true) {
    if (await inForm(tabId, (id, value) => globalThis.__qtsApplyForm.noteOwnChips?.(id, [value]) ?? 0, [field.id, wanted]).catch(() => 0)) return { ok: true };
  } else if (Array.isArray(pills) && pills.some((pill) => showsAnswer(pill, wanted))) return { ok: true };
  // A Workday prompt list (2026-12-07, the Manager: "job boards, then linkedin"): its choice clicked, inside its group
  // when it has one; nothing typed. Not found there: the search below, as before.
  if (field.workdayPrompt && field.multiple !== true) {
    const picked = await pickWorkdayPrompt(tabId, field, wanted);
    if (picked.ok || picked.preserved) return picked;
  }
  // Inside the page first (2026-11-30): the text set, its suggestion clicked (or Enter) by events in the
  // page; taken = done. Not taken: the box was emptied again and real input goes on as before.
  const key = await inPageKey(tabId, 'search');
  if (inPageWorth(key)) {
    if (await managerEditedDuringFill(tabId, field)) return { preserved: true };
    const inPage = await inForm(tabId, (id, text) => globalThis.__qtsApplyForm.suggestInPage?.(id, text) ?? null, [field.id, wanted]).catch(() => null);
    noteInPage(key, 'search', inPage);
    if (inPage?.ok) return { ok: true };
  }
  const deadline = Date.now() + SUGGESTION_BUDGET_MS;
  const first = await realSuggestionOnce(tabId, field, wanted, deadline);
  // Not when the list answered (it showed choices, or said it found nothing): the same search again
  // finds the same; the answer's fallback ("Other", the list's own words) comes next instead.
  if (first.preserved || first.ok || !first.pickYourself || first.choices?.length || first.listAnswered || deadline - Date.now() < 4000) return first;
  // (2026-11-29: was a fixed 1.5 s) Until the site has finished redrawing that part of the form: still
  // for 0.3 s, at most 1.5 s as before.
  await inForm(tabId, () => globalThis.__qtsApplyForm.settled({ quietMs: 300, maxMs: 1500 })).catch(() => sleep(1500));
  return realSuggestionOnce(tabId, field, wanted, deadline);
}

async function realSuggestionOnce(tabId, field, wanted, deadline = Date.now() + SUGGESTION_BUDGET_MS) {
  if (await managerEditedDuringFill(tabId, field)) return { preserved: true };
  const id = field.id;
  // (Accents aside, 2026-12-07: Greenhouse shows "Braşov" with ş for the profile's "Brașov" with ș.)
  const squash = (text) => String(text).normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  // Already holding this answer: left as it is.
  const before = await inForm(tabId, (fieldId) => globalThis.__qtsApplyForm.shownValue(fieldId), [id]).catch(() => '');
  // (field.searchText, 2026-12-07: the shortest of the AI's wordings that the best one contains, "LinkedIn" for
  // "LinkedIn - Job Posting": the ONE search uses it, and the pick looks for the best wording first, then for it.)
  const search = field.searchText && squash(field.searchText) !== squash(wanted) ? String(field.searchText) : null;
  if (before && (squash(before) === squash(wanted) || (search && squash(before) === squash(search)))) return { ok: true };
  if (await inForm(tabId, (fieldId, text) => globalThis.__qtsApplyForm.choiceShown(fieldId, text), [id, wanted]).catch(() => false)) return { ok: true };
  if (search && await inForm(tabId, (fieldId, text) => globalThis.__qtsApplyForm.choiceShown(fieldId, text), [id, search]).catch(() => false)) return { ok: true };
  // One search with the answer, then the pick from what the box shows (2026-11-29, the Manager's rule:
  // no second search with its first word). A phone code list, searched only by country name, keeps a
  // search by its longest word: "+40 (Romania)" from "Romania" (Oracle).
  const tries = [search || wanted];
  const longest = String(wanted).split(/[\s,;/()[\]+]+/).filter((word) => /\p{L}{4,}/u.test(word)).sort((a, b) => b.length - a.length)[0];
  if (!field.oneTry && isPhoneCodeList(field) && longest && !tries.some((text) => squash(text) === squash(longest))) tries.push(longest);
  let seen = [];
  // The list answered at least one search (choices, or "nothing found"): no second round needed.
  let listAnswered = false;
  // Test-only trace (self.__qtsListDebug set by a test): what each try saw.
  const trace = (entry) => { if (Array.isArray(self.__qtsListDebug)) self.__qtsListDebug.push({ label: String(field.label || '').slice(0, 30), wanted, ...entry }); };
  for (const text of tries) {
    if (await managerEditedDuringFill(tabId, field)) return { preserved: true };
    if (Date.now() > deadline) break;
    const box = await inForm(tabId, (fieldId) => globalThis.__qtsApplyForm.boxOf(fieldId), [id]).catch(() => null);
    if (!box) return { ok: false, error: 'the box is not on the screen: pick it yourself', pickYourself: true };
    // A list left open (an earlier look at its choices) is closed first: on a list that a click
    // toggles (Oracle's cx-select), the click below would close it instead of opening it.
    if (await inForm(tabId, (fieldId) => globalThis.__qtsApplyForm.listOpen?.(fieldId), [id]).catch(() => false)) {
      await realEscape(tabId);
      // (2026-11-29: was a fixed 0.25 s) Until the list says it is closed, at most 0.25 s as before.
      for (let waited = 0; waited < 250; waited += 50) {
        await sleep(50);
        if (!(await inForm(tabId, (fieldId) => globalThis.__qtsApplyForm.listOpen?.(fieldId), [id]).catch(() => false))) break;
      }
    }
    await inForm(tabId, () => globalThis.__qtsApplyForm.markShownChoices()).catch(() => false);
    // What already shows the answer's text before the list opens is never taken for its option.
    await inForm(tabId, (value) => globalThis.__qtsApplyForm.markAnswerTargets?.(value) ?? 0, [wanted]).catch(() => 0);
    await realClick(tabId, box);
    // (2026-11-29: was a fixed 0.25 s) Until the cursor is in the box, at most 0.25 s as before; the check
    // right below still decides.
    for (let waited = 0; waited < 250; waited += 50) {
      await sleep(50);
      if (await inForm(tabId, (fieldId) => globalThis.__qtsApplyForm.cursorInField(fieldId), [id]).catch(() => false)) break;
    }
    // Real input goes wherever the cursor is: never into another question.
    if (!(await inForm(tabId, (fieldId) => globalThis.__qtsApplyForm.cursorInField(fieldId), [id]).catch(() => false))) {
      return { ok: false, error: 'the cursor could not be put in this box: pick it yourself', pickYourself: true };
    }
    // The list opened by the click may show the answer already (Oracle's phone code lists "+40 (Romania)"
    // first, and its search finds nothing for "+40"): picked there, nothing typed.
    // A list loaded from the site's server the first time it opens (Oracle) is given up to 2 s to show.
    let choice = null;
    if (text === tries[0]) {
      for (let waited = 0; waited <= 2000; waited += 250) {
        // (Also an option the site marks as nothing at all: the element that newly shows exactly the
        // answer's text, 2026-11-29: "Immediately available" in a plain list under a search box.)
        choice = await inForm(tabId, (fieldId, value, other) => globalThis.__qtsApplyForm.suggestionChoiceBox(fieldId, value, true)
          || globalThis.__qtsApplyForm.answerOptionBox?.(fieldId, value)
          || (other ? globalThis.__qtsApplyForm.suggestionChoiceBox(fieldId, other, true) : null) || null, [id, wanted, search]).catch(() => null);
        if (choice) break;
        const look = await inForm(tabId, (fieldId) => ({ showing: globalThis.__qtsApplyForm.suggestionTexts(fieldId).length, open: globalThis.__qtsApplyForm.listOpen?.(fieldId) || false }), [id]).catch(() => null);
        if (look?.showing) break;
        // No list opened by the click (a box that searches only once typed, Workday's skills): no 2 s
        // wait for one (2026-11-29). A list that says it is open (still loading, Oracle) keeps its 2 s.
        if (waited >= 250 && !look?.open) break;
        await sleep(250);
      }
    }
    trace({ text, open: await inForm(tabId, (fieldId) => globalThis.__qtsApplyForm.listOpen?.(fieldId), [id]).catch(() => null), shown: (await inForm(tabId, (fieldId) => globalThis.__qtsApplyForm.suggestionTexts(fieldId), [id]).catch(() => [])).slice(0, 3), exact: Boolean(choice) });
    if (await managerEditedDuringFill(tabId, field)) return { preserved: true };
    // A box that searches or adds a tag only on Enter ("Type to Add Skills", "Press Enter to add";
    // Workday's School and Field of Study too): Enter right after typing (2026-11-29, the Manager: "after
    // fill, press Enter quickly"). Any other search box gets Enter as soon as its list says it found
    // nothing ("No Items.") or shows nothing at all. Never a second Enter; never a form sent by it
    // (guardImplicitSubmit); only when the cursor is in this box.
    const hint = choice ? false : await inForm(tabId, (fieldId) => globalThis.__qtsApplyForm.enterHint?.(fieldId) || false, [id]).catch(() => false);
    const enterFirst = !choice && (field.enterAtOnce === true || Boolean(hint));
    // (Workday's prompt boxes, 'now': Enter at once, the list is not waited for, 2026-12-06.)
    const enterNow = hint === 'now';
    let enterAt = -1;
    const pressEnter = async (at) => {
      if (enterAt >= 0) return false;
      enterAt = at;
      if (!(await inForm(tabId, (fieldId) => globalThis.__qtsApplyForm.cursorInField(fieldId), [id]).catch(() => false))) return false;
      await inForm(tabId, (ms) => globalThis.__qtsApplyForm.guardImplicitSubmit?.(ms) ?? false, [900]).catch(() => false);
      await realKey(tabId, REAL_KEYS.enter);
      trace({ text, enter: true });
      return true;
    };
    if (!choice) {
      // Text left in the box (Workday keeps the last search after a pick, 2026-12-06: "Terraform" + "Ansible"
      // searched "TerraformAnsible"): removed first. Only text: the box shows the answer was checked above.
      const left = await inForm(tabId, (fieldId) => globalThis.__qtsApplyForm.boxValue?.(fieldId) ?? '', [id]).catch(() => '');
      if (left) {
        await realKey(tabId, REAL_KEYS.selectAll).catch(() => {});
        await realKey(tabId, REAL_KEYS.backspace).catch(() => {});
      }
      await realPasteText(tabId, text);
    }
    // (2026-12-01, Lever's location) Enter while the list still says "Loading" empties the box: the
    // list is waited for first (at most 3 s), and a match it shows by then is clicked instead of Enter.
    // Still one try: the text is typed once.
    if (enterFirst && !choice && !enterNow) {
      for (let waited = 0; waited < 3000; waited += 250) {
        const look = await inForm(tabId, (fieldId, value, other) => ({
          choice: globalThis.__qtsApplyForm.suggestionChoiceBox(fieldId, value) || (other ? globalThis.__qtsApplyForm.suggestionChoiceBox(fieldId, other) : null) || null,
          loading: globalThis.__qtsApplyForm.listLoading?.(fieldId) || false,
          nothing: globalThis.__qtsApplyForm.listSaysNothing?.(fieldId) || false,
        }), [id, wanted, search]).catch(() => null);
        if (look?.choice) { choice = look.choice; break; }
        if (look?.nothing) break;
        // (A list that starts loading only after a pause, Lever ~0.4 s and slower while it reads a
        // résumé: given 1.5 s to show it; while it says "Loading", waited for.)
        if (!look?.loading && waited >= 1500) break;
        await sleep(250);
      }
    }
    if (enterFirst && !choice) await pressEnter(0);
    // Up to 6 s while the list shows nothing yet (some come from the site's server the first time,
    // Oracle's cx-select); done at once when it says it found nothing, and once it has shown the same
    // choices without this answer for a moment (about 1 s): the search is answered.
    let lastShown = '';
    let sameFor = 0;
    for (let waited = 0; waited < 6000 && !choice && Date.now() < deadline; waited += 300) {
      await sleep(300);
      // A tag box that took the text itself on Enter (the box emptied, a chip with it shown): done. Looked at
      // before the list (2026-12-06: Workday picks its only result itself on Enter; clicking it again undoes it).
      if (enterAt >= 0 && await inForm(tabId, (fieldId, value) => globalThis.__qtsApplyForm.enterTook?.(fieldId, value) || false, [id, text]).catch(() => false)) return { ok: true };
      choice = await inForm(tabId, (fieldId, value, other) => globalThis.__qtsApplyForm.suggestionChoiceBox(fieldId, value)
        || globalThis.__qtsApplyForm.answerOptionBox?.(fieldId, value)
        || (other ? globalThis.__qtsApplyForm.suggestionChoiceBox(fieldId, other) : null) || null, [id, wanted, search]).catch(() => null);
      if (choice) break;
      const look = await inForm(tabId, (fieldId) => ({ nothing: globalThis.__qtsApplyForm.listSaysNothing?.(fieldId) || false, shown: globalThis.__qtsApplyForm.suggestionTexts(fieldId).join('|'), loading: globalThis.__qtsApplyForm.listLoading?.(fieldId) || false }), [id]).catch(() => null);
      // Nothing found for the typed text, or nothing shown yet after about 2.4 s and not loading: Enter, once.
      // (2026-12-07: was 0.6 s; Greenhouse's location list shows its places after ~1.5 s, its "Loading..." comes
      // and goes, and an Enter before them emptied the box: "no suggestion for Brașov, Romania".)
      if (enterAt < 0 && (look?.nothing || (!look?.shown && !look?.loading && waited >= 2100))) { await pressEnter(waited); continue; }
      if (look?.nothing && waited - Math.max(enterAt, 0) >= 600) { listAnswered = true; break; }
      if (look?.shown) {
        listAnswered = true;
        sameFor = look.shown === lastShown ? sameFor + 1 : 0;
        lastShown = look.shown;
        if (sameFor >= 2 && waited >= 900) break;
      }
    }
    if (!choice) {
      const shown = await inForm(tabId, (fieldId) => globalThis.__qtsApplyForm.suggestionTexts(fieldId), [id]).catch(() => []);
      trace({ text, afterTyping: (shown || []).slice(0, 3), value: await inForm(tabId, (fieldId) => globalThis.__qtsApplyForm.boxValue?.(fieldId), [id]).catch(() => null) });
      seen = [...new Set([...seen, ...(shown || [])])];
      continue;
    }
    await realClick(tabId, choice);
    // (2026-11-29: was a fixed 0.4 s) Until the box shows the pick (its value or a chip); the checks below decide
    // either way. At most 1.5 s (2026-12-07: Ashby's Location set "Brașov, Romania" later than 0.4 s after the
    // click, and the pick was taken for a miss and cleared).
    for (let waited = 0; waited < 1500; waited += 100) {
      await sleep(100);
      const look = await inForm(tabId, (fieldId, value) => ({ value: globalThis.__qtsApplyForm.shownValue(fieldId), chip: globalThis.__qtsApplyForm.choiceShown(fieldId, value) }), [id, choice.text]).catch(() => null);
      const shownNow = squash(look?.value || '');
      const pickedNow = squash(choice.text);
      if (look?.chip || (shownNow && (shownNow.includes(pickedNow) || (shownNow.length >= 2 && pickedNow.includes(shownNow))))) break;
    }
    trace({ text, clicked: choice.text, at: [choice.x, choice.y], value: await inForm(tabId, (fieldId) => globalThis.__qtsApplyForm.boxValue?.(fieldId), [id]).catch(() => null), shownValue: await inForm(tabId, (fieldId) => globalThis.__qtsApplyForm.shownValue(fieldId), [id]).catch(() => null) });
    const now = await inForm(tabId, (fieldId) => globalThis.__qtsApplyForm.shownValue(fieldId), [id]).catch(() => '');
    const [held, picked] = [squash(now), squash(choice.text)];
    if (held && (held.includes(picked) || (held.length >= 2 && picked.includes(held)))) return { ok: true };
    if (await inForm(tabId, (fieldId, value) => globalThis.__qtsApplyForm.choiceShown(fieldId, value), [id, choice.text]).catch(() => false)) return { ok: true };
    // The box's own text, without the words around it: Oracle's phone code holds "+40" for
    // "+40 (Romania)" and shows "+40 Country code". (Never a chips box, 2026-12-06: Workday keeps the search
    // text "Python" after a click that missed, no chip was added, and it counted as picked.)
    const chipsBox = await inForm(tabId, (fieldId) => Array.isArray(globalThis.__qtsApplyForm.pillsOf?.(fieldId)), [id]).catch(() => false);
    const own = chipsBox ? '' : squash(await inForm(tabId, (fieldId) => globalThis.__qtsApplyForm.boxValue?.(fieldId), [id]).catch(() => ''));
    if (own.length >= 2 && (own === picked || picked.startsWith(own))) return { ok: true };
  }
  // No suggestion: clear only the automation's text, never a newer manual edit.
  if (await managerEditedDuringFill(tabId, field)) return { preserved: true };
  // (Only text in the box: Backspace in an empty Workday box removes its last chip, an earlier skill.)
  const leftText = await inForm(tabId, (fieldId) => globalThis.__qtsApplyForm.boxValue?.(fieldId) ?? null, [id]).catch(() => null);
  if (leftText !== '') {
    await realKey(tabId, REAL_KEYS.selectAll).catch(() => {});
    await realKey(tabId, REAL_KEYS.backspace).catch(() => {});
  }
  await realEscape(tabId);
  await inForm(tabId, (fieldId) => globalThis.__qtsApplyForm.clearField(fieldId), [id]).catch(() => false);
  return { ok: false, error: `no suggestion for "${String(wanted).slice(0, 80)}": pick it yourself`, pickYourself: true, choices: seen.slice(0, 300), listAnswered };
}

/** Each answer (a skills box takes several) into a suggestion box with real input. */
async function realSuggestionFill(tabId, field, value) {
  const values = [].concat(value).map((entry) => String(entry ?? '').trim()).filter(Boolean);
  if (!values.length) return { ok: false, error: 'no answer' };
  try {
    // A box taking several (skills, 2026-12-06): one the site's list does not have is left out and the
    // others still added; it fails only when none took.
    const several = field.multiple === true && values.length > 1;
    let firstMiss = null;
    let took = 0;
    let box = field;
    // Workday's skills box (2026-12-06): the chips its own reading of the résumé added ("Magento Go" for "Go")
    // that are none of the candidate's skills are removed first; never in a box the Manager changed.
    if (several && !field.managerChanged) {
      for (let removed = 0; removed < 12; removed += 1) {
        const charm = await inForm(tabId, (fieldId, list) => globalThis.__qtsApplyForm.strangeChipDelete?.(fieldId, list) ?? null, [field.id, values]).catch(() => null);
        if (Array.isArray(self.__qtsListDebug)) self.__qtsListDebug.push({ label: String(field.label || '').slice(0, 30), removeChip: charm?.text || 'none' });
        if (!charm) break;
        await realClick(tabId, charm);
        await sleep(400);
      }
    }
    for (const wanted of values) {
      const result = await realSuggestionOne(tabId, box, wanted);
      if (Array.isArray(self.__qtsListDebug)) self.__qtsListDebug.push({ label: String(field.label || '').slice(0, 30), wanted, result: result.ok ? 'ok' : result.preserved ? 'preserved' : String(result.error || 'failed').slice(0, 80) });
      if (result.preserved || (!result.ok && !several)) return result;
      if (result.ok) took += 1;
      else firstMiss ||= result;
      // (Noted as QTS's own: a chip Workday added is no answer, see isUnanswered.)
      if (result.ok) await inForm(tabId, (fieldId, value) => globalThis.__qtsApplyForm.noteOwnChips?.(fieldId, [value]) ?? 0, [field.id, wanted]).catch(() => 0);
      // (A Workday box keeps its last search, and the focus in its open list, 2026-12-06: "AWS" then "Azure"
      // searched "AWSAzure"; Escape does not close it and the list can cover the page around it. Tab, as a
      // person moves on, closes the list and empties the search before the next skill.)
      if (several && await inForm(tabId, (fieldId) => Boolean(globalThis.__qtsApplyForm.pillsOf?.(fieldId)), [box.id]).catch(() => false)) {
        await realKey(tabId, REAL_KEYS.tab).catch(() => {});
        await sleep(250);
        if (Array.isArray(self.__qtsListDebug)) {
          const left = await inForm(tabId, (fieldId) => globalThis.__qtsApplyForm.boxValue?.(fieldId) ?? '', [box.id]).catch(() => '?');
          self.__qtsListDebug.push({ label: String(field.label || '').slice(0, 30), wanted, cleared: 'tab', left });
        }
      }
      // (QTS's own pick moves the focus, and the browser's late "change" from that reads as the Manager's edit,
      // 2026-12-06: Workday's skills stopped after the first. The next ones only add chips, never remove one:
      // no edit check between them.)
      if (several) box = { ...box, managerEditBaseline: undefined };
    }
    if (several && !took && firstMiss) return firstMiss;
    return { ok: true };
  } catch (error) {
    return { ok: false, error: `real input failed (${error instanceof Error ? error.message : error}): pick it yourself`, pickYourself: true };
  }
}

/** One box filled: a suggestion box with real input, any other box by the form engine. */
async function fillBox(tabId, fieldId, value, guard = null) {
  const suggests = value != null && typeof value !== 'boolean'
    && await inForm(tabId, (id) => globalThis.__qtsApplyForm.suggestionBox(id), [fieldId]).catch(() => false);
  if (!suggests) return inForm(tabId, (id, next, guarded) => globalThis.__qtsApplyForm.fillField(id, next, null, guarded), [fieldId, value, guard]).catch(() => null);
  if (await managerEditedDuringFill(tabId, { ...guard, id: fieldId })) return { preserved: true };
  const real = await realSuggestionFill(tabId, { ...guard, id: fieldId }, value);
  if (real.preserved) return real;
  return real.ok ? { ok: true } : { ok: false, error: real.error, choices: real.choices || [], pickYourself: real.pickYourself === true };
}

/** Ticks radio or tick-box options with real clicks on their labels; { ok } or { ok: false, error }. */
async function checkWithRealClick(tabId, field, value) {
  try {
    for (const wanted of [].concat(value).map((entry) => String(entry))) {
      if (await inForm(tabId, (id, text) => globalThis.__qtsApplyForm.optionChecked(id, text), [field.id, wanted])) continue;
      const box = await inForm(tabId, (id, text) => globalThis.__qtsApplyForm.optionBox(id, text), [field.id, wanted]).catch(() => null);
      if (!box) return { ok: false, error: `no option "${wanted}" on the screen` };
      await realClick(tabId, box);
      // (2026-11-29: was a fixed 0.3 s) Until the option shows ticked, at most 0.3 s as before.
      for (let waited = 0; waited < 300; waited += 60) {
        await sleep(60);
        if (await inForm(tabId, (id, text) => globalThis.__qtsApplyForm.optionChecked(id, text), [field.id, wanted]).catch(() => false)) break;
      }
      if (!(await inForm(tabId, (id, text) => globalThis.__qtsApplyForm.optionChecked(id, text), [field.id, wanted]))) {
        return { ok: false, error: `"${wanted}" stayed unticked` };
      }
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, error: `real clicks failed: ${error instanceof Error ? error.message : error}` };
  }
}

/**
 * Each dropdown's choices before anything is filled, with as little interaction as needed:
 * 1. already in the page (read by the scan, nothing opened); 2. opened by a click, then a real
 * click; 3. only when nothing shows, sample searches typed into a search list (collected, never
 * picked; only some of its choices, so the AI may still give its own wording).
 */
// A phone's country-code search list (Greenhouse's "Country code"): QTS knows what it looks for, so it
// searches once for the candidate's country instead of reading the whole list (sample letters with
// waits, then scrolling ~240 countries took many seconds a phone number).
// A saved answer's forms as saved (a confirmed variation is wrapped in normalVariation).
const formsOfRow = (row) => (Array.isArray(row?.variants) ? row.variants : []).map((entry) => entry?.normalVariation || entry).filter(Boolean);

const isPhoneCodeList = (field) => field?.kind === 'combobox' && /^phone country code$/i.test(String(field.label || '').trim());

// ---- The Answer copy's list choices (2026-11-25): fast, and remembered per site ----
// A list's choices are looked at once, quickly: opened with a real click, read as soon as they show
// (about 1 s), closed again; never scrolled or searched letter by letter. A list that shows nothing
// until typed into (a city, school or company search) is "type to search", not read. What was read is
// remembered for this job site and question for 7 days (this Chrome), so the next job there is instant.
const LIST_CHOICES_KEY = 'qtsListChoicesMemory';
const LIST_CHOICES_DAYS = 7;
const LIST_CHOICES_SHOWN = 40;
// Words a list shows instead of choices ("No options", "Type to search", "Loading…").
const NOT_A_CHOICE = /^(no (options|results|matches|items)( found)?|nothing found|type( to search| something| at least)|start typing|please (type|enter)|enter \d+ or more|search(ing)?\b|loading\b|please wait)/i;

const listChoiceKey = (site, label) => `${site}|${self.__qtsApplyAnswers.normalizeQuestionKey(String(label || ''))}`;
async function readListChoiceMemory() {
  const stored = (await chrome.storage.local.get(LIST_CHOICES_KEY).catch(() => ({})))[LIST_CHOICES_KEY];
  return stored && typeof stored === 'object' ? stored : {};
}
async function rememberListChoices(entries) {
  if (!entries.length) return;
  const all = await readListChoiceMemory();
  const fresh = Date.now() - LIST_CHOICES_DAYS * 24 * 3600 * 1000;
  for (const [key, entry] of Object.entries(all)) if (!(entry?.at > fresh)) delete all[key];
  for (const { key, ...entry } of entries) all[key] = { ...entry, at: Date.now() };
  // The newest 400 only.
  const keep = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, 400);
  await chrome.storage.local.set({ [LIST_CHOICES_KEY]: Object.fromEntries(keep) }).catch(() => {});
}

/** One quick look at a list's choices: { options, more, search } (search: nothing shown until typed). */
async function quickListChoices(tabId, field) {
  const state = await inForm(tabId, (id) => globalThis.__qtsApplyForm.fieldStateOf(id), [field.id]).catch(() => null);
  try {
    if (!(await realOpen(tabId, field))) return { options: [], more: false, search: false };
    let shown = [];
    // Read as soon as choices show; a list loading them gets up to 1 s more.
    for (let waited = 0; waited <= 1000; waited += 250) {
      shown = ((await inForm(tabId, (id) => globalThis.__qtsApplyForm.shownChoiceTexts(id), [field.id]).catch(() => [])) || [])
        .map((text) => String(text).replace(/\s+/g, ' ').trim()).filter((text) => text && !NOT_A_CHOICE.test(text));
      if (shown.length) break;
      await sleep(250);
    }
    await realEscape(tabId);
    await sleep(150);
    await inForm(tabId, (id, before) => globalThis.__qtsApplyForm.restoreFieldState(id, before), [field.id, state]).catch(() => false);
    const unique = [...new Set(shown)];
    return { options: unique.slice(0, LIST_CHOICES_SHOWN), more: unique.length > LIST_CHOICES_SHOWN, search: !unique.length };
  } catch {
    return { options: [], more: false, search: false };
  }
}

/**
 * The choices of every empty list on the page that shows none yet, for the panel's Answer copy: what this
 * job site's same question showed before (7 days), the site's own data (Greenhouse), else one quick look
 * per list (at most 15). The phone's country code list is skipped (the phone is filled). Returns
 * { ok, choices: [{ label, options, multiple?, more?, search? }] }.
 */
async function readEmptyListChoices(tabId) {
  const fields = (await inForm(tabId, () => globalThis.__qtsApplyForm.scanForAssist()).catch(() => null)) || [];
  const lists = [];
  for (const field of fields) {
    if (field.hidden || field.disabled || !['combobox', 'menu'].includes(field.kind) || field.options?.length) continue;
    // (The phone's own country-code list, in any of its names: the phone is filled already.)
    if (isPhoneCodeList(field) || /^((phone|telephone|mobile) )?country (phone |calling |dial(l)?ing )?code$|^(phone |telephone )?(dial(l)?ing|calling) code$/i.test(String(field.label || '').trim())) continue;
    if (!(await inForm(tabId, (entry) => globalThis.__qtsApplyForm.isUnanswered(entry), [field]).catch(() => false))) continue;
    lists.push(field);
  }
  if (!lists.length) return { ok: true, choices: [] };
  const site = self.__qtsApplyAnswers.siteKeyOf((await getTab(tabId))?.url || '');
  const found = new Map();
  // 1. Remembered for this site.
  if (site) {
    const memory = await readListChoiceMemory();
    const fresh = Date.now() - LIST_CHOICES_DAYS * 24 * 3600 * 1000;
    for (const field of lists) {
      const known = memory[listChoiceKey(site, field.label)];
      if (known?.at > fresh && (known.search || known.options?.length)) found.set(field.id, { options: known.options || [], more: Boolean(known.more), search: Boolean(known.search) });
    }
  }
  // 2. The site's own data (Greenhouse).
  const open = lists.filter((field) => !found.has(field.id));
  if (open.length) {
    await self.__qtsAutoApplyApi?.addSiteChoices?.(tabId, open)?.catch?.(() => 0);
    for (const field of open) if (field.options?.length) found.set(field.id, { options: field.options.slice(0, LIST_CHOICES_SHOWN), more: field.options.length > LIST_CHOICES_SHOWN, search: false, fromData: true });
  }
  // 3. One quick look at each list still unknown.
  const learned = [];
  for (const field of lists.filter((entry) => !found.has(entry.id)).slice(0, 15)) {
    const look = await quickListChoices(tabId, field);
    if (!look.options.length && !look.search) continue;
    found.set(field.id, look);
    if (site) learned.push({ key: listChoiceKey(site, field.label), options: look.options, more: look.more, search: look.search, ...(field.multiple ? { multiple: true } : {}) });
  }
  await rememberListChoices(learned);
  return {
    ok: true,
    choices: lists.filter((field) => found.has(field.id)).map((field) => {
      const look = found.get(field.id);
      return { label: field.label, options: look.options, ...(field.multiple ? { multiple: true } : {}), ...(look.more ? { more: true } : {}), ...(look.search ? { search: true } : {}) };
    }),
  };
}

async function readComboboxOptions(tabId, fields, stop = null, candidate = null) {
  // React Select lists: all their choices at once from the page's own data, none opened (2026-11-29).
  await reactListOptions(tabId, fields).catch(() => 0);
  // Fields whose box looking at the choices changed (a tag a site created): checked by the Manager.
  const changed = [];
  const keepChoices = (field, read, source) => {
    diag('discovery', { id: field.id, question: String(field.label || '').slice(0, 80), source, options: read?.options?.length || 0, partial: Boolean(read?.partial), changed: Boolean(read?.changed) });
    if (read?.changed) changed.push(field);
    if (!read?.options?.length) return false;
    field.options = read.options;
    field.optionsSource = source;
    // A list that may hold more than was read (scrolling, more than 300, sample searches) is partial,
    // so a choice outside what was read is still searched for instead of refused.
    if (read.partial || read.options.length >= 300) field.optionsPartial = true;
    return true;
  };
  // This company's same list read before (7 days, this Chrome; kept per company on shared job boards):
  // its choices at once, with no opening (2026-11-26, Ask AI faster). A list read now is remembered.
  const site = self.__qtsApplyAnswers.siteKeyOf?.((await getTab(tabId))?.url || '') || '';
  const memory = site ? await readListChoiceMemory() : {};
  const recent = Date.now() - LIST_CHOICES_DAYS * 24 * 3600 * 1000;
  const learned = [];
  for (const field of fields) {
    if (stop && await stop()) throw new ApplyStop('Stopped.', { skip: false, keepTab: false });
    if (field.hidden || field.disabled || field.options?.length) continue;
    // (Never a list that follows another answer: a State or City list changes with the Country chosen.)
    const isList = (field.kind === 'combobox' || (field.kind === 'menu' && field.lazy) || (field.kind === 'text' && field.workdayPrompt === true))
      && !/\b(state|province|region|county|city|town|district|municipality|prefecture|department|area|location)\b/i.test(String(field.label || ''));
    const known = site && isList && !isPhoneCodeList(field) ? memory[listChoiceKey(site, field.label)] : null;
    if (known?.at > recent && known.options?.length && keepChoices(field, { options: known.options, partial: Boolean(known.more) }, 'memory')) {
      // (A Workday list's groups, 2026-12-07: which group holds each choice.)
      if (known.groups && typeof known.groups === 'object') field.promptGroups = known.groups;
      continue;
    }
    const remember = () => {
      if (site && isList && !isPhoneCodeList(field) && field.optionsSource === 'click' && field.options?.length && !field.optionsPartial) {
        learned.push({ key: listChoiceKey(site, field.label), options: field.options.slice(0, LIST_CHOICES_SHOWN), more: field.options.length > LIST_CHOICES_SHOWN, ...(field.multiple ? { multiple: true } : {}),
          ...(field.promptGroups && Object.keys(field.promptGroups).length ? { groups: field.promptGroups } : {}) });
      }
    };
    await readOneList(field);
    remember();
  }
  await rememberListChoices(learned);
  return changed;

  async function readOneList(field) {
    if (isPhoneCodeList(field) && /^\s*\+\d/.test(String(candidate?.phone || ''))) {
      const digits = String(candidate.phone).replace(/\D/g, '');
      const search = (queries) => inForm(tabId, (id, words) => globalThis.__qtsApplyForm.searchComboboxChoices(id, words), [field.id, queries]).catch(() => null);
      // A choice whose "+code" starts the candidate's number.
      const fits = (read) => (read?.options || []).some((text) => {
        const code = String(text).match(/\+\s?(\d{1,4})\b/)?.[1];
        return code && digits.startsWith(code);
      });
      // 1. The candidate's country (one search: "Romania" → "+40 (Romania)").
      const country = String(candidate.country || '').trim();
      let read = country ? await search([country]) : null;
      // 2. A number from another country than the candidate's: its first digits ("+4", "+40", "+402"),
      //    which bring up every code it may start with; the longest that fits is picked.
      if (!fits(read)) {
        if (stop && await stop()) throw new ApplyStop('Stopped.', { skip: false, keepTab: false });
        const byDigits = await search([1, 2, 3].map((length) => `+${digits.slice(0, length)}`));
        if (fits(byDigits)) read = { ...byDigits, options: [...new Set([...(read?.options || []), ...byDigits.options])], changed: Boolean(read?.changed || byDigits.changed) };
      }
      if (fits(read) && keepChoices(field, read, 'search')) return;
      if (stop && await stop()) throw new ApplyStop('Stopped.', { skip: false, keepTab: false });
    }
    // A Workday prompt list (2026-12-07): its groups opened in turn, their choices read (clicks only, nothing picked).
    if (field.kind === 'text' && field.workdayPrompt === true) {
      const read = await readWorkdayPrompt(tabId, field, stop);
      if (read && keepChoices(field, { options: read.options, partial: read.partial }, 'click')) {
        if (Object.keys(read.groups).length) field.promptGroups = read.groups;
      } else {
        // Too long to read (a school, a phone code): its answer is searched when filled, as before.
        field.options = [];
        field.choicesLooked = true;
      }
      return;
    }
    if (field.kind === 'combobox') {
      // (Skipped on a site whose lists ignore simulated clicks: straight to the real click, 2026-11-29.)
      if (!(await realPickFirst(tabId)) && keepChoices(field, await inForm(tabId, (id) => globalThis.__qtsApplyForm.discoverComboboxChoices(id), [field.id]).catch(() => null), 'click')) return;
      if (stop && await stop()) throw new ApplyStop('Stopped.', { skip: false, keepTab: false });
      // A list that ignores simulated events (React Select) opens for a real click.
      if (keepChoices(field, await readChoicesWithRealClick(tabId, field), 'click')) return;
      // Nothing shown when opened: a list that searches as it is typed into (a city, a school, a skill). It is
      // never searched with sample letters typed one by one (2026-12-07, the Manager: "do not typing one by one
      // letter, instead, full filling"): it goes to the AI as "choices unknown", and its answer is pasted whole
      // into it when filled, then picked from what it shows.
      field.options = [];
      field.choicesLooked = true;
    } else if (field.kind === 'menu' && field.lazy) {
      field.options = await inForm(tabId, (id) => globalThis.__qtsApplyForm.readMenuOptions(id), [field.id]).catch(() => []);
      if (field.options?.length) field.optionsSource = 'click';
      else {
        if (stop && await stop()) throw new ApplyStop('Stopped.', { skip: false, keepTab: false });
        keepChoices(field, await readChoicesWithRealClick(tabId, field), 'click');
      }
      field.options ||= [];
      // An optional menu that shows no choices even then is left alone. A required one stays, so a
      // choice it cannot take stops the application rather than sending what it already shows.
      if (!field.options.length && !field.required) field.hidden = true;
    }
  }
}

/**
 * The AI fills every box of the form (2026-12-06, the Manager's decision: "use ai for all filling, not without ai
 * filling … only pdf upload using qts itself"): Auto Apply with its AI on, unless the aiFillsAll feature is off.
 */
function aiFillsAll(application) {
  return application?.apiFlow === true && application.autoAi !== false && self.__qtsRuntimeConfig?.isFeatureEnabled?.('aiFillsAll') === true;
}

/** The answer prompt for a page's open questions: Super Admin's prompt for the AI mode, or the default. */
function answerPromptFor(application, fields) {
  // ChatGPT (2026-11-29, the Manager's choice): the prompt, the job description, the résumé and the
  // questions, the whole of it on every step; no cover letter and no contact details (QTS fills those).
  // AI APIs (Gemini / Groq, the Manager's choice the same day): the prompt, the job description, the
  // résumé and the profile (with the questions); no cover letter either.
  // (The AI fills everything, 2026-12-06: it gets the whole profile, contact details included.)
  const everything = aiFillsAll(application);
  const chatGpt = application.aiMode === 'chatgpt' && application.apiFlow === true;
  const noLetter = application.apiFlow === true;
  return self.__qtsApplyAnswers.buildAnswerPrompt({
    // Auto Apply sends only the context open questions need.
    minimal: application.minimalPrompt === true,
    autoApply: application.minimalPrompt === true,
    apiFlow: application.apiFlow === true,
    noContact: chatGpt && !everything,
    everything,
    profileDetails: application.profileDetails || null,
    template: application.answerPrompt?.template,
    job: application.job,
    candidate: application.candidate,
    resumeText: application.job.resumeText,
    coverLetterText: noLetter ? '' : application.job.coverLetterText,
    fields,
    exchangeRates: application.exchangeRates,
    today: new Date(),
    // The AI fills everything (2026-12-06, the Manager: "for ai calling, not use saved answers"): the prompt
    // alone says how to answer; no saved answer reaches the AI, in the list or in the salary, notice and
    // sponsorship facts.
    savedAnswers: everything ? [] : application.savedAnswers,
  });
}

// The AI that answers open questions, by Super Admin's mode for the Manager: ChatGPT in its tab, or
// Gemini through the QTS server. Everything around it (checks, follow-up, filling, review) is shared.
const aiName = (application) => (application.apiFlow ? 'AI' : application.aiMode === 'gemini' ? 'Gemini' : 'ChatGPT');

// Auto Apply's limit of AI requests per application (application.aiBudget): past it, open questions
// stay for the Manager.
// (Per step since 2026-12-01: the limit was for the whole application, so a long multi-step form could use
// it up on its first steps and its last steps got no AI at all. A ceiling for the whole application stays,
// so a form that never settles cannot spend calls without end.)
const AI_REQUESTS_PER_APPLICATION = 100;
function spendAiRequest(application) {
  const step = application.aiStep ?? 0;
  application.aiCallsByStep ||= {};
  const onStep = application.aiCallsByStep[step] || 0;
  if (application.aiBudget && onStep >= application.aiBudget) {
    throw new Error(`the limit of ${application.aiBudget} AI requests for this step is reached`);
  }
  if ((application.aiCalls || 0) >= AI_REQUESTS_PER_APPLICATION) {
    throw new Error(`the limit of ${AI_REQUESTS_PER_APPLICATION} AI requests for this application is reached`);
  }
  application.aiCallsByStep[step] = onStep + 1;
  application.aiCalls = (application.aiCalls || 0) + 1;
}

// A round's follow-up counts against the limit too; past it, the follow-up is not sent and the
// questions it was for are the Manager's (the round's other answers are kept).
function followUpAllowed(application, needed, fields) {
  try {
    spendAiRequest(application);
    return true;
  } catch (error) {
    noteUnanswered(application, needed.map((entry) => ({ ...entry, reason: error.message })), fields);
    return false;
  }
}

const SITE_SUBMIT_NOTICE = "You clicked the site's Submit: QTS fills nothing more and asks no AI here. Click Submitted when it went through, or Cancel.";

async function askAiForAnswers(application, fields, keepAlive) {
  if (application.siteSubmitClicked) throw new Error('The site\'s Submit was clicked: no AI for this application.');
  if (application.normalApplyAnswers === true) throw new Error('Normal Apply requires manual completion; AI answers are disabled.');
  spendAiRequest(application);
  diag('ai-request', { questions: fields.length, mode: application.aiMode });
  return withAutoApplyAiQueue(application, () => application.aiMode === 'gemini'
    ? askGeminiForAnswers(application, fields)
    : askChatGptForAnswers(application, fields, keepAlive));
}

async function askAiToFix(application, problems, fields, keepAlive) {
  if (application.siteSubmitClicked) throw new Error('The site\'s Submit was clicked: no AI for this application.');
  if (application.normalApplyAnswers === true) throw new Error('Normal Apply requires manual correction; AI repair is disabled.');
  spendAiRequest(application);
  return withAutoApplyAiQueue(application, () => {
    if (application.aiMode !== 'gemini' && application.chatFocus !== undefined) {
      const retryFields = fields.filter(field => problems.some(entry => entry.id === field.id));
      return askChatGptForAutoApply(application, retryFields, keepAlive, self.__qtsApplyAnswers.buildFixPrompt(problems, retryFields, { autoApply: application.minimalPrompt === true, apiFlow: application.apiFlow === true }));
    }
    return application.aiMode === 'gemini'
      ? askGeminiToFix(application, problems, fields)
      : askChatGptToFix(application, problems, fields, keepAlive);
  });
}

// Both providers work on one Auto Apply job at a time. Profile/reusable answers are filled before
// entering this queue, so another open form can make progress while a job waits for its AI turn.
let autoApplyAiQueue = Promise.resolve();
async function withAutoApplyAiQueue(application, request) {
  if (application.chatFocus === undefined) return request();
  const previous = autoApplyAiQueue;
  let release;
  autoApplyAiQueue = new Promise(resolve => { release = resolve; });
  await previous;
  try {
    if (!(await isApplyOn())) throw new Error('Auto Apply was cancelled before its AI turn.');
    if (!activeReviews.has(application.attemptId)) throw new Error('This application ended before its AI turn.');
    return await request();
  } finally { release(); }
}

async function askGemini(application, turns) {
  diag('ai-send', { turns: turns.length, characters: turns.reduce((sum, turn) => sum + String(turn.text || '').length, 0) });
  // A reply that never comes ends as "did not answer" (the Manager writes it, or asks again), never a stall.
  const timeoutMs = application.aiTimeoutMs || APPLY_AI_TIMEOUT_MS;
  const requestOptions = {
    timeoutMs,
    ...(application.aiAbortSignal ? { signal: application.aiAbortSignal } : {}),
  };
  const sent = Date.now();
  let result = await workerApiRequest('POST', '/api/extension/apply/answers', { attemptId: application.attemptId, turns }, requestOptions);
  // Auto Apply (application.aiRetryWaits): a busy key pool (429), an unavailable server (503, 504) or
  // no answer in time is tried again a bounded number of times, waiting longer each time. A failed
  // Gemini call (500, 502: the server already tried its other keys) is not: asking again would only
  // spend the keys' per-minute limits.
  for (const wait of application.aiRetryWaits || []) {
    if (result.success === true || ![0, 429, 503, 504].includes(Number(result._httpStatus) || 0)) break;
    // Every key has used up its day: waiting a minute changes nothing.
    if (application.apiFlow && result.retry === false) break;
    diag('ai-retry', { status: result._httpStatus || 0, waitMs: wait });
    await sleep(wait);
    result = await workerApiRequest('POST', '/api/extension/apply/answers', { attemptId: application.attemptId, turns }, requestOptions);
  }
  diag('ai-reply', { ok: result.success === true, characters: String(result.reply || '').length });
  (application.aiTimings ||= []).push({ phase: 'gemini', ms: Date.now() - sent, ok: result.success === true, status: result._httpStatus || 0 });
  if (result.success !== true) throw new Error(result.message || 'Gemini did not answer.');
  return String(result.reply || '');
}

/** Gemini's checked answers for a page's open questions, with one follow-up that carries the first turns. */
async function askGeminiForAnswers(application, fields) {
  const helpers = self.__qtsApplyAnswers;
  const first = answerPromptFor(application, fields);
  const reply = await askGemini(application, [{ role: 'user', text: first }]);
  application.geminiTurns = [{ role: 'user', text: first }, { role: 'model', text: reply }];
  const { answers, invalid, review } = helpers.parseAnswerReply(reply, fields, { autoApply: application.minimalPrompt === true });
  noteForReview(application, review, fields);
  const needed = invalid;
  if (!needed.length || !followUpAllowed(application, needed, fields)) return answers;
  // A follow-up that fails never throws away the first reply's good answers (2026-11-29).
  try {
    return { ...answers, ...(await askGeminiToFix(application, needed, fields)) };
  } catch (error) {
    if (application.aiAbortSignal?.aborted) throw error;
    noteUnanswered(application, needed.map((entry) => ({ ...entry, reason: `the AI did not answer the second time (${String(error?.message || error).slice(0, 80)})` })), fields);
    return answers;
  }
}

async function askGeminiToFix(application, problems, fields) {
  const helpers = self.__qtsApplyAnswers;
  const retryFields = fields.filter((field) => problems.some((entry) => entry.id === field.id));
  const reply = await askGemini(application, [
    ...(application.geminiTurns || []),
    { role: 'user', text: helpers.buildFixPrompt(problems, retryFields, { autoApply: application.minimalPrompt === true, apiFlow: application.apiFlow === true }) },
  ]);
  const retried = helpers.parseAnswerReply(reply, retryFields, { autoApply: application.minimalPrompt === true });
  noteForReview(application, retried.review, retryFields);
  noteUnanswered(application, retried.invalid, retryFields);
  return retried.answers;
}

/**
 * ChatGPT's checked answers for a page's open questions, asked with Super Admin's answer prompt
 * (or the default), with one fix-up for answers that do not fit their field.
 */
async function askChatGptForAnswers(application, fields, keepAlive) {
  // Auto Apply (application.chatFocus set): its own focus rules, timings, and indication.
  if (application.chatFocus !== undefined) return askChatGptForAutoApply(application, fields, keepAlive);
  // A fresh chat per application; its follow-up goes to the same chat so ChatGPT keeps the context.
  const started = Date.now();
  const chatTabId = await applyChatTab(application.attemptId);
  application.chatTabId = chatTabId;
  diag('chatgpt-tab', { ms: Date.now() - started });
  (application.aiTimings ||= []).push({ phase: 'chatgpt-tab', ms: Date.now() - started });
  const helpers = self.__qtsApplyAnswers;
  const first = answerPromptFor(application, fields);
  const reply = await askChatGpt(chatTabId, application, first, keepAlive);
  const { answers, invalid, review } = helpers.parseAnswerReply(reply, fields, { autoApply: application.minimalPrompt === true });
  noteForReview(application, review, fields);
  const needed = invalid;
  if (!needed.length) return answers;
  return { ...answers, ...(await askChatGptToFix(application, needed, fields, keepAlive)) };
}

// Auto Apply's switch to the ChatGPT tab while it answers ({ attemptId, chatTabId, formTabId, windowId }),
// kept in session storage so the application's tab can be given back after Cancel, Stop all, or a
// restarted worker too.
const AUTO_APPLY_CHAT_SWITCH_KEY = 'qtsAutoApplyChatSwitch';

/**
 * Gives the application's tab back after Auto Apply's switch to ChatGPT, but only while that switch
 * is still Auto Apply's: the ChatGPT tab still the one its window shows (no other tab shown in the
 * last moment) and the application's tab still open. attemptId: only that application's switch.
 * Returns whether the tab was given back.
 */
async function giveBackChatTab(attemptId = null) {
  const held = (await chrome.storage.session.get(AUTO_APPLY_CHAT_SWITCH_KEY))[AUTO_APPLY_CHAT_SWITCH_KEY];
  if (!held || (attemptId != null && held.attemptId !== attemptId)) return false;
  await chrome.storage.session.remove(AUTO_APPLY_CHAT_SWITCH_KEY);
  const [shown] = await chrome.tabs.query({ windowId: held.windowId, active: true }).catch(() => []);
  if (shown?.id !== held.chatTabId || !(await getTab(held.formTabId))) return false;
  await chrome.tabs.update(held.formTabId, { active: true }).catch(() => {});
  return true;
}

// While Auto Apply holds the switch to ChatGPT, another tab shown in the Apply window (the Manager's
// click, or a page) gives way to ChatGPT again after this long: ChatGPT writes fast only when shown.
const AUTO_APPLY_CHAT_KEEP_MS = 1000;

/**
 * Keeps ChatGPT's tab shown in its window until the returned function is called: whenever another
 * tab of that window is shown, ChatGPT's is selected again (only the tab; the window is left as it
 * is), as long as this application still holds the switch. counts.kept: how many times.
 */
function keepChatTabShown(attemptId, chatTabId, windowId, counts) {
  let timer = null;
  const onShown = ({ tabId, windowId: shownIn }) => {
    if (shownIn !== windowId || tabId === chatTabId) return;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const held = (await chrome.storage.session.get(AUTO_APPLY_CHAT_SWITCH_KEY))[AUTO_APPLY_CHAT_SWITCH_KEY];
      if (held?.attemptId !== attemptId || held.chatTabId !== chatTabId || !(await getTab(chatTabId))) return;
      const [shown] = await chrome.tabs.query({ windowId, active: true }).catch(() => []);
      if (!shown || shown.id === chatTabId) return;
      await chrome.tabs.update(chatTabId, { active: true }).catch(() => {});
      counts.kept = (counts.kept || 0) + 1;
    }, AUTO_APPLY_CHAT_KEEP_MS);
  };
  chrome.tabs.onActivated.addListener(onShown);
  return () => {
    clearTimeout(timer);
    chrome.tabs.onActivated.removeListener(onShown);
  };
}

/**
 * Auto Apply's ChatGPT round. With "Focus ChatGPT while answering" on (application.chatFocus), the
 * ChatGPT tab is selected in the Apply window while it is made ready, sent the questions, and
 * answers (Chrome slows down a tab its window does not show), when the application's tab is the one
 * that window shows as the round starts, even if another program (or Chrome window) has the
 * keyboard; until the answer is in, any other tab shown in that window gives way to ChatGPT again
 * (keepChatTabShown). Only the tab changes: no window is brought to the front or given the
 * keyboard. The application's tab comes back afterwards (answered, failed, timed out, or stopped)
 * through giveBackChatTab. Off: ChatGPT works behind the application. Each round's times (making
 * the tab ready, sending, answering, parsing) and where the Manager was (the window focused or not,
 * at the start and the end) are kept in application.aiTimings; application.onAi hears when it
 * starts and ends.
 */
let autoApplyChatQueue = Promise.resolve();
// Ask AI rounds waiting for or using ChatGPT in this Chrome now.
let chatGptAsks = 0;
async function askChatGptForAutoApply(application, fields, keepAlive, correction = '') {
  const previous = autoApplyChatQueue;
  let release;
  autoApplyChatQueue = new Promise(resolve => { release = resolve; });
  chatGptAsks += 1;
  try {
    await previous;
    if (!(await isApplyOn())) throw new Error('Auto Apply was cancelled before its ChatGPT turn.');
    if (!activeReviews.has(application.attemptId)) throw new Error('This application ended before its ChatGPT turn.');
    return await askChatGptForAutoApplyRound(application, fields, keepAlive, correction);
  } finally { chatGptAsks -= 1; release(); }
}

/**
 * The job's fresh ChatGPT chat opened in advance (2026-11-29), as soon as QTS reaches its form, behind
 * the job's tab: Ask AI then types into a chat that is already loaded. Only while no other job here is
 * using ChatGPT (it never takes the tab from an answer under way), through the same queue as Ask AI.
 */
async function prepareChatGptInAdvance(application) {
  if (application.aiMode !== 'chatgpt' || application.chatFocus === undefined || application.chatPrepared) return;
  application.chatPrepared = true;
  if (chatGptAsks > 0) return;
  const previous = autoApplyChatQueue;
  let release;
  autoApplyChatQueue = new Promise(resolve => { release = resolve; });
  try {
    await previous;
    if (chatGptAsks > 0 || !(await isApplyOn()) || !activeReviews.has(application.attemptId)) return;
    const started = Date.now();
    application.chatTabId = await applyChatTab(application.attemptId);
    diag('chatgpt-prepared', { attempt: String(application.attemptId).slice(0, 8), ms: Date.now() - started });
  } catch (error) {
    diag('chatgpt-prepare-failed', { error: String(error instanceof Error ? error.message : error).slice(0, 160) });
  } finally { release(); }
}

async function askChatGptForAutoApplyRound(application, fields, keepAlive, correction = '') {
  const helpers = self.__qtsApplyAnswers;
  const timing = { phase: 'chatgpt', focusMode: application.chatFocus ? 'on' : 'off', focused: false, restored: false, ok: false };
  // A follow-up in this round adds its times to the same record.
  application.chatRound = timing;
  const started = Date.now();
  const formTab = application.formTabId != null ? await getTab(application.formTabId) : null;
  const windowFocused = async () => {
    const lastFocused = await chrome.windows.getLastFocused().catch(() => null);
    return Boolean(formTab && lastFocused?.focused && lastFocused.id === formTab.windowId);
  };
  timing.windowFocused = await windowFocused();
  timing.windowState = formTab ? (await chrome.windows.get(formTab.windowId).catch(() => null))?.state || null : null;
  let stopKeeping = () => {};
  const show = async (id) => {
    const chatTab = await getTab(id);
    // (2026-11-29) A request sent beside the fill (application.aiInBackground) never takes the front: the
    // job's tab is being filled meanwhile.
    if (application.aiInBackground || !application.chatFocus || !formTab?.active || !chatTab || chatTab.windowId !== formTab.windowId) return;
    // Still the application's tab shown (the Manager did not move on while this round got ready).
    const [shown] = await chrome.tabs.query({ windowId: formTab.windowId, active: true }).catch(() => []);
    if (shown?.id !== formTab.id) return;
    await chrome.storage.session.set({ [AUTO_APPLY_CHAT_SWITCH_KEY]: { attemptId: application.attemptId, chatTabId: id, formTabId: formTab.id, windowId: formTab.windowId } });
    await chrome.tabs.update(id, { active: true }).catch(() => {});
    timing.focused = true;
    stopKeeping = keepChatTabShown(application.attemptId, id, formTab.windowId, timing);
  };
  application.onAi?.({ state: 'asking', provider: 'ChatGPT', focused: false });
  try {
    const tabId = await applyChatTab(application.attemptId, show);
    application.chatTabId = tabId;
    timing.prepareMs = Date.now() - started;
    if (timing.focused) application.onAi?.({ state: 'asking', provider: 'ChatGPT', focused: true });
    const reply = await askChatGpt(tabId, application, [answerPromptFor(application, fields), correction].filter(Boolean).join('\n\n'), keepAlive, timing);
    const parseStarted = Date.now();
    const { answers, invalid, review } = helpers.parseAnswerReply(reply, fields, { autoApply: application.minimalPrompt === true });
    timing.parseMs = Date.now() - parseStarted;
    noteForReview(application, review, fields);
    const needed = invalid;
    // (A follow-up that fails keeps the first reply's good answers, 2026-11-29.)
    let fixed = {};
    if (needed.length && followUpAllowed(application, needed, fields)) {
      try { fixed = await askChatGptToFix(application, needed, fields, keepAlive); } catch (error) {
        if (application.aiAbortSignal?.aborted) throw error;
        noteUnanswered(application, needed.map((entry) => ({ ...entry, reason: `ChatGPT did not answer the second time (${String(error?.message || error).slice(0, 80)})` })), fields);
      }
    }
    timing.ok = true;
    return { ...answers, ...fixed };
  } catch (error) {
    timing.error = String(error instanceof Error ? error.message : error).slice(0, 160);
    throw error;
  } finally {
    stopKeeping();
    application.chatRound = null;
    timing.totalMs = Date.now() - started;
    timing.windowFocusedEnd = await windowFocused();
    if (timing.focused) timing.restored = await giveBackChatTab(application.attemptId);
    diag('chatgpt-round', timing);
    (application.aiTimings ||= []).push(timing);
    application.onAi?.({ state: 'done', provider: 'ChatGPT', ok: timing.ok });
  }
}

// ChatGPT writes at full speed only in the tab its window shows, so the ChatGPT tab is shown while it
// answers, then the tab shown before (the job page) comes back. Only tabs switch; the window is left
// as it is. Applications in this Chrome share the ChatGPT tab, so the switch back waits for the last.
let chatGptTurns = 0;
let tabBeforeChatGpt = null;

async function askChatGpt(chatTabId, application, prompt, keepAlive, timing = null) {
  const marker = application.attemptId;
  // Auto Apply decides about the ChatGPT tab itself (askChatGptForAutoApply): no switching here.
  const switchTabs = application.chatFocus === undefined;
  const chatTab = switchTabs ? await getTab(chatTabId) : null;
  if (switchTabs && chatGptTurns === 0 && chatTab) {
    const [shown] = await chrome.tabs.query({ windowId: chatTab.windowId, active: true }).catch(() => []);
    tabBeforeChatGpt = shown && shown.id !== chatTabId ? shown.id : null;
  }
  if (switchTabs) {
    chatGptTurns += 1;
    await chrome.tabs.update(chatTabId, { active: true }).catch(() => {});
  }
  // The answer wait checks in every 3 seconds; the claim is renewed no more often than every 15.
  let renewed = 0;
  const server = async () => {
    if (application.aiAbortSignal?.aborted) throw new Error('Auto Apply was stopped while ChatGPT was answering.');
    if (Date.now() - renewed < AUTO_APPLY_HEARTBEAT_MS) return;
    renewed = Date.now();
    await keepAlive();
  };
  try {
    const sendStarted = Date.now();
    const task = self.__qtsGenerationChatGpt.buildTaskPrompt(prompt, marker);
    // Auto Apply on ChatGPT's light page (logged out): its own sender and reader; any other page, and
    // the assisted Apply, through Generation's shared ones as before.
    const light = !switchTabs && await isLightChatGptPage(chatTabId);
    let answer;
    let answerStarted;
    if (light) {
      const sent = await sendToLightChatGpt(chatTabId, task);
      answerStarted = Date.now();
      answer = await waitForLightChatGptAnswer(chatTabId, sent.answersBefore, server);
    } else {
      // (Ask AI: the quick readiness check and send, and the answer looked at every 0.3 s.)
      await sendGenerationPromptWithRecovery(chatTabId, task, { fast: true });
      answerStarted = Date.now();
      answer = await waitForGenerationAnswer(chatTabId, marker, { local: () => {}, server }, 0, { pollMs: 300 });
    }
    if (timing) timing.page = light ? 'light' : 'full';
    const measured = { sendMs: answerStarted - sendStarted, answerMs: Date.now() - answerStarted, promptChars: prompt.length, replyChars: answer.length };
    diag('chatgpt-timing', measured);
    // Auto Apply's round adds them to its own record; a follow-up's add up there too.
    if (timing) {
      timing.sendMs = (timing.sendMs || 0) + measured.sendMs;
      timing.answerMs = (timing.answerMs || 0) + measured.answerMs;
      timing.promptChars = (timing.promptChars || 0) + measured.promptChars;
      timing.replyChars = (timing.replyChars || 0) + measured.replyChars;
    } else {
      (application.aiTimings ||= []).push({ phase: 'chatgpt-answer', ...measured });
    }
    return answer;
  } finally {
    if (switchTabs) chatGptTurns -= 1;
    if (switchTabs && chatGptTurns === 0 && tabBeforeChatGpt != null) {
      await chrome.tabs.update(tabBeforeChatGpt, { active: true }).catch(() => {});
      tabBeforeChatGpt = null;
    }
  }
}

// ChatGPT's light page (served logged out): a plain text box (#mobile-composer-prompt), a "Send
// message" button, and each turn as li[data-message-role]; an answer carries data-message-complete
// when it is done, and "Stop generating" shows while it is written.
const LIGHT_CHATGPT_ANSWER_MS = 3 * 60 * 1000;

async function isLightChatGptPage(tabId) {
  const [frame] = await pageScript({
    target: { tabId, frameIds: [0] },
    func: () => Boolean(document.querySelector('#mobile-composer-prompt')),
  }).catch(() => []);
  return frame?.result === true;
}

// What stops ChatGPT answering on its own side (a log-in or usage-limit wall, an error): never gone
// around; the round ends and its questions go to the Manager.
const LIGHT_CHATGPT_BLOCKED = /(you['’]ve (reached|hit) (the|your) (limit|free)|too many (requests|messages)|unusual activity|log in to (continue|keep)|sign up to continue|something went wrong|try again later)/i;

/** Puts the prompt in the light page's box and sends it (Send, then Enter); returns how many answers were there before. */
async function sendToLightChatGpt(tabId, text) {
  const [frame] = await pageScript({
    target: { tabId, frameIds: [0] },
    func: async (message, blockedSource) => {
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const box = document.querySelector('#mobile-composer-prompt');
      if (!box) return { ok: false, error: 'ChatGPT\'s message box is not on the page.' };
      const buttonNamed = (name) => [...document.querySelectorAll('button')].find((button) => button.getAttribute('aria-label') === name && button.getBoundingClientRect().width > 0);
      if (buttonNamed('Stop generating')) return { ok: false, error: 'ChatGPT is already writing an answer.' };
      const answersBefore = document.querySelectorAll('li[data-message-role=assistant]').length;
      const questionsBefore = document.querySelectorAll('li[data-message-role=user]').length;
      box.focus();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, message);
      box.dispatchEvent(new Event('input', { bubbles: true }));
      await wait(500);
      if (box.value.length < message.length) return { ok: false, error: 'ChatGPT\'s message box did not take the whole prompt.' };
      const sent = () => document.querySelectorAll('li[data-message-role=user]').length > questionsBefore || Boolean(buttonNamed('Stop generating'));
      const tries = [
        () => buttonNamed('Send message')?.click(),
        () => { for (const type of ['keydown', 'keypress', 'keyup']) box.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true })); },
      ];
      for (const send of tries) {
        send();
        for (let waited = 0; waited < 5000; waited += 250) {
          if (sent()) return { ok: true, answersBefore };
          await wait(250);
        }
      }
      const text = document.body?.innerText || '';
      const blocked = text.match(new RegExp(`[^\\n]{0,80}${blockedSource}[^\\n]{0,80}`, 'i'));
      return { ok: false, error: blocked ? `ChatGPT did not take the questions: "${blocked[0].trim().slice(0, 160)}"` : 'ChatGPT did not take the questions (Send had no effect).' };
    },
    args: [text, LIGHT_CHATGPT_BLOCKED.source],
  });
  const result = frame?.result;
  if (!result?.ok) throw new Error(result?.error || 'ChatGPT\'s page did not answer.');
  return result;
}

/** The light page's next answer (after answersBefore), once it is complete; server() keeps the claim. */
async function waitForLightChatGptAnswer(tabId, answersBefore, server) {
  const started = Date.now();
  let lastText = '';
  let stableSince = 0;
  while (Date.now() - started < LIGHT_CHATGPT_ANSWER_MS) {
    await server().catch(() => {});
    const [frame] = await pageScript({
      target: { tabId, frameIds: [0] },
      func: (before, blockedSource) => {
        const answers = [...document.querySelectorAll('li[data-message-role=assistant]')];
        const answer = answers.length > before ? answers[answers.length - 1] : null;
        const writing = [...document.querySelectorAll('button')].some((button) => button.getAttribute('aria-label') === 'Stop generating' && button.getBoundingClientRect().width > 0);
        const text = answer ? answer.innerText.replace(/^\s*ChatGPT said:\s*/i, '').trim() : '';
        const page = document.body?.innerText || '';
        const blocked = !answer && !writing ? page.match(new RegExp(`[^\\n]{0,80}${blockedSource}[^\\n]{0,80}`, 'i'))?.[0] : null;
        return { text, complete: Boolean(answer?.hasAttribute('data-message-complete')), writing, blocked: blocked ? blocked.trim().slice(0, 160) : null };
      },
      args: [answersBefore, LIGHT_CHATGPT_BLOCKED.source],
    }).catch(() => []);
    const now = frame?.result;
    if (now?.blocked) throw new Error(`ChatGPT showed: "${now.blocked}"`);
    if (now?.text) {
      if (now.text !== lastText) {
        lastText = now.text;
        stableSince = Date.now();
      }
      // Done: marked complete and no longer written, or (without the mark) unchanged for 3 seconds.
      if (!now.writing && (now.complete || Date.now() - stableSince >= 3000)) return now.text;
    }
    await sleep(750);
  }
  throw new Error('ChatGPT did not finish the answer within 3 minutes.');
}

/** The one follow-up: these answers did not fit (before filling) or the site rejected them (after). */
async function askChatGptToFix(application, problems, fields, keepAlive) {
  const helpers = self.__qtsApplyAnswers;
  const retryFields = fields.filter((field) => problems.some((entry) => entry.id === field.id));
  const reply = await askChatGpt(application.chatTabId, application, helpers.buildFixPrompt(problems, retryFields, { autoApply: application.minimalPrompt === true, apiFlow: application.apiFlow === true }), keepAlive, application.chatRound || null);
  const retried = helpers.parseAnswerReply(reply, retryFields, { autoApply: application.minimalPrompt === true });
  noteForReview(application, retried.review, retryFields);
  noteUnanswered(application, retried.invalid, retryFields);
  return retried.answers;
}

/**
 * Required questions the AI still could not answer in a form their field takes (not one of the
 * choices, twice): left for the Manager, never a reason to stop the whole application.
 */
function noteForReview(application, review, fields) {
  // Questions the AI found nothing to answer with (status "review"): required ones go to the
  // Manager; optional ones are left empty. Auto Apply does not ask about them again.
  for (const entry of review || []) application.aiRefused?.set(entry.label, `${aiName(application)} found nothing that supports an answer${entry.reason ? ` (${entry.reason})` : ''}`);
  (application.aiReview ||= []).push(...(review || []));
}

function noteUnanswered(application, invalid, fields) {
  application.aiUnanswered ||= [];
  application.aiUnanswered.push(...invalid);
}

/**
 * After the résumé goes into a site's autofill upload, the site reads it and fills the form: waits
 * until the form has stopped changing for 3 seconds (at least 5, at most 20 seconds in all).
 */
async function waitForSiteFill(tabId) {
  const read = () => inForm(tabId, () => JSON.stringify(globalThis.__qtsApplyForm.currentAnswers())).catch(() => '');
  const started = Date.now();
  let last = await read();
  let stableSince = Date.now();
  while (Date.now() - started < 20_000) {
    await sleep(1000);
    const now = await read();
    if (now !== last) {
      last = now;
      stableSince = Date.now();
    } else if (Date.now() - stableSince >= 3000 && Date.now() - started >= 5000) {
      return;
    }
  }
}

/**
 * The résumé and cover letter to upload, read from the exact files saved by Generation.
 */
async function fetchApplyDocuments(attemptId, knownPaths = null) {
  const missingPaths = 'The saved PDF paths are missing or unavailable for this application. Cancel and ask your QTS administrator to check the existing PDF paths and application access. Apply will not generate replacement PDFs.';
  // The claim brings the saved PDF paths (2026-11-27): no separate call then; without them (an older
  // server, an old job to relink), the documents route is asked, as before.
  const given = knownPaths && typeof knownPaths.resumePath === 'string' && typeof knownPaths.coverLetterPath === 'string';
  const response = given
    ? { success: true, documents: knownPaths }
    : await workerApiRequest(
      'GET',
      `/api/extension/apply/documents?attemptId=${encodeURIComponent(attemptId)}`,
    );
  if (response.success !== true || !response.documents) {
    const stop = new ApplyStop(
      response.code === 'PDF_RELINK_REQUIRED' ? response.message : response._httpStatus === 404
        ? `${missingPaths} For a legacy generated job, stop Auto Apply and open the job in normal Apply to link its original PDFs.`
        : response.message || 'The saved Generation PDFs could not be found. Retry Apply or contact your QTS administrator.',
      { skip: false },
    );
    stop.relinkRequired = response.code === 'PDF_RELINK_REQUIRED';
    throw stop;
  }
  if (![response.documents.resumePath, response.documents.coverLetterPath].every((path) => typeof path === 'string' && path.trim())) {
    throw new ApplyStop(missingPaths, { skip: false });
  }

  try {
    const directAccess = await self.__qtsScannerDocumentStore.getSetting('applyPdfFileAccessV1');
    let reused;
    if (directAccess?.value != null) {
      // A configured direct-file mode fails closed: never silently switch readers or request a grant.
      reused = await self.__qtsApplyFileAccess.readDocuments(directAccess.value, response.documents);
    } else {
      const savedFolder = await self.__qtsScannerDocumentStore.getSetting(self.__qtsApplyLocalPdfs.SETTING_KEY);
      if (!savedFolder?.value) throw new Error('Choose the QTS_Resume folder inside Downloads in the extension before running Apply.');
      reused = await self.__qtsApplyLocalPdfs.readApplyDocuments(savedFolder.value, response.documents);
    }
    return {
      folder: response.documents.resumePath.slice(0, response.documents.resumePath.lastIndexOf('/')),
      paths: [response.documents.resumePath, response.documents.coverLetterPath],
      // (Each with its saved path, for a file box only Chrome's own file setting fills, 2026-12-01.)
      resume: reused.resume ? { ...reused.resume, localPath: response.documents.resumePath } : reused.resume,
      coverLetter: reused.coverLetter ? { ...reused.coverLetter, localPath: response.documents.coverLetterPath } : reused.coverLetter,
    };
  } catch (error) {
    const reason = typeof error?.message === 'string' && error.message ? error.message : 'The saved PDFs could not be read.';
    const stop = new ApplyStop(
      `Apply needs the existing Generation PDFs and will not regenerate them. ${reason} Open QTS > Tools > Apply PDFs folder to check local PDF access. Confirm both exact saved files are still in their Generation folder.`,
      { skip: false },
    );
    stop.pdfAccess = /Choose the QTS_Resume folder|folder is unavailable|folder permission is unavailable/.test(reason);
    throw stop;
  }
}

/**
 * Fills one field and checks the site took it: the value read back, then the site's own message
 * next to the field. { ok, error } or { gone } when the field left the page for good.
 */
// A site's "this field is required" message, in the languages forms use.
const REQUIRED_MESSAGE = /required|mandatory|cannot be (empty|blank)|wymagane|obowi[aą]zkowe|pflicht|erforderlich|obligatoire|obligatorio|obrigat[oó]rio|obbligatorio/i;

// Concurrent application tabs must never share or clear one another's fill report.
const stepAttemptsByTab = new Map();

// ---- One upload of each PDF per application (2026-11-30, the Manager's rule) ----
// The résumé and the cover letter each go up ONCE in a whole application, whatever its steps; the site's
// own "Autofill with résumé" / "Import résumé" counts as the résumé's one upload (the Manager's preferred
// way: it also fills the form). A later box for the same PDF (the same step read again, a later step, Fill
// again) is never sent it again: a box already showing it is filled; an empty one is left, and listed for
// the Manager when required. Kept by file name in application.uploadedFileNames (saved for a restart).
function pdfUploadedOnce(application, file) {
  return Boolean(file?.filename && application?.uploadedFileNames?.has(file.filename));
}
function notePdfUploaded(application, file) {
  if (!application || !file?.filename) return;
  application.uploadedFileNames ||= new Set();
  application.uploadedFileNames.add(file.filename);
}
function boxShowsUpload(tabId, fieldId) {
  return inForm(tabId, (id) => {
    const engine = globalThis.__qtsApplyForm;
    return Boolean(engine.uploadHolds?.(id) || engine.uploadAccepted?.(id));
  }, [fieldId]).catch(() => false);
}
const pdfOnceMessage = (name, label) => `"${label}": the ${name} was already uploaded once for this job (QTS uploads each PDF once per application). If the site needs it here too, add it by hand from the folder above.`;

async function fillAndCheck(tabId, field, answer, file, seen) {
  const outcome = await fillAndCheckField(tabId, field, answer, file, seen);
  stepAttemptsByTab.get(tabId)?.push({
    fieldId: field.id,
    action: file ? 'upload' : field.kind === 'file' ? 'upload' : 'fill',
    source: answer?.source || (file ? 'documents' : 'unknown'),
    verified: Boolean(outcome.ok),
    ...(outcome.gone ? { gone: true } : {}),
    ...(outcome.error ? { error: String(outcome.error).slice(0, 160) } : {}),
  });
  diag('fill', {
    id: field.id,
    question: String(field.label || '').slice(0, 80),
    type: field.kind,
    source: answer?.source || (file ? 'documents' : 'unknown'),
    intended: file ? `[file ${answer?.file}]` : redacted(answer, field),
    verified: Boolean(outcome.ok),
    ...(outcome.react ? { react: true } : {}),
    ...(outcome.gone ? { gone: true } : {}),
    ...(outcome.error ? { error: String(outcome.error).slice(0, 160), choices: outcome.choices?.length || 0, shown: (outcome.choices || []).slice(0, 5).map((text) => String(text).slice(0, 24)) } : {}),
  });
  return outcome;
}

// ---- React Select lists (2026-11-29): read every choice and pick through the list's own code ----
// Greenhouse (and any site built with React Select) keeps a closed list's choices only in React, never
// in the page: QTS used to open each list to read it, then open it again to pick (~1-2 s each). React's
// data on the field's element leads to the list component itself, which holds every choice and a
// selectOption() that does exactly what a click on a choice does. Both run in the page's own world
// (React's data is invisible to QTS's script world). A list that is not React Select, or loads its
// choices only while typing (a city search), goes the usual way.

/** Runs func in the page's own world, in the document the form engine works in. */
async function inPageWorld(tabId, func, args = []) {
  const known = formEngineDocuments.get(tabId);
  const target = known ? { tabId, documentIds: [known] } : { tabId, frameIds: [0] };
  try {
    const [result] = await pageScript({ target, world: 'MAIN', func, args });
    return result?.result;
  } catch (error) {
    if (!known || !DOCUMENT_GONE.test(String(error?.message || error))) throw error;
    const [result] = await pageScript({ target: { tabId, frameIds: [0] }, world: 'MAIN', func, args });
    return result?.result;
  }
}

/**
 * (Page world, 2026-12-01.) What the site's Submit would refuse, found without clicking it: the Manager saw
 * "required" errors after Submit on boxes that looked filled. Two causes, both checked here:
 * 1. A React box that shows QTS's text while the site's own state for it is still empty (the site reads its
 *    state on Submit, not the box): given its text once more the React way, then looked at again.
 * 2. The browser's own check before Submit (a required box or tick box, an email or number in the wrong
 *    form), read from validity without firing anything. Every box is named by its question.
 * { fixed: [label], refused: [{ id, label, message }] }
 */
async function pageSubmitCheck(attribute) {
  const propsOf = (el) => { const key = Object.keys(el).find((name) => name.startsWith('__reactProps')); return key ? el[key] : null; };
  const words = (text) => String(text || '').replace(/\s+/g, ' ').trim();
  const labelOf = (el) => {
    // (Named by aria-labelledby too, its own or its list's, 2026-12-01: Workable's lists are named so.)
    const named = (el.getAttribute('aria-labelledby') ? el : el.closest('[aria-labelledby]'))?.getAttribute('aria-labelledby');
    const byIds = named ? named.split(/\s+/).map((id) => document.getElementById(id)?.innerText || '').join(' ') : '';
    const own = words(el.labels?.[0]?.innerText || el.getAttribute('aria-label') || byIds);
    if (own) return own.slice(0, 120);
    for (let up = el.parentElement, depth = 0; up && depth < 6; up = up.parentElement, depth += 1) {
      // (Never the label of a section around several questions: "Cover letter" named Workable's Currency.)
      if (up.querySelectorAll('input:not([type=hidden]), select, textarea').length > 3) break;
      const label = up.querySelector('label, legend');
      if (label && words(label.innerText)) return words(label.innerText).slice(0, 120);
    }
    return words(el.placeholder || el.name || el.id).slice(0, 120);
  };
  const idOf = (el) => {
    if (el.getAttribute(attribute)) return el.getAttribute(attribute);
    for (let up = el.parentElement, depth = 0; up && depth < 6; up = up.parentElement, depth += 1) {
      const marked = up.querySelectorAll(`[${attribute}]`);
      if (marked.length === 1) return marked[0].getAttribute(attribute);
      if (marked.length > 1) return null;
    }
    return null;
  };
  // Focused, given, left (2026-12-01, the check of the check): a site that checks a box only when it is left
  // drops its old "required" message too.
  const leave = (el) => {
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true, composed: true }));
    el.dispatchEvent(new FocusEvent('blur', { composed: true }));
  };
  const setText = (el, text) => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set;
    if (!setter) return;
    el.dispatchEvent(new FocusEvent('focusin', { bubbles: true, composed: true }));
    setter.call(el, '');
    setter.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    leave(el);
  };
  // A tick box or round choice the page shows ticked while the site's state says not: unticked on the page,
  // then clicked, so the site's own click handler sets its state (a click toggles, so it ends ticked).
  const setTick = (el) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.set;
    if (!setter) return;
    setter.call(el, false);
    el.click();
    leave(el);
  };
  const stateEmpty = (el) => {
    const props = propsOf(el);
    return Boolean(props && 'value' in props && props.value !== undefined && (props.value === null || props.value === '') && el.value);
  };
  const tickLost = (el) => {
    const props = propsOf(el);
    return Boolean(props && 'checked' in props && props.checked === false && el.checked);
  };
  const skip = (el) => el.getAttribute('role') === 'combobox' || /captcha/i.test(`${el.name} ${el.id} ${el.className}`);
  // (Native lists too: a React <select> showing a choice its state does not hold.)
  const valueBoxes = [...document.querySelectorAll('input:not([type=hidden]):not([type=file]):not([type=checkbox]):not([type=radio]), textarea, select')]
    .filter((el) => !skip(el));
  const tickBoxes = [...document.querySelectorAll('input[type=checkbox], input[type=radio]')].filter((el) => !skip(el));
  const fixed = [];
  const tried = valueBoxes.filter(stateEmpty);
  const triedTicks = tickBoxes.filter(tickLost);
  for (const el of tried) setText(el, el.value);
  for (const el of triedTicks) setTick(el);
  if (tried.length || triedTicks.length) await new Promise((resolve) => setTimeout(resolve, 300));
  const refused = [];
  for (const el of tried) {
    if (stateEmpty(el)) refused.push({ id: idOf(el), label: labelOf(el), message: 'the box shows the answer, but the site has not taken it: type it again' });
    else fixed.push(labelOf(el));
  }
  for (const el of triedTicks) {
    if (tickLost(el) || !el.checked) refused.push({ id: idOf(el), label: labelOf(el), message: 'it looks ticked, but the site has not taken it: click it again' });
    else fixed.push(labelOf(el));
  }
  // The application's form: the one holding the most of the questions read (N-iX's one-box job-alerts form
  // beside it, 2026-12-04, is checked by its own Submit, never the application's).
  const formCounts = new Map();
  for (const el of document.querySelectorAll(`[${attribute}]`)) if (el.form) formCounts.set(el.form, (formCounts.get(el.form) || 0) + 1);
  const applicationForm = [...formCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  for (const el of document.querySelectorAll('input, textarea, select')) {
    if (!el.willValidate || el.validity.valid || skip(el)) continue;
    // (Only what the browser itself checks: a box in a form that is checked on Submit. Ashby has no form
    // element and sends with its own code, so its file box's "required" is never the browser's. Nor a form
    // whose Submit button skips the browser's check, formnovalidate.)
    if (!el.form || el.form.noValidate || (applicationForm && el.form !== applicationForm)) continue;
    const submitButton = el.form.querySelector('button[type=submit], input[type=submit], button:not([type])');
    if (submitButton?.formNoValidate) continue;
    refused.push({ id: idOf(el), label: labelOf(el), message: el.validationMessage || 'the browser will refuse it' });
  }
  // 3. A site-made list that SHOWS an answer while its own hidden value (what the form sends) is empty
  // (2026-12-01): the site did not take the pick; the caller picks it again with a real click.
  const lost = [];
  const listLike = (el) => el.getAttribute('role') === 'combobox' || el.hasAttribute('aria-haspopup') || el.tagName === 'BUTTON'
    || /select|dropdown|picker/i.test(`${el.className} ${el.parentElement?.className || ''}`);
  for (const el of document.querySelectorAll(`[${attribute}]`)) {
    if (!listLike(el) || el.tagName === 'SELECT') continue;
    let widget = null;
    for (let up = el.parentElement, depth = 0; up && depth < 4; up = up.parentElement, depth += 1) {
      if (up.querySelectorAll(`[${attribute}]`).length > 1) break;
      if (up.querySelector('input[type=hidden][name]')) { widget = up; break; }
    }
    const hidden = widget?.querySelector('input[type=hidden][name]');
    if (!hidden || hidden.value) continue;
    const shown = words(widget.innerText || '').replace(/^(select|choose|please select|--)\b.*$/i, '').trim();
    if (shown && !/^[-–—\s]*$/.test(shown)) lost.push({ id: el.getAttribute(attribute), label: labelOf(el) });
  }
  return { fixed, refused, lost };
}

// (Page world.) The React Select component of each field: { [id]: { options, multi } }.
function pageReactListOptions(attribute, ids) {
  const find = (id) => {
    const selector = `[${attribute}="${CSS.escape(id)}"]`;
    const search = (root) => {
      const hit = root.querySelector(selector);
      if (hit) return hit;
      for (const element of root.querySelectorAll('*')) {
        if (element.shadowRoot) { const inner = search(element.shadowRoot); if (inner) return inner; }
        if (element.tagName === 'IFRAME') { try { const doc = element.contentDocument; if (doc) { const inner = search(doc); if (inner) return inner; } } catch { /* another site's frame */ } }
      }
      return null;
    };
    return search(document);
  };
  const instanceOf = (element) => {
    const key = element && Object.keys(element).find((name) => name.startsWith('__reactFiber'));
    let fiber = key ? element[key] : null;
    for (let depth = 0; fiber && depth < 60; depth += 1, fiber = fiber.return) {
      const node = fiber.stateNode;
      if (node && typeof node.selectOption === 'function' && node.props && Array.isArray(node.props.options)) return node;
    }
    return null;
  };
  // A Selectize list (Traffit's, 2026-12-01): the <select> it replaced holds only the chosen option; every
  // choice is in the list's own store (drawn only when opened), in its own order.
  const selectizeOf = (element) => {
    const control = element?.closest?.('.selectize-control');
    if (!control) return null;
    const byId = element.id && element.getRootNode().getElementById?.(element.id.replace(/-selectized$/, ''));
    return byId?.selectize || control.previousElementSibling?.selectize || null;
  };
  const out = {};
  for (const id of ids) {
    try {
      const element = find(id);
      const list = instanceOf(element);
      const selectize = list ? null : selectizeOf(element);
      if (selectize && !selectize.isDisabled) {
        const { valueField = 'value', labelField = 'text', mode } = selectize.settings || {};
        const options = [...new Set(Object.values(selectize.options || {}).sort((a, b) => (a?.$order ?? 0) - (b?.$order ?? 0))
          .filter((option) => String(option?.[valueField] ?? '') !== '')
          .map((option) => String(option[labelField] ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean))];
        if (options.length) out[id] = { options, multi: mode === 'multi' };
        continue;
      }
      if (!list || list.props.isDisabled) continue;
      const flat = list.props.options.flatMap((option) => (option && Array.isArray(option.options) ? option.options : [option]));
      const label = (option) => String(list.props.getOptionLabel ? list.props.getOptionLabel(option) : option?.label ?? option?.value ?? '').trim();
      const options = [...new Set(flat.map(label).filter(Boolean))];
      // A list that loads its choices by search (react-select's Async: no filter of its own, Screenloop's
      // "City, Country", 2026-12-01): what it holds now is only a sample, so it is read as partial.
      const searched = list.props.filterOption === null || typeof list.props.loadOptions === 'function';
      if (options.length) out[id] = { options, multi: Boolean(list.props.isMulti), ...(searched ? { partial: true } : {}) };
    } catch { /* this field goes the usual way */ }
  }
  return out;
}

// (Page world.) Picks the wanted choice(s) of several lists through each list's own selectOption, then
// reads every value back once: { [id]: { handled: false } | { handled, ok, shown, readBack, error, choices } }.
// handled: false = no React Select list there (the usual way goes on); ok: false with choices = the
// answer is not among its choices; readBack = picked but not read back as chosen.
async function pageReactListPickMany(attribute, entries) {
  const find = (fieldId) => {
    const selector = `[${attribute}="${CSS.escape(fieldId)}"]`;
    const search = (root) => {
      const hit = root.querySelector(selector);
      if (hit) return hit;
      for (const element of root.querySelectorAll('*')) {
        if (element.shadowRoot) { const inner = search(element.shadowRoot); if (inner) return inner; }
        if (element.tagName === 'IFRAME') { try { const doc = element.contentDocument; if (doc) { const inner = search(doc); if (inner) return inner; } } catch { /* another site's frame */ } }
      }
      return null;
    };
    return search(document);
  };
  const listOf = (element) => {
    const key = element && Object.keys(element).find((name) => name.startsWith('__reactFiber'));
    let fiber = key ? element[key] : null;
    for (let depth = 0; fiber && depth < 60; depth += 1, fiber = fiber.return) {
      const node = fiber.stateNode;
      if (node && typeof node.selectOption === 'function' && node.props && Array.isArray(node.props.options)) return node;
    }
    return null;
  };
  const squash = (text) => String(text).toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, '');
  // A Selectize list (Traffit's, 2026-12-01): picked through its own setValue / addItem, which also sets
  // the <select> it replaced (what the form sends), then read back from its own items.
  const selectizeOf = (element) => {
    const control = element?.closest?.('.selectize-control');
    if (!control) return null;
    const byId = element.id && element.getRootNode().getElementById?.(element.id.replace(/-selectized$/, ''));
    return byId?.selectize || control.previousElementSibling?.selectize || null;
  };
  const pickSelectize = async (list, value, fromReact) => {
    const { valueField = 'value', labelField = 'text', mode } = list.settings || {};
    const readChoices = () => Object.values(list.options || {}).filter((option) => String(option?.[valueField] ?? '') !== '')
      .map((option) => ({ value: String(option[valueField]), label: String(option[labelField] ?? '').replace(/\s+/g, ' ').trim() }))
      .filter((choice) => choice.label);
    let choices = readChoices();
    // Choices loaded only by a search (Traffit's City list, 2026-12-01): searched through the list's own
    // code, the whole answer first, then its first word ("Cluj" finds "Cluj-Napoca").
    const first = String([].concat(value)[0] ?? '').trim();
    if (!choices.length && first && typeof list.settings?.load === 'function' && typeof list.onSearchChange === 'function') {
      for (const query of [...new Set([first, first.split(/[\s,\-]+/)[0]])].filter((entry) => entry.length >= 2)) {
        list.onSearchChange(query);
        for (let waited = 0; waited < 4000; waited += 200) {
          await new Promise((resolve) => setTimeout(resolve, 200));
          choices = readChoices();
          if (choices.some((choice) => squash(choice.label) === squash(first))) break;
        }
        if (choices.some((choice) => squash(choice.label) === squash(first))) break;
      }
      fromReact = false;
    }
    // (Nothing found: the usual way, which types and picks.)
    if (!choices.length) return { handled: false };
    if (list.isDisabled || list.isLocked) return { handled: true, ok: false, error: 'the list is disabled' };
    const wantedList = [].concat(value).map((entry) => String(entry ?? '').trim()).filter(Boolean);
    if (!wantedList.length) return { handled: true, ok: false, error: 'no answer' };
    const pickOne = (want) => choices.find((choice) => choice.label === want)
      || choices.find((choice) => choice.label.toLowerCase() === want.toLowerCase())
      || (squash(want) ? choices.find((choice) => squash(choice.label) === squash(want)) : null) || null;
    const hits = wantedList.map(pickOne);
    const missing = wantedList.filter((_, index) => !hits[index]);
    if (missing.length) {
      return fromReact
        ? { handled: true, ok: false, error: `the list has no "${missing.join('", "')}"`, choices: [...new Set(choices.map((choice) => choice.label))].slice(0, 300) }
        : { handled: false };
    }
    const items = () => [].concat(list.items || []).map(String);
    if (mode === 'multi') {
      for (const hit of hits) if (!items().includes(hit.value)) list.addItem(hit.value);
    } else if (items()[0] !== hits[0].value) list.setValue(hits[0].value);
    try { list.close?.(); list.blur?.(); } catch { /* closes by itself */ }
    await new Promise((resolve) => setTimeout(resolve, 30));
    const shown = items().map((item) => String(list.options?.[item]?.[labelField] ?? item));
    return hits.every((hit) => items().includes(hit.value))
      ? { handled: true, ok: true, shown }
      : { handled: true, ok: false, readBack: true, error: `it shows "${shown.join(', ').slice(0, 80)}"` };
  };
  const out = {};
  const picked = [];
  for (const { id, value, fromReact } of entries || []) {
    try {
      const element = find(id);
      const selectize = listOf(element) ? null : selectizeOf(element);
      if (selectize) {
        out[id] = await pickSelectize(selectize, value, fromReact);
        continue;
      }
      const list = listOf(element);
      const flat = list ? list.props.options.flatMap((option) => (option && Array.isArray(option.options) ? option.options : [option])) : [];
      if (!list || !flat.length) { out[id] = { handled: false }; continue; }
      if (list.props.isDisabled) { out[id] = { handled: true, ok: false, error: 'the list is disabled' }; continue; }
      const label = (option) => String(list.props.getOptionLabel ? list.props.getOptionLabel(option) : option?.label ?? option?.value ?? '').trim();
      const labels = flat.map(label);
      const pickOne = (text) => {
        const want = String(text).trim();
        let index = labels.indexOf(want);
        if (index < 0) index = labels.findIndex((entry) => entry.toLowerCase() === want.toLowerCase());
        if (index < 0 && squash(want)) index = labels.findIndex((entry) => squash(entry) === squash(want));
        return index < 0 ? null : flat[index];
      };
      const wantedList = [].concat(value).map((entry) => String(entry ?? '').trim()).filter(Boolean);
      if (!wantedList.length) { out[id] = { handled: true, ok: false, error: 'no answer' }; continue; }
      const options = wantedList.map(pickOne);
      const missing = wantedList.filter((_, index) => !options[index]);
      // Not among the choices. When the answer was planned with this list's own choices (read from React),
      // that is final: the choices go back for the answer to be decided again. Otherwise (a list whose
      // choices were not read first, a Location list) the usual search runs, which also finds near matches.
      if (missing.length) {
        out[id] = fromReact
          ? { handled: true, ok: false, error: `the list has no "${missing.join('", "')}"`, choices: [...new Set(labels.filter(Boolean))].slice(0, 300) }
          : { handled: false };
        continue;
      }
      const current = () => {
        const chosen = list.props.value !== undefined ? list.props.value : list.state?.selectValue;
        return [].concat(chosen ?? []).filter(Boolean);
      };
      // Chosen by the list's own test (its option values), not by the label: a phone-code list keeps
      // "Romania" as its value's label for the choice "Romania +40".
      const isSelected = (option) => (typeof list.isOptionSelected === 'function'
        ? list.isOptionSelected(option, current())
        : current().some((entry) => label(entry) === label(option)));
      // (selectOption on a choice already chosen in a several-choice list takes it OFF: only new ones.)
      if (!list.props.isMulti) {
        if (!isSelected(options[0])) {
          list.selectOption(options[0]);
          // Drawn by React before the next list is picked (2026-12-01, Elastic's Greenhouse form): a form that
          // keeps every answer in one store builds each change from its last drawing, so lists picked in one go
          // all started from the same old answers and only the LAST stayed; the others showed "No" while the
          // form held nothing, and the site said "This field is required" on Submit.
          for (let waited = 0; waited < 500 && !isSelected(options[0]); waited += 25) await new Promise((resolve) => setTimeout(resolve, 25));
          await new Promise((resolve) => setTimeout(resolve, 30));
        }
      } else {
        // One choice at a time, each drawn by React before the next (several selectOption calls in one go
        // keep only the last on React 18 pages: they all start from the same old value).
        for (const option of options) {
          if (isSelected(option)) continue;
          list.selectOption(option);
          for (let waited = 0; waited < 500 && !isSelected(option); waited += 25) await new Promise((resolve) => setTimeout(resolve, 25));
        }
      }
      // As after a click: the list closes and the field loses the cursor (the site checks it then).
      try { if (list.props.menuIsOpen || list.state?.menuIsOpen) list.onMenuClose?.(); } catch { /* closes by itself */ }
      try { list.blurInput?.(); } catch { /* no cursor to take out */ }
      picked.push({ id, options, isSelected, current, label });
    } catch (error) {
      out[id] = { handled: false, error: String(error?.message || error).slice(0, 120) };
    }
  }
  // One wait for all: React has drawn every pick.
  if (picked.length) await new Promise((resolve) => setTimeout(resolve, 60));
  for (const { id, options, isSelected, current, label } of picked) {
    const shown = current().map(label);
    out[id] = options.every((option) => isSelected(option))
      ? { handled: true, ok: true, shown }
      : { handled: true, ok: false, readBack: true, error: `it shows "${shown.join(', ').slice(0, 80)}"` };
  }
  return out;
}

// Lists whose choices change with another answer (a State or City list after the Country): never read early.
const FOLLOWING_LIST = /\b(state|province|region|county|city|town|district|municipality|prefecture|department|area|location)\b/i;

/**
 * The choices of every React Select list among fields read at once from the page's own data (no list
 * opened). Fills field.options like readComboboxOptions does (source 'react'). Returns how many.
 */
async function reactListOptions(tabId, fields) {
  const lists = fields.filter((field) => ['combobox', 'menu'].includes(field.kind) && !field.options?.length && !field.hidden && !field.disabled
    && !FOLLOWING_LIST.test(String(field.label || '')));
  if (!lists.length) return 0;
  const read = await inPageWorld(tabId, pageReactListOptions, ['data-qts-apply-field', lists.map((field) => field.id)]).catch(() => null) || {};
  let count = 0;
  for (const field of lists) {
    const entry = read[field.id];
    if (!entry?.options?.length) continue;
    field.options = entry.options;
    field.optionsSource = 'react';
    if (entry.options.length >= 300 || entry.partial) field.optionsPartial = true;
    if (entry.multi) field.multiple = true;
    count += 1;
    diag('discovery', { id: field.id, question: String(field.label || '').slice(0, 80), source: 'react', options: entry.options.length, partial: entry.options.length >= 300 || Boolean(entry.partial), changed: false });
  }
  return count;
}

/** The answer picked in a React Select list through its own code; { handled: false } when it is none. */
async function reactListPick(tabId, fieldId, value, fromReact = false) {
  const out = await inPageWorld(tabId, pageReactListPickMany, ['data-qts-apply-field', [{ id: fieldId, value, fromReact }]]).catch(() => null);
  return out?.[fieldId] || { handled: false };
}

/**
 * Several React Select lists answered in ONE trip into the page's world (2026-11-29), each recorded as
 * fillAndCheck records it. items: [{ field, answer }]. Returns Map id → { ok, react } | { preserved } |
 * { ok: false, error, handled } — anything not plainly taken is for the one-by-one fill.
 */
async function reactListPickMany(tabId, items) {
  const results = new Map();
  if (!items.length) return results;
  // The Manager's own changes are never overwritten (as managerEditedDuringFill, all at once).
  const edited = new Set(await inForm(tabId, (list) => list.filter((entry) => globalThis.__qtsApplyForm.managerEditedSince(entry)).map((entry) => entry.id),
    [items.map(({ field }) => field)]).catch(() => items.map(({ field }) => field.id)) || []);
  for (const { field } of items) if (edited.has(field.id)) results.set(field.id, { preserved: true });
  const asked = items.filter(({ field }) => !edited.has(field.id));
  const out = asked.length
    ? await inPageWorld(tabId, pageReactListPickMany, ['data-qts-apply-field', asked.map(({ field, answer }) => ({ id: field.id, value: answer.value, fromReact: field.optionsSource === 'react' }))]).catch(() => null) || {}
    : {};
  // The site's own marks on the picked lists, read once.
  const taken = asked.filter(({ field }) => out[field.id]?.handled && out[field.id]?.ok).map(({ field }) => field);
  const marks = new Map((taken.length ? await inForm(tabId, (list) => list.map((entry) => {
    const api = globalThis.__qtsApplyForm;
    const issue = api.fieldIssue(entry.id);
    return { id: entry.id, issue, unanswered: issue ? api.isUnanswered(entry) : false };
  }), [taken]).catch(() => []) : []).map((entry) => [entry.id, entry]));
  for (const { field, answer } of asked) {
    const picked = out[field.id];
    const mark = marks.get(field.id);
    let outcome;
    if (!picked?.handled || picked.readBack) outcome = { ok: false, handled: false, error: picked?.error || 'one by one' };
    else if (!picked.ok) outcome = { ok: false, handled: true, error: picked.error || 'not taken', choices: picked.choices || [] };
    else if (mark?.issue && !(REQUIRED_MESSAGE.test(mark.issue) && !mark.unanswered)) outcome = { ok: false, handled: true, error: mark.issue };
    else outcome = { ok: true, react: true };
    results.set(field.id, outcome);
    if (!outcome.ok && !outcome.handled) continue;
    stepAttemptsByTab.get(tabId)?.push({ fieldId: field.id, action: 'fill', source: answer?.source || 'unknown', verified: Boolean(outcome.ok), batch: true, react: true });
    diag('fill', { id: field.id, question: String(field.label || '').slice(0, 80), type: field.kind, source: answer?.source || 'unknown', intended: redacted(answer, field), verified: Boolean(outcome.ok), batch: true, react: true, ...(outcome.error ? { error: String(outcome.error).slice(0, 160) } : {}) });
  }
  return results;
}

// Plain boxes the form engine fills by value (2026-11-29): several at once in one trip into the page.
// Lists that open, search boxes, uploads and dates in parts stay one by one (fillAndCheck).
const FILL_AT_ONCE_KINDS = new Set(['text', 'textarea', 'email', 'tel', 'url', 'number', 'date', 'select', 'radio', 'checkbox', 'checkbox-group']);
const fillsAtOnce = (field) => FILL_AT_ONCE_KINDS.has(field?.kind) && !field.dateParts?.length && !field.buttonUpload;

/**
 * Fills several plain answers in one trip (fillAndInspectMany), each recorded as fillAndCheck records it.
 * items: [{ field, answer }]. Returns Map id → { ok } | { preserved } | { skipped } | { ok: false, error }:
 * anything not plainly taken is for the one-by-one fill.
 */
async function fillManyAndCheck(tabId, items, { onlyEmpty = false } = {}) {
  const results = new Map();
  if (!items.length) return results;
  const reply = await inForm(tabId, (entries) => globalThis.__qtsApplyForm.fillAndInspectMany?.(entries) ?? null,
    [items.map(({ field, answer }) => ({ id: field.id, value: answer.value ?? null, field, onlyEmpty }))]).catch(() => null);
  for (const { field, answer } of items) {
    const entry = reply?.[field.id];
    let outcome;
    if (!entry || entry.suggest || entry.error) outcome = { ok: false, error: entry?.error || 'one by one' };
    else if (entry.skipped) outcome = { skipped: true };
    else if (entry.result?.preserved) outcome = { preserved: true };
    else if (!entry.result?.ok) outcome = { ok: false, error: entry.result?.error || 'not taken' };
    else if (entry.issue && !(REQUIRED_MESSAGE.test(entry.issue) && !entry.unanswered)) outcome = { ok: false, error: entry.issue };
    else outcome = { ok: true };
    results.set(field.id, outcome);
    if (!outcome.ok && !outcome.preserved) continue;
    if (outcome.skipped) continue;
    stepAttemptsByTab.get(tabId)?.push({ fieldId: field.id, action: 'fill', source: answer?.source || 'unknown', verified: Boolean(outcome.ok), batch: true });
    diag('fill', { id: field.id, question: String(field.label || '').slice(0, 80), type: field.kind, source: answer?.source || 'unknown', intended: redacted(answer, field), verified: Boolean(outcome.ok), batch: true });
  }
  return results;
}

// Guards are opt-in: API autofill captures the edit revision at the start of its pass.
async function managerEditedDuringFill(tabId, field) {
  if (!Number.isFinite(field?.managerEditBaseline)) return false;
  return inForm(tabId, entry => globalThis.__qtsApplyForm.managerEditedSince(entry), [field]).catch(() => true);
}

// Sites whose lists ignore simulated picks (Greenhouse's React Select, Workday, Oracle…), learned on
// the first one: their lists go straight to the real click (2026-11-29), skipping the try that fails.
// (Also, 2026-12-01: sites whose text boxes count only real typing, "text", and whose Apply button opens
// the employer's page only on a real click, "start": justjoin.it's window.open, which Chrome's pop-up
// blocker stops after a simulated click.)
const REAL_SITE_KEYS = { list: 'qtsRealPickSites', text: 'qtsRealTypeSites', start: 'qtsRealStartSites', upload: 'qtsRealUploadSites' };
// Each list loaded once, shared by every caller (two loads at once could otherwise overwrite each other's changes).
const realSitesReady = {};
const realSitesLoaded = (kind) => (realSitesReady[kind] ||= Promise.resolve(chrome.storage.local.get(REAL_SITE_KEYS[kind]))
  .then((stored) => new Set(stored?.[REAL_SITE_KEYS[kind]] || []), () => new Set()));
async function siteOfTab(tabId) {
  try { return new URL((await getTab(tabId))?.url || '').hostname; } catch { return ''; }
}
async function realInputFirst(tabId, kind) {
  const sites = await realSitesLoaded(kind);
  const site = await siteOfTab(tabId);
  return Boolean(site) && sites.has(site);
}
const realPickFirst = (tabId) => realInputFirst(tabId, 'list');
const realTypeFirst = (tabId) => realInputFirst(tabId, 'text');
const realStartFirst = (tabId) => realInputFirst(tabId, 'start');
// Uploads given through Chrome's own file picker first (2026-12-01): Greenhouse's uploader breaks on a simulated
// upload ("reading 'uploadFile'") and then refuses the real one too; also any site where that was learned.
// (Workday too, 2026-12-06: its box took the in-page file AND the real one after it, so the résumé showed twice.)
const realUploadFirst = async (tabId) => /(^|\.)(greenhouse\.io|myworkdayjobs\.com|myworkday\.com)$/i.test(await siteOfTab(tabId)) || realInputFirst(tabId, 'upload');

// ---- Answers the site lost (2026-12-01, the Manager: "it shows the answer, but Submit says required") ----
// A site may show QTS's answer while its own store never took it (lists picked in one go, a box that counts
// only real typing, a box the site emptied later). When the Manager's Submit / Next brings the site's
// "required" marks under boxes QTS filled, each such box is set again with REAL input (a list: a real click
// on its answer; a box: emptied and typed with Chrome's own keyboard, then left with Tab), once per box and
// step, and the site is remembered: its next jobs use real input for that kind of box from the start.
const REAL_TYPE_KINDS = new Set(['text', 'textarea', 'email', 'tel', 'url', 'number']);
async function rememberRealInputSite(tabId, kind, knownSite = '') {
  const site = knownSite || await siteOfTab(tabId);
  if (!site) return;
  const sites = await realSitesLoaded(kind);
  if (sites.has(site)) return;
  sites.add(site);
  await chrome.storage.local.set({ [REAL_SITE_KEYS[kind]]: [...sites].slice(-300) }).catch(() => {});
  diag('real-input-site', { site, kind });
}

/** A text box emptied and typed with Chrome's own keyboard, then left with Tab. { ok, value } | null. */
async function realTypeBox(tabId, fieldId, value) {
  const text = String(value ?? '');
  if (!text) return null;
  const box = await inForm(tabId, (id) => globalThis.__qtsApplyForm.boxOf(id), [fieldId]).catch(() => null);
  if (!box) return null;
  await realClick(tabId, box);
  let inside = false;
  for (let waited = 0; waited < 400 && !inside; waited += 50) {
    await sleep(50);
    inside = await inForm(tabId, (id) => globalThis.__qtsApplyForm.cursorInField(id), [fieldId]).catch(() => false);
  }
  if (!inside) return null;
  await realPasteText(tabId, text);
  await realKey(tabId, REAL_KEYS.tab);
  await sleep(150);
  const now = String(await inForm(tabId, (id) => globalThis.__qtsApplyForm.boxValue?.(id), [fieldId]).catch(() => '') || '');
  const squash = (part) => String(part).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const digits = (part) => String(part).replace(/\D/g, '');
  const same = squash(now) === squash(text) || (digits(now).length >= 4 && digits(text).endsWith(digits(now)));
  return now && same ? { ok: true, value: now } : null;
}

/**
 * The boxes QTS filled on this step that the site now marks "required" (or empty): set again with real input.
 * filled: [{ fieldId, value }]; done: the Set of "step|fieldId" already set again (each once).
 * { healed: [label], failed: [label] }
 */
async function healLostAnswers(tabId, step, filled, done) {
  const todo = filled.filter((answer) => answer?.fieldId && !done.has(`${step}|${answer.fieldId}`)
    && answer.value != null && typeof answer.value !== 'boolean' && !Array.isArray(answer.value) && String(answer.value).trim());
  if (!todo.length) return { healed: [], failed: [] };
  const flagged = await inForm(tabId, (ids, pattern) => {
    const api = globalThis.__qtsApplyForm;
    const required = new RegExp(pattern, 'i');
    // (Not by "hidden": a React list's own text box is drawn invisible once it holds an answer; the site's
    // shown "required" mark is what counts.)
    return api.scanForm().filter((field) => ids.includes(field.id) && !field.disabled && !field.managerChanged)
      .map((field) => ({ field, issue: api.fieldIssue(field.id) || '' }))
      .filter((entry) => required.test(entry.issue));
  }, [todo.map((answer) => answer.fieldId), REQUIRED_MESSAGE.source]).catch(() => []) || [];
  const healed = [];
  const failed = [];
  for (const { field } of flagged) {
    const answer = todo.find((entry) => entry.fieldId === field.id);
    done.add(`${step}|${field.id}`);
    let ok = false;
    if (['combobox', 'menu'].includes(field.kind)) {
      ok = (await pickWithRealClick(tabId, field, String(answer.value), { force: true }).catch(() => ({ ok: false }))).ok === true;
      if (ok) await rememberRealInputSite(tabId, 'list');
    } else if (REAL_TYPE_KINDS.has(field.kind)) {
      ok = Boolean(await realTypeBox(tabId, field.id, answer.value).catch(() => null));
      if (ok) await rememberRealInputSite(tabId, 'text');
    }
    // Taken only when the site's mark is gone (it checks the box again when it changes or is left).
    if (ok) {
      await sleep(200);
      const issue = await inForm(tabId, (id) => globalThis.__qtsApplyForm.fieldIssue(id), [field.id]).catch(() => '');
      if (REQUIRED_MESSAGE.test(issue || '')) {
        await inForm(tabId, (id) => globalThis.__qtsApplyForm.touchField?.(id) ?? '', [field.id]).catch(() => '');
      }
    }
    (ok ? healed : failed).push(String(field.label || 'A question').replace(/\s*\*\s*$/, '').slice(0, 80));
  }
  diag('heal-lost-answers', { step, healed: healed.length, failed: failed.length });
  return { healed, failed };
}

/**
 * A PDF put in a file box the way Chrome's file chooser does (DOM.setFileInputFiles), from its full path
 * on this PC (QTS_Resume's root + the job's saved path), then read back by the form engine. { ok } | null.
 */
async function realFileUpload(tabId, fieldId, file) {
  const root = typeof qtsResumeRoot === 'function' ? await qtsResumeRoot().catch(() => null) : null;
  if (!root) return null;
  const rest = String(file.localPath).replace(/\\/g, '/').replace(/^QTS_Resume\/?/i, '');
  const fullPath = `${String(root).replace(/[\\/]+$/, '')}\\${rest.replace(/\//g, '\\')}`;
  const found = await debuggerSend(tabId, 'Runtime.evaluate', {
    expression: `(() => { const el = document.querySelector('[data-qts-apply-field="${String(fieldId).replace(/[^\w-]/g, '')}"]');
      return el && (el.matches('input[type=file]') ? el : el.querySelector('input[type=file]')); })()`,
  });
  const objectId = found?.result?.objectId;
  // The file's name on the page before: a name shown only after is the site taking it, also where the site
  // swaps its file box for a new one on taking it (SoftServe, 2026-12-04).
  const namedOnPage = () => inForm(tabId, (name) => String(document.body?.innerText || '').includes(name), [file.filename]).catch(() => false);
  const namedBefore = file.filename ? await namedOnPage() : true;
  // Greenhouse's uploader needs its upload setup ("presigned_fields") from the server first: a file given
  // before it arrives breaks the box ("reading 'uploadFile'", Nebius 2026-12-06), so up to 10 s are waited.
  if (/(^|\.)greenhouse\.io$/i.test(await siteOfTab(tabId))) {
    for (let waited = 0; waited < 10000; waited += 300) {
      const ready = await debuggerSend(tabId, 'Runtime.evaluate', {
        expression: `performance.getEntriesByType('resource').some((entry) => /presigned_fields/.test(entry.name))`, returnByValue: true,
      }).catch(() => null);
      if (ready?.result?.value !== false) break;
      await sleep(300);
    }
  }
  if (objectId) await debuggerSend(tabId, 'DOM.setFileInputFiles', { files: [fullPath], objectId });
  else {
    // An upload that is only a button making its file box when clicked (HiBob's "Add file", 2026-12-01): the
    // file picker its real click opens is caught by Chrome's debugger and handed the PDF (no window shows).
    const box = await inForm(tabId, (id) => globalThis.__qtsApplyForm.boxOf(id), [fieldId]).catch(() => null);
    if (!box) return null;
    await debuggerSend(tabId, 'Page.enable').catch(() => {});
    await debuggerSend(tabId, 'Page.setInterceptFileChooserDialog', { enabled: true }).catch(() => {});
    let listener = null;
    const opened = new Promise((resolve) => {
      listener = (source, method, params) => { if (source.tabId === tabId && method === 'Page.fileChooserOpened') resolve(params); };
      chrome.debugger.onEvent.addListener(listener);
      setTimeout(() => resolve(null), 3000);
    });
    await realClick(tabId, box).catch(() => {});
    const chooser = await opened;
    chrome.debugger.onEvent.removeListener(listener);
    if (chooser?.backendNodeId) await debuggerSend(tabId, 'DOM.setFileInputFiles', { files: [fullPath], backendNodeId: chooser.backendNodeId }).catch(() => {});
    await debuggerSend(tabId, 'Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {});
    if (!chooser?.backendNodeId) return null;
  }
  diag('real-file-upload', { field: fieldId });
  for (let waited = 0; waited < 4000; waited += 500) {
    await sleep(500);
    const look = await inForm(tabId, (id, given) => globalThis.__qtsApplyForm.uploadAccepted?.(id, given) || globalThis.__qtsApplyForm.uploadHolds?.(id), [fieldId, { filename: file.filename }]).catch(() => false);
    if (look || (!namedBefore && await namedOnPage())) return { ok: true, value: file.filename };
  }
  return null;
}

async function fillAndCheckField(tabId, field, answer, file, seen) {
  if (await managerEditedDuringFill(tabId, field)) return { preserved: true };
  // A "Choose file" box with no file box until clicked (Screenloop, 2026-12-01): only the file picker its
  // click opens is given the PDF; nothing is typed into the box.
  if (file && file.localPath && !field.chooserBox && await realUploadFirst(tabId)) {
    const real = await realFileUpload(tabId, field.id, file).catch(() => null);
    if (real?.ok) return real;
  }
  if (file && field.chooserBox) {
    const real = file.localPath ? await realFileUpload(tabId, field.id, file).catch(() => null) : null;
    return real?.ok ? real : { ok: false, error: 'The file picker did not take the PDF: attach it yourself.', manualUpload: true };
  }
  // A date in parts (Workday's Month / Year boxes): real key presses, part by part, each read back.
  if (!file && field.dateParts?.length) {
    const date = dateFromAnswer(answer.value, field.dateParts);
    if (!date) return { ok: false, error: `"${answerText(answer.value).slice(0, 40)}" is not a date for this box (${field.placeholder || 'MM/YYYY'})` };
    const typed = await fillDateParts(tabId, field, date);
    if (typed.preserved) return { preserved: true };
    if (!typed.ok) return { ok: false, error: typed.error };
    const issue = await inForm(tabId, (id) => globalThis.__qtsApplyForm.fieldIssue(id), [field.id]).catch(() => '');
    return issue && !REQUIRED_MESSAGE.test(issue) ? { ok: false, error: issue } : { ok: true };
  }
  // An "Add file" button that makes its file box only when clicked (HiBob): the page is set, in its
  // own world, to hand this file to the next file box it opens instead of showing the file picker.
  if (file?.base64 && field.buttonUpload) {
    await pageScript({
      target: { tabId }, world: 'MAIN',
      func: (base64, filename, mimeType) => {
        const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
        const give = (input) => {
          const transfer = new DataTransfer();
          transfer.items.add(new File([bytes], filename, { type: mimeType || 'application/pdf' }));
          input.files = transfer.files;
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
        };
        // The page's own click and picker, kept once: set up twice (a second try), the second set-up's undo
        // put back the first one's catcher, and every file box after it took nothing (HiBob, 2026-12-04).
        const natives = window.__qtsNativeFilePick || (window.__qtsNativeFilePick = {
          click: HTMLInputElement.prototype.click, picker: HTMLInputElement.prototype.showPicker,
        });
        const { click, picker } = natives;
        const restore = () => { HTMLInputElement.prototype.click = click; if (picker) HTMLInputElement.prototype.showPicker = picker; };
        HTMLInputElement.prototype.click = function qtsClick() {
          if (this.type !== 'file') return click.call(this);
          restore(); give(this); return undefined;
        };
        if (picker) HTMLInputElement.prototype.showPicker = function qtsPicker() {
          if (this.type !== 'file') return picker.call(this);
          restore(); give(this); return undefined;
        };
        // Never left in place: undone after 8 s if no file box was opened.
        setTimeout(restore, 8000);
      },
      args: [file.base64, file.filename, file.mimeType || 'application/pdf'],
    }).catch(() => null);
  }
  // A search or suggestion box gets Chrome's own input (fillBox); any other box the form engine's.
  // (An address, city, location or country: one try, 2026-11-30.)
  const oneTry = Boolean(answer?.place) && !file;
  const fill = (fieldId) => (file
    ? inForm(tabId, (id, value, upload, guard) => globalThis.__qtsApplyForm.fillField(id, value, upload, guard), [fieldId, answer.value ?? null, file, field])
    : fillBox(tabId, fieldId, answer.value ?? null, oneTry ? { ...field, oneTry: true } : field));
  let fieldId = field.id;
  // The usual case in ONE trip: filled, and the site's reaction read with it (fillAndInspect). A
  // suggestion box, an upload, or an engine without it takes the separate trips, as before.
  let inspected = null;
  let result = null;
  // A React Select list (Greenhouse…): the choice set through the list's own code, nothing opened or
  // clicked (2026-11-29). Not such a list: the usual way below. Its choices without the answer: back to
  // the caller, which decides again with them (as after opening the list).
  let viaReact = false;
  // (A site that lost a list's answer before takes only real clicks, 2026-12-01: no pick through its code.)
  if (!file && ['menu', 'combobox'].includes(field.kind) && answer.value != null && typeof answer.value !== 'boolean'
    && !(await realPickFirst(tabId))) {
    const picked = await reactListPick(tabId, fieldId, answer.value, field.optionsSource === 'react');
    // (A pick that did not read back as chosen goes on the usual way below, as before 2026-11-29.)
    if (picked.handled && !picked.ok && !picked.readBack) return { ok: false, error: picked.error || 'not taken', choices: picked.choices || [], react: true };
    if (picked.handled && picked.ok) { viaReact = true; result = { ok: true }; }
  }
  // A list on a site whose lists ignore simulated picks: straight to the real click below.
  // Every list (2026-11-29, the Manager's rule): opened with a click and its option clicked, exactly as a
  // person picks it; no simulated attempt first (that one typed into a list's search box and filtered or
  // broke it). Only when real input is impossible here, the form engine's own pick (below).
  const realFirst = !viaReact && !file && ['menu', 'combobox'].includes(field.kind) && answer.value != null && typeof answer.value !== 'boolean';
  if (realFirst) result = { ok: false, error: 'a list: picked with a click' };
  // A site that lost a typed answer before (the self-heal learned it, 2026-12-01): its boxes are typed for real.
  if (!file && !realFirst && !viaReact && REAL_TYPE_KINDS.has(field.kind) && typeof answer.value === 'string'
    && answer.value.trim() && await realTypeFirst(tabId) && !(await managerEditedDuringFill(tabId, field))) {
    const typed = await realTypeBox(tabId, fieldId, answer.value).catch(() => null);
    if (typed?.ok) result = typed;
  }
  if (!file && !realFirst && !viaReact && !result) {
    const once = await inForm(tabId, (id, value, entry) => globalThis.__qtsApplyForm.fillAndInspect?.(id, value, entry) ?? null, [fieldId, answer.value ?? null, field]).catch(() => null);
    if (once?.result) {
      result = once.result;
      if (once.result.ok) inspected = { issue: once.issue || '', unanswered: once.unanswered === true };
    }
    // (2026-12-04, Teamtailor) A phone widget (intl-tel-input) that set itself up just after the fill wipes the
    // box: read back empty, it is filled once more a moment later.
    if (field.kind === 'tel' && once?.result && !once.result.ok && !String(once.result.value ?? '').trim()) {
      await sleep(700);
      const again = await inForm(tabId, (id, value, entry) => globalThis.__qtsApplyForm.fillAndInspect?.(id, value, entry) ?? null, [fieldId, answer.value ?? null, field]).catch(() => null);
      if (again?.result) {
        result = again.result;
        if (again.result.ok) inspected = { issue: again.issue || '', unanswered: again.unanswered === true };
      }
    }
  }
  if (!result) result = await fill(fieldId);
  // A phone box still not holding the number (Spyrosoft's Teamtailor, 2026-12-04: its phone widget wipes a number
  // set from inside the page): typed for real, as a person types it.
  if (!file && field.kind === 'tel' && !result?.ok && !result?.preserved && typeof answer.value === 'string' && answer.value.trim()
    && !(await managerEditedDuringFill(tabId, field))) {
    // The intl-tel-input phone widget (Teamtailor: Spyrosoft, Bluprintx, 2026-12-06) erases every key until its
    // number library loads, which it starts only on the page's "load" event; a page still loading a stuck file
    // never fires it (Bluprintx: over 45 s). Waited for up to 3 s, then that event is given to the page so the
    // widget loads its library, and the number is typed.
    const widget = await inForm(tabId, (id) => Boolean(document.querySelector(`[data-qts-apply-field="${CSS.escape(id)}"]`)?.closest('.iti')), [fieldId]).catch(() => false);
    if (widget) {
      let loaded = false;
      for (let waited = 0; waited < 3000 && !loaded; waited += 500) {
        loaded = await inForm(tabId, () => document.readyState === 'complete').catch(() => true);
        if (!loaded) await sleep(500);
      }
      if (!loaded) {
        await debuggerSend(tabId, 'Runtime.evaluate', { expression: `window.dispatchEvent(new Event('load'))` }).catch(() => {});
        await sleep(2000);
      }
    }
    const typed = await realTypeBox(tabId, fieldId, answer.value).catch(() => null);
    diag('phone-real-type', { field: fieldId, ok: Boolean(typed?.ok) });
    if (typed?.ok) { result = typed; inspected = null; }
  }
  if (result?.preserved) return { preserved: true };
  // A file the page's own code would not take from inside the page (Greenhouse's embedded form: "reading
  // 'uploadFile'", 2026-12-01): set as Chrome's file chooser sets it, from the PDF on this PC, once.
  // Taken by the box but not by the site (SoftServe, 2026-12-04: no file name shown, "The field is required"):
  // given once more as Chrome's file chooser gives it.
  if (file && result?.ok && file.localPath) {
    await sleep(500);
    const refused = await inForm(tabId, (id, name) => globalThis.__qtsApplyForm.uploadRefused?.(id, name) || false, [fieldId, file.filename]).catch(() => false);
    if (refused) result = { ok: false, error: 'the site did not take the file' };
  }
  if (file && !result?.ok && result?.uploadState !== 'pending' && file.localPath) {
    const real = await realFileUpload(tabId, fieldId, file).catch(() => null);
    if (real?.ok) {
      result = real;
      await rememberRealInputSite(tabId, 'upload');
    }
  }
  // The page may rebuild a field after another answer (BambooHR); find it again by its question.
  // Never a box of an Experience / Education entry: every entry asks the same questions ("Job
  // Title"), and the first one found would be another job's.
  if (result?.error === 'The field is no longer on the page.' && field.entryBox) return { gone: true };
  if (result?.error === 'The field is no longer on the page.') {
    inspected = null;
    // (Never a question already met in this pass, 2026-11-29: with two "If yes, please specify" boxes the
    // first one, already answered, was overwritten with the second one's answer.)
    const again = (await inFormOnceMore(tabId, () => globalThis.__qtsApplyForm.scanForm(), [], []) || [])
      .find((entry) => entry.label === field.label && entry.kind === field.kind && !entry.hidden && !seen?.has?.(entry.id));
    if (!again) return { gone: true };
    seen.add(again.id);
    fieldId = again.id;
    if (await managerEditedDuringFill(tabId, { ...field, id: fieldId })) return { preserved: true };
    result = await fill(fieldId);
    if (result?.preserved) return { preserved: true };
  }
  // A dropdown that ignored simulated events gets real clicks, and so does a text box that ended up
  // empty: it keeps a value only when one of its suggestions is clicked (Lever's location).
  const emptied = field.kind === 'text' && !String(result?.value ?? '').trim();
  // (A suggestion box already had its real input: left for the Manager to pick.)
  if (!result?.ok && !result?.pickYourself && (['menu', 'combobox'].includes(field.kind) || emptied) && !file) {
    inspected = null;
    if (await managerEditedDuringFill(tabId, { ...field, id: fieldId })) return { preserved: true };
    // (The answer's other wordings, "Cell" for "Mobile", are looked for in the same opening of the list.)
    // A place in a search list (2026-11-30): its one search ("City, Country", Enter, the dropdown's
    // match) instead of a click, a typed first word, and a second search.
    const placeSearch = oneTry && field.kind === 'combobox' && !Array.isArray(answer.value)
      && await inForm(tabId, (id) => globalThis.__qtsApplyForm.suggestionBox(id), [fieldId]).catch(() => false);
    let real = placeSearch
      ? await realSuggestionFill(tabId, { ...field, id: fieldId, oneTry: true }, answer.value).then((typed) => (typed.ok ? { ok: true } : { ok: false, error: typed.error, choices: typed.choices || [], ...(typed.preserved ? { preserved: true } : {}) }))
      : await pickWithRealClick(tabId, { ...field, id: fieldId, ...(oneTry ? { oneTry: true, placeFact: answer.place, placeMeant: answer.intended ?? answer.value } : {}) }, answer.value, { alternatives: Array.isArray(answer.alternatives) ? answer.alternatives : [] });
    if (real.preserved) return { preserved: true };
    // A search list that showed nothing at all (its search never woke up: some search only on a key press):
    // its own way once, the answer pasted whole, then Backspace and its last letter. Still one search with
    // the answer, never another wording (2026-11-29).
    if (!oneTry && !real.ok && !real.preserved && !real.choices?.length && realFirst && field.kind === 'combobox' && answer.value != null
      && !Array.isArray(answer.value) && await inForm(tabId, (id) => globalThis.__qtsApplyForm.suggestionBox(id), [fieldId]).catch(() => false)) {
      const typedOnce = await realSuggestionFill(tabId, { ...field, id: fieldId }, answer.value);
      if (typedOnce.preserved) return { preserved: true };
      real = typedOnce.ok ? { ok: true } : { ...real, choices: typedOnce.choices?.length ? typedOnce.choices : real.choices };
    }
    // The choices either way of opening it showed go to the AI, so it picks one the field has.
    const choices = real.choices?.length ? real.choices : result?.choices;
    result = real.ok ? { ok: true } : { ok: false, error: `${result?.error || 'not taken'}; with real clicks: ${real.error}`, choices };
    // Real input impossible here (the box off the screen, the debugger refused): the form engine's own
    // pick, once. A list that simply lacks the answer is not tried again (it stays for the Manager).
    if (!result.ok && realFirst && /not on the screen|real clicks failed|cursor could not/i.test(String(real.error || ''))) {
      const once = await inForm(tabId, (id, value, entry) => globalThis.__qtsApplyForm.fillAndInspect?.(id, value, entry) ?? null, [fieldId, answer.value ?? null, field]).catch(() => null);
      if (once?.result?.ok) {
        result = once.result;
        inspected = { issue: once.issue || '', unanswered: once.unanswered === true };
      }
    }
  }
  // Radio and tick-box options a site ignores simulated clicks on get real clicks on their labels.
  if (!result?.ok && ['radio', 'checkbox-group'].includes(field.kind)) {
    inspected = null;
    if (await managerEditedDuringFill(tabId, { ...field, id: fieldId })) return { preserved: true };
    const real = await checkWithRealClick(tabId, { ...field, id: fieldId }, answer.value);
    result = real.ok ? { ok: true } : { ok: false, error: `${result?.error || 'not taken'}; with real clicks: ${real.error}` };
  }
  if (!result?.ok && await managerEditedDuringFill(tabId, { ...field, id: fieldId })) return { preserved: true };
  if (!result?.ok) return { ok: false, error: result?.error || `it holds "${result?.value ?? ''}"`, choices: result?.choices || [], ...(result?.manualUpload ? { manualUpload: true } : {}), ...(result?.uploadState ? { uploadState: result.uploadState } : {}), ...(result?.pickYourself ? { pickYourself: true } : {}) };
  const issue = inspected ? inspected.issue : await inForm(tabId, (id) => globalThis.__qtsApplyForm.fieldIssue(id), [fieldId]).catch(() => '');
  // "This field is required" left from before the pick, under a field that now holds its answer, is
  // not the site rejecting it: the answer matched, and the field is not filled again.
  if (issue && REQUIRED_MESSAGE.test(issue)) {
    const empty = inspected ? inspected.unanswered
      : await inForm(tabId, (entry) => globalThis.__qtsApplyForm.isUnanswered(entry), [{ ...field, id: fieldId }]).catch(() => true);
    if (!empty) {
      // The box is touched (focused and left), so the site checks it again and its old message goes, as
      // when the Manager clicks it (2026-11-30: Greenhouse's dropdowns kept "This field is required").
      await inForm(tabId, (id) => globalThis.__qtsApplyForm.touchField?.(id) ?? '', [fieldId]).catch(() => '');
      return { ok: true, ...(viaReact ? { react: true } : {}) };
    }
  }
  // A list that shows the answer typed in but marks it invalid (Oracle's cx-select, 2026-12-01: "I have never
  // worked for Akamai" typed, the choice "… Akamai Technologies" never picked): picked once with a real click.
  if (issue && !file && ['menu', 'combobox'].includes(field.kind) && answer.value != null && !Array.isArray(answer.value) && typeof answer.value !== 'boolean') {
    const again = await pickWithRealClick(tabId, { ...field, id: fieldId }, String(answer.value), { force: true }).catch(() => ({ ok: false }));
    if (again.ok && !(await inForm(tabId, (id) => globalThis.__qtsApplyForm.fieldIssue(id), [fieldId]).catch(() => ''))) return { ok: true };
  }
  // A file the box seemed to take but the site then flagged (Greenhouse's embedded form: "Resume/CV*" and
  // "reading 'uploadFile'", 2026-12-01): set once more as Chrome's file chooser sets it.
  if (issue && file?.localPath) {
    // A file the page already shows (still loading: Workday reads "<name> loading", then "Successfully
    // Uploaded!") is waited for, never given twice (2026-12-06: Workday got the résumé two times).
    if (file.filename && await inForm(tabId, (name) => String(document.body?.innerText || '').includes(name), [file.filename]).catch(() => false)) {
      for (let waited = 0; waited < 8000; waited += 500) {
        await sleep(500);
        const still = await inForm(tabId, (id) => globalThis.__qtsApplyForm.fieldIssue(id), [fieldId]).catch(() => '');
        if (!still || REQUIRED_MESSAGE.test(still)) return { ok: true };
      }
      return { ok: false, error: issue };
    }
    const real = await realFileUpload(tabId, fieldId, file).catch(() => null);
    if (real?.ok && !(await inForm(tabId, (id) => globalThis.__qtsApplyForm.fieldIssue(id), [fieldId]).catch(() => ''))) return real;
  }
  return issue ? { ok: false, error: issue } : { ok: true, ...(viaReact ? { react: true } : {}) };
}

/**
 * Fills one step of the form in rounds. Each round: the profile's answers first, each checked
 * against what the site accepts; then one ChatGPT request for the questions the profile could not
 * answer and the profile answers the site rejected (with the profile's value as a hint); then
 * ChatGPT's answers, with one follow-up for any the site rejects. A new round answers questions
 * those answers revealed. Nothing here ends the application: what it cannot do becomes a problem
 * for the Manager's review. Returns { used, problems, canAskAgain }.
 */
/**
 * Fills one form page. options.assist (Normal Apply): only documents, profile facts and reusable
 * answers (no AI), never a text box that already holds something, never a box options.skip(field)
 * says was met on an earlier pass, and never a box outside the application. The résumé and cover
 * letter are prepared once per application and reused on every page.
 */
/**
 * The fields of a list that are still empty on the page (uploads left out). The others are marked
 * seen, so a pass that answers only empty boxes does not read them again.
 */
async function onlyEmptyFields(tabId, fields, seen) {
  if (!fields.length) return fields;
  const empty = new Set(await inForm(tabId, (list) => list
    .filter((field) => field.kind !== 'file' && globalThis.__qtsApplyForm.isUnanswered(field))
    .map((field) => field.id), [fields]).catch(() => []));
  for (const field of fields) if (!empty.has(field.id)) seen.add(field.id);
  return fields.filter((field) => empty.has(field.id));
}

/**
 * A job's PDF folder (relative to Downloads) as its full Windows path: from a file this Chrome saved
 * there, else from any file saved in Downloads; "Downloads\..." when this Chrome saved nothing yet.
 */
async function fullDownloadsPath(folder) {
  const relative = String(folder || '').replace(/\//g, '\\').replace(/\\+$/, '');
  if (!relative) return '';
  const pattern = relative.split('\\').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\\\/]');
  try {
    const [saved] = await chrome.downloads.search({ filenameRegex: `${pattern}[\\\\/]`, orderBy: ['-startTime'], limit: 1 });
    const at = saved?.filename ? saved.filename.replace(/\//g, '\\').toLowerCase().indexOf(relative.toLowerCase()) : -1;
    if (at >= 0) return saved.filename.replace(/\//g, '\\').slice(0, at + relative.length);
    const [any] = await chrome.downloads.search({ filenameRegex: '[\\\\/]Downloads[\\\\/]', orderBy: ['-startTime'], limit: 1 });
    const downloads = String(any?.filename || '').replace(/\//g, '\\').match(/^(.*?\\Downloads)\\/i);
    if (downloads) return `${downloads[1]}\\${relative}`;
  } catch { /* Downloads cannot be read: the short form below. */ }
  return `Downloads\\${relative}`;
}

async function fillFormPage(tabId, application, keepAlive, step, options = {}) {
  const attempts = [];
  stepAttemptsByTab.set(tabId, attempts);
  try {
    return await fillFormPageBody(tabId, application, keepAlive, step, options, attempts);
  } finally { stepAttemptsByTab.delete(tabId); }
}

async function fillFormPageBody(tabId, application, keepAlive, step, options, stepAttempts) {
  const helpers = self.__qtsApplyAnswers;
  const assist = options.assist === true;
  if (assist) application.normalApplyAnswers = true;
  const skip = options.skip || (() => false);
  // Normal Apply allows documents, profile facts and reusable answers. Auto Apply passes its own
  // source allowlist, which also includes required agreements. Unanswered fields are never sent to AI.
  const normalApply = assist || application.normalApplyAnswers === true;
  const allowed = normalApply ? NORMAL_APPLY_SOURCES : options.sources || null;
  let noAi = normalApply || options.noAi === true;
  let accountPage = false;
  const unresolved = [];
  // Auto Apply: AI answers filled though the documents and approved facts do not show them, with why;
  // provisional until the Manager accepts or edits each (the site's Submit waits for that).
  const provisional = [];
  const used = {};
  const problems = [];
  let canAskAgain = false;
  const seen = new Set();
  await inForm(tabId, context => globalThis.__qtsApplyForm.setUploadContext(context), [{ attemptId: application.attemptId, step }]);
  let documents = application.applyDocuments || (assist ? application.assistDocuments || null : null);
  // Normal Apply: PDFs that cannot be read pause only the uploads; profile facts and saved answers
  // still fill, and the panel offers Retry / Link existing PDFs for the uploads.
  let documentsError = null;
  const loadDocuments = async () => {
    // Uploads already paused (an earlier read failed): no new read until the Manager chooses Retry.
    if (options.uploadsPaused?.()) { documentsError = { message: '', paused: true }; return null; }
    try {
      return await fetchApplyDocuments(application.attemptId, application.documentPaths);
    } catch (error) {
      if (!assist || !(error instanceof ApplyStop) || error.keepTab === false) throw error;
      documentsError = error;
      return null;
    }
  };
  const keepDocuments = (ready) => {
    if (!ready?.resume?.base64) return;
    application.applyDocuments = ready;
    if (assist) application.assistDocuments = ready;
  };
  let rechecked = false;
  // The step's report: every question met, how long each stage took, how many AI requests.
  const metFields = new Map();
  const timings = { discovery: 0, ai: 0, checks: 0 };
  const stepStarted = Date.now();
  const aiCallsBefore = application.aiCalls || 0;
  // (One per question and message, with the question's words, kind and required mark, 2026-11-29: as
  // the API flow's, so two same-worded questions are two problems and the checklist lists both.)
  const problem = (message, field = null, kind = 'field') => {
    const fieldId = field?.id ?? null;
    if (problems.some((entry) => entry.message === message && entry.fieldId === fieldId)) return;
    problems.push({ message, fieldId, kind, ...(field?.label ? { label: String(field.label).slice(0, 300) } : {}),
      ...(field?.kind ? { fieldKind: field.kind } : {}), ...(typeof field?.required === 'boolean' ? { required: field.required } : {}) });
  };
  // An AI answer that changed a profile fact's meaning, not only its form ("United Kingdom" for a
  // profile saying Romania), is never filled: the Manager fills that question.
  /**
   * Dependent lists (Country → Region → City): a dropdown below a choice filled in this round may
   * offer other choices now. Its choices are read again (from the page; a list read by a click is
   * opened again, never typed into) and its answer decided again with them: the profile or a
   * reusable answer may fit now, and the AI gets the current list. Returns the questions left for the AI.
   */
  const refreshDependentChoices = async (toAsk, position, lastFilledChoice) => {
    if (lastFilledChoice < 0) return toAsk;
    const changed = [];
    for (const field of toAsk) {
      if (!['select', 'menu', 'combobox'].includes(field.kind) || (position.get(field.id) ?? -1) <= lastFilledChoice) continue;
      let options = await inForm(tabId, (id) => globalThis.__qtsApplyForm.currentChoices(id), [field.id]).catch(() => null);
      let partial = false;
      if (!options && field.optionsSource === 'click') {
        const read = await inForm(tabId, (id) => globalThis.__qtsApplyForm.discoverComboboxChoices(id), [field.id]).catch(() => null);
        options = read?.options?.length ? read.options : null;
        partial = Boolean(read?.partial);
      }
      if (!options || JSON.stringify(options) === JSON.stringify(field.options || [])) continue;
      diag('dependent', { id: field.id, question: String(field.label || '').slice(0, 80), before: (field.options || []).length, after: options.length });
      field.options = options;
      field.optionsPartial = partial || options.length >= 300 || undefined;
      changed.push(field);
    }
    if (!changed.length) return toAsk;
    // Decided afresh: the earlier hint and value meant were for the old choices.
    const plain = changed.map((field) => {
      const copy = { ...field };
      delete copy.hint;
      delete copy.intended;
      delete copy.fact;
      return copy;
    });
    const again = helpers.resolveFields(plain, application.candidate, application.savedAnswers, {
      exchangeRates: application.exchangeRates,
      today: new Date(),
      coverLetterText: application.job.coverLetterText,
      // Worked out from the profile: worked for this company?, EU work rights in the job's country.
      experiences: application.profileDetails?.experiences || [], jobCompany: application.job.company || '', jobLocation: application.job.location || '',
      // Auto Apply: its own answer rules (no built-in notice default; more question wordings).
      normalApply, autoApply: Boolean(application.factSources),
    });
    for (const entry of again.byHand || []) problem(entry.message, entry, assist ? 'profile' : 'field');
    const left = toAsk.filter((field) => !changed.includes(field));
    for (const field of plain) {
      const answer = again.answers[field.id];
      const reopened = again.open.find((entry) => entry.id === field.id);
      if (answer && !answer.file && (!allowed || allowed.has(answer.source))) {
        const outcome = await fillAndCheck(tabId, field, answer, null, seen);
        if (outcome.ok) {
          used[usedKey(used, field)] = { ...answer, step, fieldId: field.id, ...fieldFacts(field) };
          continue;
        }
        if (!outcome.gone) left.push({ ...field, hint: `The candidate's profile or a reusable answer says "${answerText(answer.saved ?? answer.value)}", but the site did not take it (${outcome.error}); give it in a form this field takes.`, intended: answer.intended ?? answerText(answer.saved ?? answer.value), ...(answer.fact ? { fact: answer.fact } : {}) });
      } else if (reopened) {
        left.push(reopened);
      }
    }
    return left;
  };
  // A question answered in this step that still shows its answer is never filled again: not when
  // the page draws it anew after the pick (a new element, so a new id), not when a check cannot
  // see the answer in its box (a chip beside it).
  const stillAnswered = async (field) => {
    const before = HAS_WORDS.test(field.label || '') ? used[field.label] : null;
    if (!before || before.step !== step) return false;
    const empty = await inForm(tabId, (entry) => globalThis.__qtsApplyForm.isUnanswered(entry), [field]).catch(() => true);
    if (!empty) return true;
    return inForm(tabId, (id, text) => globalThis.__qtsApplyForm.choiceShown(id, text), [field.id, answerText(before.value)]).catch(() => false);
  };
  const keepProfileMeaning = (answersById, fields) => {
    // Required questions the AI could not answer in a form their field takes: the Manager's.
    for (const entry of (application.aiUnanswered || []).splice(0)) {
      problem(`Fill by hand: "${entry.label}" — ${aiName(application)} gave no answer this field takes (${entry.reason}).`, entry);
    }
    for (const entry of (application.aiReview || []).splice(0)) {
      problem(`Fill by hand: "${entry.label}" — ${aiName(application)} found nothing in the profile, résumé, or job description to answer it.`, entry);
    }
    for (const field of fields) {
      const answer = answersById[field.id];
      if (!answer) continue;
      // Auto Apply leaves factual judgment to the Manager's review; response shape and field
      // constraints were already checked by parseAnswerReply.
      if (application.factSources) continue;
      if (helpers.keepsMeaning(field, answer.value)) {
        if (answer.alternatives) answer.alternatives = answer.alternatives.filter((value) => helpers.keepsMeaning(field, value));
        continue;
      }
      delete answersById[field.id];
      const from = field.fact === 'answer' ? 'the reusable answer' : 'the profile';
      problem(`Fill by hand: "${field.label}" — ${from} says "${field.intended}", and ${aiName(application)}'s "${answerText(answer.value)}" does not say the same.`, field);
    }
    return answersById;
  };
  // The site has just filled this form from the résumé QTS attached in this pass.
  let siteFilledNow = false;
  for (let round = 0; round < APPLY_FILL_ROUNDS + 1; round += 1) {
    // A caller that can be stopped (Auto Apply: Cancel, Stop all, a lost claim) stops between rounds.
    if (options.stop && await options.stop()) throw new ApplyStop('Stopped.', { skip: false, keepTab: false });
    const fields = assist
      ? await inForm(tabId, () => globalThis.__qtsApplyForm.scanForAssist())
      : round === 0
        ? await waitForFormFields(tabId, { minFields: step > 1 ? 1 : 3 })
        : await inForm(tabId, () => globalThis.__qtsApplyForm.scanForm());
    if (round === 0 && !assist) {
      await inForm(tabId, () => globalThis.__qtsApplyForm.declineCookies()).catch(() => false);
      const page = await inForm(tabId, (current) => globalThis.__qtsApplyForm.classifyPage(current), [fields || []]).catch(() => null);
      accountPage = ['authentication_required', 'registration_required', 'verification_required'].includes(page?.type);
      if (accountPage) {
        noAi = true;
        problem('This page needs account or verification details. Enter passwords and one-time codes yourself, then use the site’s sign-in/continue control; QTS will resume on the next application page.');
      }
      if (application.factSources) {
        // Auto Apply never bypasses a CAPTCHA or supplies a one-time verification code.
        const gate = await inForm(tabId, () => globalThis.__qtsApplyForm.pageGate()).catch(() => null);
        if (gate?.kind === 'bot_check') {
          noAi = true;
          problem(`Solve the human check ("${String(gate.text).slice(0, 60)}") yourself. QTS does not get around it.`);
        }
        // Sections a site draws only when scrolled to are on the page before it is read (round 1 reads again).
        await inForm(tabId, () => globalThis.__qtsApplyForm.revealLazySections()).catch(() => null);
      }
    }
    if (applyDebug) {
      diag('round', { step, round, fields: (fields || []).length, seen: seen.size });
      if (round === 0) {
        const schema = await inForm(tabId, () => globalThis.__qtsApplyForm.formSchema()).catch(() => null);
        diag('form', schema && {
          schemaVersion: schema.schemaVersion,
          pageType: schema.page.type,
          revision: schema.page.revision,
          discoveryStatus: schema.discoveryStatus,
          unresolvedFields: schema.unresolvedFields,
          actions: schema.actions,
          fields: schema.fields.map((entry) => ({
            id: entry.id, question: entry.question.slice(0, 80), elementType: entry.elementType, inputType: entry.inputType,
            valueType: entry.valueType, required: entry.required, options: entry.options.length,
            optionsStatus: entry.optionsDiscovery.status, labelConfidence: entry.labelConfidence, lifecycle: entry.lifecycle,
            filled: Boolean(entry.currentValue),
          })),
        });
      }
    }
    let fresh = [];
    for (const field of fields || []) {
      if (field.hidden || field.disabled || seen.has(field.id)) continue;
      // The Manager's or the site's own text stays; a question met before is the Manager's now.
      // Normal Apply: what the Manager changed always stays; a box QTS could not empty, or one the site
      // filled from the résumé on this first fill, takes QTS's answer when it has one.
      if (options.emptiesFirst && field.managerChanged) continue;
      const replaces = options.emptiesFirst && field.filled
        && (siteFilledNow || options.replaceFilled === true || options.replaceIds?.has(field.id));
      if (assist && ((field.filled && !replaces) || field.unrelated || field.account || skip(field))) continue;
      // Drawn again by the page after its answer was picked (a new element): kept as it is.
      if (await stillAnswered(field)) {
        seen.add(field.id);
        used[field.label].fieldId = field.id;
        continue;
      }
      fresh.push(field);
    }
    // Auto Apply's Ask AI: only boxes still empty (required or not); whatever holds a value stays.
    if (options.onlyEmpty) fresh = await onlyEmptyFields(tabId, fresh, seen);
    if (!fresh.length) {
      // Complete before review: a required question still empty (an answer the site dropped, or
      // one asked before it was ready) gets one more round, as if new.
      if (rechecked) break;
      rechecked = true;
      const empty = await inForm(tabId, () => globalThis.__qtsApplyForm.emptyRequired()).catch(() => []);
      let again = 0;
      for (const entry of empty || []) {
        // Already listed for the Manager with its reason (by hand, AI gave nothing it takes): not retried.
        if (problems.some((known) => known.fieldId && known.fieldId === entry.id)) continue;
        // One the page shows answered another way (a chip, a value outside its box) stays answered.
        if (await stillAnswered((fields || []).find((field) => field.id === entry.id) || entry)) continue;
        seen.delete(entry.id);
        again += 1;
      }
      if (!again) break;
      continue;
    }
    for (const field of fresh) seen.add(field.id);
    // Résumé first: a form that reads the résumé to fill itself ("Autofill from resume", "Easy
    // Apply") gets it before anything else, once per application. The form is then read again.
    const autofill = !application.resumeAutofillTried && fresh.find((field) => helpers.isAutofillUpload(field));
    if (autofill) {
      if (!documents && !documentsError) {
        documents = await loadDocuments();
        if (documents) {
          application.documentsFolder = documents.folder;
          keepDocuments(documents);
        }
      }
      if (options.stop && await options.stop()) throw new ApplyStop('Stopped.', { skip: false, keepTab: false });
      application.resumeAutofillTried = true;
      if (documents?.resume?.base64 && !pdfUploadedOnce(application, documents.resume)) {
        const outcome = await fillAndCheck(tabId, autofill, { file: 'resume', source: 'documents' }, { ...documents.resume, mimeType: 'application/pdf' }, seen);
        if (outcome.ok || outcome.preserved) notePdfUploaded(application, documents.resume);
        if (outcome.ok) {
          application.siteFilledFromResume = true;
          siteFilledNow = true;
          await waitForSiteFill(tabId);
          for (const field of fresh) if (field.id !== autofill.id) seen.delete(field.id);
          round -= 1;
          continue;
        }
        if (!outcome.ok) problem(outcome.error || 'Check the resume parser upload before continuing.', autofill, 'upload');
      }
    }
    for (const field of fresh) metFields.set(field.id, field);
    const discoveryStarted = Date.now();
    // The assistant opens only the lists it has an answer for: no list opens on the page for nothing.
    const discoveryContext = {
      exchangeRates: application.exchangeRates, today: new Date(), coverLetterText: application.job.coverLetterText, normalApply, autoApply: Boolean(application.factSources),
      experiences: application.profileDetails?.experiences || [], jobCompany: application.job.company || '', jobLocation: application.job.location || '',
    };
    // A list the profile or a saved answer of the same meaning may answer is opened too (its choices decide).
    const toDiscover = assist
      ? fresh.filter((field) => allowed.has(helpers.resolveFields([field], application.candidate, application.savedAnswers, discoveryContext).answers[field.id]?.source)
        || (normalApply && helpers.worthReading?.(field, application.candidate, application.savedAnswers, discoveryContext)))
      : fresh;
    // A phone's country-code list is always looked up (its choice comes from the candidate's number).
    for (const field of fresh) if (isPhoneCodeList(field) && !toDiscover.includes(field)) toDiscover.push(field);
    const changedByLooking = await readComboboxOptions(tabId, toDiscover, options.stop, application.candidate);
    timings.discovery += Date.now() - discoveryStarted;
    for (const field of changedByLooking) {
      problem(`Check "${field.label}": looking at its choices changed it; set it as it should be.`, field);
    }
    const resolved = helpers.resolveFields(fresh, application.candidate, application.savedAnswers, {
      exchangeRates: application.exchangeRates,
      today: new Date(),
      coverLetterText: application.job.coverLetterText,
      // Worked out from the profile: worked for this company?, EU work rights in the job's country.
      experiences: application.profileDetails?.experiences || [], jobCompany: application.job.company || '', jobLocation: application.job.location || '',
      // Auto Apply: no built-in defaults for personal facts the profile lacks (notice, start date).
      normalApply, autoApply: Boolean(application.factSources),
    });
    const { answers } = resolved;
    // The assistant fills only documents, profile facts, reusable answers, and required agreements;
    // the rest is the Manager's.
    if (allowed) for (const [id, answer] of Object.entries(answers)) if (!allowed.has(answer.source)) delete answers[id];
    diag('resolved', { step, round, answered: Object.keys(answers).length, toAi: resolved.open.length, byHand: (resolved.byHand || []).length });
    // A personal fact the profile lacks is the Manager's to fill, never the AI's to guess.
    for (const entry of resolved.byHand || []) {
      // A box the site filled from the résumé already has its answer.
      if (options.emptiesFirst && fresh.some((field) => field.id === entry.id && field.filled)) continue;
      problem(entry.message, entry, assist ? 'profile' : 'field');
    }
    // "Fill again" reuses this application's earlier answers instead of asking ChatGPT again.
    const open = resolved.open.filter((field) => {
      // What the site filled from the résumé is kept, not asked of the AI again.
      if (application.siteFilledFromResume && field.filled) return false;
      // Auto Apply: a question the AI's answer to was refused earlier in this application stays the
      // Manager's, without asking the AI again.
      const refused = HAS_WORDS.test(field.label || '') && application.aiRefused?.get(field.label);
      if (refused) {
        if (!unresolved.some((entry) => entry.id === field.id)) unresolved.push({ id: field.id, label: field.label, required: Boolean(field.required), reason: refused });
        if (field.required) problem(`Review "${field.label}": ${aiName(application)}'s answer was not filled because ${refused}.`, field);
        return false;
      }
      const cached = HAS_WORDS.test(field.label || '') && application.answerCache?.get(field.label);
      if (!cached || (normalApply && !allowed.has(cached.source))) return true;
      if (normalApply) return true; // Re-resolve saved values; cached provenance may be stale.
      answers[field.id] = cached;
      return false;
    });
    if (!documents && !documentsError && Object.values(answers).some((answer) => answer.file)) {
      documents = await loadDocuments();
      if (documents) {
        application.documentsFolder = documents.folder;
        keepDocuments(documents);
      }
    }
    // The PDFs could not be read: this pass fills everything else; the uploads wait for Retry.
    if (documentsError) for (const [id, answer] of Object.entries(answers)) if (answer.file) delete answers[id];
    if (options.stop && await options.stop()) throw new ApplyStop('Stopped.', { skip: false, keepTab: false });

    // 1. The profile's answers, in page order; one the site does not take goes to ChatGPT.
    const rejected = [];
    const position = new Map(fresh.map((field, index) => [field.id, index]));
    // The last choice question filled in this round, in page order: lists below it may have changed.
    let lastFilledChoice = -1;
    const noteFilled = (field) => {
      if (field.kind !== 'file') options.onFilled?.(field);
      else options.onUploaded?.(field);
      if (CHOICE_KINDS.has(field.kind)) lastFilledChoice = Math.max(lastFilledChoice, position.get(field.id) ?? -1);
    };
    for (const field of fresh) {
      if (options.stop && await options.stop()) throw new ApplyStop('Stopped.', { skip: false, keepTab: false });
      const answer = answers[field.id];
      if (!answer) {
        // Normal Apply: QTS has no answer for this box, so what it holds stays as it is.
        if (options.emptiesFirst) continue;
        // Filled by the site from the résumé: kept, and listed so the Manager can check it.
        if (field.filled && application.siteFilledFromResume) {
          const value = await inForm(tabId, (id) => globalThis.__qtsApplyForm.shownValue(id), [field.id]).catch(() => '');
          if (value) used[usedKey(used, field)] = { value, source: 'site', step, fieldId: field.id, ...fieldFacts(field) };
          continue;
        }
        // Text left from someone else is emptied; a referral or source code the site filled stays.
        if (field.filled && !open.some((entry) => entry.id === field.id) && !/referr|source|\bcode\b|token|utm/i.test(field.label)) {
          await inForm(tabId, (id) => globalThis.__qtsApplyForm.clearField(id), [field.id]).catch(() => false);
        }
        continue;
      }
      const file = answer.file ? { ...documents?.[answer.file], mimeType: 'application/pdf' } : null;
      if (answer.file && !file?.base64) {
        if (field.required) problem(`Upload the ${answer.file === 'coverLetter' ? 'cover letter' : 'résumé'} by hand: "${field.label}".`, field, 'upload');
        continue;
      }
      // Each PDF once per application (2026-11-30): a box for a PDF already uploaded is not sent it again.
      if (answer.file && pdfUploadedOnce(application, file)) {
        if (await boxShowsUpload(tabId, field.id)) noteFilled(field);
        else if (field.required) problem(pdfOnceMessage(answer.file === 'coverLetter' ? 'cover letter' : 'résumé', field.label), field, 'upload');
        continue;
      }
      // The content engine verifies the expected PDF and deduplicates this destination across retries.
      const outcome = await fillAndCheck(tabId, field, answer, file, seen);
      if (outcome.gone) continue;
      if (answer.file && (outcome.ok || outcome.preserved)) notePdfUploaded(application, file);
      if (outcome.ok) {
        if (!answer.file) used[usedKey(used, field)] = { ...answer, step, fieldId: field.id, ...fieldFacts(field) };
        noteFilled(field);
      } else if (answer.file) {
        // A cover letter that could not be attached is typed instead where the site offers it.
        const typed = !outcome.manualUpload && answer.file === 'coverLetter' && application.job.coverLetterText
          && await inForm(tabId, (id) => globalThis.__qtsApplyForm.enterManually(id), [field.id]).catch(() => false);
        if (!typed && (field.required || outcome.manualUpload)) problem(outcome.manualUpload ? outcome.error : `The ${answer.file === 'coverLetter' ? 'cover letter' : 'résumé'} upload failed: add it by hand ("${field.label}") from the folder above.`, field, 'upload');
      } else if (answer.source === 'documents') {
        if (field.required) problem(`"${field.label}" did not take the cover letter text; paste it by hand.`, field);
      } else {
        // The profile's fact in the words of the choices the field showed ("Rumunia" for
        // "Romania", "RO"): filled without the AI.
        const meant = answer.intended ?? answerText(answer.saved ?? answer.value);
        // (Not for an address, city, location or country: one try, 2026-11-30.)
        const same = (!answer.place && answer.fact && outcome.choices?.length ? helpers.sameFactOption(answer.fact, meant, outcome.choices) : null)
          // A degree by its level among the choices the list showed once opened ("BS" for "Bachelor's Degree",
          // Workday's Online Payments Group 2026-12-06; the education entries do the same).
          ?? (answer.levelOf && outcome.choices?.length ? helpers.degreeOption?.(answer.levelOf.degree, outcome.choices, answer.levelOf.study) ?? null : null);
        if (same) {
          if (options.stop && await options.stop()) throw new ApplyStop('Stopped.', { skip: false, keepTab: false });
          const converted = { ...answer, value: same, intended: meant };
          const again = await fillAndCheck(tabId, field, converted, null, seen);
          if (again.gone) continue;
          if (again.ok) {
            used[usedKey(used, field)] = { ...converted, step, fieldId: field.id, ...fieldFacts(field) };
            noteFilled(field);
            continue;
          }
        }
        // A list that showed no choices at all when opened (Workday's first list of a page still loading,
        // Centific 2026-12-06: "the list has no "No"", then left empty): opened once more after a moment.
        if (!same && !answer.place && !outcome.choices?.length && /the list has no\b/.test(String(outcome.error || ''))) {
          if (options.stop && await options.stop()) throw new ApplyStop('Stopped.', { skip: false, keepTab: false });
          await sleep(1500);
          const again = await fillAndCheck(tabId, field, answer, null, seen);
          if (again.gone) continue;
          diag('list-reopened', { question: String(field.label || '').slice(0, 80), ok: Boolean(again.ok), choices: again.choices?.length || 0 });
          if (again.ok) {
            used[usedKey(used, field)] = { ...answer, step, fieldId: field.id, ...fieldFacts(field) };
            noteFilled(field);
            continue;
          }
        }
        // The value that did not fit goes to ChatGPT with what it was (the profile's fact or a
        // reusable answer and its note), the site's reason, and the choices the field showed;
        // without AI it is the Manager's.
        if (assist || noAi) {
          problem(outcome.pickYourself
            ? `Pick it yourself: "${field.label}" — no suggestion matched ${answer.source === 'reusable' ? 'the reusable answer' : 'the profile\'s'} "${meant}", so the box is left empty.`
            : `Fill by hand: "${field.label}" — the site did not take ${answer.source === 'reusable' ? 'the reusable answer' : 'the profile\'s'} "${meant}".`, field, 'check');
          continue;
        }
        const was = answer.source === 'reusable'
          ? `The reusable answer for this question is "${answer.saved ?? answer.value}"${answer.note ? ` (note: ${answer.note})` : ''}`
          : `The candidate's profile says "${meant}"`;
        rejected.push({
          ...field,
          ...(outcome.choices?.length ? choicesSeen(field, outcome.choices) : {}),
          hint: `${was}, but the site did not take it (${outcome.error}); give it in a form this field takes.`,
          intended: meant,
          ...(answer.fact ? { fact: answer.fact } : {}),
        });
      }
    }

    // 2. One AI request (ChatGPT or Gemini, by the Manager's mode) for the rest; 3. its answers, with
    // one follow-up for any the site rejects.
    let toAsk = [...open, ...rejected];
    // A value that did not fit became a known option on this question before (Apply's question
    // memory): it is filled without the AI, which is asked only when the site still rejects it.
    const remaining = [];
    for (const field of toAsk) {
      // A caller's own sources decide whether remembered choices may fill a box at all.
      const choice = normalApply || (options.sources && !options.sources.has('saved'))
        ? null
        : helpers.findRememberedChoice(field, field.intended, application.rememberedChoices);
      if (!choice || !helpers.keepsMeaning(field, choice)) {
        remaining.push(field);
        continue;
      }
      const outcome = await fillAndCheck(tabId, field, { value: choice, source: 'saved' }, null, seen);
      if (outcome.ok) {
        used[usedKey(used, field)] = { value: choice, source: 'saved', step, fieldId: field.id, ...fieldFacts(field) };
        noteFilled(field);
      } else if (!outcome.gone) remaining.push(field);
    }
    toAsk = await refreshDependentChoices(remaining, position, lastFilledChoice);
    if (toAsk.length && noAi) {
      // Nothing QTS knows for sure answers these: they stay for the Manager (a required one also
      // shows as "Still empty" below and stops the step).
      for (const field of toAsk) {
        if (!unresolved.some((entry) => entry.id === field.id)) unresolved.push({ id: field.id, label: field.label, required: Boolean(field.required) });
      }
    } else if (toAsk.length && !assist) {
      try {
        const aiStarted = Date.now();
        const aiAnswers = keepProfileMeaning(await askAiForAnswers(application, toAsk, keepAlive), toAsk);
        timings.ai += Date.now() - aiStarted;
        const issues = [];
        const fillAnswers = async (answersById, fieldsToFill, onRejected) => {
          for (const field of fieldsToFill) {
            const { alternatives = [], ...first } = answersById[field.id] || {};
            if (!('value' in first)) continue;
            let answer = first;
            let outcome = await fillAndCheck(tabId, field, answer, null, seen);
            // A dropdown whose choices could not be read: the AI's other wordings of the same answer,
            // in its order, before asking it again.
            for (const value of alternatives) {
              if (outcome.ok || outcome.gone) break;
              const next = { ...first, value };
              const tried = await fillAndCheck(tabId, field, next, null, seen);
              if (tried.ok || tried.gone) answer = next;
              // The choices any attempt showed go to the follow-up.
              outcome = tried.ok || tried.gone || tried.choices?.length ? tried : { ...tried, choices: outcome.choices };
            }
            if (outcome.gone) continue;
            if (outcome.ok) used[usedKey(used, field)] = { ...answer, step, fieldId: field.id, ...fieldFacts(field) };
            else onRejected(field, alternatives.length ? { ...first, value: [first.value, ...alternatives] } : first, outcome.error, outcome.choices);
          }
        };
        await fillAnswers(aiAnswers, toAsk, (field, answer, error, choices) => {
          // The follow-up offers the choices the field showed when the answer was typed.
          if (choices?.length) Object.assign(field, choicesSeen(field, choices));
          issues.push({ id: field.id, label: field.label, reason: `the site did not take "${[].concat(answer.value).join(' | ')}": ${error}` });
        });
        if (issues.length) {
          const tried = new Map(issues.map((entry) => [entry.id, entry.reason]));
          try {
            const fixed = keepProfileMeaning(await askAiToFix(application, issues, toAsk, keepAlive), toAsk);
            await fillAnswers(fixed, toAsk.filter((field) => tried.has(field.id)), (field, answer, error) => {
                problem(`Fill by hand: "${field.label}" — the site said: ${error}. Tried: ${tried.get(field.id)}; then "${[].concat(answer.value).join(' | ')}".`, field);
            });
          } catch (error) {
              for (const field of toAsk.filter((entry) => tried.has(entry.id))) {
              problem(`Fill by hand: "${field.label}" — ${tried.get(field.id)}.`, field);
            }
            if (!(error instanceof ApplyStop)) throw error;
          }
        }
      } catch (error) {
        if (error instanceof ApplyStop) throw error;
        canAskAgain = true;
        const reason = error instanceof Error ? error.message : `${aiName(application)} did not answer.`;
        for (const field of toAsk) {
          problem(`${aiName(application)} did not answer "${field.label}" (${reason}). Write it, or Ask ${aiName(application)} again.`, field, 'chatgpt');
        }
      }
      // Auto Apply: every open question the AI left empty stays listed for the Manager.
      if (options.listUnresolved) {
        for (const field of toAsk) {
          if (Object.values(used).some((answer) => answer.fieldId === field.id) || unresolved.some((entry) => entry.id === field.id)) continue;
          unresolved.push({ id: field.id, label: field.label, required: Boolean(field.required) });
        }
      }
    }
    // Let the page show the questions these answers unlock before looking again.
    await sleep(1000);
  }
  // Reconcile attachments in both modes after the page has had time to process the upload.
  // Failure to inspect is a review item, never evidence that an upload succeeded.
  const uploadProblems = await inForm(tabId, async () => {
    const api = globalThis.__qtsApplyForm;
    const verified = await api.verifyUploads();
    const missing = api.emptyRequiredUploads().filter(entry => !verified.some(problem => problem.id === entry.id));
    return [...verified, ...missing.map(entry => ({ ...entry, message: 'A required attachment is still missing. Check this upload manually.' }))];
  }).catch(() => [{ id: null, label: 'Attachments', message: 'Could not verify the attachments. Check them before continuing.' }]);
  for (const entry of uploadProblems) problem(entry.message, entry, 'upload');
  if (assist) {
    // What the Manager must do, and why: an upload, a value the site refused, a fact the profile lacks.
    return { used, problems: problems.filter((entry) => ['upload', 'check', 'profile'].includes(entry.kind)), met: [...metFields.values()], ...(documentsError ? { documentsError } : {}) };
  }
  const checksStarted = Date.now();
  const stillEmpty = await inForm(tabId, () => globalThis.__qtsApplyForm.emptyRequired()).catch(() => []);
  // A question already listed with its reason (a fact the profile lacks) is not listed again.
  const listed = (entry) => problems.some((known) => known.fieldId && known.fieldId === entry.id);
  for (const entry of stillEmpty || []) if (!listed(entry)) problem(`Still empty: "${entry.label}".`, { ...entry, required: true });
  if (application.factSources) {
    // Auto Apply: a required question left unanswered counts here even when the page no longer shows
    // it (the review never says "nothing marked" while one waits).
    const answeredIds = new Set(Object.values(used).map((answer) => answer.fieldId));
    for (const entry of unresolved) {
      if (entry.required && !answeredIds.has(entry.id) && !listed(entry)) problem(`Still empty: "${entry.label}".`, entry);
    }
    // The form that was filled is no longer on the page (a dialog closed, the page changed).
    const shownNow = await inForm(tabId, () => globalThis.__qtsApplyForm.scanForm().filter((field) => !field.hidden).length).catch(() => null);
    if (metFields.size && shownNow === 0) problem('The application form is no longer shown on this page (it may have closed): open it again and check every answer before Submit.');
  }
  // The safety net: questions the page shows as required that Apply could not read, or left empty.
  const unread = await inForm(tabId, () => globalThis.__qtsApplyForm.unreadRequired()).catch(() => []);
  // (Optional ones the page's audit lists, 2026-11-29, are the checklist's to show, not problems.)
  for (const entry of (unread || []).filter((item) => !listed(item) && item.required !== false)) {
    problem(entry.kind === 'unread' ? `QTS couldn't read this question — check it: "${entry.label}".` : `Still empty: "${entry.label}".`,
      { id: entry.id, label: entry.label, required: true, ...(entry.kind === 'unread' ? { kind: 'unread' } : {}) });
  }
  // A frame from another site the browser does not let QTS read may hold questions: the Manager is told.
  const frames = await inForm(tabId, () => globalThis.__qtsApplyForm.unreadableFrames()).catch(() => []);
  for (const host of [...new Set(frames || [])]) problem(`Part of this page comes from ${host}, which QTS cannot read: check it for questions to answer.`);
  const errors = await inForm(tabId, () => globalThis.__qtsApplyForm.fieldErrors()).catch(() => []);
  for (const text of errors || []) problem(`The form shows: ${text}`);
  timings.checks = Date.now() - checksStarted;
  const report = stepReport(step, metFields, used, problems, stepAttempts, {
    ...timings, total: Date.now() - stepStarted,
  }, (application.aiCalls || 0) - aiCallsBefore);
  diag('step-report', report);
  // Unresolved: questions no source answered that are still not answered (another round may have).
  // (By box, 2026-11-29: another question with the same words being answered dropped this one.)
  const filledIds = new Set(Object.values(used).map((answer) => answer.fieldId).filter(Boolean));
  const left = unresolved.filter((entry) => !filledIds.has(entry.id));
  // Provisional: only the answers that were filled in the end.
  return { used, problems, canAskAgain, report, unresolved: left, provisional: provisional.filter((entry) => used[entry.label]?.fieldId === entry.id), ...(documentsError ? { documentsError } : {}) };
}

async function browserName() {
  const stored = await chrome.storage.local.get('qtsBrowserName');
  return stored.qtsBrowserName || `Chrome · ${String(await self.__qtsApiWorker.workerBrowserKey()).slice(0, 4).toUpperCase()}`;
}

/**
 * A form step's report, from what the runner already keeps (no second record): the answer plan
 * (each question met: its type, the source and status of its answer) and the execution results
 * (each fill attempt: verified or why not), with totals, stage times, and AI requests. Values are
 * never in it: questions and sources only.
 */
function stepReport(step, metFields, used, problems, attempts, timings, aiCalls) {
  const answered = new Map(Object.values(used).filter((entry) => entry.fieldId).map((entry) => [entry.fieldId, entry]));
  // Uploads are not kept with the typed answers: a verified upload attempt counts as answered.
  for (const attempt of attempts) {
    if (attempt.action === 'upload' && attempt.verified && !answered.has(attempt.fieldId)) answered.set(attempt.fieldId, { source: attempt.source });
  }
  const flagged = new Map(problems.filter((entry) => entry.fieldId).map((entry) => [entry.fieldId, entry.message]));
  const plan = [...metFields.values()].map((field) => {
    const answer = answered.get(field.id);
    return {
      fieldId: field.id,
      // (Up to 200 characters, 2026-11-29: the checklist shows this question; at 80 two long legal
      // questions with the same start looked alike.)
      question: String(field.label || '').slice(0, 200),
      type: field.kind,
      required: Boolean(field.required),
      options: (field.options || []).length,
      optionsStatus: !CHOICE_KINDS.has(field.kind) ? 'not_applicable' : !(field.options || []).length ? 'unknown' : field.optionsPartial ? 'partial' : 'complete',
      source: answer?.source || null,
      status: answer ? 'verified' : flagged.has(field.id) ? 'needs_review' : field.labelUnresolved ? 'unresolved' : 'left',
      ...(flagged.has(field.id) ? { reason: String(flagged.get(field.id)).slice(0, 160) } : {}),
    };
  });
  const count = (status) => plan.filter((entry) => entry.status === status).length;
  return {
    step,
    fields: plan.length,
    verified: count('verified'),
    needsReview: count('needs_review'),
    unresolved: count('unresolved'),
    left: count('left'),
    attempts: attempts.length,
    failedAttempts: attempts.filter((entry) => !entry.verified && !entry.gone).length,
    aiCalls,
    timingsMs: timings,
    plan,
    execution: attempts,
  };
}

/**
 * The choices a failed fill showed (often search results for what was typed), for the follow-up:
 * never a complete list, and a complete list read before is kept.
 */
function choicesSeen(field, choices) {
  return field.options?.length && !field.optionsPartial ? {} : { options: choices, optionsPartial: true };
}

// A question's text has words; a lone required mark ("*") does not.
const HAS_WORDS = /\p{L}{2}/u;

/**
 * The record's name for a field's answer: its question, unless that has no words or another field
 * already answered under it; then made unique, so answers never overwrite each other.
 */
function usedKey(used, field) {
  const label = String(field.label || '').trim();
  const base = HAS_WORDS.test(label) ? label : `${label || 'Question'} (${field.id})`;
  let key = base;
  for (let count = 2; used[key] && used[key].fieldId !== field.id; count += 1) key = `${base} (${count})`;
  return key;
}

// What Apply's question memory keeps about a field: a choice or text question, the choices it
// offered, and the value meant when one did not fit as written.
const CHOICE_KINDS = new Set(['select', 'menu', 'combobox', 'radio', 'checkbox-group', 'checkbox']);
function fieldFacts(field) {
  const options = Array.isArray(field.options) ? field.options.slice(0, 30).map((option) => String(option)) : [];
  // A value meant for the field (a profile fact changed only in form) is kept from the answer when the field has none.
  return { kind: options.length || CHOICE_KINDS.has(field.kind) ? 'choice' : 'text', options, ...(field.intended != null ? { intended: field.intended } : {}), ...(field.fact ? { fact: field.fact } : {}) };
}

/** An answer as the record shows it: lists joined, tick boxes as Ticked/Not ticked. */
function answerText(value) {
  if (Array.isArray(value)) return value.map(String).join(' | ');
  if (typeof value === 'boolean') return value ? 'Ticked' : 'Not ticked';
  return String(value ?? '');
}

// Two values compared as words, case and punctuation aside.
const simpleText = (value) => String(value ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// The answers so far, kept with the attempt and on the job row: question, answer, source.
function appliedAnswers(answersUsed) {
  return Object.entries(answersUsed).map(([question, answer]) => ({
    question: question.slice(0, 300),
    answer: answerText(answer.value).slice(0, 2000),
    source: answer.source || 'ai',
  }));
}

/**
 * What was submitted: Apply's answers with the form's values at the Submit click. A value the
 * Manager changed, and a question only the Manager answered, is marked "manager".
 */
/**
 * The page's boxes for the recorded answers (2026-11-29): by box first; by question words only for an
 * answer of the last step whose box was redrawn, and never a box another answer holds (step 1's
 * "Phone" was compared with step 3's reference "Phone"). A box showing no answer (a placeholder, a
 * phone's dialling code alone, an input mask) counts as none, so "Select One" is never taken for the
 * Manager's answer; a tick box's "Not ticked" stays a state. unmatched: boxes no answer holds.
 */
function recordRows(answersUsed, current) {
  const rows = (current || []).filter((entry) => entry && !(entry.answered === false && entry.kind !== 'checkbox'));
  const byId = new Map(rows.filter((entry) => entry.id).map((entry) => [entry.id, entry]));
  const byLabel = new Map(rows.map((entry) => [entry.label, entry]));
  const records = Object.values(answersUsed);
  const recorded = new Set(records.map((answer) => answer?.fieldId).filter(Boolean));
  const lastStep = Math.max(0, ...records.map((answer) => Number(answer?.step) || 0));
  const rowOf = new Map();
  const taken = new Set();
  for (const [question, answer] of Object.entries(answersUsed)) {
    let row = answer?.fieldId ? byId.get(answer.fieldId) : null;
    if (!row && (!answer?.fieldId || (Number(answer.step) || 0) === lastStep)) {
      const candidate = byLabel.get(question);
      if (candidate && !(candidate.id && recorded.has(candidate.id)) && !taken.has(candidate)) row = candidate;
    }
    if (row) {
      rowOf.set(question, row);
      taken.add(row);
    }
  }
  return { rowOf, unmatched: rows.filter((entry) => !taken.has(entry) && !(entry.id && recorded.has(entry.id))) };
}

function submittedAnswers(answersUsed, current) {
  const simple = (value) => answerText(value).toLowerCase().replace(/\s+/g, ' ').trim();
  const { rowOf, unmatched } = recordRows(answersUsed, current);
  const answers = Object.entries(answersUsed).map(([question, answer]) => {
    const now = rowOf.get(question)?.value;
    const previousCheckbox = self.__qtsApplyAnswers.checkboxAnswerValue(answer.value);
    const currentCheckbox = self.__qtsApplyAnswers.checkboxAnswerValue(now);
    const changed = previousCheckbox !== null && currentCheckbox !== null
      ? previousCheckbox !== currentCheckbox
      : now !== undefined && now !== '' && simple(now) !== simple(answer.value)
        && !simple(now).includes(simple(answer.value));
    return {
      question: question.slice(0, 300),
      answer: (changed ? now : answerText(answer.value)).slice(0, 2000),
      source: changed ? 'manager' : answer.source || 'ai',
    };
  });
  // Questions only the Manager answered (a box no answer holds).
  for (const { label, value } of unmatched) {
    if (!value || value === 'Not ticked') continue;
    answers.push({ question: String(label || '').slice(0, 300), answer: String(value).slice(0, 2000), source: 'manager' });
  }
  return answers;
}

/**
 * What a confirmed application teaches Apply's question memory: each answer with its kind, the
 * choices offered, and the value meant; a value the Manager changed counts as theirs. Personal
 * facts and documents are filtered out on the server.
 */
function learnedAnswers(answersUsed, current) {
  const simple = (value) => answerText(value).toLowerCase().replace(/\s+/g, ' ').trim();
  // (The same boxes as the bid's, never a placeholder: recordRows, 2026-11-29.)
  const { rowOf } = recordRows(answersUsed, current);
  return Object.entries(answersUsed).map(([question, answer]) => {
    const now = rowOf.get(question)?.value;
    const changed = now !== undefined && now !== '' && simple(now) !== simple(answer.value) && !simple(now).includes(simple(answer.value));
    return {
      question: question.slice(0, 300),
      kind: answer.kind || 'text',
      answer: (changed ? now : answerText(answer.value)).slice(0, 2000),
      source: changed ? 'manager' : answer.source || 'ai',
      options: answer.options || [],
      intended: answer.intended ?? null,
    };
  });
}

// The review panel and notifications: each application waiting for the Manager has a waiter the
// panel's buttons (or the notification's) resolve.
const reviewWaiters = new Map();
const APPLY_REVIEW_REMINDER_MS = 10 * 60 * 1000;

// The assistant's decisions that came while its page was busy (the page closed while it loaded, a
// click during a fill): kept and handled as soon as it waits again, never lost.
const earlyDecisions = new Map();
// An ending replaces a click kept earlier; a click never replaces an ending.
const ENDING_ACTIONS = new Set(['closed', 'cancel', 'remove', 'stopped', 'later', 'lost']);

function waitForManager(attemptId) {
  const early = earlyDecisions.get(attemptId);
  if (early) {
    earlyDecisions.delete(attemptId);
    return Promise.resolve(early);
  }
  return new Promise((resolve) => reviewWaiters.set(attemptId, resolve));
}

function answerManager(attemptId, decision) {
  // Auto Apply: Submitted counts at any moment, also while QTS fills or the AI answers: that work stops.
  // (A review waiting for the Manager takes it as its answer instead.)
  if (decision.action === 'submitted' && !reviewWaiters.has(attemptId)) activeReviews.get(attemptId)?.onSubmitted?.(decision);
  // Auto Apply: Cancel, too, stops at once whatever QTS is doing; the job goes back unchanged.
  if (decision.action === 'cancel' && !reviewWaiters.has(attemptId)) activeReviews.get(attemptId)?.onCancelled?.();
  // Auto Apply: Remove, too (the job row is deleted afterwards).
  if (decision.action === 'remove' && !reviewWaiters.has(attemptId)) activeReviews.get(attemptId)?.onRemoveRequested?.();
  const resolve = reviewWaiters.get(attemptId);
  if (!resolve) {
    const waiting = activeReviews.get(attemptId);
    // The assistant keeps any choice for its next wait; Auto Apply only one that ends the application.
    if (!waiting?.assist && !(waiting?.auto && (ENDING_ACTIONS.has(decision.action) || decision.action === 'submitted'))) return false;
    const kept = earlyDecisions.get(attemptId);
    // Submitted wins over any other choice, and nothing replaces it.
    if (kept?.action === 'submitted') return true;
    if (!kept || decision.action === 'submitted' || (ENDING_ACTIONS.has(decision.action) && !ENDING_ACTIONS.has(kept.action))) earlyDecisions.set(attemptId, decision);
    return true;
  }
  reviewWaiters.delete(attemptId);
  resolve(decision);
  return true;
}

// The application's review panel (it shows itself when rendered).
async function showReviewPanel(tabId, state) {
  // What lives with the application (a tab notice, tabs to ask about, the panel's own view).
  state = autoPanelExtras(state);
  // The panel already on the page is only drawn again (2026-11-29: each progress message used to send
  // both scripts again first, ~0.2-0.4 s each, 5-6 times a step). Not there (a new page, its box removed,
  // the extension reloaded): both scripts are sent, then it is drawn.
  const draw = async () => (await pageScript({
    target: { tabId, frameIds: [0] },
    func: (next) => {
      const panel = globalThis.__qtsApplyReview;
      if (!panel || !document.querySelector('[data-qts-apply-review]')) return false;
      return panel.render(next) === true;
    },
    args: [state],
  }))?.[0]?.result === true;
  if (await draw()) return;
  await pageScript({ target: { tabId, frameIds: [0] }, files: ['content/apply-form.js', 'content/apply-review.js'] });
  await pageScript({
    target: { tabId, frameIds: [0] },
    func: (next) => { globalThis.__qtsApplyReview?.render(next); },
    args: [state],
  });
}

async function removeReviewPanel(tabId) {
  await pageScript({
    target: { tabId, frameIds: [0] },
    func: () => {
      globalThis.__qtsApplyReview?.remove();
    },
  }).catch(() => {});
}

async function focusApplyTab(tabId) {
  const tab = await getTab(tabId);
  if (!tab) return;
  await chrome.windows.update(tab.windowId, { focused: true, state: 'normal' }).catch(() => {});
  await chrome.tabs.update(tabId, { active: true }).catch(() => {});
}

/**
 * A Windows notification that stays until clicked: "Ready for review" with Open, or "Submitted
 * successfully?" with Yes and No. The title names this Chrome, so with several Apply Chromes the
 * Manager sees which window needs them.
 */
async function notifyManager(review, kind, text) {
  const id = `qts-apply-${review.attemptId}`;
  const title = kind === 'confirm' ? 'Submitted successfully?' : kind === 'problem' ? 'Needs you' : 'Ready for review';
  await chrome.notifications.clear(id).catch(() => {});
  await new Promise((resolve) => {
    chrome.notifications.create(id, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('assets/icon128.png'),
      title: `QTS Apply · ${review.chromeName} — ${title}`,
      message: `${review.candidate} · ${review.job.company}: ${review.job.title}`.slice(0, 200),
      contextMessage: String(text || '').slice(0, 120),
      requireInteraction: true,
      priority: 2,
      buttons: kind === 'confirm' ? [{ title: 'Yes, submitted' }, { title: 'No' }] : [{ title: 'Open' }],
    }, () => resolve());
  });
  const stored = (await chrome.storage.session.get('qtsApplyNotices')).qtsApplyNotices || {};
  stored[id] = { attemptId: review.attemptId, tabId: review.tabId, kind };
  await chrome.storage.session.set({ qtsApplyNotices: stored });
}

async function clearManagerNotice(attemptId) {
  const id = `qts-apply-${attemptId}`;
  await chrome.notifications.clear(id).catch(() => {});
  const stored = (await chrome.storage.session.get('qtsApplyNotices')).qtsApplyNotices || {};
  delete stored[id];
  await chrome.storage.session.set({ qtsApplyNotices: stored });
}

/** Waits for the Manager, showing the panel, renewing the hold, and reminding every 10 minutes. */
async function askManager(review, panelState, noticeKind, noticeText) {
  review.panel = panelState;
  await showReviewPanel(review.tabId, panelState).catch(() => {});
  if (noticeKind) {
    await notifyManager(review, noticeKind, noticeText);
    review.notified = true;
  }
  const reminder = setInterval(() => {
    if (noticeKind) notifyManager(review, noticeKind, `Still waiting · ${noticeText || ''}`).catch(() => {});
  }, APPLY_REVIEW_REMINDER_MS);
  try {
    const decision = await waitForManager(review.attemptId);
    // Auto Apply moved to a new tab while QTS was working in the old one: the old one closes now.
    if (decision.action === 'tab_moved') await closeMovedFromTabs(review);
    // The page may change right after a choice (Next, Submit): it shows "working" until the next state.
    review.panel = { ...panelState, mode: 'working', workingText: 'One moment…' };
    return decision;
  } finally {
    clearInterval(reminder);
  }
}

// The panel's and the notifications' buttons. A choice without a waiting application (the worker
// restarted) still reaches QTS for the answers that need no page: Yes, No, Skip, Later.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type !== 'QTS_APPLY_PANEL' || typeof msg.attemptId !== 'string') return false;
  (async () => {
    if (msg.action === 'ping') return { ok: true };
    // Auto Apply: a stopped application's panel (no application runs there): Submitted, Give back, Remove.
    if (!activeReviews.has(msg.attemptId) && ['submitted', 'give_back', 'remove', 'cancel', 'skip', 'later', 'fill_again', 'ask_ai', 'recheck', 'continue', 'continue_manual'].includes(msg.action)) {
      const stopped = await globalThis.__qtsAutoApplyStopped?.answer?.(msg, sender);
      if (stopped) return stopped;
    }
    // Auto Apply: the Manager clicked a start / continue control in the application's tab; a tab it
    // opens is the next step (see judgeAutoContinuation).
    // Auto Apply: Alt+S, QTS stops filling this step at once (an AI request under way too).
    if (msg.action === 'stop_filling') {
      const held = activeReviews.get(msg.attemptId);
      if (!held?.auto || held.tabId !== sender.tab?.id) return { ok: false };
      return { ok: held.onStopFill?.() === true };
    }
    // The Manager clicked the site's own Submit: no more fills or AI for this application (2026-12-09).
    if (msg.action === 'site_submit') {
      const review = activeReviews.get(msg.attemptId);
      if (!review?.auto || review.tabId !== sender.tab?.id) return { ok: false };
      review.onSiteSubmit?.();
      return { ok: true };
    }
    if (msg.action === 'page_click') {
      const review = activeReviews.get(msg.attemptId);
      if (review?.auto && sender.tab?.id === review.tabId && ['start', 'unclear', 'side'].includes(msg.kind)) noteTabClick(sender.tab.id, msg.kind, 'manager');
      return { ok: true };
    }
    // The Answer box: the choices of this page's empty lists, read for the Manager's copy (2026-11-25).
    // Only while QTS waits for the Manager (never while it fills: the lists are opened to be read).
    if (msg.action === 'read_choices') {
      const review = activeReviews.get(msg.attemptId);
      const tabId = sender.tab?.id;
      // No QTS work running on this tab at all (a page filled for a test, or by hand): its lists may be
      // read for the copy, nothing can clash (2026-11-26).
      const idle = tabId != null && ![...activeReviews.values()].some((entry) => entry.tabId === tabId);
      if (!review && idle) return readEmptyListChoices(tabId);
      if (!review || tabId == null || tabId !== review.tabId) return { ok: false, error: 'This page is not the application\'s.' };
      if (review.auto && !reviewWaiters.has(msg.attemptId)) return { ok: false, busy: true, error: 'QTS is still working on this page.' };
      return readEmptyListChoices(tabId);
    }
    // Auto Apply: the panel's own view (small, moved, folded sections, scroll), carried to a new tab.
    if (msg.action === 'ui_state') {
      const review = activeReviews.get(msg.attemptId);
      if (review?.auto && sender.tab?.id === review.tabId && msg.ui && typeof msg.ui === 'object') review.panelUi = msg.ui;
      return { ok: true };
    }
    // Auto Apply: "Is this tab this application?" answered.
    if (msg.action === 'use_tab' || msg.action === 'ignore_tab') {
      const review = activeReviews.get(msg.attemptId);
      const entry = review?.askTabs?.get(Number(msg.tabId));
      if (!review?.auto || !entry) return { ok: false, error: 'That tab is no longer open.' };
      review.askTabs.delete(entry.tabId);
      if (msg.action === 'ignore_tab') (review.sideTabs ||= new Set()).add(entry.tabId);
      else if (review.navigating) review.pendingTab = { tabId: entry.tabId, snapshot: null };
      else await moveAutoApplication(review, entry.tabId, null);
      refreshAutoPanel(review);
      return { ok: true };
    }
    // Auto Apply panel: a required question filled with the profile's answer shown beside it.
    if (msg.action === 'fill_field') {
      const held = activeReviews.get(msg.attemptId);
      if (!held?.auto || held.tabId !== sender.tab?.id || !held.fillRow) return { ok: false, error: 'This page does not own the application review.' };
      return held.fillRow(String(msg.fieldId || ''));
    }
    // Auto Apply: "Save for this site": the boxes the Manager filled or changed become this site's forms.
    if (msg.action === 'site_forms') {
      const held = activeReviews.get(msg.attemptId);
      if (!held?.auto || held.tabId !== sender.tab?.id || !held.saveSiteForms) return { ok: false, error: 'This page does not own the application review.' };
      return held.saveSiteForms({ explicit: true });
    }
    // Auto Apply: the panel's Saved list (see review.savedAnswersAction).
    if (msg.action === 'saved_answers') {
      const held = activeReviews.get(msg.attemptId);
      if (!held?.auto || held.tabId !== sender.tab?.id || !held.savedAnswersAction) return { ok: false, error: 'This page does not own the application review.' };
      return held.savedAnswersAction({ op: String(msg.op || ''), input: msg.input });
    }
    if (['recheck', 'reuse_answer', 'ask_ai'].includes(msg.action)) {
      const held = activeReviews.get(msg.attemptId);
      if (!held || held.tabId !== sender.tab?.id) return { ok: false, error: 'This page does not own the application review.' };
    }
    if (answerManager(msg.attemptId, { action: msg.action, answers: msg.answers || null, manualCheck: msg.manualCheck === true, answerId: msg.answerId, noticed: msg.noticed === true, tabId: sender.tab?.id, label: typeof msg.label === 'string' ? msg.label : null, look: msg.look && typeof msg.look === 'object' ? msg.look : null })) {
      return { ok: true };
    }
    diag('panel-without-runner', { action: msg.action, tabId: sender.tab?.id, held: Boolean(activeReviews.get(msg.attemptId)), waiting: reviewWaiters.has(msg.attemptId) });
    return answerWithoutRunner(msg.attemptId, msg.action, sender.tab?.id, typeof msg.jobId === 'string' ? msg.jobId : null);
  })().then(sendResponse, (error) => sendResponse({ ok: false, error: error instanceof Error ? error.message : 'Failed.' }));
  return true;
});

chrome.notifications.onClicked.addListener(async (id) => {
  const notice = ((await chrome.storage.session.get('qtsApplyNotices')).qtsApplyNotices || {})[id];
  if (notice?.tabId != null) await focusApplyTab(notice.tabId);
});

chrome.notifications.onButtonClicked.addListener(async (id, index) => {
  const notice = ((await chrome.storage.session.get('qtsApplyNotices')).qtsApplyNotices || {})[id];
  if (!notice) return;
  if (notice.kind !== 'confirm') {
    if (notice.tabId != null) await focusApplyTab(notice.tabId);
    return;
  }
  const action = index === 0 ? 'yes' : 'no';
  if (!answerManager(notice.attemptId, { action })) await answerWithoutRunner(notice.attemptId, action, notice.tabId);
});

async function answerWithoutRunner(attemptId, action, tabId, jobId = null) {
  let result = null;
  // The panel's Remove on a tab no application runs in any more (2026-11-30: a panel left on the page,
  // e.g. after the extension reloaded): the job is removed by its hold, else by its id, its PDFs deleted
  // when on this PC, and the tab closes. Was refused, and the panel showed nothing.
  if (action === 'remove') {
    const removed = await removeAutoJob(attemptId, jobId, '');
    if (!removed.ok) return { ok: false, error: `Not removed: ${removed.message}` };
    await clearManagerNotice(attemptId);
    if (tabId != null) {
      await removeReviewPanel(tabId);
      await chrome.tabs.remove(tabId).catch(() => {});
    }
    return { ok: true };
  }
  if (action === 'yes' || action === 'no') {
    result = await workerApiRequest('POST', '/api/extension/apply/result', { attemptId, submitted: action === 'yes' });
  } else if (action === 'skip' || action === 'later') {
    result = await workerApiRequest('POST', '/api/extension/apply/release', {
      attemptId,
      mode: action,
      reason: action === 'skip' ? 'Skipped by the Manager.' : 'The Manager will apply later.',
    });
  } else {
    return { ok: false, error: 'Apply restarted in this Chrome; finish this step by hand, or click Later.' };
  }
  if (result?.success) {
    await clearManagerNotice(attemptId);
    if (tabId != null) {
      await removeReviewPanel(tabId);
      if (action !== 'no') await chrome.tabs.remove(tabId).catch(() => {});
    }
  }
  return result?.success ? { ok: true } : { ok: false, error: result?.message || 'QTS did not record it.' };
}

// The application each tab holds while it waits for the Manager: the panel comes back after the
// page reloads or moves to the site's next step.
const activeReviews = new Map();

// The applications open in this Chrome, for the QTS panel's Apply row in every tab.
const APPLY_STATE_KEY = 'qtsApplyState';
function publishApplyState() {
  const open = [...activeReviews.values()].map((review) => ({
    attemptId: review.attemptId,
    candidate: review.candidate,
    title: review.job?.title || '',
    company: review.job?.company || '',
  }));
  try {
    Promise.resolve(chrome.storage?.local?.set({ [APPLY_STATE_KEY]: { open } })).catch(() => {});
  } catch {
    // Only the panel's Apply row reads it.
  }
}
// A worker that restarted holds none until it takes its pages up again.
publishApplyState();

// The panel's list of open applications: a click brings that application's page to the front.
// The job pages' short waits (2026-11-30, apply-form.js pause): Chrome runs a hidden tab's timers at most
// once a second, so a page the Manager is not looking at asks this worker, whose timers run on time.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type !== 'QTS_WAIT' || !sender?.tab) return false;
  setTimeout(() => sendResponse({ ok: true }), Math.max(0, Math.min(Number(msg.ms) || 0, 15000)));
  return true;
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type !== 'QTS_SHOW_APPLICATION') return false;
  const tabId = activeReviews.get(msg.attemptId)?.tabId;
  if (tabId == null) {
    sendResponse({ ok: false, error: 'That application is no longer open in this Chrome (QTS restarted). QTS gives the job back to the list by itself; to stop now, click Stop on Auto Apply.' });
    return false;
  }
  focusApplyTab(tabId).then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false, error: 'QTS could not show that page.' }));
  return true;
});

/** The tabs an application lives in (its page). */
const tabsOf = (review) => review.tabIds || new Set(review.tabId != null ? [review.tabId] : []);

// The tab a link or pop-up was really opened from (webNavigation's sourceTabId). Chrome's openerTabId
// can name another tab (one shown at the time), which would hand a page to the wrong application and
// close that application's own form as the new tab's "parent".
const navigationSources = new Map();
chrome.webNavigation?.onCreatedNavigationTarget?.addListener(({ tabId, sourceTabId }) => {
  if (!Number.isInteger(tabId) || !Number.isInteger(sourceTabId)) return;
  navigationSources.set(tabId, sourceTabId);
  for (const review of activeReviews.values()) {
    if (review.auto && review.autoChildren?.has(tabId) && review.autoChildren.get(tabId) !== sourceTabId) review.autoChildren.delete(tabId);
  }
  getTab(tabId).then((tab) => { if (typeof adoptAutoContinuation === 'function') adoptAutoContinuation(tab); }).catch(() => {});
});
chrome.tabs.onRemoved.addListener((tabId) => { navigationSources.delete(tabId); });

// Only a web page can continue an application: never the extension's own pages or chrome:// pages
// (a popup opened to wake the extension must not become the tab Submitted reads answers from).
const webOrBlank = (tab) => { const url = tab?.pendingUrl || tab?.url || ''; return !url || /^(https?:|about:blank)/i.test(url); };

// Page types of an application's next step (a form, an account or security step, a start signal).
const ASSIST_STEP_PAGE_TYPES = new Set(['application_form', 'partial_application_form', 'application_navigation',
  'email_first_application', 'authentication_required', 'registration_required', 'verification_required', 'captcha_required']);

/**
 * Alt+Q (or the QTS icon) on a tab of an application (or a stopped one kept for the Manager): its
 * applying panel shown or hidden, never the QTS launcher. A panel not on the page yet (loading,
 * removed) is shown. false: the tab is no application's.
 */
async function toggleOwnedPanel(tabId) {
  const review = [...activeReviews.values()].find((entry) => entry.auto && tabsOf(entry).has(tabId) && entry.panel);
  const kept = !review && Boolean((await chrome.storage.local.get(AUTO_STOPPED_KEY).catch(() => ({})))[AUTO_STOPPED_KEY]?.[tabId]);
  if (!review && !kept) return false;
  const [done] = await pageScript({
    target: { tabId, frameIds: [0] },
    func: () => globalThis.__qtsApplyReview?.toggle?.() ?? null,
  }).catch(() => [null]);
  if (done?.result === true || done?.result === false) return true;
  if (review?.panel) {
    await showReviewPanel(tabId, review.panel, { reveal: true }).catch(() => {});
    return true;
  }
  return false;
}

chrome.tabs.onUpdated.addListener(async (tabId, change) => {
  if (change.status !== 'complete' && change.status !== 'loading') return;
  // Chrome can populate openerTabId after onCreated, especially for initially blank tabs.
  const updated = await getTab(tabId);
  // (The application's tabs: the block at the end of this file.)
  if (typeof adoptAutoContinuation === 'function') adoptAutoContinuation(updated);
  for (const review of activeReviews.values()) {
    if (!tabsOf(review).has(tabId) || !review.panel) continue;
    // The page changed under a review: the Manager clicked the site's Next (go on to the next step)
    // themselves. The site's Submit is never taken as one: the bid comes only from the panel's
    // Submitted, so after the last step the panel just stays.
    if (change.status === 'complete' && review.panel.mode === 'review' && !(review.auto && review.panel.final)) {
      answerManager(review.attemptId, { action: review.panel.final ? 'submitted' : 'continue_manual', noticed: true });
    }
    // Inject at document start when possible; the complete event retries if the page was not ready.
    showReviewPanel(tabId, review.panel).catch(() => {});
  }
});

// Apply turned off in this Chrome (Cancel, or "Stop all"): switched off is not the Manager ending the
// application: its tab and panel stay.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes[EXTENSION_STATUS_KEY] || changes[EXTENSION_STATUS_KEY].newValue === 'apply') return;
  for (const review of activeReviews.values()) {
    answerManager(review.attemptId, { action: review.panel?.mode === 'confirm' || review.auto ? 'stopped' : 'later' });
  }
});

// The application's tab closed.
chrome.tabs.onRemoved.addListener((tabId) => {
  for (const review of activeReviews.values()) {
    review.askTabs?.delete(tabId);
    if (review.tabId !== tabId) continue;
    diag('application-tab-closed', { attempt: String(review.attemptId).slice(0, 8), tabId, children: review.autoChildren?.size || 0 });
    // The site closed its own tab after moving on (a next step is opening from it): moved, not
    // cancelled. Without one in 25 s it counts as closed.
    const recent = (tabClicks.get(tabId) || []).some((click) => click.kind !== 'side' && Date.now() - click.at < 5000);
    if (review.auto && (review.autoChildren?.size || recent)) {
      review.orphaned = true;
      review.onMoveSignal?.();
      setTimeout(() => {
        if (!review.orphaned || review.tabId !== tabId || activeReviews.get(review.attemptId) !== review) return;
        review.orphaned = false;
        review.onClosed?.();
        answerManager(review.attemptId, { action: 'closed' });
      }, 25000);
      continue;
    }
    review.onClosed?.();
    answerManager(review.attemptId, { action: 'closed' });
  }
});

// A tab the job page opens ("Apply on the employer's site", a next step): judged first (next step or
// side tab), then followed.
chrome.tabs.onCreated.addListener((tab) => {
  if (typeof adoptAutoContinuation === 'function') adoptAutoContinuation(tab);
});

/**
 * One application with the Manager reviewing every step: Apply fills a step and waits; Continue
 * moves to the next one; on the last step the Manager clicks the site's Submit and answers whether
 * it went through. Problems (a CAPTCHA, a rejected field, ChatGPT failing, an upload) come to the
 * review marked, never ending the application quietly.
 */
/**
 * The automatic engine: fills each step, clicks Next, and stops for the Manager. auto (Auto Apply,
 * extension/background/auto-apply-runner.js): only documents, profile facts and approved reusable
 * answers fill boxes (no AI); every step without a problem goes on by itself; the last step always
 * waits for the Manager, who clicks the site's Submit (Auto Apply never does, whatever automatic
 * Submit says); and a job given back is only given back (never marked skipped or failed), so
 * assisted Apply can still take it. onProgress hears each step.
 */
async function runApplication(application, recipe, { auto = false, onProgress = () => {}, resume = null } = {}) {
  // The legacy/dry-run Normal Apply entry point must obey the same no-AI boundary.
  if (!auto) application.normalApplyAnswers = true;
  // Auto Apply: a site whose form address QTS learned from an earlier job opens it directly.
  if (auto && !resume) recipe = await learnedRecipe(recipe, application.job?.url || '').catch(() => recipe);
  let lostClaim = false;
  let tabClosed = false;
  // Auto Apply: the Manager's Cancel or Remove (which end it with its tab), a stopped panel kept on
  // the page, and why the application ended (for the local stop log).
  let cancelRequested = false;
  let removeRequested = false;
  // Auto Apply: the Manager's Alt+S while QTS fills a step (the step stops; the application goes on).
  let stopFillRequested = false;
  // Auto Apply: Alt+S at any other time (QTS finding the form: Apply, Continue, sign-in): it stops
  // and the page is the Manager's until Alt+F (or Fill again); fillWhenFound: that Alt+F also fills
  // the form once it is found (no second Alt+F).
  let findStopRequested = false;
  let fillWhenFound = false;
  let keptStopped = false;
  let endReason = 'ended';
  // Auto Apply: Cancel, Stop all, or a lost claim interrupts the work at once (the step being filled,
  // a wait), not only between steps; the form's tab closes, which ends whatever was still running there.
  let signalStop = () => {};
  const aiAbortController = auto ? new AbortController() : null;
  if (aiAbortController) application.aiAbortSignal = aiAbortController.signal;
  const stopped = new Promise((resolve) => { signalStop = resolve; });
  let stopRequested = false;
  const onStatusChange = (changes, area) => {
    if (area === 'local' && changes[EXTENSION_STATUS_KEY] && changes[EXTENSION_STATUS_KEY].newValue !== 'apply') {
      stopRequested = true;
      aiAbortController?.abort();
      signalStop('Auto Apply was stopped.');
    }
    // Auto Apply with APIs: another candidate was chosen. What was under way for this one ends here.
    const chosen = area === 'local' && application.apiFlow ? changes.qtsWorkSelection?.newValue : null;
    if (chosen?.mode === 'auto_apply' && chosen.candidateId && application.candidate?.candidateId && chosen.candidateId !== application.candidate.candidateId) {
      stopRequested = true;
      aiAbortController?.abort();
      signalStop('Another candidate was chosen, so this application stopped. It goes back to the list.');
    }
  };
  if (auto) chrome.storage.onChanged.addListener(onStatusChange);
  const interruptible = (work) => (auto
    ? Promise.race([work, stopped.then((reason) => { throw new ApplyStop(reason, { skip: false, keepTab: false }); })])
    : work);
  // While the Manager reviews, the server holds the application longer (it says how long), so the
  // hold is renewed less often; any other time, every 30 seconds. Auto Apply: every 30 seconds while
  // filling and every 60 while the Manager reviews, so a job stopped on the Jobs page is noticed
  // within a minute (a Stop all comes sooner, through the Chrome's heartbeat).
  let renewedAt = 0;
  let waitingLeaseSeconds = 0;
  // When this Chrome last asked for the away hold (an older server never gives it: then as before).
  let awayAskedAt = 0;
  const keepAlive = async () => {
    const waiting = reviewWaiters.has(application.attemptId);
    // Waiting for a Manager who is away from the PC (2026-11-28): the job is held an hour and renewed
    // about every 45 minutes, so the database sleeps meanwhile; back at the PC, renewed at once as before.
    // A job QTS is filling keeps its 30-second renewals.
    const away = waiting && await self.__qtsIdlePacing.isAway();
    const longHold = waitingLeaseSeconds >= self.__qtsIdlePacing.LONG_HOLD_SECONDS;
    const askLong = away && !longHold && Date.now() - awayAskedAt > 10 * 60 * 1000;
    const renewEvery = self.__qtsIdlePacing.renewEveryMs(waitingLeaseSeconds);
    const dueEvery = askLong ? 0
      : away && longHold ? renewEvery
        : waiting
          ? (longHold ? 0 : auto ? Math.min(renewEvery, AUTO_APPLY_WAITING_RENEW_MS) : renewEvery)
          : (auto ? AUTO_APPLY_RENEW_MS : 0);
    // (3 s early is still due: the 15-second ticks would otherwise stretch 30 seconds to 45.)
    if (dueEvery && Date.now() - renewedAt < dueEvery - 3000) return;
    // Auto Apply: its job and the Stop all count it was taken with, so a hold that ran out while this
    // Chrome was away (a VPN drop, a PC asleep) is taken back instead of lost.
    const renewed = await workerApiRequest('POST', '/api/extension/apply/heartbeat', {
      attemptId: application.attemptId,
      ...(auto && Number.isInteger(application.applyStopVersion) ? { jobId: application.job.id, stopVersion: application.applyStopVersion } : {}),
      ...(away ? { away: true } : {}),
    });
    if (away) awayAskedAt = Date.now();
    if (renewed._httpStatus === 409) {
      lostClaim = true;
      aiAbortController?.abort();
      signalStop('This application was stopped on the Jobs page, or another Chrome holds it.');
      // A review waiting for the Manager ends too: the job is no longer this Chrome's.
      if (auto) answerManager(application.attemptId, { action: 'lost' });
    }
    // Super Admin may change the review mode or automatic Submit during an application: the next step uses it.
    if (renewed.success === true) {
      renewedAt = Date.now();
      waitingLeaseSeconds = waiting ? Number(renewed.leaseSeconds) || 0 : 0;
      if (renewed.reviewMode) application.reviewMode = renewed.reviewMode;
      if (typeof renewed.autoSubmit === 'boolean') application.autoSubmit = renewed.autoSubmit;
    }
  };
  const heartbeat = setInterval(() => keepAlive().catch(() => {}), auto ? AUTO_APPLY_HEARTBEAT_MS : APPLY_HEARTBEAT_MS);
  // resume (Auto Apply after its worker restarted): the answers so far, and the step it was on.
  const answersUsed = { ...(resume?.used || {}) };
  // Auto Apply with APIs records answers only with a real Submit: anything else starts fresh next time.
  const keptAnswers = () => (application.apiFlow ? [] : appliedAnswers(answersUsed));
  const checkBaselines = new Map(resume?.checkBaselines || []);
  // Auto Apply: each step is filled by itself as soon as its form is found (the Manager's choice of
  // 2026-11-22, replacing "only on Alt+F" of 2026-11-17); Alt+F stays as Fill again. The setting
  // qtsAutoApplyFillOnKey = true waits for Alt+F (or Fill again) as before.
  if (auto) application.fillOnKey = (await chrome.storage.local.get('qtsAutoApplyFillOnKey').catch(() => ({}))).qtsAutoApplyFillOnKey === true;
  let savedChanges = resume?.savedChanges || [];
  application.answerCache = new Map(resume?.cache || []);
  // Auto Apply: questions whose AI answer was refused (or that the AI could not answer), with why.
  if (auto) application.aiRefused = new Map(resume?.refused || []);
  // Each PDF once per application, in every mode (2026-11-30): restored after a restart.
  application.uploadedFileNames ||= new Set(resume?.uploadedFileNames || []);
  if (resume?.resumeImportTried) application.resumeImportTried = true;
  if (resume?.resumeAutofillTried) application.resumeAutofillTried = true;
  // Auto Apply with APIs: sites whose account is confirmed, boxes already cleaned, boxes that would not empty.
  if (application.apiFlow) {
    application.verifiedSites = new Set(resume?.verifiedSites || []);
    application.clearedSites = new Set();
    application.cleanedBoxes = new Set(resume?.cleanedBoxes || []);
    application.seedCleanOnce = Boolean(resume?.tabId != null);
    application.destinationConfirmed = Boolean(resume?.tabId != null);
    application.stuckBoxes = new Map(resume?.stuckBoxes || []);
    // Files QTS attached in this application: never taken off again when a page is emptied.
    application.uploadedFileNames = new Set(resume?.uploadedFileNames || []);
    // The step records (2026-11-29, auto-apply-checklist.js): every question of every step, box by box.
    application.stepRecords = self.__qtsStepRecords ? self.__qtsStepRecords.restore(resume?.stepRecords) : new Map();
  }
  const dryRun = !auto && (await chrome.storage.local.get(APPLY_DRY_RUN_KEY))[APPLY_DRY_RUN_KEY] === true;
  // Auto Apply reviews once, before Submit, and never submits itself.
  const reviewBeforeSubmit = () => auto || application.reviewMode === 'before_submit';
  const submitsItself = () => !auto && application.autoSubmit;
  // Questions nothing answered yet, by box (2026-11-29: by question words, an answered one hid another
  // with the same words); one without a box by its words.
  const unresolvedKey = (entry) => entry.id || `label:${entry.label}`;
  const unresolved = new Map((resume?.unresolved || []).map((entry) => [unresolvedKey(entry), entry]));
  // Auto Apply with APIs (2026-11-29): what is left is read from the step records, box by box (the map
  // above stays for the other flows).
  const unresolvedList = () => (application.apiFlow && application.stepRecords instanceof Map && self.__qtsStepRecords
    ? self.__qtsStepRecords.unresolved(application.stepRecords.values()) : [...unresolved.values()]);
  // Auto Apply: provisional AI answers by question ({ id, label, value, reason, step, accepted }).
  const provisional = new Map();
  // Auto Apply: every question met on every step and where it stands (auto-apply-checklist.js).
  const checklist = auto && self.__qtsAutoApplyChecklist ? self.__qtsAutoApplyChecklist.create(resume?.checklist || []) : null;
  // What a restarted worker needs to go on: kept by the Auto Apply controller at every step's end.
  const memory = () => ({
    checkBaselines: [...checkBaselines], savedChanges,
    tabId: tab?.id ?? null, used: answersUsed, cache: [...application.answerCache], unresolved: unresolvedList(),
    closedAnswers: activeReviews.get(application.attemptId)?.closedAnswers || resume?.closedAnswers || [],
    // (Every mode, 2026-11-30: the PDFs already uploaded and whether the site's résumé import was used.)
    uploadedFileNames: [...(application.uploadedFileNames || [])],
    resumeImportTried: Boolean(application.resumeImportTried), resumeAutofillTried: Boolean(application.resumeAutofillTried),
    refused: [...(application.aiRefused || [])], aiCalls: application.aiCalls || 0, provisional: [...provisional.values()],
    ...(checklist ? { checklist: checklist.save(), stepShapes: [...stepShapes] } : {}),
    ...(application.apiFlow ? {
      apiFlow: true, verifiedSites: [...application.verifiedSites], cleanedBoxes: [...application.cleanedBoxes],
      stuckBoxes: [...application.stuckBoxes], uploadedFileNames: [...(application.uploadedFileNames || [])], candidateId: application.candidate?.candidateId ?? null,
      // (The step records, 2026-11-29: a restart keeps every step's questions and where each stands.)
      ...(self.__qtsStepRecords ? { stepRecords: self.__qtsStepRecords.save(application.stepRecords) } : {}),
    } : {}),
  });
  // Auto Apply: the step's checklist checked on the page as it is now (read only).
  const recheckPage = async (tabId, stepNow) => {
    if (!checklist) return;
    // Auto Apply with APIs: this page checked against this candidate; what fails holds the site's Submit.
    if (application.apiFlow) checklist.setHolds(stepNow, await self.__qtsAutoApplyApi.candidateHolds(tabId, application));
    const look = await inForm(tabId, () => globalThis.__qtsApplyForm.auditForm()).catch(() => null);
    // The step record first (2026-11-29): questions that appeared are added, boxes the site emptied are
    // empty again, the Manager's changes are theirs; the checklist then follows each record entry's box.
    const record = application.stepRecords instanceof Map ? application.stepRecords.get(stepNow) : null;
    if (record && look) self.__qtsStepRecords?.syncLook(record, look);
    checklist.recheck(stepNow, look, provisional, record);
  };
  const captureInterruptedAnswers = async () => {
    if (!auto || tab?.id == null || tabClosed) return;
    const look = await inForm(tab.id, () => globalThis.__qtsApplyForm.auditForm()).catch(() => null);
    if (!look) return;
    for (const field of look.fields || []) {
      // The record of this very box, else one with its words from this step (2026-11-29: never another
      // step's same-worded question, which this page's value overwrote).
      const own = Object.entries(answersUsed).find(([, entry]) => entry?.fieldId === field.id);
      const named = answersUsed[field.label] && (answersUsed[field.label].step == null || answersUsed[field.label].step === currentStep) ? [field.label, answersUsed[field.label]] : null;
      const [key, previous] = own || named || [];
      if (!previous || !field.answered || !field.value || field.kind === 'file') continue;
      const answer = { ...previous, value: field.value, fieldId: field.id, step: currentStep };
      answersUsed[key] = answer;
      application.answerCache.set(key, answer);
    }
    checklist?.recheck(currentStep, look, provisional, application.stepRecords instanceof Map ? application.stepRecords.get(currentStep) : null);
  };
  // Auto Apply: each step's shape (address and questions), to know the Manager's Next or Back.
  const stepShapes = new Map(resume?.stepShapes || []);
  // Each step's page as it was when QTS started filling it (2026-12-01): a Next the Manager clicks while
  // QTS still works (filling, the AI, the checks) is seen after the fill, instead of the next page being
  // taken for the same step and never filled as one.
  const stepStartShapes = new Map();
  // Whether the Manager moved on from a step's page: another address or step name, or most of the
  // questions it started with gone. (Questions an answer reveals only add to them: still the same step.)
  const movedOn = (before, now) => {
    if (!before || !now) return false;
    if (before.path !== now.path) return true;
    if (before.stepName && now.stepName) return before.stepName !== now.stepName;
    // Most of the step's own boxes still there (the same elements, whatever their words now): the same step
    // (2026-12-01: Traffit's form switched to English and was taken for a new step, filled again).
    if (before.ids?.length && now.ids?.length) {
      const still = new Set(now.ids);
      if (before.ids.filter((id) => still.has(id)).length / before.ids.length >= 0.5) return false;
    }
    if (!before.labels?.length) return false;
    const still = new Set(now.labels || []);
    return before.labels.filter((label) => still.has(label)).length / before.labels.length < 0.5;
  };
  const shapeNow = (tabId) => inForm(tabId, () => globalThis.__qtsApplyForm.stepShape()).catch(() => null);
  // The same step: the same address and most of the same questions (a question may appear or go).
  const sameStep = (a, b) => {
    if (!a || !b || a.path !== b.path) return false;
    // The site names its steps (Workday's progress bar): the name decides (2026-11-29).
    if (a.stepName && b.stepName) return a.stepName === b.stepName;
    const mine = new Set(a.labels);
    const shared = b.labels.filter((label) => mine.has(label)).length;
    const all = new Set([...a.labels, ...b.labels]).size;
    return all === 0 || shared / all >= 0.5;
  };
  /**
   * Auto Apply waits for the Manager's own Next (it never clicks it): while a step is reviewed, the
   * page is looked at every 1.5 seconds. Another step (settled for a second) ends the wait with
   * 'page_changed'; a question appearing, or an error the site shows (a refused Next), only checks
   * the step again ('recheck'). Returns the function that stops the watch.
   */
  // The full check (stepShape) reads every box, label and error with layout lookups: run every 1.5 s
  // it made typing and choosing stutter on big forms. With the light watch (default; storage
  // qtsApplyLightWatch=false turns it off) a quick look (stepGlance) runs first and the full check
  // only when the page changed, never while the Manager types or clicks, and at least every 6 s.
  const glanceNow = (tabId) => inForm(tabId, () => globalThis.__qtsApplyForm.stepGlance?.() || null).catch(() => null);
  const FULL_CHECK_AT_LEAST_MS = 6000;
  const watchManagerNavigation = (tabId, firstShape) => {
    let stopped = false;
    // (No shape when the step's look failed right then, 2026-11-30: the watch used not to start at all,
    // and the Manager's Next was never noticed. The first look that works is the step's shape then.)
    let base = firstShape;
    let seen = firstShape;
    (async () => {
      const light = (await chrome.storage.local.get('qtsApplyLightWatch').catch(() => ({}))).qtsApplyLightWatch !== false;
      let lastFull = Date.now();
      // The quick look's key of a page the full check found nothing more to do on; null: check fully.
      let quietKey = null;
      // The form's answers as last seen at rest: a confirmation page has no form to read them from.
      let lastAnswers = null;
      while (!stopped) {
        await sleep(1500);
        if (stopped) return;
        // (One failed look never ends the watch, 2026-11-30: an error used to stop it for good.)
        try {
        if (!base) {
          base = seen = await shapeNow(tabId);
          if (base) stepShapes.set(currentStep, base);
          continue;
        }
        let glance = null;
        if (light) {
          glance = await glanceNow(tabId);
          if (stopped) return;
          const due = Date.now() - lastFull >= FULL_CHECK_AT_LEAST_MS;
          if (glance && !due && (glance.busy || (quietKey !== null && glance.key === quietKey))) continue;
        }
        lastFull = Date.now();
        quietKey = null;
        const now = await shapeNow(tabId);
        if (!now || stopped) continue;
        const changed = !sameStep(base, now);
        if (changed || !now.labels.length) {
          let settled = now;
          if (changed) {
            await sleep(1000);
            settled = await shapeNow(tabId);
            if (stopped || !settled || sameStep(base, settled)) continue;
          }
          // The Manager's Submit led to the site's own confirmation ("Thank you for applying", an
          // address ending in /confirmation, no form left): the same as clicking Submitted — the bid
          // is saved with the answers and the tab closes. The panel's Submitted works at any time too.
          const done = await inForm(tabId, (title) => globalThis.__qtsApplyForm.submittedPage?.(title) || null, [application.job?.title || '']).catch(() => null);
          if (stopped) return;
          if (done?.confirmed) {
            diag('submitted-page', { evidence: done.evidence });
            if (answerManager(application.attemptId, { action: 'submitted', detected: done.evidence, ...(lastAnswers?.length ? { answers: lastAnswers } : {}) })) return;
            continue;
          }
          if (changed) {
            // (A step showing only boxes without labels, an upload, is a step too, 2026-11-30; told from this
            // step redrawing, its labels gone a moment, by a different number of boxes.)
            const labelless = !settled.labels.length && settled.boxes > 0 && settled.boxes !== base.boxes;
            if (sameStep(now, settled) === false || (!settled.labels.length && !labelless)) continue;
            // Taken only while the review waits (it may be redrawing); otherwise tried again.
            if (answerManager(application.attemptId, { action: 'page_changed', shape: settled })) return;
            continue;
          }
        }
        if (JSON.stringify([now.labels, now.errors]) !== JSON.stringify([seen.labels, seen.errors])) {
          // Questions that appeared on this step after its fill (a late section, "If yes, explain…", the
          // Manager's Add Another, 2026-11-29): filled by themselves, only the new empty boxes. Not while
          // the Manager is typing or clicking (the quick look says busy).
          const added = now.labels.filter((label) => !seen.labels.includes(label));
          // While the Manager types or clicks, new questions are left for the next look (not marked seen,
          // so they are still filled once the Manager pauses).
          if (added.length && glance?.busy) continue;
          const action = added.length ? 'new_questions' : 'recheck';
          if (answerManager(application.attemptId, { action, ...(action === 'new_questions' ? { labels: added } : {}) })) seen = now;
          // Not taken (the review is busy): checked fully again next time.
          continue;
        }
        // The same step with nothing new: until the quick look changes, no full check is needed.
        if (glance) {
          quietKey = glance.key;
          // Read once per quiet state, for a confirmation page that comes after the Manager's Submit.
          if (now.labels.length) lastAnswers = await inForm(tabId, () => globalThis.__qtsApplyForm.currentAnswers()).catch(() => lastAnswers);
        }
        } catch (error) {
          diag('step-watch-error', { error: String(error?.message || error).slice(0, 160) });
        }
      }
    })();
    return () => { stopped = true; };
  };
  let notice = null;
  let currentStep = resume?.step || 1;
  // Auto Apply: the Manager's Submitted, when it came while QTS was working (see review.onSubmitted).
  let submitRequest = null;
  // Auto Apply: the panel and the launcher say while the AI is answering (and whether its tab is shown).
  if (auto) {
    application.onAi = ({ state, provider, focused, ok }) => {
      if (tab?.id == null) return;
      const signals = (activeReviews.get(application.attemptId)?.signals) || null;
      if (signals) {
        if (state === 'asking') signals.ai = 'busy';
        else if (state === 'done') {
          signals.ai = ok === false ? 'failed' : 'done';
          if (ok !== false) signals.fill = 'busy';
        }
        if (state === 'done') showReviewPanel(tab.id, activeReviews.get(application.attemptId).panel).catch(() => {});
      }
      if (state === 'asking') {
        review.panel = reviewState('working', { step: currentStep, workingText: `Asking ${provider} about the questions left${focused ? ' (its tab is shown while it answers)' : ' (it answers in the background)'}…` });
        showReviewPanel(tab.id, review.panel).catch(() => {});
      }
      onProgress({ step: currentStep, phase: state === 'asking' ? 'ai' : 'filling', ai: { state, provider, focused: Boolean(focused) } });
    };
  }
  await loadApplyDebug();
  diag('application', { attempt: String(application.attemptId).slice(0, 8), site: recipe.site, aiMode: application.aiMode });
  const review = {
    attemptId: application.attemptId,
    // QTS fills this one itself (isFilling): while it does, the Chrome's checks never slow down.
    byQts: true,
    tabId: null,
    chromeName: await browserName(),
    candidate: ([application.candidate.firstName, application.candidate.lastName].filter(Boolean).join(' ') || 'Candidate') + (application.candidate.managerCategory ? ` (${application.candidate.managerCategory})` : ''),
    job: application.job,
    resumeFolder: application.job.resumeFolder,
    // Auto Apply's panel shows the folder's full path.
    resumeFolderPath: auto ? await fullDownloadsPath(application.job.resumeFolder) : '',
    panel: null,
    // Auto Apply: Cancel or Stop all before its review waits (panel and notice still being shown) is kept.
    ...(auto ? { auto: true, onClosed: () => {
      tabClosed = true;
      aiAbortController?.abort();
      signalStop(application.apiFlow ? 'The application tab was closed. The job went back to the list, unchanged.' : 'The application tab was closed. QTS will retry it automatically.');
    }, onCancelled: () => {
      cancelRequested = true;
      stopRequested = true;
      aiAbortController?.abort();
      signalStop('Cancelled by the Manager. The job went back to the list, unchanged.');
    }, onStopFill: () => {
      // Not filling: QTS stops finding the form (Apply, Continue, sign-in) too; nothing is clicked,
      // typed or opened on the page until the Manager's Alt+F (or Fill again).
      if (!review.onFillStop) {
        if (!application.apiFlow || !review.finding) return false;
        findStopRequested = true;
        fillWhenFound = false;
        // (A wait in the finding, for the Manager or the page, looks again and shows the stop.)
        answerManager(application.attemptId, { action: 'page_look' });
        return true;
      }
      stopFillRequested = true;
      review.stepAbort?.abort();
      review.onFillStop();
      return true;
    }, onRemoveRequested: () => {
      // The panel's Remove while QTS works (filling, Ask AI): that stops at once, then the row goes.
      removeRequested = true;
      stopRequested = true;
      aiAbortController?.abort();
      signalStop('Removed by the Manager.');
    }, onSubmitted: (decision) => {
      // The panel's Submitted, at any moment: whatever QTS is doing stops, and the bid is saved.
      if (submitRequest) return;
      submitRequest = decision;
      aiAbortController?.abort();
      signalStop('Submitted by the Manager.');
    } } : {}),
  };
  // (2026-12-09) The site's Submit clicked by the Manager: whatever QTS fills or asks the AI stops now, and
  // nothing more is filled or asked for this application (Fill again and Ask AI included).
  review.onSiteSubmit = () => {
    if (application.siteSubmitClicked) return;
    application.siteSubmitClicked = true;
    review.siteSubmitted = true;
    if (review.panel && review.tabId != null) showReviewPanel(review.tabId, review.panel).catch(() => {});
    diag('auto-apply-site-submit', { attempt: String(application.attemptId).slice(0, 8) });
    stopFillRequested = true;
    aiAbortController?.abort();
    review.stepAbort?.abort();
    review.onFillStop?.();
  };
  review.onTab = (opened) => {
    tab = opened;
    review.tabId = opened.id;
    // Auto Apply: the application's tab runs at full speed even behind the Manager's tab.
    if (auto) keepTabAwake(opened.id).catch(() => {});
  };
  // Auto Apply: the answers of every page the application left (their tabs closed), for the bid.
  review.closedAnswers = [...(resume?.closedAnswers || [])];
  // Auto Apply: a move is saved at once, so a restarted extension goes on in the new tab.
  review.persist = () => onProgress({ quiet: true, memory: memory() });
  activeReviews.set(application.attemptId, review);
  publishApplyState();
  const reviewState = (mode, extra = {}) => ({
    attemptId: application.attemptId,
    mode,
    chromeName: review.chromeName,
    candidate: review.candidate,
    job: {
      // (The job's id, 2026-11-30: the panel's Remove works by it when no application holds the job.)
      id: application.job.id,
      title: application.job.title,
      company: application.job.company,
      location: application.job.location,
      workType: application.job.workType,
      salary: application.job.salary,
      url: application.job.url,
    },
    resumeFolder: application.job.resumeFolder,
    ...(auto ? { resumeFolderPath: review.resumeFolderPath, resumeFilePath: review.resumeFolderPath && application.job.resumeFile ? `${review.resumeFolderPath.replace(/\\+$/, '')}\\${application.job.resumeFile}` : '',candidateName: [application.candidate.firstName, application.candidate.lastName].filter(Boolean).join(' ') || 'Candidate', candidateLabel: application.candidate.managerCategory || '' } : {}),
    aiName: aiName(application),
    ...(auto ? { references: {
      profile: panelProfile(application.candidate),
      experiences: application.profileDetails?.experiences || [],
      educations: application.profileDetails?.educations || [],
      reusable: (application.savedAnswers || []).map((entry) => ({ question: entry.questionText, answer: entry.answer, note: entry.note || null })),
      resumeText: application.job.resumeText || '',
      coverLetterText: application.job.coverLetterText || '',
      // The Manager's password for job sites (Settings), for the Profile box: shown masked, copied in full.
      sitePassword: application.siteAccountPassword || '',
      jobDescription: application.job.description || '',
    } } : {}),
    promptName: application.job.promptName,
    templateName: application.job.templateName,
    answers: Object.entries(answersUsed).map(([question, answer]) => ({
      question,
      answer: auto ? answerText(answer.value) : answerText(answer.value).slice(0, 400),
      source: answer.source || 'ai',
      step: answer.step || 1,
      fieldId: answer.fieldId || null,
      // A profile fact given in the field's own words ("Rumunia"): the profile's value, for the Manager to see.
      profileValue: answer.fact && answer.intended && simpleText(answer.intended) !== simpleText(answerText(answer.value)) ? (auto ? String(answer.intended) : String(answer.intended).slice(0, 200)) : null,
      valueFrom: answer.fact === 'answer' ? 'reusable answer' : 'profile',
    })),
    // Auto Apply: the questions nothing QTS knows for sure answered, for the Manager.
    unresolved: unresolvedList(),
    // Auto Apply: AI answers to accept or edit before the site's Submit.
    provisional: [...provisional.values()],
    auto,
    ...(application.apiFlow ? { apiFlow: true } : {}),
    ...extra,
  });
  const report = async (path, body) => {
    const response = await workerApiRequest('POST', `/api/extension/apply/${path}`, {
      attemptId: application.attemptId,
      ...body,
      ...(auto && path === 'result' && body.submitted === true ? { removeJob: true } : {}),
    });
    // Saving a step renews the hold on the server and brings the Manager's Submit settings
    // (2026-11-27): it counts as a renewal, so no separate "still holding" call follows it.
    if (path === 'review' && response?.success === true && Number(response.leaseSeconds) > 0) {
      renewedAt = Date.now();
      waitingLeaseSeconds = body.review === true ? Number(response.leaseSeconds) : 0;
      if (response.reviewMode) application.reviewMode = response.reviewMode;
      if (typeof response.autoSubmit === 'boolean') application.autoSubmit = response.autoSubmit;
    }
    return response;
  };
  const release = (mode, reason) => auto
    ? self.__qtsAutoApply.releaseRun({ attemptId: application.attemptId, jobId: application.job.id, ...(application.apiFlow ? { apiFlow: true, releaseMode: mode } : {}) }, reason.slice(0, 480), keptAnswers())
    : report('release', { mode, reason: reason.slice(0, 480), appliedAnswers: appliedAnswers(answersUsed) });
  // A job this run is finished with is not offered again until Apply restarts. Auto Apply with APIs: not
  // when Apply has stopped or another candidate was chosen, so that the next run can still offer it.
  const setAside = async () => {
    if (application.apiFlow && (stopRequested || !(await isApplyOn()))) return;
    await noteCancelledJob(application.job.id);
  };
  let tab = null;
  let submitted = false;
  /**
   * Auto Apply: the panel's Submitted saves the bid at once (no Yes/No), at any step: the form's
   * answers as they are, the job leaves the Jobs list, and the tab closes. When the application's
   * hold ran out, the bid is saved from the job itself. Returns true when the bid is saved.
   */
  let submitting = null;
  const finishSubmitted = (decision = {}) => (submitting ||= (async () => {
    const current = Array.isArray(decision.answers) && decision.answers.length
      ? decision.answers
      : tab?.id != null ? await inForm(tab.id, () => globalThis.__qtsApplyForm.currentAnswers()).catch(() => []) : [];
    // Auto Apply: the pages the application left in other tabs count too (this page's answers last).
    if (review.closedAnswers?.length) current.unshift(...review.closedAnswers);
    const appliedNow = submittedAnswers(answersUsed, current || []);
    const marked = await report('submitted', { appliedAnswers: appliedNow, learned: application.apiFlow ? [] : learnedAnswers(answersUsed, current || []) });
    let saved = marked.success ? await report('result', { submitted: true, appliedAnswers: appliedNow }) : marked;
    if (!saved.success && saved._httpStatus === 409) {
      saved = await workerApiRequest('POST', '/api/extension/apply/save-bid', { jobId: application.job.id, appliedAnswers: appliedNow });
    }
    if (!saved.success) {
      submitting = null;
      return { ok: false, message: saved.message || 'QTS could not save the bid. Click Submitted again.' };
    }
    submitted = true;
    endReason = decision.siteSubmit
      ? `Submitted: the Manager clicked the site's Submit, then QTS stopped (${String(decision.siteSubmit).slice(0, 160)}); the bid was saved, the job is not offered again.`
      : decision.detected
      ? `Submitted: QTS saw the site's confirmation ("${String(decision.detected).slice(0, 120)}") and saved the bid.`
      : 'Submitted: the bid was saved.';
    await onProgress({ step: currentStep, phase: 'submitted' });
    await onProgress({ step: currentStep, phase: 'ended', reason: 'yes' });
    await clearManagerNotice(application.attemptId).catch(() => {});
    // Learning: the boxes the Manager changed by hand become this site's forms of their saved answers
    // (only questions that already have one). In the background: the bid is already saved.
    if (auto && application.apiFlow) review.saveSiteForms?.({ answers: current }).catch(() => {});
    if (tab?.id != null) await chrome.tabs.remove(tab.id).catch(() => {});
    return { ok: true };
  })());
  // Auto Apply: the required questions the page shows now, each with the candidate's own answer
  // (profile, documents, reusable answer) when QTS has one, for the panel's Copy and Fill.
  const rowAnswers = new Map();
  const requiredRows = async (tabId) => {
    if (!auto || tabId == null) return [];
    const fields = await inForm(tabId, () => globalThis.__qtsApplyForm.scanForAssist()).catch(() => null);
    const shown = (fields || []).filter((field) => field.required && !field.hidden && !field.disabled
      && field.kind !== 'file' && !field.account && !field.unrelated).slice(0, 60);
    rowAnswers.clear();
    if (!shown.length) return [];
    const resolved = self.__qtsApplyAnswers.resolveFields(shown, application.candidate, application.savedAnswers, {
      exchangeRates: application.exchangeRates, today: new Date(), coverLetterText: application.job.coverLetterText,
      experiences: application.profileDetails?.experiences || [], jobCompany: application.job.company || '', jobLocation: application.job.location || '',
      normalApply: false, autoApply: Boolean(application.factSources),
    });
    return shown.map((field) => {
      const answer = resolved.answers[field.id];
      const usable = answer && !answer.file && ASSIST_SOURCES.has(answer.source);
      if (usable) rowAnswers.set(field.id, { field, answer });
      return { fieldId: field.id, label: field.label, kind: field.kind, value: usable ? answerText(answer.value) : '' };
    });
  };
  review.fillRow = async (fieldId) => {
    const row = rowAnswers.get(fieldId);
    if (!row || tab?.id == null) return { ok: false, error: 'QTS has no answer for this question.' };
    const outcome = await fillAndCheck(tab.id, row.field, row.answer, null, new Set()).catch((error) => ({ ok: false, error: error?.message }));
    return outcome.ok ? { ok: true } : { ok: false, error: outcome.error || 'The site did not take it. Fill it by hand.' };
  };
  /**
   * Auto Apply: "Save for this site" (explicit) and Submitted (learning): every box the Manager filled
   * or changed by hand is kept as THIS job site's form of its saved answer, used at once by every
   * open application in this Chrome and on every later job of the site. Explicit, a choice or short
   * answer with no saved answer yet becomes one (this candidate). Profile facts and secrets never.
   * answers: the boxes as read before the page left (Submitted); else they are read now.
   */
  review.saveSiteForms = async ({ explicit = false, answers = null } = {}) => {
    if (!auto || !application.apiFlow || tab?.id == null) return { ok: false, error: 'Save for this site works in Auto Apply.' };
    const helpers = self.__qtsApplyAnswers;
    const siteKey = application.siteKey || helpers.siteKeyOf((await getTab(tab.id))?.url);
    if (!siteKey) return { ok: false, error: 'This page has no job site address.' };
    const boxes = answers?.length ? answers : await inForm(tab.id, () => globalThis.__qtsApplyForm.currentAnswers()).catch(() => []);
    const plain = (value) => String(Array.isArray(value) ? value.join(' | ') : value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();
    const filledBy = new Map(Object.values(answersUsed).filter((entry) => entry?.fieldId).map((entry) => [entry.fieldId, plain(entry.value)]));
    const send = async (answer) => workerApiRequest('POST', '/api/extension/apply/answer-library', { attemptId: application.attemptId, action: 'save', answer });
    const rowFor = (label) => {
      const key = helpers.correctionKey(label);
      for (const scope of ['candidate', 'application', 'manager']) {
        const row = (application.savedAnswers || []).find((entry) => entry.scope === scope && entry.id && helpers.correctionKey(entry.questionText) === key);
        if (row) return row;
      }
      return null;
    };
    let saved = 0, created = 0;
    const failed = [];
    for (const box of boxes || []) {
      const value = plain(box.value);
      if (!value || value.length > 500 || ['file', 'password'].includes(box.kind)) continue;
      // A box that shows no answer (its placeholder, "Select One") is never learned as this site's form
      // of an answer (2026-11-29).
      if (box.answered === false && box.kind !== 'checkbox') continue;
      if (/password|passcode|captcha|verification code|one.time code|\bOTP\b/i.test(box.label || '')) continue;
      // Who the candidate is stays the profile's (name, email, phone, city, LinkedIn…).
      if (self.__qtsSemanticFields?.recognize(box.label)?.definition?.profileField) continue;
      // What QTS filled and the Manager left as it was is already known.
      if (filledBy.has(box.id) && filledBy.get(box.id).toLowerCase() === value.toLowerCase()) continue;
      let row = rowFor(box.label);
      if (row && formsOfRow(row).some((form) => form.site === siteKey && plain(form.answer).toLowerCase() === value.toLowerCase())) continue;
      if (!row) {
        // Learning on Submitted never invents saved answers; only the Manager's own click does.
        if (!explicit || (!box.options?.length && value.length > 120)) continue;
        const made = await send({ question: box.label, answer: value, kind: box.kind, options: box.options || [], level: 'candidate' });
        if (!made.success) { failed.push(`"${box.label}": ${made.message || 'not saved'}`); continue; }
        application.savedAnswers = made.savedAnswers || application.savedAnswers;
        created += 1;
        row = rowFor(box.label);
        if (!row) continue;
      }
      const result = await send({ id: row.id, version: row.version, question: row.questionText, fieldQuestion: box.label,
        answer: value, kind: box.kind, options: box.options || [], confirmVariation: true, site: siteKey });
      if (!result.success) { failed.push(`"${box.label}": ${result.message || 'not saved'}`); continue; }
      application.savedAnswers = result.savedAnswers || application.savedAnswers;
      saved += 1;
    }
    // At once for every open Auto Apply application in this Chrome: the same candidate's answers,
    // and the answers for all candidates.
    if (saved || created) {
      const shared = (application.savedAnswers || []).filter((row) => row.scope === 'manager');
      const own = (application.savedAnswers || []).filter((row) => row.scope === 'candidate');
      for (const other of activeReviews.values()) {
        if (other === review || !other.auto || !other.application?.apiFlow) continue;
        const sameCandidate = application.candidate?.candidateId && other.application.candidate?.candidateId === application.candidate.candidateId;
        other.application.savedAnswers = [...(other.application.savedAnswers || []).filter((row) => row.scope !== 'manager' && !(sameCandidate && row.scope === 'candidate')),
          ...(sameCandidate ? own : []), ...shared];
      }
    }
    diag('site-forms', { site: siteKey, saved, created, failed: failed.length, explicit });
    if (!saved && !created) return failed.length ? { ok: false, error: failed.join('; ') } : { ok: true, message: 'Nothing new to save for this site: no box was filled or changed by hand.' };
    return { ok: true, message: `Saved for ${siteKey}: ${saved} answer${saved === 1 ? '' : 's'}${created ? ` (${created} new)` : ''}.${failed.length ? ` Not saved: ${failed.join('; ')}` : ''}` };
  };
  /**
   * Auto Apply: the panel's Saved list. load, add, edit and delete saved answers, their other forms
   * and this job site's form; each change is used at once by every open Auto Apply application in
   * this Chrome (the same candidate's answers, and the answers for all candidates).
   */
  const shareSavedAnswers = () => {
    const shared = (application.savedAnswers || []).filter((row) => row.scope === 'manager');
    const own = (application.savedAnswers || []).filter((row) => row.scope === 'candidate');
    for (const other of activeReviews.values()) {
      if (other === review || !other.auto || !other.application?.apiFlow) continue;
      const sameCandidate = application.candidate?.candidateId && other.application.candidate?.candidateId === application.candidate.candidateId;
      other.application.savedAnswers = [...(other.application.savedAnswers || []).filter((row) => row.scope !== 'manager' && !(sameCandidate && row.scope === 'candidate')),
        ...(sameCandidate ? own : []), ...shared];
    }
  };
  review.savedAnswersAction = async (msg) => {
    if (!auto || !application.apiFlow) return { ok: false, error: 'The Saved list works in Auto Apply.' };
    const siteKey = application.siteKey || self.__qtsApplyAnswers.siteKeyOf((await getTab(tab?.id))?.url) || '';
    const call = (action, extra) => workerApiRequest('POST', '/api/extension/apply/answer-library', { attemptId: application.attemptId, action, ...extra });
    const input = msg.input && typeof msg.input === 'object' ? msg.input : {};
    const text = (value) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 500);
    let result;
    if (msg.op === 'load') result = await call('load', {});
    else if (msg.op === 'add') result = await call('save', { answer: { question: text(input.question), answer: text(input.answer), kind: 'text', options: [], level: input.level === 'manager' ? 'manager' : 'candidate' } });
    else if (msg.op === 'edit') result = await call('save', { answer: { id: input.id, version: input.version, question: input.question, answer: text(input.answer), kind: 'text', options: [], level: input.scope } });
    else if (msg.op === 'delete') result = await call('delete', { answer: { id: input.id, version: input.version } });
    else if (msg.op === 'alternative-add') result = await call('save', { answer: { id: input.id, version: input.version, question: input.question, answer: text(input.text), alternative: true } });
    else if (msg.op === 'site-set' && input.siteKind) result = await call('forms', { form: { id: input.id, version: input.version, op: 'site-edit', site: siteKey, kind: input.siteKind, text: text(input.text) } });
    else if (msg.op === 'site-set') result = await call('save', { answer: { id: input.id, version: input.version, question: input.question, fieldQuestion: input.question, answer: text(input.text), kind: 'any', options: [], confirmVariation: true, site: siteKey } });
    else if (['alternative-remove', 'site-delete'].includes(msg.op)) result = await call('forms', { form: { id: input.id, version: input.version, op: msg.op, site: siteKey, kind: input.siteKind || 'any', text: text(input.text) } });
    else return { ok: false, error: 'Unknown change.' };
    if (!result?.success) return { ok: false, error: result?.message || 'Not saved. Try again.' };
    // forms answers without the list: the list is read again.
    if (!Array.isArray(result.savedAnswers)) result = await call('load', {});
    if (Array.isArray(result?.savedAnswers)) {
      application.savedAnswers = result.savedAnswers;
      shareSavedAnswers();
    }
    const rows = (application.savedAnswers || []).filter((row) => row.id && row.scope !== 'application')
      .map((row) => {
        const forms = formsOfRow(row);
        const siteForm = forms.find((form) => siteKey && form.site === siteKey);
        return { id: row.id, version: row.version, scope: row.scope, question: row.questionText, answer: row.answer,
          alternatives: forms.filter((form) => form.kind === 'alternative' && !form.site).map((form) => form.answer),
          siteForm: siteForm ? { kind: siteForm.kind, answer: siteForm.answer } : null };
      });
    return { ok: true, rows, site: siteKey };
  };
  const manualAccountStep = async (stepNumber, message, notice) => {
    return askManager(review, reviewState('review', {
      // (Auto Apply: the whole panel, Ask AI too.)
      step: stepNumber, final: false, problems: [{ message, fieldId: null }], aiOn: auto && application.autoAi !== false,
    }), 'problem', notice);
  };
  /** The Manager's answer after an Alt+S stop: going on clears it; Alt+F also fills once the form is found. */
  const afterFindStop = (decision) => {
    if (!findStopRequested || ['page_look', 'submitted', 'skip', 'later', 'cancel', 'closed', 'lost', 'stopped', 'remove'].includes(decision?.action)) return;
    findStopRequested = false;
    fillWhenFound = ['fill_again', 'ask_ai'].includes(decision.action);
  };
  // Auto Apply: while QTS finds the form, Alt+S stops it (review.finding: onStopFill).
  const navigateToApplication = async (stepNumber) => {
    review.finding = true;
    try { return await findApplicationForm(stepNumber); } finally { review.finding = false; }
  };
  const findApplicationForm = async (stepNumber) => {
    for (let checkpoint = 0; ; checkpoint += 1) {
      try {
        // Auto Apply: a next-step tab the Manager opens meanwhile is taken up once this is done.
        review.navigating = true;
        try {
          tab = await reachApplicationForm(tab, (opened) => {
            const left = tab?.id;
            tab = opened;
            review.tabId = opened.id;
            // QTS's own Apply opened a new tab: the panel (with its own view) and the job go there.
            if (auto && left != null && left !== opened.id) {
              review.tabNotice = { text: 'Moved to the new tab', until: Date.now() + 20000 };
              review.persist().catch(() => {});
            }
          }, application, { managerStop: () => findStopRequested });
        } finally { review.navigating = false; }
        review.tabId = tab.id;
        const pending = review.pendingTab;
        review.pendingTab = null;
        if (auto && pending != null && pending.tabId !== tab.id && await getTab(pending.tabId)) {
          await moveAutoApplication(review, pending.tabId, pending.snapshot);
          // (Nobody waits now: the move is taken at once, and the old tab closes.)
          if (earlyDecisions.get(application.attemptId)?.action === 'tab_moved') earlyDecisions.delete(application.attemptId);
          review.moveRequested = false;
          await closeMovedFromTabs(review);
          continue;
        }
        return null;
      } catch (error) {
        // Auto Apply with APIs: a page QTS cannot get past (no way on found, an account step it could
        // not finish, a check, a page that keeps sending it back) is the Manager's, not an end: the
        // whole panel stays (Submitted, Ask AI, Skip, Later, Fill again, Continue) with the reason, and
        // QTS goes on when the Manager clicks through on the site. Only a refusal ends it: a job
        // board's own application (also one found only on its page), an email-only job, a job closed on the site.
        const refusal = !(error instanceof ApplyStop) || error.dryRun || error.pageType === 'job_board_hosted'
          || /takes applications by email|job is closed on the site|continued in another tab|job board only offers its own application/i.test(error.message || '');
        if (auto && application.apiFlow && !refusal && !(await stoppedForGood())) {
          // A next-step tab opened meanwhile (the site hid where it came from): the job goes there first.
          const pending = review.pendingTab;
          review.pendingTab = null;
          if (pending != null && pending.tabId !== tab?.id && await getTab(pending.tabId)) {
            await moveAutoApplication(review, pending.tabId, pending.snapshot);
            if (earlyDecisions.get(application.attemptId)?.action === 'tab_moved') earlyDecisions.delete(application.attemptId);
            review.moveRequested = false;
            await closeMovedFromTabs(review);
            continue;
          }
          await closeMovedFromTabs(review);
          const stoppedByYou = error.pageType === 'manager_stopped' || findStopRequested;
          // "QTS goes on to the form when the page moves on" (2026-12-06, Palo Alto: Workday drew its form a few
          // seconds after QTS gave up the account step, and QTS kept waiting): another address or a form on the
          // page brings QTS back to look. Never after the Manager's Alt+S.
          // (Only a form counts: an address that only changed its query, or the same sign-in page drawn again,
          // brought QTS back every 2 s, NVIDIA 2026-12-06. Anything else waits for the Manager's Continue.)
          let watching = !stoppedByYou && tab?.id != null;
          if (watching) (async () => {
            const watchedTab = tab.id;
            let lastSeen = null;
            // (The page QTS stopped on: the same kind of page at the same address is no reason to look again. cord.com
            // 2026-12-08: stopped on its "Apply to position" page, read as a start page, the look ran again every 5 s.)
            const stoppedAt = String((await getTab(watchedTab).catch(() => null))?.url || '').split('#')[0];
            while (watching) {
              await sleep(2000);
              if (!watching || findStopRequested) return;
              const now = await getTab(watchedTab);
              if (!now || now.status !== 'complete') continue;
              const type = await inForm(watchedTab, () => globalThis.__qtsApplyForm.classifyPage()?.type || '').catch(() => '');
              if (type !== lastSeen) {
                lastSeen = type;
                diag('page-watch', { stopped: error.pageType || null, type });
              }
              // (Also a job that turns out closed, and a security check that cleared by itself: FICO 2026-12-06 showed
              // one while loading, then "The page you are looking for doesn't exist", seen only 2 min later.)
              const unchanged = type === error.pageType && String(now.url || '').split('#')[0] === stoppedAt;
              if ((['application_form', 'partial_application_form', 'application_navigation', 'application_closed'].includes(type) && !unchanged)
                || (error.pageType === 'captcha_required' && type && type !== 'captcha_required')) {
                if (answerManager(application.attemptId, { action: 'page_look' })) return;
              }
            }
          })();
          let decision;
          try {
            decision = await manualAccountStep(stepNumber, stoppedByYou ? MANAGER_STOPPED_FINDING : error.message || 'QTS could not get past this page.',
              stoppedByYou ? 'Stopped (Alt+S). Alt+F goes on.' : 'QTS needs you on this page.');
          } finally { watching = false; }
          if (['submitted', 'skip', 'later', 'cancel', 'closed', 'lost', 'stopped', 'remove'].includes(decision.action)) return decision.action;
          afterFindStop(decision);
          continue;
        }
        if (!(error instanceof ApplyStop)
          || !['account_needs_you', 'verification_required', 'captcha_required'].includes(error.pageType)
          || checkpoint >= 4) throw error;
        const message = error.pageType === 'verification_required'
          ? 'Complete the email or text verification on the employer site, then choose Continue here. QTS will resume without reading or entering the verification code.'
          : error.message || 'Complete this account step manually, then choose Continue here.';
        const decision = await manualAccountStep(stepNumber, message, error.pageType === 'captcha_required'
          ? 'Solve the security check, then Continue.'
          : error.pageType === 'verification_required'
            ? 'Complete verification, then Continue.'
            : 'Complete this account step, then Continue.');
        if (!['continue', 'continue_manual', 'tab_moved', 'page_look', 'fill_again', 'ask_ai'].includes(decision.action)) return decision.action;
        afterFindStop(decision);
      }
    }
  };
  // Auto Apply with APIs: while this site is another candidate's, it is cleared or waited for.
  const siteOptions = {
    stop: async () => lostClaim || !(await isApplyOn()),
    onWaiting: async (site) => {
      await onProgress({ step: currentStep, phase: 'waiting_site' });
      if (tab?.id == null) return;
      review.panel = reviewState('working', { step: currentStep, workingText: `Waiting: ${site} is open for another candidate in this Chrome. QTS goes on when that application ends.` });
      await showReviewPanel(tab.id, review.panel).catch(() => {});
    },
  };
  /**
   * Auto Apply with APIs: before anything is clicked or typed, whoever is signed in here must be this
   * candidate. Someone else's session is cleared and the page opened again; an account QTS cannot
   * name waits for the Manager. { reloaded } when the page was opened again, { decision } to stop.
   */
  const confirmSiteAccount = async (stepNumber) => {
    let reloaded = false;
    for (let tries = 0; tries < 6; tries += 1) {
      const seen = await interruptible(self.__qtsAutoApplyApi.checkSiteAccount(tab.id, application, siteOptions));
      if (seen.ok) return { reloaded };
      if (seen.reloaded) {
        reloaded = true;
        continue;
      }
      const decision = await manualAccountStep(stepNumber, seen.message, seen.notice);
      if (!['continue', 'continue_manual', 'tab_moved'].includes(decision.action)) return { decision: decision.action };
      if (decision.action === 'tab_moved') continue;
      // Continue on an account QTS cannot name is the Manager saying it is this candidate's.
      if (seen.confirmable) application.verifiedSites.add(seen.site);
    }
    throw new ApplyStop('This site still shows another account. Sign out of it, then start this application again.', { skip: false });
  };
  /**
   * Auto Apply with APIs: a form reached on another site must be this job's, before anything is
   * emptied or filled. Returns the Manager's decision when it is not to go on.
   */
  const confirmDestination = async (stepNumber) => {
    const page = await inForm(tab.id, () => globalThis.__qtsApplyForm.pageIdentity()).catch(() => null);
    if (!self.__qtsApplyRecipes.sameJobPage({ savedUrl: application.job.url, page, company: application.job.company, title: application.job.title })) {
      // A page that names no job because the job is gone (Greenhouse's "Sorry, but we can't find that page",
      // Elastic 2026-12-04): closed, not a question for the Manager.
      const closed = await inForm(tab.id, () => globalThis.__qtsApplyForm.jobClosed()).catch(() => '');
      if (closed) throw new ApplyStop(`The job is closed on the site ("${String(closed).slice(0, 60)}").`);
      const decision = await manualAccountStep(stepNumber, `This page does not mention ${application.job.title} at ${application.job.company}. Choose Continue only if it is the right job; otherwise choose Skip.`, 'Check this is the right job.');
      // A new tab of this application: its page is checked again.
      if (decision.action === 'tab_moved') return confirmDestination(stepNumber);
      if (!['continue', 'continue_manual'].includes(decision.action)) return decision.action;
    }
    application.destinationConfirmed = true;
    return null;
  };
  const stoppedForGood = async () => submitRequest != null || lostClaim || stopRequested || tabClosed || !(await isApplyOn());
  /**
   * Auto Apply: the application moved to a new tab. Without a form yet, QTS goes on there: it clicks
   * a start / continue button; waits for the Manager's sign-in, CAPTCHA or verification; waits while
   * the page loads; or says no way on was found. It looks again every 15 s, and whenever the page
   * changes. It never gives the job up by itself. Returns the Manager's ending decision, or null once
   * the form is there.
   */
  const goOnInMovedTab = async () => {
    review.finding = true;
    try { return await goOnInMovedTabNow(); } finally { review.finding = false; }
  };
  const goOnInMovedTabNow = async () => {
    review.moveRequested = false;
    if (earlyDecisions.get(application.attemptId)?.action === 'tab_moved') earlyDecisions.delete(application.attemptId);
    while (review.orphaned) await interruptible(sleep(500));
    await closeMovedFromTabs(review);
    application.tabMoved = true;
    await interruptible(waitForTabUsable(tab.id, 20 * 1000)).catch((error) => { if (error instanceof ApplyStop) throw error; });
    for (;;) {
      if (await stoppedForGood()) throw new ApplyStop('Stopped.', { skip: false, keepTab: false });
      const look = await lookAtAutoTab(tab.id);
      let message = '';
      // Alt+S: nothing is clicked or typed here; only the form the Manager reached is taken up.
      if (findStopRequested && !(look.fields > 0 && !look.account && !look.check)) message = MANAGER_STOPPED_FINDING;
      else if (look.check) message = 'Do this yourself: the security check or verification on this page. QTS goes on when it is done.';
      // A sign-in: its email option opened (never a social one), email and password typed; the Manager clicks.
      else if (look.account || (look.emailSignIn && !look.start)) {
        const done = await autoAccountSteps(tab.id, application);
        if (done.reached) continue;
        message = done.manager;
      }
      // The form is reached when the page IS one, or has boxes and no Apply to click (2026-11-29: a job page's
      // header search box made "boxes > 0" and its Apply was never clicked).
      else if (look.form || (look.fields > 0 && !look.start)) {
        findStopRequested = false;
        return null;
      }
      else if (look.start && recipe.findStart) {
        // A start / continue button: QTS clicks it (a tab it opens is followed the same way).
        const before = tab.id;
        review.navigating = true;
        try {
          tab = await interruptible(reachApplicationForm(tab, (opened) => {
            if (tab?.id != null && tab.id !== opened.id) (review.closeAfterMove ||= new Set()).add(tab.id);
            tab = opened;
            review.tabId = opened.id;
          }, application, { handleAccountSteps: false, managerStop: () => findStopRequested }));
          review.tabId = tab.id;
          if (tab.id !== before) {
            review.tabNotice = { text: 'Moved to the new tab', until: Date.now() + 20000 };
            await review.persist().catch(() => {});
            if (review.panel) await showReviewPanel(tab.id, review.panel).catch(() => {});
            await closeMovedFromTabs(review);
          }
          continue;
        } catch (error) {
          if (!(error instanceof ApplyStop) || await stoppedForGood()) throw error;
          if (tab.id !== before) await closeMovedFromTabs(review);
          // Alt+S: the page is the Manager's (no sign-in typed, nothing clicked).
          const again = findStopRequested ? null : await lookAtAutoTab(tab.id);
          if (!again) message = MANAGER_STOPPED_FINDING;
          else if ((again.form || (again.fields > 0 && !again.start)) && !again.account && !again.check) return null;
          else if (!again.check && (again.account || again.emailSignIn)) {
            const done = await autoAccountSteps(tab.id, application);
            if (done.reached) continue;
            message = done.manager;
          } else {
            message = again.check ? 'Do this yourself: the security check or verification on this page. QTS goes on when it is done.'
              : 'No way on found. Click it yourself; QTS fills when the form appears.';
          }
        } finally { review.navigating = false; }
      } else if (look.loading) message = 'The page is still loading. QTS looks again in a moment.';
      else message = 'No way on found. Click it yourself; QTS fills when the form appears.';
      // Waits for the Manager: a change on the page (a load, the form appearing, a new tab) or 15 s
      // brings QTS back to look; Submitted, Skip, Later or Cancel end the application as usual.
      const shownAt = { url: look.url, fields: look.fields };
      let watching = true;
      (async () => {
        const started = Date.now();
        while (watching) {
          await sleep(1500);
          if (!watching) return;
          const now = await getTab(tab.id);
          const fields = await inForm(tab.id, () => globalThis.__qtsApplyForm.scanForm().filter((field) => !field.hidden && !field.disabled).length).catch(() => 0);
          if ((now?.url && now.url !== shownAt.url) || fields !== shownAt.fields || Date.now() - started >= 15000) {
            if (answerManager(application.attemptId, { action: 'page_look' })) return;
          }
        }
      })();
      let decision;
      try {
        decision = await askManager(review, reviewState('review', {
          step: currentStep, final: false, problems: [{ message, fieldId: null }], requiredRows: [], aiOn: application.autoAi !== false,
        }), 'problem', message);
      } finally { watching = false; }
      if (['submitted', 'skip', 'later', 'cancel', 'closed', 'lost', 'stopped', 'remove'].includes(decision.action)) return decision;
      afterFindStop(decision);
      if (decision.action === 'tab_moved') {
        while (review.orphaned) await interruptible(sleep(500));
        await closeMovedFromTabs(review);
      }
    }
  };
  try {
    // Resumed after a restart: the form is already open in its tab, at its step.
    const savedTab = resume?.tabId != null ? await chrome.tabs.get(resume.tabId).catch(() => null) : null;
    // (Saved before its first step began: the page was still opening, so it opens again in that same tab.)
    const resumedTab = savedTab && resume?.step ? savedTab : null;
    if (resume && !resumedTab) {
      stepShapes.clear();
      // (The form opens anew: its boxes are new, so the step records start again too, 2026-11-29.)
      application.stepRecords?.clear?.();
    }
    // Auto Apply with APIs: a form opened anew has none of this on it. The answers are kept and reused.
    if (application.apiFlow && resume && !resumedTab) {
      application.cleanedBoxes.clear();
      application.stuckBoxes.clear();
      application.seedCleanOnce = false;
    }
    // Auto Apply with APIs: a site last used for another candidate is cleared before it opens.
    if (application.apiFlow && !resumedTab) await interruptible(self.__qtsAutoApplyApi.prepareSite(recipe.formUrl, application, siteOptions));
    // (Opened behind the Manager's tab, at the window's end: a new job never takes the focus, 2026-11-25.)
    const leftover = resumedTab ? null : savedTab || await leftoverJobTab([recipe.formUrl, recipe.jobUrl, application.job.url]);
    if (leftover) {
      // (Its stopped panel, if any, gives way; the page loads again from the form's address.)
      await globalThis.__qtsAutoApplyStopped?.forget?.(leftover.id);
      await chrome.tabs.update(leftover.id, { url: recipe.formUrl, autoDiscardable: false });
    }
    tab = resumedTab || leftover || await openApplyTab(recipe.formUrl, { active: false });
    if (auto) keepTabAwake(tab.id).catch(() => {});
    // (A stopped panel that was on this tab gives way to the application going on in it.)
    if (auto && resumedTab) await globalThis.__qtsAutoApplyStopped?.forget?.(resumedTab.id);
    review.tabId = tab.id;
    // (2026-12-09) Saved at once with its tab: a worker restarted while the page loads or the form is
    // found goes on in this tab (counted toward jobs at once), instead of leaving it and opening the job again.
    if (auto && !resumedTab) await onProgress({ quiet: true, memory: memory() });
    // Auto Apply: the panel is on the job's page from the start (each page load shows it again), with
    // Submitted at hand while QTS opens the page and finds the form.
    if (auto) {
      review.panel = reviewState('working', { step: currentStep, workingText: resumedTab ? 'Going on with this application…' : 'Opening the job page…' });
      showReviewPanel(tab.id, review.panel).catch(() => {});
    }
    if (!resumedTab) await interruptible(auto ? waitForTabUsable(tab.id, 45 * 1000) : waitForTabComplete(tab.id, 45 * 1000));
    // A closed job whose link now opens the company's job list (Greenhouse "?error=true", 2026-12-01: the
    // list's Search and Office boxes were taken for a two-question form): closed, given back.
    if (!resumedTab) {
      // Chrome's own error page (the site is down or the link dead, Fujitsu 2026-12-01): ended at once with
      // its reason, not after a 50 s search on a page no panel can show on.
      const errorPage = await pageScript({ target: { tabId: tab.id, frameIds: [0] }, func: () => true })
        .then(() => false, (error) => /error page/i.test(String(error?.message || error)));
      if (errorPage) throw new ApplyStop('The job page does not load (Chrome shows its error page: the site is down or the link is dead). Open the link yourself to check it.');
      const gone = redirectedToJobList(recipe.formUrl, (await getTab(tab.id))?.url || '');
      if (gone) throw new ApplyStop(`The job is closed on the site (${gone}).`);
      // A job link that goes straight to a Google, Microsoft or LinkedIn sign-in (a company's own login,
      // Darwinbox → Google, 2026-12-01): never typed into (the Manager's rule: never Google or LinkedIn).
      const sso = ssoSignInPage((await getTab(tab.id))?.url || '');
      if (sso) throw new ApplyStop(`The job link opens a ${sso} sign-in (the company's own login), not an application form. QTS never signs in there: open the job and apply by hand.`, { skip: false, keepTab: true });
      // Greenhouse's embedded form opened on its own (a company page's gh_jid) fails its upload ("reading
      // 'uploadFile'", 2026-12-01, Fundraise Up): the same job's own Greenhouse page is used instead, and the
      // embedded one again when that page shows no form (a company without a public board).
      const embedded = (await getTab(tab.id))?.url || '';
      const hosted = greenhouseHostedForm(embedded);
      if (hosted) {
        await chrome.tabs.update(tab.id, { url: hosted });
        await interruptible(waitForTabUsable(tab.id, 45 * 1000, { from: embedded }));
        // (Sent back to the company's own page, where the form is in a frame QTS cannot read: no board.)
        const landed = (await getTab(tab.id))?.url || '';
        const stayed = (() => { try { return /(^|\.)greenhouse\.io$/.test(new URL(landed).hostname); } catch { return false; } })();
        if (!stayed || !(await interruptible(directFormShows(tab.id, 8000)))) {
          await chrome.tabs.update(tab.id, { url: embedded });
          await interruptible(waitForTabUsable(tab.id, 45 * 1000, { from: hosted }));
        }
      }
    }
    if (auto && !resumedTab) {
      review.panel = reviewState('working', { step: currentStep, workingText: 'Finding the application form…' });
      await showReviewPanel(tab.id, review.panel).catch(() => {});
    }
    // A form address worked out from the job link (Workable, Workday…, or learned on this site): when it
    // shows no form, sign-in or Apply button, the job page itself is opened and the way found there.
    if (!resumedTab && recipe.direct && recipe.jobUrl && recipe.jobUrl !== recipe.formUrl) {
      const works = await interruptible(directFormShows(tab.id, recipe.workday ? 15000 : 8000));
      diag('apply-direct-form', { site: recipe.site, learned: Boolean(recipe.learned), worked: works });
      if (!works) {
        const from = (await getTab(tab.id))?.url || '';
        await chrome.tabs.update(tab.id, { url: recipe.jobUrl });
        await interruptible(waitForTabUsable(tab.id, 45 * 1000, { from }));
        if (recipe.learned) await forgetFormRoute(recipe.jobUrl);
      }
    }
    if (application.apiFlow && !resumedTab) {
      const site = await confirmSiteAccount(1);
      if (site.decision) return await finishBeforeSubmit(site.decision);
    }
    if (recipe.findStart && !resumedTab) {
      const decision = await navigateToApplication(1);
      if (decision) return await finishBeforeSubmit(decision);
      // Auto Apply: the form was reached at the job's own address plus a fixed ending ("/apply"): the
      // next job on this site opens that address directly.
      if (auto && !recipe.direct) rememberFormRoute(application.job.url, (await getTab(tab.id))?.url || '').catch(() => {});
    }

    let step = resume && resumedTab ? resume.step || 1 : 1;
    let fillAgain = false;
    // Auto Apply: the Manager clicked Ask AI; the step's empty boxes go to the AI on the next fill.
    let askAi = false;
    // ChatGPT and AI APIs (2026-11-29, the Manager's choice): the steps whose empty boxes already went to
    // the AI by themselves right after the fill (once per step; Ask AI asks again whenever clicked).
    const autoAskedSteps = new Set();
    // The automatic AI requests made on each step (2026-11-29): the one sent beside the fill, or after it,
    // and at most ONE more, short, for questions that appeared later. The Manager's Ask AI is not counted.
    const autoAiRounds = new Map();
    const AUTO_AI_ROUNDS_PER_STEP = 2;
    // The extra round's questions (their box ids), for the next fill only; null: every empty AI question.
    let autoAskOnly = null;
    // A form showing a password box (a sign-up joined to the application) gets no automatic AI request.
    // (Not on an application that also creates the account, its own questions beside the password:
    // SuccessFactors' 24 questions with "Create a password", 2026-12-01; pageGate counts them.)
    const passwordShown = () => inForm(tab.id, () => [...document.querySelectorAll('input[type="password"]')]
      .some((box) => box.autocomplete !== 'one-time-code' && box.getClientRects().length > 0)
      && globalThis.__qtsApplyForm.pageGate()?.kind === 'login').catch(() => true);
    // A "new only" pass (2026-11-29): boxes never met before and empty now, for questions that appeared
    // after a step's fill and for a step met again. At most 3 such passes per step for new questions.
    let newOnlyPass = false;
    let skipFillOnce = false;
    const newPassesByStep = new Map();
    // Steps filled again by themselves after the site lost QTS's answers (once each, 2026-12-07).
    const lostRefilled = new Set();
    // A restart while the last step waited for the Manager: the page may already be past the form
    // (the Manager clicked Submit). Then nothing is filled or given back; the Manager says what happened.
    let checkResumedPage = Boolean(resume && resumedTab) && ['final', 'needs_you'].includes(resume.phase);
    // Auto Apply: the Manager went back (or on again) to a step QTS has filled: it is checked again,
    // never filled again (what the Manager changed there stays).
    let revisitStep = false;
    for (;;) {
      if (submitRequest) throw new ApplyStop('Submitted by the Manager.', { skip: false, keepTab: false });
      if (!(await isApplyOn())) throw new ApplyStop('Apply was cancelled.', { skip: false, keepTab: false });
      if (lostClaim) throw new ApplyStop('This Chrome lost the application to another one.', { skip: false, keepTab: false });
      // Auto Apply with APIs: the form may be on another site than the job page, and a sign-in may have
      // just happened. Checked before anything is filled.
      const quickAsk = auto && askAi && application.apiFlow && application.lastFill?.step === step
        && application.lastFill?.tabId === tab.id && application.lastFill?.url === ((await getTab(tab.id))?.url || '');
      if (application.apiFlow && !quickAsk) {
        const site = await confirmSiteAccount(step);
        if (site.decision) return await finishBeforeSubmit(site.decision);
        if (site.reloaded && recipe.findStart) {
          const decision = await navigateToApplication(step);
          if (decision) return await finishBeforeSubmit(decision);
        }
      }
      const currentPage = quickAsk ? null : await inForm(tab.id, () => globalThis.__qtsApplyForm.classifyPage()).catch(() => null);
      if (['email_first_application', 'authentication_required', 'registration_required',
        'verification_required', 'captcha_required'].includes(currentPage?.type)) {
        const decision = await navigateToApplication(step);
        if (decision) return await finishBeforeSubmit(decision);
        continue;
      }
      if (application.apiFlow && !application.destinationConfirmed) {
        const decision = await confirmDestination(step);
        if (decision) return await finishBeforeSubmit(decision);
      }
      application.formTabId = tab.id;
      // Apply / Auto Apply with ChatGPT: its chat opens now, so Ask AI does not wait for it to load.
      if (auto) prepareChatGptInAdvance(application).catch(() => {});
      currentStep = step;
      await report('review', { review: false, appliedAnswers: keptAnswers() });
      // Alt+F after an Alt+S stop while finding the form: that press fills this form too.
      const keyPressed = fillWhenFound;
      fillWhenFound = false;
      if (auto) {
        review.signals ||= {};
        if (review.signalsStep !== step && !askAi) review.signals.ai = 'idle';
        review.signalsStep = step;
        // (Ask AI: A spins first, then F while its answers go in.)
        // (Waiting for Alt+F: F stays dim until the Manager presses it.)
        const waitsForKey = application.apiFlow && application.fillOnKey && !fillAgain && !askAi && !revisitStep && !checkResumedPage && !keyPressed;
        if (!askAi) review.signals.fill = waitsForKey ? 'idle' : 'busy';
      }
      review.panel = reviewState('working', { step, workingText: fillAgain ? 'Filling again…' : `Filling step ${step}…` });
      await showReviewPanel(tab.id, review.panel).catch(() => {});
      await onProgress({ step, phase: 'filling', ...(auto ? { memory: memory() } : {}) });
      let filled;
      // After a bid that could not be saved (the site's thank-you page): the review comes back, nothing is
      // filled (2026-11-29: a fill there waited 25 s and stopped the run, giving a submitted job back).
      if (skipFillOnce) {
        skipFillOnce = false;
        revisitStep = false;
        filled = { used: {}, unresolved: [], problems: [], provisional: [] };
      }
      // After the Manager clicked the site's Submit (2026-12-09): nothing is filled and no AI asked, on this
      // page or any page after it; the panel waits for Submitted (or Cancel).
      if (auto && application.siteSubmitClicked && !filled) {
        revisitStep = false;
        checkResumedPage = false;
        askAi = false;
        filled = { used: {}, unresolved: [], provisional: [], problems: [{ fieldId: null,
          message: SITE_SUBMIT_NOTICE }] };
      }
      if (revisitStep) {
        revisitStep = false;
        // A step met again (the Manager's Back or Next to a step seen before): only its boxes never met
        // and empty now are filled (2026-11-29; was: nothing at all, so a step first read half-drawn kept
        // its missing questions empty). What was filled, typed, chosen or cleared stays as it is.
        newOnlyPass = true;
      }
      if (checkResumedPage && !filled) {
        checkResumedPage = false;
        const shown = await inForm(tab.id, () => globalThis.__qtsApplyForm.scanForm()).catch(() => []);
        if (!(shown || []).some((field) => !field.hidden && !field.disabled)) {
          filled = { used: {}, unresolved: [], pageGone: true, problems: [{ fieldId: null,
            message: `QTS restarted, and this page no longer shows the form. If you clicked the site's Submit, click "${auto ? 'Submitted' : 'I submitted it'}". If not, go back to the form and click Fill again.` }] };
        } else {
          // The step was waiting for the Manager: nothing is filled again (what the Manager changed
          // stays); the review comes back with what is still empty.
          const empty = await inForm(tab.id, () => globalThis.__qtsApplyForm.emptyRequired()).catch(() => []);
          filled = { used: {}, unresolved: [], problems: (empty || []).map((entry) => ({ message: `Still empty: "${entry.label}".`, fieldId: entry.id })) };
        }
      }
      // Auto Apply asks the AI only when the Manager clicks Ask AI, and then only about the boxes
      // still empty on this step (optional ones too); every other fill uses no AI.
      const aiNow = askAi && application.autoAi !== false && !application.siteSubmitClicked;
      // Auto Apply: not filled until the Manager presses Alt+F (or Fill again); Alt+A asks the AI.
      // No hint box for it in the panel (the Manager asked for none).
      if (auto && application.apiFlow && application.fillOnKey && !filled && !fillAgain && !aiNow && !keyPressed) {
        filled = { used: {}, unresolved: [], problems: [], provisional: [], waitingForKey: true };
      }
      askAi = false;
      // Auto Apply: this step's own stop for the AI, so a move stops Ask AI in the old tab only.
      if (auto && aiAbortController && typeof AbortSignal.any === 'function') {
        review.stepAbort = new AbortController();
        application.aiAbortSignal = AbortSignal.any([aiAbortController.signal, review.stepAbort.signal]);
      }
      const MOVED = { moved: true };
      const movedAway = auto ? new Promise((resolve) => { review.onMoveSignal = () => resolve(MOVED); }) : null;
      // Alt+S: the fill (and its AI request) stops at once; what is filled stays.
      const STOPPED = { stopped: true };
      stopFillRequested = false;
      const stoppedByManager = auto ? new Promise((resolve) => { review.onFillStop = () => resolve(STOPPED); }) : null;
      if (auto && (review.moveRequested || review.orphaned)) review.onMoveSignal();
      // The AI beside the fill (2026-11-29, the Manager's choice): the step's first fill sends the questions
      // only the AI answers right after reading the step, and fills them when it replies, instead of one
      // request after the whole fill. The same cases as that request: the AI on, the step not asked yet,
      // no password box on the form; never Fill again or a "new only" pass.
      const aiParallel = auto && application.apiFlow === true && !filled && !aiNow && application.autoAi !== false
        && !fillAgain && !newOnlyPass && !autoAskedSteps.has(step) && !(autoAiRounds.get(step) || 0) && !(await passwordShown());
      const askOnly = aiNow ? autoAskOnly : null;
      autoAskOnly = null;
      // The step's page before its first fill (kept for the step's later passes too).
      if (auto && application.apiFlow && !filled && !stepStartShapes.has(step)) {
        const before = await shapeNow(tab.id);
        if (before) stepStartShapes.set(step, before);
      }
      try {
        const filling = filled ? null : application.apiFlow ? interruptible(self.__qtsAutoApplyApi.fillPage(tab.id, application, keepAlive, step, {
          noAi: !aiNow,
          ...(aiParallel ? { aiParallel: true } : {}),
          ...(askOnly ? { askOnly } : {}),
          onlyEmpty: aiNow,
          quick: aiNow && quickAsk,
          // Only the Manager's own Fill again touches questions already reviewed.
          again: fillAgain && !aiNow,
          newOnly: newOnlyPass && !aiNow && !fillAgain,
          stop: async () => lostClaim || submitRequest != null || application.siteSubmitClicked === true || review.moveRequested === true || review.orphaned === true || stopFillRequested || !(await isApplyOn()),
          onPhase: async (workingText) => {
            review.panel = reviewState('working', { step, workingText });
            await showReviewPanel(tab.id, review.panel).catch(() => {});
          },
        })) : interruptible(fillFormPage(tab.id, application, keepAlive, step, auto
          ? { sources: ASSIST_SOURCES, noAi: !aiNow, onlyEmpty: aiNow, listUnresolved: true, stop: async () => lostClaim || submitRequest != null || application.siteSubmitClicked === true || review.moveRequested === true || review.orphaned === true || stopFillRequested || !(await isApplyOn()) }
          : undefined));
        filling?.catch(() => {});
        if (filling) filled = movedAway ? await Promise.race([filling, movedAway, stoppedByManager]) : await filling;
      } catch (error) {
        // The application moved (or its tab closed with a next step on the way) while QTS filled: it goes on there.
        if (auto && (review.moveRequested || review.orphaned) && !(await stoppedForGood())) filled = MOVED;
        else if (auto && stopFillRequested && !(await stoppedForGood())) filled = STOPPED;
        // (An account or code page met while filling goes back to the finding too, 2026-11-29.)
        else if (!(error instanceof ApplyStop) || !['email_first_application', 'authentication_required', 'registration_required', 'verification_required'].includes(error.pageType)) throw error;
        if (filled !== MOVED) {
          // (The page this step started on was an account page: taken again once the form shows.)
          stepStartShapes.delete(step);
          const decision = await navigateToApplication(step);
          if (decision) return await finishBeforeSubmit(decision);
          continue;
        }
      }
      if (auto) review.onMoveSignal = null;
      if (auto) review.onFillStop = null;
      newOnlyPass = false;
      if (filled === STOPPED) {
        stopFillRequested = false;
        if (review.signals) {
          review.signals.fill = 'idle';
          if (review.signals.ai === 'busy') review.signals.ai = 'idle';
        }
        // (Said in the panel's notice: the checklist keeps the step's questions as they are.)
        notice = 'You stopped the filling (Alt+S). What is already filled stays; Fill again (or Alt+A) goes on.';
        filled = { used: {}, unresolved: [], provisional: [], problems: [], canAskAgain: true, stoppedByManager: true };
      }
      if (filled === MOVED) {
        // (Another tab now: the step's starting page is taken again there.)
        stepStartShapes.delete(step);
        const ended = await goOnInMovedTab();
        if (ended) {
          if (ended.action === 'submitted') {
            const saved = await finishSubmitted(ended);
            if (saved.ok) return;
            notice = `Not saved: ${saved.message}`;
          } else return await finishBeforeSubmit(ended.action);
        }
        const shape = await shapeNow(tab.id);
        const known = shape && [...stepShapes].find(([, seen]) => sameStep(seen, shape));
        if (known) { step = known[0]; revisitStep = true; } else if (stepShapes.has(step)) step = Math.max(step, ...stepShapes.keys()) + 1;
        continue;
      }
      // The Manager clicked Next while QTS still worked on this step (2026-12-01): the page shown now is the
      // next step (or one met before), filled as such at once; or the site's confirmation, saved as the bid.
      const startShape = stepStartShapes.get(step);
      if (auto && application.apiFlow && startShape && !filled.pageGone && !filled.stoppedByManager) {
        const nowShape = await shapeNow(tab.id);
        if (nowShape && movedOn(startShape, nowShape)) {
          diag('moved-during-fill', { step });
          const done = await inForm(tab.id, (title) => globalThis.__qtsApplyForm.submittedPage?.(title) || null, [application.job?.title || '']).catch(() => null);
          if (done?.confirmed) {
            const saved = await finishSubmitted({ action: 'submitted', detected: done.evidence });
            if (saved.ok) return;
            notice = `Not saved: ${saved.message}`;
          } else {
            if (filled.askedInParallel) autoAiRounds.set(step, (autoAiRounds.get(step) || 0) + 1);
            stepShapes.set(step, startShape);
            const known = [...stepShapes].find(([seenStep, seen]) => seenStep !== step && sameStep(seen, nowShape));
            if (known) {
              step = known[0];
              revisitStep = true;
            } else {
              step = Math.max(step, ...stepShapes.keys()) + 1;
              if (step > AUTO_APPLY_MAX_STEPS) throw new ApplyStop(`The form has more than ${AUTO_APPLY_MAX_STEPS} steps; QTS stopped here. Finish it by hand.`, { skip: false, keepTab: true });
            }
            continue;
          }
        }
      }
      // The AI was asked beside this fill (2026-11-29): the step's first automatic request.
      if (filled.askedInParallel) autoAiRounds.set(step, (autoAiRounds.get(step) || 0) + 1);
      // (Another step's answer to a question with the same words is kept beside it, 2026-11-29: step 1's
      // "Phone" and a later step's reference "Phone" overwrote each other in the bid.)
      for (const [question, answer] of Object.entries(filled.used || {})) {
        const earlier = answersUsed[question];
        const otherStep = earlier && earlier.step != null && answer?.step != null && earlier.step !== answer.step && earlier.fieldId !== answer.fieldId;
        answersUsed[otherStep ? `${question} (step ${answer.step})` : question] = answer;
      }
      // The site's "required" mark already under a box QTS just filled (Kake, 2026-12-06: "Field is required"
      // under Full Name, Email and LinkedIn right after the fill): the site lost that answer, so it is set again
      // at once with real input (each box once per step), not only after the Manager's Submit.
      if (auto && application.apiFlow && !filled.stoppedByManager && !filled.pageGone) {
        application.healedBoxes ||= new Set();
        const filledHere = Object.values(filled.used || {}).filter((answer) => answer?.step === step && answer.fieldId && !answer.file);
        await healLostAnswers(tab.id, step, filledHere, application.healedBoxes).catch(() => null);
      }
      // F green: the step is filled; this page and step are known for a quick Ask AI.
      if (auto && review.signals && !filled.stoppedByManager && !filled.waitingForKey) review.signals.fill = 'done';
      if (auto && !filled.waitingForKey) application.lastFill = { step, tabId: tab.id, url: (await getTab(tab.id))?.url || '' };
      if (filled.notice) notice = filled.notice;
      // Auto Apply with APIs: questions filled while this step was open are QTS's, not the Manager's changes.
      if (application.apiFlow && checkBaselines.has(step)) {
        const baseline = checkBaselines.get(step);
        const known = new Set(baseline.map((entry) => entry.id));
        const now = await inForm(tab.id, () => globalThis.__qtsApplyForm.currentAnswers()).catch(() => []);
        checkBaselines.set(step, [...baseline, ...(now || []).filter((entry) => !known.has(entry.id))]);
      }
      for (const [label, answer] of Object.entries(filled.used)) {
        if (!answer.file && !application.apiFlow) application.answerCache.set(label, answer);
      }
      for (const entry of filled.unresolved || []) unresolved.set(unresolvedKey(entry), { ...entry, step });
      // (By box: an answered question clears its own entry, never another one with the same words.)
      for (const answer of Object.values(filled.used || {})) {
        if (answer?.fieldId) unresolved.delete(answer.fieldId);
      }
      for (const label of Object.keys(filled.used || {})) unresolved.delete(`label:${label}`);
      // A new provisional answer (or a changed one, after Fill again) waits for the Manager again.
      for (const entry of filled.provisional || []) {
        if (provisional.get(entry.label)?.value !== entry.value) provisional.set(entry.label, { ...entry, step, accepted: false });
      }
      // Auto Apply: every question of this step in the checklist, as the filling saw it.
      if (checklist) checklist.addStep(step, filled, answersUsed, provisional);
      let buttons = await inFormOnceMore(tab.id, () => globalThis.__qtsApplyForm.buttons());
      // Sites keep Submit disabled while an upload finishes; give it a moment before judging.
      // (2026-11-29: only while the page shows an upload still busy, at most 15 s as before. A Submit that
      // stays disabled because a required question is still empty is no upload: the review comes at once,
      // with that question listed; was up to 15 s of waiting on every such step.)
      for (let waited = 0; waited < 15000 && !buttons?.submit && buttons?.submitDisabled; waited += 500) {
        const look = await inForm(tab.id, () => {
          const api = globalThis.__qtsApplyForm;
          let empty = 0;
          try { empty = api.emptyRequired().length; } catch { /* Read as none. */ }
          return { busy: Boolean(api.pageUploadBusy?.()), empty };
        }).catch(() => null);
        if (!look?.busy || look.empty) break;
        await sleep(500);
        buttons = await inFormOnceMore(tab.id, () => globalThis.__qtsApplyForm.buttons());
      }
      const final = filled.pageGone || Boolean(buttons?.submit) || !buttons?.next;
      const problems = [...filled.problems];
      const blockers = await inForm(tab.id, () => globalThis.__qtsApplyForm.detectBlockers()).catch(() => []);
      if (blockers?.includes('captcha')) problems.unshift({ message: 'Solve the CAPTCHA on this page.', fieldId: null });
      if (final && !buttons?.submit && !filled.pageGone) {
        problems.push({ message: buttons?.submitDisabled
          ? 'The Submit button stays disabled: a requirement may not be met, or an answer was not accepted.'
          : 'No single Submit or Next button was found: finish the form by hand.', fieldId: null });
      }

      // Test mode (Claude's own checks): every step is filled and Next clicked; it stops before Submit.
      if (dryRun) {
        if (!final) {
          // (As soon as the page moves on, 2026-11-29: clickNextAndWait.)
          await clickNextAndWait(tab.id);
          step += 1;
          if (step > APPLY_MAX_FORM_PAGES) throw new ApplyStop('Test mode: too many steps.', { skip: false, dryRun: true });
          continue;
        }
        throw new ApplyStop(`Test mode: everything is filled; stopped before Submit.${problems.length ? ` Needs: ${problems.map((entry) => entry.message).join(' ')}` : ''}`, { skip: false, dryRun: true });
      }

      // The step's settings as they are now (Super Admin may have changed them).
      await keepAlive().catch(() => {});

      // Review before Submit only (Super Admin's per-Manager mode): the steps before the last go on by
      // themselves while nothing needs the Manager; the last step waits for one review of everything.
      // (Auto Apply waits for the Manager on every step: its own Next.)
      await onProgress({ step, phase: final ? 'final' : problems.length || auto ? 'needs_you' : 'next', problems: problems.length, unresolved: unresolvedList().length, aiCalls: application.aiCalls || 0, aiTimings: application.aiTimings || [], memory: memory() });
      // (Auto Apply never clicks Next: every step waits for the Manager's own click, below. Except on
      // the sites the Manager named, 2026-11-22: Dropbox's application, whose steps ("Save & Continue")
      // go on by themselves once a step is filled with nothing left for the Manager. Never its Submit.)
      if (auto && !final && !problems.length && !filled.stoppedByManager && !filled.waitingForKey
        && AUTO_NEXT_SITES.test(self.__qtsSiteSessions.hostOf((await getTab(tab.id))?.url || '') || '')) {
        // (As soon as the page moves on, 2026-11-29: clickNextAndWait.)
        await interruptible(clickNextAndWait(tab.id));
        step += 1;
        continue;
      }
      if (!auto && reviewBeforeSubmit() && !submitsItself() && !final && !problems.length) {
        await interruptible(clickNextAndWait(tab.id));
        step += 1;
        continue;
      }

      // Automatic Submit (Super Admin's option): no stops while nothing needs the Manager.
      if (submitsItself() && !problems.length) {
        if (!final) {
          await clickNextAndWait(tab.id);
          step += 1;
          continue;
        }
        const current = await inForm(tab.id, () => globalThis.__qtsApplyForm.currentAnswers()).catch(() => []);
        const marked = await report('submitted', { appliedAnswers: submittedAnswers(answersUsed, current), learned: learnedAnswers(answersUsed, current) });
        if (!marked.success) throw new ApplyStop(marked.message || 'QTS did not record the Submit.', { skip: false, keepTab: false });
        submitted = true;
        await inForm(tab.id, () => globalThis.__qtsApplyForm.clickButton('submit'));
        await waitForConfirmation(review, reviewState, answersUsed, current, report, () => tab?.id);
        return;
      }

      // ChatGPT mode (Apply, and Auto Apply under Super Admin's ChatGPT choice; 2026-11-29, the Manager's
      // choice): the boxes this fill left empty, optional ones too, go to ChatGPT at once, without waiting
      // for Ask AI; its answers are filled as they arrive (only empty boxes: what is filled stays). Once per
      // step; then the review waits for the Manager as before.
      // AI APIs too (2026-11-29, the Manager's choice): Groq / Gemini are asked the same way, by themselves.
      // Never on a sign-in or create-account page (those never reach the fill), nor on a form that shows a
      // password box (a sign-up joined to the application): there the Manager presses Ask AI if wanted.
      // (2026-11-29) At most AUTO_AI_ROUNDS_PER_STEP automatic requests per step. After the request sent
      // beside the fill, this one is the short extra round: only the questions that were not asked yet
      // (they appeared later), never again the ones the AI already had.
      const autoRounds = autoAiRounds.get(step) || 0;
      // The questions left for the AI, from the step record (2026-11-29): the boxes this fill met that are
      // still empty and were left as "not asked yet", by their box as it is now (a redrawn box's new id).
      const forAiNow = Array.isArray(filled.recordEntries) && self.__qtsStepRecords
        ? self.__qtsStepRecords.aiQuestions({ questions: filled.recordEntries })
        : (filled.unresolved || []).filter((entry) => /^(not asked yet|appeared after the AI was asked)/.test(entry.reason || ''));
      // Only questions that appeared after the AI's answers were filled (2026-12-06, Acronis: "Work Eligibility"
      // came with the AI's location): the step's short extra round asks them alone, right after that pass.
      const appearedLater = forAiNow.length > 0 && forAiNow.every((entry) => /^appeared after the AI was asked/.test(entry.reason || ''));
      if (auto && application.apiFlow === true && application.autoAi !== false && (!aiNow || appearedLater)
        // (A chain of them, Acronis: location → Work Eligibility → country: up to two such rounds more.)
        && !filled.waitingForKey && !filled.pageGone && (!autoAskedSteps.has(step) || appearedLater) && autoRounds < AUTO_AI_ROUNDS_PER_STEP + (appearedLater ? 2 : 0)
        // (Only when the fill left questions for the AI: not when the empty ones are the Manager's, a
        // diversity question without a profile answer, or a newsletter box.)
        && forAiNow.length
        && !(await passwordShown())) {
        autoAskedSteps.add(step);
        autoAiRounds.set(step, autoRounds + 1);
        const forAi = forAiNow;
        autoAskOnly = autoRounds > 0 || appearedLater ? forAi.map((entry) => entry.id).filter(Boolean) : null;
        diag('auto-ask', { attempt: String(application.attemptId).slice(0, 8), step, questions: forAi.length, optional: forAi.filter((entry) => !entry.required).length, extra: autoRounds > 0 });
        checkBaselines.delete(step);
        askAi = true;
        continue;
      }
      await report('review', { review: true, appliedAnswers: keptAnswers() });
      const problemFieldIds = problems.map((entry) => entry.fieldId).filter(Boolean);
      // Auto Apply: the step's checklist checked on the page itself before the Manager sees it.
      await recheckPage(tab.id, step);
      if (auto && !checkBaselines.has(step)) {
        const baseline = await inFormOnceMore(tab.id, () => globalThis.__qtsApplyForm.currentAnswers(), [], []);
        checkBaselines.set(step, baseline || []);
      }
      // Auto Apply: this step's shape is kept (for the Manager's Back and Next), and the page is
      // watched for the Manager's own Next while the review waits.
      let stopWatch = () => {};
      if (auto) {
        let shape = await shapeNow(tab.id);
        for (let tries = 1; !shape && tries < 3; tries += 1) {
          await sleep(300);
          shape = await shapeNow(tab.id);
        }
        if (shape) stepShapes.set(step, shape);
        await onProgress({ step, phase: final ? 'final' : 'needs_you', quiet: true, memory: memory() });
        // (Always started, 2026-11-30: without a shape it takes the first look that works.)
        stopWatch = watchManagerNavigation(tab.id, shape);
      }
      let decision;
      try {
      for (;;) {
        // (With the step records' own counts, 2026-11-29.)
        const listed = checklist?.summary(step, application.stepRecords instanceof Map ? application.stepRecords : null);
        const needing = listed ? listed.needsYou : problems.length;
        const required = auto ? await requiredRows(tab.id) : [];
        decision = await askManager(
          review,
          reviewState('review', {
            step, final, problems, problemFieldIds, reviewAll: reviewBeforeSubmit(), notice, savedChanges,
            ...(auto ? { requiredRows: required } : {}),
            canAskAgain: (!auto || application.autoAi !== false) && filled.canAskAgain, aiOn: auto && application.autoAi !== false,
            ...(listed ? { checklist: listed } : {}),
          }),
          // One "Ready for review" per application, at its first stop; problems always alert.
          needing ? 'problem' : review.notified ? null : 'review',
          needing ? `${needing} thing${needing === 1 ? '' : 's'} need${needing === 1 ? 's' : ''} you.` : 'Check the answers, then Continue or Submit.',
        );
        // Auto Apply: new questions on this step after 3 "new only" passes are only checked (listed for
        // the Manager), never filled in a loop.
        if (auto && decision.action === 'new_questions' && (newPassesByStep.get(step) || 0) >= 3) decision = { action: 'recheck' };
        // Auto Apply: the Manager accepts a provisional AI answer as it is; the review stays open.
        if (auto && decision.action === 'accept_provisional') {
          const entry = provisional.get(decision.label);
          if (entry) entry.accepted = true;
          // (By its box too, 2026-11-29: the checklist keeps questions by box.)
          if (entry) checklist?.accept(entry.step, entry.label, entry.id);
          await onProgress({ step, phase: final ? 'final' : 'needs_you', quiet: true, memory: memory() });
          continue;
        }
        // Auto Apply: the Manager clicked the site's Next: the step as it was at that moment (read by
        // the panel before the page changed) is what the checklist keeps for it.
        if (auto && decision.action === 'step_leaving') {
          if (decision.look) checklist?.recheck(step, decision.look, provisional, application.stepRecords instanceof Map ? application.stepRecords.get(step) : null);
          await onProgress({ step, phase: final ? 'final' : 'needs_you', quiet: true, memory: memory() });
          continue;
        }
        // Auto Apply: "Check again" reads the page again (nothing filled) after the Manager's changes.
        if (auto && decision.action === 'recheck') {
          if (decision.manualCheck && !application.apiFlow) {
            try {
              const current = decision.answers || await inFormOnceMore(tab.id, () => globalThis.__qtsApplyForm.currentAnswers(), [], []);
              const items = self.__qtsApplyAnswers.changedCorrections(checkBaselines.get(step), current);
              if (items.length) {
                const result = await workerApiRequest('POST', '/api/extension/apply/check-answers', { attemptId: application.attemptId, items });
                if (!result.success) throw new Error(result.message || 'Could not save corrections. Click Check to retry.');
                if (!application.apiFlow) application.savedAnswers = result.savedAnswers || application.savedAnswers;
                const baseline = new Map((checkBaselines.get(step) || []).map((entry) => [entry.id, entry]));
                let saved = 0;
                for (const [index, item] of items.entries()) {
                  const outcome = result.results?.[index];
                  if (!outcome?.ok) continue;
                  saved += 1;
                  baseline.set(item.fieldId, current.find((entry) => entry.id === item.fieldId));
                  savedChanges = [...savedChanges.filter((entry) => entry.id !== outcome.id), outcome];
                  if (outcome.profileField) {
                    const key = outcome.profileField === 'candidateEmail' ? 'email' : outcome.profileField;
                    application.candidate[key] = outcome.answer;
                  }
                }
                checkBaselines.set(step, [...baseline.values()]);
                const failed = (result.results || []).filter((entry) => !entry.ok);
                notice = `${saved} change${saved === 1 ? '' : 's'} saved. ${failed.length ? `Not saved: ${failed.map((entry) => entry.reason).join('; ')}. Click Check to retry.` : 'Available for future matching autofill; no approval needed.'}`;
              } else notice = 'No changed or newly answered fields to save.';
            } catch (error) {
              const message = String(error instanceof Error ? error.message : error).trim();
              const retry = /click Check to retry/i.test(message) ? '' : '. Click Check to retry.';
              notice = `Not saved: ${message.replace(/[.\s]+$/, '')}${retry}`;
            }
          }
          // The site's "required" marks under boxes QTS filled (seen after the Manager's Submit / Next): those
          // answers were lost by the site; each is set again once with real input, and the site remembered.
          if (application.apiFlow && !decision.manualCheck) {
            application.healedBoxes ||= new Set();
            const filledHere = Object.values(answersUsed).filter((answer) => answer?.step === step && answer.fieldId && !answer.file);
            const fixed = await healLostAnswers(tab.id, step, filledHere, application.healedBoxes).catch(() => ({ healed: [], failed: [] }));
            if (fixed.healed.length) {
              const names = fixed.healed.slice(0, 3).map((label) => `"${label}"`).join(', ');
              notice = `QTS set ${fixed.healed.length} answer${fixed.healed.length === 1 ? '' : 's'} again that the site had lost (${names}${fixed.healed.length > 3 ? ', …' : ''}). Click Submit / Next again.`;
            }
            if (fixed.failed.length) {
              notice = `${notice ? `${notice} ` : ''}Set by hand: ${fixed.failed.slice(0, 3).map((label) => `"${label}"`).join(', ')} (the site still says required).`;
            }
          }
          // Review-time changes only update the checklist; another fill requires Alt+F.
          await recheckPage(tab.id, step);
          // (2026-12-07, Softgarden: ~3 s after the fill the site drew its form anew under another address and every
          // answer was gone; the watcher's recheck found them lost.) Three or more of QTS's answers on this step gone,
          // not by the Manager: filled again by itself, once per step (Ask AI for the empty boxes; Fill again with
          // the AI off).
          if (auto && application.apiFlow && !decision.manualCheck && !lostRefilled.has(step)) {
            const lost = (checklist?.summary(step)?.items || []).filter((item) => item.step === step && item.category === 'failed'
              && /no longer shows the answer QTS filled/.test(item.issue || '')).length;
            if (lost >= 3) {
              lostRefilled.add(step);
              diag('answers-lost-refill', { step, lost });
              decision = { action: application.autoAi !== false ? 'ask_ai' : 'fill_again' };
              break;
            }
          }
          await onProgress({ step, phase: final ? 'final' : 'needs_you', quiet: true, memory: memory() });
          continue;
        }
        if (auto && decision.action === 'reuse_answer') {
          try {
            const result = await workerApiRequest('POST', '/api/extension/apply/check-answers', { attemptId: application.attemptId, items: [], reuseAnswerId: decision.answerId });
            if (!result.success) throw new Error(result.message);
            if (!application.apiFlow) application.savedAnswers = result.savedAnswers || application.savedAnswers;
            savedChanges = savedChanges.map((entry) => entry.id === decision.answerId ? { ...entry, scope: 'manager', canReuse: false } : entry);
            notice = 'Saved to your reusable answers. No approval needed.';
          } catch (error) { notice = `Not saved: ${error.message || error}`; }
          await onProgress({ step, phase: final ? 'final' : 'needs_you', quiet: true, memory: memory() });
          continue;
        }
        break;
      }
      } finally {
        stopWatch();
      }
      notice = null;
      fillAgain = false;
      // Auto Apply: the application went on in a new tab (the Manager's or QTS's click opened it). A
      // page that is not the form yet is led on to it; a step QTS has seen is checked again, never
      // refilled; a new one is filled.
      if (auto && decision.action === 'tab_moved') {
        const ended = await goOnInMovedTab();
        if (ended) {
          if (ended.action === 'submitted') {
            const saved = await finishSubmitted(ended);
            if (saved.ok) return;
            notice = `Not saved: ${saved.message}`;
            revisitStep = true;
            skipFillOnce = true;
            continue;
          }
          return await finishBeforeSubmit(ended.action);
        }
        const shape = await shapeNow(tab.id);
        const known = shape && [...stepShapes].find(([, seen]) => sameStep(seen, shape));
        if (known) {
          step = known[0];
          revisitStep = true;
        } else if (stepShapes.has(step)) {
          step = Math.max(step, ...stepShapes.keys()) + 1;
          if (step > AUTO_APPLY_MAX_STEPS) throw new ApplyStop(`The form has more than ${AUTO_APPLY_MAX_STEPS} steps; QTS stopped here. Finish it by hand.`, { skip: false, keepTab: true });
        }
        continue;
      }
      // Auto Apply with APIs never presses the site's Next: the Manager moves the form on.
      if (application.apiFlow && decision.action === 'continue') {
        revisitStep = true;
        continue;
      }
      // Auto Apply: questions appeared on this step after its fill (2026-11-29): a "new only" pass fills
      // them (boxes never met and empty now); the AI may be asked by itself again for what is left.
      if (auto && decision.action === 'new_questions') {
        newPassesByStep.set(step, (newPassesByStep.get(step) || 0) + 1);
        newOnlyPass = true;
        autoAskedSteps.delete(step);
        diag('new-questions', { step, labels: (decision.labels || []).slice(0, 5).map((label) => String(label).slice(0, 60)) });
        continue;
      }
      // Auto Apply: the Manager's own Next (or Back) took the page to another step. A step QTS has
      // seen is checked again, never refilled; a new one is filled. The count moves only now.
      if (auto && decision.action === 'page_changed') {
        const known = [...stepShapes].find(([seenStep, shape]) => seenStep !== step && sameStep(shape, decision.shape));
        if (known) {
          step = known[0];
          revisitStep = true;
        } else {
          step = Math.max(step, ...stepShapes.keys()) + 1;
          if (step > AUTO_APPLY_MAX_STEPS) throw new ApplyStop(`The form has more than ${AUTO_APPLY_MAX_STEPS} steps; QTS stopped here. Finish it by hand.`, { skip: false, keepTab: true });
        }
        continue;
      }
      // Auto Apply: the step as the Manager leaves it (their answers count), before the next one.
      if (decision.action === 'continue' || decision.action === 'continue_manual') await recheckPage(tab.id, step);
      if (decision.action === 'continue') {
        noteTabClick(tab.id, 'start');
        // (As soon as the page moves on, 2026-11-29: clickNextAndWait.)
        await interruptible(clickNextAndWait(tab.id));
        step += 1;
        continue;
      }
      if (decision.action === 'continue_manual') {
        await interruptible(sleep(1500));
        step += 1;
        continue;
      }
      // Auto Apply: Ask AI fills the step's empty boxes with new AI answers; what is filled stays.
      if (auto && (decision.action === 'ask_ai' || decision.action === 'ask_again')) {
        checkBaselines.delete(step);
        application.answerCache.clear();
        application.aiRefused?.clear();
        askAi = true;
        continue;
      }
      if (decision.action === 'fill_again' || decision.action === 'ask_again') {
        checkBaselines.delete(step);
        // Fill again reuses the answers (no ChatGPT for known questions); Ask again forgets ChatGPT's failures.
        // Auto Apply with APIs keeps no answers.
        if (decision.action === 'ask_again' || application.apiFlow) {
          application.answerCache.clear();
          application.aiRefused?.clear();
        }
        fillAgain = true;
        continue;
      }
      if (auto && decision.action === 'submitted') {
        const saved = await finishSubmitted(decision);
        if (saved.ok) return;
        // Not saved: the review comes back with why, and Submitted can be clicked again.
        notice = `Not saved: ${saved.message}`;
        revisitStep = true;
        skipFillOnce = true;
        continue;
      }
      if (decision.action === 'submitted') {
        const current = decision.answers || await inForm(tab.id, () => globalThis.__qtsApplyForm.currentAnswers()).catch(() => []);
        const marked = await report('submitted', { appliedAnswers: submittedAnswers(answersUsed, current), learned: application.apiFlow ? [] : learnedAnswers(answersUsed, current) });
        if (!marked.success) throw new ApplyStop(marked.message || 'QTS did not record the Submit.', { skip: false, keepTab: false });
        submitted = true;
        await onProgress({ step, phase: 'submitted', memory: memory() });
        const outcome = await waitForConfirmation(review, reviewState, answersUsed, current, report, () => tab?.id);
        if (outcome === 'back_to_review') {
          submitted = false;
          fillAgain = false;
          continue;
        }
        onProgress({ phase: 'ended', reason: outcome });
        return;
      }
      return await finishBeforeSubmit(decision.action);
    }
  } catch (error) {
    // Auto Apply: the Manager clicked Submitted while QTS was working; that work stopped here.
    if (auto && submitRequest && !submitted) {
      const saved = await finishSubmitted(submitRequest);
      if (saved.ok) return;
      await notifyApply(`${application.job.company}: ${saved.message}`);
    }
    if (submitted && auto) return;
    if (submitted) {
      // After Submit the application waits for the Manager's Yes/No on the Jobs page.
      await notifyApply(`${application.job.company}: answer "Submitted successfully?" on the Jobs page.`);
      return;
    }
    const stop = error instanceof ApplyStop ? error : new ApplyStop(error instanceof Error ? error.message : 'Apply failed.', { skip: false });
    // Auto Apply: the Manager's Remove while QTS worked: the job row is deleted (or the reason shown).
    if (auto && removeRequested) return await finishRemoved();
    if (auto) endReason = stop.message;
    // (2026-12-09, the Manager: "after submit, sometimes the same job opened again") After the Manager clicked
    // the site's Submit, the page that follows (a thank-you page read as "closed", the form gone, an error) used
    // to stop QTS, which gave the job back, so it was claimed and opened again. Now any stop QTS makes by
    // itself after that click saves the bid (as the panel's Submitted); only the Manager's own Cancel, Skip,
    // Later, Give back or Remove gives the job back.
    // (Closing the tab after the site's Submit counts as done too: the Manager saw the thank-you page.)
    if (auto && application.siteSubmitClicked && !submitted && !cancelRequested && !removeRequested) {
      const saved = await finishSubmitted({ action: 'submitted', siteSubmit: stop.message });
      if (saved.ok) return;
      await notifyApply(`${application.job.company}: you clicked the site's Submit, but QTS could not save the bid (${saved.message}). Click Submitted in its tab.`).catch(() => {});
      endReason = `${stop.message} (after the site's Submit; bid not saved: ${saved.message})`;
      await leaveStopped(endReason);
      return;
    }
    // A form not in English (2026-12-05, the Manager's rule): the job is removed as the panel's Remove does (its
    // PDFs deleted when on this PC) and its tabs close. Not removed (no server): stopped as any other stop, with why.
    if (auto && stop.notEnglish) {
      const removed = await removeAutoJob(application.attemptId, application.job.id, application.job.company, stop.message);
      await onProgress({ step: currentStep, phase: 'ended', reason: removed.ok ? stop.message : `Not removed: ${removed.message}`, resumePending: false, memory: memory() });
      if (removed.ok) {
        const others = [...(review.autoChildren?.keys() || []), ...(review.askTabs?.keys() || []), ...(review.closeAfterMove || [])];
        for (const id of others) await chrome.tabs.remove(id).catch(() => {});
        if (tab?.id != null) await chrome.tabs.remove(tab.id).catch(() => {});
        await notifyApply(`${application.job.company}: ${stop.message}`).catch(() => {});
        return;
      }
      stop.message = `${stop.message.replace(/: the job was removed\.$/, '.')} QTS could not remove it: ${removed.message}`;
      endReason = stop.message;
    }
    // Its site stayed busy with another candidate's application here (2026-12-01): the job goes back
    // unchanged and is not set aside, so it is taken again later; its tab (if any) closes.
    if (auto && stop.siteBusy) {
      await onProgress({ step: currentStep, phase: 'ended', reason: stop.message, resumePending: false, memory: memory() });
      await release('drop', stop.message).catch(() => {});
      if (tab?.id != null) await chrome.tabs.remove(tab.id).catch(() => {});
      return;
    }
    // A Submitted QTS could not save: the page stays open, so the Manager can save it on the Jobs page.
    if (auto && submitRequest) stop.keepTab = true;
    // Stopped while ChatGPT answered with its tab selected: the application's tab first (its own
    // closing below then shows the Manager's tab it was opened from).
    if (auto) await giveBackChatTab(application.attemptId).catch(() => {});
    // Auto Apply preserves the last completed form step when stopped, closed, or when its claim is lost.
    // Auto Apply with APIs keeps nothing: the job goes back exactly as it was, with nothing recorded.
    const interrupted = auto && (stopRequested || tabClosed || lostClaim);
    const resumePending = interrupted && !application.apiFlow;
    if (resumePending) await captureInterruptedAnswers();
    await onProgress({ step: currentStep, phase: 'ended', reason: stop.message, resumePending, memory: memory() });
    await release(interrupted && application.apiFlow ? 'drop' : stop.dryRun ? 'test' : auto ? 'later' : stop.skip ? 'skip' : 'error', stop.message).catch(() => {});
    // Auto Apply with APIs: without the PDF folder every job would fail the same way, so the run ends here.
    const noPdfFolder = application.apiFlow === true && stop.pdfAccess === true;
    if (auto && !resumePending && !noPdfFolder) await setAside().catch(() => {});
    if (noPdfFolder) {
      stop.keepTab = false;
      await chrome.storage.local.set({ [EXTENSION_STATUS_KEY]: null }).catch(() => {});
      await notifyApply('Auto Apply stopped: QTS cannot read the QTS_Resume folder in this Chrome. Choose it under Apply PDFs folder, then start again.').catch(() => {});
    }
    // Test mode gives the job back, so the same job would be claimed again at once: one test per click.
    if (stop.dryRun) await chrome.storage.local.set({ [EXTENSION_STATUS_KEY]: null });
    // Auto Apply: only the Manager's Cancel (or a closed tab) takes the tab away. Any other stop (a
    // lost hold, Auto Apply switched off, sign-in expired, another candidate chosen, a site problem,
    // an error) keeps the tab, what is filled, and the panel, which says why, with Submitted and Give back.
    // (2026-12-09) A job closed on the site leaves nothing for the Manager in its tab: the tab closes (with the
    // tabs it opened), never kept beside the next jobs.
    const jobClosed = auto && /job is closed on the site/i.test(stop.message || '');
    if (jobClosed && !cancelRequested) {
      const others = [...(review.autoChildren?.keys() || []), ...(review.askTabs?.keys() || []), ...(review.closeAfterMove || [])];
      for (const id of others) await chrome.tabs.remove(id).catch(() => {});
      if (tab?.id != null) await chrome.tabs.remove(tab.id).catch(() => {});
    } else if (auto && !cancelRequested && !tabClosed) {
      await leaveStopped(stop.message);
    } else if (stop.keepTab) {
      await notifyApply(`${application.job.company}: ${stop.message}`);
    } else if (tab?.id != null) {
      await chrome.tabs.remove(tab.id).catch(() => {});
    }
  } finally {
    clearInterval(heartbeat);
    if (auto) chrome.storage.onChanged.removeListener(onStatusChange);
    if (auto) delete application.aiAbortSignal;
    if (application.apiFlow) self.__qtsAutoApplyApi.releaseSites(application.attemptId);
    activeReviews.delete(application.attemptId);
    publishApplyState();
    reviewWaiters.delete(application.attemptId);
    earlyDecisions.delete(application.attemptId);
    await clearManagerNotice(application.attemptId).catch(() => {});
    if (tab?.id != null) {
      // (A stopped application keeps its panel: Submitted and Give back.)
      if (!keptStopped) await removeReviewPanel(tab.id);
      // The "being debugged" bar goes away with the application.
      await releaseDebugger(tab.id);
    }
    // Auto Apply: every end in the local log (the last 50), so a tab that "closed by itself" can be checked.
    if (auto) {
      const tabOpen = tab?.id != null && Boolean(await getTab(tab.id));
      await logAutoApplyStop({ attemptId: application.attemptId, jobId: application.job.id, title: application.job.title, company: application.job.company, reason: endReason, tabClosed: !tabOpen }).catch(() => {});
    }
  }

  /** Auto Apply stopped by itself: the tab, the form and the panel stay (Submitted, Give back, Remove). */
  async function leaveStopped(reason) {
    if (tab?.id == null || tabClosed || !(await getTab(tab.id))) return false;
    keptStopped = true;
    const state = reviewState('stopped', { step: currentStep, final: false, problems: [{ message: `Why QTS stopped: ${reason}`, fieldId: null }], requiredRows: [], aiOn: application.autoAi !== false });
    // The tabs the application left close now (a stop never leaves the job page beside its next step).
    await closeMovedFromTabs(review).catch(() => {});
    const pending = review.pendingTab;
    review.pendingTab = null;
    if (pending?.tabId != null && pending.tabId !== tab.id && await getTab(pending.tabId)) {
      await chrome.tabs.remove(tab.id).catch(() => {});
      tab = await getTab(pending.tabId);
      review.tabId = tab.id;
    }
    await keepStoppedAutoTab(tab.id, {
      attemptId: application.attemptId, jobId: application.job.id, title: application.job.title, company: application.job.company,
      reason, state, closedAnswers: review.closedAnswers || [], childTabs: [...(review.autoChildren?.keys() || []), ...(review.askTabs?.keys() || [])],
    });
    return true;
  }

  /** The Manager's Remove: the job row deleted (the hold's own, else by the job's id); its tabs close. */
  async function finishRemoved() {
    const removed = await removeAutoJob(application.attemptId, application.job.id, application.job.company);
    await onProgress({ step: currentStep, phase: 'ended', reason: removed.ok ? 'removed' : 'remove refused', resumePending: false, memory: memory() });
    if (!removed.ok) {
      endReason = `Not removed: ${removed.message}`;
      await leaveStopped(`Not removed: ${removed.message}`);
      return;
    }
    endReason = 'Removed by the Manager.';
    const others = [...(review.autoChildren?.keys() || []), ...(review.askTabs?.keys() || []), ...(review.closeAfterMove || [])];
    for (const id of others) await chrome.tabs.remove(id).catch(() => {});
    if (tab?.id != null) await chrome.tabs.remove(tab.id).catch(() => {});
  }

  // Skip, Later, a closed tab, a lost claim, or Apply turned off during review: the job is given back.
  async function finishBeforeSubmit(action) {
    // Auto Apply: Submitted while QTS was still reaching the form (a sign-in, a check): the bid.
    if (auto && (action === 'submitted' || submitRequest)) {
      const saved = await finishSubmitted(submitRequest || {});
      if (saved.ok) return;
      await notifyApply(`${application.job.company}: ${saved.message}`);
    }
    // (2026-12-09) After the Manager clicked the site's Submit, an end that is not their own Cancel, Skip,
    // Later or Remove (the tab closed, the hold lost, Auto Apply switched off) saves the bid: the job is
    // never given back and opened again.
    if (auto && application.siteSubmitClicked && !submitted && !['skip', 'later', 'cancel', 'remove'].includes(action)) {
      const saved = await finishSubmitted({ action: 'submitted', siteSubmit: action === 'closed' ? 'the tab was closed' : action });
      if (saved.ok) return;
      await notifyApply(`${application.job.company}: you clicked the site's Submit, but QTS could not save the bid (${saved.message}).`).catch(() => {});
    }
    // Auto Apply: the Manager's Remove deletes the job row (release "remove", never "drop").
    if (auto && action === 'remove') return finishRemoved();
    // Auto Apply: only the Manager ends an application with its tab: Skip, Later, Cancel (or closing
    // it). A lost hold or Auto Apply switched off keeps the tab, the form and the panel.
    if (auto && !['skip', 'later', 'cancel', 'closed'].includes(action)) {
      const why = action === 'lost' ? 'This Chrome no longer holds the application (Stop all on the Jobs page, or another Chrome took it).'
        : action === 'stopped' ? 'Auto Apply was switched off.'
          : `It ended (${action}).`;
      endReason = why;
      await onProgress({ step: currentStep, phase: 'ended', reason: action, resumePending: false, memory: memory() });
      await release(application.apiFlow ? 'drop' : 'later', why).catch(() => {});
      await leaveStopped(why);
      return;
    }
    if (auto) endReason = `Ended by the Manager (${action}).`;
    // Auto Apply with APIs: whatever ended it here, the job goes back exactly as it was, with nothing recorded.
    const mode = application.apiFlow ? 'drop' : action === 'skip' && !auto ? 'skip' : 'later';
    const resumePending = auto && !application.apiFlow && (stopRequested || tabClosed || ['closed', 'cancel', 'lost'].includes(action));
    if (resumePending) await captureInterruptedAnswers();
    await onProgress({ step: currentStep, phase: 'ended', reason: action, resumePending, memory: memory() });
    if (auto && !resumePending) await setAside().catch(() => {});
    const reason = action === 'skip' ? 'Skipped by the Manager.'
      : action === 'closed' ? 'The review tab was closed; the job went back to the list.'
        : 'The Manager will apply later.';
    await release(mode, reason).catch(() => {});
    if (tab?.id != null && action !== 'closed') await chrome.tabs.remove(tab.id).catch(() => {});
  }
}

/**
 * After the site's Submit: "Submitted successfully?" stays on the page and in a notification until
 * the Manager answers. Yes makes the bid, No marks the job Failed, "Not submitted" goes back to
 * review. A closed tab leaves the question on the Jobs page. Returns the answer.
 */
async function waitForConfirmation(review, reviewState, answersUsed, current, report, tabIdNow) {
  for (;;) {
    const decision = await askManager(review, reviewState('confirm', { final: true }), 'confirm', 'Check the page or the email, then answer.');
    if (decision.action === 'yes' || decision.action === 'no') {
      const answered = await report('result', { submitted: decision.action === 'yes', appliedAnswers: submittedAnswers(answersUsed, current) });
      if (!answered.success) {
        await notifyApply(answered.message || 'QTS did not record your answer; answer on the Jobs page.');
        return 'unanswered';
      }
      if (decision.action === 'yes' && tabIdNow() != null) await chrome.tabs.remove(tabIdNow()).catch(() => {});
      return decision.action;
    }
    if (decision.action === 'back_to_review') {
      const back = await report('back-to-review', {});
      if (back.success) return 'back_to_review';
      continue;
    }
    if (decision.action === 'closed' || decision.action === 'stopped') {
      await notifyApply(`${review.job.company}: answer "Submitted successfully?" on the Jobs page.`);
      return decision.action;
    }
    // A second Submit click (the site asked again) changes nothing: the question stays.
  }
}

/**
 * Auto Apply after its worker restarted, for an application already submitted: only the Manager's
 * Yes/No (nothing is filled or submitted again). The claim is renewed meanwhile.
 */
async function resumeSubmittedApplication(record) {
  const { attemptId } = record;
  const review = {
    attemptId,
    tabId: record.tabId,
    chromeName: await browserName(),
    candidate: record.candidate,
    job: { title: record.title, company: record.company },
    resumeFolder: null,
    panel: null,
  };
  activeReviews.set(attemptId, review);
  publishApplyState();
  // Every 30 seconds as before; while the Manager is away, held an hour and renewed about every 45
  // minutes (2026-11-28; an older server that keeps the short hold is renewed as before).
  let renewedAt = 0;
  let leaseSeconds = 0;
  let awayAskedAt = 0;
  const keepAlive = async () => {
    const away = await self.__qtsIdlePacing.isAway();
    const longHold = leaseSeconds >= self.__qtsIdlePacing.LONG_HOLD_SECONDS;
    const askLong = away && !longHold && Date.now() - awayAskedAt > 10 * 60 * 1000;
    const due = askLong || (!away && longHold)
      || Date.now() - renewedAt >= (away && longHold ? self.__qtsIdlePacing.renewEveryMs(leaseSeconds) : APPLY_HEARTBEAT_MS - 3000);
    if (!due) return;
    const renewed = await workerApiRequest('POST', '/api/extension/apply/heartbeat', { attemptId, ...(away ? { away: true } : {}) }).catch(() => null);
    if (away) awayAskedAt = Date.now();
    if (renewed?.success === true) {
      renewedAt = Date.now();
      leaseSeconds = Number(renewed.leaseSeconds) || 0;
    }
  };
  const heartbeat = setInterval(() => keepAlive().catch(() => {}), APPLY_HEARTBEAT_MS);
  keepAlive().catch(() => {});
  const reviewState = (mode, extra = {}) => ({
    attemptId, mode, chromeName: review.chromeName, candidate: record.candidate, auto: true, answers: [], unresolved: [],
    job: { title: record.title, company: record.company, location: '', workType: '', salary: null, url: record.url || '' },
    ...extra,
  });
  const report = (path, body) => workerApiRequest('POST', `/api/extension/apply/${path}`, { attemptId, ...body });
  try {
    return await waitForConfirmation(review, reviewState, record.used || {}, [], report, () => review.tabId);
  } finally {
    clearInterval(heartbeat);
    activeReviews.delete(attemptId);
    publishApplyState();
    reviewWaiters.delete(attemptId);
    await clearManagerNotice(attemptId).catch(() => {});
    if (review.tabId != null) await removeReviewPanel(review.tabId).catch(() => {});
  }
}

// ---- Apply and Auto Apply: what the queue and the engine share ----
// What the engine fills by itself (runApplication), and the older non-API fill (fillFormPageBody).
const ASSIST_SOURCES = new Set(['documents', 'profile', 'reusable', 'consent']);
// Acknowledgments and consents are accepted automatically in Normal Apply too (decision 2026-11-06).
const NORMAL_APPLY_SOURCES = new Set(['documents', 'profile', 'reusable', 'consent']);
// Jobs cancelled in this Chrome since Apply was turned on: not opened again until Apply restarts.
const APPLY_CANCELLED_KEY = 'qtsApplyCancelledJobs';

async function cancelledJobIds() {
  const stored = (await chrome.storage.session.get(APPLY_CANCELLED_KEY))[APPLY_CANCELLED_KEY];
  return Array.isArray(stored) ? stored : [];
}

async function noteCancelledJob(jobId) {
  const ids = await cancelledJobIds();
  if (jobId && !ids.includes(jobId)) await chrome.storage.session.set({ [APPLY_CANCELLED_KEY]: [...ids, jobId].slice(-200) });
}

async function getManagerApplyParallelLimit() {
  const settings = await workerApiRequest('GET', '/api/extension/features/me');
  const configured = Number(settings.features?.autoApplyParallelLimit);
  if (settings.success !== true || !Number.isInteger(configured) || configured < 1 || configured > 10) {
    throw new Error(settings.message || 'QTS could not load your Apply concurrency setting.');
  }
  return configured;
}

// Apply turned off: the cancelled jobs may be opened again next time.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes[EXTENSION_STATUS_KEY] || changes[EXTENSION_STATUS_KEY].newValue === 'apply') return;
  chrome.storage.session.remove(APPLY_CANCELLED_KEY).catch(() => {});
});

/** The candidate's profile facts for the panel, in the order a form asks for them. */
function panelProfile(candidate) {
  const { candidateId: _candidateId, ...facts } = candidate || {};
  return facts;
}

/** Applies to ready jobs while Apply is on in this Chrome; the alarm calls it again when idle. */
async function processApplyQueue() {
  if (applyLoopRunning) return;
  applyLoopRunning = true;
  // (2026-12-09, "concurrent jobs not working, sometimes several jobs open; autofilling stopped") Chrome
  // stops an extension's worker after ~30 s without extension calls; the claim heartbeats (fetch) and
  // waits do not count. A stopped worker ended every fill mid-way, its tabs stopped counting toward the
  // jobs-at-once limit, and the next worker opened new jobs beside them. While the queue runs (its
  // applications included), a light extension call every 20 s keeps the worker awake.
  const workerAwake = setInterval(() => { chrome.runtime.getPlatformInfo(() => {}); }, 20 * 1000);
  // Apply and Auto Apply use the Manager's configured open-application limit.
  const running = new Set();
  // (Auto Apply: applications claimed here, until their run ends; sent with each claim as "keep".)
  const ours = new Set();
  // (Auto Apply: the site and candidate of each application claimed here, until it ends; and jobs whose
  // site was busy with another candidate, skipped until an application ends and frees a site.)
  const ourSites = new Map();
  const busySiteJobs = new Set();
  const track = (work) => {
    const run = work.catch(() => {}).finally(() => {
      running.delete(run);
      self.__qtsIdlePacing.noteActivity().catch(() => {});
    });
    running.add(run);
  };
  // Apply and Auto Apply both run on the Auto Apply engine (extension/background/auto-apply-runner.js);
  // Auto Apply answers Ask AI with Gemini and Groq, Apply with ChatGPT (2026-11-28: Normal Apply is gone).
  const apiAutoApply = await self.__qtsAutoApply?.isOn?.() === true;
  const claimMode = apiAutoApply ? 'auto_apply' : 'apply';
  try {
    const storedSelection = (await chrome.storage.local.get('qtsWorkSelection')).qtsWorkSelection;
    let configuredLimit;
    try {
      configuredLimit = await getManagerApplyParallelLimit();
    } catch (error) {
      await chrome.storage.local.set({ [EXTENSION_STATUS_KEY]: null });
      await notifyApply(`${error instanceof Error ? error.message : 'QTS could not load your Apply concurrency setting.'} Try again.`);
      return;
    }
    // Apply and Auto Apply (chosen jobs included) open as many jobs at once as the Manager's limit in Settings.
    // Read again every 5 minutes while running (2026-11-27: was 30 s), so a limit changed in Settings
    // counts without Stop and Start.
    let applyParallelLimit = configuredLimit;
    let limitReadAt = Date.now();
    const freshLimit = async () => {
      if (Date.now() - limitReadAt < 5 * 60 * 1000) return applyParallelLimit;
      // (Not while the Manager is away from the PC: nobody changes the limit then, and the read
      // would wake the database; it is read again when they are back.)
      if (await self.__qtsIdlePacing.isAway()) return applyParallelLimit;
      limitReadAt = Date.now();
      try { applyParallelLimit = await getManagerApplyParallelLimit(); } catch { /* the last one stays */ }
      return applyParallelLimit;
    };
    // Applications left open by a restarted worker go on first (up to the limit).
    if (await isApplyOn()) {
      for (const run of await self.__qtsAutoApply.resumeRuns(
        storedSelection?.mode === claimMode ? storedSelection : undefined,
        applyParallelLimit,
      )) track(run);
      // Stopped tabs from before (kept with their hold, older versions): their jobs are given back now, so
      // their holds stop taking this Chrome's jobs-at-once slots on the server; they come back "later".
      await giveBackStoppedHolds();
    }
    while (await isApplyOn()) {
      // Every application tab open in this Chrome counts toward the Manager's limit: one QTS works on
      // or waits in, and one kept for the Manager after a stop (Submitted / Give back).
      // (2026-12-09, the Manager: "use the jobs-at-once setting: why so many job tabs?") A stopped
      // application's tab kept open for the Manager counts too, until they click Submitted or Give back or
      // close it; so the job tabs open never pass the limit. (2026-11-25 to 2026-12-09 it did not count.)
      const openNow = Math.max(running.size, self.__qtsAutoApply.runningCount?.() || 0) + await keptStoppedTabCount();
      if (openNow >= await freshLimit()) {
        await Promise.race(running.size ? [...running, sleep(5000)] : [sleep(5000)]);
        continue;
      }
      if (!(await self.__qtsAutoApply.retryPendingReleases())) break;
      const scope = (await chrome.storage.local.get('qtsWorkSelection')).qtsWorkSelection;
      // Stopped jobs ("later") are skipped while any other job is ready; with none, asked for again.
      const later = await laterJobIds();
      // The applications this Chrome works on now go with it, so the server lets go of any other hold
      // of this Chrome first (a stopped tab, a reload) and every free slot opens a job.
      const keep = [...new Set([...ours, ...(self.__qtsAutoApply.runningIds?.() || []), ...activeReviews.keys()])].slice(0, 20);
      const ask = (skip) => workerApiRequest('POST', '/api/extension/apply/claim', {
        mode: claimMode,
        skipJobIds: skip,
        keepAttemptIds: keep,
        ...(scope?.mode === claimMode ? { selection: scope } : {}),
      });
      const skipped = [...await cancelledJobIds(), ...busySiteJobs];
      const claimSentAt = Date.now();
      let claim = await ask([...new Set([...skipped, ...later])].slice(-200));
      if (later.length && claim.success === true && !claim.application) claim = await ask(skipped);
      if (claim.success === true && claim.application?.job?.id) await forgetLaterJob(claim.application.job.id);
      if (claim.success !== true) {
        if ([401, 403, 426].includes(claim._httpStatus)) {
          await chrome.storage.local.set({ [EXTENSION_STATUS_KEY]: null });
          await notifyApply(claim.message || 'Apply stopped.');
          break;
        }
        if (!running.size) break;
      }
      const application = claim.success === true ? claim.application : null;
      if (!application) {
        // The same ready jobs start no other claim: the Chrome's heartbeat says when they change
        // (service-worker.js workReadyNow), and then starts this queue or wakes its wait below.
        if (claim.success === true) await self.__qtsWorkReadiness?.noteEmptyClaim?.(claimMode, claimSentAt).catch(() => {});
        if (!running.size) break;
        // Nothing ready now, while other jobs are open: looked for again when one of the open jobs ends,
        // when the Manager opens QTS or the heartbeat sees new work (wakeApplyQueue). The timer (2 min
        // Auto Apply, 1 min Apply) looks again only when the heartbeat's last answer says work is ready
        // (2026-11-28): while the Manager is away no heartbeat is sent, so nothing is claimed until they
        // are back, and a job waiting for them no longer keeps the database awake.
        for (;;) {
          const why = await Promise.race([
            ...[...running].map((run) => run.then(() => 'ended')),
            sleep(2 * 60 * 1000).then(() => 'timer'),
            new Promise((resolve) => { applyQueueWake = () => resolve('wake'); }),
          ]);
          applyQueueWake = null;
          if (why !== 'timer' || !running.size || !(await isApplyOn())) break;
          if (await self.__qtsWorkReadiness?.readyNow?.(claimMode) !== false) break;
        }
        continue;
      }
      // Apply or Auto Apply: which one this Chrome runs decides the AI (auto-apply-runner.js markKind).
      await self.__qtsAutoApply.markKind(application);
      if (!(await isApplyOn())) {
        await self.__qtsAutoApply.releaseRun({ attemptId: application.attemptId, jobId: application.job.id, ...(self.__qtsAutoApply.usesApiFlow(application) ? { apiFlow: true } : {}) }, `${apiAutoApply ? 'Auto Apply' : 'Apply'} stopped while claiming this job.`);
        break;
      }
      // Work found: this Chrome is not idle (shared/idle-pacing.js), until the queue is empty for a while.
      await self.__qtsIdlePacing.noteActivity();
      const recipe = self.__qtsApplyRecipes.recipeFor(application.job.url);
      // A link that is no web page (or a site QTS cannot work on) is left as it was and not taken again here.
      if (recipe.unsupported) {
        await workerApiRequest('POST', '/api/extension/apply/release', {
          attemptId: application.attemptId,
          mode: 'later',
          reason: recipe.unsupported,
        });
        await noteCancelledJob(application.job.id);
        continue;
      }
      // Auto Apply answers only with Gemini and Groq (Super Admin's "Auto Apply with APIs"); the server
      // refuses the claim otherwise, and an older server's job is given back untouched. (Apply: ChatGPT.)
      if (!self.__qtsAutoApply.usesApiFlow(application)) {
        await self.__qtsAutoApply.releaseRun({ attemptId: application.attemptId, jobId: application.job.id, apiFlow: true, releaseMode: 'drop' }, 'Auto Apply with APIs is not turned on for this Manager.');
        await chrome.storage.local.set({ [EXTENSION_STATUS_KEY]: null });
        await notifyApply('Auto Apply is not turned on for you. Ask your Super Admin to turn on Auto Apply with APIs.');
        break;
      }
      // A job whose site another candidate is using in this Chrome now (open, or claimed a moment ago)
      // would only wait in a slot without a tab: it goes back to the list at once and the next job is
      // taken instead; it is offered again once an application here ends (2026-11-25).
      {
        const site = self.__qtsAutoApplyApi?.siteOfJob?.(application.job.url) || '';
        const candidateId = application.candidate?.candidateId || null;
        const holder = self.__qtsAutoApplyApi?.siteHolder?.(site) ?? null;
        const busy = site && ((holder && holder !== candidateId)
          || [...ourSites.values()].some((entry) => entry.site === site && entry.candidateId !== candidateId));
        if (busy) {
          await workerApiRequest('POST', '/api/extension/apply/release', { attemptId: application.attemptId, mode: 'drop', reason: 'Its site is open for another candidate in this Chrome: taken later.' }).catch(() => null);
          busySiteJobs.add(application.job.id);
          continue;
        }
        ourSites.set(application.attemptId, { site, candidateId });
      }
      const resume = await self.__qtsAutoApply.resumeForClaimedJob(application);
      ours.add(application.attemptId);
      track(self.__qtsAutoApply.run(application, recipe, resume).finally(() => {
        ours.delete(application.attemptId);
        ourSites.delete(application.attemptId);
        // A site may be free now: the jobs skipped for a busy site are offered again.
        busySiteJobs.clear();
      }));
    }
  } finally {
    await Promise.allSettled([...running]);
    clearInterval(workerAwake);
    applyLoopRunning = false;
    await self.__qtsFinishWorkCancellation?.();
  }
}

// An application being filled or waiting for the Manager: never paced down or turned off.
const isBusy = () => activeReviews.size > 0;
// An application QTS is filling right now: not one only waiting for the Manager (a page waiting
// for their review, or a "Submitted?" question). While away, only these keep the checks going.
const isFilling = () => [...activeReviews.values()].some((review) => review.byQts === true && !reviewWaiters.has(review.attemptId));

/** Stopped applications' tabs still open in this Chrome, kept for the Manager (Submitted / Give back). */
async function keptStoppedTabCount() {
  const stopped = await readStoppedAutoTabs().catch(() => ({}));
  let count = 0;
  for (const tabId of Object.keys(stopped)) {
    if (activeReviews.size && [...activeReviews.values()].some((review) => review.tabId === Number(tabId))) continue;
    if (await getTab(Number(tabId))) count += 1;
  }
  return count;
}

/**
 * Something an earlier worker left for the Apply queue (an Apply or Auto Apply run to go on
 * with or give back, a stopped job to give back): the queue starts for it without waiting for the
 * heartbeat to say new work is ready.
 */
async function hasApplyWorkToResume() {
  if (await self.__qtsAutoApply?.hasRunsToResume?.()) return true;
  const stopped = await readStoppedAutoTabs().catch(() => ({}));
  return Object.values(stopped).some((entry) => entry && !entry.givenBack && entry.attemptId);
}

self.__qtsApplyRunner = { processApplyQueue, wakeApplyQueue, hasWorkToResume: hasApplyWorkToResume, syncApplyQueueAlarm, isBusy, isFilling, toggleOwnedPanel, isQueueRunning: () => applyLoopRunning, APPLY_QUEUE_ALARM, freshChatTab,
  // The tabs of the applications under way (verification-mail.js watches them for code pages).
  applicationTabs: () => [...activeReviews.values()].flatMap((review) => [...tabsOf(review)].map((tabId) => ({ tabId, attemptId: review.attemptId }))) };

// ---- Auto Apply: the application follows its tabs and pop-up windows, at any time ----
// A tab (or pop-up window) opened from the application's current tab becomes the application when a
// start / continue click opened it (QTS's, or the Manager's: the panel says which control was
// clicked, Ctrl+click and middle-click too). An unclear click (Learn more, View job, Details) counts
// only when the new tab shows an application form or a start / continue button; otherwise the panel
// asks. Side tabs (terms, privacy, sign-in pop-ups, upload pickers, the company's site, links the
// Manager opens) are never taken over or closed. A move keeps the panel, the job, the candidate and
// the progress; QTS stops in the old tab, goes on in the new one, and closes the old one.
const AUTO_CLICK_WINDOW_MS = 3000;
const AUTO_SETTLE_MS = 20000;
// Clicks in each tab (source tab id -> recent clicks): { at, kind: 'start' | 'unclear' | 'side', by, tabs, results }.
const tabClicks = new Map();
function noteTabClick(tabId, kind, by = 'qts') {
  if (tabId == null) return null;
  const list = (tabClicks.get(tabId) || []).filter((entry) => Date.now() - entry.at < 30000);
  const click = { at: Date.now(), kind, by, tabs: new Set(), results: new Map() };
  list.push(click);
  tabClicks.set(tabId, list.slice(-10));
  return click;
}
/** A click noted before it was made, that was then not made. */
function forgetTabClick(tabId, click) {
  const list = tabClicks.get(tabId);
  const index = list ? list.indexOf(click) : -1;
  if (index >= 0) list.splice(index, 1);
}
// The click a tab came from: the nearest one in its source tab within ~3 s (a click's message from
// the panel may come a moment after the tab itself).
function clickFor(sourceTabId, openedAt) {
  let best = null;
  for (const click of tabClicks.get(sourceTabId) || []) {
    const gap = openedAt - click.at;
    if (gap < -1500 || gap > AUTO_CLICK_WINDOW_MS) continue;
    if (!best || Math.abs(gap) < Math.abs(openedAt - best.at)) best = click;
  }
  return best;
}
// Never the application: documents, social sites, sign-in pop-ups, upload pickers, policy and help pages.
const AUTO_SIDE_URL = new RegExp([
  String.raw`\.pdf([?#]|$)`,
  String.raw`^https?:\/\/([^/]+\.)?(linkedin|facebook|twitter|x|instagram|youtube|tiktok|glassdoor)\.com(:\d+)?\/`,
  String.raw`^https?:\/\/(accounts\.google\.com|login\.microsoftonline\.com|login\.live\.com|appleid\.apple\.com|[^/]*\.okta\.com|[^/]*\.auth0\.com|(www\.)?dropbox\.com|drive\.google\.com|docs\.google\.com|onedrive\.live\.com|app\.box\.com|[^/]*\.sharepoint\.com)(:\d+)?\/`,
  String.raw`^https?:\/\/[^/]+\/([^?#]*\/)?(privacy|terms|cookies?|legal|help|support|faq|about)([-_/.?#]|$)`,
].join('|'), 'i');
// A tab that did not load (no connection, refused, blocked).
const navErrors = new Map();
chrome.webNavigation?.onErrorOccurred?.addListener(({ tabId, frameId, error }) => {
  if (frameId === 0 && !/ERR_ABORTED/i.test(error || '')) navErrors.set(tabId, error);
});
chrome.webNavigation?.onBeforeNavigate?.addListener(({ tabId, frameId }) => { if (frameId === 0) navErrors.delete(tabId); });
chrome.tabs.onRemoved.addListener((tabId) => { navErrors.delete(tabId); });
// Which tab is in front in each window, and which window has the focus (for "front only if the old
// tab was in front").
const activeByWindow = new Map();
let focusedWindowId = null;
Promise.resolve().then(() => chrome.tabs.query({ active: true }))
  .then((tabs) => { for (const entry of tabs || []) if (!activeByWindow.has(entry.windowId)) activeByWindow.set(entry.windowId, entry.id); }).catch(() => {});
Promise.resolve().then(() => chrome.windows.getLastFocused())
  .then((win) => { if (focusedWindowId == null) focusedWindowId = win?.id ?? null; }).catch(() => {});
chrome.tabs.onActivated.addListener(({ tabId, windowId }) => { activeByWindow.set(windowId, tabId); });
chrome.windows?.onFocusChanged?.addListener((windowId) => { if (windowId !== chrome.windows.WINDOW_ID_NONE) focusedWindowId = windowId; });
const frontSnapshot = (newTab) => ({ active: new Map(activeByWindow), focused: focusedWindowId, prevActive: newTab?.windowId != null ? activeByWindow.get(newTab.windowId) ?? null : null });

const autoTabSource = (tab) => (navigationSources.has(tab.id) ? navigationSources.get(tab.id) : tab.openerTabId);

function adoptAutoContinuation(tab) {
  if (tab?.id == null || !webOrBlank(tab)) return;
  const opener = autoTabSource(tab);
  if (opener == null) return;
  for (const review of activeReviews.values()) {
    if (!review.auto || review.tabId == null || review.tabId === tab.id) continue;
    if (review.autoChildren?.has(tab.id) || review.sideTabs?.has(tab.id) || review.askTabs?.has(tab.id)) continue;
    // Only the job whose tab opened it: never another open job's, never a tab opened elsewhere.
    if (review.tabId !== opener) continue;
    (review.autoChildren ||= new Map()).set(tab.id, opener);
    judgeAutoContinuation(review, tab.id, frontSnapshot(tab)).catch((error) => {
      review.autoChildren?.delete(tab.id);
      diag('auto-apply-tab-error', { message: String(error?.message || error).slice(0, 200) });
    });
    return;
  }
}

function setTabNotice(review, text, ms = 15000) {
  review.tabNotice = text ? { text, until: Date.now() + ms } : null;
  refreshAutoPanel(review);
}
function refreshAutoPanel(review) {
  if (review?.panel && review.tabId != null && !review.orphaned) showReviewPanel(review.tabId, review.panel).catch(() => {});
}
/** The panel's extras that live with the application, not with one panel state. */
function autoPanelExtras(state) {
  const review = state?.auto ? activeReviews.get(state.attemptId) : null;
  if (!review) return state;
  // (After the Manager clicked the site's Submit, its notice stays on the panel, 2026-12-09.)
  const notice = review.siteSubmitted ? SITE_SUBMIT_NOTICE : review.tabNotice && review.tabNotice.until > Date.now() ? review.tabNotice.text : '';
  return { ...state, tabNotice: notice, askTabs: [...(review.askTabs?.values() || [])], ui: review.panelUi || null, revealAt: review.revealAt || 0, signals: { ...(review.signals || {}) } };
}

const leaveAutoTab = (review, tabId) => {
  review.autoChildren?.delete(tabId);
  (review.sideTabs ||= new Set()).add(tabId);
};

/** Waits until the tab's redirects are over (up to 20 s): { gone }, { failed, url } or { url, loading }. */
async function settleAutoTab(tabId, owned) {
  let lastUrl = '';
  let stableSince = 0;
  const started = Date.now();
  while (Date.now() - started < AUTO_SETTLE_MS) {
    if (!owned()) return { gone: true };
    const tab = await getTab(tabId);
    if (!tab) return { gone: true };
    const url = tab.url || tab.pendingUrl || '';
    if (navErrors.has(tabId) || /^chrome-error:/i.test(url)) return { failed: true, url };
    if (tab.status === 'complete' && /^https?:\/\//i.test(url)) {
      if (url !== lastUrl) { lastUrl = url; stableSince = Date.now(); }
      if (Date.now() - stableSince >= 1000) return { url };
    } else stableSince = Date.now();
    await sleep(250);
  }
  const tab = await getTab(tabId);
  if (!tab) return { gone: true };
  return navErrors.has(tabId) ? { failed: true, url: tab.url || '' } : { url: tab.url || tab.pendingUrl || '', loading: tab.status !== 'complete' };
}

/** What a tab shows: questions, an application form, a start / continue button, a sign-in. */
async function lookAtAutoTab(tabId) {
  // One look at the page (its questions, kind, human check, start button, email sign-in), not five asks.
  const seen = await inForm(tabId, () => globalThis.__qtsApplyForm.pageLook()).catch(() => null) || {};
  const { fields = 0, page = null, gate = null, start: probe = null } = seen;
  const type = page?.type || '';
  const tab = await getTab(tabId);
  return {
    fields: fields || 0,
    type,
    // (A job page with an Apply is never "the form", whatever boxes its header holds, 2026-11-29.)
    form: ['application_form', 'partial_application_form'].includes(type) || (fields > 0 && ASSIST_STEP_PAGE_TYPES.has(type) && type !== 'application_navigation'),
    start: probe?.ok === true || type === 'application_navigation',
    account: ['authentication_required', 'registration_required', 'email_first_application'].includes(type),
    emailSignIn: Boolean(seen.emailSignIn),
    check: ['verification_required', 'captcha_required'].includes(type) || gate?.kind === 'bot_check',
    loading: tab?.status !== 'complete',
    title: tab?.title || '',
    url: tab?.url || '',
  };
}
const autoTabScore = (look) => (look?.form ? 2 : look?.start ? 1 : 0);

/** A tab opened from the application's tab: the next step (moved there), a side tab, or asked about. */
async function judgeAutoContinuation(review, tabId, snapshot) {
  const sourceId = review.autoChildren.get(tabId);
  const openedAt = Date.now();
  const owned = () => activeReviews.get(review.attemptId) === review && review.autoChildren?.has(tabId);
  let click = clickFor(sourceId, openedAt);
  for (let tries = 0; !click && tries < 8 && owned(); tries += 1) {
    await sleep(200);
    click = clickFor(sourceId, openedAt);
  }
  if (!owned()) return;
  const kind = click?.kind || 'unclear';
  if (kind === 'side') { leaveAutoTab(review, tabId); return; }
  click?.tabs.add(tabId);
  if (kind === 'start' && !review.orphaned) setTabNotice(review, 'Next step opened in a new tab — waiting for it to load…', AUTO_SETTLE_MS + 15000);
  const settled = await settleAutoTab(tabId, owned);
  if (!owned()) return;
  const clearWaiting = () => { if (/waiting for it to load/.test(review.tabNotice?.text || '')) setTabNotice(review, ''); };
  if (settled.gone) { review.autoChildren.delete(tabId); clearWaiting(); return; }
  if (settled.failed) {
    leaveAutoTab(review, tabId);
    if (kind === 'start') setTabNotice(review, 'The next step did not open. Try again or open it yourself.', 60000);
    else clearWaiting();
    return;
  }
  if (AUTO_SIDE_URL.test(settled.url)) { leaveAutoTab(review, tabId); clearWaiting(); return; }
  // An unclear click: the page gets the rest of the 20 s to show a form or a start / continue button.
  let look = await lookAtAutoTab(tabId);
  for (const deadline = openedAt + AUTO_SETTLE_MS; kind !== 'start' && !autoTabScore(look) && Date.now() < deadline && owned();) {
    await sleep(1000);
    look = await lookAtAutoTab(tabId);
  }
  if (!owned()) return;
  click?.results.set(tabId, look);
  // One click, several tabs: the one with a form (else a start / continue button) is the application.
  if (click && click.tabs.size > 1) {
    for (let waited = 0; waited < AUTO_SETTLE_MS && [...click.tabs].some((id) => !click.results.has(id) && review.autoChildren?.has(id)); waited += 500) await sleep(500);
    const ranked = [...click.tabs].filter((id) => click.results.has(id))
      .sort((a, b) => autoTabScore(click.results.get(b)) - autoTabScore(click.results.get(a)) || a - b);
    if (ranked[0] !== tabId) { leaveAutoTab(review, tabId); return; }
  }
  if (!owned()) return;
  const opener = review.autoChildren.get(tabId);
  review.autoChildren.delete(tabId);
  if (review.tabId === tabId) { clearWaiting(); return; }
  if (opener !== review.tabId) { (review.sideTabs ||= new Set()).add(tabId); return; }
  // (A tab whose application tab the site closed is the application in any case.)
  if (kind !== 'start' && !autoTabScore(look) && !review.orphaned) {
    (review.askTabs ||= new Map()).set(tabId, { tabId, title: look.title || 'New tab', url: look.url });
    if (/waiting for it to load/.test(review.tabNotice?.text || '')) review.tabNotice = null;
    refreshAutoPanel(review);
    return;
  }
  if (review.navigating) { review.pendingTab = { tabId, snapshot }; return; }
  await moveAutoApplication(review, tabId, snapshot);
}

/** Was the application's tab in front (its window focused, it or the new tab shown) as the new tab opened? */
function wasInFront(snapshot, fromTab, toTab) {
  if (!fromTab) return true;
  if (!snapshot) return fromTab.active === true && focusedWindowId === fromTab.windowId;
  const shown = snapshot.active.get(fromTab.windowId);
  return snapshot.focused === fromTab.windowId && (shown === fromTab.id || shown === toTab.id);
}

/**
 * The application goes on in tabId: the same panel (job, candidate, folder, checklist, progress, the
 * panel's own view), saved first so a restarted extension goes on there; QTS stops in the old tab and
 * goes on here; the old tab closes once its answers are kept. Returns true when moved.
 */
async function moveAutoApplication(review, tabId, snapshot = null) {
  const tab = await getTab(tabId);
  const from = review.tabId;
  if (!tab || from === tabId || activeReviews.get(review.attemptId) !== review) return false;
  review.askTabs?.delete(tabId);
  const fromTab = review.orphaned ? null : await getTab(from);
  const front = wasInFront(snapshot, fromTab, tab);
  // The application's tab changes first, so closing the old one never ends the application.
  review.onTab(tab);
  review.orphaned = false;
  review.moves = (review.moves || 0) + 1;
  tabOwnership.markTab(tabId, 'apply').catch(() => {});
  await review.persist?.().catch(() => {});
  review.tabNotice = { text: 'Moved to the new tab', until: Date.now() + 20000 };
  if (fromTab) await removeReviewPanel(from);
  if (review.panel) await showReviewPanel(tabId, review.panel).catch(() => {});
  if (front) {
    await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    await chrome.tabs.update(tabId, { active: true }).catch(() => {});
  } else if (snapshot?.prevActive != null && snapshot.prevActive !== tabId && (await getTab(tabId))?.active) {
    // Opened in front of what the Manager was looking at: that stays in front.
    await chrome.tabs.update(snapshot.prevActive, { active: true }).catch(() => {});
  }
  diag('auto-apply-tab', { attempt: String(review.attemptId).slice(0, 8), from, to: tabId, front });
  if (fromTab) (review.closeAfterMove ||= new Set()).add(from);
  if (reviewWaiters.has(review.attemptId)) {
    await closeMovedFromTabs(review);
    answerManager(review.attemptId, { action: 'tab_moved' });
    return true;
  }
  // QTS is working in the old tab: it stops there (filling, Ask AI) and goes on here.
  review.moveRequested = true;
  review.stepAbort?.abort();
  review.onMoveSignal?.();
  if (!earlyDecisions.has(review.attemptId)) earlyDecisions.set(review.attemptId, { action: 'tab_moved' });
  return true;
}

/** The tabs the application left: their answers are kept for the bid, then they close. */
async function closeMovedFromTabs(review) {
  const ids = [...(review.closeAfterMove || [])].filter((id) => id !== review.tabId);
  review.closeAfterMove?.clear();
  for (const id of ids) {
    const answers = await inForm(id, () => globalThis.__qtsApplyForm.currentAnswers()).catch(() => null);
    if (answers?.length) (review.closedAnswers ||= []).push(...answers.filter((entry) => entry?.label && entry.value));
    // A form still being sent there finishes first (up to 10 s).
    for (let waited = 0; waited < 10000 && (await getTab(id))?.status === 'loading'; waited += 500) await sleep(500);
    await chrome.tabs.remove(id).catch(() => {});
  }
}

/** "Bring to front" (a shortcut the Manager may set): the application's tab in front with its panel open (this tab's, else the latest one). */
async function focusAutoApplication() {
  const reviews = [...activeReviews.values()].filter((review) => review.auto && review.tabId != null && !review.orphaned);
  if (!reviews.length) return false;
  const [current] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => []);
  const review = reviews.find((entry) => entry.tabId === current?.id) || reviews[reviews.length - 1];
  await focusApplyTab(review.tabId);
  review.revealAt = Date.now();
  refreshAutoPanel(review);
  return true;
}
/**
 * Alt+A: Ask AI on the job page in front, as the panel's Ask AI button: when QTS waits for the
 * Manager there, the step's empty boxes go to the AI; while QTS still works, the panel says to wait; on
 * a stopped panel the job is taken up again. Any other tab: nothing. Returns what happened.
 */
async function askAiFromShortcut() {
  const [current] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => []);
  if (current?.id == null) return 'no tab';
  const review = [...activeReviews.values()].find((entry) => entry.auto && entry.tabId === current.id && !entry.orphaned);
  if (review) {
    if (reviewWaiters.has(review.attemptId) && review.panel?.mode === 'review') {
      answerManager(review.attemptId, { action: 'ask_ai', tabId: current.id });
      return 'asked';
    }
    setTabNotice(review, 'Ask AI when QTS waits for you on this step (Alt+A).', 8000);
    return 'busy';
  }
  const stopped = (await chrome.storage.local.get('qtsAutoApplyStopped').catch(() => ({}))).qtsAutoApplyStopped?.[current.id];
  if (stopped) {
    await answerStoppedAutoTab({ attemptId: stopped.attemptId, action: 'ask_ai' }, { tab: { id: current.id } });
    return 'taken up again';
  }
  return 'not a job tab';
}
chrome.commands?.onCommand?.addListener((command) => {
  if (command === 'focus-auto-apply') focusAutoApplication().catch(() => {});
  if (command === 'auto-apply-ask-ai') askAiFromShortcut().catch(() => {});
});
globalThis.__qtsAutoApplyTabs = { focus: focusAutoApplication, askAi: askAiFromShortcut };

// ---- Auto Apply: a stopped application keeps its tab; the local stop log; Remove ----
// Only the Manager ends an application with its tab (Submitted, Cancel, Skip, Later, Remove, closing
// it, or a move to a new tab). Any other stop leaves the tab, the form and a panel that says why, with
// Submitted (saves the bid, also without the hold) and Give back (the job back unchanged, the tab
// closes). Kept in local storage, so a reloaded page or a restarted extension shows it again.
const AUTO_STOPPED_KEY = 'qtsAutoApplyStopped';
const AUTO_STOP_LOG_KEY = 'qtsAutoApplyStopLog';
let autoStoppedWrites = Promise.resolve();
const changeStoppedAutoTabs = (change) => {
  const write = autoStoppedWrites.then(async () => {
    const all = (await chrome.storage.local.get(AUTO_STOPPED_KEY))[AUTO_STOPPED_KEY] || {};
    change(all);
    await chrome.storage.local.set({ [AUTO_STOPPED_KEY]: all });
  });
  autoStoppedWrites = write.catch(() => {});
  return write;
};
const readStoppedAutoTabs = async () => (await chrome.storage.local.get(AUTO_STOPPED_KEY))[AUTO_STOPPED_KEY] || {};

/**
 * A stopped application's tab: remembered, and its panel shown (mode "stopped"). Its job goes back to the
 * list at once, unchanged (its hold ends; 2026-11-25), and is marked "later": Auto Apply picks every other
 * ready job first and opens this one again only when nothing else is ready. The tab stays for the
 * Manager (Submitted still saves the bid) and never counts toward the jobs-at-once limit.
 */
async function keepStoppedAutoTab(tabId, entry) {
  const state = entry.state ? {
    ...entry.state,
    problems: [...(entry.state.problems || []), { message: 'This job is back in the list: QTS opens it again later, after the other ready jobs. Already sent it? Click Submitted.', fieldId: null }],
  } : entry.state;
  await changeStoppedAutoTabs((all) => { all[tabId] = { ...entry, state, at: Date.now(), givenBack: Boolean(entry.attemptId) }; });
  await showReviewPanel(tabId, state).catch(() => {});
  if (entry.attemptId) {
    await workerApiRequest('POST', '/api/extension/apply/release', { attemptId: entry.attemptId, mode: 'drop', reason: `Stopped (${String(entry.reason || 'QTS stopped').slice(0, 200)}): back in the list for later.` }).catch(() => null);
  }
  await noteLaterJob(entry.jobId);
}

/** Every stopped tab's job given back to the list (once per stop; its tab and panel stay). */
async function giveBackStoppedHolds() {
  const all = await readStoppedAutoTabs().catch(() => ({}));
  for (const [tabId, entry] of Object.entries(all)) {
    if (entry.givenBack || !entry.attemptId) continue;
    await workerApiRequest('POST', '/api/extension/apply/release', { attemptId: entry.attemptId, mode: 'drop', reason: 'Stopped earlier: back in the list for later.' }).catch(() => null);
    await noteLaterJob(entry.jobId);
    await changeStoppedAutoTabs((stored) => { if (stored[tabId]) stored[tabId].givenBack = true; });
  }
}

// Jobs that were stopped: opened again only when no other job is ready (kept in this Chrome's storage).
const AUTO_LATER_KEY = 'qtsAutoApplyLaterJobs';
async function laterJobIds() {
  const stored = (await chrome.storage.local.get(AUTO_LATER_KEY).catch(() => ({})))[AUTO_LATER_KEY];
  return Array.isArray(stored) ? stored : [];
}
async function noteLaterJob(jobId) {
  if (!jobId) return;
  const ids = (await laterJobIds()).filter((id) => id !== jobId);
  await chrome.storage.local.set({ [AUTO_LATER_KEY]: [...ids, jobId].slice(-200) });
}
async function forgetLaterJob(jobId) {
  const ids = await laterJobIds();
  if (ids.includes(jobId)) await chrome.storage.local.set({ [AUTO_LATER_KEY]: ids.filter((id) => id !== jobId) });
}
const forgetStoppedAutoTab = (tabId) => changeStoppedAutoTabs((all) => { delete all[tabId]; });

/** The last 50 ends of Auto Apply applications here: when, which job, why, and whether the tab closed. */
let autoStopLogWrites = Promise.resolve();
function logAutoApplyStop({ attemptId, jobId, title, company, reason, tabClosed }) {
  const write = autoStopLogWrites.then(async () => {
    const log = (await chrome.storage.local.get(AUTO_STOP_LOG_KEY))[AUTO_STOP_LOG_KEY] || [];
    log.push({
      at: new Date().toISOString(), attemptId: attemptId || null, jobId: jobId || null,
      title: String(title || '').slice(0, 120), company: String(company || '').slice(0, 120),
      reason: String(reason || '').slice(0, 300), tabClosed: tabClosed === true,
    });
    await chrome.storage.local.set({ [AUTO_STOP_LOG_KEY]: log.slice(-50) });
  });
  autoStopLogWrites = write.catch(() => {});
  return write;
}

/**
 * A removed job's résumé and cover-letter PDFs are deleted from this PC as well (2026-11-21, as the
 * Jobs page's Remove does), through the Apply PDFs folder (read + write), whichever Chrome downloaded
 * them: each file is checked first; one that is not there is skipped. Without write access the job
 * stays removed and the Manager is told; nothing else is touched (deleteJobFiles: .pdf files only,
 * then their job folder only when empty).
 */
async function deleteRemovedJobPdfs(resumeFiles, company = '') {
  const files = Array.isArray(resumeFiles)
    ? resumeFiles.filter((file) => typeof file === 'string' && file && file.length <= 500).slice(0, 10)
    : [];
  if (!files.length) return { deleted: 0, missing: 0 };
  try {
    const saved = await self.__qtsScannerDocumentStore.getSetting(self.__qtsApplyLocalPdfs.SETTING_KEY);
    const result = await self.__qtsApplyLocalPdfs.deleteJobFiles(saved?.value || null, files);
    if (result?.ok) return result;
    await notifyApply(`${company ? `${company}: ` : ''}the job is removed; its résumé PDFs stay on this PC (${result?.error || 'allow read and write access in Apply PDFs folder'}).`);
  } catch (error) {
    console.warn('[QTS Apply] Could not delete the removed job\'s PDFs:', error);
    await notifyApply(`${company ? `${company}: ` : ''}the job is removed; its résumé PDFs could not be deleted from this PC.`);
  }
  return null;
}

/**
 * The Manager's Remove: the job row deleted by its hold (release "remove"); when the hold is gone, by
 * the job's id for this Manager (the Jobs page's rules: never one with a bid, one still making its
 * résumé, or another Manager's). Its PDFs are deleted too when they are on this PC (else skipped).
 * { ok } or { ok: false, message }.
 */
async function removeAutoJob(attemptId, jobId, company = '', reason = 'Removed by the Manager.') {
  const released = await workerApiRequest('POST', '/api/extension/apply/release', { attemptId, mode: 'remove', reason: String(reason).slice(0, 300) }).catch(() => null);
  if (released?.success === true) {
    await deleteRemovedJobPdfs(released.resumeFiles, company);
    return { ok: true };
  }
  const byId = jobId ? await workerApiRequest('POST', '/api/extension/apply/remove-job', { jobId }).catch(() => null) : null;
  if (byId?.success === true) {
    await deleteRemovedJobPdfs(byId.resumeFiles, company);
    return { ok: true };
  }
  return { ok: false, message: byId?.message || released?.message || 'QTS could not reach the server. Try again.' };
}

/** The buttons of a stopped application's panel (no application runs there any more). Null: not one. */
async function answerStoppedAutoTab(msg, sender) {
  const tabId = sender.tab?.id;
  const entry = tabId != null ? (await readStoppedAutoTabs())[tabId] : null;
  if (!entry || entry.attemptId !== msg.attemptId) return null;
  const close = async (reason) => {
    await forgetStoppedAutoTab(tabId);
    await logAutoApplyStop({ ...entry, reason, tabClosed: true });
    await releaseDebugger(tabId).catch(() => {});
    await chrome.tabs.remove(tabId).catch(() => {});
  };
  const showAgain = async (notice) => {
    const state = { ...entry.state, notice };
    await changeStoppedAutoTabs((all) => { if (all[tabId]) all[tabId].state = state; });
    await showReviewPanel(tabId, state).catch(() => {});
  };
  if (msg.action === 'submitted') {
    // The answers of every page of this application (the tabs it left too), this page's last.
    const byLabel = new Map();
    for (const answer of [...(entry.closedAnswers || []), ...(Array.isArray(msg.answers) ? msg.answers : [])]) {
      if (answer?.label && answer.value) byLabel.set(String(answer.label), String(answer.value));
    }
    const appliedAnswers = [...byLabel].map(([question, answer]) => ({ question: question.slice(0, 300), answer: answer.slice(0, 2000), source: 'manager' }));
    let saved = await workerApiRequest('POST', '/api/extension/apply/submitted', { attemptId: entry.attemptId, appliedAnswers }).catch(() => null);
    if (saved?.success) saved = await workerApiRequest('POST', '/api/extension/apply/result', { attemptId: entry.attemptId, submitted: true, removeJob: true, appliedAnswers }).catch(() => null);
    // The hold is gone (often why QTS stopped): the bid from the job itself, unless another Chrome submitted it.
    if (!saved?.success) saved = await workerApiRequest('POST', '/api/extension/apply/save-bid', { jobId: entry.jobId, appliedAnswers }).catch(() => null);
    if (!saved?.success) {
      await showAgain(`Not saved: ${saved?.message || 'QTS could not reach the server.'} Click Submitted again.`);
      return { ok: false, error: saved?.message || 'Not saved.' };
    }
    await close('Submitted after QTS stopped: the bid was saved.');
    return { ok: true };
  }
  if (msg.action === 'remove') {
    const removed = await removeAutoJob(entry.attemptId, entry.jobId, entry.company || '');
    if (!removed.ok) {
      await showAgain(`Not removed: ${removed.message}`);
      return { ok: false, error: removed.message };
    }
    for (const id of entry.childTabs || []) await chrome.tabs.remove(id).catch(() => {});
    await close('Removed by the Manager after QTS stopped.');
    return { ok: true };
  }
  // Fill again, Ask AI, Check (or Continue): the job taken up again in this tab, when it is still free.
  if (['fill_again', 'ask_ai', 'recheck', 'continue', 'continue_manual'].includes(msg.action)) {
    // Apply or Auto Apply running here: the job is taken up with the AI of the one running.
    const on = (await chrome.storage.local.get(EXTENSION_STATUS_KEY).catch(() => ({})));
    if (on[EXTENSION_STATUS_KEY] !== 'apply') {
      await showAgain('Apply is off in this Chrome: start Apply or Auto Apply from the QTS panel, then click Fill again here.');
      return { ok: false, error: 'Apply is off.' };
    }
    const reply = await workerApiRequest('POST', '/api/extension/apply/resume', { attemptId: entry.attemptId, jobId: entry.jobId }).catch(() => null);
    const application = reply?.success === true ? reply.application : null;
    if (!application) {
      await showAgain(`QTS could not take this job up again (${reply?.message || 'another Chrome holds it, or it is no longer in the list'}). Submitted or Give back.`);
      return { ok: false, error: 'Not taken up again.' };
    }
    await forgetStoppedAutoTab(tabId);
    await logAutoApplyStop({ ...entry, reason: 'Taken up again by the Manager (' + msg.action + ').', tabClosed: false });
    const record = {
      attemptId: application.attemptId, jobId: entry.jobId, tabId, browserSession: await self.__qtsAutoApply.browserSession(),
      step: entry.state?.step || 1, phase: 'resuming', apiFlow: true, startedAt: Date.now(), steps: [], closedAnswers: entry.closedAnswers || [],
    };
    self.__qtsAutoApply.run(application, self.__qtsApplyRecipes.recipeFor(application.job.url), record).catch(() => {});
    return { ok: true };
  }
  if (['give_back', 'cancel', 'skip', 'later'].includes(msg.action)) {
    // Give back: the job goes back exactly as it was (its hold, if any, ends); the tab closes.
    await workerApiRequest('POST', '/api/extension/apply/release', { attemptId: entry.attemptId, mode: 'drop', reason: 'Given back by the Manager after QTS stopped.' }).catch(() => null);
    await close('Given back by the Manager after QTS stopped.');
    return { ok: true };
  }
  return { ok: true };
}

// A stopped application's page loads again (a reload, the site's own link): its panel comes back.
chrome.tabs.onUpdated.addListener(async (tabId, change) => {
  if (change.status !== 'complete') return;
  const entry = (await readStoppedAutoTabs().catch(() => ({})))[tabId];
  if (entry) showReviewPanel(tabId, entry.state).catch(() => {});
});
// The Manager closed a stopped application's tab: nothing more to do there (its hold has ended).
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const entry = (await readStoppedAutoTabs().catch(() => ({})))[tabId];
  if (!entry) return;
  await forgetStoppedAutoTab(tabId);
  await logAutoApplyStop({ ...entry, reason: 'The Manager closed the tab after QTS stopped.', tabClosed: true });
});
// A restarted extension (updated, woken up) shows the stopped panels again; tabs that are gone are forgotten.
Promise.resolve().then(async () => {
  const all = await readStoppedAutoTabs();
  for (const [tabId, entry] of Object.entries(all)) {
    const tab = await getTab(Number(tabId));
    if (tab) await showReviewPanel(Number(tabId), entry.state).catch(() => {});
    else await forgetStoppedAutoTab(Number(tabId));
  }
}).catch(() => {});

globalThis.__qtsAutoApplyStopped = {
  keep: keepStoppedAutoTab,
  forget: forgetStoppedAutoTab,
  answer: answerStoppedAutoTab,
  log: logAutoApplyStop,
  STOPPED_KEY: AUTO_STOPPED_KEY,
  LOG_KEY: AUTO_STOP_LOG_KEY,
};
