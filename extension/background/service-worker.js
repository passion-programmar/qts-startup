// Background service worker — tab tracking, capture window, messages

importScripts(
  '../shared/page-exclusions.js',
  '../shared/job-page-detection.js',
  '../shared/text-language.js',
  '../shared/page-activity.js',
  '../shared/tab-ownership.js',
  '../shared/runtime-config.js',
  '../shared/application-flow.js',
  '../shared/job-detect.js',
  '../shared/job-detection-url-rules.js',
  '../shared/get-jd-save-payload.js',
  '../shared/get-jd-notifications.js',
  '../shared/get-jd-auto-retry.js',
  '../shared/category-hint.js',
  '../shared/bulk-job-reader.js',
  '../shared/api-prefetch.js',
  '../shared/custom-gpt.js',
  '../shared/chatgpt-url.js',
  '../shared/scanner-chatgpt.js',
  '../shared/generation-chatgpt.js',
  '../shared/auth-token-store.js',
  '../shared/account-auth-storage.js',
  '../shared/text-highlighting.js',
  '../shared/apply-session-store.js',
  '../shared/api-worker.js',
  '../shared/gpt-worker-handoff.js',
  '../shared/field-classifier.js',
  '../shared/candidate-matcher.js',
  '../shared/fill-policy.js',
  '../shared/auto-application-pipeline.js',
  '../shared/chatgpt-composer-handoff.js',
  '../shared/semantic-fields.js',
  '../shared/answer-identity.js',
  '../shared/answer-representations.js',
  '../shared/answer-meaning.js',
  '../shared/apply-answers.js',
  '../shared/apply-recipes.js',
  '../shared/apply-pdf.js',
  '../shared/apply-file-access.js',
  '../shared/apply-local-pdfs.js',
  '../shared/resume-folder.js',
  '../shared/scanner-document-store.js',
  '../shared/idle-pacing.js',
  '../shared/chrome-pdf.js',
  '../shared/resume-print-requests.js',
  '../shared/site-sessions.js',
  'apply-runner.js',
  'auto-apply-api.js',
  'auto-apply-runner.js',
  'auto-apply-checklist.js',
  'verification-mail.js',
  'bulk-add.js'
);

function isExtractablePageUrl(url) {
  if (!url || typeof url !== 'string') return false;
  try {
    const parsed = new URL(url);
    // QTS's résumé template pages, which this Chrome prints PDFs from, are never job pages.
    if (parsed.pathname.startsWith('/resume-templates/')) return false;
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function restrictedPageMessage(url) {
  if (!url) return 'No page URL available. Open a job listing tab first.';
  try {
    const protocol = new URL(url).protocol.replace(':', '');
    if (protocol === 'chrome' || protocol === 'chrome-extension' || protocol === 'edge' || protocol === 'about') {
      return 'Auto-extract works on web pages (http/https). Open a job listing tab, then click Refresh.';
    }
  } catch {
    // fall through
  }
  return 'This page cannot be auto-scraped. Open a job listing in your browser, or enter details manually.';
}

const capturePanelOpenPromisesByTab = new Map();
// Each Chrome has two switches: Get JD on/off, and a work slot for Generation or Apply (never both).
// EXTENSION_STATUS_KEY holds the work slot: 'generation', 'apply', 'cancel' while stopping, or null.
const EXTENSION_STATUS_KEY = 'qtsExtensionStatus';
const GET_JD_ON_KEY = 'qtsGetJdOn';
const WINDOWS_NOTIFICATIONS_KEY = 'qtsWindowsNotificationsEnabled';

async function showWindowsNotification(options, id = null) {
  const stored = await chrome.storage.local.get(WINDOWS_NOTIFICATIONS_KEY);
  if (stored[WINDOWS_NOTIFICATIONS_KEY] !== true || !chrome.notifications?.create) return false;
  await new Promise((resolve) => {
    if (id) chrome.notifications.create(id, options, () => resolve());
    else chrome.notifications.create(options, () => resolve());
  });
  return true;
}
const WORK_ITEMS_REQUEST_TIMEOUT_MS = 20000;
const GENERATION_IDLE_NOTICE_KEY = 'qtsGenerationIdleNoticeShown';
// Tabs and windows Generation or Apply opened; Get JD never touches them.
const tabOwnership = self.__qtsTabOwnership.createTabOwnership(chrome.storage.session);

async function isWorkflowTab(tabId, tab = null) {
  const windowId = tab?.windowId ?? (await getTab(tabId))?.windowId ?? null;
  return Boolean(await tabOwnership.ownerOf(tabId, windowId));
}
const GET_JD_RESULTS_KEY = 'qtsGetJdResults';
const GET_JD_NOTIFICATION_STATE_KEY = 'qtsGetJdNotificationState';
const MAX_GET_JD_PROFILE_SELECTION = 100;
const ACTIVE_GENERATION_JOB_KEY = 'qtsActiveGenerationJobId';
const GENERATION_BROWSER_STATE_KEY = 'qtsGenerationBrowserState';
// Concurrent Generation: a Chrome writes 2 résumés at once (2026-12-20, the Manager's choice; the
// server says how many), one "lane" per job, each with its own pinned ChatGPT tab. Lane 0 keeps the
// keys above, so one job at a time (an older server) works and is stored exactly as before; other
// lanes add ":<lane>" to them.
const GENERATION_MAX_LANES = 5;
const generationLaneJobKey = (lane = 0) => (lane ? `${ACTIVE_GENERATION_JOB_KEY}:${lane}` : ACTIVE_GENERATION_JOB_KEY);
const generationLaneStateKey = (lane = 0) => (lane ? `${GENERATION_BROWSER_STATE_KEY}:${lane}` : GENERATION_BROWSER_STATE_KEY);
const GENERATION_LANE_JOB_KEYS = Array.from({ length: GENERATION_MAX_LANES }, (_, lane) => generationLaneJobKey(lane));
const GENERATION_LANE_STATE_KEYS = Array.from({ length: GENERATION_MAX_LANES }, (_, lane) => generationLaneStateKey(lane));
/** The job ids the lanes of this Chrome are generating, from stored values (at most one per lane). */
const generationLaneJobIds = (stored) => GENERATION_LANE_JOB_KEYS
  .map((key) => stored?.[key]).filter((jobId) => typeof jobId === 'string' && jobId);
const GENERATION_NOTICE_KEY = 'qtsGenerationNotice';
const GENERATION_QUEUE_RUN_KEY = 'qtsGenerationQueueRun';
const GENERATION_PENDING_CANCEL_KEY = 'qtsPendingGenerationCancel';
const getJdInFlightTabs = new Set();
const getJdInFlightJobKeys = new Set();
const getJdLastPageByTab = new Map();
const launcherFocus = self.__qtsPageActivity.createLauncherFocus({
  chrome,
  // A tab opened before the extension was installed, updated or reloaded has none of the page
  // scripts: they are added when the tab is shown, the text highlighter too, so a signed-in Manager
  // sees highlights there without refreshing. (Added only here: a script answering messages in
  // every old tab would make each one look as if it already had its launcher.)
  mount: (tabId) => chrome.scripting.executeScript({ injectImmediately: true, target: { tabId, frameIds: [0] }, files: TOOLBAR_LAUNCHER_FILES }),
  eligible: async (tab) => isExtractablePageUrl(tab.url)
    && !getJdHelperTabs.has(tab.id)
    && !self.__qtsChromePdf.isPrintTab(tab.id)
    && !(await isWorkflowTab(tab.id, tab)),
});
const getJdNavigation = self.__qtsPageActivity.createNavigationMonitor({
  // (A tab opened while Get JD is on: its page counts as just opened.)
  chrome, evaluate: (tabId, url, documentId) => processGetJdPage(tabId, url, documentId, { opened: true }),
});
const generationInFlightTabs = new Set();
const generationCancellationByTab = new Map();
// The lanes running in this worker (0 = the first; more join when the claim says the Chrome runs several).
const generationLanesInFlight = new Set();
let generationCancellationRequest = null;
const generationHeartbeatOkAt = new Map();
// The server lease lasts 20 minutes, so brief heartbeat outages are safe to ride out.
const GENERATION_HEARTBEAT_GRACE_MS = 5 * 60 * 1000;
// How often a running Generation asks QTS whether it is still on (and renews its 5-minute hold)
// while it waits for ChatGPT or for downloads: each check is a server call with database work, so
// every 60 s (2026-11-27: was 20 s; first 3 s). A Manager's cancel on the QTS site is seen within a
// minute; a cancel in this Chrome stops it at once.
const GENERATION_SERVER_CHECK_MS = 60_000;
// With several lanes, how long a just-sent ChatGPT tab stays in front waiting for its message to show.
const GENERATION_SEND_SETTLE_MS = 20_000;
// A check asked for again sooner than this after one that succeeded (the back-to-back checks around
// "start", one before each downloaded file) is skipped: the job was still on a moment ago.
const GENERATION_CHECK_MIN_GAP_MS = 45_000;
// ChatGPT has this long from sending a prompt to finishing its answer (5 minutes, the Manager's choice 2026-11-19).
const GENERATION_ANSWER_MAX_WAIT_MS = 5 * 60 * 1000;
// An answer that finished with no text, or ChatGPT never starting, is retried in a fresh tab
// after these, instead of waiting out the 5 minutes.
const GENERATION_EMPTY_ANSWER_MS = 6000;
const GENERATION_NO_START_MS = 60 * 1000;
const GENERATION_STOPPED_EMPTY_MS = 15 * 1000;
// Without ChatGPT's copy button, an answer that stopped changing this long counts as finished.
const GENERATION_ANSWER_QUIET_MS = 3000;
// Saving ChatGPT's answer with QTS takes a second or two (a cold server a few more); a save that has
// had no reply for this long is sent again (saveGenerationAnswer).
const GENERATION_SAVE_TIMEOUT_MS = 30 * 1000;
// Every job gets a fresh ChatGPT chat (a new pinned tab at the Manager's ChatGPT address, so its
// project or GPT stays): no earlier candidate's résumé is ever in the conversation.
const GENERATION_JOBS_PER_CHATGPT_TAB = 5;
// A job that fails waits 10 min, then is tried once more by itself while Generation is on. When
// that try fails too, it stops (the Manager's choice, 2026-12-19): this Chrome skips the job until
// the Manager switches Generation on again, which gives stopped jobs a fresh start. Meanwhile the
// queue moves on to other jobs (the claim skips waiting and stopped jobs), so one job that keeps
// failing never holds up the rest. Kept in this Chrome's storage only.
const GENERATION_RETRIES_KEY = 'qtsGenerationRetries';
const GENERATION_RETRY_DELAYS_MS = [10 * 60_000];
// Tries in all (the first one and its retries); the job stops after the last of them fails.
const GENERATION_MAX_ATTEMPTS = GENERATION_RETRY_DELAYS_MS.length + 1;
// Entries for jobs not seen again within this time (deleted, generated elsewhere) are dropped;
// stopped jobs are kept until Generation is switched on again.
const GENERATION_RETRY_FORGET_MS = 7 * 24 * 60 * 60_000;

async function readGenerationRetries() {
  const stored = (await chrome.storage.local.get(GENERATION_RETRIES_KEY))[GENERATION_RETRIES_KEY];
  return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
}

/** The jobs still waiting for their next try, and the stopped ones: the claim skips them. */
async function waitingGenerationJobIds(now = Date.now()) {
  const retries = await readGenerationRetries();
  return Object.entries(retries)
    .filter(([id, entry]) => /^[0-9a-f-]{36}$/i.test(id) && (entry?.stopped === true || Number(entry?.nextAt) > now))
    .map(([id]) => id)
    .slice(0, 1000);
}

/** Records a failure; returns when the job is tried again, or null when it has stopped. */
async function scheduleGenerationRetry(jobId, reason, now = Date.now()) {
  const retries = await readGenerationRetries();
  for (const [id, entry] of Object.entries(retries)) {
    if (entry?.stopped !== true && now - Number(entry?.lastFailedAt || 0) > GENERATION_RETRY_FORGET_MS) delete retries[id];
  }
  const attempts = Number(retries[jobId]?.attempts || 0) + 1;
  const shortReason = String(reason || '').slice(0, 300);
  if (attempts >= GENERATION_MAX_ATTEMPTS) {
    retries[jobId] = { attempts, stopped: true, lastFailedAt: now, reason: shortReason };
  } else {
    retries[jobId] = { attempts, nextAt: now + GENERATION_RETRY_DELAYS_MS[attempts - 1], lastFailedAt: now, reason: shortReason };
  }
  await chrome.storage.local.set({ [GENERATION_RETRIES_KEY]: retries });
  return retries[jobId].stopped ? null : retries[jobId].nextAt;
}

/** Switching Generation on gives every stopped job a fresh start (jobs still waiting keep their wait). */
async function restartStoppedGenerationJobs() {
  const retries = await readGenerationRetries();
  const stopped = Object.keys(retries).filter((id) => retries[id]?.stopped === true);
  if (!stopped.length) return;
  for (const id of stopped) delete retries[id];
  await chrome.storage.local.set({ [GENERATION_RETRIES_KEY]: retries });
}

/** A delivered job needs no more tries (written only when it had a failure). */
async function clearGenerationRetry(jobId) {
  const retries = await readGenerationRetries();
  if (!retries[jobId]) return;
  delete retries[jobId];
  await chrome.storage.local.set({ [GENERATION_RETRIES_KEY]: retries });
}

function generationRetryTime(at) {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
const GENERATION_QUEUE_ALARM = 'qts-generation-queue';
let lastSourceTabId = null;
const lastAutoDetectKeyByTab = new Map();
const CAPTURE_PANEL_FILE = 'content/capture-panel.js';
const LAUNCHER_OPEN_TABS_KEY = 'qtsLauncherOpenTabs';
const detectGenerationByTab = new Map();
// The settings copies below are refreshed when the heartbeat's settings version changes (an add, edit
// or delete anywhere: settingsVersionChanged), and an edit made in this Chrome updates its copy at
// once; the time limit is only a fallback for a Chrome with no mode on (2026-11-28: it was 1 to 5
// minutes, and each refresh woke the database while the Manager only browsed job pages).
const SETTINGS_COPY_FALLBACK_TTL_MS = 6 * 60 * 60_000;
const GLOBAL_TEXT_HIGHLIGHT_REFRESH_TTL_MS = SETTINGS_COPY_FALLBACK_TTL_MS;
let globalTextHighlightRefreshPromise = null;
const PAGE_EXCLUSIONS_STORAGE_KEY = 'qtsManagerPageExclusions';
const PAGE_EXCLUSIONS_UPDATED_AT_KEY = 'qtsManagerPageExclusionsUpdatedAt';
const PAGE_EXCLUSIONS_MANAGER_ID_KEY = 'qtsManagerPageExclusionsManagerId';
const PAGE_EXCLUSIONS_REFRESH_TTL_MS = SETTINGS_COPY_FALLBACK_TTL_MS;
let pageExclusionsRefreshPromise = null;
const JOB_DETECTION_URL_RULES_STORAGE_KEY = 'qtsManagerJobDetectionUrlRules';
const JOB_DETECTION_URL_RULES_UPDATED_AT_KEY = 'qtsManagerJobDetectionUrlRulesUpdatedAt';
const JOB_DETECTION_URL_RULES_MANAGER_ID_KEY = 'qtsManagerJobDetectionUrlRulesManagerId';
// Super Admin's sites Get JD never reads; they come with the blocked URLs and share their cache.
const GET_JD_SKIP_SITES_STORAGE_KEY = 'qtsGetJdSkipSites';
function readGetJdSkipSitesResponse(result) {
  return Array.isArray(result?.skipSites)
    ? result.skipSites.filter((site) => typeof site === 'string' && site.length <= 200).slice(0, 300)
    : [];
}
const JOB_DETECTION_URL_RULES_REFRESH_TTL_MS = SETTINGS_COPY_FALLBACK_TTL_MS;
let jobDetectionUrlRulesRefreshPromise = null;
const MANAGER_FEATURES_STORAGE_KEY = 'qtsManagerExtensionFeatures';
const MANAGER_FEATURES_UPDATED_AT_KEY = 'qtsManagerExtensionFeaturesUpdatedAt';
const MANAGER_FEATURES_MANAGER_ID_KEY = 'qtsManagerExtensionFeaturesManagerId';
const MANAGER_FEATURES_REFRESH_TTL_MS = SETTINGS_COPY_FALLBACK_TTL_MS;
let managerFeaturesRefreshPromise = null;

async function getManagerExtensionFeatures(forceRefresh = false, localOnly = false) {
  const manager = await self.__qtsAccountAuth?.readWorkerSessionUser?.();
  if (!manager?.id || manager.role !== 'manager') {
    return { success: false, message: 'Sign in as a Manager to check extension permissions.' };
  }
  const stored = await chrome.storage.local.get([
    MANAGER_FEATURES_STORAGE_KEY,
    MANAGER_FEATURES_UPDATED_AT_KEY,
    MANAGER_FEATURES_MANAGER_ID_KEY,
  ]);
  const cached = stored[MANAGER_FEATURES_MANAGER_ID_KEY] === manager.id
    ? stored[MANAGER_FEATURES_STORAGE_KEY]
    : null;
  const updatedAt = Number(stored[MANAGER_FEATURES_UPDATED_AT_KEY] || 0);
  const fresh = cached && updatedAt > 0 && Date.now() - updatedAt < MANAGER_FEATURES_REFRESH_TTL_MS;
  if (localOnly) return { success: Boolean(cached), features: cached || {}, cached: true };
  if (!forceRefresh && fresh) return { success: true, features: cached, cached: true };
  if (!forceRefresh && cached) {
    fetchManagerExtensionFeatures().catch((error) => {
      console.warn('[QTS extension] Could not refresh Manager permissions:', error);
    });
    return { success: true, features: cached, cached: true, stale: true };
  }
  return fetchManagerExtensionFeatures();
}

// (2026-12-11) The Manager's own QTS address (Super Admin › Managers › Hosting link): a copy of QTS on the
// same database, so this sign-in works there too. The extension moves to it only after it answered
// for this sign-in; otherwise it stays where it is and the panel shows a Configuration Error.
// undefined (an older server that does not send it) changes nothing; null = the built-in address.
const SERVER_CONFIG_ERROR_KEY = 'qtsServerConfigError';
async function applyAssignedServer(assigned) {
  if (assigned === undefined) return { ok: true };
  const config = self.__qtsRuntimeConfig;
  const current = await config.getServerUrl();
  if (config.getEnvironmentForServerUrl(current) === 'local') return { ok: true };
  const want = assigned ? String(assigned).trim().replace(/\/+$/, '') : config.DEFAULT_SERVER_URL;
  let wantOk = false;
  try { const url = new URL(want); wantOk = url.protocol === 'https:' && config.normalizeServerUrl(want) === url.origin; } catch { wantOk = false; }
  const fail = async (detail) => {
    const error = `Configuration Error: the QTS address assigned to you (${want}) ${detail}. Ask your Super Admin to check your hosting link.`;
    await chrome.storage.local.set({ [SERVER_CONFIG_ERROR_KEY]: { error, at: Date.now() } });
    return { ok: false, error };
  };
  if (!wantOk) return fail('is not a valid https address');
  if (want === current) {
    await chrome.storage.local.remove(SERVER_CONFIG_ERROR_KEY);
    return { ok: true };
  }
  const token = await self.__qtsAccountAuth?.getWorkerAuthToken?.();
  let answered = false;
  try {
    const response = await fetch(`${want}/api/extension/features/me`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    });
    const body = await response.json().catch(() => null);
    answered = response.ok && body?.success === true;
  } catch {
    answered = false;
  }
  if (!answered) return fail("can't be reached");
  await chrome.storage.local.set({ [config.SERVER_URL_STORAGE_KEY]: want });
  await chrome.storage.local.remove(SERVER_CONFIG_ERROR_KEY);
  console.info('[QTS extension] Moved to the assigned QTS address:', want);
  return { ok: true, moved: true };
}

async function fetchManagerExtensionFeatures() {
  if (managerFeaturesRefreshPromise) return managerFeaturesRefreshPromise;
  managerFeaturesRefreshPromise = (async () => {
    const manager = await self.__qtsAccountAuth?.readWorkerSessionUser?.();
    if (!manager?.id || manager.role !== 'manager') {
      return { success: false, message: 'Sign in as a Manager to check extension permissions.' };
    }
    const result = await workerApiRequest('GET', '/api/extension/features/me');
    if (result.success !== true || !result.features) return result;
    await applyAssignedServer(result.features.serverUrl).catch(() => {});
    await chrome.storage.local.set({
      [MANAGER_FEATURES_STORAGE_KEY]: result.features,
      [MANAGER_FEATURES_UPDATED_AT_KEY]: Date.now(),
      [MANAGER_FEATURES_MANAGER_ID_KEY]: manager.id,
    });
    return result;
  })();
  try {
    return await managerFeaturesRefreshPromise;
  } finally {
    managerFeaturesRefreshPromise = null;
  }
}

async function getManagerChatGptUrl() {
  const result = await getManagerExtensionFeatures(true);
  if (result.success !== true || !result.features) {
    throw new Error(result.message || 'Could not load the Manager ChatGPT URL setting.');
  }
  const configured = result.features.chatGptUrl;
  if (configured == null || configured === '') return self.__qtsChatGptUrl.DEFAULT_URL;
  const normalized = self.__qtsChatGptUrl.normalize(configured);
  if (!normalized) throw new Error('The saved ChatGPT URL is invalid. Ask your QTS administrator to correct it.');
  return normalized;
}

async function fetchManagerPageExclusions() {
  if (pageExclusionsRefreshPromise) return pageExclusionsRefreshPromise;
  pageExclusionsRefreshPromise = (async () => {
    const manager = await self.__qtsAccountAuth?.readWorkerSessionUser?.();
    if (!manager?.id || manager.role !== 'manager') {
      return {
        success: true,
        managerId: null,
        canManagePageExclusions: false,
        exclusions: [],
      };
    }
    const result = await workerApiRequest('GET', '/api/extension/page-exclusions');
    if (result.success !== true || !Array.isArray(result.exclusions)) return result;
    const exclusions = result.exclusions.filter((entry) =>
      entry && typeof entry.id === 'string' && typeof entry.url === 'string',
    );
    await chrome.storage.local.set({
      [PAGE_EXCLUSIONS_STORAGE_KEY]: exclusions,
      [PAGE_EXCLUSIONS_UPDATED_AT_KEY]: Date.now(),
      [PAGE_EXCLUSIONS_MANAGER_ID_KEY]: manager.id,
      qtsCanManagePageExclusions: result.canManagePageExclusions === true,
    });
    return { ...result, exclusions };
  })();
  try {
    return await pageExclusionsRefreshPromise;
  } finally {
    pageExclusionsRefreshPromise = null;
  }
}

async function getManagerPageExclusions() {
  const manager = await self.__qtsAccountAuth?.readWorkerSessionUser?.();
  if (!manager?.id || manager.role !== 'manager') {
    const stored = await chrome.storage.local.get([
      PAGE_EXCLUSIONS_STORAGE_KEY,
      PAGE_EXCLUSIONS_MANAGER_ID_KEY,
    ]);
    return {
      success: true,
      managerId: stored[PAGE_EXCLUSIONS_MANAGER_ID_KEY] || null,
      canManagePageExclusions: false,
      exclusions: Array.isArray(stored[PAGE_EXCLUSIONS_STORAGE_KEY])
        ? stored[PAGE_EXCLUSIONS_STORAGE_KEY]
        : [],
      cached: true,
    };
  }
  const stored = await chrome.storage.local.get([
    PAGE_EXCLUSIONS_STORAGE_KEY,
    PAGE_EXCLUSIONS_UPDATED_AT_KEY,
    PAGE_EXCLUSIONS_MANAGER_ID_KEY,
    'qtsCanManagePageExclusions',
  ]);
  const cached = stored[PAGE_EXCLUSIONS_MANAGER_ID_KEY] === manager.id
    && Array.isArray(stored[PAGE_EXCLUSIONS_STORAGE_KEY])
    ? stored[PAGE_EXCLUSIONS_STORAGE_KEY]
    : null;
  const updatedAt = Number(stored[PAGE_EXCLUSIONS_UPDATED_AT_KEY] || 0);
  const fresh = cached && updatedAt > 0 && Date.now() - updatedAt < PAGE_EXCLUSIONS_REFRESH_TTL_MS;
  if (fresh) {
    return {
      success: true,
      managerId: manager.id,
      canManagePageExclusions: stored.qtsCanManagePageExclusions === true,
      exclusions: cached,
      cached: true,
    };
  }
  if (cached) {
    fetchManagerPageExclusions().catch((error) => {
      console.warn('[QTS job-page detection] Could not refresh detection keywords:', error);
    });
    return {
      success: true,
      managerId: manager.id,
      canManagePageExclusions: stored.qtsCanManagePageExclusions === true,
      exclusions: cached,
      cached: true,
      stale: true,
    };
  }
  return fetchManagerPageExclusions();
}

async function savePageExclusionsResponse(result) {
  if (result.success !== true || !Array.isArray(result.exclusions)) return result;
  const manager = await self.__qtsAccountAuth?.readWorkerSessionUser?.();
  if (!manager?.id || result.managerId !== manager.id) {
    return { success: false, message: 'The page exclusion response belongs to a different Manager.' };
  }
  const exclusions = result.exclusions.filter((entry) =>
    entry && typeof entry.id === 'string' && typeof entry.url === 'string',
  );
  await chrome.storage.local.set({
    [PAGE_EXCLUSIONS_STORAGE_KEY]: exclusions,
    [PAGE_EXCLUSIONS_UPDATED_AT_KEY]: Date.now(),
    [PAGE_EXCLUSIONS_MANAGER_ID_KEY]: manager.id,
    qtsCanManagePageExclusions: result.canManagePageExclusions === true,
  });
  return { ...result, exclusions };
}

async function refreshManagerJobDetectionUrlRules() {
  if (jobDetectionUrlRulesRefreshPromise) return jobDetectionUrlRulesRefreshPromise;
  jobDetectionUrlRulesRefreshPromise = (async () => {
    const manager = await self.__qtsAccountAuth?.readWorkerSessionUser?.();
    if (!manager?.id || manager.role !== 'manager') {
      return { success: false, message: 'Sign in as a Manager to load job-detection URL rules.' };
    }
    const result = await workerApiRequest('GET', '/api/extension/job-detection-url-rules');
    if (result.success !== true || result.managerId !== manager.id || !Array.isArray(result.rules)) {
      return result.success === true
        ? { success: false, message: 'The URL-rule response belongs to a different Manager.' }
        : result;
    }
    const rules = result.rules.filter((entry) =>
      entry && typeof entry.id === 'string' && typeof entry.url === 'string',
    );
    await chrome.storage.local.set({
      [JOB_DETECTION_URL_RULES_STORAGE_KEY]: rules,
      [JOB_DETECTION_URL_RULES_UPDATED_AT_KEY]: Date.now(),
      [JOB_DETECTION_URL_RULES_MANAGER_ID_KEY]: manager.id,
      qtsCanManageJobDetectionUrlRules: result.canManageJobDetectionUrlRules === true,
      [GET_JD_SKIP_SITES_STORAGE_KEY]: readGetJdSkipSitesResponse(result),
    });
    return { ...result, rules };
  })();
  try {
    return await jobDetectionUrlRulesRefreshPromise;
  } finally {
    jobDetectionUrlRulesRefreshPromise = null;
  }
}

async function getCachedManagerJobDetectionUrlRules(localOnly = false) {
  const manager = await self.__qtsAccountAuth?.readWorkerSessionUser?.();
  if (!manager?.id || manager.role !== 'manager') return [];
  const stored = await chrome.storage.local.get([
    JOB_DETECTION_URL_RULES_STORAGE_KEY,
    JOB_DETECTION_URL_RULES_UPDATED_AT_KEY,
    JOB_DETECTION_URL_RULES_MANAGER_ID_KEY,
  ]);
  const managerMatches = stored[JOB_DETECTION_URL_RULES_MANAGER_ID_KEY] === manager.id;
  const cachedRules = managerMatches && Array.isArray(stored[JOB_DETECTION_URL_RULES_STORAGE_KEY])
    ? stored[JOB_DETECTION_URL_RULES_STORAGE_KEY]
    : [];
  const cacheUpdatedAt = Number(stored[JOB_DETECTION_URL_RULES_UPDATED_AT_KEY]) || 0;
  if (localOnly) return cachedRules;
  if (managerMatches && cacheUpdatedAt > 0
    && Date.now() - cacheUpdatedAt < JOB_DETECTION_URL_RULES_REFRESH_TTL_MS) {
    return cachedRules;
  }

  const result = await refreshManagerJobDetectionUrlRules();
  if (result.success === true && Array.isArray(result.rules)) return result.rules;
  if (managerMatches) {
    console.warn(
      '[QTS Get JD] Could not refresh database URL rules; using the Manager-scoped cached rules.',
      result.message || 'Unknown URL-rule refresh error.',
    );
    return cachedRules;
  }
  console.warn(
    '[QTS extension] Could not load the Manager blocked-URL rules.',
    result.message || 'Unknown URL-rule refresh error.',
  );
  return [];
}

function isManagerBlockedUrl(url, rules) {
  return rules.some((rule) =>
    self.__qtsJobDetectionUrlRules.jobDetectionUrlRuleMatches(url, rule.url),
  );
}

async function isPageBlockedForManager(url, localOnly = false) {
  return isManagerBlockedUrl(url, await getCachedManagerJobDetectionUrlRules(localOnly));
}

const JOB_PAGE_TEXT_FILE = 'shared/job-page-text.js';

// Job boards that companies embed in their own careers pages.
const JOB_BOARD_FRAME_HOST = /(?:^|\.)(?:greenhouse\.io|lever\.co|ashbyhq\.com|myworkdayjobs\.com|myworkdaysite\.com|icims\.com|jobvite\.com|smartrecruiters\.com|workable\.com|recruitee\.com|teamtailor\.com|bamboohr\.com|breezy\.hr|applytojob\.com|personio\.(?:de|com)|rippling\.com)$/i;
const JOB_BOARD_FRAME_MIN_TEXT = 300;
// A description page read in place of an apply form must hold more than a form would.
const APPLY_DESCRIPTION_MIN_TEXT = 500;

async function readJobTextInFrames(tabId, frameIds, original = false) {
  const target = { tabId, frameIds };
  await chrome.scripting.executeScript({ injectImmediately: true, target, files: [JOB_PAGE_TEXT_FILE] });
  const results = await chrome.scripting.executeScript({ injectImmediately: true,
    target,
    func: (strict) => {
      if (!strict) return String(globalThis.__qtsReadJobPageText?.() || document.body?.innerText || '');
      try { return { text: globalThis.__qtsReadOriginalJobDescription(), error: '' }; }
      catch (error) { return { text: '', error: String(error?.message || error) }; }
    },
    args: [original],
  });
  return (results || []).map((entry) => {
    if (original && entry?.result?.error) throw new Error(entry.result.error);
    return String((original ? entry?.result?.text : entry?.result) || '');
  });
}

// The text of embedded job-board frames that the page itself does not already repeat.
async function readJobBoardFrameText(tabId, pageText, original = false) {
  const frames = await chrome.webNavigation.getAllFrames({ tabId }).catch(() => null);
  const frameIds = (frames || [])
    .filter((frame) => {
      if (frame.frameId === 0) return false;
      try {
        return JOB_BOARD_FRAME_HOST.test(new URL(frame.url).hostname);
      } catch {
        return false;
      }
    })
    .map((frame) => frame.frameId);
  if (!frameIds.length) return '';
  const compact = (value) => value.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const pageCompact = compact(pageText);
  const texts = original ? await readJobTextInFrames(tabId, frameIds, true) : await readJobTextInFrames(tabId, frameIds).catch(() => []);
  return texts
    .filter((text) => text.length >= JOB_BOARD_FRAME_MIN_TEXT && !pageCompact.includes(compact(text).slice(0, 200)))
    .join('\n\n');
}

// The job's text, shown or collapsed, without the site's header, footer, menus, or cookie banners,
// with any embedded job board's text after it.
async function readVisiblePageText(tabId, original = false, { waited = false } = {}) {
  if (!waited) await waitForJobText(tabId);
  let pageText = '', pageError;
  try { [pageText = ''] = await readJobTextInFrames(tabId, [0], original); }
  catch (error) {
    if (!original || /100,000-character limit/.test(String(error?.message || error))) throw error;
    pageError = error;
  }
  const frameText = await readJobBoardFrameText(tabId, pageText, original);
  if (!frameText && pageError) throw pageError;
  return frameText ? `${pageText}\n\nJob from the embedded job board:\n${frameText}` : pageText;
}

// (2026-12-24, the Manager) The visible job in a tab: its page and any embedded job board read as a person
// sees them (Show more opened, a logo by its name, nothing hidden), with each one's candidate titles and
// company names. null when nothing could be read.
const VISIBLE_JOB_MIN_TEXT = 300;
async function readVisibleJobInTab(tabId) {
  await waitForJobText(tabId);
  const read = async (frameIds) => {
    const target = { tabId, frameIds };
    await chrome.scripting.executeScript({ injectImmediately: true, target, files: [JOB_PAGE_TEXT_FILE] }).catch(() => {});
    const results = await chrome.scripting.executeScript({ target, func: () => globalThis.__qtsReadVisibleJob?.() || null }).catch(() => []);
    return (results || []).map((entry) => entry?.result).filter((job) => job && typeof job.text === 'string');
  };
  const [page = null] = await read([0]);
  const boardFrameIds = async () => ((await chrome.webNavigation.getAllFrames({ tabId }).catch(() => null)) || []).filter((frame) => {
    if (frame.frameId === 0) return false;
    try { return JOB_BOARD_FRAME_HOST.test(new URL(frame.url).hostname); } catch { return false; }
  }).map((frame) => frame.frameId).slice(0, 3);
  // A job board the page shows in a frame that is still loading (or drawing its job): looked at again
  // for a few seconds, until the job's text shows.
  const boardPending = async () => (await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] },
    func: (source) => [...document.querySelectorAll('iframe[src]')].some((frame) => { try { return new RegExp(source, 'i').test(new URL(frame.src).hostname); } catch { return false; } }),
    args: [JOB_BOARD_FRAME_HOST.source] }).catch(() => []))?.[0]?.result === true;
  let boards = [];
  for (let waited = 0; ; waited += 800) {
    const boardIds = await boardFrameIds();
    boards = boardIds.length ? await read(boardIds) : [];
    if (boards.some((b) => b.text.length >= VISIBLE_JOB_MIN_TEXT) || waited >= 8000) break;
    if (!boardIds.length && !(await boardPending())) break;
    await sleep(800);
  }
  if (!page && !boards.length) return null;
  return { page: page || { text: '', titles: [], companies: [] }, boards };
}

// Pages that build the job with scripts (Workable) show only their cookie banner for a few seconds
// before the job appears. The job reader leaves the banner out, so while it finds almost nothing,
// wait for the job instead of sending Gemini the banner. A page with an embedded job board does not
// wait: its job is read from the frame.
const JOB_TEXT_WAIT_MS = 12_000;

async function waitForJobText(tabId) {
  const target = { tabId, frameIds: [0] };
  const deadline = Date.now() + JOB_TEXT_WAIT_MS;
  await chrome.scripting.executeScript({ injectImmediately: true, target, files: [JOB_PAGE_TEXT_FILE] }).catch(() => {});
  for (;;) {
    const [result] = await chrome.scripting.executeScript({ injectImmediately: true,
      target,
      func: (frameHostSource) => {
        const frameHost = new RegExp(frameHostSource, 'i');
        const hasJobBoardFrame = [...document.querySelectorAll('iframe[src]')].some((frame) => {
          try {
            return frameHost.test(new URL(frame.src).hostname);
          } catch {
            return false;
          }
        });
        return { length: String(globalThis.__qtsReadJobPageText?.() || '').length, hasJobBoardFrame };
      },
      args: [JOB_BOARD_FRAME_HOST.source],
    }).catch(() => []);
    const state = result?.result;
    if (!state || state.hasJobBoardFrame || state.length >= JOB_BOARD_FRAME_MIN_TEXT || Date.now() > deadline) return;
    // Looked at often, so the job is read as soon as its text shows rather than after the page loads.
    await sleep(300);
  }
}

// Background tabs Get JD opens to read a description page; Get JD itself never runs in them.
const getJdHelperTabs = new Set();
const HELPER_TAB_LOAD_TIMEOUT_MS = 15_000;

// Reads a page that builds its job with scripts (Workable) in a background tab next to the job tab,
// then closes that tab.
async function readJobTextInBackgroundTab(openerTab, url) {
  let helperTabId = null;
  try {
    const helper = await chrome.tabs.create({
      url,
      active: false,
      windowId: openerTab.windowId,
      index: openerTab.index + 1,
      openerTabId: openerTab.id,
    });
    helperTabId = helper.id;
    getJdHelperTabs.add(helperTabId);
    const deadline = Date.now() + HELPER_TAB_LOAD_TIMEOUT_MS;
    while ((await getTab(helperTabId))?.status !== 'complete') {
      if (Date.now() > deadline) return '';
      await sleep(250);
    }
    const target = { tabId: helperTabId, frameIds: [0] };
    await chrome.scripting.executeScript({ injectImmediately: true, target, func: waitForPageToSettleInPage, args: [700, 6000] });
    await waitForJobText(helperTabId);
    const [text = ''] = await readJobTextInFrames(helperTabId, [0], true);
    return text;
  } catch (error) {
    if (/100,000-character limit/.test(String(error?.message || error))) throw error;
    return '';
  } finally {
    if (helperTabId != null) {
      await chrome.tabs.remove(helperTabId).catch(() => {});
      getJdHelperTabs.delete(helperTabId);
    }
  }
}

// Bulk add (2026-12-22): a job page that shows its job only in a browser is opened in a hidden
// background tab next to the Bulk add page, read the way Get JD reads a page (its title, company and
// the job's text, embedded job boards included), and closed. Get JD itself never runs in that tab.
async function readJobInHiddenTab(openerTabId, url) {
  const opener = openerTabId == null ? null : await getTab(openerTabId).catch(() => null);
  let helperTabId = null;
  try {
    const helper = await chrome.tabs.create({
      url,
      active: false,
      ...(opener ? { windowId: opener.windowId, index: opener.index + 1, openerTabId: opener.id } : {}),
    });
    helperTabId = helper.id;
    getJdHelperTabs.add(helperTabId);
    const deadline = Date.now() + HELPER_TAB_LOAD_TIMEOUT_MS;
    while ((await getTab(helperTabId))?.status !== 'complete' && Date.now() < deadline) await sleep(250);
    const target = { tabId: helperTabId, frameIds: [0] };
    await chrome.scripting.executeScript({ injectImmediately: true, target, func: waitForPageToSettleInPage, args: [700, 6000] }).catch(() => {});
    // (2026-12-24) The visible job first (Show more opened, a logo by its name, nothing hidden); the page
    // text as before when it gives almost nothing.
    const visible = await readVisibleJobInTab(helperTabId).catch(() => null);
    const visibleText = visible ? self.__qtsBulkJobReader.visibleJobOf(visible.page, visible.boards, url).text.trim() : '';
    const description = visibleText.length >= VISIBLE_JOB_MIN_TEXT ? visibleText : (await readVisiblePageText(helperTabId, false, { waited: Boolean(visible) }).catch(() => '')).trim();
    const extraction = await extractJobFromTab(helperTabId, { requireCompany: false }).catch(() => ({}));
    const pageUrl = (await getTab(helperTabId))?.url || url;
    const details = extraction?.data ? normalizeDetectedJobData(extraction.data, pageUrl) : {};
    // The page's other names for the job and the company: Bulk add checks them against the job text.
    // (2026-12-22) A job shown in an embedded job board (iframe): that frame's address and headings too,
    // so Bulk add can read the board's own job data and check the title against the job inside it.
    const readNames = () => {
      const meta = (name) => document.querySelector(`meta[property="${name}"],meta[name="${name}"]`)?.content || '';
      return {
        titles: [meta('og:title'), document.title, ...[...document.querySelectorAll('h1,h2')].slice(0, 8).map((h) => h.innerText)]
          .map((t) => String(t || '').replace(/\s+/g, ' ').trim()).filter(Boolean),
        siteName: meta('og:site_name').trim(),
      };
    };
    const names = (await chrome.scripting.executeScript({ target, func: readNames }).catch(() => []))?.[0]?.result || {};
    const boardFrames = ((await chrome.webNavigation.getAllFrames({ tabId: helperTabId }).catch(() => null)) || [])
      .filter((frame) => {
        if (frame.frameId === 0) return false;
        try { return JOB_BOARD_FRAME_HOST.test(new URL(frame.url).hostname); } catch { return false; }
      }).slice(0, 3);
    const frameNames = boardFrames.length
      ? (await chrome.scripting.executeScript({ target: { tabId: helperTabId, frameIds: boardFrames.map((f) => f.frameId) }, func: readNames }).catch(() => []))
        .flatMap((result) => result?.result?.titles || [])
      : [];
    return {
      url: pageUrl,
      frameUrls: boardFrames.map((frame) => frame.url),
      // Headings inside the job board first: there, the job's own title is the main heading. The visible
      // job's candidates lead (shown headings only).
      titles: [...new Set([...(visible?.boards || []).flatMap((b) => b.titles || []), ...(visible?.page?.titles || []), ...frameNames, ...(Array.isArray(names.titles) ? names.titles : [])])].slice(0, 16),
      companies: [...new Set([...(visible?.boards || []).flatMap((b) => b.companies || []), ...(visible?.page?.companies || [])])].slice(0, 10),
      siteName: String(names.siteName || ''),
      title: String(details.title || visible?.boards?.[0]?.title || visible?.page?.title || '').trim(),
      company: String(details.company || visible?.boards?.[0]?.company || visible?.page?.company || '').trim(),
      location: String(details.location || '').trim(),
      workplaceType: String(details.workplaceType || '').trim(),
      employmentType: String(details.employmentType || '').trim(),
      description: description.slice(0, 100_000),
    };
  } catch {
    return null;
  } finally {
    if (helperTabId != null) {
      await chrome.tabs.remove(helperTabId).catch(() => {});
      getJdHelperTabs.delete(helperTabId);
    }
  }
}

// Get JD's job text. An apply-form page (Lever, Workable, PeopleForce) is read from its description
// page instead: fetched in place when the site sends the job in its HTML, otherwise loaded in a
// background tab. applyFormOnly says neither worked, with the description's address to open.
async function readGetJdJobText(tabId, url) {
  const descriptionUrl = self.__qtsJobPageDetection.descriptionUrlForApplyPage(url);
  if (descriptionUrl) {
    const target = { tabId, frameIds: [0] };
    await chrome.scripting.executeScript({ injectImmediately: true, target, files: [JOB_PAGE_TEXT_FILE] });
    const [result] = await chrome.scripting.executeScript({ injectImmediately: true,
      target,
      func: async (address) => {
        try { return { text: await globalThis.__qtsReadJobPageTextFrom(address, true), error: '' }; }
        catch (error) { return { text: '', error: String(error?.message || error) }; }
      },
      args: [descriptionUrl],
    }).catch(() => []);
    if (/100,000-character limit/.test(result?.result?.error || '')) throw new Error(result.result.error);
    let descriptionText = String(result?.result?.text || '');
    if (descriptionText.length < APPLY_DESCRIPTION_MIN_TEXT) {
      const tab = await getTab(tabId);
      if (tab) descriptionText = await readJobTextInBackgroundTab(tab, descriptionUrl);
    }
    if (descriptionText.length >= APPLY_DESCRIPTION_MIN_TEXT) {
      return { text: descriptionText, descriptionUrl, applyFormOnly: false };
    }
    return { text: '', descriptionUrl, applyFormOnly: true };
  }
  // (2026-12-24) The visible job first (its heading, company and logo, and the whole description); the
  // description reader as before when it gives almost nothing.
  const visible = await readVisibleJobInTab(tabId).catch(() => null);
  if (visible) {
    const { text } = self.__qtsBulkJobReader.visibleJobOf(visible.page, visible.boards, url);
    if (text.trim().length >= VISIBLE_JOB_MIN_TEXT) {
      if (text.length > 100_000) throw new Error('The original job description exceeds the 100,000-character limit. Nothing was truncated or saved.');
      return { text, descriptionUrl: '', applyFormOnly: false, visible };
    }
  }
  // (The visible reader already waited for the job's text: not again.)
  return { text: await readVisiblePageText(tabId, true, { waited: Boolean(visible) }), descriptionUrl: '', applyFormOnly: false, visible };
}

// Runs in the page. Resolves once the DOM has been quiet for quietMs (or after maxMs),
// so single-page sites have rendered the job before it is read. Given the token of the tab's last
// check, it resolves whether the page is still exactly as that check read it (no settling when
// quietMs is 0); see collectWatchedJobPageSnapshotInPage.
function waitForPageToSettleInPage(quietMs, maxMs, token = null) {
  const settled = () => {
    if (token == null) return true;
    const watch = globalThis.__qtsJobPageWatch;
    return Boolean(watch && watch.token === token && !watch.changed && watch.url === location.href);
  };
  if (!quietMs) return settled();
  return new Promise((resolve) => {
    let quietTimer = null;
    let finished = false;
    const observer = new MutationObserver(() => {
      clearTimeout(quietTimer);
      quietTimer = setTimeout(finish, quietMs);
    });
    function finish() {
      if (finished) return;
      finished = true;
      observer.disconnect();
      clearTimeout(quietTimer);
      clearTimeout(maxTimer);
      resolve(settled());
    }
    const maxTimer = setTimeout(finish, maxMs);
    observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    quietTimer = setTimeout(finish, quietMs);
  });
}

// Runs in the page, after JOB_PAGE_TEXT_FILE. Collects the job text, the visible text (closed-posting
// notices count only when shown), and the structural job signals.
function collectJobPageSnapshotInPage() {
  return globalThis.__qtsJobPageDetection.inspectJobPage();
}

async function readJobPageSnapshot(tabId, settle = null) {
  const target = { tabId, frameIds: [0] };
  if (settle?.quietMs) await chrome.scripting.executeScript({ injectImmediately: true, target, func: waitForPageToSettleInPage, args: [settle.quietMs, settle.maxMs] });
  await chrome.scripting.executeScript({ injectImmediately: true, target, files: ['shared/job-page-detection.js'] });
  const [result] = await chrome.scripting.executeScript({ injectImmediately: true, target, func: collectJobPageSnapshotInPage });
  return result?.result || null;
}

async function evaluateJobPageForManager(tabId, settle = null) {
  const snapshot = await readJobPageSnapshot(tabId, settle);
  if (!snapshot) return null;
  return { ...self.__qtsJobPageDetection.evaluateJobPage(snapshot), identity: snapshot.identity };
}

// After a job-page check the page watches itself until its first change, so the check's retries,
// and the highlighter's and Get JD's checks of the same page, reuse that answer while nothing has
// changed: a page that is not a job is read once instead of on every retry. The watch lasts longer
// than the ~10 s of retries (GET_JD_DETECTION_ATTEMPTS), then stops by itself.
const JOB_PAGE_WATCH_MS = 15_000;
const lastJobPageCheckByTab = new Map();

// Runs in the page, after the detection file, with the new check's token. What a check reads only
// changes with the page's elements, text or attributes, a stylesheet loading or the ready state
// (text inside shadow roots is not part of innerText); the first such change ends the watch.
// QTS's own additions change nothing it reads: panel hosts keep their content in shadow roots, the
// dock styles only pad the page's body, and the data-qts-* flags on <html> only switch those styles.
function collectWatchedJobPageSnapshotInPage(token, watchMs) {
  const snapshot = globalThis.__qtsJobPageDetection.inspectJobPage();
  globalThis.__qtsJobPageWatch?.stop();
  const watch = { token, url: location.href, changed: false };
  const OWN = '[data-qts-page-launcher],[data-qts-page-toast],[data-qts-get-jd-ui],[data-qts-apply-review],'
    + '[data-qts-menu-dock],[data-qts-apply-dock],[data-qts-auto-apply-dock],'
    + '[data-qts-get-jd-dock-style],[data-qts-tab-mark]';
  const own = (node) => node?.nodeType === Node.ELEMENT_NODE && node.matches(OWN);
  const pageChanged = (record) => {
    if (own(record.target)) return false;
    if (record.type === 'attributes') {
      return !(record.target === document.documentElement && record.attributeName?.startsWith('data-qts-'));
    }
    if (record.type === 'characterData') return !own(record.target.parentElement);
    return ![...record.addedNodes, ...record.removedNodes].every(own);
  };
  const observer = new MutationObserver((records) => { if (records.some(pageChanged)) outdated(); });
  const stylesheetLoaded = (event) => {
    if (event.target?.localName === 'link' && /\bstylesheet\b/i.test(event.target.rel || '')) outdated();
  };
  const timer = setTimeout(() => outdated(), watchMs);
  function outdated() {
    watch.changed = true;
    watch.stop();
  }
  watch.stop = () => {
    observer.disconnect();
    clearTimeout(timer);
    document.removeEventListener('readystatechange', outdated);
    document.removeEventListener('load', stylesheetLoaded, true);
  };
  observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true });
  document.addEventListener('readystatechange', outdated);
  document.addEventListener('load', stylesheetLoaded, true);
  globalThis.__qtsJobPageWatch = watch;
  return snapshot;
}

// A check of the tab's page that reuses the tab's last check while the page has not changed since;
// otherwise (another address, a new document, any change) the page is read again. The highlighter
// and Get JD retry on the same schedule, so two of their tries often start together: a try joins
// an identical one (same address and settling) started at most JOB_PAGE_SHARE_MS before.
const JOB_PAGE_SHARE_MS = 100;
const jobPageChecksInFlight = new Map();
async function evaluateJobPageUnlessUnchanged(tabId, url, settle = null) {
  const kind = `${settle?.quietMs || 0} ${settle?.maxMs || 0} ${url}`;
  const running = jobPageChecksInFlight.get(tabId);
  if (running?.kind === kind && Date.now() - running.startedAt <= JOB_PAGE_SHARE_MS) return running.promise;
  const promise = checkJobPageUnlessUnchanged(tabId, url, settle);
  jobPageChecksInFlight.set(tabId, { kind, startedAt: Date.now(), promise });
  try {
    return await promise;
  } finally {
    if (jobPageChecksInFlight.get(tabId)?.promise === promise) jobPageChecksInFlight.delete(tabId);
  }
}

async function checkJobPageUnlessUnchanged(tabId, url, settle) {
  const target = { tabId, frameIds: [0] };
  const last = lastJobPageCheckByTab.get(tabId);
  if (last?.url === url) {
    const [probe] = await chrome.scripting.executeScript({ injectImmediately: true,
      target, func: waitForPageToSettleInPage, args: [settle?.quietMs || 0, settle?.maxMs || 0, last.token],
    });
    if (probe?.result === true) return last.evaluation;
  } else if (settle?.quietMs) {
    await chrome.scripting.executeScript({ injectImmediately: true, target, func: waitForPageToSettleInPage, args: [settle.quietMs, settle.maxMs] });
  }
  const token = crypto.randomUUID();
  await chrome.scripting.executeScript({ injectImmediately: true, target, files: ['shared/job-page-detection.js'] });
  const [result] = await chrome.scripting.executeScript({ injectImmediately: true,
    target, func: collectWatchedJobPageSnapshotInPage, args: [token, JOB_PAGE_WATCH_MS],
  });
  const snapshot = result?.result || null;
  if (!snapshot) {
    lastJobPageCheckByTab.delete(tabId);
    return null;
  }
  const evaluation = { ...self.__qtsJobPageDetection.evaluateJobPage(snapshot), identity: snapshot.identity };
  lastJobPageCheckByTab.set(tabId, { url: snapshot.url, token, evaluation });
  return evaluation;
}

// Text highlights show only on job pages: Get JD's check (no Gemini), once per tab and address,
// retried as Get JD does while the page is still loading.
const textHighlightJobPages = new Map();
function isTextHighlightJobPage(tabId, url) {
  const key = `${tabId} ${url}`;
  if (!textHighlightJobPages.has(key)) {
    for (const old of textHighlightJobPages.keys()) if (old.startsWith(`${tabId} `)) textHighlightJobPages.delete(old);
    // A check that could not read the page (still loading, an error) is not remembered: the next
    // ask checks again instead of keeping that "no".
    let unread = false;
    const check = (async () => {
      // Site Setting blocked URLs: no text highlights, as no Get JD.
      if (await isPageBlockedForManager(url)) return false;
      for (const attempt of GET_JD_DETECTION_ATTEMPTS) {
        if (attempt.delayMs) await sleep(attempt.delayMs);
        if ((await getTab(tabId))?.url !== url) { unread = true; return false; }
        const evaluation = await evaluateJobPageUnlessUnchanged(tabId, url, attempt).catch(() => null);
        if (evaluation?.isJobPage) return true;
        if (!evaluation) { unread = true; return false; }
        if (evaluation.reason === 'closed') return false;
      }
      return false;
    })();
    textHighlightJobPages.set(key, check);
    check.then(() => {
      if (unread && textHighlightJobPages.get(key) === check) textHighlightJobPages.delete(key);
    }, () => { if (textHighlightJobPages.get(key) === check) textHighlightJobPages.delete(key); });
  }
  return textHighlightJobPages.get(key);
}
function forgetTextHighlightJobPages(tabId) {
  for (const key of textHighlightJobPages.keys()) if (key.startsWith(`${tabId} `)) textHighlightJobPages.delete(key);
}
// A new document in the tab (a refresh, or the same address loaded again) is checked again.
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status === 'loading') forgetTextHighlightJobPages(tabId);
});
chrome.tabs.onRemoved.addListener((tabId) => {
  forgetTextHighlightJobPages(tabId);
  lastJobPageCheckByTab.delete(tabId);
});

async function isPageDetectedAsJobForManager(tabId) {
  try {
    return (await evaluateJobPageForManager(tabId))?.isJobPage === true;
  } catch {
    return false;
  }
}

// First inspect immediately. Only an incomplete eligible load gets short-lived settling/retries
// near 1, 3 and 6 seconds. A retry reads the page again only when it changed since the last check;
// the page's change watch stops at its first change or after JOB_PAGE_WATCH_MS.
const GET_JD_DETECTION_ATTEMPTS = [
  { delayMs: 0 },
  { delayMs: 1000, quietMs: 300, maxMs: 1200 },
  { delayMs: 2000, quietMs: 300, maxMs: 1200 },
  { delayMs: 3000, quietMs: 300, maxMs: 1200 },
];

// Returns { status: 'pass' | 'rejected' | 'cancelled', reason, listPage }. A rejection keeps the last
// check's reason (closed, not-loaded, uncertain, or not-job); cancelled means a newer navigation,
// Get JD stopped, or an unreadable page.
async function detectGetJdJobPage(tabId, url, pageKey) {
  const stillCurrent = async () => getJdLastPageByTab.get(tabId) === pageKey
    && (await getTab(tabId))?.url === url
    && await isGetJdActive();
  let evaluation = null;
  for (const attempt of GET_JD_DETECTION_ATTEMPTS) {
    if (attempt.delayMs) await sleep(attempt.delayMs);
    if (!(await stillCurrent())) return { status: 'cancelled' };
    try {
      evaluation = await evaluateJobPageUnlessUnchanged(tabId, url, attempt);
    } catch {
      return { status: 'cancelled' };
    }
    if (!(await stillCurrent())) return { status: 'cancelled' };
    if (evaluation?.isJobPage) return { status: 'pass', reason: evaluation.reason, identity: evaluation.identity, listPage: evaluation.listPage === true };
    if (evaluation?.reason === 'closed') break;
  }
  return { status: 'rejected', reason: evaluation?.reason || 'not-job', listPage: evaluation?.listPage === true };
}

async function buildManagerDetectedJobEntry(tabId, pageUrl, data) {
  const pageType = classifyJobPageUrl(pageUrl, true);
  return buildDetectedJobEntry(tabId, pageUrl, data, pageType);
}

async function saveManagerJobDetectionUrlRulesResponse(result) {
  if (result.success !== true || !Array.isArray(result.rules)) return result;
  const manager = await self.__qtsAccountAuth?.readWorkerSessionUser?.();
  if (!manager?.id || result.managerId !== manager.id) {
    return { success: false, message: 'The URL-rule response belongs to a different Manager.' };
  }
  const rules = result.rules.filter((entry) =>
    entry && typeof entry.id === 'string' && typeof entry.url === 'string',
  );
  await chrome.storage.local.set({
    [JOB_DETECTION_URL_RULES_STORAGE_KEY]: rules,
    [JOB_DETECTION_URL_RULES_UPDATED_AT_KEY]: Date.now(),
    [JOB_DETECTION_URL_RULES_MANAGER_ID_KEY]: manager.id,
    qtsCanManageJobDetectionUrlRules: result.canManageJobDetectionUrlRules === true,
    [GET_JD_SKIP_SITES_STORAGE_KEY]: readGetJdSkipSitesResponse(result),
  });
  return { ...result, rules };
}

async function validateAutoApplyCustomUrlsResponse(result) {
  if (result.success !== true || !Array.isArray(result.customUrls)) return result;
  const manager = await self.__qtsAccountAuth?.readWorkerSessionUser?.();
  if (!manager?.id || result.managerId !== manager.id) {
    return { success: false, message: 'The Custom URLs response belongs to a different Manager.' };
  }
  const customUrls = result.customUrls.filter((entry) =>
    entry && typeof entry.id === 'string' && typeof entry.url === 'string',
  );
  return { ...result, customUrls };
}

// Site Setting blocked URLs stop only Get JD (processGetJdPage) and text highlights
// (isTextHighlightJobPage); the QTS button, Apply and Auto Apply keep working there. Only a tab printing PDFs turns QTS off.
async function notifyPageUrlAccess(tabId) {
  await chrome.tabs.sendMessage(tabId, {
    type: 'QTS_PAGE_URL_CHANGED',
    excluded: self.__qtsChromePdf.isPrintTab(tabId),
  }).catch(() => {});
}

// A rule added while a page is open: its Get JD panel, draft and retry go away. A page the
// Manager just marked "Never on this site" keeps its message.
async function clearGetJdOnBlockedTab(tab) {
  if (!tab?.id || !tab.url || !(await isPageBlockedForManager(tab.url))) return;
  const current = await readGetJdResultForTab(tab.id);
  if (current?.status === 'dismissed') return;
  await cancelGetJdAutoRetry(tab.id).catch(() => {});
  await cancelGetJdClose(tab.id).catch(() => {});
  getJdLastPageByTab.delete(tab.id);
  if (current) await forgetGetJdResult(tab.id);
  chrome.tabs.sendMessage(tab.id, { type: 'QTS_GET_JD_RESULT_UPDATED', result: null }).catch(() => {});
  chrome.tabs.sendMessage(tab.id, { type: 'QTS_GET_JD_OUTCOME', outcome: { kind: 'clear' } }, { frameId: 0 })
    .catch(() => {});
}

async function refreshLauncherForManagerJobRules() {
  // Rules affect future navigations. Editing rules must not evaluate already loaded pages.
  await launcherFocus.sync();
}

async function refreshGlobalTextHighlights(force = false) {
  if (globalTextHighlightRefreshPromise) return globalTextHighlightRefreshPromise;
  globalTextHighlightRefreshPromise = fetchGlobalTextHighlights(force);
  try {
    return await globalTextHighlightRefreshPromise;
  } finally {
    globalTextHighlightRefreshPromise = null;
  }
}

async function fetchGlobalTextHighlights(force = false) {
  const highlighting = self.__qtsTextHighlighting;
  if (!highlighting) return { success: false, message: 'Text highlight helper is unavailable.' };

  const storageKey = highlighting.getGlobalStorageKey();
  const timestampKey = highlighting.getGlobalStorageTimestampKey();
  const stored = await chrome.storage.local.get([storageKey, timestampKey]);
  const cachedRules = highlighting.normalizeRules(stored[storageKey] || []);
  const cachedAt = Number(stored[timestampKey] || 0);
  const cacheAge = Date.now() - cachedAt;
  if (!force && cachedAt > 0 && cacheAge >= 0 && cacheAge < GLOBAL_TEXT_HIGHLIGHT_REFRESH_TTL_MS) {
    return { success: true, rules: cachedRules, cached: true };
  }

  const token = await self.__qtsAccountAuth?.getWorkerAuthToken?.();
  if (!token) {
    return cachedRules.length
      ? { success: true, rules: cachedRules, cached: true }
      : { success: false, message: 'Sign in as a Manager to load shared text highlights.' };
  }

  const result = await workerApiRequest('GET', '/api/extension/highlights');
  if (!result.success || !Array.isArray(result.rules)) {
    if (cachedRules.length) {
      console.warn('[QTS text highlights] Could not refresh shared rules; using the last saved copy:', result.message);
      return { success: true, rules: cachedRules, cached: true, stale: true };
    }
    return { success: false, message: result.message || 'Could not load shared text highlights.' };
  }
  const rules = highlighting.normalizeRules(result.rules);
  await chrome.storage.local.set({
    [storageKey]: rules,
    [timestampKey]: Date.now(),
  });
  return { success: true, rules, cached: false };
}

async function verifyManagerScannerAccess() {
  const result = await workerApiRequest('GET', '/api/extension/features/me');
  return result.success && result.features?.canUseScanner === true
    ? { allowed: true }
    : {
      allowed: false,
      message: result.message || 'Ask your Super Admin for job-site Scanner access.',
    };
}

async function verifyManagerApplyAccess() {
  const result = await workerApiRequest('GET', '/api/v2/extension-features/me');
  return result.success && result.features?.canUseApply === true
    ? { allowed: true }
    : {
      allowed: false,
      message: result.message || 'Apply is available only to a signed-in Manager.',
    };
}

const EXTRACTOR_FILES = [
  'content/extractors/generic.js',
  'content/extractors/linkedin.js',
  'content/extractors/indeed.js',
  'content/extractors/glassdoor.js',
  'content/extractors/ats.js',
  'content/extractors/job-sites.js',
  'content/extractor-manager.js',
];
const DETECT_TOAST_FILE = 'content/detect-toast.js';
const FORM_SCAN_FILE = 'content/form-scan.js';
const TEMPLATE_REGISTRY_FILE = 'content/platforms/templates/template-registry.js';
const JUSTJOIN_EASY_APPLY_FILE = 'content/platforms/templates/justjoin-easy-apply.js';
const JUSTJOIN_EXTERNAL_APPLY_FILE = 'content/platforms/templates/justjoin-external-apply.js';
const JUSTJOIN_APPLY_FILE = 'content/platforms/justjoin-apply.js';
const APPLICATION_DISCOVERY_FILE = 'content/application-discovery.js';
const APPLY_TEMPLATE_DETECTOR_FILE = 'content/apply-template-detector.js';
const APPLY_MODAL_WATCH_FILE = 'content/apply-modal-watch.js';
const APPLICATION_FLOW_FILE = 'shared/application-flow.js';
const LEARNING_RECORDER_FILE = 'content/learning-recorder.js';
const FORM_SCAN_SCRIPT_FILES = [
  APPLICATION_FLOW_FILE,
  FORM_SCAN_FILE,
  LEARNING_RECORDER_FILE,
  TEMPLATE_REGISTRY_FILE,
  JUSTJOIN_EASY_APPLY_FILE,
  JUSTJOIN_EXTERNAL_APPLY_FILE,
  JUSTJOIN_APPLY_FILE,
  APPLICATION_DISCOVERY_FILE,
  APPLY_TEMPLATE_DETECTOR_FILE,
];
const APPLY_MODAL_WATCH_FILE_LIST = [APPLY_MODAL_WATCH_FILE];
const GPT_TAB_STORAGE_KEY = 'qtsCustomGptTabId';
const JOB_SOURCE_TAB_STORAGE_KEY = 'qtsJobSourceTabId';
const PENDING_GPT_DISPATCH_KEY = 'qtsPendingGptDispatch';
const APPLY_TEMPLATE_TAB_KEY = 'qtsApplyTemplateByTab';
const DISCOVERY_CHECKPOINT_TAB_KEY = 'qtsDiscoveryCheckpointByTab';
let lastApplyMethodDetectKeyByTab = new Map();
let gptApprovalWatchTimer = null;
let gptPollApplyJob = null;
let gptDispatchInFlight = false;
let gptPrewarmPromise = null;
let gptPageWatchJob = null;
const autoPipelineInFlight = new Set();
const lastAutoPipelineKeyByTab = new Map();
const AUTO_PIPELINE_DELAY_MS = 1200;
let autoPipelineDepsReady = false;

function ensureAutoPipelineDeps() {
  if (autoPipelineDepsReady) return;
  self.__qtsAutoApplicationPipeline?.registerDeps?.({
    getTab,
    setJobSourceTab: async (tabId) => {
      lastSourceTabId = tabId;
      await chrome.storage.local.set({ [JOB_SOURCE_TAB_STORAGE_KEY]: tabId });
    },
    discoverApplicationFormOnTab,
    fillApplicationFormOnTab,
    detectApplyTemplateOnTab,
    executeSendGptTask,
    preloadCustomGptTab,
    releaseUiForGptHandoff,
    showPageDetectAlert,
  });
  autoPipelineDepsReady = true;
}

function stopGptPollAndApply() {
  gptPollApplyJob = null;
}

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const HUMAN_REVIEW_SAVED_KEYS = new Set([
  'terms_accepted',
  'gdpr_consent',
  'marketing_opt_in',
  'cover_message',
]);

async function applyGptPackageToJobTab(applicationId, jobTabId) {
  let tabId = jobTabId;
  if (!tabId) {
    const stored = await chrome.storage.local.get([JOB_SOURCE_TAB_STORAGE_KEY]);
    tabId = stored[JOB_SOURCE_TAB_STORAGE_KEY] || lastSourceTabId;
  }
  if (!tabId) {
    throw new Error('No job tab found for GPT apply.');
  }
  const tab = await getTab(tabId);
  if (!tab?.id) {
    throw new Error('No job tab found for GPT apply.');
  }

  const api = self.__qtsApiWorker;
  if (!api?.workerApiRequest) {
    throw new Error('API worker helpers not loaded.');
  }

  await self.__qtsApplySessionStore?.setActive?.({
    applicationId,
    jobTabId,
    status: 'apply',
    applying: true,
  });

  const result = await api.workerApiRequest('GET', `/api/application-sessions/${applicationId}/result`);
  if (!result.success) {
    throw new Error(result.message || 'Could not load application result.');
  }

  const fillFields = (result.fields || [])
    .filter((field) => field.category === 'ai_generation' && field.generatedAnswer)
    .map((field) => ({
      ...field,
      fillValue: field.generatedAnswer,
      fillStatus: 'filled',
    }));

  const remainingFields = (result.fields || [])
    .filter((field) => field.fieldType !== 'file'
      && field.category !== 'ai_generation'
      && field.category !== 'candidate_profile'
      && !HUMAN_REVIEW_SAVED_KEYS.has(field.savedAnswerKey)
      && field.generatedAnswer
      && field.fillStatus !== 'filled')
    .map((field) => ({
      ...field,
      fillValue: field.generatedAnswer,
      fillStatus: 'filled',
    }));

  const fileUploadFields = await api.workerBuildFileUploadFields(applicationId, result.fields || []);

  const detectedTemplate = await getApplyTemplateForTab(tabId);
  const fillPolicy = self.__qtsFillPolicy?.getFillPolicyForTemplate?.(detectedTemplate?.templateId);
  let payload = [...fillFields, ...remainingFields, ...fileUploadFields];
  if (fillPolicy?.gptApplyDocumentsOnly) {
    payload = fileUploadFields;
  }

  if (!payload.length) {
    throw new Error('No GPT answers or documents found on server yet.');
  }

  try {
    await chrome.tabs.update(tabId, { active: true });
    lastSourceTabId = tabId;
  } catch {
    // continue with stored tab id
  }

  await scanApplicationFormOnTab(tabId, { openApplyForm: true });
  const fillResponse = await fillApplicationFormOnTab(tabId, payload);
  if (fillResponse?.error) {
    throw new Error(fillResponse.error);
  }

  const uploadedCount = fillResponse?.fill?.results?.filter(
    (item) => item.ok && fileUploadFields.some((field) => field.stableFieldId === item.stableFieldId)
  ).length || 0;
  const filledCount = fillResponse?.fill?.results?.filter((item) => item.ok)?.length || 0;
  const uploadNote = uploadedCount ? ` Uploaded ${uploadedCount} PDF(s).` : '';

  await showPageDetectAlert(
    tabId,
    fillPolicy?.gptApplyDocumentsOnly
      ? `Resume uploaded from Custom GPT.${uploadNote} Review name, email & CV before submit.`
      : `GPT package applied (${filledCount} field(s)).${uploadNote} Review before submit.`,
    uploadedCount ? 'success' : 'warn'
  );

  return { fillResponse, filledCount, uploadedCount, tabId };
}

async function pollAndApplyGptTask({ taskId, applicationId, jobTabId, timeoutMs = 180000, intervalMs = 3000 }) {
  const api = self.__qtsApiWorker;
  const appId = Number(applicationId) || api?.workerParseApplicationId?.(taskId);
  if (!taskId || !appId) {
    throw new Error('Invalid GPT task for apply pipeline.');
  }

  stopGptPollAndApply();
  const job = { taskId, applicationId: appId, jobTabId, cancelled: false };
  gptPollApplyJob = job;

  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (gptPollApplyJob !== job || job.cancelled) {
      throw new Error('GPT apply pipeline cancelled.');
    }

    const status = await api.workerApiRequest('GET', `/api/application-tasks/${encodeURIComponent(taskId)}/status`);
    if (!status.success) {
      throw new Error(status.message || 'Could not read GPT task status.');
    }
    if (status.gptTaskStatus === 'ready' || status.readyToApply) {
      const applied = await applyGptPackageToJobTab(appId, jobTabId);
      chrome.runtime.sendMessage({
        type: 'GPT_APPLY_FINISHED',
        success: true,
        taskId,
        applicationId: appId,
        ...applied,
      }).catch(() => {});
      if (gptPollApplyJob === job) gptPollApplyJob = null;
      return applied;
    }
    if (status.gptTaskStatus === 'error') {
      throw new Error(status.error || 'GPT task failed on server.');
    }
    await sleep(intervalMs);
  }

  if (gptPollApplyJob === job) gptPollApplyJob = null;
  throw new Error('Timed out waiting for Custom GPT. Click Allow in the GPT tab, then use Apply GPT package.');
}

function startGptPollAndApply(options) {
  pollAndApplyGptTask(options).catch((e) => {
    chrome.runtime.sendMessage({
      type: 'GPT_APPLY_FINISHED',
      success: false,
      taskId: options?.taskId,
      applicationId: options?.applicationId,
      error: e?.message || String(e),
    }).catch(() => {});
    const tabId = options?.jobTabId || lastSourceTabId;
    if (tabId) {
      showPageDetectAlert(tabId, e?.message || 'GPT apply failed.', 'fail').catch(() => {});
    }
  });
}
const JOB_PANEL_WATCH_FILE = 'content/job-panel-watch.js';
const LINKEDIN_PANEL_WATCH_FILE = 'content/linkedin-panel-watch.js';
const AUTO_DETECT_DELAY_MS = 100;
const injectedExtractorTabs = new Set();
const extractorInjectInFlight = new Map();

async function getTab(tabId) {
  try {
    return await chrome.tabs.get(tabId);
  } catch {
    return null;
  }
}

/**
 * The window Generation and Apply open their tabs in: the Manager's current one (the last focused),
 * or a new one when none is open. Only their own tabs are marked as theirs, never the window, so
 * the Manager's tabs there stay the Manager's (Get JD still checks them).
 */
async function currentWorkWindowId() {
  const current = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
  if (current?.id != null) return current.id;
  return (await chrome.windows.create({ focused: false, state: 'normal' })).id;
}

/** Shows a tab in its window; the tab shown before, to come back to, or null. */
async function bringTabToFront(tabId) {
  const tab = await getTab(tabId);
  if (!tab) return null;
  const [shown] = await chrome.tabs.query({ windowId: tab.windowId, active: true }).catch(() => []);
  if (!tab.active) await chrome.tabs.update(tabId, { active: true }).catch(() => {});
  return shown && shown.id !== tabId ? shown.id : null;
}

/** The tab shown before comes back, unless the Manager has moved to another tab meanwhile. */
async function returnToTab(workTabId, previousTabId) {
  if (previousTabId == null) return;
  const tab = await getTab(workTabId);
  if (tab && !tab.active) return;
  if (await getTab(previousTabId)) await chrome.tabs.update(previousTabId, { active: true }).catch(() => {});
}

async function canInjectIntoTab(tab) {
  if (!tab?.id || !tab.url) return false;
  if (!isExtractablePageUrl(tab.url)) return false;
  if (tab.url.startsWith('chrome-extension://') || tab.url.startsWith('chrome://')) return false;
  return tab.status === 'complete' || tab.status === 'loading';
}

async function injectExtractors(tabId) {
  const tab = await getTab(tabId);
  if (!(await canInjectIntoTab(tab))) return false;
  if (injectedExtractorTabs.has(tabId)) return true;

  const inFlight = extractorInjectInFlight.get(tabId);
  if (inFlight) return inFlight;

  const promise = (async () => {
    try {
      const [{ result: hasExtractors }] = await chrome.scripting.executeScript({ injectImmediately: true,
        target: { tabId },
        func: () => typeof window.__extractJobData === 'function',
      });
      if (hasExtractors) {
        injectedExtractorTabs.add(tabId);
        return true;
      }

      await chrome.scripting.executeScript({ injectImmediately: true, target: { tabId }, files: EXTRACTOR_FILES });
      injectedExtractorTabs.add(tabId);
      return true;
    } catch (err) {
      console.warn('[QTS_Startup] Skipped injection on', tab?.url, err?.message || err);
      return false;
    } finally {
      extractorInjectInFlight.delete(tabId);
    }
  })();

  extractorInjectInFlight.set(tabId, promise);
  return promise;
}

async function injectJobPanelWatch(tabId, pageUrl) {
  const url = pageUrl || (await getTab(tabId))?.url || '';
  const watchFile = url.includes('linkedin.com')
    ? LINKEDIN_PANEL_WATCH_FILE
    : JOB_PANEL_WATCH_FILE;
  try {
    await chrome.scripting.executeScript({ injectImmediately: true, target: { tabId }, files: [watchFile] });
    return true;
  } catch {
    return false;
  }
}

// Company career pages often embed a Greenhouse, Lever, Workday or similar board in a frame.
const EMBEDDED_JOB_BOARD_URL = /^https:\/\/(?:[^/]+\.)?(?:greenhouse\.io|lever\.co|ashbyhq\.com|myworkdayjobs\.com|myworkdaysite\.com|icims\.com|jobvite\.com|smartrecruiters\.com|workable\.com|recruitee\.com|teamtailor\.com|bamboohr\.com|breezy\.hr|applytojob\.com|personio\.(?:de|com)|rippling\.com)\//i;
const EMBEDDED_JOB_FIELDS = ['title', 'company', 'description', 'location', 'country', 'employmentType', 'workplaceType', 'salary'];

// Reads the job from an embedded job-board frame when the page itself does not show it.
async function extractJobFromEmbeddedBoard(tabId) {
  const frames = await chrome.webNavigation.getAllFrames({ tabId }).catch(() => null);
  for (const frame of frames || []) {
    if (frame.frameId === 0 || !EMBEDDED_JOB_BOARD_URL.test(frame.url || '')) continue;
    try {
      const target = { tabId, frameIds: [frame.frameId] };
      const [probe] = await chrome.scripting.executeScript({ injectImmediately: true,
        target,
        func: () => typeof window.__extractJobData === 'function',
      });
      if (!probe?.result) await chrome.scripting.executeScript({ injectImmediately: true, target, files: EXTRACTOR_FILES });
      const [result] = await chrome.scripting.executeScript({ injectImmediately: true,
        target,
        func: () => (window.__extractJobData ? window.__extractJobData() : null),
      });
      if (result?.result?.title) return result.result;
    } catch {
      // The frame is not readable (navigated away or restricted); try the next one.
    }
  }
  return null;
}

async function extractJobFromTab(tabId, { requireCompany = false } = {}) {
  const tab = await getTab(tabId);
  if (!tab?.id) {
    return { error: 'No active tab', tab: null };
  }
  if (!isExtractablePageUrl(tab.url)) {
    return { error: restrictedPageMessage(tab.url), tab, manualOnly: true };
  }

  try {
    const injected = await injectExtractors(tab.id);
    if (!injected) {
      return {
        error: 'Could not access this page for extraction.',
        tab,
        manualOnly: true,
      };
    }
    let data = null;
    for (const delay of [0, 300, 600, 900, 1200]) {
      if (delay) await sleep(delay);
      const currentTab = await getTab(tab.id);
      if (!currentTab?.id || currentTab.url !== tab.url) {
        return { error: 'The page changed while job details were being extracted.', tab: currentTab || tab };
      }
      const results = await chrome.scripting.executeScript({ injectImmediately: true,
        target: { tabId: tab.id },
        func: () => (window.__extractJobData ? window.__extractJobData() : null),
      });
      data = mergeJobExtractionSamples(data, results[0]?.result, tab.url);
      if (
        isValidDetectedJob(data, tab.url)
        && (!requireCompany || normalizeDetectedJobData(data, tab.url).company)
      ) {
        break;
      }
    }
    if (
      !isValidDetectedJob(data, tab.url)
      || (requireCompany && !normalizeDetectedJobData(data, tab.url).company)
    ) {
      const embedded = await extractJobFromEmbeddedBoard(tab.id);
      if (embedded) {
        // The frame holds the job; the page URL stays the job's address (e.g. careers?gh_jid=123).
        const merged = { ...(data || {}), url: data?.url || tab.url };
        for (const field of EMBEDDED_JOB_FIELDS) {
          if (String(embedded[field] || '').trim()) merged[field] = embedded[field];
        }
        data = merged;
      }
    }
    return {
      data,
      url: tab.url,
      title: tab.title,
      tab,
    };
  } catch (e) {
    return {
      error: e.message || 'Extraction failed.',
      tab,
      manualOnly: true,
    };
  }
}

const GET_JD_PANEL_FILE = 'content/get-jd-review.js';
const getJdPanelInjections = new Map();

// The Get JD panel is large, so it is injected only into tabs that need it.
async function ensureGetJdPanel(tabId) {
  if (!getJdPanelInjections.has(tabId)) {
    getJdPanelInjections.set(tabId, (async () => {
      const target = { tabId, frameIds: [0] };
      const [probe] = await chrome.scripting.executeScript({ injectImmediately: true,
        target,
        func: () => typeof globalThis.__qtsInitializeGetJdReview === 'function',
      });
      // Re-running the file would redeclare its top-level bindings, so inject it only once per page.
      if (!probe?.result) {
        await chrome.scripting.executeScript({ injectImmediately: true, target, files: [GET_JD_PANEL_FILE] });
      }
    })().finally(() => getJdPanelInjections.delete(tabId)));
  }
  return getJdPanelInjections.get(tabId);
}

// Chrome storage has no atomic read/modify/write; serialize results from concurrent tabs.
// The results (with each page's JD text) live in session storage: only the worker reads them (a
// page gets its own result by message), and unlike local storage, session storage does not send
// the whole map to every open tab's page scripts on each of a job's several updates. They belong
// to open tabs, which a Chrome restart replaces anyway.
let getJdResultWrites = Promise.resolve();
function forgetGetJdResult(tabId) {
  const work = getJdResultWrites.catch(() => {}).then(async () => {
    const stored = await chrome.storage.session.get([GET_JD_RESULTS_KEY]);
    const results = stored[GET_JD_RESULTS_KEY] || {};
    if (!(String(tabId) in results)) return;
    delete results[String(tabId)];
    await chrome.storage.session.set({ [GET_JD_RESULTS_KEY]: results });
  });
  getJdResultWrites = work;
  return work;
}
function saveGetJdResult(tabId, result, notifyPage = true) {
  const work = getJdResultWrites.catch(() => {}).then(() => writeGetJdResult(tabId, result, notifyPage));
  getJdResultWrites = work;
  return work;
}
async function writeGetJdResult(tabId, result, notifyPage = true) {
  const stored = await chrome.storage.session.get([GET_JD_RESULTS_KEY]);
  const results = stored[GET_JD_RESULTS_KEY] || {};
  const tabKey = String(tabId);
  delete results[tabKey];
  results[tabKey] = result;
  const keys = Object.keys(results);
  for (const oldKey of keys.slice(0, Math.max(0, keys.length - 100))) {
    delete results[oldKey];
  }
  await chrome.storage.session.set({ [GET_JD_RESULTS_KEY]: results });
  if (notifyPage) {
    if ((result?.status === 'complete' && result.evaluationMode !== 'gemini')
      || result?.status === 'saved' || result?.status === 'draft' || result?.autoSaveFailureCount > 0
      // A job already in QTS gets a red circle on its tab, which needs the panel script there.
      || (result?.pageOnly === true && result.status === 'duplicate')) {
      // A freshly injected panel loads the stored result itself, so a missed message below is harmless.
      // UI injection can wait on a background renderer; matching must not wait for that UI.
      ensureGetJdPanel(tabId).catch((error) => {
        console.warn('[QTS Get JD] Could not load the review panel on this page:', error);
      });
    }
    chrome.tabs.sendMessage(tabId, {
      type: 'QTS_GET_JD_RESULT_UPDATED',
      result,
    }).catch(() => {});
    publishGetJdResultNotification(tabId, result).catch((error) => {
      console.warn('[QTS Get JD] Could not update notification history:', error);
    });
  }
}

let getJdNotificationWrites = Promise.resolve();
function publishGetJdResultNotification(tabId, result) {
  const work = getJdNotificationWrites.catch(() => {}).then(async () => {
    const auth = await chrome.storage.local.get(['authExpiresAt', 'qtsSessionUser']);
    if (!(Number(auth.authExpiresAt) > Date.now())) return;
    const ownerKey = self.__qtsGetJdNotifications.sessionKey(auth);
    if (!ownerKey || (result.sessionOwner && result.sessionOwner !== ownerKey)) return;
    const stored = await chrome.storage.local.get([GET_JD_NOTIFICATION_STATE_KEY]);
    const previous = stored[GET_JD_NOTIFICATION_STATE_KEY];
    const update = self.__qtsGetJdNotifications.recordResult(
      previous?.ownerKey && previous.ownerKey !== ownerKey ? undefined : previous,
      result,
      tabId,
    );
    if (!update.changed) return;
    const currentAuth = await chrome.storage.local.get(['authExpiresAt', 'qtsSessionUser']);
    if (!(Number(currentAuth.authExpiresAt) > Date.now()) || self.__qtsGetJdNotifications.sessionKey(currentAuth) !== ownerKey) return;
    update.state.ownerKey = ownerKey;
    await chrome.storage.local.set({ [GET_JD_NOTIFICATION_STATE_KEY]: update.state });
    await deliverGetJdNotificationBatch(update.state.batch);
  });
  getJdNotificationWrites = work;
  return work;
}

async function deliverGetJdNotificationBatch(batch) {
  const launcherBatch = self.__qtsGetJdNotifications.launcherBatch(batch);
  if (!launcherBatch) return;
  if (!Number.isFinite(batch?.dismissAt) || Date.now() >= batch.dismissAt) return;
  const auth = await chrome.storage.local.get(['authExpiresAt']);
  if (!(Number(auth.authExpiresAt) > Date.now())) return;
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.id || !(await launcherFocus.isActive(tab.id))) return;
  // (2026-12-03) The tab in view gets the results of other tabs; its own result is its note already.
  const items = launcherBatch.items.filter((item) => item.tabId !== tab.id);
  if (!items.length) return;
  await chrome.tabs.sendMessage(tab.id, {
    type: 'QTS_GET_JD_NOTIFICATION_SUMMARY',
    summary: { ...launcherBatch, items },
  }, { frameId: 0 }).catch(() => {});
}

async function deliverCurrentGetJdNotificationBatch() {
  const stored = await chrome.storage.local.get([GET_JD_NOTIFICATION_STATE_KEY]);
  return deliverGetJdNotificationBatch(stored[GET_JD_NOTIFICATION_STATE_KEY]?.batch);
}

async function readGetJdResultForTab(tabId) {
  const tab = await getTab(tabId);
  if (!tab?.url) return null;
  const stored = await chrome.storage.session.get([GET_JD_RESULTS_KEY]);
  const result = stored[GET_JD_RESULTS_KEY]?.[String(tabId)];
  return result?.pageUrl === tab.url ? result : null;
}

async function finishAbandonedGetJdResult(tabId, initial, notify = true) {
  const stored = await chrome.storage.local.get(['authExpiresAt', 'qtsSessionUser']);
  const current = (await chrome.storage.session.get([GET_JD_RESULTS_KEY]))[GET_JD_RESULTS_KEY]?.[String(tabId)];
  if (current?.runId !== initial.runId || current.status !== 'processing'
    || initial.sessionOwner !== self.__qtsGetJdNotifications.sessionKey(stored)) return;
  await saveGetJdResult(tabId, {
    ...initial, status: 'cancelled', message: 'Checking stopped before completion: Get JD was stopped or the page changed.', updatedAt: Date.now(),
  }, notify);
}

async function openGetJdHistoryResult(operationId, sender) {
  if (sender?.id !== chrome.runtime.id || sender.frameId !== 0 || sender.tab?.id == null) return { ok: false, error: 'Open results from the QTS launcher.' };
  const stored = await chrome.storage.local.get([GET_JD_NOTIFICATION_STATE_KEY, 'authExpiresAt', 'qtsSessionUser']);
  if (!(Number(stored.authExpiresAt) > Date.now()) || stored.qtsSessionUser?.role !== 'manager') return { ok: false, error: 'Sign in as a Manager to open Get JD results.' };
  const state = stored[GET_JD_NOTIFICATION_STATE_KEY];
  if (state?.ownerKey && state.ownerKey !== self.__qtsGetJdNotifications.sessionKey(stored)) return { ok: false, error: 'This result belongs to a previous session.' };
  const entry = state?.history?.find((item) => item.operationId === operationId && item.status !== 'processing');
  let url; try { url = new URL(entry?.pageUrl); } catch { return { ok: false, error: 'This job page is no longer available.' }; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return { ok: false, error: 'Only job web pages can be opened.' };
  const tab = await getTab(entry.tabId);
  const currentAuth = await chrome.storage.local.get(['authExpiresAt', 'qtsSessionUser']);
  if (!(Number(currentAuth.authExpiresAt) > Date.now()) || currentAuth.qtsSessionUser?.role !== 'manager'
    || self.__qtsGetJdNotifications.sessionKey(currentAuth) !== self.__qtsGetJdNotifications.sessionKey(stored)) return { ok: false, error: 'Your Manager session changed. Reopen the launcher.' };
  if (tab?.url === entry.pageUrl) {
    await chrome.windows.update(tab.windowId, { focused: true });
    await chrome.tabs.update(tab.id, { active: true });
  } else await chrome.tabs.create({ url: url.href, active: true });
  return { ok: true };
}

// Mirrors the server's per-account states; older stored results fall back to duplicateKind.
// Get JD category hint (manual review, no Gemini): the category skills lists live in the database; this
// Chrome keeps a copy and asks the server at most every 30 minutes whether they changed (by version).
const CATEGORY_SKILLS_KEY = 'qtsCategorySkills';
const CATEGORY_SKILLS_CHECK_MS = 30 * 60 * 1000;
let categoryHintBuilt = null; // { version, hint }

async function loadCategoryHint() {
  const stored = (await chrome.storage.local.get([CATEGORY_SKILLS_KEY]))[CATEGORY_SKILLS_KEY];
  let lists = stored?.lists || null;
  if (!lists || !(Number(stored.checkedAt) > Date.now() - CATEGORY_SKILLS_CHECK_MS)) {
    const query = lists?.version ? `?version=${encodeURIComponent(lists.version)}` : '';
    const response = await workerApiRequest('GET', `/api/extension/get-jd/skills${query}`).catch(() => null);
    if (response?.success === true && response.available === false) lists = null;
    else if (response?.success === true && response.unchanged !== true && Array.isArray(response.categories)) {
      lists = { version: response.version, categories: response.categories, shared: response.shared };
    }
    // A failed check keeps the copy and asks again next time.
    if (response?.success === true) await chrome.storage.local.set({ [CATEGORY_SKILLS_KEY]: { lists, checkedAt: Date.now() } });
  }
  if (!lists) return null;
  if (categoryHintBuilt?.version !== lists.version) {
    categoryHintBuilt = { version: lists.version, hint: self.__qtsCategoryHint?.createCategoryHint(lists) || null };
  }
  return categoryHintBuilt.hint;
}

/**
 * Ranks the candidates for the job and ticks the 3 best fits plus anyone else within 10% of #1 (any
 * category, no limit), among those who can still get the job. Never blocks the review: without lists or a category, no hint.
 */
async function applyCategoryHint(profiles, job) {
  try {
    const hint = await loadCategoryHint();
    const result = hint?.hintForJob(job, profiles);
    if (!result) return { profiles, tickedIds: [], categoryHint: null };
    const ranks = new Map(result.ranked.map((r) => [r.id, r.rank]));
    const ticked = new Set(result.tickedIds);
    const tickedIds = profiles.filter((p) => ticked.has(p.id) && getJdProfileState(p) === 'available').map((p) => p.id);
    return {
      profiles: profiles.map((p) => (ranks.has(p.id) ? { ...p, hintRank: ranks.get(p.id), ...(tickedIds.includes(p.id) ? { hintTicked: true } : {}) } : p)),
      tickedIds,
      categoryHint: { category: result.category, subarea: result.subarea || null, second: result.second || null },
    };
  } catch (error) {
    console.warn('[QTS Get JD] Category hint skipped:', error);
    return { profiles, tickedIds: [], categoryHint: null };
  }
}

function getJdProfileState(profile) {
  if (profile?.state) return profile.state;
  if (profile?.autoSaved) return 'has_job';
  if (profile?.duplicateKind === 'applied') return 'applied';
  if (profile?.duplicateKind === 'job_list') return 'has_job';
  return 'available';
}

// Applied accounts and running Generation stay checked and cannot be unchecked.
const GET_JD_LOCKED_STATES = new Set(['applied', 'generation_running']);
// Nothing can be changed for these: locked accounts, and candidates who work at the company now.
const GET_JD_FIXED_STATES = new Set([...GET_JD_LOCKED_STATES, 'works_here']);

// Stores the checked accounts only; Save applies the difference.
async function updateGetJdSelection(tabId, profileIds) {
  if (
    !Array.isArray(profileIds) ||
    profileIds.length > MAX_GET_JD_PROFILE_SELECTION ||
    !profileIds.every((id) => typeof id === 'string') ||
    new Set(profileIds).size !== profileIds.length
  ) {
    return { ok: false, error: 'The selected candidate list is invalid.' };
  }
  const result = await readGetJdResultForTab(tabId);
  if (
    !result ||
    result.status !== 'complete' ||
    result.classification?.isJobPage !== true
  ) {
    return { ok: false, error: 'The current job review is no longer available.' };
  }
  const allowedIds = new Set((result.profiles || [])
    .filter((profile) => getJdProfileState(profile) !== 'works_here')
    .map((profile) => profile.id));
  if (profileIds.some((id) => !allowedIds.has(id))) {
    return { ok: false, error: 'One or more selected candidates are unavailable.' };
  }
  const lockedIds = (result.profiles || [])
    .filter((profile) => GET_JD_LOCKED_STATES.has(getJdProfileState(profile)))
    .map((profile) => profile.id);
  const selectedProfileIds = [...new Set([...profileIds, ...lockedIds])];
  const updated = { ...result, selectedProfileIds, selectionModified: true, updatedAt: Date.now() };
  await saveGetJdResult(tabId, updated, false);
  return { ok: true, selectedProfileIds, result: updated };
}

async function cancelGetJdReview(tabId) {
  const result = await readGetJdResultForTab(tabId);
  if (!result || result.status !== 'complete') {
    return { ok: false, error: 'The current job review is no longer available.' };
  }
  await saveGetJdResult(tabId, {
    ...result,
    status: 'cancelled',
    reviewDismissed: true,
    message: (result.autoSavedProfileIds || []).length > 0
      ? 'Review closed. Jobs saved automatically for matching candidates stay in Jobs.'
      : 'Review closed. Nothing was saved.',
    updatedAt: Date.now(),
  });
  return { ok: true };
}

// Applies the checkbox difference: newly checked accounts are added to the job, and
// saved accounts the Manager unchecked are removed (the server keeps applied ones).
async function saveGetJdSelection(tabId, profileIds, manualJob) {
  const selection = await updateGetJdSelection(tabId, profileIds);
  if (!selection.ok) return selection;
  const result = await readGetJdResultForTab(tabId);
  if (result.evaluationMode !== 'gemini' && manualJob !== undefined) {
    const limits = { jobUrl: 2048, title: 500, company: 500, description: 100000 };
    if (!manualJob || Object.entries(limits).some(([key, limit]) =>
      typeof manualJob[key] !== 'string' || !manualJob[key].trim() || manualJob[key].length > limit)) {
      return { ok: false, error: 'Enter URL, Title, Company and JD within the supported limits.' };
    }
    try {
      if (!['https:', 'http:'].includes(new URL(manualJob.jobUrl).protocol)) throw new Error();
    } catch { return { ok: false, error: 'Enter a valid HTTP or HTTPS job URL.' }; }
    result.classification = { ...result.classification, job: { ...result.classification.job,
      ...Object.fromEntries(Object.keys(limits).map((key) => [key, manualJob[key].trim()])) } };
    result.jobDescription = manualJob.description.trim();
    await saveGetJdResult(tabId, result, false);
  }
  const checked = new Set(selection.selectedProfileIds);
  const profiles = result.profiles || [];
  const additions = profiles.filter((profile) => getJdProfileState(profile) === 'available' && checked.has(profile.id));
  const removals = profiles.filter((profile) => getJdProfileState(profile) === 'has_job' && !checked.has(profile.id));
  if (!additions.length && !removals.length) {
    return { ok: false, error: 'No changes to save. Check new candidates or uncheck saved ones.' };
  }
  const token = await self.__qtsAccountAuth?.getWorkerAuthToken?.();
  if (!token) {
    return { ok: false, error: 'Your extension session has expired. Sign in again.' };
  }

  const results = [];
  for (const profile of removals) {
    const rowId = profile.rowId || profile.autoSaveJobId;
    const response = rowId
      ? await workerApiRequest('DELETE', `/api/extension/get-jd/job-accounts/${encodeURIComponent(rowId)}`)
      : { success: true };
    results.push({
      profileId: profile.id,
      name: profile.name,
      status: response.success === true ? 'removed' : response.locked === true ? 'locked' : 'failed',
      message: response.success === true
        ? 'Removed from this job.'
        : response.message || 'Could not remove this candidate from the job.',
    });
  }

  if (additions.length) {
    if (
      result.evaluationMode === 'gemini' &&
      (result.classification?.isJobPage !== true || result.classification?.isRemote !== true)
    ) {
      return { ok: false, error: 'This job did not pass validation or remote eligibility.' };
    }
    const job = self.__qtsGetJdSavePayload?.createGetJdSaveJob(result.classification, result.jobDescription);
    // Plain page text is read again right before saving, and only when there is no description.
    let pageText = '';
    if (job && !job.description) {
      pageText = (await readVisiblePageText(tabId).catch(() => '')).slice(0, 100_000).trim();
    }
    if (!job || (!job.description && !pageText)) {
      return { ok: false, error: 'The job description is missing. Run Get JD on the job page again.' };
    }
    await self.__qtsIdlePacing.noteActivity();
    const response = await workerApiRequest('POST', '/api/extension/get-jd/save', {
      job,
      openerUrl: await tabOpenedFrom(tabId),
      ...(pageText ? { pageText } : {}),
      profileIds: additions.map((profile) => profile.id),
      ...(result.evaluationMode === 'gemini'
        ? { evaluation: { isJobPage: result.classification.isJobPage, isRemote: result.classification.isRemote } }
        : {}),
      // Added by hand in Gemini mode ("Add manually"): the server saves it without Gemini's verdict.
      ...(result.manualFromDraft === true ? { manualEntry: true } : {}),
    });
    if (response.success !== true) {
      const message = response.message || 'Could not save selected candidates.';
      const failedResult = {
        ...result,
        status: 'complete',
        saveError: message,
        saveResponse: { savedCount: 0, failedCount: additions.length },
        updatedAt: Date.now(),
      };
      await saveGetJdResult(tabId, failedResult);
      return { ok: false, error: message, result: failedResult };
    }
    results.push(...(response.results || []));
  }

  const count = (status) => results.filter((entry) => entry.status === status).length;
  const saveResponse = {
    results,
    savedCount: count('saved'),
    duplicateCount: count('already_exists'),
    removedCount: count('removed'),
    lockedCount: count('locked'),
    failedCount: count('failed'),
  };
  const resultByProfile = new Map(results.map((entry) => [entry.profileId, entry]));
  const updatedProfiles = profiles.map((profile) => {
    const entry = resultByProfile.get(profile.id);
    if (entry?.status === 'saved') {
      return { ...profile, state: 'has_job', rowId: entry.jobId || null, available: false, saveResult: entry };
    }
    if (entry?.status === 'already_exists') return { ...profile, state: 'has_job', available: false, saveResult: entry };
    if (entry?.status === 'removed') {
      return {
        ...profile,
        state: 'available',
        rowId: null,
        autoSaved: false,
        autoSaveJobId: null,
        available: true,
        duplicateKind: null,
        saveResult: entry,
      };
    }
    return entry ? { ...profile, saveResult: entry } : profile;
  });

  if (saveResponse.failedCount > 0 || saveResponse.lockedCount > 0) {
    const message = saveResponse.failedCount > 0
      ? 'Some candidates could not be saved or removed. Review and retry.'
      : 'Some candidates were kept because they applied or Generation is running.';
    const partialResult = {
      ...result,
      status: 'complete',
      saveError: message,
      saveResponse,
      profiles: updatedProfiles,
      selectedProfileIds: updatedProfiles
        .filter((profile) => getJdProfileState(profile) !== 'available')
        .map((profile) => profile.id),
      selectionModified: true,
      updatedAt: Date.now(),
    };
    await saveGetJdResult(tabId, partialResult);
    return { ok: false, error: message, result: partialResult };
  }
  const savedResult = {
    ...result,
    status: 'saved',
    saveError: null,
    message: 'Save finished.',
    saveResponse,
    profiles: updatedProfiles,
    closeAfterSeconds: result.evaluationMode === 'gemini'
      ? 0
      : (await scheduleGetJdTabClose(tabId, result.pageUrl, 2, { force: true })) ? 2 : 0,
    updatedAt: Date.now(),
  };
  await saveGetJdResult(tabId, savedResult);
  if (result.evaluationMode === 'gemini') {
    const savedProfiles = updatedProfiles.filter((profile) => getJdProfileState(profile) !== 'available').length;
    await showGetJdDone(
      tabId,
      result.pageUrl,
      savedProfiles > 0
        ? `Saved for ${savedProfiles} candidate${savedProfiles === 1 ? '' : 's'}.`
        : 'Removed from every candidate.',
    );
  }
  return { ok: true, result: savedResult };
}

const GET_JD_AUTO_CLOSE_KEY = 'qtsGetJdAutoClose';
const GET_JD_CLOSE_SECONDS = 5;
// Every Gemini result (saved, no match, already in QTS, not a job, not eligible) is shown this long,
// then its tab closes; Keep open or Edit and check again stops it.
const GET_JD_RESULT_CLOSE_SECONDS = 10;
const GET_JD_CLOSE_ALARM = 'qtsGetJdClose:';
const getJdCloseTimers = new Map();
async function cancelGetJdClose(tabId) {
  clearTimeout(getJdCloseTimers.get(tabId));
  getJdCloseTimers.delete(tabId);
  await chrome.alarms.clear(`${GET_JD_CLOSE_ALARM}${tabId}`);
  await chrome.storage.session.remove(`${GET_JD_CLOSE_ALARM}${tabId}`);
}
async function closeFinishedGetJdTab(tabId) {
  const key = `${GET_JD_CLOSE_ALARM}${tabId}`;
  const pending = (await chrome.storage.session.get(key))[key];
  if (!pending) return;
  if (Date.now() < pending.deadline) return;
  // Recheck every exclusion at delivery time, including after a worker restart.
  const tab = await getTab(tabId);
  const tabs = tab ? await chrome.tabs.query({ windowId: tab.windowId }) : [];
  const allowed = tab?.url === pending.url && !tab.pinned && tabs.length > 1
    && !pending.listPage && !(await isWorkflowTab(tabId, tab))
    && (pending.force === true || await isGetJdAutoCloseOn());
  await cancelGetJdClose(tabId);
  if (allowed) await chrome.tabs.remove(tabId).catch(() => {});
}
async function scheduleGetJdTabClose(tabId, url, seconds, { force = false } = {}) {
  await cancelGetJdClose(tabId);
  const allowed = (force || await isGetJdAutoCloseOn()) && await canAutoCloseGetJdTab(tabId, url);
  if (!allowed) return 0;
  const key = `${GET_JD_CLOSE_ALARM}${tabId}`;
  const deadline = Date.now() + seconds * 1000;
  await chrome.storage.session.set({ [key]: { url, deadline, listPage: false, force } });
  await chrome.alarms.create(key, { when: deadline });
  getJdCloseTimers.set(tabId, setTimeout(() => closeFinishedGetJdTab(tabId).catch(() => {}), seconds * 1000));
  return deadline;
}
async function closeConfirmedGetJdDuplicate(tabId, url) {
  const finished = getJdFinishedPageByTab.get(tabId);
  if (finished?.url === url && finished.listPage) return false;
  if (finished && finished.url !== url) return false;
  if (!finished && !isLikelyDirectJobUrl(url)) return false;
  let tab = await getTab(tabId);
  if (!tab || tab.url !== url || tab.pinned || !(await isGetJdActive()) || await isWorkflowTab(tabId, tab)) return false;
  let tabs = await chrome.tabs.query({ windowId: tab.windowId });
  if (tabs.length <= 1) return false;
  await cancelGetJdClose(tabId);
  tab = await getTab(tabId);
  if (!tab || tab.url !== url || tab.pinned || !(await isGetJdActive()) || await isWorkflowTab(tabId, tab)) return false;
  tabs = await chrome.tabs.query({ windowId: tab.windowId });
  if (tabs.length <= 1) return false;
  await chrome.tabs.remove(tabId).catch(() => {});
  return true;
}
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name.startsWith(GET_JD_CLOSE_ALARM)) {
    closeFinishedGetJdTab(Number(alarm.name.slice(GET_JD_CLOSE_ALARM.length))).catch(() => {});
  }
});
// Automatic retries when the AI providers are busy: the wait survives a worker restart, because
// the plan is saved and an alarm wakes the worker. A closed tab, a new page, or Get JD turned off
// ends the wait.
const GET_JD_RETRY_ALARM = 'qtsGetJdRetry:';
async function cancelGetJdAutoRetry(tabId) {
  const key = `${GET_JD_RETRY_ALARM}${tabId}`;
  await chrome.alarms.clear(key);
  await chrome.storage.session.remove(key);
}
async function waitForGetJdAutoRetry(tabId, url, initialResult, plan, { attempt, force, draftJob = null }) {
  const key = `${GET_JD_RETRY_ALARM}${tabId}`;
  // A sent draft is kept, so the retry sends exactly what the Manager checked.
  await chrome.storage.session.set({ [key]: { url, attempt, force, runId: initialResult.runId, draftJob } });
  await chrome.alarms.create(key, { when: plan.at });
  // Still "processing", under the same run id, so the job stays one entry in the Manager's history.
  await saveGetJdResult(tabId, { ...initialResult, status: 'processing', message: plan.message, updatedAt: Date.now() });
  await showGetJdNotice(tabId, url, plan.message, [], { tone: 'info' });
}
async function runGetJdAutoRetry(tabId) {
  const key = `${GET_JD_RETRY_ALARM}${tabId}`;
  const pending = (await chrome.storage.session.get(key))[key];
  if (!pending) return;
  // The Manager is away from the PC (2026-11-28): the retry waits for them (looked at again in 10
  // minutes, and at once when they are back: resumeGetJdAutoRetries), so the database can sleep.
  if (await self.__qtsIdlePacing.isAway()) {
    await chrome.alarms.create(key, { when: Date.now() + 10 * 60 * 1000 });
    return;
  }
  await chrome.storage.session.remove(key);
  const tab = await getTab(tabId);
  if (tab?.url !== pending.url || !(await isGetJdActive())) return;
  await processGetJdPage(tabId, pending.url, `retry:${Date.now()}`, {
    force: pending.force === true, autoRetryAttempt: pending.attempt + 1, autoRetryRunId: pending.runId,
    draftJob: pending.draftJob || null,
  });
}
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name.startsWith(GET_JD_RETRY_ALARM)) {
    runGetJdAutoRetry(Number(alarm.name.slice(GET_JD_RETRY_ALARM.length))).catch((error) => {
      console.warn('[QTS Get JD] Automatic retry failed:', error);
    });
  }
});
chrome.tabs.onRemoved.addListener((tabId) => { cancelGetJdAutoRetry(tabId).catch(() => {}); });
/** Back at the PC: retries that waited while the Manager was away run now. */
async function resumeGetJdAutoRetries() {
  const all = await chrome.storage.session.get(null);
  for (const key of Object.keys(all)) {
    if (key.startsWith(GET_JD_RETRY_ALARM)) await chrome.alarms.create(key, { when: Date.now() + 1000 });
  }
}
// End of Get JD automatic retries.

// The page Get JD last finished in each tab, and whether it is a search page showing one job.
const getJdFinishedPageByTab = new Map();

async function isGetJdAutoCloseOn() {
  const stored = await chrome.storage.local.get([GET_JD_AUTO_CLOSE_KEY]);
  return stored[GET_JD_AUTO_CLOSE_KEY] !== false;
}

// Get JD never closes a pinned tab, a window's last tab, or a search page showing one selected job.
// Generation tabs never reach Get JD, which runs only while it is the extension's mode.
async function canAutoCloseGetJdTab(tabId, url) {
  const tab = await getTab(tabId);
  if (!tab || tab.url !== url || tab.pinned) return false;
  if (await isWorkflowTab(tabId, tab)) return false;
  const finished = getJdFinishedPageByTab.get(tabId);
  if (!finished || finished.url !== url || finished.listPage) return false;
  const windowTabs = await chrome.tabs.query({ windowId: tab.windowId });
  return windowTabs.length > 1;
}

// Shows how Get JD ended on this tab in its launcher. A 'done' outcome needs nothing more from the
// Manager, so the tab closes after a countdown when that is allowed; a 'notice' keeps it open with
// a badge and the actions that can resolve it.
async function showGetJdOutcome(tabId, url, outcome) {
  if (outcome.kind !== 'clear') {
    readGetJdResultForTab(tabId).then((result) => {
      if (result) return publishGetJdResultNotification(tabId, result);
      return undefined;
    }).catch((error) => {
      console.warn('[QTS Get JD] Could not publish the completed notification:', error);
    });
  }
  const autoClose = outcome.forceClose === true || await isGetJdAutoCloseOn();
  const closeSeconds = Number(outcome.closeSeconds) > 0 ? Number(outcome.closeSeconds) : GET_JD_CLOSE_SECONDS;
  const closeDeadline = outcome.kind === 'done'
    ? await scheduleGetJdTabClose(tabId, url, closeSeconds, { force: outcome.forceClose === true })
    : (await cancelGetJdClose(tabId), 0);
  const closable = closeDeadline > 0;
  // A checked job shows its result in the panel, with the countdown, until the tab closes.
  if (closable) {
    const result = await readGetJdResultForTab(tabId);
    if (result?.fromDraft === true) await saveGetJdResult(tabId, { ...result, closesAt: closeDeadline });
  }
  chrome.tabs.sendMessage(tabId, {
    type: 'QTS_GET_JD_OUTCOME',
    outcome: {
      ...outcome,
      pageUrl: url,
      autoClose,
      closeInSeconds: closable ? closeSeconds : 0,
      closeDeadline,
    },
  }, { frameId: 0 }).catch(() => {});
}

function showGetJdNotice(tabId, url, message, actions, extra = {}) {
  return showGetJdOutcome(tabId, url, { kind: 'notice', tone: 'warn', message, actions, ...extra });
}

// forceClose: the tab closes after the countdown even when the launcher's auto-close is off.
function showGetJdDone(tabId, url, message, tone = 'success', { forceClose = false, closeSeconds = 0 } = {}) {
  return showGetJdOutcome(tabId, url, { kind: 'done', tone, message, forceClose, closeSeconds });
}
// A Gemini result: shown for GET_JD_RESULT_CLOSE_SECONDS, then its tab closes (even with auto-close off).
function showGetJdResultThenClose(tabId, url, message, tone) {
  return showGetJdDone(tabId, url, message, tone, { forceClose: true, closeSeconds: GET_JD_RESULT_CLOSE_SECONDS });
}

// The narrowest blocked-URL fragment for a page: its host and path, without the query.
function suggestBlockedUrlFragment(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname.replace(/^www\./i, '')}${parsed.pathname.replace(/\/+$/, '')}`;
  } catch {
    return '';
  }
}

// What the launcher says about a page Get JD rejected before reading it.
function showGetJdRejection(tabId, url, reason) {
  if (reason === 'closed') return showGetJdDone(tabId, url, 'This job is closed or removed.', 'info');
  if (reason === 'not-loaded') {
    return showGetJdNotice(
      tabId,
      url,
      "The job didn't load. Sign in or finish the browser check, then click Try again.",
      ['try_again', 'send_anyway'],
    );
  }
  if (reason === 'uncertain') {
    return showGetJdNotice(tabId, url, 'Not sure this is a job page.', ['send_anyway', 'never_on_site'], {
      blockedUrlFragment: suggestBlockedUrlFragment(url),
    });
  }
  chrome.tabs.sendMessage(tabId, { type: 'QTS_NOT_JOB_PAGE' }, { frameId: 0 }).catch(() => {});
  return undefined;
}

// The Manager's Get JD mode, asked once a minute at most: every page opened needs it.
let getJdModeCache = null;
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.qtsGetJdOn || changes.qtsSessionUser)) getJdModeCache = null;
});
const GET_JD_MODE_CACHE_MS = 60_000;
async function readGetJdModeResult() {
  const { qtsSessionUser } = await chrome.storage.local.get(['qtsSessionUser']);
  const owner = qtsSessionUser?.id || '';
  if (getJdModeCache && getJdModeCache.owner === owner && Date.now() - getJdModeCache.at < GET_JD_MODE_CACHE_MS) {
    return getJdModeCache.result;
  }
  const result = await workerApiRequest('GET', '/api/extension/get-jd/mode');
  getJdModeCache = result.success === true ? { owner, at: Date.now(), result } : null;
  return result;
}
async function readGetJdModeCached() {
  const result = await readGetJdModeResult().catch(() => null);
  return result?.success === true ? result.mode : null;
}

// Super Admin's sites that are never jobs, loaded with the Manager's blocked URLs (same cache).
async function isGetJdSkipSite(url) {
  const stored = await chrome.storage.local.get([GET_JD_SKIP_SITES_STORAGE_KEY]);
  const sites = Array.isArray(stored[GET_JD_SKIP_SITES_STORAGE_KEY]) ? stored[GET_JD_SKIP_SITES_STORAGE_KEY] : [];
  return sites.some((site) => self.__qtsJobDetectionUrlRules.skipSiteMatches(url, site));
}

// The job the Manager checks before Gemini: the page's full JD and the title and company read
// from the page (its job data or heading). Every field can be changed in the panel.
// listPage: a search page showing one selected job (LinkedIn, Indeed), which must stay open.
async function readGetJdDraftJob(tabId, url, description, visible = null) {
  // The tab's last job-page check (often the highlighter's) while the page has not changed since.
  const evaluation = await evaluateJobPageUnlessUnchanged(tabId, url).catch(() => null);
  const found = evaluation?.identity || {};
  const listPage = evaluation?.listPage === true;
  // (2026-12-24, the Manager) The title and company the visible job names, checked against its text
  // (verifyJob, as Bulk add does); the page check's own guess is one more candidate and the fallback.
  const checked = visible?.page ? self.__qtsBulkJobReader.visibleJobOf({
    ...visible.page,
    titles: [...(visible.page.titles || []), found.jobTitle].filter(Boolean),
    companies: [...(visible.page.companies || []), found.company].filter(Boolean),
  }, visible.boards, url) : null;
  const title = String(checked?.title || found.jobTitle || '').trim().slice(0, 500);
  const company = String(checked?.company || found.company || '').trim().slice(0, 500);
  return {
    draftJob: {
      jobUrl: url,
      title,
      company,
      // The company and title first when the job's text does not name them (Gemini reads them from it).
      description: self.__qtsBulkJobReader.withJobHeader(String(description || ''), title, company),
    },
    listPage,
    // A job page for sure (job data, or a titled description), never only "plausible": only such a page is
    // sent to Gemini without the panel (2026-12-01).
    surelyJob: evaluation?.isJobPage === true && evaluation.reason !== 'plausible',
  };
}

function getJdDraftResult(initialResult, tab, draftJob) {
  return {
    ...initialResult,
    pageTitle: tab.title || '',
    status: 'draft',
    evaluationMode: 'gemini',
    classification: null,
    draftJob,
    message: draftJob.description.trim()
      ? 'Check the job details, then send them to Gemini.'
      : 'No job text was found on this page. Paste the JD to send it, or mark the page as not a job.',
    updatedAt: Date.now(),
  };
}

// A draft from the panel, checked like the server checks it; null when it can't be sent.
function readGetJdDraftFromPanel(value, url) {
  if (!value || typeof value !== 'object') return null;
  const text = (key, limit) => (typeof value[key] === 'string' ? value[key].trim() : '').slice(0, limit + 1);
  const draft = { jobUrl: url, title: text('title', 500), company: text('company', 500), description: text('description', 100_000) };
  // Title and company may be left empty: Gemini reads them from the JD.
  if (draft.title.length > 500 || draft.company.length > 500) return null;
  if (!draft.description || draft.description.length > 100_000) return null;
  return draft;
}

// The draft panel's buttons. Each acts only on this tab's current draft.
async function handleGetJdDraftAction(tabId, msg) {
  const tab = await getTab(tabId);
  const current = await readGetJdResultForTab(tabId);
  // After a check (any result but one still running), the same job can be edited and checked again.
  // Close: the job tab closes, unless closing it is not safe (pinned, a search page showing one
  // job, a QTS work tab, the window's last tab); then the panel only hides.
  if (msg.type === 'QTS_GET_JD_CLOSE_JOB_TAB') {
    if (!tab?.url || !(current?.status === 'draft' || current?.fromDraft === true)) return { ok: true, closed: false };
    const windowTabs = await chrome.tabs.query({ windowId: tab.windowId });
    const safe = !tab.pinned && current.listPage !== true && windowTabs.length > 1 && !(await isWorkflowTab(tabId, tab));
    if (!safe) return { ok: true, closed: false };
    await cancelGetJdClose(tabId);
    await chrome.tabs.remove(tabId);
    return { ok: true, closed: true };
  }
  if (msg.type === 'QTS_GET_JD_MANUAL_DRAFT') return startManualGetJdFromDraft(tabId, tab, current, msg.job);
  if (msg.type === 'QTS_GET_JD_RESTORE_DRAFT') {
    if (!tab?.url || (current?.fromDraft !== true && current?.manualFromDraft !== true) || !current.draftJob || current.status === 'processing' || getJdInFlightTabs.has(tabId)) {
      return { ok: false, error: 'This job cannot be edited right now.' };
    }
    // Editing keeps the tab: the result's countdown stops.
    await cancelGetJdClose(tabId);
    const { fromDraft: _fromDraft, closesAt: _closesAt, manualFromDraft: _manual, ...rest } = current;
    await saveGetJdResult(tabId, { ...getJdDraftResult(rest, tab, current.draftJob), rereadAt: Date.now() });
    return { ok: true };
  }
  if (!tab?.url || current?.status !== 'draft') {
    return { ok: false, error: 'This page has no job waiting to be checked. Reload the page to read it again.' };
  }
  const url = tab.url;
  if (msg.type === 'QTS_GET_JD_DISMISS_DRAFT') {
    await saveGetJdResult(tabId, { ...current, status: 'dismissed', message: 'Marked as not a job.', updatedAt: Date.now() });
    return { ok: true };
  }
  if (msg.type === 'QTS_GET_JD_NEVER_ON_SITE') {
    const host = new URL(url).hostname.replace(/^www\./i, '');
    const result = await workerApiRequest('POST', '/api/extension/job-detection-url-rules', { url: host });
    // 409: the site is blocked already, which is what the Manager asked for.
    if (result.success === true) await saveManagerJobDetectionUrlRulesResponse(result);
    else if (result._httpStatus === 409) await refreshManagerJobDetectionUrlRules().catch(() => {});
    else return { ok: false, error: result.message || 'Could not block this site.' };
    await saveGetJdResult(tabId, { ...current, status: 'dismissed', message: `Get JD will not run on ${host} again.`, updatedAt: Date.now() });
    return { ok: true, host };
  }
  if (msg.type === 'QTS_GET_JD_REREAD_DRAFT') {
    const jobText = await readGetJdJobText(tabId, url);
    if (jobText.applyFormOnly) return { ok: false, error: 'This page has only the application form. Open the job description instead.' };
    if (jobText.text.length > 100_000) return { ok: false, error: 'The JD exceeds the 100,000-character limit. Nothing was truncated.' };
    const { draftJob: found } = await readGetJdDraftJob(tabId, url, jobText.text, jobText.visible);
    // The JD is read again; a title or company the page didn't give before is filled in.
    const draftJob = {
      ...current.draftJob,
      description: found.description,
      title: current.draftJob?.title || found.title,
      company: current.draftJob?.company || found.company,
    };
    await saveGetJdResult(tabId, { ...getJdDraftResult(current, tab, draftJob), rereadAt: Date.now() });
    return { ok: true };
  }
  const draftJob = readGetJdDraftFromPanel(msg.job, url);
  if (!draftJob) return { ok: false, error: 'Enter the JD (at most 100,000 characters) before sending it to Gemini.' };
  if (getJdInFlightTabs.has(tabId)) return { ok: false, error: 'Get JD is already working on this page.' };
  // Runs on its own; the panel follows the result as it changes.
  processGetJdPage(tabId, url, `send:${Date.now()}`, { draftJob, listPage: current.listPage === true, autoRetryRunId: current.runId }).catch((error) => {
    console.warn('[QTS Get JD] Could not send the checked job:', error);
  });
  return { ok: true };
}

/**
 * "Add manually" (2026-12-10): in Gemini mode, the job in the panel goes to the manual review
 * instead of Gemini: every candidate by category, the Manager ticks who gets it and saves. Offered
 * on the "Check this job" draft and on a Gemini result that saved nothing. Gemini is not called.
 */
async function startManualGetJdFromDraft(tabId, tab, current, panelJob) {
  const usable = current && current.status !== 'processing' && !getJdInFlightTabs.has(tabId)
    && (current.status === 'draft' || (current.fromDraft === true && current.draftJob));
  if (!tab?.url || !usable) return { ok: false, error: 'This job cannot be added right now.' };
  const draftJob = readGetJdDraftFromPanel(current.status === 'draft' ? panelJob : current.draftJob, tab.url);
  if (!draftJob) return { ok: false, error: 'Enter the JD (at most 100,000 characters) before adding the job.' };
  // Gemini's reading of a checked job fills a title or company the page did not give.
  const verdictJob = current.classification?.job || {};
  const title = draftJob.title || String(verdictJob.title || '').trim().slice(0, 500);
  const company = draftJob.company || String(verdictJob.company || '').trim().slice(0, 500);
  await cancelGetJdClose(tabId);
  const check = await workerApiRequest('POST', '/api/extension/get-jd/check', {
    scope: 'manual',
    job: { jobUrl: tab.url, jobTitle: title, company },
  });
  if (check.success !== true) return { ok: false, error: check.message || 'QTS could not load the candidates.' };
  const checkedProfiles = Array.isArray(check.profiles) ? check.profiles.filter((profile) => profile && typeof profile.id === 'string') : [];
  if (!checkedProfiles.some((profile) => !GET_JD_FIXED_STATES.has(getJdProfileState(profile)))) {
    return { ok: false, error: 'No active candidates are available. Check candidate status and profile experience in QTS.' };
  }
  // Category hint: who fits this job best is ranked and ticked; the Manager reviews before Save.
  const hinted = await applyCategoryHint(checkedProfiles, { title, description: draftJob.description });
  const profiles = hinted.profiles;
  const { fromDraft: _fromDraft, closesAt: _closesAt, keptOpen: _keptOpen, ...rest } = current;
  await saveGetJdResult(tabId, {
    ...rest,
    status: 'complete',
    evaluationMode: 'manual',
    // "Back" in the review returns to the "Check this job" draft.
    manualFromDraft: true,
    draftJob: { ...draftJob, title, company },
    message: 'Added by hand, without Gemini. Tick the candidates, then Save.',
    summaryText: '',
    hasDuplicates: check.exists === true,
    classification: {
      isJobPage: true,
      isRemote: true,
      matchingProfileIds: [],
      job: { title, company, description: draftJob.description, jobUrl: tab.url },
    },
    profiles,
    // Candidates who have the job already start ticked (unticking one removes it on Save), and so do
    // the category hint's picks.
    selectedProfileIds: [...new Set([
      ...profiles.filter((profile) => getJdProfileState(profile) !== 'available').map((profile) => profile.id),
      ...hinted.tickedIds,
    ])],
    categoryHint: hinted.categoryHint,
    jobDescription: draftJob.description,
    updatedAt: Date.now(),
  });
  return { ok: true };
}

// A JD this long (or longer), with its title and company read, is sent to Gemini without the panel.
const GET_JD_AUTO_SEND_MIN_CHARS = 1000;
/** Sends a page's well-read job to Gemini once its reading step has let go of the tab (at most 5 s). */
function sendGetJdDraftWhenFree(tabId, url, options) {
  (async () => {
    for (let waited = 0; waited < 5000 && getJdInFlightTabs.has(tabId); waited += 100) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if ((await getTab(tabId))?.url !== url) return;
    await processGetJdPage(tabId, url, `auto:${Date.now()}`, options);
  })().catch((error) => console.warn('[QTS Get JD] Could not send the job read from the page:', error));
}

// options.force runs Get JD without the job-page check and reads the page as it is ("Send anyway").
// options.draftJob sends the job the Manager checked in the panel to Gemini (Gemini mode).
async function processGetJdPage(tabId, url, documentId = '', options = {}) {
  if (!isExtractablePageUrl(url) || isChatGptHostUrl(url)) return;
  if (getJdInFlightTabs.has(tabId) || getJdHelperTabs.has(tabId)) return;

  if (!(await isGetJdActive())) return;
  // Starts when the page HTML is ready; detection itself waits for the content to settle.
  const tab = await getTab(tabId);
  if (!tab?.id || tab.url !== url) return;
  // Pages Generation or Apply opened are theirs: no check, no Gemini request, no panel or auto-close.
  if (await isWorkflowTab(tabId, tab)) return;

  if (await isPageBlockedForManager(url)) {
    // (2026-12-10, the Manager) A Site Setting blocked page just opened while Get JD is on closes at once.
    // Tabs that were already open are left as they are; never a pinned tab or the window's last one.
    if (options.opened === true && !tab.pinned) {
      const windowTabs = await chrome.tabs.query({ windowId: tab.windowId }).catch(() => []);
      if (windowTabs.length > 1 && (await getTab(tabId))?.url === url) await chrome.tabs.remove(tabId).catch(() => {});
    }
    return;
  }
  // Super Admin's list of sites that are never jobs (Settings): nothing is read or sent there.
  if (await isGetJdSkipSite(url)) return;

  const pageKey = `${documentId}:${url}`;
  if (getJdLastPageByTab.get(tabId) === pageKey) return;
  // Claiming the page first lets a newer navigation in this tab cancel this check.
  getJdLastPageByTab.set(tabId, pageKey);
  chrome.tabs.sendMessage(tabId, { type: 'QTS_GET_JD_OUTCOME', outcome: { kind: 'clear' } }, { frameId: 0 })
    .catch(() => {});
  let listPage = false;
  let identity = { jobUrl: url, jobTitle: '', company: '' };
  // Gemini mode never guesses whether a page is a job: every page not skipped above is read and
  // shown to the Manager to check, and Gemini runs only when the Manager sends it. An unknown
  // mode (no answer yet) takes this path too; the request below settles it or retries.
  const reviewFirst = Boolean(options.draftJob) || (!options.force && (await readGetJdModeCached()) !== 'manual');
  if (reviewFirst) {
    // Nothing to detect; the page's title and company are read with its text.
    listPage = options.listPage === true;
  } else if (options.force) {
    const snapshot = await evaluateJobPageForManager(tabId).catch(() => null);
    listPage = snapshot?.listPage === true;
    identity = snapshot?.identity || identity;
  } else {
    const detection = await detectGetJdJobPage(tabId, url, pageKey);
    // Read 2 s after opening while still loading, and no job found yet: read again once it is ready.
    if (detection.status === 'rejected' && detection.reason !== 'closed' && getJdEarlyStarted.has(documentId)
      && getJdReadyByTab.get(tabId)?.documentId !== documentId) {
      getJdEarlyStarted.delete(documentId);
      if (getJdLastPageByTab.get(tabId) === pageKey) getJdLastPageByTab.delete(tabId);
      getJdEarlyRetry.set(tabId, { documentId, url });
      return;
    }
    if (detection.status === 'rejected') {
      getJdFinishedPageByTab.set(tabId, { url, listPage: detection.listPage === true });
      await showGetJdRejection(tabId, url, detection.reason);
    }
    if (detection.status !== 'pass') return;
    listPage = detection.listPage === true;
    identity = detection.identity || identity;
  }
  if (getJdInFlightTabs.has(tabId)) return;
  getJdFinishedPageByTab.set(tabId, { url, listPage });
  getJdInFlightTabs.add(tabId);

  const initialResult = {
    tabId,
    pageUrl: url,
    runId: options.autoRetryRunId || `${Date.now()}:${documentId}`,
    pageTitle: tab.title || '',
    sessionOwner: self.__qtsGetJdNotifications.sessionKey(await chrome.storage.local.get(['authExpiresAt', 'qtsSessionUser'])),
    status: 'processing',
    message: options.draftJob ? 'Checking this job with Gemini…' : 'Reading this page and checking Jobs and Bids…',
    // A checked job keeps its draft on every result, so the panel can show its progress and result
    // and the Manager can edit and check it again, for as long as the tab is open.
    ...(options.draftJob ? { fromDraft: true, draftJob: options.draftJob, listPage: options.listPage === true } : {}),
    // Gemini mode's results are shown only on their own job page (panel, launcher, tab icon), never
    // as toasts or history on other pages.
    ...(reviewFirst ? { pageOnly: true } : {}),
    updatedAt: Date.now(),
    classification: null,
  };
  let claimedJobKey = null;
  // The page read well and was handed to the sending step (same run): not "stopped" when this ends.
  let handedOff = false;
  const autoRetryAttempt = options.autoRetryAttempt ?? 0;
  let waitingForRetry = false;
  const retryLater = async (result) => {
    const plan = self.__qtsGetJdAutoRetry.planRetry(result, autoRetryAttempt, Date.now());
    if (!plan) return false;
    waitingForRetry = true;
    await waitForGetJdAutoRetry(tabId, url, initialResult, plan, {
      attempt: autoRetryAttempt, force: options.force === true, draftJob: options.draftJob || null,
    });
    return true;
  };
  // Reading a page for the Manager to check is quiet: no "Checking" entry in Get JD history or
  // toast for every page opened. Sending a checked draft is reported as before.
  const quietRead = reviewFirst && !options.draftJob;
  try {
    await cancelGetJdAutoRetry(tabId);
    await saveGetJdResult(tabId, {
      ...initialResult,
      classification: { isJobPage: true },
    }, !quietRead);
    const token = await self.__qtsAccountAuth?.getWorkerAuthToken?.();
    if (!token) {
      await saveGetJdResult(tabId, {
        ...initialResult,
        status: 'error',
        message: 'Your extension session has expired. Sign in again.',
        updatedAt: Date.now(),
      });
      return;
    }

    claimedJobKey = self.__qtsJobPageDetection.normalizeIdentityUrl(url);
    if (getJdInFlightJobKeys.has(claimedJobKey)) {
      claimedJobKey = null;
      await saveGetJdResult(tabId, { ...initialResult, status: 'duplicate', message: 'Another tab is already checking this job.', updatedAt: Date.now() });
      await showGetJdDone(tabId, url, 'Another tab is already checking this job.', 'info');
      return;
    }
    getJdInFlightJobKeys.add(claimedJobKey);
    if (!(await isGetJdActive()) || (await getTab(tabId))?.url !== url) return;
    const modeResult = await readGetJdModeResult();
    if (modeResult.success !== true) {
      if (await retryLater(modeResult)) return;
      throw new Error(modeResult.message || 'Could not load the Get JD matching mode.');
    }
    // Jobs/Bids duplicate check (no AI): a job already in QTS is skipped, never shown or sent.
    const checkDuplicate = async (job) => {
      const precheck = await workerApiRequest('POST', '/api/extension/get-jd/check', { scope: 'global', job }, { timeoutMs: 20000 });
      if (precheck.success !== true || typeof precheck.skip !== 'boolean') {
        if (await retryLater(precheck)) return null;
        throw new Error(precheck.message || 'Could not check Jobs and Bids. Refresh to retry; Gemini was not called.');
      }
      if (precheck.skip) {
        await saveGetJdResult(tabId, { ...initialResult, status: 'duplicate', message: 'This job already exists in QTS Jobs or Bids. Skipped.', updatedAt: Date.now() });
        await showGetJdDone(tabId, url, 'Already in QTS Jobs or Bids. Skipped.', 'info');
        await closeConfirmedGetJdDuplicate(tabId, url);
        return null;
      }
      return precheck;
    };
    if (modeResult.mode === 'gemini' && !options.draftJob) {
      // Step 1: extract the page's full JD, title and company once, as soon as its text shows;
      // then check Jobs/Bids with them; then hand the job to the Manager (Send checks again).
      // Text that can't be read leaves the JD box empty for the Manager to paste into; only an
      // over-long JD stops here.
      const jobText = await (options.force
        ? readVisiblePageText(tabId, true).then((text) => ({ text, descriptionUrl: '', applyFormOnly: false }))
        : readGetJdJobText(tabId, url)
      ).catch((error) => {
        if (/100,000-character limit/.test(String(error?.message || error))) throw error;
        return { text: '', descriptionUrl: '', applyFormOnly: false };
      });
      if (jobText.applyFormOnly) {
        const message = 'This page has only the application form. Open the job description, and Get JD runs there.';
        await saveGetJdResult(tabId, { ...initialResult, pageTitle: tab.title || '', status: 'error', message, updatedAt: Date.now() });
        await showGetJdNotice(tabId, url, message, ['open_description', 'send_anyway'], {
          descriptionUrl: jobText.descriptionUrl,
        });
        return;
      }
      if (jobText.text.length > 100_000) throw new Error('The original JD exceeds the 100,000-character limit. Nothing was truncated or saved.');
      if (!(await isGetJdActive()) || (await getTab(tabId))?.url !== url) return;
      const { draftJob, listPage: draftListPage, surelyJob } = await readGetJdDraftJob(tabId, url, jobText.text, jobText.visible);
      getJdFinishedPageByTab.set(tabId, { url, listPage: draftListPage });
      // (2026-12-05, the Manager's rule) A job whose own text is clearly not in English is never saved and no
      // AI is asked: the tab shows why and stays open. Only the job's text is judged (never the site's menus or
      // language picker); a short, empty or mixed text is kept, so no English job is lost.
      const language = self.__qtsTextLanguage?.judge(draftJob.description, 'description');
      if (language?.verdict === 'foreign') {
        const message = `Not in English (${self.__qtsTextLanguage.languageName(language.language)}): skipped, not saved.`;
        await saveGetJdResult(tabId, { ...initialResult, pageTitle: draftJob.title || tab.title || '', status: 'duplicate', notEnglish: true, message, updatedAt: Date.now() });
        await showGetJdDone(tabId, url, message, 'info');
        return;
      }
      if (!(await checkDuplicate({ jobUrl: url, jobTitle: draftJob.title, company: draftJob.company }))) return;
      if (!(await isGetJdActive()) || (await getTab(tabId))?.url !== url) return;
      // A Site Setting rule added while the page was read: no draft is shown.
      if (await isPageBlockedForManager(url)) return;
      // (2026-12-01, the Manager) A JD read well (1,000+ characters, title and company found) goes to
      // Gemini at once, without the panel; the result shows as the usual note, then the tab closes. A short
      // or empty one (or one opened with "Send anyway") is shown in the panel, to paste and send by hand.
      const readWell = !options.force && surelyJob && draftJob.description.trim().length >= GET_JD_AUTO_SEND_MIN_CHARS
        && Boolean(draftJob.title.trim()) && Boolean(draftJob.company.trim());
      if (readWell) {
        handedOff = true;
        sendGetJdDraftWhenFree(tabId, url, { draftJob, listPage: draftListPage, autoRetryRunId: initialResult.runId });
        return;
      }
      await saveGetJdResult(tabId, { ...getJdDraftResult(initialResult, tab, draftJob), listPage: draftListPage });
      return;
    }
    if (modeResult.mode === 'gemini') {
      // Step 2: the Manager sent the draft. Its title and company are checked against Jobs/Bids
      // again (they may have been edited), then only the Manager's text goes to Gemini.
      const draftJob = options.draftJob;
      const pageText = draftJob.description;
      const precheck = await checkDuplicate({ jobUrl: url, jobTitle: draftJob.title, company: draftJob.company });
      if (!precheck) return;
      if (!(await isGetJdActive()) || (await getTab(tabId))?.url !== url) return;
      // A waiting job retrying on its own isn't the Manager being active.
      if (!options.autoRetryAttempt) await self.__qtsIdlePacing.noteActivity();
      const geminiResult = await workerApiRequest('POST', '/api/extension/get-jd', {
        pageUrl: url,
        pageTitle: draftJob.title || tab.title || documentId || url,
        pageText,
        originalDescription: pageText,
        precheckToken: precheck.precheckToken,
        openerUrl: await tabOpenedFrom(tabId),
      });
      if (geminiResult.success !== true) {
        // The diagnostic code (for example gemini_http_400) names the real cause for troubleshooting.
        console.warn('[QTS Get JD] Gemini evaluation failed:', geminiResult.diagnosticCode || `HTTP ${geminiResult._httpStatus || '?'}`);
        if (await retryLater(geminiResult)) return;
        if (self.__qtsGetJdAutoRetry.isFinalFailure(geminiResult)) {
          const reason = geminiResult.message || 'The AI model could not read this page.';
          await saveGetJdResult(tabId, { ...initialResult, status: 'error', message: reason, updatedAt: Date.now() });
          await showGetJdNotice(tabId, url, reason, [], { tone: 'error' });
          return;
        }
        throw new Error(geminiResult.message || 'Gemini candidate matching failed.');
      }
      // Gemini's verdict is final, so a page it rejects closes like a finished one.
      if (geminiResult.classification?.isJobPage !== true) {
        const reason = geminiResult.classification?.job?.reason;
        const message = geminiResult.message || (
          typeof reason === 'string' && reason.trim()
            ? `Not a valid job page: ${reason.trim()}`
            : 'Gemini determined this is not a job page.'
        );
        await saveGetJdResult(tabId, {
          ...initialResult,
          pageTitle: tab.title || '',
          status: 'error',
          message,
          classification: geminiResult.classification,
          updatedAt: Date.now(),
        });
        await showGetJdDone(tabId, url, message, 'info');
        return;
      }
      if (geminiResult.classification?.isRemote !== true) {
        const reason = geminiResult.classification?.job?.reason;
        const message = geminiResult.message || (
          typeof reason === 'string' && reason.trim()
            ? `Not eligible: ${reason.trim()}`
            : 'The job does not pass the saved remote eligibility rules.'
        );
        await saveGetJdResult(tabId, {
          ...initialResult,
          pageTitle: tab.title || '',
          status: 'error',
          message,
          classification: geminiResult.classification,
          updatedAt: Date.now(),
        });
        await showGetJdDone(tabId, url, message, 'info');
        return;
      }
      const profiles = Array.isArray(geminiResult.profiles) ? geminiResult.profiles : [];
      const autoSavedProfileIds = Array.isArray(geminiResult.autoSavedProfileIds)
        ? geminiResult.autoSavedProfileIds.filter((id) => typeof id === 'string')
        : [];
      // Only when no account can be added or unchecked is there nothing to review.
      // 7 days after its first application (any account), a job is skipped for everyone.
      if (geminiResult.expiredApplication) {
        await saveGetJdResult(tabId, {
          ...initialResult,
          pageTitle: tab.title || '',
          status: 'duplicate',
          message: geminiResult.message,
          toastKind: 'applied',
          toastMessage: geminiResult.message,
          inJobs: false,
          inBids: true,
          updatedAt: Date.now(),
        });
        await showGetJdDone(tabId, url, geminiResult.message, 'info');
        return;
      }
      // Gemini's answer in plain words: who the job was saved for now, or why nothing was saved.
      // Candidates saved by this check are "saved", never "already had it".
      const savedNames = profiles.filter((profile) => autoSavedProfileIds.includes(profile.id)).map((profile) => profile.name).filter(Boolean);
      const savedNow = autoSavedProfileIds.length;
      // (By name, 2026-12-01: "Saved for Andrei Sava, Maria Pop and 2 more".)
      const savedFor = savedNames.length
        ? `${savedNames.slice(0, 3).join(', ')}${savedNames.length > 3 ? ` and ${savedNames.length - 3} more` : ''}`
        : `${savedNow} candidate${savedNow === 1 ? '' : 's'}`;
      const resultMessage = geminiResult.autoSaveFailureCount > 0
        ? geminiResult.message
        : savedNow
          ? `Saved for ${savedFor}.`
          : 'No matching candidate for this job.';
      // Only when this check saved nothing and every candidate had the job before is it a repeat.
      if (!savedNow && !(geminiResult.autoSaveFailureCount > 0)
        && profiles.every((profile) => GET_JD_FIXED_STATES.has(getJdProfileState(profile)))) {
        await saveGetJdResult(tabId, {
          ...initialResult,
          pageTitle: tab.title || '',
          status: 'duplicate',
          message: 'Every candidate already had this job before this check. Nothing new was saved.',
          toastKind: geminiResult.toastKind,
          toastMessage: geminiResult.toastMessage,
          inJobs: geminiResult.inJobs === true,
          inBids: geminiResult.inBids === true,
          updatedAt: Date.now(),
        });
        await showGetJdDone(tabId, url, 'Every candidate already had this job. Nothing new was saved.', 'info');
        return;
      }
      const matchingIds = new Set(geminiResult.classification.matchingProfileIds || []);
      const matchingAvailableProfiles = profiles.filter(
        (profile) => profile.available !== false && matchingIds.has(profile.id),
      );
      await saveGetJdResult(tabId, {
        ...initialResult,
        pageTitle: tab.title || '',
        status: 'complete',
        message: resultMessage,
        // The alert and summary say what this check did, not which candidates "already have" the job
        // (those just saved would count as having it).
        hasDuplicates: geminiResult.exists === true,
        toastKind: savedNow ? 'saved' : 'none',
        toastMessage: resultMessage,
        summaryText: resultMessage,
        updatedAt: Date.now(),
        // Gemini is skipped when every account already has the job; the page details stand in.
        classification: {
          ...geminiResult.classification,
          job: geminiResult.classification.job || {
            title: tab.title || '',
            company: '',
            jobUrl: url,
            reason: geminiResult.message || '',
          },
        },
        evaluationMode: 'gemini',
        autoSaveFailureCount: geminiResult.autoSaveFailureCount || 0,
        jobDescription: geminiResult.jobDescription || geminiResult.classification.job?.description || '',
        profiles,
        autoSavedProfileIds,
        // Accounts that have the job (saved earlier or auto-saved now) start checked.
        selectedProfileIds: [...new Set([
          ...profiles
            .filter((profile) => getJdProfileState(profile) !== 'available')
            .map((profile) => profile.id),
          ...autoSavedProfileIds,
          ...matchingAvailableProfiles.map((profile) => profile.id),
        ])],
      });
      // Gemini's picks are final: no manual review. The job is saved for the candidates it matched
      // (or for none); the panel shows the result and the tab closes 10 seconds later. Only a failed
      // save stays open, so the Manager can retry it.
      if (!(geminiResult.autoSaveFailureCount > 0)) {
        if (savedNow > 0) await showGetJdResultThenClose(tabId, url, resultMessage, 'success');
        else await showGetJdDone(tabId, url, resultMessage, 'info');
      }
      return;
    }

    const extraction = await extractJobFromTab(tabId, { requireCompany: false });
    if (!(await isGetJdActive())) return;
    if (extraction.error) {
      await saveGetJdResult(tabId, {
        ...initialResult,
        pageTitle: extraction.title || tab.title || '',
        status: 'error',
        message: extraction.error,
        updatedAt: Date.now(),
      });
      await showGetJdNotice(tabId, url, extraction.error, ['try_again']);
      return;
    }

    if (!(await isGetJdActive())) return;
    const pageUrl = extraction.url || url;
    const extractedJobDetails = normalizeDetectedJobData(extraction.data, pageUrl);
    const originalJob = await readGetJdJobText(tabId, url).catch(() => ({ text: '' }));
    extractedJobDetails.description = originalJob.text || '';
    // (2026-12-24) The title and company the visible job names, checked against its text; the page's own when it names none.
    if (originalJob.visible?.page) {
      const checked = self.__qtsBulkJobReader.visibleJobOf({
        ...originalJob.visible.page,
        titles: [...(originalJob.visible.page.titles || []), extractedJobDetails.title].filter(Boolean),
        companies: [...(originalJob.visible.page.companies || []), extractedJobDetails.company].filter(Boolean),
      }, originalJob.visible.boards, pageUrl);
      if (checked.title) extractedJobDetails.title = checked.title;
      if (checked.company) extractedJobDetails.company = checked.company;
    }
    extractedJobDetails.description = self.__qtsBulkJobReader.withJobHeader(extractedJobDetails.description, extractedJobDetails.title, extractedJobDetails.company);
    if (extractedJobDetails.description.length > 100_000) throw new Error('The original JD exceeds the 100,000-character limit. Nothing was truncated or saved.');
    // Detection already passed; only a blocked-URL rule added meanwhile stops the check here.
    if (await isPageBlockedForManager(url)) {
      await saveGetJdResult(tabId, { ...initialResult, status: 'cancelled', updatedAt: Date.now() });
      return;
    }
    // A job page checked by Get JD: the Manager is browsing, so this Chrome is not idle.
    await self.__qtsIdlePacing.noteActivity();
    // Manual mode checks duplicates per candidate so existing Jobs/Bids stay selected,
    // while other candidates can still be selected for this same job.
    const result = await workerApiRequest('POST', '/api/extension/get-jd/check', {
      scope: 'manual',
      job: {
        jobUrl: extractedJobDetails.url,
        jobTitle: extractedJobDetails.title,
        company: extractedJobDetails.company,
      },
    });
    if (result.success !== true) {
      throw new Error(result.message || 'Get JD duplicate check failed.');
    }
    if (!(await isGetJdActive())) return;

    const checkedProfiles = Array.isArray(result.profiles)
      ? result.profiles.filter((profile) => profile && typeof profile.id === 'string')
      : [];
    // Category hint: who fits this job best is ranked and ticked; the Manager reviews before Save.
    const hinted = await applyCategoryHint(checkedProfiles, {
      title: extractedJobDetails.title,
      description: extractedJobDetails.description,
    });
    const profiles = hinted.profiles;
    if (!(await isGetJdActive())) return;
    const matchingProfileIds = new Set(
      Array.isArray(result.matchingProfileIds)
        ? result.matchingProfileIds.filter((id) => typeof id === 'string')
        : [],
    );
    const recommendedProfileIds = profiles
      .filter((profile) => profile.recommended === true || matchingProfileIds.has(profile.id))
      .map((profile) => profile.id);
    // The review stays open while any account can still be added or unchecked.
    const actionableProfiles = profiles.filter((profile) => !GET_JD_FIXED_STATES.has(getJdProfileState(profile)));
    if (actionableProfiles.length === 0) {
      const message = 'No active candidates are available. Check candidate status and profile experience in QTS.';
      await saveGetJdResult(tabId, { ...initialResult, status: 'error', message, updatedAt: Date.now() });
      await showGetJdNotice(tabId, url, message, ['try_again']);
      return;
    }
    const currentTab = await getTab(tabId);
    if (!currentTab?.url || currentTab.url !== url || !(await isGetJdActive())) return;

    await saveGetJdResult(tabId, {
      ...initialResult,
      pageTitle: extraction.title || tab.title || '',
      status: 'complete',
      message: result.message || 'Select candidates to save this job.',
      hasDuplicates: result.exists === true,
      toastKind: result.toastKind,
      toastMessage: result.toastMessage,
      updatedAt: Date.now(),
      classification: {
        isJobPage: true,
        isRemote: /\bremote\b/i.test(
          `${extractedJobDetails.workplaceType} ${extractedJobDetails.location}`,
        ),
        matchingProfileIds: recommendedProfileIds,
        job: {
          title: extractedJobDetails.title,
          company: extractedJobDetails.company,
          location: extractedJobDetails.location,
          description: extractedJobDetails.description,
          country: extractedJobDetails.country,
          employmentType: extractedJobDetails.employmentType,
          workplaceType: extractedJobDetails.workplaceType,
          salary: extractedJobDetails.salary,
          jobUrl: extractedJobDetails.url,
        },
      },
      profiles: profiles.map((profile) => ({
        ...profile,
        recommended: profile.recommended === true || matchingProfileIds.has(profile.id),
      })),
      summaryText: result.summary?.text || '',
      // Accounts that already have the job start checked; unchecking one removes it on Save.
      // The category hint's picks start checked too.
      selectedProfileIds: [
        ...new Set([
          ...profiles
            .filter((profile) => getJdProfileState(profile) !== 'available')
            .map((profile) => profile.id),
          ...recommendedProfileIds,
          ...hinted.tickedIds,
        ]),
      ],
      categoryHint: hinted.categoryHint,
      jobDescription: extractedJobDetails.description,
    });
  } catch (error) {
    if (!(await isGetJdActive())) return;
    console.error('[QTS Get JD] Page duplicate check failed:', error);
    const message = error instanceof Error ? error.message : 'Could not process this job page.';
    await saveGetJdResult(tabId, {
      ...initialResult,
      status: 'error',
      message,
      updatedAt: Date.now(),
    });
    await showGetJdNotice(tabId, url, `Get JD couldn't finish: ${message}`, ['try_again'], { tone: 'error' });
  } finally {
    if (!waitingForRetry && !handedOff) await finishAbandonedGetJdResult(tabId, initialResult, !quietRead).catch((error) => console.warn('[QTS Get JD] Could not finalize stopped result:', error));
    getJdInFlightTabs.delete(tabId);
    if (claimedJobKey) getJdInFlightJobKeys.delete(claimedJobKey);
    // Only the navigation monitor admits subsequent pages; never scan a tab as a side effect.
  }
}

async function enableGetJdMonitoring() {
  getJdLastPageByTab.clear();
  await getJdNavigation.enable();
}

async function isGetJdActive() {
  const stored = await chrome.storage.local.get([GET_JD_ON_KEY]);
  return stored[GET_JD_ON_KEY] === true;
}

/**
 * Get JD on, from the launcher's row or the Get JD shortcut. askAppliedCleanup: false when no
 * launcher can show the daily "Clear applied jobs?" question, so that day's question is not used up.
 */
async function turnGetJdOn({ askAppliedCleanup = true } = {}) {
  const token = await self.__qtsAccountAuth?.getWorkerAuthToken?.();
  if (!token) return { ok: false, authRequired: true, error: 'Sign in before starting Get JD.' };
  await enableGetJdMonitoring();
  // After 4:00 PM Romania time the first Get JD start of the day (in any Chrome) asks to clear
  // applied job rows; the server answers whether to ask, once a day.
  const cleanup = askAppliedCleanup
    ? await workerApiRequest('POST', '/api/extension/get-jd/applied-cleanup', { action: 'check' }).catch(() => null)
    : null;
  return {
    ok: true,
    status: 'get_jd',
    message: 'Get JD is on. QTS checks each job page you open.',
    appliedCleanupCount: cleanup?.success === true && cleanup.ask === true ? Number(cleanup.appliedCount) || 0 : 0,
  };
}

/** Get JD off; a finished review on tabId closes with it. */
async function turnGetJdOff(tabId) {
  await chrome.storage.local.set({ [GET_JD_ON_KEY]: false });
  getJdInFlightTabs.clear();
  getJdLastPageByTab.clear();
  if (tabId != null) {
    const result = await readGetJdResultForTab(tabId);
    if (result?.status === 'complete') await cancelGetJdReview(tabId);
  }
  return { ok: true, status: 'get_jd_off', message: 'Get JD cancelled.' };
}

async function verifyFormScanScripts(tabId) {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => ({
        applicationFlow: typeof window.__qtsApplicationFlow?.getNavigationBoundaryReason === 'function',
        scan: typeof window.__scanApplicationForm === 'function',
        shadowDom: typeof window.__qtsQueryAllOpenShadowRoots === 'function',
        discover: typeof window.__discoverApplicationForm === 'function',
        registry: typeof window.__qtsTemplateRegistry === 'object',
        justjoin: typeof window.__qtsPlatformJustjoin === 'object',
        learning: typeof window.__qtsLearningRecorder === 'object',
      }),
    });
    return results[0]?.result || {};
  } catch {
    return {};
  }
}

async function ensureFormScanScripts(tabId) {
  const tab = await getTab(tabId);
  if (!(await canInjectIntoTab(tab))) {
    return { ok: false, reason: 'cannot_inject', status: {} };
  }

  let status = await verifyFormScanScripts(tabId);
  if (status.applicationFlow && status.discover && status.scan && status.shadowDom) {
    return { ok: true, status };
  }

  for (const file of FORM_SCAN_SCRIPT_FILES) {
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: [file] });
    } catch (e) {
      console.warn('[QTS] inject failed:', file, e?.message || e);
    }
  }

  status = await verifyFormScanScripts(tabId);
  return {
    ok: Boolean(status.applicationFlow && status.discover && status.scan && status.shadowDom && status.learning),
    status,
  };
}

async function injectFormScan(tabId) {
  const result = await ensureFormScanScripts(tabId);
  return result.ok;
}

function isTemplateCandidateUrl(url) {
  if (!url || typeof url !== 'string') return false;
  if (/justjoin\.it\/job-offer\//i.test(url)) return true;
  return false;
}

async function readApplyTemplateMap() {
  const stored = await chrome.storage.session.get([APPLY_TEMPLATE_TAB_KEY]);
  return stored[APPLY_TEMPLATE_TAB_KEY] || {};
}

async function setApplyTemplateForTab(tabId, detection) {
  const map = await readApplyTemplateMap();
  map[String(tabId)] = detection;
  await chrome.storage.session.set({ [APPLY_TEMPLATE_TAB_KEY]: map });
}

async function getApplyTemplateForTab(tabId) {
  const map = await readApplyTemplateMap();
  return map[String(tabId)] || null;
}

async function readDiscoveryCheckpointMap() {
  const stored = await chrome.storage.session.get([DISCOVERY_CHECKPOINT_TAB_KEY]);
  return stored[DISCOVERY_CHECKPOINT_TAB_KEY] || {};
}

async function removeDiscoveryCheckpointForTab(tabId) {
  const checkpointMap = await readDiscoveryCheckpointMap();
  delete checkpointMap[String(tabId)];
  await chrome.storage.session.set({ [DISCOVERY_CHECKPOINT_TAB_KEY]: checkpointMap });
}

async function persistDiscoveryCheckpoint(tabId, discovery, reusableTemplate = null) {
  const appFlow = self.__qtsApplicationFlow;
  if (typeof appFlow?.buildDiscoveryCheckpoint !== 'function') {
    return { success: false, message: 'Discovery checkpoint helper is unavailable.' };
  }

  const checkpointMap = await readDiscoveryCheckpointMap();
  const current = checkpointMap[String(tabId)];
  const reusableCheckpoint = reusableTemplate?.navigation?.discoveryCheckpoint;
  const previous = current?.siteKey === discovery.siteKey
    ? current
    : (reusableCheckpoint?.siteKey === discovery.siteKey ? reusableCheckpoint : {});
  const checkpoint = appFlow.buildDiscoveryCheckpoint(discovery, previous);
  checkpointMap[String(tabId)] = checkpoint;
  await chrome.storage.session.set({ [DISCOVERY_CHECKPOINT_TAB_KEY]: checkpointMap });

  const fields = checkpoint.steps.flatMap((step) => step.fields.map((field) => ({
    ...field,
    fieldId: `${step.stepId}:${field.fieldId}`.slice(0, 255),
  }))).slice(0, 300);
  const coverage = {
    visibleFields: fields.length,
    matchedFields: fields.filter((field) => field.status === 'matched').length,
    unresolvedFields: fields.filter((field) => field.status !== 'matched').length,
  };
  const payload = {
    siteKey: checkpoint.siteKey,
    platform: checkpoint.platform,
    host: checkpoint.host,
    templateVersion: 'discovery-v1',
    pageSignature: discovery.pageSignature || null,
    status: coverage.matchedFields > 0 ? 'partial' : 'draft',
    coverage,
    navigation: {
      discoveryCheckpoint: checkpoint,
      candidates: discovery.navigationCandidates || [],
    },
    verification: {},
    metadata: {
      schemaVersion: 1,
      source: 'extension-discovery',
      finalBoundaryFound: checkpoint.finalBoundaryFound,
    },
    fields,
  };
  const saved = await self.__qtsApiWorker.workerApiRequest(
    'POST',
    '/api/application-templates/from-discovery',
    payload
  );
  return {
    success: Boolean(saved?.success),
    message: saved?.success ? null : (saved?.message || 'Template draft was not persisted.'),
    template: saved?.template || null,
    checkpoint,
  };
}

async function removeApplyTemplateForTab(tabId) {
  const map = await readApplyTemplateMap();
  delete map[String(tabId)];
  await chrome.storage.session.set({ [APPLY_TEMPLATE_TAB_KEY]: map });
}

function notifyApplyTemplateDetected(tabId) {
  chrome.runtime.sendMessage({ type: 'APPLY_TEMPLATE_DETECTED', tabId }).catch(() => {});
}

async function injectApplyModalWatch(tabId, url) {
  if (!/justjoin\.it\/job-offer\//i.test(url || '')) return false;
  await injectFormScan(tabId);
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: APPLY_MODAL_WATCH_FILE_LIST,
    });
    return true;
  } catch {
    return false;
  }
}

async function detectApplyTemplateOnTab(tabId, url) {
  const pageUrl = url || (await getTab(tabId))?.url;
  if (!pageUrl || !isTemplateCandidateUrl(pageUrl)) {
    await removeApplyTemplateForTab(tabId);
    return null;
  }

  const injected = await injectFormScan(tabId);
  if (!injected) return null;

  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => (window.__detectApplyTemplateOnPage
        ? window.__detectApplyTemplateOnPage()
        : null),
    });
    const detection = results[0]?.result;
    if (!detection) {
      await removeApplyTemplateForTab(tabId);
      return null;
    }
    if (!detection.templateId && !detection.applyMethod && !detection.platform) {
      await removeApplyTemplateForTab(tabId);
      return detection;
    }
    await setApplyTemplateForTab(tabId, detection);
    notifyApplyTemplateDetected(tabId);
    return detection;
  } catch {
    return null;
  }
}

async function runFormScanScript(tabId, func, args = []) {
  const tab = await getTab(tabId);
  if (!tab?.id) return { error: 'No active tab' };
  if (!isExtractablePageUrl(tab.url)) {
    return { error: restrictedPageMessage(tab.url), manualOnly: true };
  }
  const injected = await injectFormScan(tab.id);
  if (!injected) return { error: 'Could not access this page for form scanning.' };
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func,
      args,
    });
    return { success: true, result: results[0]?.result ?? null, url: tab.url, title: tab.title };
  } catch (e) {
    return { error: e.message || 'Form scan failed.' };
  }
}

async function waitForTabSettled(tabId, timeoutMs = 12000) {
  const tab = await getTab(tabId);
  if (!tab?.id) return;
  if (tab.status === 'complete') {
    await sleep(1500);
    return;
  }
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    const listener = (updatedTabId, info) => {
      if (updatedTabId !== tabId || info.status !== 'complete') return;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      setTimeout(resolve, 1500);
    };
    chrome.tabs.onUpdated.addListener(listener);
  });
}

async function scanApplicationFormOnTab(tabId, options = {}) {
  const openApplyForm = options.openApplyForm !== false;
  let applyFlow = null;

  let scanResult = await runFormScanScript(tabId, () => (
    window.__scanApplicationForm ? window.__scanApplicationForm() : null
  ));
  if (scanResult.error) return scanResult;

  let scan = scanResult.result;
  let hasForm = await runFormScanScript(
    tabId,
    (payload) => window.__looksLikeApplicationForm?.(payload),
    [scan]
  );
  let formDetected = Boolean(hasForm.result);

  if (openApplyForm && !formDetected) {
    const clickResult = await runFormScanScript(tabId, () => (
      window.__clickApplyToOpenForm ? window.__clickApplyToOpenForm() : { clicked: false, reason: 'unavailable' }
    ));
    if (clickResult.error) return clickResult;

    applyFlow = clickResult.result || { clicked: false, reason: 'unknown' };
    if (applyFlow.clicked) {
      await waitForTabSettled(tabId);
      for (let attempt = 0; attempt < 14; attempt += 1) {
        await sleep(500);
        scanResult = await runFormScanScript(tabId, () => (
          window.__scanApplicationForm ? window.__scanApplicationForm() : null
        ));
        if (scanResult.error) return scanResult;
        scan = scanResult.result;
        hasForm = await runFormScanScript(
          tabId,
          (payload) => window.__looksLikeApplicationForm?.(payload),
          [scan]
        );
        formDetected = Boolean(hasForm.result);
        if (formDetected) break;
      }
      applyFlow.formAppeared = formDetected;
      applyFlow.finalFieldCount = scan?.fields?.length || 0;
    }
  }

  return {
    success: true,
    scan,
    url: scanResult.url,
    title: scanResult.title,
    applyFlow,
    formDetected,
  };
}

function validateTemplateAgainstDiscovery(template, discovery) {
  const savedSteps = template?.navigation?.discoveryCheckpoint?.steps;
  const savedFields = Array.isArray(savedSteps)
    ? savedSteps.flatMap((step) => Array.isArray(step.fields) ? step.fields : [])
    : (Array.isArray(template?.fields) ? template.fields : []);
  const liveFields = Array.isArray(discovery?.fields) ? discovery.fields : [];
  const fieldResults = liveFields.map((field) => {
    const hints = field?.selectorHints || {};
    const question = String(field?.question || field?.label || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const match = savedFields.find((saved) => {
      if (String(saved?.fieldType || '') !== String(field?.fieldType || '')) return false;
      const savedHints = saved?.selectorHints || {};
      const exactSelector = ['id', 'name', 'data-testid'].some((key) =>
        hints[key] && savedHints[key] && String(hints[key]) === String(savedHints[key])
      );
      const savedQuestion = String(saved?.question || '').replace(/\s+/g, ' ').trim().toLowerCase();
      return exactSelector || Boolean(question && savedQuestion === question);
    });
    return {
      fieldId: String(field?.stableFieldId || field?.fieldId || 'unknown-field'),
      matched: Boolean(match),
      method: match ? 'revalidated-structure' : 'generic-scan-fallback',
    };
  });
  return {
    templateVersion: template.templateVersion || null,
    templateStatus: template.status,
    genericScanUsed: true,
    matchedFieldCount: fieldResults.filter((field) => field.matched).length,
    fallbackFieldCount: fieldResults.filter((field) => !field.matched).length,
    requiresReview: true,
    fields: fieldResults,
  };
}

async function discoverApplicationFormOnTab(tabId, options = {}) {
  const tab = await getTab(tabId);
  if (!tab?.id) return { error: 'No active tab' };
  if (!isExtractablePageUrl(tab.url)) {
    return { error: restrictedPageMessage(tab.url), manualOnly: true };
  }

  const appFlow = self.__qtsApplicationFlow;
  const mode = appFlow?.normalizeApplicationMode?.(options.mode) || 'DISCOVERY';
  const navigationAction = appFlow?.classifyNavigationAction?.('continue', { mode });
  if (mode === 'REAL_APPLICATION' && options.readOnly === false && !options.allowUserApprovedAction) {
    return {
      success: false,
      blocked: true,
      error: 'Real application mode is read-only unless the user explicitly approves a page action.',
      recovery: appFlow?.buildRecoveryErrorPayload?.({
        sessionId: options.sessionId || `tab:${tabId}`,
        stepId: 'DISCOVERY',
        errorCode: 'REAL_APPLICATION_MODE_REQUIRES_APPROVAL',
        recoverable: true,
        attempts: 1,
        action: 'USER_REQUIRED',
        diagnostics: { mode, navigationAction },
      }),
    };
  }

  const preDetectedTemplate = options.preDetectedTemplate
    || await getApplyTemplateForTab(tab.id);
  const platform = appFlow?.detectPlatformFromUrl?.(tab.url) || 'generic';
  const host = new URL(tab.url).hostname.toLowerCase();
  const siteKey = `${platform}:${host}`;
  const templateLookup = await self.__qtsApiWorker.workerApiRequest(
    'GET',
    `/api/application-templates/reuse?siteKey=${encodeURIComponent(siteKey)}&host=${encodeURIComponent(host)}&platform=${encodeURIComponent(platform)}`
  );
  const reusableTemplate = templateLookup?.success && templateLookup.safeToReuse
    ? templateLookup.template
    : null;

  const scriptReady = await ensureFormScanScripts(tab.id);
  if (!scriptReady.ok) {
    return {
      error: 'Could not load form discovery scripts on this page.',
      debug: scriptReady.status,
    };
  }

  const discoveryOptions = {
    openApplyForm: options.openApplyForm,
    allowUserApprovedAction: options.allowUserApprovedAction === true,
    expandDynamic: options.expandDynamic,
    dynamicWaitMs: options.dynamicWaitMs,
    mode,
    preDetectedTemplate,
  };

  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: (opts) => {
        const run = window.__runDiscoverApplicationForm || window.__discoverApplicationForm;
        if (!run) {
          return {
            __qtsDiscoveryError: 'Form discovery scripts are not available on this tab.',
            debug: {
              scan: !!window.__scanApplicationForm,
              discover: !!window.__discoverApplicationForm,
            },
          };
        }
        return run(opts);
      },
      args: [discoveryOptions],
    });
    const discovery = results[0]?.result;
    if (!discovery) {
      return { error: 'Form discovery returned no result. Reload the job tab and try again.' };
    }
    if (discovery.__qtsDiscoveryError) {
      return {
        error: discovery.__qtsDiscoveryError,
        warnings: discovery.warnings,
        debug: discovery.debug,
      };
    }
    discovery.siteKey = siteKey;
    discovery.host = host;
    discovery.platform = platform;
    discovery.templateVersion = reusableTemplate?.templateVersion || discovery.templateVersion || 'discovery-v1';
    const templateSave = mode === 'DISCOVERY'
      ? await persistDiscoveryCheckpoint(tab.id, discovery, reusableTemplate)
      : null;
    const templateValidation = reusableTemplate
      ? validateTemplateAgainstDiscovery(reusableTemplate, discovery)
      : null;
    return {
      success: true,
      discovery,
      scan: {
        pageUrl: discovery.scanMeta?.pageUrl || tab.url,
        pageTitle: discovery.scanMeta?.pageTitle || tab.title,
        pageStep: discovery.scanMeta?.pageStep || '',
        scannedAt: discovery.discoveredAt,
        fields: discovery.fields || [],
      },
      url: tab.url,
      title: tab.title,
      formDetected: discovery.formDetected,
      applyFlow: discovery.applyFlow,
      templateReuse: {
        found: Boolean(reusableTemplate),
        status: reusableTemplate?.status || null,
        genericScanUsed: true,
        validation: templateValidation,
      },
      templateSave,
      templateLookupError: templateLookup?.success || templateLookup?._httpStatus === 404
        ? null
        : (templateLookup?.message || 'Template lookup failed.'),
    };
  } catch (e) {
    return { error: e.message || 'Form discovery failed.' };
  }
}

async function captureApplicationStepOnTab(tabId, options = {}) {
  const tab = await getTab(tabId);
  if (!tab?.id) return { success: false, error: 'No active tab is available for Scanner verification.' };
  if (!isExtractablePageUrl(tab.url)) {
    return { success: false, error: restrictedPageMessage(tab.url), manualOnly: true };
  }
  const ready = await ensureFormScanScripts(tab.id);
  if (!ready.ok) return { success: false, error: 'Could not load Scanner verification scripts on this page.' };

  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: async ({ maxWaitMs, intervalMs, minWaitMs }) => {
        const capture = () => window.__captureApplicationStep?.();
        const signature = (scan) => JSON.stringify((scan?.fields || []).map((field) => ({
          label: String(field.label || '').replace(/\s+/g, ' ').trim().toLowerCase(),
          type: field.fieldType,
          required: Boolean(field.required),
          options: (field.options || []).map((item) => String(item).replace(/\s+/g, ' ').trim().toLowerCase()),
          section: String(field.sectionHeading || '').replace(/\s+/g, ' ').trim().toLowerCase(),
          hints: {
            tag: field.selectorHints?.tag,
            name: field.selectorHints?.name,
            role: field.selectorHints?.role,
            testId: field.selectorHints?.testId,
            automationId: field.selectorHints?.automationId,
          },
          dom: {
            control: field.domEvidence?.control
              ? {
                tag: field.domEvidence.control.tag,
                role: field.domEvidence.control.role,
                testId: field.domEvidence.control.testId,
                automationId: field.domEvidence.control.automationId,
                classes: (field.domEvidence.control.classNames || []).filter((name) =>
                  name.length <= 48
                  && !/(?:^|[-_])[a-f0-9]{8,}(?:$|[-_])/i.test(name)
                  && !/^(?:css|sc|jss|emotion|jsx)-[a-z0-9_-]{6,}$/i.test(name)
                  && !/\d{5,}/.test(name)
                ).sort(),
              }
              : null,
            ancestors: (field.domEvidence?.ancestors || []).map((node) => ({
              tag: node.tag,
              role: node.role,
              testId: node.testId,
              automationId: node.automationId,
              classes: (node.classNames || []).filter((name) =>
                name.length <= 48
                && !/(?:^|[-_])[a-f0-9]{8,}(?:$|[-_])/i.test(name)
                && !/^(?:css|sc|jss|emotion|jsx)-[a-z0-9_-]{6,}$/i.test(name)
                && !/\d{5,}/.test(name)
              ).sort(),
            })),
          },
        })));
        const startedAt = Date.now();
        let previousSignature = '';
        let stablePasses = 0;
        let latest = null;
        while (Date.now() - startedAt <= maxWaitMs) {
          latest = capture();
          if (!latest) return { success: false, error: 'Scanner capture helper is unavailable on this page.' };
          const currentSignature = signature(latest);
          if (currentSignature === previousSignature) stablePasses += 1;
          else {
            previousSignature = currentSignature;
            stablePasses = 0;
          }
          if (Date.now() - startedAt >= minWaitMs && stablePasses >= 1) {
            return { success: true, scan: latest, settled: true };
          }
          await new Promise((resolve) => setTimeout(resolve, intervalMs));
        }
        return {
          success: false,
          error: 'The application step kept changing during Scanner verification. Wait for the page to settle, then scan again.',
          scan: latest,
        };
      },
      args: [{
        maxWaitMs: 2200,
        intervalMs: 250,
        minWaitMs: 500,
      }],
    });
    const result = results[0]?.result;
    if (!result?.success) {
      return { success: false, error: result?.error || 'Scanner could not verify the current application step.' };
    }
    const capturedUrl = result.scan?.pageUrl;
    if (capturedUrl) {
      const capturedPage = new URL(capturedUrl);
      const initialPage = new URL(tab.url);
      if (capturedPage.origin !== initialPage.origin || capturedPage.pathname !== initialPage.pathname) {
        return { success: false, error: 'The application navigated to another step during Scanner verification. Scan the new step explicitly.' };
      }
    }
    return { success: true, scan: result.scan, url: tab.url, title: tab.title };
  } catch (error) {
    return { success: false, error: error?.message || 'Scanner verification capture failed.' };
  }
}

async function saveScannerStepEvidenceOnTab(tabId, metadata, fields) {
  const tab = await getTab(tabId);
  if (!tab?.id || !tab.url) {
    return { success: false, message: 'The application tab is unavailable; verified Scanner evidence was not saved.' };
  }
  if (!isExtractablePageUrl(tab.url) || !Array.isArray(fields) || fields.length > 150) {
    return { success: false, message: 'The current page or Scanner evidence payload is not valid.' };
  }
  const host = new URL(tab.url).hostname.toLowerCase();
  if (String(metadata?.host || '').toLowerCase() !== host) {
    return { success: false, message: 'The application site changed before Scanner evidence could be saved.' };
  }
  const discovery = {
    siteKey: String(metadata.siteKey || '').slice(0, 255),
    platform: String(metadata.platform || 'generic').slice(0, 64),
    host,
    pageSignature: String(metadata.pageSignature || '').slice(0, 255),
    discoveredAt: new Date().toISOString(),
    scanMeta: {
      pageUrl: String(metadata.pageUrl || '').slice(0, 2000),
      pageStep: String(metadata.pageStep || '').slice(0, 180),
      pageSignature: String(metadata.pageSignature || '').slice(0, 255),
    },
    fields,
    navigationCandidates: [],
  };
  if (!discovery.siteKey || !discovery.pageSignature) {
    return { success: false, message: 'Scanner evidence is missing its site or step identity.' };
  }
  const saved = await persistDiscoveryCheckpoint(tab.id, discovery);
  return {
    success: Boolean(saved?.success),
    message: saved?.message || null,
    checkpoint: saved?.checkpoint || null,
  };
}

async function fillApplicationFormOnTab(tabId, fields, options = {}) {
  const appFlow = self.__qtsApplicationFlow;
  const mode = appFlow?.normalizeApplicationMode?.(options.mode) || 'DISCOVERY';
  if (mode === 'REAL_APPLICATION' && !options.allowUserApprovedFill) {
    return {
      success: false,
      blocked: true,
      error: 'Real application mode will not auto-fill fields without explicit user approval.',
      recovery: appFlow?.buildRecoveryErrorPayload?.({
        sessionId: options.sessionId || `tab:${tabId}`,
        stepId: 'FILLING',
        fieldId: Array.isArray(fields) && fields.length ? fields[0]?.stableFieldId || null : null,
        errorCode: 'REAL_APPLICATION_MODE_REQUIRES_APPROVAL',
        recoverable: true,
        attempts: 1,
        action: 'USER_REQUIRED',
        diagnostics: { mode, totalFields: Array.isArray(fields) ? fields.length : 0 },
      }),
    };
  }

  const tab = await getTab(tabId);
  if (!tab?.id) return { error: 'No active tab' };
  if (!tab.url) {
    return { error: 'The active tab does not have a valid page URL.' };
  }
  const injected = await injectFormScan(tab.id);
  if (!injected) return { error: 'Could not access this page for form filling.' };
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: (payload) => window.__fillApplicationFields?.(payload) || { results: [] },
      args: [fields],
    });
    return { success: true, fill: results[0]?.result || { results: [] } };
  } catch (e) {
    return { error: e.message || 'Form fill failed.' };
  }
}

async function advanceManagerApplicationStepOnTab(tabId) {
  const applyAccess = await verifyManagerApplyAccess();
  if (!applyAccess.allowed) return { success: false, error: applyAccess.message };
  const tab = await getTab(tabId);
  if (!tab?.id || !isExtractablePageUrl(tab.url)) {
    return { success: false, error: 'The application page is no longer available for safe step advancement.' };
  }
  const ready = await ensureFormScanScripts(tab.id);
  if (!ready.ok) return { success: false, error: 'Could not inspect application controls before advancing.' };

  const [injection] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => {
      const queryAll = (selector) => window.__qtsQueryAllOpenShadowRoots
        ? window.__qtsQueryAllOpenShadowRoots(selector)
        : Array.from(document.querySelectorAll(selector));
      const visible = (element) => {
        const rect = element.getBoundingClientRect();
        const style = window.getComputedStyle(element);
        return rect.width > 0 && rect.height > 0
          && style.visibility !== 'hidden' && style.display !== 'none';
      };
      const fieldLabel = (element) => {
        const label = element.labels?.[0]?.textContent
          || element.getAttribute('aria-label')
          || element.getAttribute('placeholder')
          || element.getAttribute('name')
          || 'Required field';
        return String(label).replace(/\s+/g, ' ').trim().slice(0, 160);
      };
      const controls = queryAll(
        'input:not([type="hidden"]), select, textarea, [aria-required="true"]'
      ).filter((element) => (
        !element.disabled
        && element.getAttribute('aria-disabled') !== 'true'
        && visible(element)
      ));
      const invalidFields = [];
      for (const element of controls) {
        const required = element.required === true || element.getAttribute('aria-required') === 'true';
        const hasNativeError = element.validity?.valid === false
          || element.getAttribute('aria-invalid') === 'true';
        const value = element.type === 'checkbox' || element.type === 'radio'
          ? (element.checked ? 'checked' : '')
          : element.isContentEditable
            ? element.textContent.trim()
            : String(element.value || '').trim();
        if (hasNativeError || (required && !value)) invalidFields.push(fieldLabel(element));
      }
      const scan = window.__scanApplicationForm?.();
      const invalidScannedFields = (scan?.fields || []).filter((field) => (
        field.invalid === true
      )).map((field) => field.label || 'Invalid field');
      const unansweredRequiredFields = (scan?.fields || []).filter((field) => {
        if (!field.required || field.invalid) return false;
        const value = String(field.currentValue || '').trim();
        return ['checkbox', 'switch'].includes(field.fieldType)
          ? value !== 'true'
          : !value;
      }).map((field) => field.label || 'Required field');
      invalidFields.push(...invalidScannedFields, ...unansweredRequiredFields);
      const uniqueInvalidFields = [...new Set(invalidFields)];
      if (uniqueInvalidFields.length) {
        return {
          advanced: false,
          reason: `Required or invalid fields remain: ${uniqueInvalidFields.slice(0, 8).join(', ')}.`,
          invalidFields: uniqueInvalidFields,
        };
      }

      const candidates = queryAll(
        'button, input[type="button"], input[type="submit"], [role="button"]'
      ).filter(visible).map((element) => {
        const host = element.getRootNode?.()?.host;
        const label = window.__qtsGetAccessibleControlLabel?.(element) || String(
          element.textContent
          || element.value
          || element.getAttribute('aria-label')
          || element.getAttribute('title')
          || host?.getAttribute('aria-label')
          || host?.innerText
          || host?.textContent
          || ''
        ).replace(/\s+/g, ' ').trim();
        let contextRoot = element.closest('form, [role="dialog"], [aria-modal="true"]');
        if (!contextRoot) {
          for (let parent = element.parentElement, depth = 0; parent && depth < 6; parent = parent.parentElement, depth += 1) {
            if (parent.querySelector('input, textarea, select, [role="textbox"], [role="combobox"]')) {
              contextRoot = parent;
              break;
            }
          }
        }
        const contextText = String(contextRoot?.innerText || contextRoot?.textContent || '')
          .replace(/\s+/g, ' ').trim();
        return {
          element,
          label,
          disabled: Boolean(element.disabled || element.getAttribute('aria-disabled') === 'true'),
          contextRoot,
          contextText,
        };
      }).filter((candidate) => candidate.label);
      const flow = window.__qtsApplicationFlow;
      if (!flow?.selectAutomaticNextAction || !flow?.classifyNavigationAction) {
        return { advanced: false, reason: 'The safe navigation classifier is unavailable.' };
      }
      const otpControlCount = queryAll(
        'input[autocomplete="one-time-code"], input[name*="otp" i], input[id*="otp" i], input[name*="verification" i], input[id*="verification" i], input[maxlength="1"][inputmode="numeric"], input[maxlength="1"][inputmode="decimal"]'
      ).filter(visible).length;
      const segmentedCodeInputs = queryAll('input[maxlength="1"]').filter(visible).length >= 4;
      const verificationCopy = /\b(enter|type|input|check for).{0,60}\b(verification|security|one[- ]time|confirmation) code\b|\bcode sent to your (email|phone|mobile)\b|\b(verify|verification required|confirm your email)\b/i
        .test(document.body.innerText || '');
      const otpStepDetected = otpControlCount > 0 || segmentedCodeInputs || verificationCopy;
      const actions = candidates.map(({ element, contextText, ...candidate }) => {
        const navigationBoundaryReason = flow.getNavigationBoundaryReason?.({
          verificationRequired: otpStepDetected,
          fieldTypes: (scan?.fields || []).map((field) => field.fieldType),
          hasEmailField: (scan?.fields || []).some((field) => field.fieldType === 'email'
            || /email/i.test(`${field.label} ${field.autocompleteAttr} ${field.nameAttr}`)),
          text: contextText,
        });
        return {
          ...candidate,
          navigationBoundaryReason,
          classification: flow.classifyNavigationAction(candidate.label, { mode: 'REAL_APPLICATION' }).classification,
          element,
        };
      });
      const protectedControl = queryAll(
        'input[type="checkbox"], input[type="radio"], [role="checkbox"], [role="radio"]'
      ).filter(visible).some((element) => {
        const label = element.labels?.[0]?.textContent
          || element.getAttribute('aria-label')
          || element.parentElement?.textContent
          || '';
        return /\b(certif(?:y|ication)|attest|truthful|accurate|electronic signature|i agree|consent to)\b/i.test(label);
      });
      const verificationRequired = otpStepDetected || Boolean(queryAll(
        'iframe[src*="captcha" i], [class*="captcha" i], [id*="captcha" i], input[autocomplete="one-time-code"], input[name*="otp" i], input[id*="otp" i]'
      ).length) || /\b(captcha|one[- ]time password|verification code|two[- ]factor code)\b/i.test(document.body.innerText || '');
      const humanBoundaryReason = protectedControl
        ? 'A consent, attestation, or signature control needs Manager input. Apply paused.'
        : verificationRequired
          ? 'A CAPTCHA or one-time verification step needs a person. Apply paused.'
          : null;
      const choice = flow.selectAutomaticNextAction(actions);
      if (choice.action && humanBoundaryReason) {
        return { advanced: false, reason: humanBoundaryReason };
      }
      if (!choice.action) {
        const finalSubmitFound = actions.some((action) => (
          action.classification === flow.ACTION_CLASSIFICATIONS.FINAL_SUBMIT
        ));
        const submitChoice = flow.selectAutomaticFinalSubmitAction?.(actions);
        if (submitChoice?.action) {
          if (humanBoundaryReason) {
            return {
              advanced: false,
              finalSubmitFound: true,
              reason: humanBoundaryReason.replace('Apply paused.', 'Apply did not submit.'),
            };
          }
          submitChoice.action.element.click();
          return { advanced: false, submitted: true, label: submitChoice.action.label };
        }
        return {
          advanced: false,
          finalSubmitFound,
          reason: humanBoundaryReason || (finalSubmitFound
            ? submitChoice?.reason || 'The application needs Manager review before final submission.'
            : choice.reason),
        };
      }
      choice.action.element.click();
      return { advanced: true, label: choice.action.label };
    },
  });

  const result = injection?.result;
  if (!result?.advanced && !result?.submitted) return { success: true, ...result };
  await waitForTabSettled(tab.id);
  if (result.submitted) {
    const [confirmation] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => /\b(application (was )?submitted|application received|thanks for applying|we received your application|successfully applied)\b/i
        .test(document.body?.innerText || ''),
    });
    return {
      success: true,
      ...result,
      submittedAt: Date.now(),
      submissionConfirmed: confirmation?.result === true,
    };
  }
  return { success: true, ...result };
}

function isChatGptHostUrl(url) {
  const worker = self.__qtsGptWorkerHandoff;
  if (worker?.isChatGptHost) {
    return worker.isChatGptHost(url || '');
  }
  try {
    const host = new URL(url || '').hostname.replace(/^www\./, '').toLowerCase();
    return host === 'chatgpt.com' || host === 'chat.openai.com';
  } catch {
    return /chatgpt\.com|chat\.openai\.com/i.test(String(url || ''));
  }
}

function isCustomGptUrl(url, title = '') {
  const worker = self.__qtsGptWorkerHandoff;
  if (worker?.isQtsGptTab) {
    return worker.isQtsGptTab({ url: url || '', title: title || '' });
  }
  const gptId = self.__qtsCustomGpt?.CUSTOM_GPT_ID;
  return Boolean(url && gptId && url.includes(gptId));
}

async function getPinnedGptTabId() {
  const worker = self.__qtsGptWorkerHandoff;
  if (worker?.readPinnedGptTabId) {
    return worker.readPinnedGptTabId(GPT_TAB_STORAGE_KEY);
  }
  const stored = await chrome.storage.local.get([GPT_TAB_STORAGE_KEY]);
  return stored[GPT_TAB_STORAGE_KEY] || null;
}

async function isPinnedGptTab(tabId) {
  const worker = self.__qtsGptWorkerHandoff;
  if (worker?.isPinnedGptTabId) {
    return worker.isPinnedGptTabId(tabId, GPT_TAB_STORAGE_KEY);
  }
  const pinnedId = await getPinnedGptTabId();
  return Number(pinnedId) === Number(tabId);
}

function isExtensionOrInternalUrl(url) {
  if (!url) return true;
  try {
    const protocol = new URL(url).protocol.replace(':', '');
    return protocol === 'chrome' || protocol === 'chrome-extension' || protocol === 'edge' || protocol === 'about';
  } catch {
    return false;
  }
}

async function resolveJobTabIdForCapture(preferredTabId) {
  const tab = preferredTabId ? await getTab(preferredTabId) : null;
  if (tab?.id && tab.url && !isExtensionOrInternalUrl(tab.url) && !(await isPinnedGptTab(tab.id))) {
    return tab.id;
  }

  const stored = await chrome.storage.local.get([JOB_SOURCE_TAB_STORAGE_KEY]);
  const storedTabId = stored[JOB_SOURCE_TAB_STORAGE_KEY];
  if (storedTabId) {
    const storedTab = await getTab(storedTabId);
    if (storedTab?.id && storedTab.url && !isExtensionOrInternalUrl(storedTab.url) && !(await isPinnedGptTab(storedTab.id))) {
      return storedTab.id;
    }
  }

  if (lastSourceTabId) {
    const lastTab = await getTab(lastSourceTabId);
    if (lastTab?.id && lastTab.url && !isExtensionOrInternalUrl(lastTab.url) && !(await isPinnedGptTab(lastTab.id))) {
      return lastTab.id;
    }
  }

  const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (activeTab?.id && activeTab.url && !isExtensionOrInternalUrl(activeTab.url) && !(await isPinnedGptTab(activeTab.id))) {
    return activeTab.id;
  }

  return null;
}

async function closeCapturePanel(jobTabId = lastSourceTabId) {
  if (!jobTabId) return;
  try {
    await chrome.tabs.sendMessage(jobTabId, { type: 'QTS_CLOSE_CAPTURE_PANEL' });
  } catch (error) {
    if (!/Receiving end does not exist|Could not establish connection/i.test(error?.message || '')) {
      throw error;
    }
  }
}

async function focusBrowserWindowForTab(tabId) {
  if (!tabId) return;
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab?.windowId == null) return;
    await chrome.windows.update(tab.windowId, { focused: true, drawAttention: true });
    await chrome.tabs.update(tabId, { active: true });
  } catch {
    // tab or window may be closed
  }
}

async function releaseUiForGptHandoff({ jobTabId, gptTabId } = {}) {
  await closeCapturePanel(jobTabId);
  const focusTabId = gptTabId || await getPinnedGptTabId();
  if (focusTabId) {
    await focusBrowserWindowForTab(focusTabId);
  } else if (jobTabId) {
    await focusBrowserWindowForTab(jobTabId);
  }
}

function stopGptApprovalWatcher() {
  if (gptApprovalWatchTimer) {
    clearInterval(gptApprovalWatchTimer);
    gptApprovalWatchTimer = null;
  }
  const tabId = gptPageWatchJob?.tabId;
  if (tabId) {
    void self.__qtsGptWorkerHandoff?.stopAllowWatchInTab?.(tabId);
  }
  gptPageWatchJob = null;
}

function notifyGptPageStatus(payload) {
  chrome.runtime.sendMessage({
    type: 'GPT_PAGE_STATUS',
    ...payload,
  }).catch(() => {});
}

function startGptPageWatch(tabId, taskId, options = {}) {
  stopGptApprovalWatcher();
  const job = {
    tabId,
    taskId,
    applicationId: options.applicationId,
    pollAndApply: options.pollAndApply,
    jobTabId: options.jobTabId,
    cancelled: false,
  };
  gptPageWatchJob = job;

  (async () => {
    const worker = self.__qtsGptWorkerHandoff;
    if (!worker?.watchGptTabAfterSend) return;

    try {
      await releaseUiForGptHandoff({
        jobTabId: options.jobTabId || lastSourceTabId,
        gptTabId: tabId,
      });

      const result = await worker.watchGptTabAfterSend(tabId, taskId, {
        timeoutMs: options.timeoutMs || 180000,
        pollMs: options.pollMs || 1200,
        getTaskStatus: async () => {
          const api = self.__qtsApiWorker;
          if (!api?.workerApiRequest) return null;
          return api.workerApiRequest(
            'GET',
            `/api/v2/gpt-application-tasks/${encodeURIComponent(taskId)}/extension-status`
          );
        },
        onStatus: (snap) => {
          if (gptPageWatchJob !== job || job.cancelled) return;
          notifyGptPageStatus(snap);
        },
      });

      if (gptPageWatchJob !== job || job.cancelled) return;

      chrome.runtime.sendMessage({
        type: 'GPT_PAGE_WATCH_FINISHED',
        taskId,
        applicationId: options.applicationId,
        ...result,
      }).catch(() => {});

      if (options.pollAndApply && options.applicationId) {
        if (result.ok || (result.totalAllowClicks || 0) > 0) {
          startGptPollAndApply({
            taskId,
            applicationId: options.applicationId,
            jobTabId: options.jobTabId || lastSourceTabId,
          });
        }
      }
    } catch (e) {
      chrome.runtime.sendMessage({
        type: 'GPT_PAGE_WATCH_FINISHED',
        taskId,
        applicationId: options.applicationId,
        ok: false,
        error: e?.message || String(e),
      }).catch(() => {});
    } finally {
      if (gptPageWatchJob === job) gptPageWatchJob = null;
      await worker?.stopAllowWatchInTab?.(tabId);
      await restoreJobBrowserFocus(options.jobTabId || job.jobTabId || lastSourceTabId);
    }
  })();
}

async function notifyGptActionApprovalNeeded(
  jobTabId,
  taskId,
  message = 'Custom GPT is waiting for Action approval. Open the pinned GPT tab and click Allow.'
) {
  const pinnedGptTabId = await getPinnedGptTabId();
  if (pinnedGptTabId) {
    await focusBrowserWindowForTab(pinnedGptTabId);
  }
  if (jobTabId) {
    await showPageDetectAlert(jobTabId, message, 'warn');
  }
  chrome.runtime.sendMessage({
    type: 'GPT_ACTION_APPROVAL_NEEDED',
    taskId,
    message,
  }).catch(() => {});
}

async function focusJobTab(jobTabId) {
  if (!jobTabId) return;
  try {
    const tab = await getTab(jobTabId);
    if (tab?.id && !isCustomGptUrl(tab.url, tab.title) && !(await isPinnedGptTab(tab.id))) {
      await chrome.tabs.update(jobTabId, { active: true });
    }
  } catch {
    // tab may be closed
  }
}

async function preloadCustomGptTab() {
  if (gptPrewarmPromise) return gptPrewarmPromise;

  gptPrewarmPromise = (async () => {
    const worker = self.__qtsGptWorkerHandoff;
    if (!worker?.ensurePinnedGptTab) {
      throw new Error('GPT worker handoff module not loaded.');
    }

    return worker.ensurePinnedGptTab({
      storageKey: GPT_TAB_STORAGE_KEY,
      focus: false,
      preparePage: true,
      pinInBrowser: true,
    });
  })().finally(() => {
    gptPrewarmPromise = null;
  });

  return gptPrewarmPromise;
}

function isJobPageCandidateUrl(url) {
  return isExtractablePageUrl(url) && !isChatGptHostUrl(url);
}

async function maybePrewarmCustomGptOnJobPage(tabId, url) {
  if (!isJobPageCandidateUrl(url)) return;
  if (await isPageBlockedForManager(url) || !(await isPageDetectedAsJobForManager(tabId))) return;
  if (!(await isAutoApplyArmed())) return;
  preloadCustomGptTab().catch(() => {});
}

async function restoreJobBrowserFocus(jobTabId) {
  if (jobTabId) {
    await focusBrowserWindowForTab(jobTabId);
    return;
  }
  if (lastSourceTabId) {
    await focusBrowserWindowForTab(lastSourceTabId);
  }
}

async function persistPendingGptDispatch(payload) {
  if (!payload?.taskId) return;
  await chrome.storage.local.set({
    [PENDING_GPT_DISPATCH_KEY]: {
      ...payload,
      startedAt: Date.now(),
    },
  });
}

async function clearPendingGptDispatch() {
  await chrome.storage.local.remove(PENDING_GPT_DISPATCH_KEY);
}

async function readPendingGptDispatch() {
  const stored = await chrome.storage.local.get([PENDING_GPT_DISPATCH_KEY]);
  return stored[PENDING_GPT_DISPATCH_KEY] || null;
}

function notifyGptDispatchFinished(payload) {
  chrome.runtime.sendMessage({
    type: 'GPT_DISPATCH_FINISHED',
    ...payload,
  }).catch(() => {});
}

async function resumePendingGptDispatchIfAny() {
  if (gptDispatchInFlight) return null;
  const pending = await readPendingGptDispatch();
  if (!pending?.taskId || pending.sent) return null;
  if (Date.now() - (pending.startedAt || 0) < 2000) return null;

  const result = await runSendGptTask({
    taskId: pending.taskId,
    jobTabId: pending.jobTabId,
    applicationId: pending.applicationId,
    pollAndApply: pending.pollAndApply,
  });

  if (result.handoff?.sent) {
    await clearPendingGptDispatch();
    notifyGptDispatchFinished({
      taskId: pending.taskId,
      applicationId: pending.applicationId,
      ...result,
    });
  }

  return result;
}

async function waitForScannerChatGptTab(tabId, timeoutMs = 45000) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        chrome.tabs.onUpdated.removeListener(onUpdated);
        reject(new Error('Timed out waiting for the ChatGPT page to load.'));
      }, timeoutMs);
      const onUpdated = (updatedTabId, changeInfo, tab) => {
        if (updatedTabId !== tabId || changeInfo.status !== 'complete') return;
        clearTimeout(timeout);
        chrome.tabs.onUpdated.removeListener(onUpdated);
        resolve(tab);
      };
      chrome.tabs.onUpdated.addListener(onUpdated);
      chrome.tabs.get(tabId)
        .then((current) => {
          if (current.status !== 'complete') return;
          clearTimeout(timeout);
          chrome.tabs.onUpdated.removeListener(onUpdated);
          resolve(current);
        })
        .catch((error) => {
          clearTimeout(timeout);
          chrome.tabs.onUpdated.removeListener(onUpdated);
          reject(error);
        });
    });
  }

  async function showScannerChatGptStatus(tabId, taskId, phase, message, type = 'info') {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      try {
        const result = await chrome.tabs.sendMessage(tabId, {
          type: 'QTS_GPT_SET_STATUS',
          taskId,
          phase,
          message,
          statusType: type,
          label: `v${chrome.runtime.getManifest().version} · handoff ${self.__qtsChatGptComposerHandoff?.version || 'unknown'}`,
          persistent: phase !== 'scanner-complete',
        });
        if (result?.ok) return;
      } catch (error) {
        if (attempt === 9) {
          console.warn('[QTS Scanner] Could not update ChatGPT progress card:', error);
          return;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    console.warn('[QTS Scanner] ChatGPT progress card did not acknowledge the status update.');
  }

  async function showScannerJobPageStatus(jobTabId, taskId, message, type = 'info') {
    if (!Number.isInteger(jobTabId)) return;

    chrome.runtime.sendMessage({
      type: 'QTS_SCANNER_JOB_PROGRESS',
      jobTabId,
      taskId,
      message,
    }).catch(() => {});

    try {
      await chrome.scripting.executeScript({
        target: { tabId: jobTabId },
        files: ['content/capture-panel.js'],
      });
      await chrome.tabs.sendMessage(jobTabId, {
        type: 'QTS_CLEAR_PAGE_ALERT',
        alertId: 'scanner-progress',
      });
      const result = await chrome.tabs.sendMessage(jobTabId, {
        type: 'QTS_SHOW_PAGE_TOAST',
        message,
        toastType: type,
        durationMs: 6000,
        persistUntilCleared: true,
        alertId: 'scanner-progress',
      });
      if (!result?.ok) {
        throw new Error(result?.error || 'The application page did not acknowledge the progress update.');
      }
    } catch (error) {
      console.warn('[QTS Scanner] Could not update application-page progress:', error);
    }
  }

  // minimumSent: how many of the task's messages must be sent before an answer counts (a follow-up
  // still in the box is never answered by the reply to the message before it).
  async function scannerChatGptSnapshot(tabId, generationId, minimumSent = 0) {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: (taskId, minimum) => {
        const composer = globalThis.__qtsChatGptComposerHandoff;
        // A long document package can arrive as more than one assistant message ("continued").
        // Every answer after the task's latest prompt is read, in order, as one answer.
        let responses = composer?.findAssistantResponsesForTask?.(taskId, minimum) || [];
        if (!responses.length) {
          responses = [composer?.findAssistantResponseForTask?.(taskId, minimum)].filter(Boolean);
        }
        const lastResponse = responses.length ? responses[responses.length - 1] : null;
        const generating = Boolean(composer?.isGenerating?.());
        let text = responses
          .map((response) => String(response?.innerText || response?.textContent || '').trim())
          .filter(Boolean)
          .join('\n')
          .trim();
        // A generated JSON package is rendered in a code block. When ChatGPT's message markup changed
        // and the text above missed it, the task's own code blocks still hold the answer.
        const blocks = composer?.findTaskAnswerBlocks?.(taskId, minimum) || [];
        const missing = blocks.filter((block) => block.length >= 200 && !text.includes(block));
        if (missing.length) text = [text, ...missing].filter(Boolean).join('\n').trim();
        // ChatGPT shows the copy button under an answer once it has finished writing it.
        const turn = lastResponse?.closest?.('article, [data-testid^="conversation-turn"], [data-message-role]');
        // The newer interface marks a finished answer with data-message-complete.
        const finished = Boolean(
          lastResponse?.closest?.('[data-message-complete]')
          || turn?.querySelector(
            '[data-testid="copy-turn-action-button"], button[aria-label="Copy"], button[aria-label="Copy message"], button[aria-label="Copy response"]',
          ),
        );
        const errorPattern = /something went wrong|an error occurred|error generating|you['’]ve (?:reached|hit) (?:your|the)|usage (?:cap|limit)|rate limit|too many requests|network error|unusual activity|try again later|cloudflare_challenge|couldn['’]t load your account|response couldn['’]t load|browser check couldn['’]t finish/i;
        const errorNode = [...document.querySelectorAll(
          '[role="alert"], [data-testid*="error" i], .text-token-text-error, [class*="text-red"]',
        )].find((node) => errorPattern.test(node.innerText || ''));
        let chatError = errorNode ? String(errorNode.innerText).trim().slice(0, 200) : '';
        if (!chatError && text && !text.includes('{') && errorPattern.test(text)) chatError = text.slice(0, 200);
        // The browser check can replace the whole page instead of showing an alert.
        if (!chatError && /cloudflare_challenge|couldn['’]t load your account|browser check couldn['’]t finish/i.test(document.body?.innerText || '')) {
          chatError = "ChatGPT's browser check stopped the page.";
        }
        return { text, isNew: Boolean(lastResponse), generating, finished, chatError };
      },
      args: [generationId, minimumSent],
    });
    return results[0]?.result;
  }

  // Generation's progress lives in one place: its browser state, shown by the QTS panel's
  // Generation row (and the tab's dot) in every tab, never as messages on the job page.
  async function showGenerationPageStatus(_jobTabId, message, type = 'info', lane = 0) {
    await updateGenerationBrowserState({ message: String(message || ''), messageType: type }, lane).catch(() => {});
  }

  // Each lane keeps its own state (lane 0 the original key, which the panel and recovery read first).
  async function updateGenerationBrowserState(values, lane = 0) {
    const key = generationLaneStateKey(lane);
    const stored = await chrome.storage.local.get(key);
    const current = stored[key];
    await chrome.storage.local.set({
      [key]: {
        ...(current && typeof current === 'object' ? current : {}),
        ...values,
        browserSession: await self.__qtsAutoApply.browserSession(),
        updatedAt: new Date().toISOString(),
      },
    });
  }

  async function persistGenerationQueueRun(runId) {
    await chrome.storage.local.set({
      [GENERATION_QUEUE_RUN_KEY]: {
        runId,
      },
    });
  }

  async function clearGenerationBrowserState(generationId = '', lane = 0) {
    const key = generationLaneStateKey(lane);
    if (generationId) {
      const stored = await chrome.storage.local.get(key);
      const current = stored[key];
      if (current?.generationId && current.generationId !== generationId) return;
    }
    await chrome.storage.local.remove(key);
  }

  async function notifyGenerationManager(message) {
    let sessionUser = null;
    try {
      sessionUser = await self.__qtsAccountAuth?.readWorkerSessionUser?.();
    } catch (error) {
      console.error('[QTS Generation] Could not read the Manager session for the notification:', error);
    }
    const notice = {
      managerId: sessionUser?.role === 'manager' ? sessionUser.id : null,
      message: String(message || '').trim(),
      updatedAt: new Date().toISOString(),
    };
    if (!notice.message) return;
    try {
      await chrome.storage.local.set({ [GENERATION_NOTICE_KEY]: notice });
    } catch (error) {
      console.error('[QTS Generation] Could not retain the Manager notice in extension storage:', error);
    }
    await showWindowsNotification({
      type: 'basic',
      iconUrl: chrome.runtime.getURL('assets/icon128.png'),
      title: 'QTS Generation',
      message: notice.message,
    }, `qts-generation-${Date.now()}`);
  }

  /**
   * The pinned ChatGPT tab in front, in its window brought forward, from the moment it opens (a
   * hidden tab loads and writes slowly). The tab shown before, to come back to, or null.
   */
  async function showGenerationChatGptTab(chatTabId) {
    const shownBefore = await bringTabToFront(chatTabId);
    const windowId = (await getTab(chatTabId))?.windowId;
    if (windowId != null) await chrome.windows.update(windowId, { focused: true }).catch(() => {});
    return shownBefore;
  }

  // Generation works in the Manager's current window: a pinned ChatGPT tab, in front while
  // Generation runs, and the job pages it opens next to it in the background. shownBefore: the tab
  // the Manager was on.
  // The ChatGPT tab each running lane works in: opening a tab for one lane never closes another's.
  const generationLaneChatTabs = new Map();
  async function acquireGenerationChatGptTab(lane = 0) {
    const chatGptUrl = await getManagerChatGptUrl();
    const created = await chrome.tabs.create({
      windowId: await currentWorkWindowId(),
      url: chatGptUrl,
      active: false,
      pinned: true,
    });
    if (created?.id == null) throw new Error('Could not open a new pinned ChatGPT tab.');
    // This lane's tab from now on (2026-11-30): another lane closing old tabs meanwhile sees it as taken.
    generationLaneChatTabs.set(lane, created.id);
    await tabOwnership.markTab(created.id, 'generation');
    const shownBefore = await showGenerationChatGptTab(created.id);
    const existingTabs = await chrome.tabs.query({});
    // Old Generation ChatGPT tabs only (2026-11-30): never another lane's (read now, not before this
    // tab opened), and never one opened after this one (tab ids only grow), which another lane may have
    // opened a moment ago and not registered yet. Two lanes opening at once closed each other's new tab,
    // and that lane's job failed with "No tab with id".
    const otherLaneTabs = new Set([...generationLaneChatTabs].filter(([other]) => other !== lane).map(([, tabId]) => tabId));
    const otherChatTabs = [];
    for (const tab of existingTabs) {
      if (
        tab.id != null &&
        tab.id < created.id &&
        !otherLaneTabs.has(tab.id) &&
        isChatGptHostUrl(tab.url || tab.pendingUrl || '') &&
        await tabOwnership.ownerOf(tab.id, tab.windowId) === 'generation'
      ) {
        otherChatTabs.push(tab);
      }
    }
    for (const tab of otherChatTabs) {
      try {
        await chrome.tabs.remove(tab.id);
      } catch (error) {
        // Already closed (by the Manager, or another lane at the same moment): nothing left to close.
        if (!(await chrome.tabs.get(tab.id).then(() => true, () => false))) continue;
        console.error('[QTS Generation] Could not close an existing ChatGPT tab:', error);
        throw new Error('Could not close all existing ChatGPT tabs before Generation.');
      }
    }
    return { ...created, shownBefore };
  }

  // A step card in the corner of the ChatGPT tab, so the Manager can follow Generation there. It also
  // leaves window.__qtsSetGenerationStep behind for steps that run inside the page (typing, sending).
  // The card QTS shows on the ChatGPT page while it generates: a bar filled to the percentage
  // done, with the time in its middle. The percentage comes from the step ("4/6 …", "Downloaded 2 of 3")
  // and never goes back for one job; a stop or a failure turns the bar red.
  function generationStepCardInPage(step, message, kind) {
    const percentOf = (nextStep, nextMessage, previous) => {
      const number = Number(/^(\d)\/6/.exec(nextStep)?.[1] || 0);
      if (!number) return previous;
      if (number === 4) {
        const seconds = Number(/(\d+)s of \d+s/.exec(nextMessage)?.[1] || 0);
        return Math.min(80, 25 + Math.round(55 * (1 - Math.exp(-seconds / 60))));
      }
      if (number === 6) {
        const files = /(Downloading|Downloaded)\b[^(]*\((\d+) of (\d+)\)/.exec(nextMessage);
        if (files) return Math.min(100, 90 + Math.round(10 * (Number(files[2]) - (files[1] === 'Downloading' ? 1 : 0)) / Math.max(1, Number(files[3]))));
        return /preparing/i.test(nextStep) ? 90 : 88;
      }
      return { 1: 5, 2: 12, 3: 20, 5: 84 }[number] ?? previous;
    };
    // Only the progress and the time (the Manager's choice): a bar, and the time since this job
    // started (counting each second) in its middle. No step texts.
    const clock = (ms) => {
      const seconds = Math.max(0, Math.floor(ms / 1000));
      return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    };
    const show = (nextStep, nextMessage, nextKind = 'info') => {
      let host = document.getElementById('qts-generation-steps');
      if (!host) {
        host = document.createElement('div');
        host.id = 'qts-generation-steps';
        host.style.cssText = 'all:initial;position:fixed;top:12px;right:12px;z-index:2147483647;pointer-events:none;';
        const root = host.attachShadow({ mode: 'open' });
        // (2026-12-11, the user's choice) Only a bar: the done part fills it, the time since the job
        // started sits in its middle. Red on a stop or failure.
        root.innerHTML = '<style>'
          + '.card{box-sizing:border-box;width:220px;padding:5px;border:1px solid #1f2a40;border-radius:999px;background:#0d1526f0;box-shadow:0 10px 28px #0008;backdrop-filter:blur(8px)}'
          + '.track{position:relative;height:22px;overflow:hidden;border-radius:999px;background:rgba(148,163,184,.16)}'
          + '.fill{position:absolute;inset:0 auto 0 0;width:0;border-radius:inherit;overflow:hidden;background:linear-gradient(90deg,var(--a,#10b981),var(--b,#22d3ee));box-shadow:0 0 12px color-mix(in srgb,var(--b,#22d3ee) 45%,transparent);transition:width .6s cubic-bezier(.22,1,.36,1)}'
          + '.fill::after{content:"";position:absolute;inset:0;background:linear-gradient(90deg,transparent,rgba(255,255,255,.4),transparent);transform:translateX(-100%);animation:shine 1.6s ease-in-out infinite}'
          + '.card.still .fill::after{animation:none;opacity:0}'
          + '@keyframes shine{to{transform:translateX(100%)}}'
          + '@media (prefers-reduced-motion:reduce){.fill::after{animation:none;opacity:0}}'
          + '.time{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#f8fafc;font:700 12px/1 Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;letter-spacing:.03em;text-shadow:0 1px 2px #020617d9}'
          + '</style><div class="card"><div class="track"><div class="fill"></div><div class="time">0:00</div></div></div>';
        (document.body || document.documentElement).append(host);
      }
      const root = host.shadowRoot;
      // A new job starts at its first step again; within one job the number only goes up.
      const fresh = /^1\/6/.test(nextStep) && !window.__qtsGenerationRunning;
      if (fresh) window.__qtsGenerationStartedAt = Date.now();
      window.__qtsGenerationStartedAt ||= Date.now();
      const previous = fresh ? 0 : (window.__qtsGenerationPercent || 0);
      const done = /^6\/6 · Done\b/.test(nextStep);
      const failed = nextKind === 'error' || nextKind === 'warn' || /^(Cancelled|Stopped)\b/.test(nextStep);
      const percent = done ? 100 : Math.max(previous, percentOf(nextStep, nextMessage, previous));
      window.__qtsGenerationPercent = percent;
      window.__qtsGenerationRunning = !done && !failed;
      const card = root.querySelector('.card');
      card.style.setProperty('--a', failed ? '#ef4444' : '#10b981');
      card.style.setProperty('--b', failed ? '#f87171' : '#22d3ee');
      card.classList.toggle('still', done || failed);
      card.title = `${percent}%`;
      root.querySelector('.fill').style.width = `${percent}%`;
      const time = root.querySelector('.time');
      clearInterval(window.__qtsGenerationTick);
      if (done) time.textContent = /Done in (\S+)/.exec(nextStep)?.[1] || clock(Date.now() - window.__qtsGenerationStartedAt);
      else {
        const tick = () => { time.textContent = clock(Date.now() - window.__qtsGenerationStartedAt); };
        tick();
        if (!failed) window.__qtsGenerationTick = setInterval(tick, 1000);
      }
    };
    window.__qtsSetGenerationStep = show;
    show(step, message, kind);
  }

  async function showGenerationChatGptStep(chatTabId, step, message, kind = 'info') {
    if (!Number.isInteger(chatTabId)) return;
    try {
      await chrome.scripting.executeScript({
        target: { tabId: chatTabId },
        func: generationStepCardInPage,
        args: [step, message, kind],
      });
    } catch {
      // The page is loading or reloading; the next step shows the card again.
    }
  }

  // ChatGPT sometimes stops at a browser check ("cloudflare_challenge", "We couldn't load your
  // account"); reloading the page clears it.
  const CHATGPT_BROWSER_CHECK_PATTERN = /cloudflare_challenge|couldn[’']t load your account|browser check couldn[’']t finish|verify you are human|checking your browser/i;
  // ChatGPT gets this long to load, and again this long to show its message box, before a reload.
  const CHATGPT_LOAD_TIMEOUT_MS = 30 * 1000;
  const CHATGPT_RELOADS = 2;

  // ChatGPT is ready when its page has loaded and its message box shows. A slow page or a browser
  // check gets a reload, up to two, then the job fails with the reason.
  /**
   * Ask AI's quick check (2026-11-29): ChatGPT counts as ready as soon as its message box shows, without
   * waiting for the whole page (every image and script) to finish loading. False after timeoutMs.
   */
  // Marks the ChatGPT page now showing as the old one (chatGptComposerShows never takes it as ready),
  // before it is reloaded or replaced.
  async function markOldChatPage(chatTabId) {
    await chrome.scripting.executeScript({ target: { tabId: chatTabId }, func: () => { globalThis.__qtsOldChatPage = true; } }).catch(() => {});
  }

  // 'ready' (the message box shows), 'browser_check' (ChatGPT's security check is on the page), or
  // 'slow' after timeoutMs.
  async function chatGptComposerShows(chatTabId, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const [shown] = await chrome.scripting.executeScript({
          target: { tabId: chatTabId },
          func: (checkSource) => {
            if (globalThis.__qtsOldChatPage || document.readyState === 'loading') return 'loading';
            if (globalThis.__qtsChatGptComposerHandoff?.findUnifiedComposerEditor?.()) return 'ready';
            if (new RegExp(checkSource, 'i').test(document.body?.innerText || '') || document.querySelector('iframe[src*="challenges.cloudflare.com"]')) return 'browser_check';
            return globalThis.__qtsChatGptComposerHandoff ? 'no_box' : 'no_helper';
          },
          args: [CHATGPT_BROWSER_CHECK_PATTERN.source],
        });
        if (shown?.result === 'ready' || shown?.result === 'browser_check') return shown.result;
        if (shown?.result === 'no_helper') {
          await chrome.scripting.executeScript({ target: { tabId: chatTabId }, files: ['shared/chatgpt-composer-handoff.js'] }).catch(() => {});
        }
      } catch {
        // The page is between documents: looked at again in a moment.
      }
      await sleep(250);
    }
    return 'slow';
  }

  // fast (Ask AI, 2026-11-29): ready as soon as the message box shows. A security check stops at once
  // (reloading never clears it, it only cost 1.5 minutes); a slow page gets one reload and 15 s more,
  // never the full check's three 30-second rounds.
  async function ensureChatGptReady(chatTabId, { fast = false } = {}) {
    if (fast) {
      for (let reloads = 0; reloads <= 1; reloads += 1) {
        const state = await chatGptComposerShows(chatTabId, 15000);
        if (state === 'ready') return;
        if (state === 'browser_check') {
          throw new Error('ChatGPT shows a security check. Open the pinned ChatGPT tab, complete the check, then click Ask AI again.');
        }
        if (reloads === 0) {
          // The page being replaced is marked, so the check never takes it for the reloaded one.
          await markOldChatPage(chatTabId);
          await chrome.tabs.reload(chatTabId).catch(() => {});
        }
      }
      throw new Error('ChatGPT did not show its message box in 30 seconds. Check the pinned ChatGPT tab (sign-in, network), then click Ask AI again.');
    }
    for (let reloads = 0; ; reloads += 1) {
      let state = 'slow';
      try {
        await waitForScannerChatGptTab(chatTabId, CHATGPT_LOAD_TIMEOUT_MS);
        await showGenerationChatGptStep(chatTabId, '1/6 · Opening ChatGPT', 'Waiting for the page to be ready...');
        await chrome.scripting.executeScript({ target: { tabId: chatTabId }, files: ['shared/chatgpt-composer-handoff.js'] });
        const [check] = await chrome.scripting.executeScript({
          target: { tabId: chatTabId },
          func: async (source, timeoutMs) => {
            const startedAt = Date.now();
            while (Date.now() - startedAt < timeoutMs) {
              if (new RegExp(source, 'i').test(document.body?.innerText || '')) return 'browser_check';
              if (globalThis.__qtsChatGptComposerHandoff?.findUnifiedComposerEditor?.()) return 'ready';
              await new Promise((resolve) => setTimeout(resolve, 500));
            }
            return 'slow';
          },
          args: [CHATGPT_BROWSER_CHECK_PATTERN.source, CHATGPT_LOAD_TIMEOUT_MS],
        });
        state = check?.result || 'slow';
      } catch {
        // The page did not finish loading in time, or was replaced while being checked.
      }
      if (state === 'ready') return;
      if (reloads >= CHATGPT_RELOADS) {
        throw new Error(state === 'browser_check'
          ? "ChatGPT's browser check did not finish after reloading. Open ChatGPT, complete the check, then retry Generation."
          : 'ChatGPT did not load after two reloads. Check the pinned ChatGPT tab (sign-in, network), then retry Generation.');
      }
      await showGenerationChatGptStep(
        chatTabId,
        state === 'browser_check' ? '1/6 · ChatGPT browser check' : '1/6 · ChatGPT is slow to load',
        `${state === 'browser_check' ? 'Reloading ChatGPT to clear its browser check' : 'Reloading ChatGPT'} (${reloads + 1} of ${CHATGPT_RELOADS})...`,
        'warn',
      );
      await sleep(1000);
      await chrome.tabs.reload(chatTabId);
    }
  }

  /** Sends through the page's own composer and button events, with no Chrome debugger attachment. */
  async function sendPromptWithRealInput(tabId, generationId = '', minimumSent = 0) {
    const target = { tabId };
    const [result] = await chrome.scripting.executeScript({
      target,
      func: async (taskId, requiredCount) => {
        const composer = globalThis.__qtsChatGptComposerHandoff;
        const sentCount = () => Number(composer?.countTaskMessages?.(taskId) || 0);
        if (requiredCount > 0 && sentCount() >= requiredCount) {
          composer?.clearComposerAfterConfirmedGeneration?.(taskId, requiredCount);
          return true;
        }
        // Generating may belong to a different task in the reused conversation.
        // It never confirms the current task unless countTaskMessages increased for taskId.
        if (composer?.isGenerating?.()) return false;
        const editor = composer?.findUnifiedComposerEditor?.();
        if (!editor) return false;
        if (!String(composer.readEditorText(editor) || '').trim() && (requiredCount > 0 && sentCount() >= requiredCount)) return true;
        editor.focus();
        editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
        editor.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
        for (let waited = 0; waited < 1500; waited += 100) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          if (requiredCount > 0 && sentCount() >= requiredCount) {
            composer?.clearComposerAfterConfirmedGeneration?.(taskId, requiredCount);
            return true;
          }
          if (composer?.isGenerating?.()) return false;
        }
        if (requiredCount > 0 && sentCount() >= requiredCount) {
          composer?.clearComposerAfterConfirmedGeneration?.(taskId, requiredCount);
          return true;
        }
        if (composer?.isGenerating?.()) return false;
        const scope = editor.closest('form') || document;
        const send = [...scope.querySelectorAll('button')].find((button) => button.getClientRects().length && !button.disabled
          && /send|submit/i.test(`${button.getAttribute('aria-label') || ''} ${button.getAttribute('data-testid') || ''} ${button.type || ''}`)
          && !/dictat|voice|record|listen/i.test(button.getAttribute('aria-label') || ''));
        send?.click();
        for (let waited = 0; waited < 3000; waited += 100) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          if (requiredCount > 0 && sentCount() >= requiredCount) {
            composer?.clearComposerAfterConfirmedGeneration?.(taskId, requiredCount);
            return true;
          }
          if (composer?.isGenerating?.()) return false;
        }
        return false;
      },
      args: [generationId, minimumSent],
    }).catch(() => []);
    return result?.result === true;
  }

  // fast (Ask AI, 2026-11-29): the quick readiness check, and the 2 s wait for ChatGPT's page code only
  // while the page is younger than 4 s (a chat opened in advance is typed into at once).
  async function sendGenerationPromptWithRecovery(chatTabId, prompt, { fast = false, generationId = '', minimumSent = 0 } = {}) {
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (attempt > 0) {
        // (Ask AI's quick check: the page being replaced is marked first, so the prompt never goes into it.)
        if (fast) await markOldChatPage(chatTabId);
        await chrome.tabs.reload(chatTabId);
      }
      try {
        await ensureChatGptReady(chatTabId, { fast });
        await chrome.scripting.executeScript({
          target: { tabId: chatTabId },
          files: ['shared/chatgpt-composer-handoff.js'],
        });
        // One page round first (type and a simulated Send); later rounds only when real input did not send.
        const handoffRound = (maxRounds, insertOnly = false) => chrome.scripting.executeScript({
          target: { tabId: chatTabId },
          func: async (message, maxRounds, fast, insertOnly, taskId, requiredCount) => {
            const composer = globalThis.__qtsChatGptComposerHandoff;
            if (!composer?.runUnifiedComposerHandoffAsync) {
              return { ok: false, error: 'The ChatGPT composer helper is unavailable.' };
            }
            const startedAt = Date.now();
            while (Date.now() - startedAt < 45000) {
              const editor = composer.findUnifiedComposerEditor?.();
              if (!editor) {
                await new Promise((resolve) => setTimeout(resolve, 300));
                continue;
              }
              const sentCount = Number(composer.countTaskMessages?.(taskId) || 0);
              if (requiredCount > 0 && sentCount >= requiredCount) {
                composer.clearComposerAfterConfirmedGeneration?.(taskId, requiredCount);
                return { ok: true, sent: true, method: 'already_sent', baseline: null };
              }
              // A reused conversation may still be generating for a different task ID.
              // Wait without typing or sending until this task's marker can start cleanly.
              if (composer.isGenerating?.()) {
                const waitStarted = Date.now();
                while (Date.now() - waitStarted < 45000) {
                  await new Promise((resolve) => setTimeout(resolve, 300));
                  const currentCount = Number(composer.countTaskMessages?.(taskId) || 0);
                  if (requiredCount > 0 && currentCount >= requiredCount) {
                    composer.clearComposerAfterConfirmedGeneration?.(taskId, requiredCount);
                    return { ok: true, sent: true, method: 'already_sent', baseline: null };
                  }
                  if (!composer.isGenerating?.()) break;
                }
                if (composer.isGenerating?.()) {
                  return { ok: false, sent: false, needsManualSend: false, phase: 'previous_generation_active', error: 'ChatGPT is still generating another task.' };
                }
              }
              const messages = composer.findAssistantMessages?.() || [];
              const baseline = {
                messageCount: messages.length,
                lastText: String(messages[messages.length - 1]?.innerText || '').trim(),
              };
              // The message box shows before ChatGPT's page code is running; typing then does not reach it.
              // (fast: only while the page is younger than 4 s.)
              await new Promise((resolve) => setTimeout(resolve, fast ? Math.max(0, 4000 - performance.now()) : 2000));
              // Up to three rounds while the prompt stays unsent in the box (so it is never sent twice):
              // ChatGPT may still be loading, so later rounds wait, retype the prompt and send again.
              let result = null;
              for (let round = 1; round <= maxRounds; round += 1) {
                if (round > 1) {
                  window.__qtsSetGenerationStep?.('3/6 · Sending the prompt', `ChatGPT wasn't ready; trying again (${round} of 3)...`);
                  await new Promise((resolve) => setTimeout(resolve, 3000));
                  if (composer.isGenerating?.()) {
                    const sentCountNow = Number(composer.countTaskMessages?.(taskId) || 0);
                    if (requiredCount > 0 && sentCountNow >= requiredCount) {
                      composer.clearComposerAfterConfirmedGeneration?.(taskId, requiredCount);
                      return { ok: true, sent: true, method: 'generating_after_retry_wait', baseline };
                    }
                    return { ok: false, sent: false, needsManualSend: false, phase: 'previous_generation_active', baseline };
                  }
                  const start = message.replace(/\s+/g, ' ').trim().slice(0, 120);
                  const box = composer.findUnifiedComposerEditor?.(message);
                  if (!box || !composer.readEditorText(box).includes(start)) break;
                } else {
                  window.__qtsSetGenerationStep?.('2/6 · Typing the prompt', 'Putting the prompt into the ChatGPT message box...');
                }
                result = await composer.runUnifiedComposerHandoffAsync(message, {
                  retype: round > 1,
                  insertOnly,
                  onSending: () => window.__qtsSetGenerationStep?.('3/6 · Sending the prompt', 'Clicking Send (Enter if needed)...'),
                });
                if (result.sent || !result.needsManualSend) break;
              }
              return { ...result, baseline };
            }
            return {
              ok: false,
              phase: 'no_editor',
              error: 'Timed out waiting for the ChatGPT message box. Sign in to ChatGPT and retry.',
            };
          },
          args: [prompt, maxRounds, fast, insertOnly, generationId, minimumSent],
        });
        // Ask AI and Generation: the prompt goes in, then a real Enter at once (Ask AI 2026-11-29;
        // Generation 2026-11-29 too, the Manager's wish: no simulated click and its 8 s wait first).
        // Only if that did not send it, the usual click-and-confirm below.
        const typed = (await handoffRound(1, true))[0]?.result;
        if (typed?.ok && typed.inserted && await sendPromptWithRealInput(chatTabId, generationId, minimumSent)) return { ...typed, ok: true, sent: true, method: 'real_enter' };
        let handoff = (await handoffRound(1))[0]?.result;
        if (handoff?.ok && handoff.sent) return handoff;
        // The prompt is in the box but a simulated Send did nothing: a real Enter and click, at once.
        if (handoff?.needsManualSend) {
          if (await sendPromptWithRealInput(chatTabId, generationId, minimumSent)) return { ...handoff, ok: true, sent: true, method: 'real_input' };
          handoff = (await handoffRound(3))[0]?.result;
          if (handoff?.ok && handoff.sent) return handoff;
        }
        lastError = new Error(
          handoff?.needsManualSend
            ? 'The prompt is ready in ChatGPT, but QTS could not confirm Send. Click Send once, then retry Generation if needed.'
            : handoff?.error || 'ChatGPT did not confirm that the prompt was sent.',
        );
        if (handoff?.needsManualSend || handoff?.phase !== 'no_editor') throw lastError;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error('ChatGPT did not become ready.');
        if (attempt > 0 || /already generating|confirm Send/i.test(lastError.message)) throw lastError;
      }
    }
    throw lastError || new Error('ChatGPT did not become ready.');
  }

  function ensureGenerationIsActive(jobTabId, cancellationToken) {
    if (generationCancellationByTab.get(jobTabId) !== cancellationToken) {
      throw generationCancelledError();
    }
  }

  function generationCancelledError() {
    const error = new Error('Generation was cancelled by the manager.');
    error.name = 'GenerationCancelledError';
    return error;
  }

  function isGenerationCancelled(error) {
    return error?.name === 'GenerationCancelledError';
  }

  async function ensureQueuedGenerationIsActive(jobId) {
    if (Date.now() - (generationHeartbeatOkAt.get(jobId) || 0) < GENERATION_CHECK_MIN_GAP_MS) return;
    const result = await workerApiRequest(
      'POST',
      '/api/extension/generation/heartbeat',
      { jobId },
    );
    if (result.success) {
      if (result.generationStatus !== 'processing') throw generationCancelledError();
      generationHeartbeatOkAt.set(jobId, Date.now());
      return;
    }
    // 409 means the job is no longer processing, for example after a cancel.
    if (result._httpStatus === 409) throw generationCancelledError();
    const transient = !result._sessionExpired && result.message !== 'Not logged in.';
    if (transient && Date.now() - (generationHeartbeatOkAt.get(jobId) || 0) < GENERATION_HEARTBEAT_GRACE_MS) {
      console.warn('[QTS Generation] Heartbeat failed; retrying on the next check:', result.message);
      return;
    }
    throw new Error(result.message || 'Could not check Generation status.');
  }

  async function readQueuedGenerationStatus(jobId) {
    const result = await workerApiRequest(
      'GET',
      `/api/extension/generation/status?jobId=${encodeURIComponent(jobId)}`,
    );
    return result.success && typeof result.generationStatus === 'string' ? result.generationStatus : '';
  }

  function chatGptPageError(message) {
    const error = new Error(`ChatGPT showed an error: ${message}`);
    error.name = 'ChatGptPageError';
    return error;
  }

  // Waits for ChatGPT to finish the answer to this task's latest prompt: the Stop button is gone and
  // the copy button shows (or, without it, the text stopped changing).
  // pollMs: how often the answer is looked at (Ask AI: more often, so a finished answer is taken at once).
  async function waitForGenerationAnswer(chatTabId, generationId, active, minimumSent = 0, { pollMs = 750 } = {}) {
    const startedAt = Date.now();
    let lastStatusCheck = startedAt;
    let lastText = '';
    let quietSince = 0;
    let lastShownSecond = -1;
    let emptySince = 0;
    let stoppedSince = 0;
    let everStarted = false;
    while (Date.now() - startedAt < GENERATION_ANSWER_MAX_WAIT_MS) {
      await sleep(pollMs);
      active.local();
      if (Date.now() - lastStatusCheck >= GENERATION_SERVER_CHECK_MS) {
        await active.server();
        lastStatusCheck = Date.now();
      }
      const snapshot = await scannerChatGptSnapshot(chatTabId, generationId, minimumSent);
      const seconds = Math.round((Date.now() - startedAt) / 1000);
      if (seconds !== lastShownSecond && seconds % 3 === 0) {
        lastShownSecond = seconds;
        await showGenerationChatGptStep(
          chatTabId,
          '4/6 · ChatGPT is writing',
          `${snapshot?.generating || snapshot?.text ? 'Writing the résumé and cover letter' : 'Waiting for ChatGPT to start'}... ${seconds}s of ${GENERATION_ANSWER_MAX_WAIT_MS / 1000}s`,
        );
      }
      if (snapshot?.chatError && !snapshot.generating) throw chatGptPageError(snapshot.chatError);
      if (snapshot?.generating || snapshot?.text) everStarted = true;
      // A finished answer with no text (its buttons show, nothing written): ChatGPT failed quietly.
      if (snapshot?.isNew && snapshot.finished && !snapshot.text && !snapshot.generating) {
        emptySince ||= Date.now();
        if (Date.now() - emptySince >= GENERATION_EMPTY_ANSWER_MS) throw chatGptPageError('ChatGPT gave an empty answer.');
      } else {
        emptySince = 0;
      }
      // Sent, but ChatGPT never started (no Stop button, no thinking, no text) for a minute.
      if (!everStarted && Date.now() - startedAt >= GENERATION_NO_START_MS) {
        throw chatGptPageError('ChatGPT did not start answering within a minute.');
      }
      // ChatGPT worked, then stopped with no text at all.
      if (everStarted && !snapshot?.generating && !snapshot?.text) {
        stoppedSince ||= Date.now();
        if (Date.now() - stoppedSince >= GENERATION_STOPPED_EMPTY_MS) throw chatGptPageError('ChatGPT stopped without writing an answer.');
      } else {
        stoppedSince = 0;
      }
      if (!snapshot?.isNew || !snapshot.text || snapshot.generating) {
        lastText = '';
        continue;
      }
      if (snapshot.finished) return snapshot.text;
      if (snapshot.text !== lastText) {
        lastText = snapshot.text;
        quietSince = Date.now();
      } else if (Date.now() - quietSince >= GENERATION_ANSWER_QUIET_MS) {
        return snapshot.text;
      }
    }
    throw new Error(`ChatGPT did not finish the answer within ${GENERATION_ANSWER_MAX_WAIT_MS / 60_000} minutes.`);
  }

  // Sends one prompt and returns ChatGPT's finished answer to it: only a reply after a newly sent
  // message of the task counts (a follow-up left in the box never gets the earlier reply). If
  // ChatGPT shows an error ("This response couldn't load"), its tab is closed and freshTabPrompt
  // (the full task, since a new chat has no earlier turns) is sent in a fresh pinned tab; chatTab
  // is the queue's own record, so the queue goes on with (and later closes) the new tab.
  async function askGenerationChatGpt(chatTab, prompt, generationId, active, freshTabPrompt = prompt) {
    const lane = chatTab.lane ?? 0;
    for (let attempt = 0; ; attempt += 1) {
      try {
        const [counted] = await chrome.scripting.executeScript({
          target: { tabId: chatTab.id },
          func: (taskId) => globalThis.__qtsChatGptComposerHandoff?.countTaskMessages?.(taskId) ?? 0,
          args: [generationId],
        }).catch(() => [{ result: 0 }]);
        const sentBefore = Number(counted?.result) || 0;
        await updateGenerationBrowserState({ phase: 'sending_prompt' }, lane);
        // Sending needs the tab in front: lanes take turns (a few seconds each); writing runs at once.
        await inGenerationSendTurn(async () => {
          if (generationLanesInFlight.size > 1) await bringTabToFront(chatTab.id);
          await sendGenerationPromptWithRecovery(chatTab.id, attempt > 0 ? freshTabPrompt : prompt, {
            generationId,
            minimumSent: sentBefore + 1,
          });
          // (2026-12-20) A ChatGPT page hidden right after Send stalls: its Stop button shows, but the
          // message never goes out, and the job failed with "still generating another task". With
          // several lanes the tab stays in front (the turn is kept) until the sent message shows.
          if (generationLanesInFlight.size > 1) await waitForSentGenerationMessage(chatTab.id, generationId, sentBefore + 1);
        });
        await updateGenerationBrowserState({ phase: 'waiting_for_response' }, lane);
        return await waitForGenerationAnswer(chatTab.id, generationId, active, sentBefore + 1);
      } catch (error) {
        active.local();
        const closed = !(await getTab(chatTab.id));
        if ((!closed && error?.name !== 'ChatGptPageError') || attempt > 0) throw error;
        await showGenerationChatGptStep(chatTab.id, '4/6 · ChatGPT showed an error', `${error.message} Opening a new ChatGPT tab and sending again...`, 'warn');
        await sleep(1500);
        active.local();
        await chrome.tabs.remove(chatTab.id).catch(() => {});
        const created = await inGenerationSendTurn(() => acquireGenerationChatGptTab(lane));
        chatTab.id = created.id;
        generationLaneChatTabs.set(lane, chatTab.id);
        await updateGenerationBrowserState({ chatTabId: chatTab.id, phase: 'opening_chatgpt' }, lane);
        await ensureChatGptReady(chatTab.id);
      }
    }
  }

  /**
   * Saves ChatGPT's answer with QTS. A save that gets no answer in time is sent once more: the
   * end-to-end runs showed Chrome sometimes holding this request without ever reaching the server,
   * which left Generation at "5/6 · Checking the answer" for good. When that second save finds the
   * run already completed (404), the first one did reach the server; the job goes on, and the
   * download step (which needs the completed run) checks it.
   */
  async function saveGenerationAnswer(generationId, responseText, responseJson) {
    const body = { generationId, responseText, responseJson };
    const first = await workerApiRequest('POST', '/api/extension/generation/complete', body, { timeoutMs: GENERATION_SAVE_TIMEOUT_MS });
    if (!first._timedOut) return first;
    console.warn('[QTS Generation] Saving the answer got no reply in time; sending it again.');
    const second = await workerApiRequest('POST', '/api/extension/generation/complete', body, { timeoutMs: GENERATION_SAVE_TIMEOUT_MS });
    if (second._httpStatus === 404) return { success: true, generationId, status: 'completed', savedEarlier: true };
    return second;
  }

  // How long each part of one Generation job took (measured to find what to speed up): the queue
  // marks the start, ChatGPT ready and the files; runGenerationForTab marks the answer and its save.
  // The finished job's times show on the ChatGPT card and the last 30 stay in qtsGenerationTimings.
  const generationTimings = new Map();
  const markGeneration = (point, lane = 0) => {
    const timing = generationTimings.get(lane);
    if (timing && !timing[point]) timing[point] = Date.now();
  };
  /** Waits (up to 20 s) until ChatGPT shows the task's sent message, i.e. it really started on it. */
  async function waitForSentGenerationMessage(chatTabId, generationId, requiredCount) {
    const startedAt = Date.now();
    while (Date.now() - startedAt < GENERATION_SEND_SETTLE_MS) {
      const [counted] = await chrome.scripting.executeScript({
        target: { tabId: chatTabId },
        func: (taskId) => globalThis.__qtsChatGptComposerHandoff?.countTaskMessages?.(taskId) ?? 0,
        args: [generationId],
      }).catch(() => [{ result: 0 }]);
      if ((Number(counted?.result) || 0) >= requiredCount) return true;
      await sleep(500);
    }
    return false;
  }
  // One lane at a time puts a prompt into ChatGPT (the tab must be in front for that), and only the
  // lane whose turn it is brings a ChatGPT tab to the front: opening or showing another lane's tab
  // waits for the turn too, so it never hides a tab that has just been sent.
  let generationSendQueue = Promise.resolve();
  function inGenerationSendTurn(work) {
    const turn = generationSendQueue.then(work, work);
    generationSendQueue = turn.catch(() => {});
    return turn;
  }
  // "9s", "1:18": short, for the card's chips.
  const secondsText = (ms) => {
    const seconds = Math.max(0, Math.round(ms / 1000));
    return seconds >= 60 ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : `${seconds}s`;
  };
  async function finishGenerationTiming(chatTabId, lane = 0) {
    const timing = generationTimings.get(lane);
    generationTimings.delete(lane);
    if (!timing?.start || !timing.files) return;
    const span = (from, to) => (timing[from] && timing[to] ? timing[to] - timing[from] : null);
    const parts = { openChatGpt: span('start', 'ready'), chatGpt: span('ready', 'answered'), save: span('answered', 'saved'), files: span('saved', 'files'), total: timing.files - timing.start };
    const label = [['Tab', parts.openChatGpt], ['GPT', parts.chatGpt], ['Save', parts.save], ['Files', parts.files]]
      .filter(([, ms]) => ms != null).map(([name, ms]) => `${name} ${secondsText(ms)}`).join(' · ');
    await showGenerationChatGptStep(chatTabId, `6/6 · Done in ${secondsText(parts.total)}`, label, 'success');
    try {
      const stored = (await chrome.storage.local.get('qtsGenerationTimings')).qtsGenerationTimings || [];
      await chrome.storage.local.set({ qtsGenerationTimings: [...stored, { at: new Date().toISOString(), jobId: timing.jobId, reusedTab: timing.reusedTab === true, ...parts }].slice(-30) });
    } catch {
      // Only for measuring: Generation goes on without it.
    }
  }

  // pinnedChatTab is the queue's { id, jobs } record; a ChatGPT error can swap in a fresh tab id.
  async function runGenerationForTab(jobTabId, queuedJob = null, pinnedChatTab = null) {
    if (!queuedJob?.id) {
      throw new Error('Generation requires a saved candidate Job. Run Get JD and save candidates first.');
    }
    if (!Number.isInteger(pinnedChatTab?.id)) throw new Error('Generation needs the pinned ChatGPT tab.');
    const lane = pinnedChatTab.lane ?? 0;
    const cancellationKey = jobTabId ?? queuedJob.id;
    if (generationInFlightTabs.has(cancellationKey)) {
      throw new Error('Generation is already running for this job.');
    }
    generationInFlightTabs.add(cancellationKey);
    const cancellationToken = (generationCancellationByTab.get(cancellationKey) || 0) + 1;
    generationCancellationByTab.set(cancellationKey, cancellationToken);
    let generationId = '';
    const jobDescription = String(queuedJob.description || '').trim();
    let chatTab = null;
    try {
      await updateGenerationBrowserState({
        phase: 'preparing_prompt',
        jobId: queuedJob.id,
        jobTabId,
        jobUrl: queuedJob.jobUrl,
        jobTitle: queuedJob.jobTitle || '',
        company: queuedJob.company || '',
        candidateName: queuedJob.candidateName || '',
        // A new job starts with no message: the last job's (or failure's) is not carried over.
        message: '',
        messageType: 'info',
      }, lane);
      await ensureQueuedGenerationIsActive(queuedJob.id);
      await showGenerationPageStatus(jobTabId, 'Preparing the prompt from the saved job and candidate profile...', 'info', lane);
      // The company may be empty (Get JD leaves an unknown company empty): the letter then goes
      // to the Hiring Manager. A job needs its URL, title and description.
      if (
        !queuedJob.jobTitle?.trim() ||
        !jobDescription ||
        !queuedJob.jobUrl?.trim()
      ) {
        throw new Error('The saved job is missing its URL, title, or description.');
      }
      ensureGenerationIsActive(cancellationKey, cancellationToken);
      await ensureQueuedGenerationIsActive(queuedJob.id);
      const started = await workerApiRequest(
        'POST',
        '/api/extension/generation/start',
        { jobId: queuedJob.id },
      );
      if (!started.success || !started.generationId || !started.prompt) {
        const error = new Error(started.message || 'QTS could not prepare the Generation prompt.');
        if (
          started.errorCode === 'generation_prompt_missing' ||
          started._httpStatus >= 500 ||
          started._sessionExpired ||
          started.message === 'Cannot connect to the server.'
        ) {
          error.name = 'GenerationSetupError';
        }
        throw error;
      }
      generationId = started.generationId;
      const contractIssue = self.__qtsGenerationChatGpt.generationContractIssue(started);
      if (contractIssue) {
        const error = new Error(contractIssue);
        error.name = 'GenerationSetupError';
        throw error;
      }
      const generationPrompt = self.__qtsGenerationChatGpt?.buildTaskPrompt?.(
        started.prompt,
        generationId,
      );
      if (!generationPrompt) throw new Error('QTS could not create a task-specific Generation prompt.');
      ensureGenerationIsActive(cancellationKey, cancellationToken);
      await showGenerationPageStatus(jobTabId, 'Opening ChatGPT and sending the Generation prompt...', 'info', lane);

      await updateGenerationBrowserState({
        phase: 'opening_chatgpt',
        generationId,
        chatTabId: pinnedChatTab.id,
      }, lane);
      // The queue opened the pinned ChatGPT conversation before starting this job.
      chatTab = pinnedChatTab;
      ensureGenerationIsActive(cancellationKey, cancellationToken);
      const active = {
        local: () => ensureGenerationIsActive(cancellationKey, cancellationToken),
        server: () => ensureQueuedGenerationIsActive(queuedJob.id),
      };
      await showGenerationPageStatus(jobTabId, 'ChatGPT is generating the résumé and cover letter...', 'info', lane);
      let responseText = await askGenerationChatGpt(chatTab, generationPrompt, generationId, active);
      markGeneration('answered', lane);

      // A reply that is still arriving (a "continued" message, a late chunk) is read again before it
      // is called unusable: the Manager may already see the complete JSON on the ChatGPT page.
      const completeGenerationReply = async (text) => {
        let reply = String(text || '');
        const parses = (value) => Boolean(self.__qtsGenerationChatGpt?.extractJsonObject?.(value));
        if (parses(reply) || !reply.includes('{')) return reply;
        for (let attempt = 0; attempt < 2; attempt += 1) {
          await sleep(2500);
          await ensureGenerationIsActive(cancellationKey, cancellationToken);
          const snapshot = await scannerChatGptSnapshot(chatTab.id, generationId, 1);
          const next = String(snapshot?.text || '').trim();
          // A complete answer wins even when it is shorter than the broken one it replaces.
          if (next && (parses(next) || next.length > reply.length)) reply = next;
          if (parses(reply)) return reply;
        }
        return reply;
      };

      // An answer QTS cannot use gets one follow-up in the same chat that says why.
      for (let followUps = 0; ; followUps += 1) {
        active.local();
        await active.server();
        responseText = await completeGenerationReply(responseText);
        await updateGenerationBrowserState({ phase: 'validating_response' }, lane);
        await showGenerationChatGptStep(chatTab.id, '5/6 · Checking the answer', 'Reading the JSON and saving it to QTS...');
        const responseJson = self.__qtsGenerationChatGpt?.extractJsonObject?.(responseText) || null;
        if (!responseJson && responseText) {
          // Diagnosing a reply that visibly held JSON but could not be parsed.
          console.warn(
            '[QTS Generation] ChatGPT reply held no document package. First 500 and last 200 characters:',
            responseText.slice(0, 500),
            '…',
            responseText.slice(-200),
          );
        }
        const saved = responseJson
          ? await saveGenerationAnswer(generationId, responseText, responseJson)
          : { success: false, message: 'The reply was not one valid JSON object.', unusable: true };
        if (saved.success) break;
        const unusable = saved.unusable || saved._httpStatus === 400 || saved._httpStatus === 422;
        const correctionRequired = saved.correctionRequired !== false;
        if (!unusable || followUps > 0 || !correctionRequired) {
          throw new Error(unusable
            ? `ChatGPT's answer could not be used: ${saved.message}`
            : saved.message || 'QTS could not save the Generation result.');
        }
        await showGenerationPageStatus(jobTabId, 'Asking ChatGPT to correct its answer...', 'info', lane);
        await showGenerationChatGptStep(
          chatTab.id,
          '5/6 · Asking ChatGPT to correct its answer',
          saved.message || 'The answer was not valid JSON.',
          'warn',
        );
        const followUp = self.__qtsGenerationChatGpt.buildTaskPrompt(
          `Your previous reply could not be used: ${saved.message || 'it was not valid JSON.'} `
          + 'Reply again with only the complete, valid JSON object in the required structure, with no other text before or after it.',
          generationId,
        );
        // A fresh tab (after a ChatGPT error) has no earlier turns: it gets the whole task again.
        responseText = await askGenerationChatGpt(chatTab, followUp, generationId, active, generationPrompt);
      }
      await updateGenerationBrowserState({ phase: 'response_saved' }, lane);
      markGeneration('saved', lane);
      await showGenerationChatGptStep(chatTab.id, '6/6 · Answer saved', 'Making the résumé and cover-letter PDFs and downloading them...', 'success');
      const message = 'Generation completed and saved with the JD.';
      await showGenerationPageStatus(jobTabId, message, 'success', lane);
      return { ok: true, status: 'generation', message, generationId, parsed: true, chatTabId: chatTab.id };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Generation failed.';
      if (Number.isInteger(chatTab?.id)) {
        // Leave the reason on screen for a moment before the tab closes.
        await showGenerationChatGptStep(
          chatTab.id,
          isGenerationCancelled(error) ? 'Cancelled' : 'Stopped',
          message,
          isGenerationCancelled(error) ? 'info' : 'error',
        );
        await sleep(4000);
      }
      if (generationId && jobDescription && !isGenerationCancelled(error)) {
        try {
          const failed = await workerApiRequest('POST', '/api/extension/generation/complete', {
            generationId,
            failureReason: message,
          });
          if (!failed.success) {
            console.error('[QTS Generation] Could not record the failed run:', failed.message);
          }
        } catch (saveError) {
          console.error('[QTS Generation] Could not record the failed run:', saveError);
        }
      }
      await showGenerationPageStatus(
        jobTabId,
        message,
        isGenerationCancelled(error) ? 'info' : 'error',
        lane,
      );
      throw error;
    } finally {
      // The pinned ChatGPT tab stays open for the next job; the queue closes or replaces it.
      generationInFlightTabs.delete(cancellationKey);
      try {
        const stored = await chrome.storage.local.get(EXTENSION_STATUS_KEY);
        if (
          !queuedJob
          && (
            stored[EXTENSION_STATUS_KEY] === 'generation'
            || stored[EXTENSION_STATUS_KEY] === 'cancel'
          )
        ) {
          await chrome.storage.local.set({ [EXTENSION_STATUS_KEY]: null });
        }
      } catch (error) {
        console.error('[QTS Generation] Could not reset the extension action status:', error);
      }
    }
  }

  function validateApplicationDownloadFiles(files) {
    if (!Array.isArray(files) || files.length < 1 || files.length > 3) {
      throw new Error('One to three application files are required.');
    }
    return files.map((file) => {
      const downloadPath = String(file?.downloadPath || '').replaceAll('\\', '/');
      const mimeType = String(file?.mimeType || '');
      const base64 = String(file?.base64 || '');
      if (
        !downloadPath.startsWith('QTS_Resume/')
        || downloadPath.startsWith('/')
        || downloadPath.split('/').some((part) => !part || part === '.' || part === '..')
        || downloadPath.length > 500
        || !['application/pdf', 'text/plain;charset=utf-8'].includes(mimeType)
        || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)
        || base64.length > 20_000_000
      ) {
        throw new Error('An application download file is invalid.');
      }
      return { downloadPath, mimeType, base64 };
    });
  }

  async function startApplicationFileDownload(file) {
    return new Promise((resolve, reject) => {
      chrome.downloads.download({
        url: `data:${file.mimeType};base64,${file.base64}`,
        filename: file.downloadPath,
        saveAs: false,
        conflictAction: 'uniquify',
      }, (downloadId) => {
        const error = chrome.runtime.lastError;
        if (error || typeof downloadId !== 'number') {
          reject(new Error(`Chrome could not start a file download: ${error?.message || 'unknown error'}`));
        } else {
          resolve(downloadId);
        }
      });
    });
  }

  async function getCompletedDownloadPath(downloadId, requestedPath) {
    const item = await new Promise((resolve, reject) => {
      chrome.downloads.search({ id: downloadId }, (items) => {
        const error = chrome.runtime.lastError;
        if (error) reject(new Error(`Could not read the completed download path: ${error.message}`));
        else resolve(items?.[0] || null);
      });
    });
    if (item?.state !== 'complete' || typeof item.filename !== 'string') {
      throw new Error('Chrome did not report the completed PDF download path.');
    }

    const normalizedFilename = item.filename.replaceAll('\\', '/');
    const normalizedRequested = requestedPath.replaceAll('\\', '/');
    const requestedFolder = normalizedRequested.slice(0, normalizedRequested.lastIndexOf('/'));
    const normalizePart = (value) => String(value || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
    const actualParts = normalizedFilename.split('/').filter(Boolean).map(normalizePart);
    const requestedParts = requestedFolder.split('/').filter(Boolean).map(normalizePart);
    const qtsIndex = actualParts.lastIndexOf('qts_resume');
    if (qtsIndex < 0 || actualParts.length < qtsIndex + requestedParts.length) {
      throw new Error('The completed PDF was not saved in its expected Generation folder.');
    }
    const actualRelative = actualParts.slice(qtsIndex);
    const requestedRelative = requestedParts[0] === 'qts_resume'
      ? requestedParts
      : ['qts_resume', ...requestedParts];
    const folderMatches = requestedRelative.every((part, index) => {
      if (index !== requestedRelative.length - 1) return actualRelative[index] === part;
      return actualRelative[index] === part
        || actualRelative[index]?.startsWith(`${part} (`);
    });
    if (!folderMatches) throw new Error('The completed PDF was not saved in its expected Generation folder.');
    const actualBase = normalizedFilename.split('/').filter(Boolean).at(-1) || '';
    const requestedBase = normalizedRequested.split('/').filter(Boolean).at(-1) || '';
    const actualNormalizedBase = normalizePart(actualBase).replace(/\s*\([0-9]+\)(?=\.[^.]+$)/, '');
    if (actualNormalizedBase !== normalizePart(requestedBase)) {
      throw new Error('The completed PDF was not saved with its expected Generation filename.');
    }
    // Chrome's download location changed since the folder was found: Apply now reads the new QTS_Resume.
    await globalThis.__qtsResumeFolder?.follow(item.filename).catch(() => null);
    return `${requestedFolder}/${actualBase}`;
  }

  /**
   * The three download files, with the two PDFs printed in this Chrome (shared/chrome-pdf.js).
   * An older server sends them printed already; when printing here fails, QTS prints them as before.
   */
  async function readGenerationArtifacts(generationId, windowId) {
    const path = `/api/extension/generation/artifacts?generationId=${encodeURIComponent(generationId)}`;
    const forChrome = await workerApiRequest('GET', `${path}&print=chrome`);
    if (forChrome.success !== true || !forChrome.print) return forChrome;
    const printed = await self.__qtsChromePdf.printDocuments(forChrome.print, {
      serverUrl: await self.__qtsRuntimeConfig.getServerUrl(),
      windowId,
      generation: true,
    });
    if (!printed) return workerApiRequest('GET', path);
    return {
      ...forChrome,
      files: forChrome.files.map((file) => (file?.printDocument ? { ...file, base64: printed[file.printDocument] } : file)),
    };
  }

  async function downloadQueuedGenerationFiles(generationId, jobId, downloadIds, windowId, chatTabId) {
    await ensureQueuedGenerationIsActive(jobId);
    await showGenerationChatGptStep(
      chatTabId,
      '6/6 · Preparing files',
      'Preparing the résumé, cover letter, and JD download files...',
    );
    const artifactResult = await readGenerationArtifacts(generationId, windowId);
    if (
      artifactResult.success !== true
      || !Array.isArray(artifactResult.files)
      || artifactResult.files.length !== 3
    ) {
      throw new Error(artifactResult.message || 'QTS could not prepare the three download files.');
    }
    const files = validateApplicationDownloadFiles(artifactResult.files);
    const downloadedPdfPaths = {};
    for (const [index, file] of files.entries()) {
      await ensureQueuedGenerationIsActive(jobId);
      const fileName = file.downloadPath.split('/').at(-1) || 'file';
      await showGenerationChatGptStep(
        chatTabId,
        '6/6 · Downloading files',
        `Downloading ${fileName} (${index + 1} of ${files.length})...`,
      );
      const downloadId = await startApplicationFileDownload(file);
      downloadIds.push(downloadId);
      await waitForQueuedDownload(downloadId, jobId);
      if (file.mimeType === 'application/pdf') {
        const actualPath = await getCompletedDownloadPath(downloadId, file.downloadPath);
        if (file.downloadPath.endsWith('_Cover_Letter.pdf')) downloadedPdfPaths.coverLetter = actualPath;
        else downloadedPdfPaths.resume = actualPath;
      }
      await showGenerationChatGptStep(
        chatTabId,
        '6/6 · Downloading files',
        `Downloaded ${fileName} (${index + 1} of ${files.length}).`,
        'success',
      );
    }
    await ensureQueuedGenerationIsActive(jobId);
    if (!downloadedPdfPaths.resume || !downloadedPdfPaths.coverLetter) {
      throw new Error('Chrome did not report both completed Generation PDF paths.');
    }
    return downloadedPdfPaths;
  }

  async function handleQueuedGenerationFailureTab(chatTab, answerSaved, reason) {
    if (!Number.isInteger(chatTab?.id)) return chatTab;
    if (!answerSaved) {
      await chrome.tabs.remove(chatTab.id).catch(() => {});
      return null;
    }
    await showGenerationChatGptStep(
      chatTab.id,
      '6/6 · Delivery failed; retrying',
      `${reason} Keeping this ChatGPT conversation open while QTS retries the job.`,
      'warn',
    );
    return chatTab;
  }

  function waitForQueuedDownload(downloadId, jobId) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let statusPollId = null;
      const timeoutId = setTimeout(() => {
        finish(new Error('Timed out waiting for a local file download to finish.'));
      }, 180000);
      const finish = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutId);
        if (statusPollId != null) clearInterval(statusPollId);
        chrome.downloads.onChanged.removeListener(onChanged);
        if (error) reject(error);
        else resolve();
      };
      const onChanged = (delta) => {
        if (delta.id !== downloadId || !delta.state?.current) return;
        if (delta.state.current === 'complete') finish();
        else if (delta.state.current === 'interrupted') {
          finish(new Error(`Chrome interrupted a file download: ${delta.error?.current || 'unknown error'}`));
        }
      };
      chrome.downloads.onChanged.addListener(onChanged);
      statusPollId = setInterval(() => {
        ensureQueuedGenerationIsActive(jobId).catch(finish);
      }, GENERATION_SERVER_CHECK_MS);
      chrome.downloads.search({ id: downloadId }, (items) => {
        const error = chrome.runtime.lastError;
        if (error) {
          finish(new Error(`Could not verify the local file download: ${error.message}`));
          return;
        }
        const item = items?.[0];
        if (item?.state === 'complete') finish();
        else if (item?.state === 'interrupted') {
          finish(new Error(`Chrome interrupted a file download: ${item.error || 'unknown error'}`));
        }
      });
    });
  }

  async function removeQueuedGenerationDownloads(downloadIds) {
    for (const downloadId of downloadIds) {
      await new Promise((resolve) => {
        chrome.downloads.cancel(downloadId, () => {
          void chrome.runtime.lastError;
          resolve();
        });
      });
      const item = await new Promise((resolve) => {
        chrome.downloads.search({ id: downloadId }, (items) => {
          const error = chrome.runtime.lastError;
          if (error) {
            console.error('[QTS Generation] Could not inspect a cancelled download:', error.message);
            resolve(null);
            return;
          }
          resolve(items?.[0] || null);
        });
      });
      if (item?.state === 'complete') {
        const removed = await new Promise((resolve) => {
          chrome.downloads.removeFile(downloadId, () => {
            const error = chrome.runtime.lastError;
            if (error) {
              console.error('[QTS Generation] Could not remove a downloaded file:', error.message);
              resolve(false);
              return;
            }
            resolve(true);
          });
        });
        if (!removed) continue;
      }
      await new Promise((resolve) => {
        chrome.downloads.erase({ id: downloadId }, () => {
          const error = chrome.runtime.lastError;
          if (error) {
            console.error('[QTS Generation] Could not clear a cancelled download record:', error.message);
          }
          resolve();
        });
      });
    }
  }

  async function reportQueuedGenerationDelivered(jobTabId, lane = 0) {
    await updateGenerationBrowserState({ phase: 'completed' }, lane);
    await showGenerationPageStatus(
      jobTabId,
      'Generation complete. Resume, cover letter, and JD text were downloaded.',
      'success',
      lane,
    );
  }

  async function closeInterruptedGenerationTabs(browserState) {
    if (browserState?.browserSession !== await self.__qtsAutoApply.browserSession()) return;
    const sameOrigin = (url, expectedUrl) => {
      try {
        return new URL(url).origin === new URL(expectedUrl).origin;
      } catch {
        return false;
      }
    };
    const runTabs = [
      [browserState?.chatTabId, (tab) => tab.pinned && isChatGptHostUrl(tab.url || tab.pendingUrl || '')],
      [browserState?.jobTabId, (tab) => sameOrigin(tab.url || tab.pendingUrl || '', browserState?.jobUrl)],
    ];
    for (const [tabId, belongsToRun] of runTabs) {
      if (!Number.isInteger(tabId)) continue;
      try {
        // Tab IDs restart with the browser, so only close a tab that still looks like this run's tab.
        const tab = await chrome.tabs.get(tabId);
        if (belongsToRun(tab)) await chrome.tabs.remove(tabId);
      } catch {
        // The tab is already closed.
      }
    }
  }

  async function recoverInterruptedGeneration(lane = 0) {
    const jobKey = generationLaneJobKey(lane);
    const stateKey = generationLaneStateKey(lane);
    const stored = await chrome.storage.local.get([jobKey, stateKey, EXTENSION_STATUS_KEY]);
    const jobId = stored[jobKey];
    if (typeof jobId !== 'string' || !jobId) return;
    // No run is in flight, so a previous service-worker instance stopped mid-job.
    const cancelRequested = stored[EXTENSION_STATUS_KEY] === 'cancel';
    const recovered = await workerApiRequest(
      'POST',
      cancelRequested ? '/api/extension/generation/cancel' : '/api/extension/generation/release',
      { jobId },
    );
    if (!recovered.success && ![404, 409].includes(recovered._httpStatus)) {
      throw new Error(recovered.message || 'Interrupted Generation cleanup will retry automatically.');
    }
    await closeInterruptedGenerationTabs(stored[stateKey]);
    await chrome.storage.local.remove([jobKey, stateKey]);
  }

  // Concurrent Generation. The claim answer says how many jobs this Chrome runs at once (2; 1 from a
  // server that does not say).
  let generationParallelLimit = 1;
  // Set while the first lane is being started (recovery runs first), so two wake-ups start one run.
  let generationDispatching = false;
  // Shared by the lanes of one run: the Manager's tab before ChatGPT was shown (the last lane to end
  // shows it again) and the jobs finished, for the one notice when the run goes idle.
  let generationTabBefore = null;
  let generationCompletedInRun = 0;

  /**
   * Starts Generation in this Chrome: with nothing running, interrupted jobs are recovered and lane 0
   * starts (exactly the old one-job loop); its claims then add lanes up to the server's number.
   * While lanes run, a call (the alarm, a new custom job) only fills free lanes.
   */
  async function processQueuedGenerationJobs() {
    if (generationLanesInFlight.size) {
      await startFreeGenerationLanes();
      return;
    }
    if (generationDispatching) return;
    generationDispatching = true;
    try {
      if ((await chrome.storage.local.get(GENERATION_PENDING_CANCEL_KEY))[GENERATION_PENDING_CANCEL_KEY]) {
        await chrome.storage.local.set({ [EXTENSION_STATUS_KEY]: 'cancel' });
        await chrome.storage.local.remove('qtsWorkSelection');
        const cancellation = await flushGenerationCancellation();
        if (!cancellation.success) throw new Error(cancellation.message || 'Generation cancellation will retry automatically.');
      }
      if ((await chrome.storage.local.get(EXTENSION_STATUS_KEY))[EXTENSION_STATUS_KEY] === 'cancel') {
        await self.__qtsAutoApply?.recoverStoppedRuns?.();
      }
      // No lane is running here, so a job any lane still records was left by an earlier worker.
      for (let lane = 0; lane < GENERATION_MAX_LANES; lane += 1) await recoverInterruptedGeneration(lane);
    } catch (error) {
      console.error('[QTS Generation] Could not recover an interrupted job:', error);
      generationDispatching = false;
      return; // Keep its recovery record and retry on the alarm before claiming another job.
    }
    generationLanesInFlight.add(0);
    generationDispatching = false;
    generationTabBefore = null;
    generationCompletedInRun = 0;
    await runGenerationLane(0);
  }

  /** Lanes up to the server's number that are not running yet start now (each claims its own job). */
  async function startFreeGenerationLanes() {
    const runs = [];
    const lanes = Math.min(Math.max(generationParallelLimit, 1), GENERATION_MAX_LANES);
    for (let lane = 0; lane < lanes; lane += 1) {
      if (generationLanesInFlight.has(lane)) continue;
      generationLanesInFlight.add(lane);
      runs.push(runGenerationLane(lane));
    }
    await Promise.all(runs);
  }

  /** One lane: claims a job, writes it in its own ChatGPT tab, saves the files, then claims the next. */
  async function runGenerationLane(lane) {
    const jobKey = generationLaneJobKey(lane);
    let runId = '';
    let chatTab = null;
    let shouldStop = false;
    try {
      const storedRun = await chrome.storage.local.get(GENERATION_QUEUE_RUN_KEY);
      const savedRun = storedRun[GENERATION_QUEUE_RUN_KEY];
      runId = typeof savedRun?.runId === 'string' && savedRun.runId
        ? savedRun.runId
        : crypto.randomUUID();
      // Every worker wake-up comes through here. The run is saved only once Generation is on, just
      // before its first claim, so a wake-up with Generation off writes nothing: each write
      // reaches every open tab's storage listeners.
      let runSaved = false;
      const token = await self.__qtsAccountAuth?.getWorkerAuthToken?.();
      if (!token) {
        const current = await chrome.storage.local.get(EXTENSION_STATUS_KEY);
        if (current[EXTENSION_STATUS_KEY] === 'generation') {
          await chrome.storage.local.set({ [EXTENSION_STATUS_KEY]: null });
        }
        if (savedRun) await chrome.storage.local.remove(GENERATION_QUEUE_RUN_KEY);
        return;
      }
      for (;;) {
        const storedStatus = await chrome.storage.local.get(EXTENSION_STATUS_KEY);
        if (storedStatus[EXTENSION_STATUS_KEY] !== 'generation') return;
        if (!runSaved) {
          await persistGenerationQueueRun(runId);
          runSaved = true;
        }
        const scope = (await chrome.storage.local.get('qtsWorkSelection')).qtsWorkSelection;
        // Jobs that failed wait for their next try; the claim takes the next ready job instead.
        const waitingJobIds = await waitingGenerationJobIds();
        const claimSentAt = Date.now();
        const claim = await workerApiRequest(
          'POST',
          '/api/extension/generation/claim',
          {
            // This extension runs several jobs at once (the server says how many).
            parallel: true,
            ...(scope?.mode === 'generation' ? { selection: scope } : {}),
            ...(waitingJobIds.length ? { excludedJobIds: waitingJobIds } : {}),
          },
        );
        if (claim.success !== true) {
          const current = await chrome.storage.local.get(EXTENSION_STATUS_KEY);
          if (current[EXTENSION_STATUS_KEY] === 'generation') {
            await chrome.storage.local.set({ [EXTENSION_STATUS_KEY]: null });
          }
          await chrome.storage.local.remove(GENERATION_QUEUE_RUN_KEY);
          if (!claim._sessionExpired) {
            console.error('[QTS Generation] Could not claim a queued job:', claim.message);
            await notifyGenerationManager(
              `Generation stopped because QTS could not claim the next job: ${claim.message || 'server error'}`,
            );
          }
          return;
        }
        const limit = Number(claim.parallelLimit);
        if (Number.isInteger(limit) && limit >= 1) generationParallelLimit = Math.min(limit, GENERATION_MAX_LANES);
        if (!claim.job) {
          // The same ready jobs start no other claim (the heartbeat's answer, workReadyNow).
          await noteEmptyWorkClaim('generation', claimSentAt).catch(() => {});
          // Several Chromes share the queue, so Generation stays on and checks again on its
          // 30-second alarm (less often when idle) instead of turning itself off; Cancel or Stop
          // all turns it off. Only the last lane still running speaks for the run.
          if (generationLanesInFlight.size > 1) return;
          if (generationCompletedInRun) {
            // Work just ended: the idle back-off counts from now.
            await self.__qtsIdlePacing.noteActivity();
            await notifyGenerationManager(
              `Generation finished ${generationCompletedInRun} job(s). It stays on and takes new jobs as they are saved.`,
            );
            generationCompletedInRun = 0;
          } else {
            const idle = await chrome.storage.local.get(GENERATION_IDLE_NOTICE_KEY);
            if (!idle[GENERATION_IDLE_NOTICE_KEY]) {
              await chrome.storage.local.set({ [GENERATION_IDLE_NOTICE_KEY]: true });
              await notifyGenerationManager(waitingJobIds.length
                ? `Generation is on and waiting: ${waitingJobIds.length} job(s) that failed will be tried again automatically.`
                : 'Generation is on and waiting: no job is ready yet. Jobs need a description, an active candidate with at least three experience records, and no saved resume path.');
            }
          }
          return;
        }
        await chrome.storage.local.remove(GENERATION_IDLE_NOTICE_KEY);
        await self.__qtsIdlePacing.noteActivity();
        // More jobs at once allowed than lanes running: the free lanes start and claim their own.
        if (generationParallelLimit > generationLanesInFlight.size) {
          startFreeGenerationLanes().catch((error) => console.error('[QTS Generation] Could not start another lane:', error));
        }
        const queuedJob = claim.job;
        // Generation opens no job page; its steps show on the ChatGPT tab's card.
        const jobTabId = null;
        let generationId = '';
        let finalizeAttempted = false;
        let answerSaved = false;
        const downloadIds = [];
        generationHeartbeatOkAt.set(queuedJob.id, Date.now());
        try {
          if (
            typeof queuedJob.id !== 'string' ||
            typeof queuedJob.jobUrl !== 'string' ||
            !queuedJob.id
          ) {
            throw new Error('QTS returned an invalid queued job.');
          }
          await chrome.storage.local.set({ [jobKey]: queuedJob.id });
          const statusBeforePageOpen = await chrome.storage.local.get(EXTENSION_STATUS_KEY);
          if (statusBeforePageOpen[EXTENSION_STATUS_KEY] !== 'generation') {
            throw generationCancelledError();
          }
          generationTimings.set(lane, { jobId: queuedJob.id, start: Date.now() });
          // ChatGPT first: one pinned conversation serves up to five jobs, then a fresh tab.
          const tabStillOpen = chatTab && await chrome.tabs.get(chatTab.id).then(() => true, () => false);
          generationTimings.get(lane).reusedTab = Boolean(tabStillOpen && chatTab.jobs < GENERATION_JOBS_PER_CHATGPT_TAB);
          if (!tabStillOpen || chatTab.jobs >= GENERATION_JOBS_PER_CHATGPT_TAB) {
            if (tabStillOpen) await chrome.tabs.remove(chatTab.id).catch(() => {});
            generationLaneChatTabs.delete(lane);
            const created = await inGenerationSendTurn(() => acquireGenerationChatGptTab(lane));
            chatTab = { id: created.id, jobs: 0, lane };
            generationLaneChatTabs.set(lane, chatTab.id);
            // The first job remembers the tab to return to when Generation ends.
            generationTabBefore ??= created.shownBefore;
            await updateGenerationBrowserState({ jobId: queuedJob.id, chatTabId: chatTab.id, phase: 'opening_chatgpt' }, lane);
            await ensureChatGptReady(chatTab.id);
          } else {
            // Reuse the same conversation so the configured GPT and project context remain active.
            generationTabBefore ??= await inGenerationSendTurn(() => showGenerationChatGptTab(chatTab.id));
            await updateGenerationBrowserState({ jobId: queuedJob.id, chatTabId: chatTab.id, phase: 'opening_chatgpt' }, lane);
            await ensureChatGptReady(chatTab.id);
          }
          markGeneration('ready', lane);
          // Still in front while ChatGPT writes, if the Manager looked at another tab meanwhile
          // (with several lanes, each one's tab comes to the front for its own prompt).
          await inGenerationSendTurn(() => bringTabToFront(chatTab.id));
          // No job page is opened: the prompt uses the saved job (description, title, company).
          const result = await runGenerationForTab(jobTabId, queuedJob, chatTab);
          generationLaneChatTabs.set(lane, chatTab.id);
          generationId = result.generationId;
          answerSaved = true;
          await updateGenerationBrowserState({ phase: 'downloading' }, lane);
          // The PDFs are printed in a hidden tab of the ChatGPT window, out of the Manager's way.
          const printWindowId = (await getTab(chatTab.id))?.windowId;
          const downloadedPdfPaths = await downloadQueuedGenerationFiles(
            result.generationId,
            queuedJob.id,
            downloadIds,
            printWindowId,
            chatTab.id,
          );
          finalizeAttempted = true;
          const finalized = await workerApiRequest(
            'POST',
            '/api/extension/generation/finalize',
            { jobId: queuedJob.id, generationId: result.generationId, downloadedPdfPaths },
          );
          if (!finalized.success) {
            throw new Error(finalized.message || 'QTS could not finish the queued job.');
          }
          await reportQueuedGenerationDelivered(jobTabId, lane);
          await clearGenerationRetry(queuedJob.id);
          markGeneration('files', lane);
          await finishGenerationTiming(chatTab.id, lane);
          chatTab.jobs += 1;
          generationCompletedInRun += 1;
        } catch (error) {
          generationTimings.delete(lane);
          let handledError = error;
          const serverStatus = await readQueuedGenerationStatus(queuedJob.id);
          if (serverStatus === 'completed') {
            // Finalize committed even though its response was lost; keep the delivered files.
            await reportQueuedGenerationDelivered(jobTabId, lane);
            await clearGenerationRetry(queuedJob.id);
            if (answerSaved && chatTab) chatTab.jobs += 1;
            generationCompletedInRun += 1;
            continue;
          }
          if (serverStatus && !['processing', 'failed'].includes(serverStatus)) {
            handledError = generationCancelledError();
          }
          const reason = handledError instanceof Error ? handledError.message : 'Generation failed.';
          chatTab = await handleQueuedGenerationFailureTab(chatTab, answerSaved, reason);
          if (!chatTab) generationLaneChatTabs.delete(lane);
          // Without a status answer, a sent finalize may have committed, so the files might be the delivery.
          const deliveryUnknown = finalizeAttempted && !serverStatus;
          if (downloadIds.length > 0 && !deliveryUnknown) {
            await removeQueuedGenerationDownloads(downloadIds);
          }
          if (deliveryUnknown) {
            await notifyGenerationManager(
              `QTS could not confirm whether ${queuedJob.jobTitle || 'a job'} was delivered. The downloaded files were kept; check the Jobs page.`,
            );
            shouldStop = true;
          } else if (handledError?.name === 'GenerationSetupError') {
            const released = await workerApiRequest(
              'POST',
              '/api/extension/generation/release',
              { jobId: queuedJob.id },
            );
            if (!released.success) {
              console.error('[QTS Generation] Could not release the job after shared setup failed:', released.message);
            }
            await notifyGenerationManager(`Generation stopped because setup is incomplete: ${reason}`);
            shouldStop = true;
          } else if (!isGenerationCancelled(handledError)) {
            const failed = await workerApiRequest(
              'POST',
              '/api/extension/generation/fail',
              { jobId: queuedJob.id, generationId, reason },
            );
            if (!failed.success) {
              console.error('[QTS Generation] Could not mark the queued job failed:', failed.message);
            }
            console.error('[QTS Generation] Queued job failed:', queuedJob.id, reason);
            // The job waits for its next try; the next claim moves on to the other jobs.
            const retryAt = await scheduleGenerationRetry(queuedJob.id, reason);
            await updateGenerationBrowserState({
              message: retryAt
                ? `Generation could not finish ${queuedJob.jobTitle || 'a job'}: ${reason} It will retry automatically at ${generationRetryTime(retryAt)}; other jobs continue meanwhile.`
                : `Generation could not finish ${queuedJob.jobTitle || 'a job'} on its second try either: ${reason} It is skipped now; switch Generation off and on to try it again. Other jobs continue.`,
              messageType: 'warn',
            }, lane);
            await sleep(3000);
          } else {
            await workerApiRequest(
              'POST',
              '/api/extension/generation/fail',
              {
                jobId: queuedJob.id,
                generationId,
                reason,
                cancelled: true,
              },
            );
            await notifyGenerationManager('Generation was cancelled. QTS cleaned up and will try the job again while Generation stays on.');
          }
          if (jobTabId != null) {
            await showGenerationPageStatus(
              jobTabId,
              reason,
              isGenerationCancelled(handledError) ? 'info' : 'error',
              lane,
            );
          }
        } finally {
          generationHeartbeatOkAt.delete(queuedJob.id);
          if (jobTabId != null) {
            try {
              await chrome.tabs.remove(jobTabId);
            } catch (error) {
              console.error('[QTS Generation] Could not close the temporary job page:', error);
            }
          }
          try {
            await clearGenerationBrowserState('', lane);
          } catch (error) {
            console.error('[QTS Generation] Could not clear its browser state:', error);
          }
          try {
            const activeGeneration = await chrome.storage.local.get(jobKey);
            if (activeGeneration[jobKey] === queuedJob.id) {
              await chrome.storage.local.remove(jobKey);
            }
          } catch (storageError) {
            console.error('[QTS Generation] Could not clear the active queue status:', storageError);
          }
        }
        if (shouldStop) {
          const current = await chrome.storage.local.get(EXTENSION_STATUS_KEY);
          if (current[EXTENSION_STATUS_KEY] === 'generation') {
            await chrome.storage.local.set({ [EXTENSION_STATUS_KEY]: null });
          }
          return;
        }
      }
    } finally {
      generationLanesInFlight.delete(lane);
      generationLaneChatTabs.delete(lane);
      const lastLane = generationLanesInFlight.size === 0;
      if (chatTab) {
        // The last lane to end shows the Manager's tab again; the others only close their own tab.
        if (lastLane) {
          await returnToTab(chatTab.id, generationTabBefore);
          generationTabBefore = null;
        }
        await chrome.tabs.remove(chatTab.id).catch(() => {});
      }
      if (lastLane) {
        try {
          const current = await chrome.storage.local.get([
            EXTENSION_STATUS_KEY,
            GENERATION_QUEUE_RUN_KEY,
          ]);
          await finishWorkCancellation();
          if (current[EXTENSION_STATUS_KEY] !== 'generation' && current[GENERATION_QUEUE_RUN_KEY]) {
            await chrome.storage.local.remove(GENERATION_QUEUE_RUN_KEY);
          }
        } catch (error) {
          console.error('[QTS Generation] Could not finalize queue-run state:', error);
        }
      }
    }
  }

  async function runScannerChatGptTask(msg) {
    const taskId = String(msg?.taskId || '').trim();
    const prompt = String(msg?.prompt || '').trim();
    if (!/^task_[0-9a-f-]{36}$/i.test(taskId)) throw new Error('A valid Scanner task ID is required.');
    if (!prompt) throw new Error('The Scanner prompt is empty.');
    if (!self.__qtsScannerChatGpt?.extractPackage) {
      throw new Error('The ChatGPT Scanner response parser is unavailable.');
    }
    const jobTabId = Number(msg?.jobTabId);

    const tabStorageKey = `qtsScannerChatGptTab:${taskId}`;
    const storedTab = await chrome.storage.local.get(tabStorageKey);
    let chatTab = null;
    const storedTabId = Number(storedTab[tabStorageKey]);
    if (Number.isInteger(storedTabId) && storedTabId > 0) {
      const tabs = await chrome.tabs.query({});
      chatTab = tabs.find((tab) => tab.id === storedTabId && isChatGptHost(tab.url)) || null;
      if (!chatTab) await chrome.storage.local.remove(tabStorageKey);
    }
    if (!chatTab) {
      const existingChatTabs = await chrome.tabs.query({
        url: ['https://chatgpt.com/*', 'https://chat.openai.com/*'],
      });
      existingChatTabs.sort((left, right) => Number(right.lastAccessed || 0) - Number(left.lastAccessed || 0));
      for (const candidate of existingChatTabs) {
        if (candidate.id == null) continue;
        try {
          await chrome.scripting.executeScript({
            target: { tabId: candidate.id },
            files: ['shared/chatgpt-composer-handoff.js'],
          });
          const matchingDraft = await chrome.scripting.executeScript({
            target: { tabId: candidate.id },
            func: (expectedPrompt) => {
              const composer = globalThis.__qtsChatGptComposerHandoff;
              const editor = composer?.findUnifiedComposerEditor?.(expectedPrompt);
              const expected = String(expectedPrompt || '').replace(/\s+/g, ' ').trim();
              return Boolean(editor && composer.readEditorText?.(editor) === expected);
            },
            args: [prompt],
          });
          if (matchingDraft[0]?.result) {
            chatTab = candidate;
            break;
          }
        } catch (error) {
          console.warn('[QTS Scanner] Could not inspect an existing ChatGPT tab for this task:', error);
        }
      }
    }
    if (!chatTab) {
      chatTab = await chrome.tabs.create({ url: 'https://chatgpt.com/', active: false });
      if (chatTab?.id == null) throw new Error('Could not open a ChatGPT tab.');
      await chrome.storage.local.set({ [tabStorageKey]: chatTab.id });
    }

    const tabId = chatTab.id;
    try {
      await showScannerChatGptStatus(tabId, taskId, 'scanner-opening', 'Opening ChatGPT for this Scanner task…');
      await showScannerJobPageStatus(
        jobTabId,
        taskId,
        'Opening ChatGPT in a background tab. Scanner is working; keep this application page open and wait for the review prompt.'
      );
      await waitForScannerChatGptTab(tabId);
      await showScannerChatGptStatus(tabId, taskId, 'scanner-composer', 'Waiting for the ChatGPT message box…');
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ['shared/chatgpt-composer-handoff.js', 'content/chatgpt-handoff.js'],
      });
      await showScannerChatGptStatus(tabId, taskId, 'scanner-typing', 'Checking the ChatGPT composer and sending the Scanner prompt…');
      const handoffResults = await chrome.scripting.executeScript({
        target: { tabId },
        func: async (message, taskId) => {
          const composer = globalThis.__qtsChatGptComposerHandoff;
          if (!composer?.runUnifiedComposerHandoffAsync) {
            return { ok: false, error: 'The asynchronous ChatGPT composer helper is unavailable.' };
          }
          const startedAt = Date.now();
          while (Date.now() - startedAt < 45000) {
            const editor = composer.findUnifiedComposerEditor?.();
            if (!editor) {
              await new Promise((resolve) => setTimeout(resolve, 300));
              continue;
            }
            const generating = Boolean(
              document.querySelector('[data-testid="stop-button"]')
              || [...document.querySelectorAll('button')].some((button) =>
                /stop generating|stop streaming/i.test(button.getAttribute('aria-label') || '')
              )
            );
            if (generating) {
              return { ok: false, error: 'ChatGPT is already generating a response. Wait for it to finish, then retry.' };
            }
            const assistantMessages = composer.findAssistantMessages?.()
              || [...document.querySelectorAll('[data-message-author-role="assistant"], [data-markdown-text-style="assistant-message"]')];
            const baseline = {
              messageCount: assistantMessages.length,
              lastText: String(assistantMessages[assistantMessages.length - 1]?.innerText || '').trim(),
            };
            const result = await composer.runUnifiedComposerHandoffAsync(message, {
              onSending: () => chrome.runtime.sendMessage({
                type: 'QTS_SCANNER_CHATGPT_PROGRESS',
                taskId,
                phase: 'scanner-sending',
                message: 'Prompt typed. Sending it to ChatGPT…',
              }),
            });
            if (result.phase === 'no_editor') {
              await new Promise((resolve) => setTimeout(resolve, 300));
              continue;
            }
            return { ...result, baseline };
          }
          return { ok: false, error: 'Timed out waiting for the ChatGPT message box.' };
        },
        args: [prompt, taskId],
      });
      const handoff = handoffResults[0]?.result;
      if (!handoff?.ok || !handoff.sent) {
        const detail = handoff?.error
          || (handoff?.method === 'send_uncertain'
            ? `The ChatGPT Send button${handoff.sendButtonFound ? ` (${handoff.sendButtonLabel || handoff.sendButtonType || 'submit'})` : ''} was clicked, but submission was not confirmed. Check whether the prompt remains in the composer before taking action. Do not start Scanner again until you confirm the message state.`
            : 'ChatGPT send status is ambiguous. Check the conversation before taking action. If the prompt is still in the composer and no new user message or generation started, click Send once. Do not start Scanner again until you confirm the message state.');
        throw new Error(detail);
      }

      await showScannerChatGptStatus(
        tabId,
        taskId,
        'scanner-sending',
        'ChatGPT accepted the prompt. Confirming the response has started…'
      );
      await showScannerJobPageStatus(
        jobTabId,
        taskId,
        'ChatGPT accepted the prompt. Waiting for its answer package; keep this application page open.'
      );
      const startedAt = Date.now();
      const timeoutMs = 240000;
      let previousText = '';
      let stableSince = 0;
      let responseText = '';
      let packageData = null;
      let lastPackageError = null;
      let generationStatusShown = false;
      while (Date.now() - startedAt < timeoutMs) {
        await new Promise((resolve) => setTimeout(resolve, 750));
        const snapshot = await scannerChatGptSnapshot(tabId, handoff.baseline);
        if (snapshot?.generating && !generationStatusShown) {
          generationStatusShown = true;
          await showScannerChatGptStatus(tabId, taskId, 'scanner-generating', 'ChatGPT is generating the Scanner response…');
          await showScannerJobPageStatus(jobTabId, taskId, 'ChatGPT is generating the Scanner response…');
        }
        if (!snapshot?.isNew || !snapshot.text || snapshot.generating) {
          previousText = '';
          stableSince = 0;
          continue;
        }
        if (snapshot.text !== previousText) {
          previousText = snapshot.text;
          stableSince = Date.now();
          await showScannerChatGptStatus(tabId, taskId, 'scanner-reading', 'ChatGPT finished. Waiting for the response text to settle…');
          continue;
        }
        if (Date.now() - stableSince >= 5000) {
          try {
            packageData = self.__qtsScannerChatGpt.extractPackage(snapshot.text);
            responseText = snapshot.text;
            break;
          } catch (error) {
            lastPackageError = error instanceof Error ? error.message : String(error);
          }
        }
      }
      if (!responseText) {
        const parseDetail = lastPackageError
          ? ` The latest response was not yet a complete valid package: ${lastPackageError}`
          : '';
        throw new Error(`Timed out waiting for ChatGPT to finish its Scanner response. Check the ChatGPT tab; do not resend while a response may still be generating.${parseDetail}`);
      }

      await showScannerChatGptStatus(tabId, taskId, 'scanner-reading', 'Extracting the structured answer package from ChatGPT’s response…');
      await showScannerJobPageStatus(jobTabId, taskId, 'ChatGPT finished. Reading the structured answer package…');
      await showScannerChatGptStatus(tabId, taskId, 'scanner-saving', 'Saving ChatGPT’s answer package to this Scanner task…');
      await showScannerJobPageStatus(jobTabId, taskId, 'Saving ChatGPT’s answer package to this Scanner task…');
      const submission = await workerApiRequest(
        'POST',
        `/api/v2/gpt-application-tasks/${encodeURIComponent(taskId)}/package`,
        packageData
      );
      if (!submission.success) {
        throw new Error(submission.message || "The server rejected ChatGPT's Scanner package.");
      }
      await showScannerChatGptStatus(
        tabId,
        taskId,
        'scanner-complete',
        'Answer package saved. Return to the application page to review answers and documents.',
        'success'
      );
      await showScannerJobPageStatus(
        jobTabId,
        taskId,
        'Answer package saved. Review the generated answers and documents in the Scanner panel.',
        'success'
      );
      try {
        await chrome.storage.local.remove(tabStorageKey);
      } catch (error) {
        console.warn('[QTS Scanner] Could not clear the completed ChatGPT tab mapping:', error);
      }
      return {
        ok: true,
        taskId,
        handoff: { ok: true, sent: true, accepted: true, status: submission.status },
        package: submission,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Scanner could not complete the ChatGPT step.';
      await showScannerChatGptStatus(tabId, taskId, 'scanner-error', message, 'error');
      await showScannerJobPageStatus(jobTabId, taskId, `Scanner could not finish the ChatGPT step: ${message}`, 'error');
      throw error;
    }
  }

async function runSendGptTask(msg) {
  const taskId = String(msg?.taskId || '').trim();
  if (!taskId) throw new Error('Missing task id');

  const worker = self.__qtsGptWorkerHandoff;
  if (!worker?.sendTaskToCustomGpt) {
    throw new Error('GPT worker handoff module not loaded.');
  }

  let sourceTabId = msg.jobTabId || lastSourceTabId;
  if (sourceTabId) {
    try {
      const sourceTab = await getTab(sourceTabId);
      if (!sourceTab?.id || isCustomGptUrl(sourceTab.url, sourceTab.title) || await isPinnedGptTab(sourceTab.id)) {
        sourceTabId = null;
      }
    } catch {
      sourceTabId = null;
    }
  }

  if (sourceTabId) {
    await chrome.storage.local.set({ [JOB_SOURCE_TAB_STORAGE_KEY]: sourceTabId });
    lastSourceTabId = sourceTabId;
  }

  const prompt = self.__qtsCustomGpt?.buildPrompt?.(taskId) || `PROCESS_TASK: ${taskId}`;
  await persistPendingGptDispatch({
    taskId,
    prompt,
    jobTabId: sourceTabId,
    applicationId: msg.applicationId,
    pollAndApply: msg.pollAndApply,
    sent: false,
  });

  if (gptPrewarmPromise) {
    await gptPrewarmPromise.catch(() => {});
  }

  const sendResult = await worker.sendTaskToCustomGpt(taskId, {
    storageKey: GPT_TAB_STORAGE_KEY,
    loadTimeoutMs: 45000,
    composerTimeoutMs: 30000,
    sendTimeoutMs: 15000,
  });

  if (sendResult.tabId) {
    await releaseUiForGptHandoff({ jobTabId: sourceTabId, gptTabId: sendResult.tabId });
  }

  const handoff = sendResult.handoff || {
    ok: sendResult.ok,
    sent: Boolean(sendResult.ok && sendResult.handoff?.sent !== false),
    error: sendResult.error,
    message: sendResult.message || prompt,
  };

  if (handoff.sent) {
    await clearPendingGptDispatch();
  } else {
    await persistPendingGptDispatch({
      taskId,
      prompt,
      jobTabId: sourceTabId,
      applicationId: msg.applicationId,
      pollAndApply: msg.pollAndApply,
      sent: false,
      error: handoff.error,
    });
  }

  if (sourceTabId) {
    const handoffNote = handoff.sent
      ? 'PROCESS_TASK sent. Extension is clicking Allow and watching Custom GPT Actions.'
      : `GPT handoff failed: ${handoff.error || 'Could not send PROCESS_TASK.'}`;
    await showPageDetectAlert(sourceTabId, handoffNote, handoff.sent ? 'success' : 'warn');
  }

  if (!handoff.sent) {
    await chrome.storage.local.set({ qtsLastProcessTaskPrompt: prompt });
  }

  if (handoff.sent && sendResult.tabId) {
    startGptPageWatch(sendResult.tabId, taskId, {
      applicationId: msg.applicationId,
      pollAndApply: msg.pollAndApply,
      jobTabId: sourceTabId,
    });
  } else {
    await notifyGptActionApprovalNeeded(sourceTabId, taskId);
  }

  return {
    ok: Boolean(handoff.sent || sendResult.ok),
    tabId: sendResult.tabId || null,
    taskId,
    handoff,
    gptWatchStarted: Boolean(handoff.sent && sendResult.tabId),
  };
}

async function executeSendGptTask(msg) {
  if (gptDispatchInFlight) {
    throw new Error('GPT handoff already in progress.');
  }
  gptDispatchInFlight = true;
  const keepalive = setInterval(() => {
    chrome.runtime.getPlatformInfo(() => {});
  }, 3000);
  try {
    return await runSendGptTask(msg);
  } finally {
    gptDispatchInFlight = false;
    clearInterval(keepalive);
  }
}

async function dispatchCustomGptTask(taskId, prompt, jobTabId, options = {}) {
  const worker = self.__qtsGptWorkerHandoff;
  const message = prompt || self.__qtsCustomGpt?.buildPrompt(taskId);
  const keepalive = setInterval(() => {
    chrome.runtime.getPlatformInfo(() => {});
  }, 4000);
  let handoff = null;
  let gptTabId = null;

  if (gptDispatchInFlight) {
    throw new Error('GPT handoff already in progress.');
  }
  gptDispatchInFlight = true;

  try {
    let sourceTabId = jobTabId || lastSourceTabId;

    if (sourceTabId) {
      try {
        const sourceTab = await getTab(sourceTabId);
        if (!sourceTab?.id || isCustomGptUrl(sourceTab.url, sourceTab.title) || await isPinnedGptTab(sourceTab.id)) {
          sourceTabId = null;
        }
      } catch {
        sourceTabId = null;
      }
    }

    if (sourceTabId) {
      await chrome.storage.local.set({ [JOB_SOURCE_TAB_STORAGE_KEY]: sourceTabId });
      lastSourceTabId = sourceTabId;
    }

    if (!worker?.sendTaskToCustomGpt) {
      throw new Error('GPT worker handoff module not loaded.');
    }

    await persistPendingGptDispatch({
      taskId,
      prompt: message,
      jobTabId: sourceTabId,
      applicationId: options.applicationId,
      pollAndApply: options.pollAndApply,
      sent: false,
    });

    const sendResult = await worker.sendTaskToCustomGpt(taskId || message, {
      storageKey: GPT_TAB_STORAGE_KEY,
      loadTimeoutMs: 45000,
      composerTimeoutMs: 30000,
      sendTimeoutMs: 15000,
    });
    gptTabId = sendResult.tabId || null;
    handoff = sendResult.handoff || {
      ok: sendResult.ok,
      sent: Boolean(sendResult.ok),
      method: 'gpt_worker_dom',
      error: sendResult.error,
      message: sendResult.message || message,
    };

    if (handoff.sent || handoff.needsManualSend) {
      await clearPendingGptDispatch();
    } else {
      await persistPendingGptDispatch({
        taskId,
        prompt: message,
        jobTabId: sourceTabId,
        applicationId: options.applicationId,
        pollAndApply: options.pollAndApply,
        sent: false,
        error: handoff.error,
      });
    }

    if (sourceTabId) {
      const handoffNote = handoff.sent
        ? 'PROCESS_TASK sent. Extension is clicking Allow and watching Custom GPT Actions.'
        : `GPT handoff failed: ${handoff.error || 'Could not send PROCESS_TASK.'}`;
      await showPageDetectAlert(sourceTabId, handoffNote, handoff.sent ? 'success' : 'warn');
    }

    if (gptTabId && (handoff.sent || handoff.needsManualSend)) {
      startGptPageWatch(gptTabId, taskId, {
        applicationId: options.applicationId,
        pollAndApply: options.pollAndApply,
        jobTabId: sourceTabId,
      });
    }
    if (!handoff.sent) {
      const notice = handoff.needsManualSend
        ? 'PROCESS_TASK may be in the GPT chat but was not confirmed. If it is still in the composer, click Send; approve any requested Action.'
        : 'PROCESS_TASK was not sent. Open the pinned GPT tab and send it manually.';
      await notifyGptActionApprovalNeeded(sourceTabId, taskId, notice);
      await chrome.storage.local.set({ qtsLastProcessTaskPrompt: message });
    }

    const result = {
      ok: Boolean(handoff.sent || handoff.ok),
      tabId: gptTabId,
      jobTabId: sourceTabId,
      taskId,
      handoff,
    };

    if (options.notify) {
      notifyGptDispatchFinished(result);
    }

    return result;
  } finally {
    gptDispatchInFlight = false;
    clearInterval(keepalive);
  }
}

self.__qtsDispatchActiveApplicationTask = async ({ taskId, jobTabId }) => {
  const result = await dispatchCustomGptTask(taskId, null, jobTabId, {
    pollAndApply: false,
    focus: true,
  });
  if (!result?.handoff?.sent && !result?.handoff?.needsManualSend) {
    throw new Error(result?.handoff?.error || 'Could not send the application task to the assigned Custom GPT.');
  }
  return result;
};

async function injectDetectToast(tabId) {
  try {
    const [{ result: hasToast }] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => typeof window.__showQtsDetectToast === 'function',
    });
    if (!hasToast) {
      await chrome.scripting.executeScript({ target: { tabId }, files: [DETECT_TOAST_FILE] });
    }
    return true;
  } catch {
    return false;
  }
}

async function showPageDetectAlert(tabId, message, type, durationMs, options = {}) {
  const tab = await getTab(tabId);
  const tabUrl = tab?.url || tab?.pendingUrl || '';
  if (isChatGptHostUrl(tabUrl) && !options.allowOnGptTab) return;

  if (!(await injectDetectToast(tabId))) return;
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: (msg, toastType, hideMs, oncePerPage) => {
        window.__showQtsDetectToast?.(msg, toastType, hideMs, oncePerPage);
      },
      args: [message, type, durationMs ?? null, options.oncePerPage === true],
    });
  } catch {
    // non-fatal
  }
}

async function isAutoApplyArmed() {
  return Boolean(await self.__qtsAutoApplicationPipeline?.isExtensionOperational?.());
}

function disarmJobPageActivity() {
  lastAutoDetectKeyByTab.clear();
  lastAutoPipelineKeyByTab.clear();
  lastApplyMethodDetectKeyByTab.clear();
  autoPipelineInFlight.clear();
  detectGenerationByTab.clear();
  stopGptApprovalWatcher();
  stopGptPollAndApply();
}

async function autoDetectJob(
  tabId,
  url,
  { forcePipeline = false } = {}
) {
  if (!forcePipeline && !(await isAutoApplyArmed())) return;

  if (!isExtractablePageUrl(url) || isChatGptHostUrl(url)) return;
  // Reading a page's job while browsing is Get JD's kind of work: never on Site Setting blocked URLs.
  if (await isPageBlockedForManager(url) || !(await isPageDetectedAsJobForManager(tabId))) return;

  const generation = (detectGenerationByTab.get(tabId) || 0) + 1;
  detectGenerationByTab.set(tabId, generation);

  await new Promise((resolve) => setTimeout(resolve, AUTO_DETECT_DELAY_MS));

  if (detectGenerationByTab.get(tabId) !== generation) return;

  const tab = await getTab(tabId);
  if (!tab?.id || tab.url !== url) return;

  const result = await extractJobFromTab(tabId);
  if (detectGenerationByTab.get(tabId) !== generation) return;

  const pageUrl = result.tab?.url || url;
  const entry = await buildManagerDetectedJobEntry(tabId, pageUrl, result.data);
  if (result.error) {
    entry.valid = false;
    entry.data = null;
  }

  await setDetectedJobForTab(entry);
  await injectJobPanelWatch(tabId, pageUrl);
  prefetchTabContext(tabId).catch(() => {});
  detectApplyTemplateOnTab(tabId, pageUrl).catch(() => {});

  notifyCapturePopup(tabId);
  maybeStartAutoApplicationPipeline(tabId, pageUrl, entry, {
    force: Boolean(forcePipeline),
  }).catch(() => {});
}

async function startAutoApplyOnJobTab(tabId) {
  const tab = await getTab(tabId);
  if (!tab?.id || !tab.url) {
    throw new Error('Open a job page in your browser first.');
  }
  if (!isExtractablePageUrl(tab.url) || isChatGptHostUrl(tab.url)) {
    throw new Error('This tab is not a supported job page.');
  }
  if (!(await isPageDetectedAsJobForManager(tabId))) {
    throw new Error('This URL is not enabled as a job page for the signed-in Manager.');
  }

  const pipeline = self.__qtsAutoApplicationPipeline;
  if (!(await pipeline?.isExtensionOperational?.())) {
    throw new Error('Sign in, turn on auto-apply, and choose a default candidate first.');
  }

  lastAutoPipelineKeyByTab.delete(tabId);
  lastAutoDetectKeyByTab.delete(tabId);
  lastSourceTabId = tabId;
  await chrome.storage.local.set({ [JOB_SOURCE_TAB_STORAGE_KEY]: tabId });

  await closeCapturePanel(tabId);
  await restoreJobBrowserFocus(tabId);
  preloadCustomGptTab().catch(() => {});
  await showPageDetectAlert(tabId, 'QTS: Discovering job details and starting application…', 'info');
  await autoDetectJob(tabId, tab.url, { forcePipeline: true });
}

async function maybeStartAutoApplicationPipeline(tabId, url, detectedEntry, options = {}) {
  ensureAutoPipelineDeps();
  const pipeline = self.__qtsAutoApplicationPipeline;
  if (!pipeline?.runAutoApplicationPipeline) return;

  if (!(await pipeline.isAutoApplyEnabled())) return;
  const candidateId = await pipeline.resolveDefaultCandidateId();
  if (!candidateId) return;
  if (autoPipelineInFlight.has(tabId)) return;

  const normalizedUrl = pipeline.normalizePipelineUrl(url);
  const pipelineKey = `${tabId}:${normalizedUrl}`;
  const force = Boolean(options.force);
  if (!force && lastAutoPipelineKeyByTab.get(tabId) === pipelineKey) return;

  autoPipelineInFlight.add(tabId);
  preloadCustomGptTab().catch(() => {});
  try {
    if (!force) {
      await sleep(AUTO_PIPELINE_DELAY_MS);
    } else {
      await sleep(200);
    }
    const tab = await getTab(tabId);
    if (!tab?.id || pipeline.normalizePipelineUrl(tab.url) !== normalizedUrl) return;

    const result = await pipeline.runAutoApplicationPipeline(tabId, {
      candidateId,
      jobUrl: normalizedUrl,
      detectedJob: detectedEntry,
    });

    if (result?.ok || result?.reason === 'already_applied') {
      lastAutoPipelineKeyByTab.set(tabId, pipelineKey);
    }
  } catch (err) {
    const message = err?.message || String(err);
    if (!/no application fields|external apply|apply button/i.test(message)) {
      await showPageDetectAlert(tabId, `QTS auto-apply: ${message}`, 'warn');
    }
  } finally {
    autoPipelineInFlight.delete(tabId);
  }
}

function notifyCapturePopup(tabId) {
  chrome.runtime.sendMessage({ type: 'JOB_DETECTED_UPDATE', tabId }).catch(() => {});
}

function maybeDetectApplyMethodOnOpen(tabId, url) {
  (async () => {
    if (!(await isAutoApplyArmed())) return;
    if (!url) return;
    if (await isPageBlockedForManager(url) || !(await isPageDetectedAsJobForManager(tabId))) return;
    if (!isTemplateCandidateUrl(url)) return;
    const autoKey = `${tabId}:${url}`;
    if (lastApplyMethodDetectKeyByTab.get(tabId) === autoKey) {
      injectApplyModalWatch(tabId, url).catch(() => {});
      return;
    }
    lastApplyMethodDetectKeyByTab.set(tabId, autoKey);
    detectApplyTemplateOnTab(tabId, url)
      .then(() => injectApplyModalWatch(tabId, url))
      .catch(() => {});
  })().catch(() => {});
}

async function runDetectForActiveTab(tabId) {
  if (!(await isAutoApplyArmed())) return;
  const tab = await getTab(tabId);
  if (!tab?.id || !tab.url) return;
  if (!isExtractablePageUrl(tab.url) || isChatGptHostUrl(tab.url)) return;
  lastAutoDetectKeyByTab.delete(tabId);
  await autoDetectJob(tabId, tab.url).catch(() => {});
}

// Only the old account Auto Apply uses a captured job, and only its popup shows one (it cannot open in
// this release). A Manager never arms it, so a loaded page is not read, injected into or saved here.
function maybeTrackAutoOpen(tabId, url) {
  if (!isJobPageCandidateUrl(url)) return;
  (async () => {
    if (!(await isAutoApplyArmed())) return;
    if (await isWorkflowTab(tabId)) return;
    const autoKey = `${tabId}:${url}`;
    if (lastAutoDetectKeyByTab.get(tabId) === autoKey) return;
    lastAutoDetectKeyByTab.set(tabId, autoKey);
    maybePrewarmCustomGptOnJobPage(tabId, url);
    await autoDetectJob(tabId, url);
  })().catch((error) => {
    console.warn('[QTS_Startup] Could not inspect the loaded job page:', error);
  });
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'qts-gpt-handoff') return;

  port.onMessage.addListener((msg) => {
    if (msg?.type !== 'SEND_GPT_TASK') return;

    executeSendGptTask(msg)
      .then((result) => {
        const payload = { type: 'GPT_HANDOFF_RESULT', ...result };
        port.postMessage(payload);
        notifyGptDispatchFinished(result);
      })
      .catch((e) => {
        const payload = {
          type: 'GPT_HANDOFF_RESULT',
          ok: false,
          taskId: msg.taskId,
          error: e.message || 'Could not send PROCESS_TASK.',
          handoff: { ok: false, sent: false, error: e.message || 'Could not send PROCESS_TASK.' },
        };
        port.postMessage(payload);
        notifyGptDispatchFinished(payload);
      });
  });
});

const featureMessageGroups = {
  textHighlights: new Set([
    'GET_GLOBAL_TEXT_HIGHLIGHTS',
  ]),
  scanner: new Set([
    'DISCOVER_APPLICATION_FORM',
    'CAPTURE_APPLICATION_STEP',
    'SAVE_SCANNER_STEP_EVIDENCE',
    'GET_APPLY_TEMPLATE',
    'DETECT_APPLY_TEMPLATE',
    'SCAN_APPLICATION_FORM',
    'FILL_APPLICATION_FORM',
  ]),
  applicationAutomation: new Set([
    'ADVANCE_MANAGER_APPLICATION_STEP',
    'CHECK_APPLICATION_SUBMISSION_STATUS',
    'POLL_AND_APPLY_GPT_TASK',
    'APPLY_GPT_PACKAGE_TO_TAB',
    'SEND_GPT_TASK',
    'DISPATCH_GPT_TASK',
    'START_AUTO_APPLY_ON_TAB',
  ]),
};

function disabledFeatureForMessage(type) {
  for (const [feature, messageTypes] of Object.entries(featureMessageGroups)) {
    if (messageTypes.has(type) && !self.__qtsRuntimeConfig.isFeatureEnabled(feature)) {
      return feature;
    }
  }
  return null;
}

/**
 * Opens Windows Explorer at a folder under Downloads (a job's résumé folder), with the file this
 * Chrome downloaded there selected. { ok } or { ok: false, notHere } when this Chrome did not save it.
 */
// ---- The Bids page's 👁: a résumé PDF opened in Chrome (2026-11-30) ----
// Read through the Apply PDFs folder (QTS_Resume on this PC), so a résumé any Chrome on the PC saved opens
// here; shown by QTS's viewer page (settings/resume-viewer.html) in Chrome's own PDF viewer. Without that
// folder access, the résumé this Chrome downloaded opens as a file. The PDF waits for its tab for 60 s.
const resumePdfViews = new Map();
const isCoverLetterFile = (name) => /_Cover_Letter\.pdf$/i.test(String(name || ''));
function fileUrlOf(path) {
  const parts = String(path).replace(/\\/g, '/').split('/');
  return `file:///${parts.map((part, index) => (index === 0 && /^[a-z]:$/i.test(part) ? part : encodeURIComponent(part))).join('/')}`;
}
/**
 * QTS_Resume's full path on this PC (2026-11-30, the Manager: folder and file by their full path): the
 * typed path of Apply PDFs folder when saved, else where this Chrome's QTS downloads really are, else its
 * Downloads folder. null when nothing tells it.
 */
async function qtsResumeRoot() {
  const typed = await self.__qtsScannerDocumentStore.getSetting(self.__qtsApplyFileAccess.SETTING_KEY).catch(() => null);
  if (typeof typed?.value?.rootPath === 'string' && typed.value.rootPath) return typed.value.rootPath.replace(/\//g, '\\');
  const items = await chrome.downloads.search({ filenameRegex: '[\\\\/]QTS_Resume[\\\\/]', orderBy: ['-startTime'], limit: 50 }).catch(() => []);
  for (const item of items) {
    if (item.exists === false) continue;
    const match = String(item.filename || '').match(/^(.*?[\\/]QTS_Resume)(?=[\\/])/i);
    if (match) return match[1].replace(/\//g, '\\');
  }
  const [any] = await chrome.downloads.search({ filenameRegex: '[\\\\/]Downloads[\\\\/]', orderBy: ['-startTime'], limit: 1 }).catch(() => []);
  const downloads = String(any?.filename || '').replace(/\//g, '\\').match(/^(.*?\\Downloads)\\/i);
  return downloads ? `${downloads[1]}\\QTS_Resume` : null;
}
/** A résumé folder ("QTS_Resume/<Manager>/<Candidate>/<run>") as full paths: its folder and its résumé file. */
function resumeFullPaths(root, folder) {
  const rest = String(folder || '').replace(/\\/g, '/').replace(/^QTS_Resume\/?/i, '').replace(/\/+$/, '');
  const full = `${String(root).replace(/[\\/]+$/, '')}\\${rest.replace(/\//g, '\\')}`;
  const candidate = rest.split('/')[1] || '';
  return { folder: full, file: candidate ? `${full}\\${candidate}.pdf` : '' };
}
const underFolder = (fullFolder, filename) => !fullFolder
  || String(filename || '').replace(/\//g, '\\').toLowerCase().startsWith(`${fullFolder.toLowerCase()}\\`);

/**
 * A résumé folder's résumé PDF on this PC, whichever Chrome saved it (2026-11-30): through the chosen
 * QTS_Resume folder (Apply PDFs folder, step 1), else through the typed QTS_Resume path (file-address
 * access, step 2), the two ways a Chrome may be set up for work. The typed path cannot list a folder: the
 * résumé is the file named after the candidate's folder, as Generation names it (generation-artifacts.ts:
 * QTS_Resume/<Manager>/<Candidate>/<run>/<Candidate>.pdf). { name, bytes } | { missing?, error }.
 */
async function readFolderResume(folder) {
  const store = self.__qtsScannerDocumentStore;
  const chosen = await store.getSetting(self.__qtsApplyLocalPdfs.SETTING_KEY).catch(() => null);
  const found = chosen?.value ? await self.__qtsApplyLocalPdfs.readFolderPdf(chosen.value, folder).catch(() => null) : null;
  if (found?.bytes && !isCoverLetterFile(found.name)) return found;
  const typed = await store.getSetting(self.__qtsApplyFileAccess.SETTING_KEY).catch(() => null);
  if (typed?.value != null && await self.__qtsApplyFileAccess.permissionGranted().catch(() => false)) {
    const candidate = folder.split('/')[2] || '';
    try {
      const { filename, url } = self.__qtsApplyFileAccess.pdfLocation(typed.value, `${folder}/${candidate}.pdf`);
      const response = await fetch(url, { cache: 'no-store', redirect: 'error' });
      const bytes = response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
      if (bytes?.length && bytes[0] === 0x25 && bytes[1] === 0x50) return { name: filename, bytes };
    } catch { /* not there: said below */ }
    return { missing: true, error: 'This résumé is not on this PC.' };
  }
  return found || { error: 'Save the QTS_Resume folder in Apply PDFs folder first (QTS extension settings).' };
}

async function openResumePdf(folderPath, fromTab) {
  const folder = String(folderPath || '').replace(/\\/g, '/').replace(/\/+$/, '');
  if (!folder) return { ok: false, error: 'No folder was given.' };
  const near = fromTab ? { windowId: fromTab.windowId, index: fromTab.index + 1, openerTabId: fromTab.id } : {};
  // By its full path first (2026-11-30): the file itself opens in Chrome (its address is the full path),
  // when this Chrome may read file addresses and the file is there.
  const root = await qtsResumeRoot();
  const paths = root ? resumeFullPaths(root, folder) : null;
  if (paths?.file && await chrome.extension.isAllowedFileSchemeAccess().catch(() => false)) {
    const url = fileUrlOf(paths.file);
    if (await fetch(url, { cache: 'no-store' }).then((response) => response.ok, () => false)) {
      await chrome.tabs.create({ url, active: true, ...near });
      return { ok: true, path: paths.file };
    }
  }
  const found = await readFolderResume(folder);
  if (found?.bytes && !isCoverLetterFile(found.name)) {
    const token = crypto.randomUUID();
    resumePdfViews.set(token, { name: found.name, base64: self.__qtsApplyPdf.toBase64(found.bytes) });
    setTimeout(() => resumePdfViews.delete(token), 60 * 1000);
    await chrome.tabs.create({ url: chrome.runtime.getURL(`settings/resume-viewer.html?token=${token}`), active: true, ...near });
    return { ok: true };
  }
  // No folder access: the résumé this Chrome downloaded there, opened as a file (Chrome allows that only
  // when the extension may read file addresses; otherwise the reason is given).
  const pattern = folder.split('/').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\\\/]');
  const items = await chrome.downloads.search({ filenameRegex: `${pattern}[\\\\/][^\\\\/]+\\.pdf$`, orderBy: ['-startTime'] }).catch(() => []);
  const item = items.filter((entry) => entry.exists !== false && entry.state === 'complete' && !isCoverLetterFile(entry.filename))[0];
  if (item) {
    try {
      await chrome.tabs.create({ url: fileUrlOf(item.filename), active: true, ...near });
      return { ok: true };
    } catch {
      return { ok: false, error: 'Allow access to QTS_Resume in Apply PDFs folder (QTS extension settings), then click the eye again.' };
    }
  }
  return {
    ok: false,
    notHere: Boolean(found?.missing),
    error: found?.error || 'The résumé could not be read from QTS_Resume on this PC.',
  };
}

async function openDownloadedFolder(folderPath) {
  const folder = String(folderPath || '').replace(/\\/g, '/').replace(/\/+$/, '');
  if (!folder) return { ok: false, error: 'No folder was given.' };
  // Downloads keep the full Windows path; match the folder with either slash.
  const pattern = folder.split('/').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\\\/]');
  const found = await chrome.downloads.search({ filenameRegex: `${pattern}[\\\\/]`, orderBy: ['-startTime'] }).catch(() => []);
  // Only a file inside the folder's full path (2026-11-30): never a copy saved somewhere else.
  const root = await qtsResumeRoot();
  const fullFolder = root ? resumeFullPaths(root, folder).folder : '';
  const download = found.find((item) => item.exists !== false && item.state === 'complete' && underFolder(fullFolder, item.filename));
  if (download) {
    chrome.downloads.show(download.id);
    return { ok: true, path: fullFolder || undefined };
  }
  return openFolderFromSharedPdfs(folder, fullFolder);
}

/**
 * Any Chrome on this PC opens a résumé folder, also one another Chrome saved (Chrome shows only files
 * it downloaded itself): the résumé is read through the Apply PDFs folder and saved again onto the
 * very same file (identical bytes, "overwrite"), which this Chrome may then show in Explorer. The
 * next click finds it in this Chrome's downloads at once.
 */
async function openFolderFromSharedPdfs(folder, fullFolder = '') {
  // (The chosen folder, else the typed path, 2026-11-30: a Chrome set up either way opens it.)
  const found = await readFolderResume(folder);
  if (!found?.bytes) {
    return {
      ok: false,
      notHere: Boolean(found?.missing),
      error: found?.error || 'The résumé could not be read from QTS_Resume on this PC.',
    };
  }
  const downloadId = await chrome.downloads.download({
    url: `data:application/pdf;base64,${self.__qtsApplyPdf.toBase64(found.bytes)}`,
    filename: `${folder}/${found.name}`,
    conflictAction: 'overwrite',
    saveAs: false,
  }).catch(() => null);
  if (downloadId == null) return { ok: false, error: 'Chrome could not open the résumé folder.' };
  const done = await new Promise((resolve) => {
    const finish = (value) => { clearTimeout(timer); chrome.downloads.onChanged.removeListener(changed); resolve(value); };
    const changed = (delta) => {
      if (delta.id !== downloadId || !delta.state?.current) return;
      if (delta.state.current === 'complete') finish(true);
      if (delta.state.current === 'interrupted') finish(false);
    };
    const timer = setTimeout(() => finish(false), 15000);
    chrome.downloads.onChanged.addListener(changed);
    chrome.downloads.search({ id: downloadId }).then(([item]) => {
      if (item?.state === 'complete') finish(true);
      if (item?.state === 'interrupted') finish(false);
    }).catch(() => {});
  });
  if (!done) return { ok: false, error: 'Chrome could not open the résumé folder.' };
  // Saved onto the very same file only when this Chrome downloads into that same QTS_Resume (2026-11-30):
  // a copy that landed elsewhere (another download location) is taken back, never shown as the folder.
  const [saved] = await chrome.downloads.search({ id: downloadId }).catch(() => []);
  if (fullFolder && !underFolder(fullFolder, saved?.filename)) {
    await chrome.downloads.removeFile(downloadId).catch(() => {});
    await chrome.downloads.erase({ id: downloadId }).catch(() => {});
    return { ok: false, error: `This Chrome saves downloads outside ${fullFolder.replace(/\\QTS_Resume\\.*$/i, '')}: set Chrome's download location to that Downloads folder, or open it from the Chrome that made it.` };
  }
  chrome.downloads.show(downloadId);
  return { ok: true, path: fullFolder || undefined };
}

/**
 * Custom jobs are made in this Chrome only, first. Generation running: they join its run (the
 * server gives this Chrome's custom jobs first). Nothing running: Generation starts for them alone.
 * Apply running: they wait; the next look at the list starts them. { state, error? }.
 */
async function generateCustomJobs(jobIds) {
  if (!jobIds.length) return { state: 'none' };
  const stored = await chrome.storage.local.get([EXTENSION_STATUS_KEY, 'qtsWorkSelection']);
  const status = stored[EXTENSION_STATUS_KEY];
  if (status === 'apply') return { state: 'waiting' };
  if (status === 'generation') {
    const selection = stored.qtsWorkSelection;
    if (selection?.mode === 'generation' && Array.isArray(selection.jobIds)) {
      const ids = [...new Set([...selection.jobIds, ...jobIds])].slice(0, 200);
      // Another candidate's custom job too: the run then covers every candidate's chosen jobs.
      await chrome.storage.local.set({ qtsWorkSelection: { ...selection, candidateId: null, jobIds: ids } });
    }
    processQueuedGenerationJobs().catch(() => {});
    return { state: 'generating' };
  }
  if (!(await hasSavedResumeFolder())) return { state: 'folder', error: resumeFolderRequired('Generation').error };
  await chrome.storage.local.set({ qtsWorkSelection: { mode: 'generation', candidateId: null, jobIds: jobIds.slice(0, 200) } });
  await chrome.storage.local.remove([GENERATION_NOTICE_KEY, GENERATION_IDLE_NOTICE_KEY]);
  await chrome.storage.local.set({ [GENERATION_QUEUE_RUN_KEY]: { runId: crypto.randomUUID() } });
  await chrome.storage.local.set({ [EXTENSION_STATUS_KEY]: 'generation' });
  processQueuedGenerationJobs().catch((error) => console.error('[QTS Generation] Queue worker failed:', error));
  return { state: 'generating' };
}

/**
 * Custom › Easy Apply with the AI (2026-11-30): the normal Get JD flow on the pasted job (the
 * Jobs/Bids check, then the same AI check with the same saved prompt and rules), with only the
 * candidates whose LinkedIn is "Applying". The AI's matches are saved at once as Easy Apply jobs
 * pinned to this Chrome; their cards show and Generation makes them first. The tab stays open: the
 * Manager applies there by hand.
 */
async function matchEasyApplyJob(raw, sender) {
  const text = (value, max) => String(value || '').replace(/\r\n/g, '\n').trim().slice(0, max);
  const job = {
    title: text(raw.title, 500),
    company: text(raw.company, 500),
    description: text(raw.description, 100_000),
    url: text(raw.url, 2048),
    note: text(raw.note, 2000),
    // The Applying candidate chosen in the form ("" = every Applying candidate).
    candidateId: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(raw.candidateId || '')) ? String(raw.candidateId) : '',
  };
  if (job.description.length < 50) return { ok: false, error: 'Paste the job description (at least a few lines).' };
  let parsed = null;
  try { parsed = new URL(job.url); } catch { /* checked below */ }
  if (!parsed || !/^https?:$/.test(parsed.protocol)) return { ok: false, error: 'Paste the Easy Apply job address (https://…).' };
  // A LinkedIn job's plain address (no ?position=…&refId=…&trackingId=…), as Get JD saves it.
  const view = job.url.match(/^https?:\/\/(?:[a-z0-9-]+\.)*linkedin\.com\/jobs\/view\/([^/?#]+)/i);
  if (view) job.url = `https://www.linkedin.com/jobs/view/${view[1]}/`;
  await self.__qtsIdlePacing.noteActivity();
  // Jobs/Bids duplicate check (no AI), as Get JD: a job already in QTS is skipped.
  const precheck = await workerApiRequest('POST', '/api/extension/get-jd/check', {
    scope: 'global', job: { jobUrl: job.url, jobTitle: job.title, company: job.company },
  }, { timeoutMs: 20000 });
  if (precheck.success !== true || typeof precheck.skip !== 'boolean') {
    return { ok: false, error: precheck.message || 'QTS could not check Jobs and Bids. Try again; the AI was not called.' };
  }
  if (precheck.skip) return { ok: false, error: 'This job is already in QTS Jobs or Bids. Skipped.' };
  const result = await workerApiRequest('POST', '/api/extension/get-jd', {
    pageUrl: job.url,
    pageTitle: job.title || job.url,
    pageText: job.description,
    originalDescription: job.description,
    precheckToken: precheck.precheckToken,
    easyApply: true,
    customNote: job.note,
    ...(job.candidateId ? { candidateId: job.candidateId } : {}),
  });
  if (result.success !== true) {
    console.warn('[QTS Easy Apply] AI check failed:', result.diagnosticCode || `HTTP ${result._httpStatus || '?'}`);
    return { ok: false, error: result.message || 'The AI could not check this job. Try again.' };
  }
  const reason = String(result.classification?.job?.reason || '').trim();
  // The AI's verdict, in the words Get JD uses; nothing is saved for these.
  if (result.classification?.isJobPage !== true) {
    return { ok: false, error: result.message || (reason ? `Not a valid job: ${reason}` : 'The AI found no job in this text.') };
  }
  if (result.classification?.isRemote !== true) {
    return { ok: false, error: result.message || (reason ? `Not eligible: ${reason}` : 'The job does not pass the saved eligibility rules.') };
  }
  if (result.alreadyInQts || result.expiredApplication) {
    return { ok: false, error: result.message || 'This job is already in QTS Jobs or Bids. Skipped.' };
  }
  const profiles = Array.isArray(result.profiles) ? result.profiles : [];
  const savedIds = Array.isArray(result.autoSavedProfileIds) ? result.autoSavedProfileIds : [];
  const savedNames = profiles.filter((profile) => savedIds.includes(profile.id)).map((profile) => profile.name).filter(Boolean);
  const message = result.autoSaveFailureCount > 0
    ? result.message
    : savedNames.length
      ? `Saved for ${savedNames.join(', ')}: making the résumé${savedNames.length === 1 ? '' : 's'} now.`
      : profiles.some((profile) => profile.state && profile.state !== 'available' && profile.state !== 'works_here')
        ? (job.candidateId ? `${profiles[0]?.name || 'This candidate'} already has this job. Nothing new was saved.`
          : 'Every matching Applying candidate already has this job. Nothing new was saved.')
        : job.candidateId
          ? (profiles[0]?.state === 'works_here' ? `${profiles[0].name} has worked at this company. Nothing was saved.`
            : `${profiles[0]?.name || 'This candidate'} does not match this job.`)
          : 'No Applying candidate matches this job.';
  // The cards (this job's new ones too), and Generation started for them in this Chrome.
  const listed = await handleCustomJob({ op: 'list' }, sender);
  return {
    ...listed,
    ok: listed.ok === true,
    saved: savedNames.length,
    message,
    ...(listed.ok === true ? {} : { error: listed.error }),
  };
}

/**
 * Each ready custom job's PDFs as full Windows paths (résumé, cover letter, their folder), for the
 * form's "Ready to apply" list: read from Chrome's own downloads (fullDownloadsPath, apply-runner.js),
 * one look per folder; "Downloads\…" when this Chrome saved nothing there.
 */
async function withFullPdfPaths(jobs) {
  const folders = new Map();
  const folderPath = (folder) => {
    if (!folders.has(folder)) folders.set(folder, fullDownloadsPath(folder).catch(() => `Downloads\\${folder}`));
    return folders.get(folder);
  };
  const fullPath = async (relative) => {
    const file = String(relative || '').replace(/\//g, '\\').trim();
    const slash = file.lastIndexOf('\\');
    if (!file || slash < 0) return '';
    return `${await folderPath(file.slice(0, slash))}\\${file.slice(slash + 1)}`;
  };
  return Promise.all(jobs.map(async (job) => {
    if (!job?.ready || !job.resumeLocalPath) return job;
    const resumePath = await fullPath(job.resumeLocalPath);
    return {
      ...job,
      resumePath,
      resumeFolderPath: resumePath ? resumePath.slice(0, resumePath.lastIndexOf('\\')) : '',
      coverLetterPath: await fullPath(job.coverLetterLocalPath),
    };
  }));
}

async function handleCustomJob(msg, sender = null) {
  const op = String(msg.op || '');
  // Easy Apply's form: "gemini" → the AI picks the Applying candidates; else the Manager picks one.
  if (op === 'mode') return { ok: true, mode: await readGetJdModeCached() };
  if (op === 'match') return matchEasyApplyJob(msg.job || {}, sender);
  // Easy Apply: the job shown on this page (LinkedIn's split view included), read the way Get JD
  // reads it, from the page itself: no AI and no server call. Nothing is saved until Generate résumé.
  if (op === 'read_page') {
    const tabId = sender?.tab?.id;
    if (tabId == null) return { ok: false, error: 'Open the job page first.' };
    const result = await extractJobFromTab(tabId);
    const data = result?.data || {};
    const text = (value, max) => String(value || '').replace(/\r\n/g, '\n').trim().slice(0, max);
    const job = {
      title: text(data.title, 500),
      company: text(data.company, 500),
      description: text(data.description, 100_000),
      url: text(data.url || result?.url, 2048),
    };
    // A LinkedIn job's plain address (no ?position=…&refId=…&trackingId=…), as Get JD saves it.
    const view = job.url.match(/^https?:\/\/(?:[a-z0-9-]+\.)*linkedin\.com\/jobs\/view\/([^/?#]+)/i);
    if (view) job.url = `https://www.linkedin.com/jobs/view/${view[1]}/`;
    if (!job.description && !job.title) {
      return { ok: false, error: result?.error || 'QTS could not read a job on this page. Paste the job description instead.' };
    }
    return { ok: true, job };
  }
  const send = (body) => workerApiRequest('POST', '/api/extension/custom', body);
  // (2026-12-10) The extension's Easy Apply and djinni page: the site's list, with each résumé folder's full path.
  if (op === 'hand_list') {
    let result = await send({ action: 'hand_list' });
    // A server without hand_list yet: the Custom list (every pasted Easy Apply / djinni job of this
    // Manager, newest 50), in the same shape. (No Generation is started from here.)
    if (!result?.success && /unknown custom action/i.test(result?.message || '')) {
      const old = await send({ action: 'list' });
      if (old?.success) {
        const djinni = /djinni\.co/i;
        result = { success: true, jobs: (Array.isArray(old.jobs) ? old.jobs : []).filter((job) => job.kind === 'easy_apply' || job.kind === 'djinni').map((job) => ({
          id: job.id, candidateId: job.candidateId, candidate: job.candidate, title: job.title, company: job.company,
          url: job.url || '', note: job.note || '', source: djinni.test(job.url || '') || job.kind === 'djinni' ? 'djinni' : 'linkedin',
          pasted: job.kind === 'easy_apply',
          state: job.ready ? 'ready' : job.generationStatus === 'failed' ? 'failed' : job.makingIn ? 'making' : 'waiting',
          error: job.generationStatus === 'failed' ? job.generationError || '' : '', makingIn: job.makingIn || '',
          resumeFolder: job.resumeFolder || '', coverLetter: job.ready ? job.coverLetterText || '' : '', createdAt: job.createdAt,
        })) };
      } else result = old;
    }
    if (!result?.success) return { ok: false, error: result?.message || 'QTS could not reach the server. Try again.', signedOut: result?._httpStatus === 401 };
    const rows = Array.isArray(result.jobs) ? result.jobs : [];
    const jobs = await Promise.all(rows.map(async (job) => ({ ...job, resumeFolderPath: job.resumeFolder ? await fullDownloadsPath(job.resumeFolder).catch(() => '') : '' })));
    return { ok: true, jobs };
  }
  // The cards' timed refresh asks nothing while the Manager is away from the PC (2026-11-28): the
  // cards stay as they are and look again on the next refresh after they are back.
  if (op === 'list' && msg.timed === true && await self.__qtsIdlePacing.isAway()) return { ok: false, skipped: true };
  let result;
  // (The pinned Easy Apply panel names its candidate: their Easy Apply and djinni jobs, 2026-12-01.)
  const forCandidate = typeof msg.candidateId === 'string' && msg.candidateId ? { candidateId: msg.candidateId } : {};
  if (op === 'list') result = await send({ action: 'list', ...forCandidate });
  else if (op === 'create') result = await send({ action: 'create', job: msg.job });
  else if (op === 'submitted' || op === 'remove') result = await send({ action: op, jobId: msg.jobId, ...forCandidate });
  else return { ok: false, error: 'Unknown Custom action.' };
  if (!result?.success) return { ok: false, error: result?.message || 'QTS could not reach the server. Try again.' };
  let notice = '';
  // Give back: its résumé PDFs leave this PC too (resume-folder.js deleteFiles).
  if (op === 'remove' && result.resumeFiles?.length) {
    const deleted = await self.__qtsResumeFolder.deleteFiles(result.resumeFiles).catch(() => null);
    if (!deleted?.ok) notice = `The job is removed; its résumé PDFs stay on this PC (${deleted?.error || 'they could not be deleted'}).`;
  }
  const jobs = await withFullPdfPaths(Array.isArray(result.jobs) ? result.jobs : []);
  // Jobs still without a résumé (new, or waiting for Apply to end) are made now when they can be.
  // A failed one is left to the server's own retries (10 min, 30 min, …): starting a run for it on
  // every 8-second look would only start and stop Generation again and again. A new job always counts.
  // Every Chrome shows every custom job, but only the Chrome it was pasted in starts Generation for
  // it here; any Chrome already running Generation takes custom jobs first anyway (server order).
  const waiting = jobs
    .filter((job) => job.here !== false && !job.ready && job.generationStatus !== 'processing' && !job.makingIn
      && (job.generationStatus !== 'failed' || (op === 'create' && job.id === result.jobId)))
    .map((job) => job.id);
  const started = (op === 'create' || op === 'list') ? await generateCustomJobs(waiting) : { state: 'none' };
  if (started.error) notice = started.error;
  return { ok: true, jobs, generation: started.state, ...(notice ? { notice } : {}) };
}

/** Whether a page belongs to the QTS site this extension signs in to. */
// (2026-12-25, the Manager) The local copy of QTS on this PC (npm run dev, port 1027) is the QTS site too,
// so its pages open résumés from the Apply PDFs folder, whichever server is saved (qts-site-bridge.js).
const LOCAL_QTS_ORIGINS = ['http://localhost:1027', 'http://127.0.0.1:1027'];
async function isQtsSite(pageUrl) {
  const server = await self.__qtsRuntimeConfig.getServerUrl();
  try {
    const origin = new URL(pageUrl || '').origin;
    return origin === new URL(server).origin || LOCAL_QTS_ORIGINS.includes(origin);
  } catch {
    return false;
  }
}

// Generation saves the résumé PDFs in QTS_Resume (in Chrome's download location) and Apply reads them
// back from there, so none of Generation, Apply or Auto Apply starts without that folder. Not saved
// yet: QTS finds it by itself (resume-folder.js, 2026-12-19), so no Manager has to choose it. Only when
// that fails (Chrome asks where to save each file) does the launcher open Apply PDFs folder, with why.
// A folder chosen the older way moves to the found path too (no "Allow again" after restarts); when
// finding fails, it still works as before.
let resumeFolderProblem = '';
async function hasSavedResumeFolder() {
  const store = self.__qtsScannerDocumentStore;
  const [typedPath, chosenFolder] = await Promise.all([
    store.getSetting(self.__qtsApplyFileAccess.SETTING_KEY),
    store.getSetting(self.__qtsApplyLocalPdfs.SETTING_KEY),
  ]);
  if (typedPath?.value != null) return true;
  try {
    await self.__qtsResumeFolder.find();
    resumeFolderProblem = '';
    return true;
  } catch (error) {
    resumeFolderProblem = error?.message || 'QTS could not find the QTS_Resume folder.';
    return Boolean(chosenFolder?.value);
  }
}

function resumeFolderRequired(work) {
  return {
    ok: false,
    resumeFolderRequired: true,
    error: `${resumeFolderProblem || 'QTS could not find the QTS_Resume folder.'} (${work} needs it: Generation saves the résumés there and Apply reads them from it.)`,
  };
}

function checkedWorkSelection(selection) {
  if (selection === undefined) return null;
  const validId = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
  // candidateId null: checked jobs of every candidate (no candidate chosen in the panel).
  if (!selection || (selection.candidateId != null && !validId(selection.candidateId)) || !Array.isArray(selection.jobIds)
    || !selection.jobIds.length || selection.jobIds.length > 200 || !selection.jobIds.every(validId)
    || new Set(selection.jobIds).size !== selection.jobIds.length) throw new Error('Select an account and between 1 and 200 jobs.');
  return { candidateId: selection.candidateId ?? null, jobIds: selection.jobIds };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'QTS_OPEN_GET_JD_RESULT') {
    openGetJdHistoryResult(msg.operationId, sender).then(sendResponse, (error) => sendResponse({ ok: false, error: error.message || 'Could not open this job page.' }));
    return true;
  }
  const disabledFeature = disabledFeatureForMessage(msg?.type);
  if (disabledFeature) {
    sendResponse({
      ok: false,
      success: false,
      disabled: true,
      error: `${disabledFeature} is not enabled in this QTS release.`,
    });
    return false;
  }
  if (msg.type === 'QTS_DOWNLOAD_APPLICATION_FILES') {
    (async () => {
      const serverUrl = await self.__qtsRuntimeConfig.getServerUrl();
      let trustedOrigin = '';
      let senderOrigin = '';
      try {
        const trustedUrl = new URL(serverUrl);
        const senderUrl = new URL(sender.tab?.url || '');
        trustedOrigin = trustedUrl.origin;
        senderOrigin = senderUrl.origin;
        const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
        if (
          loopbackHosts.has(trustedUrl.hostname)
          && loopbackHosts.has(senderUrl.hostname)
          && trustedUrl.protocol === senderUrl.protocol
          && trustedUrl.port === senderUrl.port
        ) {
          senderOrigin = trustedOrigin;
        }
      } catch {
        // Invalid origins are rejected below.
      }
      if (!trustedOrigin || senderOrigin !== trustedOrigin) {
        sendResponse({ ok: false, error: 'Downloads can only be started from the QTS server.' });
        return;
      }
      const files = validateApplicationDownloadFiles(msg.files);
      const downloadIds = [];
      for (const file of files) {
        downloadIds.push(await startApplicationFileDownload(file));
      }
      sendResponse({ ok: true, downloadIds });
    })().catch((error) => sendResponse({
      ok: false,
      error: error instanceof Error ? error.message : 'Could not start the application downloads.',
    }));
    return true;
  }
  if (msg.type === 'GET_QTS_RUNTIME_CONFIG') {
    self.__qtsRuntimeConfig.getServerUrl()
      .then((serverUrl) => sendResponse({
        ok: true,
        serverUrl,
        features: self.__qtsRuntimeConfig.features,
      }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (msg.type === 'QTS_ENSURE_GET_JD_PANEL') {
    const tabId = sender.tab?.id;
    if (tabId == null || sender.frameId !== 0) {
      sendResponse({ ok: false, error: 'The QTS panel can only load on a web page.' });
      return false;
    }
    isWorkflowTab(tabId, sender.tab)
      .then((owned) => {
        if (owned) throw new Error('This tab belongs to Generation or Apply.');
        return ensureGetJdPanel(tabId);
      })
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : 'The QTS panel could not load on this page.',
      }));
    return true;
  }

  // The launcher's Get JD countdown ran out: close the tab if it is still the finished page.
  if (msg.type === 'QTS_GET_JD_CLOSE_TAB') {
    const tabId = sender.tab?.id;
    if (tabId == null || sender.frameId !== 0) {
      sendResponse({ ok: false });
      return false;
    }
    (async () => {
      if (!(await isGetJdAutoCloseOn()) || !(await canAutoCloseGetJdTab(tabId, String(msg.pageUrl || '')))) {
        return { ok: false };
      }
      await chrome.tabs.remove(tabId);
      getJdFinishedPageByTab.delete(tabId);
      return { ok: true };
    })()
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (msg.type === 'QTS_GET_JD_KEEP_OPEN') {
    if (sender.tab?.id == null || sender.frameId !== 0) return false;
    const tabId = sender.tab.id;
    (async () => {
      await cancelGetJdClose(tabId);
      // A checked job's panel shows the countdown from its result: clear it so the panel stops too.
      const result = await readGetJdResultForTab(tabId);
      if (result?.fromDraft === true && result.closesAt) {
        const { closesAt: _closesAt, ...kept } = result;
        await saveGetJdResult(tabId, { ...kept, keptOpen: true });
      }
    })().then(() => sendResponse({ ok: true })).catch(() => sendResponse({ ok: false }));
    return true;
  }

  // Try again re-runs the job-page check; Send anyway (force) skips it and reads the page as it is.
  if (msg.type === 'QTS_GET_JD_RETRY') {
    const tabId = sender.tab?.id;
    if (tabId == null || sender.frameId !== 0) {
      sendResponse({ ok: false, error: 'Get JD can run only on a web page.' });
      return false;
    }
    (async () => {
      if (!(await isGetJdActive())) return { ok: false, error: 'Start Get JD first.' };
      const tab = await getTab(tabId);
      if (!tab?.url) return { ok: false, error: 'This page is no longer open.' };
      processGetJdPage(tabId, tab.url, `manual:${Date.now()}`, { force: msg.force === true }).catch((error) => {
        console.error('[QTS Get JD] Could not run Get JD again:', error);
      });
      return { ok: true };
    })()
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, error: 'Could not run Get JD again.' }));
    return true;
  }

  if (msg.type === 'QTS_SET_GET_JD_AUTO_CLOSE') {
    chrome.storage.local.set({ [GET_JD_AUTO_CLOSE_KEY]: msg.enabled === true })
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  // The Bids page asks to open a résumé folder: Windows Explorer opens on the résumé this Chrome
  // downloaded there. Only the QTS site may ask; a folder saved by another Chrome is reported missing.
  if (msg.type === 'QTS_IS_QTS_SITE') {
    isQtsSite(sender.url).then((qtsSite) => sendResponse({ qtsSite }), () => sendResponse({ qtsSite: false }));
    return true;
  }
  // (2026-12-03, the Manager) The panel's ⤢ opens the QTS site's Easy Apply page in a new tab, beside the
  // current one, with the panel's candidate. Only this page, from this extension's own page scripts.
  if (msg.type === 'QTS_OPEN_EASY_APPLY_PAGE') {
    (async () => {
      if (sender.id !== chrome.runtime.id || sender.frameId !== 0) {
        sendResponse({ ok: false, error: 'Open the list from the QTS panel.' });
        return;
      }
      const candidate = typeof msg.candidateId === 'string' && /^[0-9a-f-]{36}$/i.test(msg.candidateId) ? msg.candidateId : '';
      // (2026-12-10, the Manager) The extension's own page with the same list and look: no site sign-in needed.
      const url = `${chrome.runtime.getURL('settings/easy-apply.html')}${candidate ? `?candidate=${encodeURIComponent(candidate)}` : ''}`;
      const opener = sender.tab;
      await chrome.tabs.create({ url, active: true, ...(opener?.index >= 0 ? { index: opener.index + 1, windowId: opener.windowId } : {}) });
      sendResponse({ ok: true });
    })().catch((error) => sendResponse({ ok: false, error: error instanceof Error ? error.message : 'The list could not be opened.' }));
    return true;
  }
  if (msg.type === 'QTS_OPEN_RESUME_FOLDER') {
    (async () => {
      if (!(await isQtsSite(sender.url))) {
        sendResponse({ ok: false, error: 'Only the QTS site can open résumé folders.' });
        return;
      }
      sendResponse(await openDownloadedFolder(msg.folder));
    })().catch((error) => sendResponse({ ok: false, error: error instanceof Error ? error.message : 'The folder could not be opened.' }));
    return true;
  }
  // The Bids page's 👁 (2026-11-30): the folder's résumé PDF in a new Chrome tab, whichever Chrome on this
  // PC saved it. Only the QTS site may ask; only QTS's own viewer page takes the PDF it was opened for.
  if (msg.type === 'QTS_OPEN_RESUME_PDF') {
    (async () => {
      // (2026-12-10: also the extension's own Easy Apply page.)
      const ownPage = sender.id === chrome.runtime.id && String(sender.url || '').startsWith(chrome.runtime.getURL('settings/easy-apply.html'));
      if (!ownPage && !(await isQtsSite(sender.url))) {
        sendResponse({ ok: false, error: 'Only the QTS site can open résumés.' });
        return;
      }
      sendResponse(await openResumePdf(msg.folder, sender.tab || null));
    })().catch((error) => sendResponse({ ok: false, error: error instanceof Error ? error.message : 'The résumé could not be opened.' }));
    return true;
  }
  // The Bids page's full paths (2026-11-30): QTS_Resume's full path on this PC, for its folders and files.
  if (msg.type === 'QTS_RESUME_ROOT') {
    (async () => {
      if (!(await isQtsSite(sender.url))) {
        sendResponse({ ok: false, error: 'Only the QTS site can ask.' });
        return;
      }
      const root = await qtsResumeRoot();
      sendResponse(root ? { ok: true, root } : { ok: false, error: 'QTS_Resume is not known on this PC yet.' });
    })().catch(() => sendResponse({ ok: false, error: 'QTS_Resume could not be found.' }));
    return true;
  }
  if (msg.type === 'QTS_TAKE_RESUME_PDF') {
    if (!String(sender.url || '').startsWith(chrome.runtime.getURL('settings/resume-viewer.html'))) return false;
    const kept = resumePdfViews.get(String(msg.token || ''));
    resumePdfViews.delete(String(msg.token || ''));
    sendResponse(kept ? { ok: true, name: kept.name, base64: kept.base64 } : { ok: false, error: 'This résumé view has expired. Click the eye on the Bids page again.' });
    return false;
  }
  // Jobs page Remove / Delete selected: the removed jobs' résumé PDFs are deleted from this PC
  // through resume-folder.js deleteFiles (the files this Chrome saved, or a chosen folder with access).
  if (msg.type === 'QTS_DELETE_RESUME_FILES') {
    (async () => {
      if (!(await isQtsSite(sender.url))) {
        sendResponse({ ok: false, error: 'Only the QTS site can delete résumé files.' });
        return;
      }
      const files = Array.isArray(msg.files)
        ? msg.files.filter((file) => typeof file === 'string' && file.length <= 500).slice(0, 400)
        : [];
      if (!files.length) {
        sendResponse({ ok: true, deleted: 0, missing: 0 });
        return;
      }
      sendResponse(await self.__qtsResumeFolder.deleteFiles(files));
    })().catch((error) => sendResponse({ ok: false, error: error instanceof Error ? error.message : 'The résumé files could not be deleted.' }));
    return true;
  }
  // The Resume page's Download: both PDFs printed here as Generation prints them (shared/chrome-pdf.js),
  // in a hidden tab of the page's window. { ok: false } sends the page to QTS's server to print; an
  // invalid request is refused with its reason and nothing is printed (shared/resume-print-requests.js).
  if (msg.type === 'QTS_PRINT_DOCUMENTS') {
    (async () => {
      if (!(await isQtsSite(sender.url))) {
        sendResponse({ ok: false, error: 'Only the QTS site can print documents here.' });
        return;
      }
      const { key, error } = self.__qtsResumePrints.checkPrintJob(msg.job);
      if (error) {
        sendResponse({ ok: false, invalid: true, error });
        return;
      }
      const serverUrl = await self.__qtsRuntimeConfig.getServerUrl();
      // The same request made again while it prints (a second click, another tab) shares that print.
      const printed = await self.__qtsResumePrints.printOnce(key, () => self.__qtsChromePdf.printDocuments(msg.job, {
        serverUrl,
        windowId: sender.tab?.windowId,
      }));
      sendResponse(printed ? { ok: true, resume: printed.resume, coverLetter: printed['cover-letter'] } : { ok: false });
    })().catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (msg.type === 'QTS_CLOSE_SIGN_IN_FRAME') {
    if (sender.url === chrome.runtime.getURL('signin/signin.html') && sender.tab?.id != null) {
      chrome.tabs.sendMessage(sender.tab.id, { type: 'QTS_HIDE_SIGN_IN_FRAME' }, { frameId: 0 })
        .catch(() => {});
    }
    return false;
  }

  if (msg.type === 'QTS_WORK_ITEMS') {
    (async () => {
      if (!['generation', 'apply', 'auto_apply', 'all'].includes(msg.mode)) throw new Error('Invalid work mode.');
      const params = new URLSearchParams({ mode: msg.mode });
      if (msg.candidateId !== undefined) params.set('candidateId', String(msg.candidateId));
      // Every candidate's ready jobs (no candidate chosen in the panel).
      else if (msg.allCandidates === true && msg.mode !== 'all') params.set('candidates', 'all');
      const result = await workerApiRequest('GET', '/api/extension/work-items?' + params, null, {
        timeoutMs: WORK_ITEMS_REQUEST_TIMEOUT_MS,
      });
      sendResponse(result.success === true ? { ...result, ok: true } : { ok: false, error: result.message || 'Could not load accounts or jobs.' });
    })().catch(error => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  // The launcher's Custom: a pasted JD saved as a job pinned to this Chrome, made here first; then
  // Submitted (the bid) or Give back (the job and its PDFs on this PC removed).
  if (msg.type === 'QTS_CUSTOM') {
    if (sender.id !== chrome.runtime.id || sender.tab?.id == null) {
      sendResponse({ ok: false, error: 'Custom works from the QTS panel on a web page.' });
      return false;
    }
    handleCustomJob(msg, sender).then(sendResponse, (error) => sendResponse({ ok: false, error: error instanceof Error ? error.message : 'Custom failed.' }));
    return true;
  }
  if (msg.type === 'QTS_PAGE_ACTION') {
    (async () => {
      const action = String(msg.action || '');
      const tabId = sender.tab?.id;
      if (action === 'sign_in') {
        if (tabId == null) {
          sendResponse({ ok: false, error: 'Sign in must be opened from a web page.' });
          return;
        }
        // Credentials are accepted only from the extension-origin sign-in frame, not page content scripts.
        if (sender.url !== chrome.runtime.getURL('signin/signin.html')) {
          sendResponse({ ok: false, error: 'Use the QTS Sign In form to sign in.' });
          return;
        }
        const loginName = typeof msg.loginName === 'string' ? msg.loginName.trim() : '';
        const password = typeof msg.password === 'string' ? msg.password : '';
        if (!loginName || !password) {
          sendResponse({ ok: false, error: 'User Name and Password are required.' });
          return;
        }
        let serverUrl;
        try {
          const environment = msg.serverEnvironment || await self.__qtsRuntimeConfig.getServerEnvironment();
          serverUrl = self.__qtsRuntimeConfig.getServerUrlForEnvironment(environment);
        } catch (error) {
          sendResponse({ ok: false, error: error.message || 'Choose Hosting or Local before signing in.' });
          return;
        }
        await chrome.storage.local.set({
          [self.__qtsRuntimeConfig.SERVER_URL_STORAGE_KEY]: serverUrl,
        });
        await self.__qtsAccountAuth?.clearAuth?.();
        await chrome.storage.local.remove('qtsServerConfigError');
        let response;
        try {
          response = await fetch(`${serverUrl}/api/extension/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ loginName, password }),
            signal: AbortSignal.timeout(20000),
          });
        } catch {
          sendResponse({ ok: false, error: 'Cannot connect to QTS. Check your connection and try again.' });
          return;
        }
        let result;
        try {
          result = await response.json();
        } catch {
          sendResponse({ ok: false, error: `QTS returned an invalid response (${response.status}).` });
          return;
        }
        if (!response.ok || result.success !== true || !result.token) {
          sendResponse({ ok: false, error: result.message || 'Sign in failed.' });
          return;
        }
        const sessionUser = {
          id: result.id,
          username: result.username,
          role: result.role,
          name: result.name || result.username,
        };
        await self.__qtsAccountAuth.storeAuth(result.token, sessionUser, result.expiresAt);
        // (2026-12-11) The Manager's own QTS address: used from now on, or no sign-in at all.
        const assigned = await applyAssignedServer(result.serverUrl).catch(() => ({ ok: false, error: 'Configuration Error: the QTS address assigned to you could not be checked.' }));
        if (!assigned.ok) {
          await self.__qtsAccountAuth?.clearAuth?.();
          await chrome.storage.local.set({ [self.__qtsRuntimeConfig.SERVER_URL_STORAGE_KEY]: serverUrl });
          sendResponse({ ok: false, error: assigned.error });
          return;
        }
        await Promise.allSettled([
          refreshManagerJobDetectionUrlRules(),
          getManagerExtensionFeatures(true),
        ]);
        sendResponse({ ok: true, signedIn: true });
        return;
      }
      if (action === 'sign_out') {
        const activeGeneration = await chrome.storage.local.get(GENERATION_LANE_JOB_KEYS);
        for (const activeJobId of generationLaneJobIds(activeGeneration)) {
          // Return each running job to the queue while the token can still authorize the request.
          const released = await workerApiRequest(
            'POST',
            '/api/extension/generation/release',
            { jobId: activeJobId },
          );
          if (!released.success) {
            console.warn('[QTS Generation] Could not release the running job before sign-out:', released.message);
          }
        }
        await self.__qtsAccountAuth?.clearAuth?.();
        await chrome.storage.local.set({ [EXTENSION_STATUS_KEY]: null, [GET_JD_ON_KEY]: false });
        getJdInFlightTabs.clear();
        getJdLastPageByTab.clear();
        for (const [runningTabId, token] of generationCancellationByTab) {
          generationCancellationByTab.set(runningTabId, token + 1);
        }
        sendResponse({ ok: true, message: 'Signed out.' });
        return;
      }
      if (action === 'apply_pdf_folder') {
        // Every Manager saves the QTS_Resume folder: Generation needs it too, not only Apply.
        const access = await getManagerExtensionFeatures(true);
        if (access.success !== true) {
          sendResponse({ ok: false, error: access.message || 'Sign in as a Manager to choose the QTS_Resume folder.' });
          return;
        }
        const chooser = await chrome.windows.create({
          url: chrome.runtime.getURL('settings/apply-pdf-folder-panel.html'),
          type: 'popup',
          width: 440,
          height: 330,
          focused: true,
        });
        sendResponse({ ok: true, windowId: chooser.id });
        return;
      }
      // Get JD's switch is separate from the work slot, so it has its own Cancel.
      if (action === 'cancel_get_jd') {
        sendResponse(await turnGetJdOff(tabId));
        return;
      }
      if (action === 'cancel_status') {
        const stored = await chrome.storage.local.get([EXTENSION_STATUS_KEY, self.__qtsAutoApply.KIND_KEY]);
        const cancelledStatus = stored[EXTENSION_STATUS_KEY];
        const cancelledAuto = cancelledStatus === 'apply' && stored[self.__qtsAutoApply.KIND_KEY] === 'auto';
        const expectedActionMatches = msg.expectedAction === 'generation'
          ? cancelledStatus === 'generation'
          : msg.expectedAction === 'auto_apply'
            ? cancelledAuto
            : msg.expectedAction === 'apply'
              ? cancelledStatus === 'apply' && !cancelledAuto
              : false;
        if (msg.expectedAction && !expectedActionMatches) {
          sendResponse({ ok: false, error: 'That mode is no longer running. The current mode was left unchanged.' });
          return;
        }
        let serverCancelError = '';
        if (cancelledStatus === 'generation') {
          // Save intent before any request: closing Chrome mid-Cancel must not restart Generation.
          await chrome.storage.local.set({ [GENERATION_PENDING_CANCEL_KEY]: true, [EXTENSION_STATUS_KEY]: 'cancel' });
        }
        // (Apply and Auto Apply keep the chosen candidate and jobs, as Auto Apply always did.)
        await stopWorkSlotLocally(cancelledStatus !== 'apply');
        if (cancelledStatus === 'generation') {
          const cancellation = await flushGenerationCancellation();
          if (!cancellation.success) {
            serverCancelError = cancellation.message || 'Could not reach QTS.';
          }
        }
        const cancelledLabel = cancelledStatus === 'generation'
            ? 'Generation'
            : cancelledStatus === 'apply'
              ? cancelledAuto ? 'Auto Apply' : 'Apply'
              : 'Current action';
        sendResponse({
          ok: true,
          status: 'cancel',
          cancelledStatus,
          warning: Boolean(serverCancelError),
          message: serverCancelError
            ? `${cancelledLabel} stopped in this browser. QTS was not updated yet: ${serverCancelError}`
            : `${cancelledLabel} cancelled.`,
        });
        return;
      }
      if (['apply', 'auto_apply', 'generation'].includes(action)
        && (await chrome.storage.local.get(EXTENSION_STATUS_KEY))[EXTENSION_STATUS_KEY] === 'cancel') {
        sendResponse({ ok: false, error: 'The previous run is still stopping. Choose your next account and try again when it finishes.' });
        return;
      }
      if (action === 'apply') {
        const token = await self.__qtsAccountAuth?.getWorkerAuthToken?.();
        if (!token) {
          sendResponse({ ok: false, authRequired: true, error: 'Sign in before starting Apply.' });
          return;
        }
        const currentStatus = await chrome.storage.local.get(EXTENSION_STATUS_KEY);
        if (currentStatus[EXTENSION_STATUS_KEY] === 'apply') {
          if (await self.__qtsAutoApply.isOn()) {
            sendResponse({ ok: false, error: 'Auto Apply is running in this Chrome. Stop it first, or run Apply in another Chrome.' });
            return;
          }
          // A Chrome that restarted with Apply on keeps "Apply" saved but its job loop is not running
          // yet: a click starts it again (open job pages are taken up first) instead of doing nothing.
          const restart = !self.__qtsApplyRunner.isQueueRunning();
          if (restart && !(await hasSavedResumeFolder())) {
            sendResponse(resumeFolderRequired('Apply'));
            return;
          }
          sendResponse({ ok: true, status: 'apply', message: restart ? 'Apply started again: looking for the next ready job.' : 'Apply is already running.' });
          if (restart) {
            self.__qtsApplyRunner.processApplyQueue().catch((error) => {
              console.error('[QTS Apply] Queue worker failed:', error);
            });
          }
          return;
        }
        if (currentStatus[EXTENSION_STATUS_KEY] === 'generation') {
          sendResponse({ ok: false, error: 'Generation is running in this Chrome. Stop it first, or run Apply in another Chrome.' });
          return;
        }
        const features = await workerApiRequest('GET', '/api/extension/features/me');
        if (features.success !== true || features.features?.canUseApply !== true) {
          sendResponse({ ok: false, error: features.message || 'Apply is not turned on for your account. Ask your Super Admin.' });
          return;
        }
        if (!(await hasSavedResumeFolder())) {
          sendResponse(resumeFolderRequired('Apply'));
          return;
        }
        // The panel's candidate and checked jobs; none means Apply works through every account.
        const selection = checkedWorkSelection(msg.selection);
        await chrome.storage.local.set({ qtsWorkSelection: selection ? { mode: 'apply', ...selection } : null });
        // Apply (2026-11-28): Auto Apply's engine, with ChatGPT answering Ask AI (auto-apply-runner.js).
        // A new run: one fresh ChatGPT tab for all its jobs (the earlier run's tab is closed).
        await self.__qtsApplyRunner.freshChatTab?.().catch(() => {});
        await chrome.storage.local.set({ [self.__qtsAutoApply.KIND_KEY]: self.__qtsAutoApply.CHATGPT_KIND, [EXTENSION_STATUS_KEY]: 'apply' });
        sendResponse({
          ok: true,
          status: 'apply',
          message: 'Apply started. It works like Auto Apply, but fills only the name, email, phone, LinkedIn and address, uploads the PDFs, and never asks the AI; you answer the rest and click Submit.',
        });
        self.__qtsApplyRunner.processApplyQueue().catch((error) => {
          console.error('[QTS Apply] Queue worker failed:', error);
        });
        return;
      }
      // Auto Apply: the same engine as Apply; Ask AI uses ChatGPT or, with Super Admin's AI APIs, Gemini
      // and Groq (auto-apply-runner.js markApplyKind). The Manager clicks each site's Next and Submit.
      if (action === 'auto_apply') {
        const token = await self.__qtsAccountAuth?.getWorkerAuthToken?.();
        if (!token) {
          sendResponse({ ok: false, authRequired: true, error: 'Sign in before starting Auto Apply.' });
          return;
        }
        const currentStatus = await chrome.storage.local.get(EXTENSION_STATUS_KEY);
        if (currentStatus[EXTENSION_STATUS_KEY] === 'apply') {
          sendResponse(await self.__qtsAutoApply.isOn()
            ? { ok: true, status: 'apply', message: 'Auto Apply is already running.' }
            : { ok: false, error: 'Apply is running in this Chrome. Stop it first, or run Auto Apply in another Chrome.' });
          return;
        }
        if (currentStatus[EXTENSION_STATUS_KEY] === 'generation') {
          sendResponse({ ok: false, error: 'Generation is running in this Chrome. Stop it first, or run Auto Apply in another Chrome.' });
          return;
        }
        const features = await workerApiRequest('GET', '/api/extension/features/me');
        if (features.success !== true || features.features?.canUseApply !== true) {
          sendResponse({ ok: false, error: features.message || 'Apply is not turned on for your account. Ask your Super Admin.' });
          return;
        }
        if (!(await hasSavedResumeFolder())) {
          sendResponse(resumeFolderRequired('Auto Apply'));
          return;
        }
        const selection = checkedWorkSelection(msg.selection);
        await chrome.storage.local.set({ qtsWorkSelection: selection ? { mode: 'auto_apply', ...selection } : null });
        // A new run: one fresh ChatGPT tab for all its jobs (the earlier run's tab is closed).
        await self.__qtsApplyRunner.freshChatTab?.().catch(() => {});
        await chrome.storage.local.set({ [self.__qtsAutoApply.KIND_KEY]: 'auto', [EXTENSION_STATUS_KEY]: 'apply' });
        sendResponse({
          ok: true,
          status: 'apply',
          message: 'Auto Apply started. It fills each form from the profile and saved answers; Ask AI uses the AI Super Admin chose for you; you click Submit.',
        });
        self.__qtsApplyRunner.processApplyQueue().catch((error) => {
          console.error('[QTS Auto Apply] Queue worker failed:', error);
        });
        return;
      }
      if (action === 'generation') {
        const token = await self.__qtsAccountAuth?.getWorkerAuthToken?.();
        if (!token) {
          sendResponse({ ok: false, authRequired: true, error: 'Sign in before starting Generation.' });
          return;
        }
        const currentStatus = await chrome.storage.local.get(EXTENSION_STATUS_KEY);
        if (currentStatus[EXTENSION_STATUS_KEY] === 'generation') {
          sendResponse({ ok: true, status: 'generation', message: 'Generation is already running.' });
          return;
        }
        if (currentStatus[EXTENSION_STATUS_KEY] === 'apply') {
          sendResponse({ ok: false, error: 'Apply is running in this Chrome. Stop it first, or run Generation in another Chrome.' });
          return;
        }
        if (!(await hasSavedResumeFolder())) {
          sendResponse(resumeFolderRequired('Generation'));
          return;
        }
        const selection = checkedWorkSelection(msg.selection);
        await chrome.storage.local.set({ qtsWorkSelection: selection ? { mode: 'generation', ...selection } : null });
        await chrome.storage.local.remove([GENERATION_NOTICE_KEY, GENERATION_IDLE_NOTICE_KEY]);
        await restartStoppedGenerationJobs();
        await chrome.storage.local.set({
          [GENERATION_QUEUE_RUN_KEY]: {
            runId: crypto.randomUUID(),
          },
        });
        await chrome.storage.local.set({ [EXTENSION_STATUS_KEY]: 'generation' });
        sendResponse({
          ok: true,
          status: 'generation',
          message: 'Generation started. Checking the oldest eligible saved job...',
        });
        processQueuedGenerationJobs().catch((error) => {
          console.error('[QTS Generation] Queue worker failed:', error);
        });
        return;
      }
      if (action === 'clear_applied_jobs') {
        const cleared = await workerApiRequest('POST', '/api/extension/get-jd/applied-cleanup', { action: 'clear' });
        sendResponse(cleared.success === true
          ? { ok: true, message: `Removed ${cleared.deleted} applied job row${cleared.deleted === 1 ? '' : 's'}. Their bids stay.` }
          : { ok: false, error: cleared.message || 'Could not clear the applied jobs.' });
        return;
      }
      if (action !== 'get_jd') {
        sendResponse({ ok: false, error: 'Unknown QTS action.' });
        return;
      }
      if (tabId == null) {
        sendResponse({ ok: false, error: 'Get JD must be started from a web page.' });
        return;
      }
      sendResponse(await turnGetJdOn());
    })().catch((error) => sendResponse({
      ok: false,
      error: error instanceof Error ? error.message : 'Could not run this QTS action.',
    }));
    return true;
  }
  if (msg.type === 'GET_JD_PREVIEW') {
    (async () => {
      const tabId = Number.isInteger(msg.tabId) ? msg.tabId : null;
      if (tabId == null) {
        sendResponse({ ok: false, error: 'Open a web page before starting Get JD.' });
        return;
      }
      const previewTab = await getTab(tabId);
      if (previewTab?.url && await isPageBlockedForManager(previewTab.url)) {
        sendResponse({ ok: false, error: 'Get JD is off on this page (Site Setting).' });
        return;
      }
      const extraction = await extractJobFromTab(tabId);
      if (extraction.error) {
        sendResponse({ ok: false, error: extraction.error });
        return;
      }
      const details = normalizeDetectedJobData(
        extraction.data,
        extraction.url || extraction.tab?.url,
      );
      sendResponse({
        ok: true,
        job: {
          title: details.title,
          company: details.company,
          jobUrl: details.url,
          description: details.description,
          country: details.country,
          employmentType: details.employmentType,
          workplaceType: details.workplaceType,
          salary: details.salary,
        },
      });
    })().catch((error) => sendResponse({
      ok: false,
      error: error instanceof Error ? error.message : 'Could not extract this page.',
    }));
    return true;
  }
  if (msg.type === 'QTS_CLOSE_SIGN_IN_PANEL') {
    const tabId = sender.tab?.id;
    if (tabId == null) {
      sendResponse({ ok: false, error: 'The sign-in page is unavailable.' });
      return false;
    }
    chrome.tabs.sendMessage(tabId, { type: 'QTS_CLOSE_CAPTURE_PANEL' })
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (msg.type === 'GET_JD_PAGE_RESULT') {
    const tabId = sender.tab?.id;
    if (tabId == null) {
      sendResponse({ ok: false, error: 'Get JD review must be requested from a web page.' });
      return false;
    }
    // A Site Setting blocked URL shows no Get JD result, even one saved before the rule was added.
    (async () => (sender.tab?.url && await isPageBlockedForManager(sender.tab.url)
      ? null
      : readGetJdResultForTab(tabId)))()
      .then((result) => sendResponse({ ok: true, result }))
      .catch((error) => sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : 'Could not load the current job review.',
      }));
    return true;
  }
  if (msg.type === 'GET_MANAGER_CANDIDATE_PROFILES') {
    if (sender.tab?.id == null) {
      sendResponse({ ok: false, error: 'Candidate accounts must be loaded from a web page.' });
      return false;
    }
    workerApiRequest('GET', '/api/extension/get-jd/profiles')
      .then((response) => {
        if (response.success !== true || !Array.isArray(response.profiles)) {
          sendResponse({
            ok: false,
            error: response.message || 'Could not load candidate accounts.',
          });
          return;
        }
        sendResponse({
          ok: true,
          profiles: response.profiles.filter((profile) =>
            profile && typeof profile.id === 'string',
          ),
        });
      })
      .catch((error) => sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : 'Could not load candidate accounts.',
      }));
    return true;
  }
  if (msg.type === 'UPDATE_GET_JD_SELECTION') {
    const tabId = sender.tab?.id;
    if (tabId == null) {
      sendResponse({ ok: false, error: 'Candidate selection must come from a web page.' });
      return false;
    }
    updateGetJdSelection(tabId, msg.profileIds)
      .then(sendResponse)
      .catch((error) => sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : 'Could not update the candidate selection.',
      }));
    return true;
  }
  // The Gemini-mode draft panel: Check (send to Gemini), Close, Re-read, Never on this site.
  if (['QTS_GET_JD_SEND_DRAFT', 'QTS_GET_JD_MANUAL_DRAFT', 'QTS_GET_JD_DISMISS_DRAFT', 'QTS_GET_JD_REREAD_DRAFT', 'QTS_GET_JD_NEVER_ON_SITE', 'QTS_GET_JD_RESTORE_DRAFT', 'QTS_GET_JD_CLOSE_JOB_TAB'].includes(msg.type)) {
    const tabId = sender.tab?.id;
    if (tabId == null || sender.frameId !== 0) {
      sendResponse({ ok: false, error: 'This must come from the job page.' });
      return false;
    }
    handleGetJdDraftAction(tabId, msg)
      .then(sendResponse)
      .catch((error) => sendResponse({ ok: false, error: error instanceof Error ? error.message : 'Get JD could not do that.' }));
    return true;
  }
  if (msg.type === 'SAVE_GET_JD_SELECTION') {
    const tabId = sender.tab?.id;
    if (tabId == null) {
      sendResponse({ ok: false, error: 'Saving candidates must come from a web page.' });
      return false;
    }
    saveGetJdSelection(tabId, msg.profileIds, msg.manualJob)
      .then(sendResponse)
      .catch((error) => sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : 'Could not save the selected candidates.',
      }));
    return true;
  }
  if (msg.type === 'CANCEL_GET_JD_REVIEW') {
    const tabId = sender.tab?.id;
    if (tabId == null) {
      sendResponse({ ok: false, error: 'Cancelling the review must come from a web page.' });
      return false;
    }
    cancelGetJdReview(tabId)
      .then(sendResponse)
      .catch((error) => sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : 'Could not cancel this review.',
      }));
    return true;
  }
  if (msg.type === 'SET_EXTENSION_STATUS') {
    (async () => {
      const status = msg.status === 'get_jd' ? 'get_jd' : null;
      if (status === 'get_jd') {
        if (!self.__qtsRuntimeConfig.isFeatureEnabled('geminiEvaluation')) {
          await chrome.storage.local.set({ [GET_JD_ON_KEY]: false });
          sendResponse({
            ok: false,
            disabled: true,
            error: 'Gemini evaluation is paused. Use the in-page Get JD preview.',
          });
          return;
        }
        await enableGetJdMonitoring();
        if (Number.isInteger(msg.tabId)) {
          chrome.tabs.sendMessage(msg.tabId, { type: 'QTS_CLOSE_CAPTURE_PANEL' }).catch(() => {});
        }
      } else {
        await chrome.storage.local.set({ [GET_JD_ON_KEY]: false });
        getJdLastPageByTab.clear();
      }
      sendResponse({ ok: true, status });
    })().catch((error) => sendResponse({
      ok: false,
      error: error instanceof Error ? error.message : 'Could not update extension status.',
    }));
    return true;
  }
  if (msg.type === 'QTS_SCANNER_CHATGPT_PROGRESS') {
    const tabId = sender.tab?.id;
    if (tabId == null || !String(msg.taskId || '').trim()) {
      sendResponse({ ok: false, error: 'Scanner ChatGPT progress is missing its task or tab.' });
      return false;
    }
    showScannerChatGptStatus(
      tabId,
      String(msg.taskId),
      String(msg.phase || 'scanner-sending'),
      String(msg.message || 'Sending Scanner prompt…')
    )
      .then(() => sendResponse({ ok: true }))
      .catch((error) => {
        console.warn('[QTS Scanner] Could not update the ChatGPT progress card:', error);
        sendResponse({ ok: false, error: error?.message || 'Could not update ChatGPT progress.' });
      });
    return true;
  }
  if (msg.type === 'GET_GLOBAL_TEXT_HIGHLIGHTS') {
    refreshGlobalTextHighlights()
      .then(sendResponse)
      .catch((error) => {
        console.error('[QTS text highlights] Could not refresh shared rules:', error);
        sendResponse({ success: false, message: error?.message || 'Could not load shared text highlights.' });
      });
    return true;
  }
  if (msg.type === 'MANAGE_GLOBAL_TEXT_HIGHLIGHT') {
    (async () => {
      const actions = {
        create: { method: 'POST', path: '/api/extension/highlights' },
        update: { method: 'PUT', path: `/api/extension/highlights/${String(msg.ruleId || '')}` },
        delete: { method: 'DELETE', path: `/api/extension/highlights/${String(msg.ruleId || '')}` },
      };
      const action = Object.prototype.hasOwnProperty.call(actions, msg.action)
        ? actions[msg.action]
        : null;
      if (!action) {
        sendResponse({ success: false, message: 'Choose a valid highlight action.' });
        return;
      }
      if (msg.action !== 'create' && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(msg.ruleId || ''))) {
        sendResponse({ success: false, message: 'Invalid highlight rule.' });
        return;
      }
      const result = await workerApiRequest(
        action.method,
        action.path,
        msg.action === 'delete' ? undefined : msg.rule,
      );
      if (!result.success || !Array.isArray(result.rules)) {
        sendResponse({
          success: false,
          message: result.message || 'Could not update shared text highlights.',
        });
        return;
      }
      const highlighting = self.__qtsTextHighlighting;
      if (!highlighting) {
        sendResponse({ success: false, message: 'Text highlight helper is unavailable.' });
        return;
      }
      const rules = highlighting.normalizeRules(result.rules);
      await chrome.storage.local.set({
        [highlighting.getGlobalStorageKey()]: rules,
        [highlighting.getGlobalStorageTimestampKey()]: Date.now(),
      });
      sendResponse({ success: true, rules });
    })().catch((error) => {
      console.error('[QTS text highlights] Could not update shared rules:', error);
      sendResponse({
        success: false,
        message: error instanceof Error ? error.message : 'Could not update shared text highlights.',
      });
    });
    return true;
  }
  // The panel's Generation card: "Open" brings the ChatGPT tab writing the job to the front.
  // The panel's counts for today (URL · JOB · APPLY), asked for while it is open.
  if (msg.type === 'QTS_DAILY_COUNTS') {
    // (2026-12-24, the Manager) ready: each account's ready counts come with it (the panel's "all 31"),
    // in this same request, so they stay fresh while Auto Apply works without an extra call.
    const askCounts = () => workerApiRequest('GET', `/api/extension/stats${msg.ready === true ? '?ready=1' : ''}`)
      .then((result) => sendResponse(result?.success
        ? { ok: true, urls: result.urls, jobs: result.jobs, applied: result.applied, ...(result.ready ? { ready: result.ready } : {}) }
        : { ok: false, error: result?.message || "Could not read today's counts." }))
      .catch(() => sendResponse({ ok: false }));
    // The panel's timed refresh asks nothing while the Manager is away from the PC (2026-11-28).
    if (msg.timed === true) {
      self.__qtsIdlePacing.isAway().then((away) => {
        if (away) { sendResponse({ ok: true, skipped: true }); return; }
        askCounts();
      }).catch(() => sendResponse({ ok: true, skipped: true }));
      return true;
    }
    askCounts();
    return true;
  }
  if (msg.type === 'QTS_SHOW_GENERATION') {
    (async () => {
      const states = await chrome.storage.local.get(GENERATION_LANE_STATE_KEYS);
      const laneTabIds = GENERATION_LANE_STATE_KEYS.map((key) => states[key]?.chatTabId).filter(Number.isInteger);
      const wanted = Number.isInteger(msg.chatTabId) && laneTabIds.includes(msg.chatTabId) ? [msg.chatTabId] : laneTabIds;
      let tab = null;
      for (const tabId of wanted) {
        tab = await getTab(tabId);
        if (tab) break;
      }
      if (!tab) return { ok: false, error: 'The ChatGPT tab for this job is no longer open.' };
      await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
      await chrome.tabs.update(tab.id, { active: true });
      return { ok: true };
    })().then(sendResponse, () => sendResponse({ ok: false, error: 'QTS could not show the ChatGPT tab.' }));
    return true;
  }
  if (msg.type === 'QTS_IS_JOB_PAGE') {
    if (sender.tab?.id == null || !sender.tab?.url || sender.frameId !== 0) {
      sendResponse({ ok: false, jobPage: false });
      return false;
    }
    isTextHighlightJobPage(sender.tab.id, sender.tab.url)
      .then((jobPage) => sendResponse({ ok: true, jobPage }))
      .catch(() => sendResponse({ ok: false, jobPage: false }));
    return true;
  }
  if (msg.type === 'QTS_GET_SHORTCUT_STATE') {
    Promise.all([
      shortcutKeys(GET_JD_SHORTCUT_COMMAND),
      shortcutKeys(HIGHLIGHT_SHORTCUT_COMMAND),
    ]).then(([getJd, highlight]) => sendResponse({ ok: true, getJd, highlight }))
      .catch(() => sendResponse({ ok: true, getJd: '', highlight: '' }));
    return true;
  }
  if (msg.type === 'QTS_SHORTCUT_ALT_Q') {
    if (sender.tab?.id == null || sender.frameId !== 0) {
      sendResponse({ ok: false, error: 'Alt+Q is available on web pages.' });
      return false;
    }
    runToolbarAction(sender.tab, 'fallback').then(sendResponse, (error) => {
      sendResponse({ ok: false, error: error?.message || 'QTS could not open on this page.' });
    });
    return true;
  }
  if (msg.type === 'QTS_GET_LAUNCHER_STATE') {
    if (sender.tab?.id == null || sender.frameId !== 0) {
      sendResponse({ ok: true, active: false });
      return false;
    }
    launcherFocus.isActive(sender.tab.id)
      .then((active) => sendResponse({ ok: true, active }))
      .catch(() => sendResponse({ ok: true, active: false }));
    return true;
  }
  if (msg.type === 'CHECK_EXTENSION_PAGE_ALLOWED') {
    if (sender.tab?.id == null || !sender.tab?.url) {
      sendResponse({ ok: false, error: 'The current page is unavailable.' });
      return false;
    }
    getManagerExtensionFeatures(false, msg.localOnly === true)
      .then((features) => {
        sendResponse({
          ok: true,
          // A tab printing PDFs gets no QTS button: it would be printed into the PDF. Site Setting
          // blocked URLs never turn QTS off; they only stop Get JD and text highlights.
          excluded: self.__qtsChromePdf.isPrintTab(sender.tab.id),
          canManagePageExclusions: features.success === true
            && features.features?.canManagePageExclusions === true,
          canManageJobDetectionUrlRules: features.success === true
            && features.features?.canManageJobDetectionUrlRules === true,
        });
      })
      .catch((error) => sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : 'Could not verify blocked page URLs.',
      }));
    return true;
  }
  if (msg.type === 'GET_MANAGER_PAGE_EXCLUSIONS') {
    getManagerPageExclusions()
      .then((result) => sendResponse({
        ok: result.success === true,
        exclusions: result.exclusions || [],
        canManagePageExclusions: result.canManagePageExclusions === true,
        error: result.success === true
          ? undefined
          : result.message || 'Could not load job-page detection keywords.',
      }))
      .catch((error) => sendResponse({
        ok: false,
        exclusions: [],
        canManagePageExclusions: false,
        error: error instanceof Error ? error.message : 'Could not load job-page detection keywords.',
      }));
    return true;
  }
  if (msg.type === 'ADD_MANAGER_PAGE_EXCLUSION') {
    (async () => {
      const url = self.__qtsPageExclusions.normalizePageDetectionKeyword(msg.url);
      if (!url) {
        sendResponse({ ok: false, error: 'Enter a job-page keyword between 2 and 200 characters.' });
        return;
      }
      const result = await workerApiRequest('POST', '/api/extension/page-exclusions', { url });
      const saved = await savePageExclusionsResponse(result);
      if (saved.success === true) refreshLauncherForManagerJobRules().catch(() => {});
      sendResponse({
        ok: saved.success === true,
        exclusions: saved.exclusions || [],
        error: saved.success === true ? undefined : saved.message || 'Could not save this job-page keyword.',
      });
    })().catch((error) => sendResponse({
      ok: false,
      error: error instanceof Error ? error.message : 'Could not save this job-page keyword.',
    }));
    return true;
  }
  if (msg.type === 'DELETE_MANAGER_PAGE_EXCLUSION') {
    (async () => {
      const exclusionId = String(msg.exclusionId || '');
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(exclusionId)) {
        sendResponse({ ok: false, error: 'Invalid job-page keyword ID.' });
        return;
      }
      const result = await workerApiRequest(
        'DELETE',
        `/api/extension/page-exclusions/${exclusionId}`,
      );
      const saved = await savePageExclusionsResponse(result);
      if (saved.success === true) refreshLauncherForManagerJobRules().catch(() => {});
      sendResponse({
        ok: saved.success === true,
        exclusions: saved.exclusions || [],
        error: saved.success === true ? undefined : saved.message || 'Could not remove this job-page keyword.',
      });
    })().catch((error) => sendResponse({
      ok: false,
      error: error instanceof Error ? error.message : 'Could not remove this job-page keyword.',
    }));
    return true;
  }
  if (msg.type === 'UPDATE_MANAGER_PAGE_EXCLUSION') {
    (async () => {
      const exclusionId = String(msg.exclusionId || '');
      const url = self.__qtsPageExclusions.normalizePageDetectionKeyword(msg.url);
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(exclusionId)) {
        sendResponse({ ok: false, error: 'Invalid job-page keyword ID.' });
        return;
      }
      if (!url) {
        sendResponse({ ok: false, error: 'Enter a job-page keyword between 2 and 200 characters.' });
        return;
      }
      const result = await workerApiRequest(
        'PUT',
        `/api/extension/page-exclusions/${exclusionId}`,
        { url },
      );
      const saved = await savePageExclusionsResponse(result);
      if (saved.success === true) refreshLauncherForManagerJobRules().catch(() => {});
      sendResponse({
        ok: saved.success === true,
        exclusions: saved.exclusions || [],
        error: saved.success === true ? undefined : saved.message || 'Could not update this job-page keyword.',
      });
    })().catch((error) => sendResponse({
      ok: false,
      error: error instanceof Error ? error.message : 'Could not update this job-page keyword.',
    }));
    return true;
  }
  if (msg.type === 'GET_MANAGER_JOB_DETECTION_URL_RULES') {
    refreshManagerJobDetectionUrlRules()
      .then((result) => sendResponse({
        ok: result.success === true,
        rules: result.rules || [],
        canManageJobDetectionUrlRules: result.canManageJobDetectionUrlRules === true,
        error: result.success === true
          ? undefined
          : result.message || 'Could not load job-detection URL rules.',
      }))
      .catch((error) => sendResponse({
        ok: false,
        rules: [],
        canManageJobDetectionUrlRules: false,
        error: error instanceof Error ? error.message : 'Could not load job-detection URL rules.',
      }));
    return true;
  }
  if (msg.type === 'ADD_MANAGER_JOB_DETECTION_URL_RULE') {
    (async () => {
      const url = self.__qtsJobDetectionUrlRules.normalizeJobDetectionUrlRule(msg.url);
      if (!url) {
        sendResponse({ ok: false, error: 'Enter a URL fragment to block.' });
        return;
      }
      const result = await workerApiRequest('POST', '/api/extension/job-detection-url-rules', { url });
      const saved = await saveManagerJobDetectionUrlRulesResponse(result);
      sendResponse({
        ok: saved.success === true,
        rules: saved.rules || [],
        error: saved.success === true ? undefined : saved.message || 'Could not save this job-detection URL rule.',
      });
    })().catch((error) => sendResponse({
      ok: false,
      error: error instanceof Error ? error.message : 'Could not save this job-detection URL rule.',
    }));
    return true;
  }
  if (msg.type === 'UPDATE_MANAGER_JOB_DETECTION_URL_RULE') {
    (async () => {
      const ruleId = String(msg.ruleId || '');
      const url = self.__qtsJobDetectionUrlRules.normalizeJobDetectionUrlRule(msg.url);
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(ruleId)) {
        sendResponse({ ok: false, error: 'Invalid job-detection URL rule.' });
        return;
      }
      if (!url) {
        sendResponse({ ok: false, error: 'Enter a URL fragment to block.' });
        return;
      }
      const result = await workerApiRequest(
        'PUT',
        `/api/extension/job-detection-url-rules/${ruleId}`,
        { url },
      );
      const saved = await saveManagerJobDetectionUrlRulesResponse(result);
      sendResponse({
        ok: saved.success === true,
        rules: saved.rules || [],
        error: saved.success === true ? undefined : saved.message || 'Could not update this job-detection URL rule.',
      });
    })().catch((error) => sendResponse({
      ok: false,
      error: error instanceof Error ? error.message : 'Could not update this job-detection URL rule.',
    }));
    return true;
  }
  if (msg.type === 'DELETE_MANAGER_JOB_DETECTION_URL_RULE') {
    (async () => {
      const ruleId = String(msg.ruleId || '');
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(ruleId)) {
        sendResponse({ ok: false, error: 'Invalid job-detection URL rule.' });
        return;
      }
      const result = await workerApiRequest(
        'DELETE',
        `/api/extension/job-detection-url-rules/${ruleId}`,
      );
      const saved = await saveManagerJobDetectionUrlRulesResponse(result);
      sendResponse({
        ok: saved.success === true,
        rules: saved.rules || [],
        error: saved.success === true ? undefined : saved.message || 'Could not delete this job-detection URL rule.',
      });
    })().catch((error) => sendResponse({
      ok: false,
      error: error instanceof Error ? error.message : 'Could not delete this job-detection URL rule.',
    }));
    return true;
  }
  if (msg.type === 'GET_MANAGER_AUTO_APPLY_CUSTOM_URLS') {
    workerApiRequest('GET', '/api/extension/auto-apply-custom-urls')
      .then(validateAutoApplyCustomUrlsResponse)
      .then((result) => sendResponse({
        ok: result.success === true,
        customUrls: result.customUrls || [],
        error: result.success === true ? undefined : result.message || 'Could not load Custom URLs.',
      }))
      .catch((error) => sendResponse({
        ok: false,
        customUrls: [],
        error: error instanceof Error ? error.message : 'Could not load Custom URLs.',
      }));
    return true;
  }
  if (msg.type === 'ADD_MANAGER_AUTO_APPLY_CUSTOM_URL') {
    (async () => {
      const result = await workerApiRequest('POST', '/api/extension/auto-apply-custom-urls', {
        url: String(msg.url || ''),
      });
      const saved = await validateAutoApplyCustomUrlsResponse(result);
      sendResponse({
        ok: saved.success === true,
        customUrls: saved.customUrls || [],
        error: saved.success === true ? undefined : saved.message || 'Could not save this Custom URL.',
      });
    })().catch((error) => sendResponse({
      ok: false,
      error: error instanceof Error ? error.message : 'Could not save this Custom URL.',
    }));
    return true;
  }
  if (msg.type === 'DELETE_MANAGER_AUTO_APPLY_CUSTOM_URL') {
    (async () => {
      const customUrlId = String(msg.customUrlId || '');
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(customUrlId)) {
        sendResponse({ ok: false, error: 'Invalid Custom URL ID.' });
        return;
      }
      const result = await workerApiRequest('DELETE', `/api/extension/auto-apply-custom-urls/${customUrlId}`);
      const saved = await validateAutoApplyCustomUrlsResponse(result);
      sendResponse({
        ok: saved.success === true,
        customUrls: saved.customUrls || [],
        error: saved.success === true ? undefined : saved.message || 'Could not delete this Custom URL.',
      });
    })().catch((error) => sendResponse({
      ok: false,
      error: error instanceof Error ? error.message : 'Could not delete this Custom URL.',
    }));
    return true;
  }
  // Apply PDFs folder (extension pages only): find QTS_Resume in Chrome's download location and save it.
  if (msg.type === 'QTS_FIND_RESUME_FOLDER') {
    if (sender.id !== chrome.runtime.id || !String(sender.url || '').startsWith(chrome.runtime.getURL(''))) {
      sendResponse({ ok: false, error: 'Open Apply PDFs folder from QTS Tools.' });
      return false;
    }
    self.__qtsResumeFolder.find().then(sendResponse, (error) => sendResponse({
      ok: false,
      error: error instanceof Error ? error.message : 'QTS could not find the QTS_Resume folder.',
    }));
    return true;
  }
  if (msg.type === 'GET_MANAGER_EXTENSION_FEATURES') {
    getManagerExtensionFeatures(msg.refresh === true, msg.localOnly === true)
      .then((result) => sendResponse({
        ok: result.success === true,
        canUseApply: result.success === true && result.features?.canUseApply === true,
        canUseAutoApply: result.success === true && result.features?.canUseAutoApply === true,
        canManageTextHighlights: result.features?.canManageTextHighlights === true,
        canManagePageExclusions: result.features?.canManagePageExclusions === true,
        canManageJobDetectionUrlRules: result.features?.canManageJobDetectionUrlRules === true,
        canUseBulkAdd: result.success === true && result.features?.canUseBulkAdd === true,
        tabId: sender.tab?.id ?? null,
        error: result.success === true
          ? undefined
          : result.message || 'Could not verify text highlight permissions.',
      }))
      .catch((error) => sendResponse({
        ok: false,
        canManageTextHighlights: false,
        canUseApply: false,
        canManagePageExclusions: false,
        canManageJobDetectionUrlRules: false,
        error: error instanceof Error ? error.message : 'Could not verify text highlight permissions.',
      }));
    return true;
  }
  if (msg.type === 'AUTH_SESSION_EXPIRED') {
    disarmJobPageActivity();
    sendResponse({ ok: true });
    return false;
  }
  if (msg.type === 'QTS_CLOSE_PAGE_TAB') {
    const tabId = sender.tab?.id;
    if (tabId == null) {
      sendResponse({ ok: false, error: 'The requesting page tab is unavailable.' });
      return false;
    }
    chrome.tabs.remove(tabId)
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error.message || 'Could not close the page tab.' }));
    return true;
  }
  if (msg.type === 'SEND_SCANNER_CHATGPT_TASK') {
    const keepalive = setInterval(() => {
      chrome.runtime.getPlatformInfo(() => {});
    }, 3000);
    runScannerChatGptTask(msg)
      .then((result) => notifyGptDispatchFinished(result))
      .catch((error) => notifyGptDispatchFinished({
        taskId: msg.taskId,
        ok: false,
        error: error?.message || 'Could not complete the ChatGPT Scanner handoff.',
        handoff: {
          ok: false,
          sent: false,
          error: error?.message || 'Could not complete the ChatGPT Scanner handoff.',
        },
      }))
      .finally(() => clearInterval(keepalive));
    sendResponse({ ok: true, started: true });
    return false;
  }
  if (msg.type === 'EXTRACT_JOB') {
    (async () => {
      let tab = null;
      if (msg.tabId) tab = await getTab(msg.tabId);
      if (!tab && lastSourceTabId) tab = await getTab(lastSourceTabId);
      if (!tab) {
        const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        tab = activeTab;
      }
      if (!tab?.id) {
        sendResponse({ error: 'No active tab' });
        return;
      }

      const result = await extractJobFromTab(tab.id);
      if (result.error) {
        sendResponse({
          error: result.error,
          manualOnly: result.manualOnly,
          url: tab.url,
          title: tab.title,
        });
        return;
      }

      const pageUrl = result.url || tab.url;
      const entry = await buildManagerDetectedJobEntry(tab.id, pageUrl, result.data);
      await setDetectedJobForTab(entry);

      sendResponse({
        data: result.data,
        url: pageUrl,
        title: tab.title,
        detected: entry.valid,
        detectMessage: entry.valid ? DETECT_SUCCESS_MESSAGE : DETECT_FAIL_MESSAGE,
      });
    })().catch((e) => sendResponse({ error: e.message || 'Extraction failed.', manualOnly: true }));
    return true;
  }

  // (2026-12-09) The QTS panel kept open per tab (session storage: gone when Chrome closes).
  if (msg.type === 'QTS_LAUNCHER_KEEP_OPEN' || msg.type === 'QTS_LAUNCHER_KEEP_OPEN_GET') {
    const tabId = sender.tab?.id;
    if (tabId == null) { sendResponse({ ok: false }); return false; }
    (async () => {
      const stored = (await chrome.storage.session.get(LAUNCHER_OPEN_TABS_KEY))[LAUNCHER_OPEN_TABS_KEY] || {};
      if (msg.type === 'QTS_LAUNCHER_KEEP_OPEN_GET') return { ok: true, open: stored[tabId] === true };
      if (msg.open === true) stored[tabId] = true;
      else delete stored[tabId];
      await chrome.storage.session.set({ [LAUNCHER_OPEN_TABS_KEY]: stored });
      return { ok: true };
    })().then(sendResponse, () => sendResponse({ ok: false }));
    return true;
  }

  if (msg.type === 'QTS_ACTIVITY') {
    checkForWorkNow().catch((error) => console.warn('[QTS] Could not check for work:', error));
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'REGISTER_JOB_TAB') {
    (async () => {
      const tabId = msg.tabId || lastSourceTabId;
      const jobTabId = await resolveJobTabIdForCapture(tabId);
      if (jobTabId) {
        lastSourceTabId = jobTabId;
        await chrome.storage.local.set({ [JOB_SOURCE_TAB_STORAGE_KEY]: jobTabId });
      }
      sendResponse({ ok: true, tabId: jobTabId || tabId || null });
    })().catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }

  if (msg.type === 'GET_CURRENT_TAB_URL') {
    (async () => {
      const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      sendResponse({
        url: activeTab?.url,
        title: activeTab?.title,
        tabId: activeTab?.id ?? null,
      });
    })().catch(() => sendResponse({ url: null, title: null, tabId: null }));
    return true;
  }

  if (msg.type === 'APPLY_MODAL_CHANGED') {
    const tabId = sender.tab?.id;
    const url = msg.url || sender.tab?.url;
    if (!tabId || !url || !isTemplateCandidateUrl(url)) return false;
    (async () => {
      if (!(await isAutoApplyArmed())) return;
      detectApplyTemplateOnTab(tabId, url).catch(() => {});
    })().catch(() => {});
    return false;
  }

  if (msg.type === 'JOB_PANEL_CHANGED') {
    const tabId = sender.tab?.id;
    const url = msg.url || sender.tab?.url;
    if (!tabId || !url || !isExtractablePageUrl(url)) return false;
    (async () => {
      if (!(await isAutoApplyArmed())) return;
      lastAutoDetectKeyByTab.delete(tabId);
      lastAutoPipelineKeyByTab.delete(tabId);
      await autoDetectJob(tabId, url).catch(() => {});
    })().catch(() => {});
    return false;
  }

  if (msg.type === 'SET_CUSTOM_GPT_CONFIG') {
    self.__qtsCustomGpt?.applyCustomGptConfig?.(msg.customGpt || null);
    if (!msg.customGpt?.url) {
      chrome.storage.local.remove([GPT_TAB_STORAGE_KEY]);
      stopGptPollAndApply();
    }
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'DISCOVER_APPLICATION_FORM') {
    (async () => {
      if (msg.managerApply === true) {
        const applyAccess = await verifyManagerApplyAccess();
        if (!applyAccess.allowed) {
          sendResponse({ success: false, error: applyAccess.message });
          return;
        }
      } else if (msg.managerScanner === true) {
        const scannerAccess = await verifyManagerScannerAccess();
        if (!scannerAccess.allowed) {
          sendResponse({ success: false, error: scannerAccess.message });
          return;
        }
      }
      let tabId = msg.tabId || lastSourceTabId;
      if (!tabId) {
        const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        tabId = activeTab?.id;
      }
      if (!tabId) {
        sendResponse({ error: 'No active tab' });
        return;
      }
      const preDetectedTemplate = await getApplyTemplateForTab(tabId);
      sendResponse(await discoverApplicationFormOnTab(tabId, {
        openApplyForm: msg.openApplyForm,
        expandDynamic: msg.expandDynamic,
        dynamicWaitMs: msg.dynamicWaitMs || 4000,
        preDetectedTemplate,
        mode: msg.mode,
        allowTestNavigation: msg.allowTestNavigation,
        readOnly: msg.readOnly,
      }));
    })().catch((e) => sendResponse({ error: e.message || 'Form discovery failed.' }));
    return true;
  }

  if (msg.type === 'ADVANCE_MANAGER_APPLICATION_STEP') {
    advanceManagerApplicationStepOnTab(msg.tabId || sender.tab?.id)
      .then(sendResponse)
      .catch((error) => sendResponse({
        success: false,
        error: error?.message || 'Could not safely advance the application step.',
      }));
    return true;
  }

  if (msg.type === 'CHECK_APPLICATION_SUBMISSION_STATUS') {
    (async () => {
      const applyAccess = await verifyManagerApplyAccess();
      if (!applyAccess.allowed) {
        sendResponse({ success: false, error: applyAccess.message });
        return;
      }
      const tab = await getTab(msg.tabId || sender.tab?.id);
      if (!tab?.id || !isExtractablePageUrl(tab.url)) {
        sendResponse({ success: false, error: 'The application page is unavailable for confirmation checking.' });
        return;
      }
      const [confirmation] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => /\b(application (was )?submitted|application received|thanks for applying|we received your application|successfully applied)\b/i
          .test(document.body?.innerText || ''),
      });
      sendResponse({ success: true, submissionConfirmed: confirmation?.result === true });
    })().catch((error) => sendResponse({
      success: false,
      error: error?.message || 'Could not check the application submission status.',
    }));
    return true;
  }

  if (msg.type === 'CAPTURE_APPLICATION_STEP') {
    (async () => {
      if (msg.managerApply === true) {
        const applyAccess = await verifyManagerApplyAccess();
        if (!applyAccess.allowed) {
          sendResponse({ success: false, error: applyAccess.message });
          return;
        }
      } else if (msg.managerScanner === true) {
        const scannerAccess = await verifyManagerScannerAccess();
        if (!scannerAccess.allowed) {
          sendResponse({ success: false, error: scannerAccess.message });
          return;
        }
      }
      let tabId = msg.tabId || lastSourceTabId;
      if (!tabId) {
        const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        tabId = activeTab?.id;
      }
      if (!tabId) {
        sendResponse({ success: false, error: 'No source tab is available for Scanner verification.' });
        return;
      }
      sendResponse(await captureApplicationStepOnTab(tabId));
    })().catch((error) => {
      sendResponse({ success: false, error: error?.message || 'Scanner verification capture failed.' });
    });
    return true;
  }

  if (msg.type === 'SAVE_SCANNER_STEP_EVIDENCE') {
    (async () => {
      if (msg.managerScanner === true) {
        const scannerAccess = await verifyManagerScannerAccess();
        if (!scannerAccess.allowed) {
          sendResponse({ success: false, message: scannerAccess.message });
          return;
        }
      }
      let tabId = msg.tabId || lastSourceTabId;
      if (!tabId) {
        const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        tabId = activeTab?.id;
      }
      if (!tabId) {
        sendResponse({ success: false, message: 'No source tab is available to save Scanner evidence.' });
        return;
      }
      sendResponse(await saveScannerStepEvidenceOnTab(tabId, msg.metadata || {}, msg.fields || []));
    })().catch((error) => {
      sendResponse({ success: false, message: error?.message || 'Verified Scanner evidence could not be saved.' });
    });
    return true;
  }

  if (msg.type === 'GET_APPLY_TEMPLATE') {
    (async () => {
      const tabId = msg.tabId || lastSourceTabId;
      if (!tabId) {
        sendResponse({ success: false, error: 'No tab' });
        return;
      }
      let detection = await getApplyTemplateForTab(tabId);
      const tab = await getTab(tabId);
      if (!detection && tab?.url && isTemplateCandidateUrl(tab.url)) {
        detection = await detectApplyTemplateOnTab(tabId, tab.url);
      }
      sendResponse({ success: true, detection });
    })().catch((e) => sendResponse({ success: false, error: e.message }));
    return true;
  }

  if (msg.type === 'DETECT_APPLY_TEMPLATE') {
    (async () => {
      const tabId = msg.tabId || lastSourceTabId;
      if (!tabId) {
        sendResponse({ success: false, error: 'No tab' });
        return;
      }
      const tab = await getTab(tabId);
      const detection = await detectApplyTemplateOnTab(tabId, tab?.url);
      sendResponse({ success: true, detection });
    })().catch((e) => sendResponse({ success: false, error: e.message }));
    return true;
  }

  if (msg.type === 'SCAN_APPLICATION_FORM') {
    (async () => {
      let tabId = msg.tabId || lastSourceTabId;
      if (!tabId) {
        const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        tabId = activeTab?.id;
      }
      if (!tabId) {
        sendResponse({ error: 'No active tab' });
        return;
      }
      sendResponse(await scanApplicationFormOnTab(tabId, {
        openApplyForm: msg.openApplyForm !== false,
      }));
    })().catch((e) => sendResponse({ error: e.message || 'Form scan failed.' }));
    return true;
  }

  if (msg.type === 'FILL_APPLICATION_FORM') {
    (async () => {
      if (msg.managerApply === true) {
        const applyAccess = await verifyManagerApplyAccess();
        if (!applyAccess.allowed) {
          sendResponse({ success: false, error: applyAccess.message });
          return;
        }
      } else if (msg.managerScanner === true) {
        const scannerAccess = await verifyManagerScannerAccess();
        if (!scannerAccess.allowed) {
          sendResponse({ success: false, error: scannerAccess.message });
          return;
        }
      }
      let tabId = msg.tabId || lastSourceTabId;
      if (!tabId) {
        const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        tabId = activeTab?.id;
      }
      if (!tabId) {
        sendResponse({ error: 'No active tab' });
        return;
      }
      sendResponse(await fillApplicationFormOnTab(tabId, msg.fields || [], {
        mode: msg.mode,
        allowUserApprovedFill: msg.allowUserApprovedFill,
      }));
    })().catch((e) => sendResponse({ error: e.message || 'Form fill failed.' }));
    return true;
  }

  if (msg.type === 'POLL_AND_APPLY_GPT_TASK') {
    startGptPollAndApply({
      taskId: msg.taskId,
      applicationId: msg.applicationId,
      jobTabId: msg.jobTabId || lastSourceTabId,
    });
    sendResponse({ ok: true, started: true });
    return false;
  }

  if (msg.type === 'STOP_GPT_POLL_AND_APPLY') {
    stopGptPollAndApply();
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'APPLY_GPT_PACKAGE_TO_TAB') {
    (async () => {
      try {
        const applied = await applyGptPackageToJobTab(msg.applicationId, msg.jobTabId || lastSourceTabId);
        sendResponse({ ok: true, ...applied });
      } catch (e) {
        sendResponse({ ok: false, error: e.message || 'Could not apply GPT package.' });
      }
    })().catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }

  if (msg.type === 'SEND_GPT_TASK') {
    const run = async () => executeSendGptTask(msg);

    if (msg.async !== false) {
      run()
        .then((result) => notifyGptDispatchFinished({ taskId: msg.taskId, applicationId: msg.applicationId, ...result }))
        .catch((e) => notifyGptDispatchFinished({
          taskId: msg.taskId,
          applicationId: msg.applicationId,
          ok: false,
          error: e.message || 'Could not send PROCESS_TASK.',
          handoff: { ok: false, sent: false, error: e.message || 'Could not send PROCESS_TASK.' },
        }));
      sendResponse({ ok: true, started: true });
      return false;
    }

    run()
      .then((result) => sendResponse({ ...result }))
      .catch((e) => sendResponse({ ok: false, error: e.message || 'Could not send PROCESS_TASK.' }));
    return true;
  }

  if (msg.type === 'DISPATCH_GPT_TASK') {
    const runDispatch = async () => {
      const taskId = msg.taskId;
      const prompt = msg.prompt || self.__qtsCustomGpt?.buildPrompt(taskId);
      if (!taskId) {
        return { ok: false, error: 'taskId is required.' };
      }
      const result = await dispatchCustomGptTask(taskId, prompt, msg.jobTabId, {
        applicationId: msg.applicationId,
        pollAndApply: msg.pollAndApply,
        focus: msg.focus === true,
        notify: Boolean(msg.async),
      });
      if (msg.async) {
        notifyGptDispatchFinished({
          taskId,
          applicationId: msg.applicationId,
          ...result,
        });
      }
      return result;
    };

    if (msg.async) {
      runDispatch().catch((e) => {
        notifyGptDispatchFinished({
          taskId: msg.taskId,
          applicationId: msg.applicationId,
          ok: false,
          error: e.message || 'Could not dispatch GPT task.',
          handoff: { ok: false, sent: false, error: e.message || 'Could not dispatch GPT task.' },
        });
      });
      sendResponse({ ok: true, started: true });
      return false;
    }

    runDispatch()
      .then(sendResponse)
      .catch((e) => sendResponse({ ok: false, error: e.message || 'Could not dispatch GPT task.' }));
    return true;
  }

  if (msg.type === 'START_AUTO_APPLY_ON_TAB') {
    (async () => {
      const stored = await chrome.storage.local.get([JOB_SOURCE_TAB_STORAGE_KEY]);
      const jobTabId = msg.jobTabId || stored[JOB_SOURCE_TAB_STORAGE_KEY] || lastSourceTabId;
      if (!jobTabId) {
        sendResponse({ ok: false, error: 'No job tab found. Open a job listing first.' });
        return;
      }
      await startAutoApplyOnJobTab(jobTabId);
      sendResponse({ ok: true, tabId: jobTabId });
    })().catch((e) => sendResponse({ ok: false, error: e?.message || String(e) }));
    return true;
  }

  if (msg.type === 'RESET_AUTO_PIPELINE_STATE') {
    disarmJobPageActivity();
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'RELEASE_UI_FOR_GPT') {
    releaseUiForGptHandoff({ jobTabId: msg.jobTabId || lastSourceTabId, gptTabId: msg.gptTabId })
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: e?.message || String(e) }));
    return true;
  }

  if (msg.type === 'GPT_ALLOW_AUTO_CLICKED') {
    notifyGptPageStatus({
      taskId: gptPageWatchJob?.taskId,
      tabId: sender?.tab?.id,
      totalAllowClicks: msg.clicked || (msg.allowClicked ? 1 : 0),
      allowClicked: Boolean(msg.allowClicked || msg.clicked),
      clickedLabel: msg.clickedLabel || msg.labels?.[0],
      allowButtonCount: msg.allowButtonCount,
      hasApprovalDialog: msg.hasApprovalDialog,
      hasGetTaskContext: msg.hasGetTaskContext,
      hasSubmitTaskPackage: msg.hasSubmitTaskPackage,
      taskSaved: msg.taskSaved,
      thinking: msg.thinking,
      stoppedThinking: msg.stoppedThinking,
      snippet: msg.snippet,
      source: 'content_auto_watch',
    });
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'STOP_GPT_APPROVAL_WATCH') {
    stopGptApprovalWatcher();
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'ENSURE_CUSTOM_GPT_TAB' || msg.type === 'PREWARM_CUSTOM_GPT_TAB') {
    (async () => {
      try {
        const worker = self.__qtsGptWorkerHandoff;
        if (!worker?.ensurePinnedGptTab) {
          throw new Error('GPT worker handoff module not loaded.');
        }
        const background = msg.type === 'PREWARM_CUSTOM_GPT_TAB' || msg.background !== false;
        const result = await worker.ensurePinnedGptTab({
          storageKey: GPT_TAB_STORAGE_KEY,
          focus: !background,
          preparePage: true,
          pinInBrowser: true,
        });
        sendResponse({ ...result, prewarmed: background });
      } catch (e) {
        sendResponse({ ok: false, error: e.message || 'Could not open Custom GPT tab.' });
      }
    })().catch((e) => sendResponse({ ok: false, error: e.message || 'Could not open Custom GPT tab.' }));
    return true;
  }

  if (msg.type === 'GET_PINNED_GPT_TAB') {
    (async () => {
      const tabId = await getPinnedGptTabId();
      sendResponse({ ok: true, tabId });
    })().catch(() => sendResponse({ ok: false, tabId: null }));
    return true;
  }
});

const AUTO_APPLY_ENABLED_KEY = 'qtsAutoApplyEnabled';

// Signed out for real: work and Get JD stop, and the last Manager's reviews go.
function endSignedInWork() {
  disarmJobPageActivity();
  chrome.storage.local.set({ [EXTENSION_STATUS_KEY]: null, [GET_JD_ON_KEY]: false }).catch(() => {});
  // Reviews contain the previous Manager's candidates and must not survive a session change.
  chrome.storage.session.remove(GET_JD_RESULTS_KEY).catch(() => {});
  chrome.storage.local.remove(GET_JD_NOTIFICATION_STATE_KEY).catch(() => {});
  getJdInFlightTabs.clear();
  getJdLastPageByTab.clear();
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (
    area === 'local'
    && (
      changes[JOB_DETECTION_URL_RULES_STORAGE_KEY]
      || changes[JOB_DETECTION_URL_RULES_MANAGER_ID_KEY]
    )
  ) {
    chrome.tabs.query({}).then((tabs) => {
      for (const tab of tabs) {
        if (!tab.id || !/^https?:/i.test(tab.url || '')) continue;
        notifyPageUrlAccess(tab.id, tab.url).catch((error) => {
          console.warn('[QTS blocked URLs] Could not refresh an open page:', error);
        });
        clearGetJdOnBlockedTab(tab).catch((error) => {
          console.warn('[QTS blocked URLs] Could not clear Get JD on a blocked page:', error);
        });
      }
    }).catch((error) => {
      console.warn('[QTS blocked URLs] Could not find open pages to refresh:', error);
    });
  }
  if (area === 'local' && changes.authExpiresAt) {
    if (!changes.authExpiresAt.newValue) {
      // (2026-12-09) A real sign-out removes the saved pass first; the mark alone going means it was
      // lost, and a still-valid pass puts it back: the Manager stays signed in, work goes on.
      self.__qtsAccountAuth?.restoreSignedInMark?.().then((restored) => {
        if (!restored) endSignedInWork();
      }, () => endSignedInWork());
    }
    return;
  }
  if (area === 'local' && changes[AUTO_APPLY_ENABLED_KEY] && !changes[AUTO_APPLY_ENABLED_KEY].newValue) {
    disarmJobPageActivity();
  }
});

// The queue alarm restarts or recovers a run, so it only ticks while Generation is running or cancelling.
// Every 30 seconds (less often when idle: pacedBrowserHeartbeat), while signed in with a mode on,
// this Chrome tells QTS which modes it runs and learns whether "Stop all" was pressed on the Jobs
// page, which stops that mode here.
const BROWSER_HEARTBEAT_ALARM = 'qts-browser-heartbeat';
const STOP_VERSIONS_KEY = 'qtsStopVersions';

async function browserModes() {
  const stored = await chrome.storage.local.get([GET_JD_ON_KEY, EXTENSION_STATUS_KEY, 'authExpiresAt']);
  const status = stored[EXTENSION_STATUS_KEY];
  return {
    signedIn: (Number(stored.authExpiresAt) || 0) > Date.now(),
    getJdOn: stored[GET_JD_ON_KEY] === true,
    workMode: status === 'generation' || status === 'apply' ? status : 'off',
  };
}

async function syncBrowserHeartbeatAlarm() {
  const modes = await browserModes();
  if (modes.signedIn && (modes.getJdOn || modes.workMode !== 'off')) {
    if (!(await chrome.alarms.get(BROWSER_HEARTBEAT_ALARM))) {
      await chrome.alarms.create(BROWSER_HEARTBEAT_ALARM, { delayInMinutes: 0.5, periodInMinutes: 0.5 });
    }
  } else {
    await chrome.alarms.clear(BROWSER_HEARTBEAT_ALARM);
  }
}

/** Stops the work slot in this Chrome only (Cancel, or "Stop all" seen on a heartbeat). */
async function stopWorkSlotLocally(clearSelection = false) {
  await chrome.storage.local.set({ [EXTENSION_STATUS_KEY]: 'cancel' });
  if (clearSelection) await chrome.storage.local.remove('qtsWorkSelection');
  for (const [runningTabId, token] of generationCancellationByTab) {
    generationCancellationByTab.set(runningTabId, token + 1);
  }
  await finishWorkCancellation();
}

// Release an idle cancelled slot immediately; active queues call this after cleanup.
async function finishWorkCancellation() {
  if (generationLanesInFlight.size || generationInFlightTabs.size
    || self.__qtsApplyRunner?.isQueueRunning?.() || self.__qtsApplyRunner?.isBusy?.()
    || self.__qtsAutoApply?.isRunning?.()) return;
  const stored = await chrome.storage.local.get([EXTENSION_STATUS_KEY, ...GENERATION_LANE_JOB_KEYS]);
  if (stored[EXTENSION_STATUS_KEY] === 'cancel' && !generationLaneJobIds(stored).length) {
    if (!(await flushGenerationCancellation()).success) return;
    if (await self.__qtsAutoApply?.recoverStoppedRuns?.() === false) return;
    await chrome.storage.local.set({ [EXTENSION_STATUS_KEY]: null });
  }
}
self.__qtsFinishWorkCancellation = finishWorkCancellation;

async function flushGenerationCancellation() {
  if (generationCancellationRequest) return generationCancellationRequest;
  if (!(await chrome.storage.local.get(GENERATION_PENDING_CANCEL_KEY))[GENERATION_PENDING_CANCEL_KEY]) return { success: true };
  if (generationCancellationRequest) return generationCancellationRequest;
  generationCancellationRequest = (async () => {
    const reply = await workerApiRequest('POST', '/api/extension/generation/cancel-all', {}).catch(() => ({ success: false, message: 'Could not reach QTS.' }));
    if (reply.success) await chrome.storage.local.remove(GENERATION_PENDING_CANCEL_KEY);
    return reply;
  })();
  try { return await generationCancellationRequest; } finally { generationCancellationRequest = null; }
}

// ---- Work ready? (2026-11-27) ----
// With a work mode on, the heartbeat also asks how many jobs that mode could take now, with a
// fingerprint of which ones. With nothing running here, a queue claims only when that answer has jobs
// this Chrome has not already found empty, so an idle Chrome makes one call per check instead of a
// heartbeat, a settings read and a claim. With no answer (the first check after Chrome starts, an
// older server), the queues claim as before.
const WORK_READINESS_KEY = 'qtsWorkReadiness';
const WORK_EMPTY_CLAIM_KEY_PREFIX = 'qtsWorkEmptyClaim.';
// An answer older than this decides nothing: the heartbeat paused (the Manager is away), and the
// next one asks again.
const WORK_READINESS_FRESH_MS = 3 * 60 * 1000;
// A claim that found nothing is not repeated for the same ready jobs, except after this long, for what
// the fingerprint does not show (a candidate given a third experience, an old hold that ran out).
const WORK_EMPTY_CLAIM_RECHECK_MS = 10 * 60 * 1000;

/** The mode whose ready jobs the heartbeat asks about: Generation, Apply or Auto Apply; none with only Get JD on. */
async function workReadyKind(modes) {
  if (modes.workMode === 'generation') return 'generation';
  if (modes.workMode !== 'apply') return null;
  return (await self.__qtsAutoApply?.isOn?.()) === true ? 'auto_apply' : 'apply';
}

/** The mode works on chosen jobs or a chosen candidate (the server then counts every ready job). */
async function workScoped(kind) {
  const selection = (await chrome.storage.local.get('qtsWorkSelection')).qtsWorkSelection;
  return selection?.mode === kind;
}

async function saveWorkReadiness(kind, scoped, answer) {
  const at = Date.now();
  const ready = answer?.kind === kind && Number.isInteger(answer.count) && answer.count >= 0
    ? { kind, scoped, count: answer.count, key: typeof answer.key === 'string' ? answer.key : null, at }
    // An older server does not count: the queues claim as before.
    : { kind, scoped, unsupported: true, at };
  await chrome.storage.session.set({ [WORK_READINESS_KEY]: ready });
  return ready;
}

function shortHash(text) {
  let hash = 5381;
  for (let index = 0; index < text.length; index += 1) hash = ((hash * 33) ^ text.charCodeAt(index)) >>> 0;
  return hash.toString(36);
}

/** What this Chrome itself adds to a claim: its chosen jobs and (Generation) the failed jobs waiting for their next try. */
async function workClaimSignature(kind) {
  const selection = (await chrome.storage.local.get('qtsWorkSelection')).qtsWorkSelection;
  const chosen = selection?.mode === kind ? JSON.stringify([selection.candidateId || null, selection.jobIds || []]) : '';
  const waiting = kind === 'generation' ? (await waitingGenerationJobIds()).sort().join(',') : '';
  return shortHash(`${chosen}|${waiting}`);
}

/**
 * A claim found nothing: the same ready jobs (as the last answer from before the claim saw them)
 * start no other claim, until they change, this Chrome's own choice changes, or 10 minutes pass.
 */
async function noteEmptyWorkClaim(kind, claimSentAt) {
  const readiness = (await chrome.storage.session.get(WORK_READINESS_KEY))[WORK_READINESS_KEY];
  const known = readiness?.kind === kind && !readiness.unsupported && readiness.at <= claimSentAt;
  await chrome.storage.session.set({
    [WORK_EMPTY_CLAIM_KEY_PREFIX + kind]: {
      key: known ? readiness.key : null,
      signature: await workClaimSignature(kind),
      at: Date.now(),
    },
  });
}
self.__qtsWorkReadiness = { noteEmptyClaim: noteEmptyWorkClaim, readyNow: (kind) => workReadyNow(kind) };

/**
 * Whether a queue with nothing running here should claim now, from the heartbeat's last answer: yes
 * when it has jobs this Chrome has not already found empty, and when no answer decides (none since
 * Chrome started, an older server, the mode or the chosen jobs changed since). An answer too old
 * (the heartbeat paused while the Manager is away) waits for the next heartbeat.
 */
async function workReadyNow(kind, now = Date.now()) {
  const emptyKey = WORK_EMPTY_CLAIM_KEY_PREFIX + kind;
  const stored = await chrome.storage.session.get([WORK_READINESS_KEY, emptyKey]);
  const readiness = stored[WORK_READINESS_KEY];
  if (!readiness || readiness.kind !== kind || readiness.unsupported || readiness.scoped !== await workScoped(kind)) return true;
  if (now - readiness.at > WORK_READINESS_FRESH_MS || !(readiness.count > 0)) return false;
  const empty = stored[emptyKey];
  return !(empty && empty.key != null && empty.key === readiness.key
    && now - empty.at < WORK_EMPTY_CLAIM_RECHECK_MS
    && empty.signature === await workClaimSignature(kind));
}

/** The heartbeat found work this Chrome has not found empty: the queue starts, or a queue waiting with jobs open looks now. */
async function startReadyWork(ready) {
  if (!ready || ready.unsupported || !(ready.count > 0) || !(await workReadyNow(ready.kind))) return;
  if (ready.kind === 'generation') {
    await processQueuedGenerationJobs();
    return;
  }
  if (self.__qtsApplyRunner.isQueueRunning()) self.__qtsApplyRunner.wakeApplyQueue?.();
  else await self.__qtsApplyRunner.processApplyQueue();
}

// The settings version this Chrome's copies were last refreshed for (session storage: no page sees it).
const SETTINGS_VERSION_KEY = 'qtsSettingsVersion';

/** The heartbeat's settings version: a new one (or the first since Chrome started) refreshes every copy once. */
async function settingsVersionChanged(version) {
  const known = (await chrome.storage.session.get(SETTINGS_VERSION_KEY))[SETTINGS_VERSION_KEY];
  if (known === version) return;
  await chrome.storage.session.set({ [SETTINGS_VERSION_KEY]: version });
  await Promise.allSettled([
    refreshGlobalTextHighlights(true),
    fetchManagerPageExclusions(),
    refreshManagerJobDetectionUrlRules(),
    fetchManagerExtensionFeatures(),
  ]);
}

/**
 * Tells QTS this Chrome's modes and learns whether "Stop all" was pressed. With a work mode on it also
 * asks how many jobs that mode could take now, and returns that answer (null otherwise, or when the
 * mode was just stopped).
 */
async function sendBrowserHeartbeat() {
  const modes = await browserModes();
  if (!modes.signedIn) return null;
  const readyKind = await workReadyKind(modes);
  const scoped = readyKind ? await workScoped(readyKind) : false;
  // The applications this Chrome holds that are due ride along: one call renews them all (2026-12-20).
  const carried = await self.__qtsApplyRunner?.holdsDue?.().catch(() => []) || [];
  let response;
  try {
    response = await workerApiRequest('POST', '/api/extension/browsers/heartbeat', {
      getJdOn: modes.getJdOn,
      workMode: modes.workMode,
      ...(readyKind ? { ready: readyKind, scoped } : {}),
      ...(carried.length ? { renewals: carried.map(({ plan }) => plan.body) } : {}),
    });
  } finally {
    // (Answered or not: a hold no heartbeat renewed renews itself.)
    if (carried.length) await self.__qtsApplyRunner.holdsAnswered(carried, response?.success === true ? response.renewals : null).catch(() => {});
  }
  if (response.success !== true) {
    // No answer: the queues claim as before rather than wait on a heartbeat that fails.
    if (readyKind) await saveWorkReadiness(readyKind, scoped, null).catch(() => {});
    return null;
  }
  // The alarm's next heartbeat counts from this one, whoever sent it (a mode turned on, QTS opened).
  await self.__qtsIdlePacing.noteCheck('heartbeat').catch(() => {});
  // A highlight, exclusion, URL rule, skip site or feature switch changed: the copies are refreshed.
  if (typeof response.settingsVersion === 'string') {
    settingsVersionChanged(response.settingsVersion).catch((error) => console.warn('[QTS] Could not refresh the settings copies:', error));
  }
  const ready = readyKind ? await saveWorkReadiness(readyKind, scoped, response.ready) : null;
  const stored = await chrome.storage.local.get(STOP_VERSIONS_KEY);
  const previous = stored[STOP_VERSIONS_KEY];
  const current = {
    generation: Number(response.generationStopVersion) || 0,
    apply: Number(response.applyStopVersion) || 0,
  };
  // (Written only when it changed: each local write reaches every open tab's storage listeners.)
  if (previous?.generation !== current.generation || previous?.apply !== current.apply) {
    await chrome.storage.local.set({ [STOP_VERSIONS_KEY]: current });
  }
  if (!previous) return ready;
  const stopped = (modes.workMode === 'generation' && current.generation > previous.generation)
    || (modes.workMode === 'apply' && current.apply > previous.apply);
  if (stopped) {
    await stopWorkSlotLocally();
    const label = modes.workMode === 'generation' ? 'Generation' : 'Apply';
    await notifyWorkStopped(`${label} was stopped from the Jobs page ("Stop all").`);
    return null;
  }
  return ready;
}

async function notifyWorkStopped(message) {
  await showWindowsNotification({
    type: 'basic',
    iconUrl: chrome.runtime.getURL('assets/icon128.png'),
    title: 'QTS',
    message,
  });
}

// ---- Fewer calls when idle (shared/idle-pacing.js) ----
// The 30-second alarms keep ticking, but an idle Chrome skips most ticks: QTS is asked less and
// less often, not at all while the Manager is away from the PC, and after 20 quiet minutes (2 hours
// away) the modes turn off. Work running here is never paced down.

/** Work running in this Chrome: a Generation job, a Cancel being finished, or an application. Never turned off. */
async function isWorkBusy() {
  const stored = await chrome.storage.local.get([EXTENSION_STATUS_KEY, ...GENERATION_LANE_JOB_KEYS]);
  return generationLaneJobIds(stored).length > 0
    || stored[EXTENSION_STATUS_KEY] === 'cancel'
    || self.__qtsApplyRunner?.isBusy?.() === true;
}

/**
 * Whether the checks keep their 30-second pace: work running here, except an application that only
 * waits for a Manager who is away from the PC (2026-11-28). Its job stays held (an hour at a time,
 * apply-runner.js keepAlive), but nothing else is asked until they are back, so the database sleeps.
 */
async function needsFrequentChecks() {
  const stored = await chrome.storage.local.get([EXTENSION_STATUS_KEY, ...GENERATION_LANE_JOB_KEYS]);
  if (generationLaneJobIds(stored).length > 0 || stored[EXTENSION_STATUS_KEY] === 'cancel') return true;
  const apply = self.__qtsApplyRunner;
  if (apply?.isBusy?.() !== true) return false;
  if (apply.isFilling?.() === true) return true;
  return !(await self.__qtsIdlePacing.isAway());
}

/** After 5 idle minutes (2 hours away): the work slot stops the way Cancel does, Get JD turns off, and a notice says so. */
async function turnOffIdleModes(away = false) {
  const modes = await browserModes();
  const names = [
    modes.workMode === 'generation' ? 'Generation' : modes.workMode === 'apply' ? 'Apply' : '',
    modes.getJdOn ? 'Get JD' : '',
  ].filter(Boolean);
  if (modes.workMode !== 'off') await stopWorkSlotLocally();
  if (modes.getJdOn) {
    await chrome.storage.local.set({ [GET_JD_ON_KEY]: false });
    getJdInFlightTabs.clear();
    getJdLastPageByTab.clear();
  }
  if (names.length) {
    const after = away ? 'after 2 hours away from this PC' : 'after 5 minutes with nothing to do';
    await notifyWorkStopped(`${names.join(' and ')} turned off in this Chrome ${after}. Turn it on again in QTS when you need it.`);
  }
}

async function pacedBrowserHeartbeat() {
  // Open work never turns the modes off; only work that needs it keeps the 30-second checks.
  const open = await isWorkBusy();
  if (await self.__qtsIdlePacing.idleTooLong(open)) {
    await turnOffIdleModes(await self.__qtsIdlePacing.isAway());
    return;
  }
  const busy = open && await needsFrequentChecks();
  const ready = await self.__qtsIdlePacing.claimCheck('heartbeat', busy) ? await sendBrowserHeartbeat() : null;
  // The alarm then ticks only as often as the check is due (idle: every 1 or 2 minutes; away: no check).
  await self.__qtsIdlePacing.pacePeriodicAlarm(BROWSER_HEARTBEAT_ALARM, busy);
  // Work ready: the queue starts, or a queue waiting with jobs open looks again now.
  await startReadyWork(ready);
}

/**
 * Whether the Generation queue runs from its alarm or a fresh worker: for a job an earlier worker
 * left, a Cancel to finish, or work the heartbeat says is ready (free lanes claim only then).
 */
async function generationQueueShouldRun() {
  const stored = await chrome.storage.local.get([EXTENSION_STATUS_KEY, GENERATION_PENDING_CANCEL_KEY, ...GENERATION_LANE_JOB_KEYS]);
  if (stored[GENERATION_PENDING_CANCEL_KEY] || stored[EXTENSION_STATUS_KEY] === 'cancel') return true;
  if (!generationLanesInFlight.size && generationLaneJobIds(stored).length) return true;
  if (stored[EXTENSION_STATUS_KEY] !== 'generation') return false;
  return workReadyNow('generation');
}

/** Whether the Apply queue runs from its alarm or a fresh worker: for pages or give-backs an earlier worker left, or ready work. */
async function applyQueueShouldRun() {
  const modes = await browserModes();
  if (modes.workMode !== 'apply') return false;
  if (await self.__qtsApplyRunner.hasWorkToResume?.()) return true;
  const kind = await workReadyKind(modes);
  return Boolean(kind) && await workReadyNow(kind);
}

/**
 * A failed job's next try has come since the last claim that found nothing: Generation knows the time
 * itself, so it claims then even while the Manager is away (failed jobs heal without the Manager).
 */
async function generationRetryDue(now = Date.now()) {
  if ((await chrome.storage.local.get(EXTENSION_STATUS_KEY))[EXTENSION_STATUS_KEY] !== 'generation') return false;
  const emptyKey = WORK_EMPTY_CLAIM_KEY_PREFIX + 'generation';
  const emptyAt = Number((await chrome.storage.session.get(emptyKey))[emptyKey]?.at) || 0;
  return Object.values(await readGenerationRetries())
    .some((entry) => Number(entry?.nextAt) <= now && Number(entry?.nextAt) > emptyAt);
}

async function pacedGenerationQueue() {
  const busy = await needsFrequentChecks();
  const due = await self.__qtsIdlePacing.claimCheck('generation', busy);
  if ((due && await generationQueueShouldRun()) || (!due && await generationRetryDue())) {
    await processQueuedGenerationJobs();
  }
  await self.__qtsIdlePacing.pacePeriodicAlarm(GENERATION_QUEUE_ALARM, busy);
}

async function pacedApplyQueue() {
  const busy = await needsFrequentChecks();
  if (await self.__qtsIdlePacing.claimCheck('apply', busy) && await applyQueueShouldRun()) {
    await self.__qtsApplyRunner.processApplyQueue();
  }
  await self.__qtsIdlePacing.pacePeriodicAlarm(self.__qtsApplyRunner.APPLY_QUEUE_ALARM, busy);
}

/** Every paced alarm ticks as often as its check is due now (after activity, or the Manager leaving or coming back). */
async function paceWorkAlarms() {
  const busy = await needsFrequentChecks();
  for (const name of [BROWSER_HEARTBEAT_ALARM, GENERATION_QUEUE_ALARM, self.__qtsApplyRunner?.APPLY_QUEUE_ALARM]) {
    if (name) await self.__qtsIdlePacing.pacePeriodicAlarm(name, busy);
  }
}

// Activity (a mode turned on, the launcher opened, a page Get JD reads, work done) brings every
// paced alarm back to every 30 seconds at once, as the checks themselves are.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'session' || !changes[self.__qtsIdlePacing.ACTIVITY_KEY]) return;
  paceWorkAlarms().catch(() => {});
});

/** Opening QTS (the popup or the page launcher): not idle, and this Chrome checks for work right away. */
async function checkForWorkNow() {
  await self.__qtsIdlePacing.noteActivity();
  const modes = await browserModes();
  if (!modes.signedIn || (!modes.getJdOn && modes.workMode === 'off')) return;
  const ready = await sendBrowserHeartbeat();
  if ((await browserModes()).workMode !== modes.workMode) return;
  // The queue claims when the answer has ready jobs (or there is no answer), or for work left here;
  // with 0 ready, the heartbeat was the whole check.
  const worthClaiming = !ready || ready.unsupported === true || ready.count > 0;
  if (modes.workMode === 'generation' && (worthClaiming || await generationQueueShouldRun())) {
    await processQueuedGenerationJobs();
  }
  if (modes.workMode === 'apply' && (worthClaiming || await self.__qtsApplyRunner.hasWorkToResume?.())) {
    // A queue already running (jobs open) waits up to 2 minutes for new jobs: opening QTS looks now.
    self.__qtsApplyRunner.wakeApplyQueue?.();
    await self.__qtsApplyRunner.processApplyQueue();
  }
}

// ---- Away from the PC (shared/idle-pacing.js) ----
// No keyboard or mouse for 10 minutes, or the screen locked: no checks (work running here goes on),
// and the alarms slow down. Back at the PC: one heartbeat at once, which starts any ready work.
async function backAtThePc() {
  const modes = await browserModes();
  if (!modes.signedIn || (!modes.getJdOn && modes.workMode === 'off')) return;
  // Coming back counts as activity: checks from every 30 seconds again, and the 20 quiet minutes from now.
  await self.__qtsIdlePacing.noteActivity();
  // Get JD retries that waited while the Manager was away run now.
  await resumeGetJdAutoRetries().catch(() => {});
  await startReadyWork(await sendBrowserHeartbeat());
}

if (self.chrome?.idle?.onStateChanged) {
  try {
    chrome.idle.setDetectionInterval(self.__qtsIdlePacing.AWAY_AFTER_SECONDS);
  } catch {
    // Chrome's 60-second default then; the pacing still asks for 10 minutes (idle-pacing.js isAway).
  }
  chrome.idle.onStateChanged.addListener((state) => {
    (state === 'active' ? backAtThePc() : paceWorkAlarms())
      .catch((error) => console.warn('[QTS] Could not follow whether the Manager is at the PC:', error));
  });
}

async function syncGenerationQueueAlarm() {
  const stored = await chrome.storage.local.get([EXTENSION_STATUS_KEY, ...GENERATION_LANE_JOB_KEYS]);
  const status = stored[EXTENSION_STATUS_KEY];
  if (status === 'generation' || status === 'cancel' || generationLaneJobIds(stored).length) {
    if (!(await chrome.alarms.get(GENERATION_QUEUE_ALARM))) {
      await chrome.alarms.create(GENERATION_QUEUE_ALARM, {
        delayInMinutes: 0.5,
        periodInMinutes: 0.5,
      });
    }
  } else {
    await chrome.alarms.clear(GENERATION_QUEUE_ALARM);
  }
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  // Turning a mode on is activity: the idle back-off starts again from every 30 seconds.
  if (['generation', 'apply'].includes(changes[EXTENSION_STATUS_KEY]?.newValue) || changes[GET_JD_ON_KEY]?.newValue === true) {
    self.__qtsIdlePacing.noteActivity().catch(() => {});
  }
  if (changes[EXTENSION_STATUS_KEY] || changes[GET_JD_ON_KEY] || changes.authExpiresAt) {
    syncBrowserHeartbeatAlarm().catch(() => {});
    self.__qtsApplyRunner?.syncApplyQueueAlarm().catch(() => {});
    // A mode change reaches QTS at once instead of on the next heartbeat.
    if (changes[EXTENSION_STATUS_KEY] || changes[GET_JD_ON_KEY]) sendBrowserHeartbeat().catch(() => {});
  }
  if (!(changes[EXTENSION_STATUS_KEY] || GENERATION_LANE_JOB_KEYS.some((key) => changes[key]))) return;
  syncGenerationQueueAlarm().catch((error) => {
    console.error('[QTS Generation] Could not update the queue alarm:', error);
  });
});

chrome.runtime.onInstalled.addListener((details) => {
  // After an update the work switch (Generation / Apply / Auto Apply) starts off, so a Chrome never resumes
  // work under new rules by itself. Get JD keeps its switch (2026-12-01, the Manager: after a reload the Get
  // JD panel no longer showed): it only reviews the page the Manager opens, and sends nothing by itself.
  if (details?.reason === 'update') {
    chrome.storage.local.set({ [EXTENSION_STATUS_KEY]: null }).catch(() => {});
    // Only the worker reads Get JD's results and the idle pacing, now kept in session storage: the
    // copies earlier versions kept in local storage (sent to every tab on each change) go.
    chrome.storage.local.remove([GET_JD_RESULTS_KEY, ...self.__qtsIdlePacing.LEGACY_LOCAL_KEYS]).catch(() => {});
  }
  syncGenerationQueueAlarm().catch((error) => {
    console.error('[QTS Generation] Could not update the queue alarm:', error);
  });
  self.__qtsCustomGpt?.loadCustomGptConfigFromStorage?.().catch(() => {});
});

let startupRecoveryInFlight = false;
async function recoverWorkOnStartup() {
  if (startupRecoveryInFlight) return;
  startupRecoveryInFlight = true;
  try {
    // Startup runs both queues immediately, without a launcher click. Saved Cancel remains stopped.
    // A fresh worker (Chrome starting, or Chrome waking it for an alarm every few minutes) takes up
    // at once what an earlier one left; it claims new work only when the heartbeat says some is
    // ready, or no answer decides yet (2026-11-27: each wake-up used to claim, unpaced).
    await syncBrowserHeartbeatAlarm();
    await self.__qtsApplyRunner?.syncApplyQueueAlarm();
    await syncGenerationQueueAlarm();
    if (await generationQueueShouldRun()) await processQueuedGenerationJobs();
    if (await applyQueueShouldRun()) await self.__qtsApplyRunner.processApplyQueue();
  } finally {
    startupRecoveryInFlight = false;
  }
}

// Right after the extension is reloaded or updated, Chrome can refuse calls with "No SW" while the
// new worker is still being registered. That is a moment, not a fault: recovery waits and tries
// again (1 s, 3 s, 6 s), and the queue alarm would still pick the work up after that.
const WORKER_NOT_READY = /\bNo SW\b/i;
async function recoverWorkWhenReady(source) {
  for (const waitMs of [0, 1000, 3000, 6000]) {
    if (waitMs) await new Promise((resolve) => setTimeout(resolve, waitMs));
    try {
      await recoverWorkOnStartup();
      return;
    } catch (error) {
      if (!WORKER_NOT_READY.test(String(error?.message || error))) {
        console.error(`[QTS] ${source} recovery will retry on the queue alarm:`, error);
        return;
      }
    }
  }
  console.warn(`[QTS] ${source} recovery: Chrome was still starting this worker; the queue alarm picks the work up.`);
}

self.chrome?.runtime?.onStartup?.addListener(() => {
  recoverWorkWhenReady('Startup');
});
// (2026-12-09) Each time the worker starts: a valid saved pass whose "signed in" mark was lost is kept.
self.__qtsAccountAuth?.restoreSignedInMark?.().catch(() => {});

self.chrome?.alarms?.onAlarm?.addListener((alarm) => {
  if (alarm.name === self.__qtsApplyRunner?.APPLY_QUEUE_ALARM) {
    pacedApplyQueue().catch((error) => console.error('[QTS Apply] Queue worker failed:', error));
    return;
  }
  if (alarm.name === BROWSER_HEARTBEAT_ALARM) {
    pacedBrowserHeartbeat().catch((error) => console.warn('[QTS] Chrome heartbeat failed:', error));
    return;
  }
  if (alarm.name !== GENERATION_QUEUE_ALARM) return;
  pacedGenerationQueue().catch((error) => {
    console.error('[QTS Generation] Queue worker failed:', error);
  });
});

self.__qtsCustomGpt?.loadCustomGptConfigFromStorage?.().catch(() => {});

// The launcher's page scripts, added to a tab that has none: one opened before the extension was
// installed or reloaded, which Chrome leaves without the manifest's content scripts.
// The text highlighter comes along (it keeps one copy per page).
const TOOLBAR_LAUNCHER_FILES = [
  'shared/text-highlighting.js', 'content/text-highlighter.js',
  'shared/get-jd-notifications.js', 'content/page-toast.js', 'content/page-launcher.js',
];

// A message for the tab's launcher, adding its page scripts first when the tab has none.
async function sendToLauncher(tab, message) {
  try {
    return await chrome.tabs.sendMessage(tab.id, message, { frameId: 0 });
  } catch (error) {
    if (!/^https?:/i.test(tab.url || '')) throw error;
    await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [0] }, files: TOOLBAR_LAUNCHER_FILES });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)));
      try {
        return await chrome.tabs.sendMessage(tab.id, message, { frameId: 0 });
      } catch (retryError) {
        if (attempt === 2) throw retryError;
      }
    }
  }
}

async function sendToolbarClick(tab) {
  // Alt+Q (or the icon): on an application's tab (Normal Apply, Auto Apply, a stopped Auto Apply
  // tab) its applying panel is shown or hidden; on any other page, the QTS panel.
  if (await self.__qtsApplyRunner?.toggleOwnedPanel?.(tab.id)) return { ok: true };
  return sendToLauncher(tab, { type: 'QTS_TOOLBAR_ICON_CLICKED' });
}

const toolbarActionSourcesByTab = new Map();
async function runToolbarAction(tab, source) {
  if (tab?.id == null) return { ok: false, error: 'The current tab is unavailable.' };
  const now = Date.now();
  const previous = toolbarActionSourcesByTab.get(tab.id);
  if (previous && previous.source !== source && now - previous.at < 700) return { ok: true, deduplicated: true };
  toolbarActionSourcesByTab.set(tab.id, { source, at: now });
  return sendToolbarClick(tab);
}

// On owned Apply tabs reveal their panel; elsewhere toggle Sign In or the launcher actions.
chrome.action.onClicked.addListener((tab) => {
  if (tab?.id == null) return;
  runToolbarAction(tab, 'native')
    .then((response) => {
      if (response?.ok) return;
      showWindowsNotification({
        type: 'basic',
        iconUrl: chrome.runtime.getURL('assets/icon128.png'),
        title: 'QTS_Startup',
        message: response?.excluded
          ? 'QTS is turned off on this page.'
          : 'QTS could not open on this page.',
      }, `qts-toolbar-${Date.now()}`);
    })
    .catch(() => {
      // A browser page, the web store, or a page that refused the injected scripts.
      showWindowsNotification({
        type: 'basic',
        iconUrl: chrome.runtime.getURL('assets/icon128.png'),
        title: 'QTS_Startup',
        message: /^https?:/i.test(tab.url || '')
          ? 'Reload this page to use QTS.'
          : 'QTS works on web pages. Open a website and click the icon again.',
      }, `qts-toolbar-${Date.now()}`);
    });
});

// ---- Keyboard shortcuts: Alt+G (Get JD) and Alt+H (Highlight), changeable in chrome://extensions/shortcuts ----
const GET_JD_SHORTCUT_COMMAND = 'toggle-get-jd';
const HIGHLIGHT_SHORTCUT_COMMAND = 'toggle-text-highlights';

/** The keys Chrome has for a shortcut now, for example "Alt+G"; '' when it has none. */
async function shortcutKeys(commandName) {
  const commands = await chrome.commands.getAll().catch(() => []);
  return commands.find((command) => command.name === commandName)?.shortcut || '';
}

function notifyFromShortcut(message) {
  showWindowsNotification({
    type: 'basic',
    iconUrl: chrome.runtime.getURL('assets/icon128.png'),
    title: 'QTS_Startup',
    message,
  }, `qts-shortcut-${Date.now()}`);
}

async function toggleGetJdFromShortcut(tab) {
  const shortcut = await shortcutKeys(GET_JD_SHORTCUT_COMMAND);
  // The page's launcher switches Get JD as a click on its Get JD row does, and says so in a toast.
  if (tab?.id != null) {
    const reply = await sendToLauncher(tab, { type: 'QTS_GET_JD_SHORTCUT', shortcut }).catch(() => null);
    if (reply?.ok) return;
  }
  // No launcher on this page (a browser page, or QTS is turned off here): switch it here and say so
  // in a Chrome notification. The daily "Clear applied jobs?" question waits for a start from a page.
  const wasOn = await isGetJdActive();
  const result = wasOn ? await turnGetJdOff(tab?.id) : await turnGetJdOn({ askAppliedCleanup: false });
  const pressAgain = shortcut ? ` Press ${shortcut} to turn it ${wasOn ? 'on again' : 'off'}.` : '';
  notifyFromShortcut(!result.ok
    ? result.error
    : wasOn ? `Get JD is off.${pressAgain}` : `Get JD is on. QTS checks each job page you open.${pressAgain}`);
}

async function toggleHighlightsFromShortcut(tab) {
  const shortcut = await shortcutKeys(HIGHLIGHT_SHORTCUT_COMMAND);
  // The page's launcher opens the Highlight panel as its Highlight button does, or closes it when open.
  const reply = tab?.id != null
    ? await sendToLauncher(tab, { type: 'QTS_HIGHLIGHT_SHORTCUT', shortcut }).catch(() => null)
    : null;
  if (reply?.ok) return;
  // The panel belongs to a web page, so a page without the launcher only gets a notification.
  notifyFromShortcut(reply?.excluded
    ? 'QTS is turned off on this page, so the Highlight panel cannot open here.'
    : `The Highlight panel opens on web pages. Open a website, then ${shortcut ? `press ${shortcut}` : 'use the shortcut'} again.`);
}

const SHORTCUT_RUNS = new Map([
  [GET_JD_SHORTCUT_COMMAND, toggleGetJdFromShortcut],
  [HIGHLIGHT_SHORTCUT_COMMAND, toggleHighlightsFromShortcut],
]);

chrome.commands?.onCommand?.addListener((command, tab) => {
  const run = SHORTCUT_RUNS.get(command);
  if (!run) return;
  run(tab).catch((error) => console.warn(`[QTS] The ${command} shortcut failed:`, error));
});

chrome.tabs.onActivated.addListener(async (activeInfo) => {
  launcherFocus.sync().then(deliverCurrentGetJdNotificationBatch).catch(() => {});
  const tab = await getTab(activeInfo.tabId);
  const onPinnedGpt = await isPinnedGptTab(activeInfo.tabId);
  if (tab?.url && !onPinnedGpt && (await isAutoApplyArmed())) {
    maybeDetectApplyMethodOnOpen(activeInfo.tabId, tab.url);
    runDetectForActiveTab(activeInfo.tabId).catch(() => {});
    prefetchTabContext(activeInfo.tabId).catch(() => {});
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'loading') {
    lastAutoDetectKeyByTab.delete(tabId);
    lastAutoPipelineKeyByTab.delete(tabId);
    lastApplyMethodDetectKeyByTab.delete(tabId);
    return;
  }

  const url = changeInfo.url || tab.url;
  if (!url || !isExtractablePageUrl(url)) return;
  if (changeInfo.status === 'complete') {
    if (tab.active) launcherFocus.sync().then(deliverCurrentGetJdNotificationBatch).catch(() => {});
    (async () => {
      if (await isAutoApplyArmed()) maybeDetectApplyMethodOnOpen(tabId, url);
      maybeTrackAutoOpen(tabId, url);
    })().catch(() => {});
  }
});

// Get JD: the page each tab last loaded (its document and when), for a page that changes its own
// address just after loading.
const getJdReadyByTab = new Map();
const getJdUrlRestarts = new Map();
const GET_JD_SETTLE_MS = 15000;

/**
 * A job page that changes its own address just after loading (tracking parameters, a router
 * settling), while Get JD is still reading it: that read stops ("the page changed") and nothing
 * else would start one, so the tab never shows its Get JD panel. Then it is read again, once or
 * twice, on the new address. Only the same document, within 15 s of loading, and only while no
 * result is shown yet; clicking from job to job in a list later still starts nothing.
 */
async function restartGetJdAfterUrlChange(details) {
  const ready = getJdReadyByTab.get(details.tabId);
  if (!ready || !details.documentId || ready.documentId !== details.documentId) return;
  // The same job at a new address (only tracking parameters or the #part changed): the result
  // already read goes with it, so the page keeps its panel. Another job (a list's next one) never.
  const sameJob = (a, b) => self.__qtsJobPageDetection.normalizeIdentityUrl(a) === self.__qtsJobPageDetection.normalizeIdentityUrl(b);
  const carryOver = async () => {
    const shown = (await chrome.storage.session.get([GET_JD_RESULTS_KEY]))[GET_JD_RESULTS_KEY]?.[String(details.tabId)];
    if (!shown?.pageUrl || shown.pageUrl === details.url || ['processing', 'cancelled'].includes(shown.status) || !sameJob(shown.pageUrl, details.url)) return false;
    if ((await getTab(details.tabId))?.url !== details.url) return false;
    const moved = { ...shown, pageUrl: details.url, updatedAt: Date.now() };
    // (Saved without a second entry in the Get JD history; the page gets it as its result.)
    await saveGetJdResult(details.tabId, moved, false);
    chrome.tabs.sendMessage(details.tabId, { type: 'QTS_GET_JD_RESULT_UPDATED', result: moved }, { frameId: 0 }).catch(() => {});
    return true;
  };
  if (await carryOver()) return;
  if (Date.now() - ready.at > GET_JD_SETTLE_MS) return;
  if ((getJdUrlRestarts.get(details.documentId) || 0) >= 2 || !(await isGetJdActive())) return;
  getJdUrlRestarts.set(details.documentId, (getJdUrlRestarts.get(details.documentId) || 0) + 1);
  const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const storedResult = async () => (await chrome.storage.session.get([GET_JD_RESULTS_KEY]))[GET_JD_RESULTS_KEY]?.[String(details.tabId)];
  const pageKey = `${details.documentId}:${details.url}`;
  // The read for the old address may still be starting (or under way): it stops first (its own
  // checks), then this one starts. A read that lost the race for the tab is tried again.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await sleepMs(1000);
    for (let waited = 0; getJdInFlightTabs.has(details.tabId) && waited < 20000; waited += 250) await sleepMs(250);
    const tab = await getTab(details.tabId);
    if (!tab || tab.url !== details.url || getJdInFlightTabs.has(details.tabId) || !(await isGetJdActive())) return;
    // The read for the old address finished after all (the same job): its result moves here.
    if (await carryOver()) return;
    const stored = await storedResult();
    // A result already shown (for this address, or the old one finished before it changed): left as it is.
    if (stored && stored.status !== 'cancelled' && (stored.status !== 'processing' || stored.pageUrl === details.url)) return;
    if (getJdLastPageByTab.get(details.tabId) === pageKey) getJdLastPageByTab.delete(details.tabId);
    await processGetJdPage(details.tabId, details.url, details.documentId);
    const after = await storedResult();
    if (after?.pageUrl === details.url && after.status !== 'cancelled') return;
  }
}

// Get JD starts once the page HTML is ready instead of waiting for every image and ad;
// detection then waits for the content to settle.
// Chrome wakes the worker for every navigation event of every frame. These listeners use only
// http and https pages, so Chrome is told to send just those: blank, data: and blob: frames (ads,
// widgets) no longer wake the worker. Each listener still checks for the main frame itself.
const WEB_PAGE_EVENTS = { url: [{ schemes: ['http', 'https'] }] };

chrome.webNavigation.onDOMContentLoaded.addListener((details) => {
  if (details.frameId !== 0) return;
  if (details.documentLifecycle && details.documentLifecycle !== 'active') return;
  if (!isExtractablePageUrl(details.url)) return;
  if (details.documentId) getJdReadyByTab.set(details.tabId, { documentId: details.documentId, at: Date.now() });
  getJdNavigation.handle('ready', details).catch((error) => {
    console.error('[QTS Get JD] Could not process the loaded page:', error);
  });
  retryEarlyGetJd(details);
}, WEB_PAGE_EVENTS);

// Back/forward-cache restores can omit DOMContentLoaded. The same persisted admission deduplicates
// this completion fallback against the normal ready event.
chrome.webNavigation.onCompleted.addListener((details) => {
  if (details.frameId !== 0 || !isExtractablePageUrl(details.url)) return;
  getJdNavigation.handle('ready', details).catch(() => {});
  retryEarlyGetJd(details);
}, WEB_PAGE_EVENTS);

// Manual-mode job detection can start while a page is still loading; its existing delay remains 2 s.
const GET_JD_EARLY_START_MS = 2000;
// Pages read early (documentId), and early reads that found no job, read again once the page is ready.
const getJdEarlyStarted = new Set();
const getJdEarlyRetry = new Map();
function retryEarlyGetJd(details) {
  const pending = getJdEarlyRetry.get(details.tabId);
  if (!pending || pending.documentId !== details.documentId || pending.url !== details.url) return;
  getJdEarlyRetry.delete(details.tabId);
  processGetJdPage(details.tabId, details.url, details.documentId).catch(() => {});
}

const getJdEarlyUrlCheckByTab = new Map();
function isLikelyDirectJobUrl(value) {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    const path = url.pathname.toLowerCase();
    if (/^(?:[^.]+\.)?(?:linkedin\.com|indeed\.[a-z.]+|greenhouse\.io|greenhouse\.com|lever\.co|ashbyhq\.com|smartrecruiters\.com|workable\.com|myworkdayjobs\.com|myworkdaysite\.com)$/.test(host)) {
      if ([...url.searchParams.keys()].some((key) => /^(?:id|jobid|job_id|job|jid|gh_jid|jk|vjk|currentjobid|posting_id|postingid|reqid|req_id|requisitionid|requisition_id|vacancyid|vacancy_id|position_id|positionid|opening_id|openingid)$/i.test(key))) return true;
      if (/\/jobs\/view\/[\w-]*\d{6,}|\/jobs\/\d+|[/-](?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[/-]|$)/i.test(path)) return true;
    }
    if ([...url.searchParams.keys()].some((key) => /^(?:id|jobid|job_id|job|jid|gh_jid|jk|vjk|currentjobid|posting_id|postingid|reqid|req_id|requisitionid|requisition_id|vacancyid|vacancy_id|position_id|positionid|opening_id|openingid)$/i.test(key))) return true;
    if (/[/-][0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:[/-]|$)|\/(?:job|jobs|position|positions|role|roles|careers?|vacancy|vacancies|opening|openings)[/-][^/?#]+(?:[/-]\d{3,}|\d{6,})/i.test(path)) return true;
    if (/\/(?:job|jobs|position|positions|role|roles|careers?|vacancy|vacancies|opening|openings)\/[^/?#]*(?:engineer|developer|designer|manager|analyst|specialist|architect|scientist|consultant|administrator|coordinator|officer|director|lead|intern|technician|support)/i.test(path)) return true;
    return false;
  } catch { return false; }
}
function cancelGetJdEarlyUrlCheck(tabId) {
  getJdEarlyUrlCheckByTab.delete(tabId);
}
function scheduleGetJdEarlyUrlDuplicateCheck(details) {
  if (!isExtractablePageUrl(details.url) || isChatGptHostUrl(details.url) || isRedirectPage(details.url) || !isLikelyDirectJobUrl(details.url)) return;
  cancelGetJdEarlyUrlCheck(details.tabId);
  const normalizedUrl = self.__qtsJobPageDetection.normalizeIdentityUrl(details.url);
  const key = `${details.documentId || details.url}:${normalizedUrl}`;
  getJdEarlyUrlCheckByTab.set(details.tabId, key);
  (async () => {
    const tab = await getTab(details.tabId);
    if (!tab?.id || tab.url !== details.url || !(await isGetJdActive())) return;
    if (await isWorkflowTab(details.tabId, tab) || await isPageBlockedForManager(details.url) || await isGetJdSkipSite(details.url)) return;
    const precheck = await workerApiRequest('POST', '/api/extension/get-jd/check', {
      scope: 'global',
      job: { jobUrl: details.url, jobTitle: '', company: '' },
    }, { timeoutMs: 20000 });
    if (getJdEarlyUrlCheckByTab.get(details.tabId) !== key) return;
    if (!precheck || precheck.success !== true || precheck.skip !== true) {
      getJdEarlyUrlCheckByTab.delete(details.tabId);
      return;
    }
    const current = await getTab(details.tabId);
    if (!current?.id || current.url !== details.url || !(await isGetJdActive())) {
      getJdEarlyUrlCheckByTab.delete(details.tabId);
      return;
    }
    await saveGetJdResult(details.tabId, {
      tabId: details.tabId,
      pageUrl: details.url,
      runId: `early-url:${details.documentId || Date.now()}:${details.tabId}`,
      pageTitle: current.title || '',
      sessionOwner: self.__qtsGetJdNotifications.sessionKey(await chrome.storage.local.get(['authExpiresAt', 'qtsSessionUser'])),
      status: 'duplicate',
      pageOnly: true,
      message: 'Already in QTS Jobs or Bids. Skipped.',
      updatedAt: Date.now(),
      classification: null,
    });
    if (getJdEarlyUrlCheckByTab.get(details.tabId) !== key) return;
    await showGetJdDone(details.tabId, details.url, 'Already in QTS Jobs or Bids. Skipped.', 'info');
    if (getJdEarlyUrlCheckByTab.get(details.tabId) !== key) return;
    getJdEarlyUrlCheckByTab.delete(details.tabId);
    await closeConfirmedGetJdDuplicate(details.tabId, details.url);
  })().catch((error) => console.warn('[QTS Get JD] Early URL duplicate check failed:', error));
}

chrome.webNavigation.onCommitted.addListener((details) => {
  if (details.frameId !== 0) return;
  // Opening or navigating to another page cancels stale Get JD work and pending result close.
  cancelGetJdEarlyUrlCheck(details.tabId);
  cancelGetJdClose(details.tabId).catch(() => {});
  scheduleGetJdEarlyUrlDuplicateCheck(details);
  getJdNavigation.handle('committed', details).catch(() => {});
  if (isExtractablePageUrl(details.url) && details.documentId) {
    setTimeout(() => {
      // Ready already: the normal start has run.
      if (getJdReadyByTab.get(details.tabId)?.documentId === details.documentId) return;
      getTab(details.tabId).then(async (tab) => {
        if (tab?.url !== details.url) return;
        // Manual mode only: Gemini mode reads the whole JD after the page has finished loading.
        if ((await readGetJdModeCached()) !== 'manual') return;
        getJdEarlyStarted.add(details.documentId);
        if (getJdEarlyStarted.size > 200) getJdEarlyStarted.delete(getJdEarlyStarted.values().next().value);
        getJdNavigation.handle('ready', { ...details, timeStamp: Date.now() }).catch(() => {});
      }).catch(() => {});
    }, GET_JD_EARLY_START_MS);
  }
  if (!isExtractablePageUrl(details.url)) return;
  if (isChatGptHostUrl(details.url)) return;
  injectedExtractorTabs.delete(details.tabId);
  (async () => {
    if (!(await isAutoApplyArmed())) return;
    injectExtractors(details.tabId).catch(() => {});
    if (details.transitionQualifiers?.includes('reload') || details.transitionType === 'reload') {
      lastAutoDetectKeyByTab.delete(details.tabId);
      lastApplyMethodDetectKeyByTab.delete(details.tabId);
    }
    maybeDetectApplyMethodOnOpen(details.tabId, details.url);
  })().catch(() => {});
}, WEB_PAGE_EVENTS);

chrome.webNavigation.onHistoryStateUpdated.addListener((details) => {
  if (details.frameId !== 0) return;
  cancelGetJdEarlyUrlCheck(details.tabId);
  scheduleGetJdEarlyUrlDuplicateCheck(details);
  if (!/^https?:/i.test(details.url || '')) return;
  notifyPageUrlAccess(details.tabId, details.url).catch((error) => {
    console.warn('[QTS extension] Could not apply URL exclusions after navigation:', error);
  });
  if (!isExtractablePageUrl(details.url)) return;
  restartGetJdAfterUrlChange(details).catch((error) => console.warn('[QTS Get JD] Could not read the page again after its address changed:', error));
  // Standalone SPA navigation is not a Get JD trigger (only the page settling its own address, above).
  (async () => {
    if (await isAutoApplyArmed()) maybeDetectApplyMethodOnOpen(details.tabId, details.url);
    maybeTrackAutoOpen(details.tabId, details.url);
  })().catch(() => {});
}, WEB_PAGE_EVENTS);

chrome.windows.onFocusChanged.addListener((windowId) => launcherFocus.sync(windowId).catch(() => {}));
// Dragging a tab between windows can change ownership without a normal activation event.
chrome.tabs.onAttached.addListener(() => launcherFocus.sync().catch(() => {}));
chrome.tabs.onDetached.addListener(() => launcherFocus.sync().catch(() => {}));
chrome.windows.onRemoved.addListener((windowId) => launcherFocus.removeWindow(windowId).catch(() => {}));
chrome.tabs.onRemoved.addListener((tabId) => {
  cancelGetJdEarlyUrlCheck(tabId);
  // The page's Get JD panel (its draft, progress and result) lives only while the tab is open.
  forgetGetJdResult(tabId).catch(() => {});
  getJdNavigation.remove(tabId).catch(() => {});
  cancelGetJdClose(tabId).catch(() => {});
  getJdLastPageByTab.delete(tabId);
  getJdReadyByTab.delete(tabId);
  launcherFocus.removeTab(tabId).catch(() => {});
});
// On worker restart only restore UI ownership. No Get JD scan is scheduled.
launcherFocus.sync().catch(() => {});
deliverCurrentGetJdNotificationBatch().catch((error) => {
  console.warn('[QTS Get JD] Could not restore the live notification summary:', error);
});
getJdNavigation.restore().catch(() => {});

// Where each tab's page was opened from, for the job's source site (Bids): the tab whose link
// opened it, or the page before it in the same tab. Redirect pages are skipped; typed, pasted and
// bookmarked addresses have none, and QTS's own tabs are left out. The server turns it into the
// site's main address (src/server/jobs/source-site.ts).
const TAB_SOURCES_KEY = 'qtsTabSources';
const REDIRECT_HOSTS = /^(?:lnkd\.in|t\.co|bit\.ly|l\.facebook\.com|lm\.facebook\.com|out\.reddit\.com)$/i;
let tabSourcesWrite = Promise.resolve();

function updateTabSource(tabId, change) {
  tabSourcesWrite = tabSourcesWrite.then(async () => {
    const stored = (await chrome.storage.session.get(TAB_SOURCES_KEY))[TAB_SOURCES_KEY] || {};
    const next = change(stored[tabId] || { source: null, last: null });
    if (next) stored[tabId] = next;
    else delete stored[tabId];
    await chrome.storage.session.set({ [TAB_SOURCES_KEY]: stored });
  }).catch(() => {});
  return tabSourcesWrite;
}

function isRedirectPage(url) {
  try {
    const page = new URL(url);
    return REDIRECT_HOSTS.test(page.hostname)
      || (/\/(?:redir|redirect|url|out)\b/i.test(page.pathname) && /[?&](?:url|u|q|target|dest)=/i.test(page.search));
  } catch {
    return true;
  }
}

/** The page a tab's job was opened from, or null when it is not known (typed, pasted, QTS's own). */
async function tabOpenedFrom(tabId) {
  await tabSourcesWrite;
  const entry = ((await chrome.storage.session.get(TAB_SOURCES_KEY))[TAB_SOURCES_KEY] || {})[tabId];
  const source = entry?.source || null;
  if (!source || await isQtsSite(source)) return null;
  return source;
}

chrome.webNavigation.onCommitted.addListener((details) => {
  if (details.frameId !== 0 || !/^https?:/i.test(details.url || '')) return;
  const redirected = (details.transitionQualifiers || []).some((qualifier) => qualifier === 'server_redirect' || qualifier === 'client_redirect');
  updateTabSource(details.tabId, (entry) => {
    let source = entry.source;
    if (!redirected) {
      if (details.transitionType === 'link' || details.transitionType === 'form_submit') {
        // A link in the same tab: the page before it (unless that was a redirect page).
        if (entry.last && !isRedirectPage(entry.last)) source = entry.last;
      } else if (details.transitionType !== 'reload') {
        // Typed, pasted, a bookmark, history, the start page: nothing opened it.
        source = null;
      }
    }
    return { source, last: details.url };
  });
}, WEB_PAGE_EVENTS);

// Ownership passes to tabs opened from a workflow's tab or in a workflow's window.
chrome.webNavigation.onCreatedNavigationTarget.addListener((details) => {
  tabOwnership.inherit(details.tabId, { sourceTabId: details.sourceTabId }).catch(() => {});
  // A link that opened a new tab: the source is the page it was clicked on.
  (async () => {
    if (await tabOwnership.ownerOf(details.sourceTabId)) return;
    const opener = await getTab(details.sourceTabId);
    if (!/^https?:/i.test(opener?.url || '')) return;
    await updateTabSource(details.tabId, () => ({ source: opener.url, last: null }));
  })().catch(() => {});
});
chrome.tabs.onCreated.addListener((tab) => {
  if (tab.id == null) return;
  getJdNavigation.created(tab).catch(() => {});
  tabOwnership.inherit(tab.id, { sourceTabId: tab.openerTabId ?? null, windowId: tab.windowId }).catch(() => {});
});
chrome.tabs.onReplaced.addListener((addedTabId, removedTabId) => {
  tabOwnership.replaceTab(addedTabId, removedTabId).catch(() => {});
});
chrome.windows.onRemoved.addListener((windowId) => {
  tabOwnership.releaseWindow(windowId).catch(() => {});
});

chrome.tabs.onRemoved.addListener((tabId) => {
  toolbarActionSourcesByTab.delete(tabId);
  tabOwnership.releaseTab(tabId).catch(() => {});
  chrome.storage.session.get(LAUNCHER_OPEN_TABS_KEY).then((stored) => {
    const tabs = stored[LAUNCHER_OPEN_TABS_KEY];
    if (!tabs?.[tabId]) return;
    delete tabs[tabId];
    return chrome.storage.session.set({ [LAUNCHER_OPEN_TABS_KEY]: tabs });
  }).catch(() => {});
  updateTabSource(tabId, () => null);
  lastAutoDetectKeyByTab.delete(tabId);
  capturePanelOpenPromisesByTab.delete(tabId);
  lastAutoPipelineKeyByTab.delete(tabId);
  lastApplyMethodDetectKeyByTab.delete(tabId);
  autoPipelineInFlight.delete(tabId);
  injectedExtractorTabs.delete(tabId);
  extractorInjectInFlight.delete(tabId);
  detectGenerationByTab.delete(tabId);
  getJdFinishedPageByTab.delete(tabId);
  removeDetectedJobForTab(tabId).catch(() => {});
  removeApplyTemplateForTab(tabId).catch(() => {});
  removeDiscoveryCheckpointForTab(tabId).catch(() => {});
  chrome.storage.local.get([GPT_TAB_STORAGE_KEY], (stored) => {
    if (stored[GPT_TAB_STORAGE_KEY] === tabId) {
      chrome.storage.local.remove(GPT_TAB_STORAGE_KEY);
    }
  });
});

async function openCapturePanel(tabId, { toggle = false } = {}) {
  const jobTabId = await resolveJobTabIdForCapture(tabId);
  if (!jobTabId) {
    throw new Error('Open a regular webpage before opening the QTS panel.');
  }
  const tab = await getTab(jobTabId);
  if (!tab?.url || !isExtractablePageUrl(tab.url)) {
    throw new Error('QTS cannot open on this browser page.');
  }

  const pendingOpen = capturePanelOpenPromisesByTab.get(jobTabId);
  if (pendingOpen) return pendingOpen;

  const opening = (async () => {
    lastSourceTabId = jobTabId;
    await chrome.storage.local.set({ [JOB_SOURCE_TAB_STORAGE_KEY]: jobTabId });
    await chrome.scripting.executeScript({
      target: { tabId: jobTabId },
      files: [CAPTURE_PANEL_FILE],
    });
    const result = await chrome.tabs.sendMessage(jobTabId, {
      type: toggle ? 'QTS_TOGGLE_CAPTURE_PANEL' : 'QTS_SHOW_CAPTURE_PANEL',
      tabId: jobTabId,
    });
    if (!result?.ok) {
      throw new Error(result?.error || 'QTS panel did not respond.');
    }
    if (await isAutoApplyArmed()) {
      runDetectForActiveTab(jobTabId).catch(() => {});
      prefetchTabContext(jobTabId).catch(() => {});
    }
  })();
  capturePanelOpenPromisesByTab.set(jobTabId, opening);
  try {
    return await opening;
  } finally {
    if (capturePanelOpenPromisesByTab.get(jobTabId) === opening) {
      capturePanelOpenPromisesByTab.delete(jobTabId);
    }
  }
}

// MV3 may wake a restored worker without delivering onStartup (including unpacked extensions).
// Recover from durable state on every new worker instance; queue guards prevent duplicate work.
recoverWorkWhenReady('Worker');
