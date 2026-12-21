const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const extensionRoot = path.resolve(__dirname, '..');

test('the page launcher is the only user entry point', () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(extensionRoot, 'manifest.json'), 'utf8'),
  );
  const scripts = manifest.content_scripts.flatMap((entry) => entry.js || []);
  assert.ok(manifest.content_scripts.some((entry) => entry.run_at === 'document_start'));
  const serviceWorker = fs.readFileSync(
    path.join(extensionRoot, 'background', 'service-worker.js'),
    'utf8',
  );

  assert.ok(scripts.includes('content/page-launcher.js'));
  assert.ok(scripts.includes('content/text-highlighter.js'));
  assert.ok(scripts.includes('shared/page-exclusions.js'));
  assert.ok(serviceWorker.includes("'../shared/job-detection-url-rules.js'"));
  assert.ok(scripts.includes('shared/text-highlighting.js'));
  assert.ok(
    scripts.indexOf('shared/page-exclusions.js')
      < scripts.indexOf('content/page-launcher.js'),
  );
  assert.ok(
    scripts.indexOf('shared/text-highlighting.js')
      < scripts.indexOf('content/text-highlighter.js'),
  );
  assert.ok(serviceWorker.includes("'../shared/page-exclusions.js'"));
  assert.equal(manifest.action.default_popup, undefined);
  // The toolbar icon only forwards to the page launcher; it never opens a popup of its own.
  assert.ok(serviceWorker.includes('chrome.action.onClicked.addListener'));
  assert.ok(serviceWorker.includes("type: 'QTS_TOOLBAR_ICON_CLICKED'"));
  // The launcher shows the QTS logo from the extension (chrome.runtime.getURL in page-launcher.js).
  assert.ok(manifest.web_accessible_resources.some((entry) => (
    entry.resources || []
  ).includes('assets/account-logo.png')));
  assert.ok(fs.existsSync(path.join(extensionRoot, 'assets', 'account-logo.png')));
  // The old launcher image may remain in the source tree, but it is never referenced by shipped code.
  const legacyLauncher = 'assets/wys-launcher.png';
  assert.equal(scripts.some((script) => script.includes(legacyLauncher)), false);
  assert.equal(manifest.web_accessible_resources.some((entry) => (entry.resources || []).includes(legacyLauncher)), false);
  const launcher = fs.readFileSync(
    path.join(extensionRoot, 'content', 'page-launcher.js'),
    'utf8',
  );
  const review = fs.readFileSync(
    path.join(extensionRoot, 'content', 'get-jd-review.js'),
    'utf8',
  );
  const highlighter = fs.readFileSync(
    path.join(extensionRoot, 'content', 'text-highlighter.js'),
    'utf8',
  );
  assert.ok(launcher.includes('initializeQtsPageLauncherOnce().catch'));
  assert.ok(launcher.includes('hasValidExtensionContext'));
  assert.ok(launcher.includes("if (document.readyState !== 'loading') initializePageLauncherAfterLoad();"));
  assert.ok(launcher.includes("else document.addEventListener('DOMContentLoaded', initializePageLauncherAfterLoad, { once: true })"));
  // The Get JD panel opens once the page can be used, as the job is read as soon as its text shows.
  assert.ok(review.includes("if (document.readyState !== 'loading') initializeGetJdReviewAfterLoad();"));
  assert.ok(review.includes("else document.addEventListener('DOMContentLoaded', initializeGetJdReviewAfterLoad, { once: true })"));
  // Highlights start as soon as the script runs (278c2e4: open job pages are highlighted after sign-in).
  assert.ok(highlighter.includes('\nstartPageTextHighlighterAfterLoad();'));
  // The launcher waits as a tab on the right edge, without endless animations; its actions open as a docked panel.
  assert.ok(launcher.includes('.pick-count.is-loading { animation: qts-pick-pulse 1.2s ease-in-out infinite; }'));
  assert.ok(launcher.includes("document.documentElement?.setAttribute('data-qts-menu-docked', open ? 'true' : 'false')"));
  // Signed out, the launcher is hidden and the toolbar icon toggles the Sign In card.
  assert.ok(launcher.includes('.launcher:not(.signed-in) { display: none; }'));
  assert.ok(launcher.includes("launcher.classList.toggle('signed-in', signedIn)"));
  assert.ok(launcher.includes("message?.type === 'QTS_TOOLBAR_ICON_CLICKED'"));
  assert.match(launcher, /if \(signInForm.hidden\) showSignInForm\(\);\r?\n\s*else hideSignInForm\(\);/);
  assert.equal(launcher.includes("launcher.classList.toggle('loading'"), false);
});

test('Get JD monitoring uses the non-Gemini duplicate check', () => {
  const serviceWorker = fs.readFileSync(
    path.join(extensionRoot, 'background', 'service-worker.js'),
    'utf8',
  );
  const launcher = fs.readFileSync(
    path.join(extensionRoot, 'content', 'page-launcher.js'),
    'utf8',
  );

  assert.ok(serviceWorker.includes("'/api/extension/get-jd/check'"));
  assert.equal(serviceWorker.includes('requestGeminiJson'), false);
  assert.ok(serviceWorker.includes('await getJdNavigation.enable()'));
  assert.ok(serviceWorker.includes("message: 'Get JD is on. QTS checks each job page you open.'"));
  assert.ok(launcher.includes("active ? `Cancel ${defaultLabel}` : defaultLabel"));
  assert.ok(launcher.includes("document.documentElement?.getAttribute('data-qts-get-jd-docked') === 'true'"));
  assert.ok(launcher.includes("attributeFilter: ['data-qts-get-jd-docked', 'data-qts-apply-docked']"));
  assert.ok(launcher.includes('.launcher { position: fixed; top: 50%; right: 0;'));
  assert.ok(launcher.includes('.launcher.get-jd-active { right: min(384px, 48vw); }'));
  // The actions in order: Get JD, Generation, Apply, Custom, Highlight, Site Setting, then Sign Out.
  const order = ["'get_jd', 'Get JD'", "'generation', 'Generation'", "'apply', 'Apply'", "'custom', 'Custom'",
    "'text_highlights', 'Highlight'", "'page_exclusions', 'Site Setting'", "'session', 'Sign In'"].map((entry) => launcher.indexOf(entry));
  assert.ok(order.every((index, i) => index > 0 && (i === 0 || index > order[i - 1])));
  assert.ok(serviceWorker.includes("[EXTENSION_STATUS_KEY]: 'cancel'"));
  assert.ok(launcher.includes("'Sign In'"));
  assert.ok(launcher.includes("'Sign Out'"));
});

test('Get JD supports Super-selected manual and Gemini matching flows', () => {
  const serviceWorker = fs.readFileSync(path.join(extensionRoot, 'background', 'service-worker.js'), 'utf8');
  const apiWorker = fs.readFileSync(path.join(extensionRoot, 'shared', 'api-worker.js'), 'utf8');
  assert.ok(apiWorker.includes("path === '/api/extension/get-jd/mode'"));
  assert.ok(apiWorker.includes("path === '/api/extension/get-jd'"));
  assert.ok(serviceWorker.includes("modeResult.mode === 'gemini'"));
  assert.ok(serviceWorker.includes('pageText,'));
  assert.ok(serviceWorker.includes("JOB_PAGE_TEXT_FILE = 'shared/job-page-text.js'"));
  assert.ok(serviceWorker.includes('globalThis.__qtsReadJobPageText?.()'));
  assert.ok(!serviceWorker.includes('bodyHtml'));
  assert.ok(serviceWorker.includes("geminiResult.classification?.isJobPage !== true"));
  assert.ok(serviceWorker.includes("result.classification?.isRemote !== true"));
  assert.ok(serviceWorker.includes('isJobPage: result.classification.isJobPage'));
  assert.ok(serviceWorker.includes('isRemote: result.classification.isRemote'));
  assert.equal(serviceWorker.includes('passesJobPolicy'), false);
  const saveRoute = fs.readFileSync(
    path.join(extensionRoot, '..', 'src', 'app', 'api', 'extension', 'get-jd', 'save', 'route.ts'),
    'utf8',
  );
  const evaluationRoute = fs.readFileSync(
    path.join(extensionRoot, '..', 'src', 'app', 'api', 'extension', 'get-jd', 'route.ts'),
    'utf8',
  );
  const reviewPanel = fs.readFileSync(
    path.join(extensionRoot, 'content', 'get-jd-review.js'),
    'utf8',
  );
  assert.ok(saveRoute.includes('!isGetJdEvaluationAccepted(readEvaluationDecision(body))'));
  assert.ok(evaluationRoute.includes('if (!classification.isJobPage)'));
  assert.ok(evaluationRoute.includes('if (!classification.isRemote)'));
  assert.ok(evaluationRoute.includes('jobUrl: pageUrl'));
  assert.ok(evaluationRoute.includes('classification.job.reason'));
  assert.equal(evaluationRoute.includes('passesJobPolicy'), false);
  assert.ok(reviewPanel.includes("currentResult.classification?.isRemote === true"));
  assert.ok(reviewPanel.includes("'Eligibility reason'"));
  assert.equal(reviewPanel.includes('passesJobPolicy'), false);
  assert.ok(serviceWorker.includes('matchingProfileIds'));
});

test('Get JD applies Manager URL blocks, then settled job-page detection, before duplicate checks', () => {
  const serviceWorker = fs.readFileSync(
    path.join(extensionRoot, 'background', 'service-worker.js'),
    'utf8',
  );
  const completedPageIndex = serviceWorker.indexOf('async function processGetJdPage(');
  const blockedRuleIndex = serviceWorker.indexOf(
    'if (await isPageBlockedForManager(url)) {',
    completedPageIndex,
  );
  const detectionIndex = serviceWorker.indexOf(
    'const detection = await detectGetJdJobPage(tabId, url, pageKey);',
    blockedRuleIndex,
  );
  const extractionIndex = serviceWorker.indexOf(
    'const extraction = await extractJobFromTab(tabId, { requireCompany: false });',
    detectionIndex,
  );
  const duplicateCheckIndex = serviceWorker.indexOf("workerApiRequest('POST', '/api/extension/get-jd/check'", completedPageIndex);

  assert.ok(completedPageIndex >= 0);
  assert.ok(blockedRuleIndex > completedPageIndex);
  assert.ok(detectionIndex > blockedRuleIndex);
  assert.ok(extractionIndex > detectionIndex);
  assert.ok(duplicateCheckIndex > detectionIndex);
  assert.ok(duplicateCheckIndex < extractionIndex);
  assert.equal(serviceWorker.includes('classifyJobPageEvidence({'), false);
  assert.equal(serviceWorker.includes("status: 'not_job_page'"), false);
  assert.ok(serviceWorker.includes("msg.type === 'CHECK_EXTENSION_PAGE_ALLOWED'"));
  assert.ok(serviceWorker.includes("workerApiRequest('GET', '/api/extension/job-detection-url-rules')"));
  // Only a tab printing PDFs is excluded (shared/chrome-pdf.js); Manager URL blocks stop Get JD only.
  assert.ok(serviceWorker.includes('excluded: self.__qtsChromePdf.isPrintTab(sender.tab.id),'));
  assert.equal(serviceWorker.includes('__qtsPageExclusions.shouldSkipPage'), false);
  assert.equal(serviceWorker.includes('function isIgnoredSite('), false);
  assert.equal(serviceWorker.includes("const ignored = new Set(["), false);
  assert.equal(serviceWorker.includes("await processGetJdPage(tabId, url, 'complete');"), false);
  const domReadyListener = serviceWorker.slice(serviceWorker.indexOf('chrome.webNavigation.onDOMContentLoaded.addListener'));
  assert.ok(domReadyListener.slice(0, 600).includes("getJdNavigation.handle('ready', details)"));
  assert.ok(serviceWorker.includes("chrome.tabs.sendMessage(tabId, { type: 'QTS_NOT_JOB_PAGE' }"));
  assert.ok(serviceWorker.includes('func: waitForPageToSettleInPage'));
  const committedListener = serviceWorker.slice(
    serviceWorker.indexOf('chrome.webNavigation.onCommitted.addListener'),
    serviceWorker.indexOf('chrome.webNavigation.onHistoryStateUpdated.addListener'),
  );
  assert.equal(committedListener.includes('processGetJdPage('), false);
  assert.equal(committedListener.includes('maybePrewarmCustomGptOnJobPage('), false);
});

test('Manager URL rule CRUD is permission-gated and scoped to its owner', () => {
  const serviceWorker = fs.readFileSync(
    path.join(extensionRoot, 'background', 'service-worker.js'),
    'utf8',
  );
  const launcher = fs.readFileSync(
    path.join(extensionRoot, 'content', 'page-launcher.js'),
    'utf8',
  );
  const featureRoute = fs.readFileSync(
    path.join(extensionRoot, '..', 'src', 'app', 'api', 'extension', 'features', 'me', 'route.ts'),
    'utf8',
  );
  const exclusionsRoute = fs.readFileSync(
    path.join(extensionRoot, '..', 'src', 'app', 'api', 'extension', 'page-exclusions', 'route.ts'),
    'utf8',
  );
  const exclusionItemRoute = fs.readFileSync(
    path.join(extensionRoot, '..', 'src', 'app', 'api', 'extension', 'page-exclusions', '[exclusionId]', 'route.ts'),
    'utf8',
  );

  assert.ok(launcher.includes("type: 'CHECK_EXTENSION_PAGE_ALLOWED'"));
  assert.ok(launcher.includes('managerPanel.openManagerSettings(panel, response.tabId, {'));
  assert.equal(launcher.includes('highlight-panel'), false);
  assert.ok(launcher.includes("'page-exclusions'"));
  const review = fs.readFileSync(
    path.join(extensionRoot, 'content', 'get-jd-review.js'),
    'utf8',
  );
  assert.ok(review.includes('buildManagerSettingsView'));
  assert.ok(review.includes('chrome?.runtime?.id'));
  assert.ok(review.includes('managerSettingsOpen'));
  assert.ok(review.includes('data-settings-view="text-highlights"'));
  assert.ok(review.includes('data-settings-view="page-exclusions"'));
  assert.ok(review.includes('manager-brand-header'));
  assert.ok(review.includes('manager-settings-color-options'));
  assert.ok(review.includes('data-highlight-preview'));
  assert.ok(review.includes('manager-settings-rule-edit'));
  assert.equal(review.includes('managerSettingsFrame'), false);
  assert.equal(review.includes("chrome.runtime.getURL('popup/popup.html')"), false);
  assert.ok(review.includes("type: 'MANAGE_GLOBAL_TEXT_HIGHLIGHT'"));
  assert.ok(serviceWorker.includes("'/api/extension/page-exclusions'"));
  assert.ok(featureRoute.includes('canManagePageExclusions'));
  assert.ok(exclusionsRoute.includes('managerCanManagePageExclusions(manager.id)'));
  const jobDetectionRoute = fs.readFileSync(
    path.join(extensionRoot, '..', 'src', 'app', 'api', 'extension', 'job-detection-url-rules', 'route.ts'),
    'utf8',
  );
  const jobDetectionItemRoute = fs.readFileSync(
    path.join(extensionRoot, '..', 'src', 'app', 'api', 'extension', 'job-detection-url-rules', '[ruleId]', 'route.ts'),
    'utf8',
  );
  const managerSettings = fs.readFileSync(
    path.join(extensionRoot, '..', 'src', 'app', 'settings', 'super-admin-tabs.tsx'),
    'utf8',
  );
  assert.ok(jobDetectionRoute.includes('managerCanManageJobDetectionUrlRules(manager.id)'));
  assert.ok(jobDetectionRoute.includes('export async function POST'));
  assert.ok(jobDetectionItemRoute.includes('export async function PUT'));
  assert.ok(jobDetectionItemRoute.includes('export async function DELETE')  );
  assert.ok(jobDetectionItemRoute.includes('eq(extensionJobDetectionUrlRules.managerId, manager.id)'));
  assert.ok(exclusionsRoute.includes('export async function POST'));
  assert.ok(exclusionItemRoute.includes('export async function PUT'));
  assert.ok(exclusionItemRoute.includes('export async function DELETE'));
  assert.ok(exclusionItemRoute.includes('eq(extensionPageExclusions.managerId, manager.id)'));
  assert.ok(serviceWorker.includes("msg.type === 'ADD_MANAGER_PAGE_EXCLUSION'"));
  assert.ok(serviceWorker.includes("msg.type === 'UPDATE_MANAGER_PAGE_EXCLUSION'"));
  assert.ok(serviceWorker.includes("msg.type === 'DELETE_MANAGER_PAGE_EXCLUSION'"));
  assert.ok(serviceWorker.includes("msg.type === 'ADD_MANAGER_JOB_DETECTION_URL_RULE'"));
  assert.ok(serviceWorker.includes("msg.type === 'UPDATE_MANAGER_JOB_DETECTION_URL_RULE'"));
  assert.ok(serviceWorker.includes("msg.type === 'DELETE_MANAGER_JOB_DETECTION_URL_RULE'"));
  // Settings shows one switch per Manager; the switch saves through the Super-Admin-only action.
  const settingSwitches = fs.readFileSync(
    path.join(extensionRoot, '..', 'src', 'app', 'settings', 'manager-settings.tsx'),
    'utf8',
  );
  assert.ok(managerSettings.includes('on={manager.canManageJobDetectionUrlRules} setting="jobDetectionUrls"'));
  assert.ok(settingSwitches.includes('jobDetectionUrls: { action: updateManagerJobDetectionUrlAccessAction,'));
  assert.ok(serviceWorker.includes('isManagerBlockedUrl'));
  assert.ok(serviceWorker.includes('isPageDetectedAsJobForManager'));
  assert.equal(serviceWorker.includes('countPageDetectionKeywordMatches'), false);
  assert.ok(serviceWorker.includes('__qtsJobPageDetection.evaluateJobPage(snapshot)'));
  assert.ok(serviceWorker.includes("msg.type === 'UPDATE_MANAGER_PAGE_EXCLUSION'"));
  const popup = fs.readFileSync(
    path.join(extensionRoot, 'popup', 'popup.js'),
    'utf8',
  );
  assert.ok(popup.includes('!managerExtensionFeatures.canManagePageExclusions'));
  assert.ok(popup.includes('!managerExtensionFeatures.canManageJobDetectionUrlRules'));
});

test('Manager blocked URL rules update UI and workflows across SPA navigation', () => {
  const serviceWorker = fs.readFileSync(
    path.join(extensionRoot, 'background', 'service-worker.js'),
    'utf8',
  );
  const launcher = fs.readFileSync(
    path.join(extensionRoot, 'content', 'page-launcher.js'),
    'utf8',
  );
  const review = fs.readFileSync(
    path.join(extensionRoot, 'content', 'get-jd-review.js'),
    'utf8',
  );
  const highlighter = fs.readFileSync(
    path.join(extensionRoot, 'content', 'text-highlighter.js'),
    'utf8',
  );
  const navigationHandler = serviceWorker.slice(
    serviceWorker.indexOf('chrome.webNavigation.onHistoryStateUpdated.addListener'),
  );

  assert.ok(navigationHandler.indexOf('notifyPageUrlAccess') < navigationHandler.indexOf('if (!isExtractablePageUrl'));
  assert.ok(serviceWorker.includes('changes[JOB_DETECTION_URL_RULES_STORAGE_KEY]'));
  assert.ok(serviceWorker.includes('refreshLauncherForManagerJobRules'));
  assert.ok(serviceWorker.includes("type: 'QTS_PAGE_URL_CHANGED'"));
  assert.ok(launcher.includes("message?.type !== 'QTS_PAGE_URL_CHANGED'"));
  assert.ok(review.includes("message?.type !== 'QTS_PAGE_URL_CHANGED'"));
  assert.ok(highlighter.includes("message?.type !== 'QTS_PAGE_URL_CHANGED'"));
  assert.ok(launcher.includes('initializeQtsPageLauncherOnce().catch'));
  assert.ok(review.includes('initializeGetJdReview().catch'));
});

test('shared text highlights run independently of site and manager URL exclusions', () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(extensionRoot, 'manifest.json'), 'utf8'),
  );
  const highlighter = fs.readFileSync(
    path.join(extensionRoot, 'content', 'text-highlighter.js'),
    'utf8',
  );

  assert.ok(manifest.content_scripts.some((entry) => (
    entry.matches?.includes('<all_urls>')
    && entry.js?.includes('content/text-highlighter.js')
  )));
  assert.equal(highlighter.includes('CHECK_EXTENSION_PAGE_ALLOWED'), false);
  assert.equal(highlighter.includes('__qtsPageExclusions'), false);
  assert.ok(highlighter.includes("'authExpiresAt'"));
  assert.ok(highlighter.includes('changes.authExpiresAt'));
});

test('Generation launcher shows a document icon and can cancel an active run', () => {
  const launcher = fs.readFileSync(
    path.join(extensionRoot, 'content', 'page-launcher.js'),
    'utf8',
  );
  const serviceWorker = fs.readFileSync(
    path.join(extensionRoot, 'background', 'service-worker.js'),
    'utf8',
  );
  const cancelAllRoute = fs.readFileSync(
    path.join(extensionRoot, '..', 'src', 'app', 'api', 'extension', 'generation', 'cancel-all', 'route.ts'),
    'utf8',
  );
  const claimRoute = fs.readFileSync(
    path.join(extensionRoot, '..', 'src', 'app', 'api', 'extension', 'generation', 'claim', 'route.ts'),
    'utf8',
  );
  const releaseRoute = fs.readFileSync(
    path.join(extensionRoot, '..', 'src', 'app', 'api', 'extension', 'generation', 'release', 'route.ts'),
    'utf8',
  );
  const manifest = JSON.parse(fs.readFileSync(path.join(extensionRoot, 'manifest.json'), 'utf8'));

  assert.ok(launcher.includes("['generation', 'Generation', 'generation', 'generation']"));
  assert.ok(launcher.includes("generation: ['M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z'"));
  assert.ok(launcher.includes("button.dataset.modeAction = active ? (action === 'get_jd' ? 'cancel_get_jd' : 'cancel_status') : action"));
  assert.ok(serviceWorker.includes("'/api/extension/generation/cancel-all'"));
  assert.ok(serviceWorker.includes("'/api/extension/generation/heartbeat'"));
  assert.equal(serviceWorker.includes("'/api/extension/generation/queue'"), false);
  assert.equal(serviceWorker.includes('Generation must be started from a job page.'), false);
  assert.ok(serviceWorker.includes('Checking the oldest eligible saved job'));
  assert.ok(serviceWorker.includes('pinned: true'));
  // ChatGPT gets three minutes per answer; an error ("This response couldn't load") closes the tab
  // and resends once in a fresh pinned tab; an unusable answer gets one follow-up; failed jobs retry
  // while Generation stays on without a persisted failure count.
  assert.ok(serviceWorker.includes('const GENERATION_ANSWER_MAX_WAIT_MS = 5 * 60 * 1000;'));
  assert.ok(serviceWorker.includes('while (Date.now() - startedAt < GENERATION_ANSWER_MAX_WAIT_MS)'));
  assert.ok(serviceWorker.includes("response couldn['’]t load"));
  assert.ok(serviceWorker.includes("if ((!closed && error?.name !== 'ChatGptPageError') || attempt > 0) throw error;"));
  const askSource = serviceWorker.slice(
    serviceWorker.indexOf('async function askGenerationChatGpt'),
    serviceWorker.indexOf('async function runGenerationForTab'),
  );
  assert.ok(askSource.includes('await chrome.tabs.remove(chatTab.id)'));
  assert.ok(askSource.includes('const created = await inGenerationSendTurn(() => acquireGenerationChatGptTab(lane));'));
  assert.ok(askSource.includes('chatTab.id = created.id;'));
  assert.equal(askSource.includes('chrome.tabs.reload'), false);
  assert.ok(serviceWorker.includes('await runGenerationForTab(jobTabId, queuedJob, chatTab);'));
  assert.ok(serviceWorker.includes('if (!unusable || followUps > 0 || !correctionRequired)'));
  // A failed job is retried by itself later (10 min, 30 min, 1 h, then every 2 h) while the queue
  // moves on: nothing is recorded on the server.
  assert.ok(serviceWorker.includes('It will retry automatically at'));
  assert.equal(serviceWorker.includes('failuresThisRun'), false);
  // Every job gets a fresh ChatGPT chat, and a slow or blocked ChatGPT page gets up to two
  // reloads. No job page is opened: the prompt uses the saved job.
  assert.ok(serviceWorker.includes('const GENERATION_JOBS_PER_CHATGPT_TAB = 5;'));
  assert.ok(serviceWorker.includes('const CHATGPT_LOAD_TIMEOUT_MS = 30 * 1000;'));
  assert.ok(serviceWorker.includes('const CHATGPT_RELOADS = 2;'));
  assert.ok(serviceWorker.includes('async function getManagerChatGptUrl()'));
  assert.ok(serviceWorker.includes('url: chatGptUrl,'));
  assert.equal(serviceWorker.includes('startNewChatGptChat(chatTab.id'), false);
  assert.ok(serviceWorker.includes("await tabOwnership.ownerOf(tab.id, tab.windowId) === 'generation'"));
  const queueSource = serviceWorker.slice(serviceWorker.indexOf('async function processQueuedGenerationJobs'));
  assert.ok(queueSource.includes('await ensureChatGptReady(chatTab.id);'));
  assert.equal(queueSource.includes('url: queuedJob.jobUrl,'), false);
  assert.equal(queueSource.includes('await waitForTabSettled(jobTabId);'), false);
  // The claim skips only the jobs waiting for their next try.
  assert.ok(queueSource.includes('excludedJobIds: waitingJobIds'));
  assert.ok(queueSource.includes('const retryAt = await scheduleGenerationRetry(queuedJob.id, reason);'));
  assert.ok(queueSource.includes('await clearGenerationRetry(queuedJob.id);'));
  assert.equal(serviceWorker.includes('failuresThisRun'), false);
  assert.ok(serviceWorker.includes('notifyGenerationManager'));
  assert.ok(serviceWorker.includes('ACTIVE_GENERATION_JOB_KEY'));
  assert.ok(serviceWorker.includes('removeQueuedGenerationDownloads(downloadIds)'));
  // Cancel all lets go of the holds only: the jobs stay ready.
  assert.ok(cancelAllRoute.includes('.set({ generationLeaseExpiresAt: null })'));
  assert.equal(cancelAllRoute.includes('generationStatus: "cancelled"'), false);
  assert.equal(cancelAllRoute.includes('status: sql`case when'), false);
  assert.equal(cancelAllRoute.includes('resumeLocalPath: sql`case when'), false);
  assert.ok(manifest.permissions.includes('notifications'));
  assert.ok(releaseRoute.includes('.set({ generationLeaseExpiresAt: null })'));
  assert.equal(releaseRoute.includes('generationStatus: "queued"'), false);
  assert.ok(/asc\(jobs\.createdAt\),\s*asc\(jobs\.id\),?\s*\)/.test(claimRoute));
  // Custom jobs first, by any Chrome (all on one PC); this Chrome's own custom jobs before others'.
  assert.ok(claimRoute.includes("(${jobs.customKind} is not null or coalesce(${jobs.jobUrl}, '') ~* ${LINKEDIN_JOB_URL}) desc"));
  assert.ok(claimRoute.includes('(${jobs.pinnedBrowserId} = ${browser.id}) desc nulls last'));
  assert.ok(claimRoute.includes('isNotNull(jobs.customKind)'), 'a run for chosen jobs still takes Custom jobs');
  assert.equal(claimRoute.includes('jobs.status'), false);
  // No JD matching note: an active candidate (not blocked) with enough experience can be generated.
  assert.equal(claimRoute.includes('MatchingNote'), false);
  assert.ok(claimRoute.includes('isNull(users.blockedAt)'));
  assert.ok(claimRoute.includes('hasEligibleExperienceCount()'));
  assert.ok(claimRoute.includes('isNull(jobs.resumeLocalPath)'));
  // Any job not generated yet and not held by a Chrome; the claim writes only the hold.
  assert.ok(claimRoute.includes('ne(jobs.generationStatus, "completed")'));
  assert.ok(claimRoute.includes('generationFree(now)'));
  assert.equal(claimRoute.includes('generationAttemptCount'), false);
  assert.equal(claimRoute.includes('generationStatus: "processing"'), false);
  // Two jobs per Chrome (2026-12-20), each in its own ChatGPT tab: fixed, not the Manager's old
  // number; an extension that does not say it runs several (parallel: true) gets one.
  assert.equal(claimRoute.includes('generationParallelLimit'), false);
  assert.ok(claimRoute.includes('(body as Record<string, unknown>).parallel === true'));
  assert.ok(claimRoute.includes('runsSeveral ? GENERATION_TABS_PER_CHROME : 1'));
  assert.ok(claimRoute.includes('>= parallelLimit'));
  assert.ok(serviceWorker.includes('parallel: true,'));
  assert.ok(serviceWorker.includes('startFreeGenerationLanes'));
});

test('Generation records nothing until the files are downloaded: a failed, cancelled or interrupted job stays ready', () => {
  const routeSource = (name) => fs.readFileSync(
    path.join(extensionRoot, '..', 'src', 'app', 'api', 'extension', 'generation', name, 'route.ts'),
    'utf8',
  );
  const schema = fs.readFileSync(path.join(extensionRoot, '..', 'src', 'db', 'schema.ts'), 'utf8');
  const jobActions = fs.readFileSync(path.join(extensionRoot, '..', 'src', 'app', 'jobs', 'actions.ts'), 'utf8');

  const hold = fs.readFileSync(path.join(extensionRoot, '..', 'src', 'server', 'generation', 'generation-hold.ts'), 'utf8');
  // The complete route's checks and save, shared with the QTS plugin's save (2026-12-21).
  const sharedSave = fs.readFileSync(path.join(extensionRoot, '..', 'src', 'server', 'generation', 'save-generation-result.ts'), 'utf8');
  assert.ok(routeSource('complete').includes('saveGenerationResult('));
  assert.ok(schema.includes('"cancelled",'));
  assert.ok(jobActions.length > 0);
  for (const name of ['cancel', 'fail', 'complete', 'release', 'cancel-all']) {
    assert.equal(/generationStatus: "(cancelled|failed|queued|processing)"/.test(routeSource(name)), false, name);
  }
  assert.equal(/generationStatus: "(cancelled|failed|queued|processing)"/.test(sharedSave), false, 'shared save');
  // The heartbeat renews the hold only (its reply still says "processing", as the extension expects).
  assert.ok(routeSource('heartbeat').includes('.set({ generationLeaseExpiresAt: holdUntil(now) })'));
  assert.ok(routeSource('fail').includes('.delete(generationRuns)'));
  assert.ok(sharedSave.includes('db.delete(generationRuns)'));
  assert.ok(routeSource('finalize').includes('generationStatus: "completed"'));
  assert.ok(hold.includes('GENERATION_HOLD_MS = 5 * 60 * 1000'));
  assert.ok(routeSource('queue').includes('row.generationStatus !== "completed"'));
  assert.equal(jobActions.includes('generationAttemptCount'), false);
  assert.equal(routeSource('fail').includes('generationAttemptCount'), false);
  assert.ok(routeSource('fail').includes('ready: true'));
  assert.ok(routeSource('status').includes('job.heldUntil > new Date() ? "processing" : "ready"'));
});

test('queued Generation recovers from restarts, lost finalize responses, and sign-out', () => {
  const worker = fs.readFileSync(path.join(extensionRoot, 'background', 'service-worker.js'), 'utf8');
  const queueLoop = worker.slice(
    worker.indexOf('async function processQueuedGenerationJobs()'),
    worker.indexOf('self.chrome?.runtime?.onStartup'),
  );
  const signOutBranch = worker.slice(
    worker.indexOf("if (action === 'sign_out')"),
    worker.indexOf("if (action === 'cancel_status')"),
  );
  const heartbeat = worker.slice(
    worker.indexOf('async function ensureQueuedGenerationIsActive(jobId'),
    worker.indexOf('async function readQueuedGenerationStatus(jobId)'),
  );

  assert.ok(queueLoop.indexOf('await recoverInterruptedGeneration()') < queueLoop.indexOf("'/api/extension/generation/claim'"));
  assert.ok(queueLoop.indexOf("if (serverStatus === 'completed')") < queueLoop.indexOf('removeQueuedGenerationDownloads(downloadIds)'));
  assert.ok(queueLoop.includes('!deliveryUnknown'));
  assert.ok(signOutBranch.indexOf("'/api/extension/generation/release'") < signOutBranch.indexOf('clearAuth'));
  assert.ok(heartbeat.includes('result._httpStatus === 409) throw generationCancelledError()'));
  assert.ok(heartbeat.includes('GENERATION_HEARTBEAT_GRACE_MS'));
  assert.equal(worker.includes("throw new Error('Generation cancelled.')"), false);
});

test('queued Generation prompts use saved job and profile data only', () => {
  const repositoryRoot = path.join(extensionRoot, '..');
  const startRoute = fs.readFileSync(
    path.join(repositoryRoot, 'src', 'app', 'api', 'extension', 'generation', 'start', 'route.ts'),
    'utf8',
  );
  const schema = fs.readFileSync(path.join(repositoryRoot, 'src', 'db', 'schema.ts'), 'utf8');
  const jobsPage = fs.readFileSync(
    path.join(repositoryRoot, 'src', 'app', 'jobs', 'page.tsx'),
    'utf8',
  );
  const actions = fs.readFileSync(
    path.join(repositoryRoot, 'src', 'app', 'jobs', 'actions.ts'),
    'utf8',
  );

  assert.ok(startRoute.includes('jobUrl: normalizeJobUrl(savedJob.jobUrl)'));
  assert.ok(startRoute.includes('jobDescription: savedJob.description'));
  // The JD matching note is gone: Generation needs an active candidate, never a note.
  assert.equal(startRoute.includes('jdMatching'), false);
  assert.equal(actions.includes('jdMatching'), false);
  assert.ok(startRoute.includes('isNull(users.blockedAt)'));
  assert.ok(startRoute.includes('educations'));
  assert.ok(startRoute.includes('experiences'));
  assert.equal(startRoute.includes('readGenerationJob'), false);
  assert.ok(schema.includes('generationAttemptCount: integer("generation_attempt_count")'));
  assert.equal(actions.includes('Reset is available only after both Generation attempts fail.'), false);
  assert.equal(actions.includes('generationAttemptCount: 0'), false);
  assert.equal(jobsPage.includes('generationAttemptCount: jobs.generationAttemptCount'), false);
});

test('Generation distinguishes generated documents from delivered files', () => {
  const repositoryRoot = path.join(extensionRoot, '..');
  const schema = fs.readFileSync(path.join(repositoryRoot, 'src', 'db', 'schema.ts'), 'utf8');
  // The complete route's checks and save live in the module it shares with the QTS plugin.
  const completeRoute = fs.readFileSync(
    path.join(repositoryRoot, 'src', 'server', 'generation', 'save-generation-result.ts'),
    'utf8',
  );
  const finalizeRoute = fs.readFileSync(
    path.join(repositoryRoot, 'src', 'app', 'api', 'extension', 'generation', 'finalize', 'route.ts'),
    'utf8',
  );
  const pdfPage = fs.readFileSync(path.join(repositoryRoot, 'src', 'app', 'pdf', 'page.tsx'), 'utf8');

  assert.ok(schema.includes('"delivered"'));
  assert.ok(completeRoute.includes('status: completed ? "completed" : "failed"'));
  assert.ok(completeRoute.includes('jobDescription: generationRuns.jobDescription'));
  assert.equal(completeRoute.includes('readText(body.jobDescription'), false);
  assert.ok(finalizeRoute.includes('.set({ status: "delivered"'));
  assert.ok(finalizeRoute.includes('db.batch(['));
  // The Resume page no longer lists saved Generation runs, so it must not query them at all.
  assert.equal(pdfPage.includes('generationRuns'), false);
});

test('Get JD review lists candidates and reports per-candidate saves', () => {
  const serviceWorker = fs.readFileSync(
    path.join(extensionRoot, 'background', 'service-worker.js'),
    'utf8',
  );
  const review = fs.readFileSync(
    path.join(extensionRoot, 'content', 'get-jd-review.js'),
    'utf8',
  );
  const profilesRoute = fs.readFileSync(
    path.join(extensionRoot, '..', 'src', 'app', 'api', 'extension', 'get-jd', 'profiles', 'route.ts'),
    'utf8',
  );
  const duplicateCheckRoute = fs.readFileSync(
    path.join(extensionRoot, '..', 'src', 'app', 'api', 'extension', 'get-jd', 'check', 'route.ts'),
    'utf8',
  );
  const duplicateHelper = fs.readFileSync(
    path.join(extensionRoot, '..', 'src', 'server', 'jobs', 'get-jd-jobs.ts'),
    'utf8',
  );
  const autoSavedJobRoute = fs.readFileSync(
    path.join(extensionRoot, '..', 'src', 'app', 'api', 'extension', 'get-jd', 'auto-saved-jobs', '[jobId]', 'route.ts'),
    'utf8',
  );
  const apiWorker = fs.readFileSync(
    path.join(extensionRoot, 'shared', 'api-worker.js'),
    'utf8',
  );
  const evaluationRoute = fs.readFileSync(
    path.join(extensionRoot, '..', 'src', 'app', 'api', 'extension', 'get-jd', 'route.ts'),
    'utf8',
  );

  assert.ok(profilesRoute.includes('getExtensionManager(request)'));
  assert.ok(profilesRoute.includes('eq(users.parentUserId, manager.id)'));
  assert.ok(duplicateCheckRoute.includes('categoryName: categories.name'));
  assert.ok(review.includes('result.profiles || []'));
  assert.equal(review.includes("type: 'GET_MANAGER_CANDIDATE_PROFILES'"), false);
  assert.ok(review.includes('position: fixed; inset: 0 0 0 auto'));
  assert.ok(review.includes('width: min(384px, 48vw)'));
  assert.ok(review.includes('padding-right: min(384px, 48vw)'));
  assert.ok(review.includes("extensionStatus !== 'get_jd'"));
  assert.ok(review.includes('data-qts-get-jd-docked'));
  assert.ok(review.includes("panel.classList.add('is-visible')"));
  assert.ok(review.includes("panel.classList.remove('is-visible')"));
  assert.ok(review.includes('transition: padding-right .28s'));
  assert.ok(review.includes('profile-skeleton'));
  assert.ok(review.includes('profilesLoaded = true'));
  assert.ok(review.includes('managerSettingsOpen'));
  // The review opens only when asked (Review under Get JD in the QTS panel), never by itself.
  assert.ok(review.includes('visible && reviewOpen && profilesLoaded && extensionStatus === \'get_jd\''));
  assert.ok(review.includes('openReview() {'));
  assert.ok(review.includes('!profilesLoaded'));
  assert.ok(review.includes('Loading your candidate accounts...'));
  assert.ok(review.includes('prefers-reduced-motion: reduce'));
  assert.ok(review.includes('if (!sessionIsValid(stored))'));
  assert.ok(review.includes('result.classification.matchingProfileIds'));
  assert.ok(serviceWorker.includes('selectionModified: true'));
  // Candidates who work at the company now are not actionable either.
  assert.ok(serviceWorker.includes('const actionableProfiles = profiles.filter((profile) => !GET_JD_FIXED_STATES.has(getJdProfileState(profile)))'));
  assert.ok(serviceWorker.includes("status: 'complete'"));
  // Locked accounts stay checked; a candidate working at the company now stays unchecked.
  assert.ok(review.includes('checkbox.checked = locked || (!worksHere(profile) && selectedIds.has(profile.id))'));
  assert.ok(review.includes('checkbox.disabled = !selectionEnabled || locked'));
  assert.ok(review.includes("has_job: 'Has this job · uncheck to remove'"));
  assert.ok(review.includes("applied: 'Applied (in Bids)'"));
  assert.ok(review.includes("elements.heading.textContent = 'Save result'"));
  assert.ok(review.includes('Successfully saved to ${candidates(savedCount)}'));
  assert.ok(review.includes("if (result.inBids) return 'Already applied — this job is in your Bids.';"));
  assert.ok(review.includes("if (result.inJobs) return 'Already added — this job is in your Jobs list.';"));
  assert.ok(review.includes('result.toastMessage || jobPresenceMessage(result)'));
  assert.ok(evaluationRoute.includes('insertGetJdJob(jobToSave)'));
  assert.equal(evaluationRoute.includes('updateExistingGetJdJobDetails(jobToSave)'), false);
  const detailUpdater = duplicateHelper.slice(
    duplicateHelper.indexOf('export async function updateExistingGetJdJobDetails'),
  );
  // Job details are shared across Managers: empty fields fill on every row of the same job.
  assert.equal(detailUpdater.includes('eq(jobs.managerId, job.managerId)'), false);
  assert.ok(detailUpdater.includes('sameJobCondition(jobs, keys)'));
  assert.equal(detailUpdater.includes('eq(jobs.candidateId, job.candidateId)'), false);
  assert.ok(evaluationRoute.includes('autoSavedProfileIds: [...autoSavedProfileIds]'));
  assert.ok(serviceWorker.includes('autoSavedProfileIds,'));
  // Unchecking a saved account removes it on Save, by row id, through the guarded route.
  assert.ok(serviceWorker.includes("getJdProfileState(profile) === 'has_job' && !checked.has(profile.id)"));
  assert.ok(serviceWorker.includes("'/api/extension/get-jd/job-accounts/${encodeURIComponent(rowId)}'".replace(/'/g, '`')));
  assert.equal(serviceWorker.includes('uncheckedAutoSavedJobs'), false);
  assert.ok(autoSavedJobRoute.includes('removeGetJdJobAccount(manager.id, jobId, { autoSavedOnly: true })'));
  const remover = duplicateHelper.slice(duplicateHelper.indexOf('export async function removeGetJdJobAccount'));
  assert.ok(remover.includes('eq(jobs.autoSavedByGetJd, true)'));
  assert.ok(remover.includes('eq(jobs.managerId, managerId)'));
  assert.ok(remover.includes('sql`not ${generationHeldSql()}`'));
  assert.ok(apiWorker.includes(String.raw`get-jd\/job-accounts\/`));
  assert.ok(review.includes("profile.autoSaved === true ? 'Saved automatically' : ''"));
  assert.equal(serviceWorker.includes('result.exists === true || result.allCandidatesAssigned === true'), false);
  assert.ok(serviceWorker.includes(".filter((profile) => getJdProfileState(profile) !== 'available')"));
  assert.ok(duplicateCheckRoute.includes('findGetJdDuplicateDetails('));
  assert.ok(duplicateHelper.includes('.from(jobs)'));
  assert.ok(duplicateHelper.includes('.from(bids)'));
  assert.ok(duplicateHelper.includes('jobStatus: row.status'));
  assert.ok(duplicateHelper.includes('kind: row.status === "applied" ? "applied" : "job_list"'));
});

test('manager job rows support safe manual edits and deletion', () => {
  const jobsPage = fs.readFileSync(
    path.join(extensionRoot, '..', 'src', 'app', 'jobs', 'page.tsx'),
    'utf8',
  );
  const actions = fs.readFileSync(
    path.join(extensionRoot, '..', 'src', 'app', 'jobs', 'actions.ts'),
    'utf8',
  );
  const actionState = fs.readFileSync(
    path.join(extensionRoot, '..', 'src', 'app', 'record-action-state.ts'),
    'utf8',
  );
  // The row buttons, and the edit window that loads when Edit is clicked.
  const forms = ['record-forms.tsx', 'record-edit-dialog.tsx']
    .map((file) => fs.readFileSync(path.join(extensionRoot, '..', 'src', 'app', 'components', file), 'utf8'))
    .join('\n');

  assert.ok(jobsPage.includes('<JobEditAction'));
  assert.ok(jobsPage.includes('<JobDeleteAction'));
  // (2026-12-03) No per-row Queue / Cancel / Retry button: Generation takes eligible jobs by itself.
  assert.equal(jobsPage.includes('<JobGenerationQueueAction'), false);
  assert.ok(jobsPage.includes('label: "Name"'));
  assert.ok(jobsPage.includes('label: "Job title"'));
  assert.equal(jobsPage.includes('label: "Résumé"'), false, 'resume status is shown in the existing status badge, not a separate column');
  assert.ok(jobsPage.includes('target="_blank"'));
  assert.ok(actions.includes('export async function updateJobAction'));
  assert.ok(actions.includes('eq(jobs.managerId, manager.id)'));
  assert.ok(actions.includes('eq(users.parentUserId, manager.id)'));
  assert.ok(actions.includes('description: description || null'));
  assert.ok(forms.includes('label="Job description"'));
  assert.ok(forms.includes('updateJobAction'));
  assert.ok(forms.includes('deleteJobAction'));
  assert.ok(actionState.includes('export const initialRecordState'));
  assert.equal(actions.includes('export const initialRecordState'), false);
  assert.ok(actions.includes('generationStatus, "processing"'));
  assert.ok(actions.includes('revalidatePath("/jobs")'));
  assert.ok(actions.includes('Job deleted. Refresh the page if it is still visible.'));
  assert.ok(forms.includes('aria-label={`Edit ${record.title}`}'));
  assert.ok(forms.includes('ariaLabel={`Delete ${record.title}`}'));
  assert.ok(forms.includes('role="alertdialog"'));
  assert.ok(forms.includes('This action cannot be undone.'));
  assert.equal(forms.includes('window.confirm('), false);
  assert.ok(forms.includes('Pencil'));
  assert.equal(forms.includes('"Reset Generation"'), false);
  assert.ok(forms.includes('size-9 shrink-0 items-center justify-center'));
});

test('each Manager rotates through their own prompts and every template, with a default fallback', () => {
  const repositoryRoot = path.join(extensionRoot, '..');
  const read = (...parts) => fs.readFileSync(path.join(repositoryRoot, ...parts), 'utf8');
  const resolver = read('src', 'server', 'generation', 'manager-prompt.ts');
  const managerActions = read('src', 'app', 'prompts', 'actions.ts');
  const workspaceShell = read('src', 'app', 'components', 'app-shell.tsx');
  const workspaceClient = read('src', 'app', 'components', 'workspace-shell-client.tsx');

  // The Manager's own prompts, the one used longest ago first, then Super Admin's default.
  assert.ok(resolver.includes('where prompt.owner_manager_id = ${managerId}::uuid'));
  assert.ok(resolver.includes('and prompt.archived_at is null'));
  assert.ok(resolver.includes('where owner_manager_id is null'));
  assert.ok(resolver.includes('and is_default'));
  // Every template rotates, read from the Manager's past runs.
  assert.ok(resolver.includes('from unnest(${pdfTemplatesInNumberOrder}::text[]) with ordinality'));
  assert.ok(!resolver.includes('category_id'));
  // Managers create, edit and delete only their own prompts.
  assert.ok(managerActions.includes('ownerManagerId: actor.id'));
  assert.ok(managerActions.includes('archiveManagerPrompt({ promptGroupId, ownerManagerId: actor.id })'));
  assert.ok(!workspaceShell.includes('prompt_mode'));
  assert.ok(workspaceClient.includes('{ label: "Prompts", href: "/prompts"'));
  assert.ok(workspaceClient.includes('const [sidebarCollapsed, setSidebarCollapsed] = useState(false)'));
});

test('prompt versions are kept, deleting archives, and an earlier version can be put back in use', () => {
  const repositoryRoot = path.join(extensionRoot, '..');
  const read = (...parts) => fs.readFileSync(path.join(repositoryRoot, ...parts), 'utf8');
  const versions = read('src', 'server', 'prompts', 'prompt-versions.ts');
  const settingsActions = read('src', 'app', 'settings', 'actions.ts');

  assert.ok(!/delete from prompts/i.test(versions + settingsActions));
  assert.ok(versions.includes('update prompts set archived_at = now()'));
  assert.ok(versions.includes('update prompts set is_active = true'));
  // Every lookup is scoped to the owner, so a Manager never reaches another's prompts.
  assert.ok(versions.includes('owner_manager_id is not distinct from ${input.ownerManagerId}::uuid'));
  assert.ok(settingsActions.includes('ownerManagerId: actor.role === "manager" ? actor.id : null'));
});

test('the prompt and template flow from the Generation run to the job and its bid', () => {
  const repositoryRoot = path.join(extensionRoot, '..');
  const read = (...parts) => fs.readFileSync(path.join(repositoryRoot, ...parts), 'utf8');
  const start = read('src', 'app', 'api', 'extension', 'generation', 'start', 'route.ts');
  const finalize = read('src', 'app', 'api', 'extension', 'generation', 'finalize', 'route.ts');
  const applyAttempts = read('src', 'server', 'apply', 'apply-attempts.ts');

  assert.match(start, /getManagerGenerationSetup\(\s*manager\.id,\s*savedJob\.generationPromptId,?\s*\)/);
  assert.ok(finalize.includes('promptId: run.promptId,'));
  assert.ok(finalize.includes('pdfTemplate: run.pdfTemplate,'));
  // The bid keeps the prompt and template by name, copied from the job when the Manager confirms the application.
  assert.ok(applyAttempts.includes('templateName: templateLabel(job.pdfTemplate),'));
  assert.ok(applyAttempts.includes('promptName: job.promptName,'));
});

test('every candidate has a category, falling back to the default Global category', () => {
  const repositoryRoot = path.join(extensionRoot, '..');
  const read = (...parts) => fs.readFileSync(path.join(repositoryRoot, ...parts), 'utf8');
  const schema = read('src', 'db', 'schema.ts');
  const subcategoryMigration = read('drizzle', '0056_remove_sub_categories.sql');
  const defaultMigration = read('drizzle', '0060_manager_prompts_default_category.sql');
  const categoryActions = read('src', 'app', 'categories', 'actions.ts');
  const userActions = read('src', 'app', 'users', 'actions.ts');
  const userForms = read('src', 'app', 'users', 'candidate-form.tsx');

  assert.ok(!schema.includes('subCategories'));
  assert.ok(
    subcategoryMigration.indexOf('SET "category_id" = "sub_categories"."category_id"')
      < subcategoryMigration.indexOf('DROP TABLE "sub_categories"'),
  );
  // Uncategorized accounts move to Global before the column becomes required.
  assert.ok(
    defaultMigration.indexOf('WHERE "category_id" IS NULL')
      < defaultMigration.indexOf('ALTER COLUMN "category_id" SET NOT NULL'),
  );
  assert.ok(categoryActions.includes('The default category cannot be deleted'));
  assert.ok(categoryActions.includes('set category_id = (select id from categories where is_default)'));
  assert.ok(userActions.includes('(select id from categories where is_default)'));
  // The account's Category is its own field (falling back to Global); the Manager's text is its Label.
  assert.ok(userForms.includes('function CandidateCategoryField'));
  assert.ok(userForms.includes('name="candidateCategoryId"'));
  assert.ok(userForms.includes('{name || "Global"}'));
  assert.ok(userForms.includes('label="Label (optional)"'));
  assert.ok(!userForms.includes('No category'));
});

test('the login panel submits completed credentials without a timer or button', () => {
  const popupHtml = fs.readFileSync(path.join(extensionRoot, 'popup', 'popup.html'), 'utf8');
  const popupScript = fs.readFileSync(path.join(extensionRoot, 'popup', 'popup.js'), 'utf8');

  assert.equal(popupHtml.includes('id="btn-login"'), false);
  assert.ok(popupHtml.includes('<form id="login-form"'));
  assert.ok(popupScript.includes("loginPassword.addEventListener('change', submitCompletedLogin)"));
  assert.equal(popupScript.includes('setTimeout(submitCompletedLogin'), false);
});

test('shared text highlights are manager-gated and available from the page launcher', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(extensionRoot, 'manifest.json'), 'utf8'));
  const runtime = fs.readFileSync(path.join(extensionRoot, 'shared', 'runtime-config.js'), 'utf8');
  const workerApi = fs.readFileSync(path.join(extensionRoot, 'shared', 'api-worker.js'), 'utf8');
  const worker = fs.readFileSync(path.join(extensionRoot, 'background', 'service-worker.js'), 'utf8');
  const launcher = fs.readFileSync(path.join(extensionRoot, 'content', 'page-launcher.js'), 'utf8');
  const highlighter = fs.readFileSync(path.join(extensionRoot, 'content', 'text-highlighter.js'), 'utf8');
  const featureRoute = fs.readFileSync(
    path.join(extensionRoot, '..', 'src', 'app', 'api', 'extension', 'features', 'me', 'route.ts'),
    'utf8',
  );
  const highlightsRoute = fs.readFileSync(
    path.join(extensionRoot, '..', 'src', 'app', 'api', 'extension', 'highlights', 'route.ts'),
    'utf8',
  );
  const settingsPage = fs.readFileSync(
    path.join(extensionRoot, '..', 'src', 'app', 'settings', 'super-admin-tabs.tsx'),
    'utf8',
  );
  const settingsActions = fs.readFileSync(
    path.join(extensionRoot, '..', 'src', 'app', 'settings', 'actions.ts'),
    'utf8',
  );

  assert.ok(runtime.includes('textHighlights: true'));
  assert.ok(workerApi.includes("path === '/api/extension/highlights'"));
  assert.ok(worker.includes("'/api/extension/highlights'"));
  assert.ok(worker.includes("'/api/extension/features/me'"));
  assert.ok(launcher.includes("['text_highlights', 'Highlight', 'text_highlights', 'text-highlights']"));
  assert.ok(launcher.includes("type: 'GET_MANAGER_EXTENSION_FEATURES'"));
  assert.ok(launcher.includes('managerPanel.openManagerSettings(panel, response.tabId, {'));
  assert.ok(launcher.includes('await globalThis.__qtsInitializeGetJdReview?.()'));
  assert.ok(launcher.includes("highlightButton.hidden = response?.ok !== true || response.canManageTextHighlights !== true"));
  assert.ok(highlighter.includes('changes.authExpiresAt'));
  // Only a job page, and only while its tab is shown: a hidden tab is not watched.
  assert.ok(highlighter.includes("chrome.runtime.sendMessage({ type: 'QTS_IS_JOB_PAGE' })"));
  assert.ok(highlighter.includes("if (document.hidden) stopWatching();"));
  assert.ok(worker.includes("msg.type === 'QTS_IS_JOB_PAGE'"));
  assert.ok(featureRoute.includes('const canManageTextHighlights = applySettings?.canManageTextHighlights === true'));
  assert.ok(highlightsRoute.includes('managerCanManageTextHighlights(manager.id)'));
  assert.ok(settingsPage.includes('on={manager.canManageTextHighlights} setting="textHighlights"'));
  assert.ok(fs.readFileSync(
    path.join(extensionRoot, '..', 'src', 'app', 'settings', 'manager-settings.tsx'),
    'utf8',
  ).includes('textHighlights: { action: updateManagerTextHighlightAccessAction,'));
  assert.ok(settingsActions.includes('actor.role !== "super_admin"'));
  assert.ok(settingsActions.includes('canManageTextHighlights: enabledValue === "true"'));
  const exposedResources = manifest.web_accessible_resources.flatMap((entry) => entry.resources || []);
  assert.equal(exposedResources.includes('popup/*'), false);
  assert.equal(exposedResources.includes('shared/*'), false);
});

test('signing out or switching Managers clears stored Get JD reviews', () => {
  const worker = fs.readFileSync(path.join(extensionRoot, 'background', 'service-worker.js'), 'utf8');
  const endSignedInWork = worker.slice(worker.indexOf('function endSignedInWork()'), worker.indexOf('chrome.storage.onChanged.addListener', worker.indexOf('function endSignedInWork()')));
  const authChange = worker.slice(worker.indexOf("if (area === 'local' && changes.authExpiresAt) {"), worker.indexOf('chrome.runtime.onInstalled.addListener'));

  assert.ok(endSignedInWork.includes('chrome.storage.session.remove(GET_JD_RESULTS_KEY)'));
  assert.ok(authChange.includes('endSignedInWork()'));
});

test('the page launcher disable path only touches elements it defines', () => {
  const launcher = fs.readFileSync(path.join(extensionRoot, 'content', 'page-launcher.js'), 'utf8');

  assert.equal(launcher.includes('highlightPanel'), false);
});

test('page Sign In collects credentials only inside the extension-origin frame', () => {
  const read = (...parts) => fs.readFileSync(path.join(extensionRoot, ...parts), 'utf8');
  const launcher = read('content', 'page-launcher.js');
  const serviceWorker = read('background', 'service-worker.js');
  const signInPage = read('signin', 'signin.html');
  const signInScript = read('signin', 'signin.js');
  const manifest = JSON.parse(read('manifest.json'));
  const signInBranch = serviceWorker.slice(
    serviceWorker.indexOf("if (action === 'sign_in')"),
    serviceWorker.indexOf("if (action === 'sign_out')"),
  );

  assert.ok(launcher.includes("signInForm.className = 'sign-in-form'"));
  assert.ok(launcher.includes("chrome.runtime.getURL('signin/signin.html')"));
  assert.equal(launcher.includes("type = 'password'"), false);
  assert.equal(launcher.includes("action: 'sign_in'"), false);
  assert.ok(signInPage.includes('<label for="server-environment">Server</label>'));
  assert.ok(signInPage.includes('<label for="login-user">User Name</label>'));
  assert.ok(signInPage.includes('<label for="login-password">Password</label>'));
  assert.ok(signInScript.includes("passwordInput.addEventListener('change', submitSignIn)"));
  assert.ok(signInScript.includes('serverEnvironment: environmentInput.value'));
  assert.ok(signInBranch.includes("sender.url !== chrome.runtime.getURL('signin/signin.html')"));
  assert.ok(signInBranch.includes('getServerUrlForEnvironment(environment)'));
  assert.ok(manifest.web_accessible_resources.some((entry) => (
    entry.resources || []
  ).includes('signin/signin.html')));
  assert.equal(signInBranch.includes('openCapturePanel'), false);
});

test('the Get JD panel is injected on demand instead of on every page', () => {
  const read = (...parts) => fs.readFileSync(path.join(extensionRoot, ...parts), 'utf8');
  const manifest = JSON.parse(read('manifest.json'));
  const pageScripts = manifest.content_scripts.flatMap((entry) => entry.js || []);
  const worker = read('background', 'service-worker.js');
  const launcher = read('content', 'page-launcher.js');
  const saveResult = worker.slice(
    worker.indexOf('async function writeGetJdResult('),
    worker.indexOf('async function readGetJdResultForTab('),
  );

  assert.equal(pageScripts.includes('content/get-jd-review.js'), false);
  assert.ok(saveResult.includes('ensureGetJdPanel(tabId).catch'));
  assert.equal(saveResult.includes('await ensureGetJdPanel(tabId)'), false);
  assert.ok(worker.includes("msg.type === 'QTS_ENSURE_GET_JD_PANEL'"));
  assert.ok(launcher.includes("type: 'QTS_ENSURE_GET_JD_PANEL'"));
  assert.equal(launcher.includes("chrome.storage.local.get(['qtsGetJdOn', 'authExpiresAt'])"), false);
});

test('the text highlighter only rescans changed nodes, in batches, and skips ChatGPT', () => {
  const highlighter = fs.readFileSync(path.join(extensionRoot, 'content', 'text-highlighter.js'), 'utf8');
  const changedNodesPass = highlighter.slice(
    highlighter.indexOf('function highlightChangedNodes()'),
    highlighter.indexOf('async function loadAndApply()'),
  );

  assert.ok(highlighter.includes('TEXT_HIGHLIGHT_SKIPPED_HOSTS.test(location.hostname)'));
  assert.ok(highlighter.includes('setTimeout(highlightChangedNodes, TEXT_HIGHLIGHT_BATCH_MS)'));
  assert.ok(changedNodesPass.includes('highlightWithin(node)'));
  assert.equal(changedNodesPass.includes('unwrapHighlights'), false);
  assert.equal(changedNodesPass.includes('document.body'), false);
});

test('content scripts never read the bearer token', () => {
  const contentScripts = ['page-launcher.js', 'get-jd-review.js', 'text-highlighter.js'];
  for (const file of contentScripts) {
    const source = fs.readFileSync(path.join(extensionRoot, 'content', file), 'utf8');
    assert.equal(source.includes('authToken'), false, `${file} must not read authToken`);
  }
  const authStorage = fs.readFileSync(path.join(extensionRoot, 'shared', 'account-auth-storage.js'), 'utf8');
  const serviceWorker = fs.readFileSync(path.join(extensionRoot, 'background', 'service-worker.js'), 'utf8');
  assert.ok(authStorage.includes('await tokenStore().write(token || \'\')'));
  assert.ok(serviceWorker.indexOf("'../shared/auth-token-store.js'") < serviceWorker.indexOf("'../shared/account-auth-storage.js'"));
});

test('resume PDF downloads remember a user-selected folder without requiring the extension', () => {
  const workspace = fs.readFileSync(
    path.join(extensionRoot, '..', 'src', 'app', 'pdf', 'pdf-workspace.tsx'),
    'utf8',
  );

  assert.ok(workspace.includes('showDirectoryPicker'));
  assert.ok(workspace.includes('qts-resume-downloads'));
  assert.ok(workspace.includes('savePdfPairToDirectory'));
  assert.ok(workspace.includes('downloadPdfPairInBrowser'));
  assert.equal(workspace.includes('QTS_DOWNLOAD_APPLICATION_FILES'), false);
  const manifest = JSON.parse(fs.readFileSync(path.join(extensionRoot, 'manifest.json'), 'utf8'));
  const pageScripts = manifest.content_scripts.flatMap((entry) => entry.js || []);
  assert.equal(pageScripts.includes('content/pdf-download-bridge.js'), false);
});

test('every page toast goes through the one shared stack', () => {
  const read = (...parts) => fs.readFileSync(path.join(extensionRoot, ...parts), 'utf8');
  const manifest = JSON.parse(read('manifest.json'));
  const pageScripts = manifest.content_scripts.flatMap((entry) => entry.js || []);
  const launcher = read('content', 'page-launcher.js');
  const panel = read('content', 'get-jd-review.js');
  const detectToast = read('content', 'detect-toast.js');

  assert.ok(pageScripts.indexOf('content/page-toast.js') < pageScripts.indexOf('content/page-launcher.js'));
  for (const source of [launcher, detectToast]) {
    assert.ok(source.includes('globalThis.__qtsPageToast?.show('));
    assert.equal(source.includes('toast-host'), false);
  }
  // Get JD's results are said under Get JD in the QTS panel, not as toasts of the review panel.
  assert.equal(panel.includes('__qtsPageToast'), false);
  assert.equal(panel.includes('toast-host'), false);
});

test('disabled page UI removes its listeners and the queue alarm only runs during Generation', () => {
  const read = (...parts) => fs.readFileSync(path.join(extensionRoot, ...parts), 'utf8');
  const launcher = read('content', 'page-launcher.js');
  const panel = read('content', 'get-jd-review.js');
  const worker = read('background', 'service-worker.js');
  const disableBody = (source) => source.slice(source.indexOf('disable() {'), source.indexOf('disable() {') + 600);

  assert.ok(disableBody(launcher).includes('detachListeners()'));
  assert.ok(launcher.includes('chrome.storage.onChanged.removeListener(onStorageChanged)'));
  assert.equal(launcher.includes("document.addEventListener('keydown', onKeydown)"), false);
  assert.ok(disableBody(panel).includes('chrome.storage.onChanged.removeListener(onStorageChanged)'));
  assert.ok(launcher.includes('pageLauncherInitialization = initializeQtsPageLauncher().finally('));
  assert.ok(panel.includes("document.querySelector('style[data-qts-get-jd-dock-style]')"));
  assert.ok(worker.includes('await chrome.alarms.clear(GENERATION_QUEUE_ALARM)'));
  const installHandler = worker.slice(worker.indexOf('chrome.runtime.onInstalled.addListener'));
  assert.equal(installHandler.slice(0, 300).includes('chrome.alarms.create'), false);
});

test('Get JD matching mode is assigned per Manager, not globally', () => {
  const root = path.join(extensionRoot, '..');
  const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
  const modeHelper = read('src', 'server', 'jobs', 'get-jd-mode.ts');
  const migration = read('drizzle', '0048_manager_gemini_matching.sql');
  const settingsPage = read('src', 'app', 'settings', 'super-admin-tabs.tsx');
  const routes = ['mode', '', 'save'].map((name) => read('src', 'app', 'api', 'extension', 'get-jd', ...(name ? [name] : []), 'route.ts'));

  assert.ok(modeHelper.includes('useGeminiMatching: users.useGeminiMatching'));
  assert.equal(modeHelper.includes('get_jd_matching_mode'), false);
  for (const route of routes) assert.ok(route.includes('getGetJdMatchingMode(manager.id)'));
  // settings.value is jsonb, so the stored mode is compared as the JSON string "gemini".
  assert.ok(migration.includes(`"key" = 'get_jd_matching_mode' AND "value" = '"gemini"'::jsonb`));
  assert.ok(settingsPage.includes('on={manager.useGeminiMatching} setting="geminiMatching"'));
  assert.ok(read('src', 'app', 'settings', 'manager-settings.tsx').includes('geminiMatching: { action: updateManagerGeminiMatchingAction,'));
  assert.equal(settingsPage.includes('get_jd_matching_mode'), false);
});

test('Get JD saves use shared job keys, explicit removals, and skip Gemini when nothing is left', () => {
  const root = path.join(extensionRoot, '..');
  const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
  const jobsHelper = read('src', 'server', 'jobs', 'get-jd-jobs.ts');
  const saveRoute = read('src', 'app', 'api', 'extension', 'get-jd', 'save', 'route.ts');
  const geminiRoute = read('src', 'app', 'api', 'extension', 'get-jd', 'route.ts');
  const jobActions = read('src', 'app', 'jobs', 'actions.ts');
  const claimRoute = read('src', 'app', 'api', 'extension', 'generation', 'claim', 'route.ts');

  assert.ok(jobsHelper.includes('pg_advisory_xact_lock(hashtextextended($1, 0))'));
  assert.ok(jobsHelper.includes('coalesce((SELECT relation_id FROM base), gen_random_uuid())'));
  assert.ok(jobsHelper.includes('CASE WHEN m.description IS NULL THEN m.page_text END'));
  assert.ok(saveRoute.includes('readProfileIds(body, "removeProfileIds")'));
  assert.ok(saveRoute.includes('removeGetJdJobAccount(manager.id, rowId)'));
  assert.ok(geminiRoute.includes('getPrecheckTickets().verify'));
  assert.equal(geminiRoute.includes('findGetJdDuplicateDetails('), false);
  assert.equal(geminiRoute.includes('findManagerJobPresence('), false);
  assert.ok(geminiRoute.includes('classification.job.description = pageText'));
  assert.ok(jobActions.includes('eq(jobs.relationId, existingJob.relationId)'));
  assert.ok(jobActions.includes('Delete the bid on the Bids page first.'));
  assert.ok(claimRoute.includes('hasEffectiveJobDescription()'));
});

test('Local Count never calls CountTokens; Gemini Count records both counts on the request', () => {
  const root = path.join(extensionRoot, '..');
  const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
  // Key selection and token counting are shared by Get JD and Apply's Gemini answers.
  const route = read('src', 'server', 'gemini', 'ai-request.ts');
  const usage = read('src', 'lib', 'gemini-usage.ts');
  const page = read('src', 'app', 'settings', 'gemini-usage', 'page.tsx');
  const modeForm = read('src', 'app', 'settings', 'gemini-usage', 'token-count-mode-form.tsx');

  assert.ok(route.includes('estimateGeminiInputTokens(promptText, request.generationConfig)'));
  assert.ok(route.includes('gemini: tokenCountMode === "gemini" && slot.model.provider === "gemini"'));
  assert.ok(route.includes('await requestGeminiTokenCount(slot.key.apiKey, slot.model.id, slot.slotId, request.contents, request.generationConfig)'));
  assert.ok(usage.includes('localInputTokens: tokenCounts.local ?? null'));
  assert.ok(usage.includes('geminiInputTokens: tokenCounts.gemini ?? null'));
  assert.ok(page.includes('{ label: "No",'));
  assert.ok(page.includes('{ label: "Local tokens"'));
  assert.ok(page.includes('{ label: "Gemini tokens"'));
  assert.ok(modeForm.includes('label: "Local Count"'));
  assert.ok(modeForm.includes('label: "Gemini Count"'));
});

test('raw shared-job save SQL types every value Postgres cannot infer', () => {
  const helper = fs.readFileSync(path.join(extensionRoot, '..', 'src', 'server', 'jobs', 'get-jd-jobs.ts'), 'utf8');
  const update = helper.slice(helper.indexOf('`UPDATE jobs SET'), helper.indexOf('`,', helper.indexOf('`UPDATE jobs SET')));
  // A bare "$n IS NOT NULL" fails with "could not determine data type of parameter $n" and rolls the save back.
  assert.equal(/\$\d+ IS NOT NULL/.test(update), false);
  for (const typed of ['$6::text IS NOT NULL', '$7::text IS NOT NULL', '$11::text IS NOT NULL']) {
    assert.ok(update.includes(typed), typed);
  }
  // jobs keep no country column (migration 0054), so the save has no country parameter.
  assert.equal(/\bcountry\b/.test(helper), false);
  assert.ok(helper.includes('$15::text, $16::boolean, $7::uuid, $6::uuid, $17::date'));
});

test('Apply set to Off in Settings hides Auto Apply; ChatGPT and API answer modes are available when Apply is on', () => {
  const launcher = fs.readFileSync(path.join(extensionRoot, 'content', 'page-launcher.js'), 'utf8');
  assert.ok(launcher.includes(".row[hidden] { display: none; }"));
  assert.ok(launcher.includes(`const autoApplyRow = menu.querySelector('[data-action="auto_apply"]')?.closest('.row');`));
  assert.ok(launcher.includes("const running = stored.qtsExtensionStatus === 'apply' && stored.qtsApplyKind === 'auto';"));
  assert.ok(launcher.includes('autoApplyRow.hidden = response?.ok === true && response.canUseApply !== true && !running;'));
  // The server still refuses Apply and Auto Apply for a Manager with Apply off.
  const worker = fs.readFileSync(path.join(extensionRoot, 'background', 'service-worker.js'), 'utf8');
  assert.ok(worker.includes('canUseApply: result.success === true && result.features?.canUseApply === true'));
  // Older extensions still receive the API-only capability flag, but current Auto Apply uses Apply access.
  assert.ok(worker.includes('canUseAutoApply: result.success === true && result.features?.canUseAutoApply === true'));
  assert.ok(worker.includes("features.features?.canUseApply !== true"));
  assert.equal(worker.includes("if (features.features?.canUseAutoApply !== true) {"), false);
});

test('a loaded page is read, injected into or saved for the old capture path only while the old account Auto Apply is armed', () => {
  const worker = fs.readFileSync(path.join(extensionRoot, 'background', 'service-worker.js'), 'utf8');
  const start = worker.indexOf('function maybeTrackAutoOpen(');
  const track = worker.slice(start, worker.indexOf('\n}\n', start));
  const armedCheck = track.indexOf('if (!(await isAutoApplyArmed())) return;');
  assert.ok(armedCheck > 0, 'the armed check comes first');
  assert.ok(armedCheck < track.indexOf('autoDetectJob('), 'before any reading of the page');
  // A Manager can never arm it: only the old "account" sign-in could.
  const pipeline = fs.readFileSync(path.join(extensionRoot, 'shared', 'auto-application-pipeline.js'), 'utf8');
  assert.ok(pipeline.includes("if (!user || user.role !== 'account') return false;"));
  assert.equal(worker.includes('captureOnly'), false);
});

test('paced alarms follow idle pacing, and navigation events reach the worker only for web pages', () => {
  const worker = fs.readFileSync(path.join(extensionRoot, 'background', 'service-worker.js'), 'utf8');
  // Each tick re-paces its own alarm; activity brings all three back to every 30 seconds.
  for (const call of [
    'pacePeriodicAlarm(BROWSER_HEARTBEAT_ALARM, busy)',
    'pacePeriodicAlarm(GENERATION_QUEUE_ALARM, busy)',
    'pacePeriodicAlarm(self.__qtsApplyRunner.APPLY_QUEUE_ALARM, busy)',
  ]) assert.ok(worker.includes(call), call);
  assert.ok(worker.includes("if (area !== 'session' || !changes[self.__qtsIdlePacing.ACTIVITY_KEY]) return;"));
  // The five listeners that use only http and https pages ask Chrome for just those.
  assert.ok(worker.includes("const WEB_PAGE_EVENTS = { url: [{ schemes: ['http', 'https'] }] };"));
  assert.equal(worker.split('}, WEB_PAGE_EVENTS);').length - 1, 5);
  // New tabs opened from a page start blank, so ownership still hears about every one.
  const created = worker.slice(worker.indexOf('chrome.webNavigation.onCreatedNavigationTarget.addListener'));
  assert.equal(created.slice(0, created.indexOf('\n});') + 4).includes('WEB_PAGE_EVENTS'), false);
});
