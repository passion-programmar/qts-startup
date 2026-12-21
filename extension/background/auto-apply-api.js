// Auto Apply with APIs (Super Admin's per-Manager switch): the same claims, panel and checklist as
// Auto Apply, in its own order, so a Manager without the switch is not touched by any of this.
//
//   clear a site last used for another candidate -> open -> whoever is signed in must be this candidate
//   -> preserve profile sections -> upload -> replace ordinary answers from the profile -> check
//   -> the Manager reviews; Ask AI (their click only) answers the boxes still empty -> Manager submits
//
// The AI is never asked by itself. Loaded by the service worker after apply-runner.js,
// whose helpers it uses (inForm, fillAndCheck, readComboboxOptions, ...).

const siteHolds = self.__qtsSiteSessions.createSiteHolds();
let siteLedgerWrites = Promise.resolve();

async function readSiteLedger() {
  const key = self.__qtsSiteSessions.STORAGE_KEY;
  return (await chrome.storage.local.get(key))[key] || {};
}

// One change at a time, so two applications never overwrite each other's note.
function changeSiteLedger(change) {
  const key = self.__qtsSiteSessions.STORAGE_KEY;
  const write = siteLedgerWrites.then(async () => {
    await chrome.storage.local.set({ [key]: change(await readSiteLedger()) });
  });
  siteLedgerWrites = write.catch((error) => console.error('Could not save which candidate used a site.', error));
  return write;
}

const candidateNameOf = (application) => [application.candidate?.firstName, application.candidate?.lastName].filter(Boolean).join(' ') || 'this candidate';

/** Two candidates never work on one site at the same time in this Chrome: the later one waits. */
// (At most this long, 2026-12-01: the wait had no end, also while the other application sat in the
// Manager's review, and held one of this Chrome's jobs-at-once slots all that time.)
const SITE_WAIT_MS = 3 * 60 * 1000;
async function holdSite(site, application, { stop, onWaiting }) {
  let told = false;
  const started = Date.now();
  for (;;) {
    if (siteHolds.tryHold(site, application.attemptId, application.candidate?.candidateId)) return;
    if (stop && await stop()) throw new ApplyStop('Stopped.', { skip: false, keepTab: false });
    if (!told) {
      told = true;
      await onWaiting?.(site);
    }
    if (Date.now() - started >= SITE_WAIT_MS) {
      // Given back unchanged (the runner's catch): taken again later, once that application here ends.
      const error = new ApplyStop(`${site} is still open for another candidate in this Chrome: this job goes back to the list and is taken again later.`, { skip: false, keepTab: false });
      error.siteBusy = true;
      throw error;
    }
    await sleep(1500);
  }
}

/** Signs a site out and removes what it stored here, for these addresses only. */
async function clearSiteData(origins) {
  const removal = chrome.browsingData.remove({ origins }, {
    cookies: true, localStorage: true, indexedDB: true, cacheStorage: true, serviceWorkers: true, fileSystems: true,
  });
  let timer;
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Chrome did not finish in time')), 20000); });
  try {
    await Promise.race([removal, limit]);
  } catch (error) {
    throw new ApplyStop(`QTS could not sign this site out of the previous candidate (${error?.message || 'unknown reason'}). Clear it yourself, then try again.`, { skip: false });
  } finally {
    clearTimeout(timer);
  }
  await changeSiteLedger((ledger) => self.__qtsSiteSessions.forgetSites(ledger, origins));
  diag('site-cleared', { origins: origins.length });
}

/**
 * Before a page is opened or used: this run holds the site, and a site last used for another
 * candidate is cleared. { standing, site, cleared }.
 */
async function prepareSite(url, application, options) {
  const sessions = self.__qtsSiteSessions;
  if (!sessions.originOf(url)) return { standing: 'none', site: '', cleared: false };
  // (One candidate at a time per site, Workday per company; a platform nobody signs in to, none: 2026-11-26.)
  const key = sessions.holdKeyOf(url);
  if (key) await holdSite(key, application, options);
  const known = sessions.siteStanding(await readSiteLedger(), url, application.candidate?.candidateId);
  if (known.standing !== 'other') return { ...known, cleared: false };
  await clearSiteData(known.origins);
  return { ...known, cleared: true };
}

/** The page again with nothing of the site's left: its per-tab data goes too. */
async function reloadCleared(tabId) {
  await chrome.scripting.executeScript({ target: { tabId }, func: () => { try { sessionStorage.clear(); } catch { /* A site may forbid it. */ } } }).catch(() => {});
  await chrome.tabs.reload(tabId, { bypassCache: true });
  await sleep(300);
  await waitForTabComplete(tabId, 45 * 1000);
}

/**
 * Whoever the open page says is signed in, against this candidate. { ok: true }; { reloaded: true }
 * after clearing someone else's session; or { message, notice, site, confirmable } for the Manager.
 */
async function checkSiteAccount(tabId, application, options) {
  const sessions = self.__qtsSiteSessions;
  const url = (await getTab(tabId))?.url || '';
  if (!sessions.originOf(url)) return { ok: true };
  const prepared = await prepareSite(url, application, options);
  if (prepared.cleared) {
    await reloadCleared(tabId);
    return { reloaded: true, site: prepared.site };
  }
  const account = await inForm(tabId, () => globalThis.__qtsApplyForm.siteAccount()).catch(() => null);
  const seen = sessions.accountStanding(account, application.candidate);
  const { site } = prepared;
  const candidateId = application.candidate?.candidateId;
  const who = candidateNameOf(application);
  // Mail, LinkedIn and the like: who is signed in matters only when the application form is there.
  if (prepared.standing === 'shared' && ['other', 'unknown'].includes(seen.standing)) {
    const page = await inForm(tabId, () => globalThis.__qtsApplyForm.classifyPage()).catch(() => null);
    if (!['application_form', 'partial_application_form'].includes(page?.type)) return { ok: true, site };
  }
  if (seen.standing === 'none' || seen.standing === 'same' || (seen.standing === 'unknown' && application.verifiedSites.has(site))) {
    if (prepared.standing !== 'shared') await changeSiteLedger((ledger) => sessions.rememberSite(ledger, url, candidateId, Date.now()));
    return { ok: true, site };
  }
  if (seen.standing === 'other') {
    // Cleared once at most: a site that signs itself back in is the Manager's to sort out.
    if (prepared.standing !== 'shared' && !application.clearedSites.has(site)) {
      application.clearedSites.add(site);
      await clearSiteData([sessions.originOf(url)]);
      await reloadCleared(tabId);
      return { reloaded: true, site };
    }
    return {
      site,
      message: `This site is signed in as ${seen.shown}, not ${who}. Sign out here and sign in with ${who}'s account, or as a guest, then choose Continue.`,
      notice: 'Another account is signed in on this site.',
    };
  }
  return {
    site,
    confirmable: true,
    message: `This site is signed in to an account QTS cannot identify. Choose Continue only if it is ${who}'s${application.candidate?.email ? ` (${application.candidate.email})` : ''}; otherwise sign out first.`,
    notice: 'Check which account is signed in here.',
  };
}

/** The job board's own application reached: the job is given back with the reason. */
function hostedApplyStop(url) {
  let host = '';
  try { host = new URL(url).hostname; } catch { host = 'the job board'; }
  return new ApplyStop(`This job is only open through the job board's own application (${host}). QTS does not use those: apply on the company's site if it has one.`, { skip: false, keepTab: false, pageType: 'job_board_hosted' });
}

/** Why the way to the form ran out, with what was tried and what the page offered. */
async function describeNoRoute(tabId, clicked, trail, lead = 'No way to the application form was found') {
  const seen = await inForm(tabId, () => globalThis.__qtsApplyForm.applyControlsSeen()).catch(() => []);
  const url = (await getTab(tabId))?.url || trail.at(-1) || '';
  let host = '';
  try { host = new URL(url).hostname; } catch { host = ''; }
  // (A company's own "Easy Apply" is its form's start, not a job board's application, 2026-12-04.)
  const boardHost = /(^|\.)(linkedin|indeed|ziprecruiter|glassdoor|monster|simplyhired|xing|djinni|seek|stepstone|dice)\.[a-z.]+$/i.test(host);
  const boardOnly = ((seen || []).some((text) => /easy apply/i.test(text)) && boardHost) || /(^|\.)(indeed|ziprecruiter|glassdoor|monster|simplyhired|welcometothejungle)\.[a-z.]+$/i.test(host);
  const parts = [
    `${boardOnly ? 'This job board only offers its own application here, which QTS does not use' : lead}.`,
    `Ended at ${url.slice(0, 150)}.`,
    clicked.length ? `Clicked: ${clicked.map((text) => `"${text}"`).join(', ')}.` : 'Nothing to click was recognised.',
    seen?.length ? `Controls on the page: ${seen.map((text) => `"${text}"`).join(', ')}.` : 'The page shows no application controls.',
    ...(trail.length > 1 ? [`Pages visited: ${trail.length}.`] : []),
  ];
  diag('navigation', { clicked, pages: trail.length, seen });
  return parts.join(' ').slice(0, 470);
}

/** Normal Apply by a Manager with the switch: the site is remembered as this candidate's. */
async function noteSiteUsed(tabId, application) {
  const sessions = self.__qtsSiteSessions;
  const url = (await getTab(tabId))?.url || '';
  if (!sessions.originOf(url) || !application.candidate?.candidateId) return;
  if (sessions.siteStanding({}, url, '').standing === 'shared') return;
  await changeSiteLedger((ledger) => sessions.rememberSite(ledger, url, application.candidate.candidateId, Date.now()));
}

function answerContext(application) {
  return {
    exchangeRates: application.exchangeRates,
    today: new Date(),
    coverLetterText: application.job.coverLetterText,
    experiences: application.profileDetails?.experiences || [],
    educations: application.profileDetails?.educations || [],
    jobCompany: application.job.company || '',
    jobLocation: application.job.location || '',
    siteKey: application.siteKey || '',
    // The answer behind an "Other" picked in this step, for its "please specify" box (2026-12-01).
    otherSpecify: application.otherSpecify && application.otherSpecify.step === application.aiStep ? application.otherSpecify.value : '',
    // The AI fills everything (2026-12-06, the Manager's decision): with the AI on, every box goes to the AI and
    // QTS only uploads the PDFs (helpers.planApiFields). With the AI off, the code's rules answer as before.
    aiAll: aiFillsAll(application),
    // Apply (2026-12-10): only the contact boxes and the PDFs (helpers.planApiFields).
    basicOnly: application.basicApply === true,
  };
}

/**
 * What stops the site's Submit about this candidate on this page: another account signed in, a
 * personal answer that is not the profile's, a document that is not theirs, something left from
 * before that could not be removed. A check that cannot run counts against the page.
 */
async function candidateHolds(tabId, application) {
  const sessions = self.__qtsSiteSessions;
  const helpers = self.__qtsApplyAnswers;
  const holds = [];
  const who = candidateNameOf(application);
  try {
    const url = (await getTab(tabId))?.url || '';
    const account = await inForm(tabId, () => globalThis.__qtsApplyForm.siteAccount());
    // By now the form's email box holds QTS's own answer: only what the site shows counts.
    const seen = sessions.accountStanding({ ...account, formEmail: '' }, application.candidate);
    const site = sessions.siteOf(sessions.hostOf(url));
    if (seen.standing === 'other') holds.push(`This site is signed in as ${seen.shown}, not ${who}. Sign in with ${who}'s account, then Check.`);
    if (seen.standing === 'unknown' && !application.verifiedSites.has(site)) holds.push(`This site is signed in to an account QTS cannot identify. Make sure it is ${who}'s, then Check.`);

    const shown = await inForm(tabId, () => globalThis.__qtsApplyForm.answersForCheck());
    for (const wrong of helpers.personalMismatches(shown, application.candidate, application.savedAnswers, answerContext(application))) {
      holds.push(`"${wrong.label}" shows "${wrong.shown.slice(0, 60)}", but ${who}'s profile says "${wrong.profile.slice(0, 60)}". Correct it, then Check.`);
    }

    const documents = application.applyDocuments;
    const own = [documents?.resume?.filename, documents?.coverLetter?.filename].filter(Boolean);
    // (After a restart QTS no longer has the names; a file it could not remove is still checked.)
    const checksUploads = own.length || [...application.stuckBoxes.values()].some((box) => box.upload);
    const foreign = checksUploads ? await inForm(tabId, (allowed) => globalThis.__qtsApplyForm.foreignUploads(allowed), [own]) : [];
    for (const entry of foreign || []) holds.push(`"${entry.label}" holds "${entry.name}", which is not ${who}'s document. Remove it, then Check.`);

    for (const [key, box] of application.stuckBoxes) {
      if (box.upload) {
        const stillShown = await inForm(tabId, (name) => String(document.body?.innerText || '').includes(name), [box.label]).catch(() => true);
        if (box.id != null || !stillShown) application.stuckBoxes.delete(key);
        else holds.push(`"${box.label}" is still attached from before and QTS could not remove it. Remove it, then Check.`);
        continue;
      }
      const field = shown.find((entry) => entry.id === box.id);
      if (!field || !field.answered || field.managerChanged) application.stuckBoxes.delete(key);
      else holds.push(`"${box.label}" still holds a value from before that QTS could not remove or replace. Correct it, then Check.`);
    }
  } catch {
    return [`QTS could not check this page against ${who}. Check it yourself, then click Check.`];
  }
  return [...new Set(holds)];
}

/** Whether the page shows a question QTS has not met yet (the Manager's answer may have revealed one). */
async function hasNewQuestions(tabId, application) {
  const look = await inForm(tabId, (given) => globalThis.__qtsApplyForm.emptyOldAnswers(given), [{ known: [...application.cleanedBoxes], seedOnly: true }]).catch(() => null);
  return Boolean(look?.keys?.some((key) => !application.cleanedBoxes.has(key)));
}

/** Whether a box shows what QTS wrote there: its own words, or the site's usual form of them (2026-11-29). */
function wroteThis(written, shown) {
  if (written === undefined || written === null) return false;
  const squash = (text) => String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const [now, wanted] = [squash(shown), squash(written)];
  if (!now || !wanted) return false;
  if (now === wanted || now.includes(wanted) || wanted.includes(now)) return true;
  // The same number in the site's own format (a phone with or without its code).
  const [a, b] = [String(shown).replace(/\D/g, ''), String(written).replace(/\D/g, '')];
  return a.length >= 7 && b.length >= 7 && a.slice(-7) === b.slice(-7);
}

/**
 * Personal facts win (2026-11-29, the Manager's rule): of these boxes, each holding a value now, the ones
 * whose value the site put there and is not the candidate's personal fact (a country taken from where the
 * visitor is, a city or a name read wrongly from the résumé), to be filled with the profile's value. A box
 * showing what QTS wrote there is QTS's, and one the Manager changed is never among them. One trip into
 * the page reads every value. A Set of the boxes' ids.
 */
async function siteValuesToReplace(tabId, application, fields) {
  const helpers = self.__qtsApplyAnswers;
  if (!fields.length || typeof helpers.siteValuesToReplace !== 'function') return new Set();
  const shown = await inForm(tabId, (list) => {
    const api = globalThis.__qtsApplyForm;
    // (Only these boxes, 2026-11-29: no whole-page read in the middle of a step.)
    const values = new Map(api.currentAnswers(list).map((entry) => [entry.id, entry.value]));
    return list.map((field) => {
      // A list drawn by the page (React Select) shows its choice next to its input, not in it.
      const raw = ['combobox', 'menu'].includes(field.kind) ? String(api.shownValue(field.id) || '').replace(/[×✕]/g, '').trim() || values.get(field.id) : values.get(field.id);
      return { id: field.id, value: Array.isArray(raw) ? raw.join(', ') : String(raw ?? ''), edited: api.managerEditedSince(field) };
    });
  }, [fields]).catch(() => null);
  if (!shown) return new Set();
  const byId = new Map(shown.map((entry) => [entry.id, entry]));
  const written = application.qtsWrote || new Map();
  const holding = fields.map((field) => ({ ...field, value: byId.get(field.id)?.value ?? '', answered: true }))
    .filter((field) => String(field.value).trim() && !byId.get(field.id)?.edited && !wroteThis(written.get(field.id), field.value));
  if (!holding.length) return new Set();
  const wrong = helpers.siteValuesToReplace(holding, application.candidate, application.savedAnswers, answerContext(application));
  for (const entry of wrong) diag('site-value', { question: String(entry.label || '').slice(0, 80), fact: entry.fact });
  return new Set(wrong.map((entry) => entry.id));
}

/** Whether the AI's reply had anything in it at all. */
const aiSaidNothing = (replied, reviewed) => !Object.keys(replied || {}).length && !reviewed.length;

/** A yes/no box takes true or false, however the AI worded it. */
function forField(field, answer) {
  if (field.kind !== 'checkbox' || typeof answer.value === 'boolean') return answer;
  return { ...answer, value: /^\s*(yes|true|checked|ticked|agree|accept|i agree)/i.test(String(answer.value)) };
}

async function fillApiFormPage(tabId, application, keepAlive, step, options = {}) {
  const attempts = [];
  stepAttemptsByTab.set(tabId, attempts);
  try {
    return await fillApiFormPageBody(tabId, application, keepAlive, step, options, attempts);
  } finally {
    stepAttemptsByTab.delete(tabId);
    // (2026-11-29) An AI request started beside the fill (startParallelAi) that is still under way when
    // the fill ends early (a stop, a move, an error) is ended here: nobody would use its answers, and it
    // must not write its notes into the next request's.
    application.parallelAiAbort?.abort();
    application.parallelAiAbort = null;
  }
}

/**
 * A question's place on the page that survives the site drawing its box anew (2026-11-29): its words,
 * its kind and which of the questions with those same words and kind it is, in page order. Used to
 * find the box an AI answer was asked for when the site redrew the form while the AI was answering
 * (Oracle rebuilds its form after an upload, and every box gets a new id).
 */
// (The step record's signatures since 2026-11-29, auto-apply-checklist.js: with the question's section
// heading too, so same-worded questions in two sections never match; loose: without it, for a page whose
// headings changed.) Map id → { signature, loose }.
function questionSignatures(fields) {
  return self.__qtsStepRecords.signatures(fields);
}

// ---- Choices from the job site's own public data (2026-11-25) ----
// Greenhouse publishes each job's questions with their choices (its Job Board API, "?questions=true":
// custom, location, EEO and demographic questions), so its lists, which build their choices only when
// opened, need not be opened just to read them. Used only where the question on the page and in the
// data have the same words (two sources agree); the page still decides: a choice its list does not show
// is never picked (the pick reads the list itself). Read once per job; nothing is sent to Greenhouse.
const siteChoicesCache = new Map();
const choiceKey = (text) => String(text || '').toLowerCase().replace(/\(\s*(required|optional)\s*\)/g, ' ')
  .replace(/[*✱]/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function greenhouseJobOf(url) {
  let page;
  try { page = new URL(url); } catch { return null; }
  const host = page.hostname.toLowerCase();
  if (!/(^|\.)greenhouse\.io$/.test(host)) return null;
  const eu = /(^|\.)eu\.greenhouse\.io$/.test(host);
  const parts = page.pathname.split('/').filter(Boolean);
  // job-boards.greenhouse.io/{board}/jobs/{id} (also boards.greenhouse.io and the EU boards)
  if (parts[1] === 'jobs' && /^\d+$/.test(parts[2] || '')) return { board: parts[0], id: parts[2], eu };
  // boards.greenhouse.io/embed/job_app?for={board}&token={id} (the form a company site embeds)
  const board = page.searchParams.get('for');
  const token = page.searchParams.get('token');
  if (parts[0] === 'embed' && board && /^\d+$/.test(token || '')) return { board, id: token, eu };
  return null;
}

/** The page's Greenhouse questions with their choices: Map(question words → choices), or null. */
async function greenhouseChoices(url) {
  const job = greenhouseJobOf(url);
  if (!job || !/^[\w-]{1,100}$/.test(job.board)) return null;
  const key = `${job.board}/${job.id}`;
  if (siteChoicesCache.has(key)) return siteChoicesCache.get(key);
  // Both hosts at once (an EU board), 3 s at most (2026-11-29: one after the other, 6 s each, took ~8 s).
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  const ask = async (host) => {
    const response = await fetch(`https://${host}/v1/boards/${encodeURIComponent(job.board)}/jobs/${job.id}?questions=true`, { signal: controller.signal, credentials: 'omit' });
    if (!response.ok) throw new Error(String(response.status));
    return response.json();
  };
  let data = null;
  try {
    data = await Promise.any((job.eu ? ['boards-api.eu.greenhouse.io', 'boards-api.greenhouse.io'] : ['boards-api.greenhouse.io']).map(ask));
  } catch { /* No data: the lists are read on the page, as before. */ } finally { clearTimeout(timer); controller.abort(); }
  const choices = new Map();
  // Every question in the data, wherever it sits (questions, location_questions, compliance,
  // demographic_questions): its words, and the labels of its choices.
  const walk = (node, depth = 0) => {
    if (!node || typeof node !== 'object' || depth > 6) return;
    if (Array.isArray(node)) { for (const item of node) walk(item, depth + 1); return; }
    if (typeof node.label === 'string') {
      const listed = [
        ...(Array.isArray(node.fields) ? node.fields.flatMap((entry) => (Array.isArray(entry?.values) ? entry.values : [])) : []),
        ...(Array.isArray(node.answer_options) ? node.answer_options : []),
        ...(Array.isArray(node.values) ? node.values : []),
      ].map((entry) => String(entry?.label ?? '').trim()).filter(Boolean);
      const words = choiceKey(node.label);
      if (words && listed.length && !choices.has(words)) choices.set(words, [...new Set(listed)].slice(0, 300));
    }
    for (const value of Object.values(node)) if (value && typeof value === 'object') walk(value, depth + 1);
  };
  walk(data);
  const result = choices.size ? choices : null;
  siteChoicesCache.set(key, result);
  if (siteChoicesCache.size > 50) siteChoicesCache.delete(siteChoicesCache.keys().next().value);
  return result;
}

/** Lists on this page with no choices read yet take them from the site's own data, where it has them. */
/**
 * Why a form is not in English ("The application form is in Polish…"), or '' (2026-12-05, the Manager's rule:
 * such a job is removed). The employer's own questions decide: the platform's standard boxes (name, email,
 * phone, address, uploads, consent), which the profile and documents answer, are in the platform's language.
 * Only when those questions do not settle it are all the labels read. Unsure is always English.
 */
function formLanguageStop(fields, plan) {
  const judge = self.__qtsTextLanguage?.judge;
  if (!judge) return '';
  const standard = new Set();
  for (const entry of plan?.code || []) if (['profile', 'documents', 'consent'].includes(entry.answer?.source)) standard.add(entry.field.id);
  // (entry.standard: the same boxes when the AI fills everything, 2026-12-06.)
  for (const entry of plan?.ai || []) if ((entry.check && ['profile', 'documents', 'consent'].includes(entry.check.source)) || entry.standard) standard.add(entry.field.id);
  const asked = (fields || []).filter((field) => field.kind !== 'file' && !field.hidden && !field.unrelated && !field.account);
  const own = asked.filter((field) => !standard.has(field.id)).map((field) => field.label || '').join(' \n ');
  let verdict = judge(own, 'form');
  if (verdict.verdict === 'unsure') verdict = judge(asked.map((field) => field.label || '').join(' \n '), 'form');
  if (verdict.verdict !== 'foreign') return '';
  return `The application form is in ${self.__qtsTextLanguage.languageName(verdict.language)}, not English: the job was removed.`;
}

async function addSiteChoices(tabId, fields) {
  const lists = fields.filter((field) => ['combobox', 'select', 'menu', 'radio'].includes(field.kind) && !field.options?.length);
  if (!lists.length) return 0;
  const url = (await chrome.tabs.get(tabId).catch(() => null))?.url || '';
  const known = await greenhouseChoices(url).catch(() => null);
  if (!known) return 0;
  let added = 0;
  for (const field of lists) {
    const found = known.get(choiceKey(field.label));
    if (!found?.length) continue;
    field.options = found;
    field.optionsFrom = 'site data';
    added += 1;
  }
  if (added) diag('site-choices', { site: 'greenhouse', lists: added });
  return added;
}

// ---- Experience and Education: checked against the profile, corrected, completed (2026-11-26) ----
// A site's résumé reading often gets these wrong (a cut company name, another job's title, swapped
// dates, merged bullets), and some sites read nothing. Each entry on the page is matched to the
// profile's job or school; a box that says something else gets the profile's value; a job or school
// the page lacks is added with the section's own Add (an empty entry already there is used first).
// Nothing is ever deleted (entries matching nothing in the profile are listed for the Manager), the
// Manager's own edits are never changed, and Skills are not touched.
// How long adding a section's missing entries may take, each section on its own (2026-11-26: 90 s for
// both ran out on Workday after five jobs, and Education was never added).
const ENTRY_TIME_LIMIT = { experience: 150000, education: 90000 };
const ENTRY_GENERIC_WORDS = new Set(['ltd', 'limited', 'inc', 'llc', 'gmbh', 'srl', 'sa', 'plc', 'corp', 'corporation', 'co', 'company', 'ag', 'bv', 'sas', 'sarl', 'spa', 'oy', 'ab', 'as', 'the']);
const MONTH_NAMES = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const entryWords = (text) => String(text || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean);
const entrySquash = (text) => entryWords(text).join('');

/** { y, m } from a profile date "2021-08-01"; null without one. */
function profileMonth(iso) {
  const match = /^(\d{4})-(\d{2})/.exec(String(iso || ''));
  return match ? { y: Number(match[1]), m: Number(match[2]) } : null;
}
/** Every { y, m } a shown date may mean ("08/2021", "2021-08", "Aug 2021", "01/08/2021"; m null: year only). */
function shownMonths(text) {
  const value = String(text || '').trim().toLowerCase();
  if (!value) return [];
  const found = [];
  let match = /(\d{4})[-/.](\d{1,2})/.exec(value);
  if (match) found.push({ y: Number(match[1]), m: Number(match[2]) });
  match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/.exec(value);
  if (match) {
    const y = Number(match[3].length === 2 ? `20${match[3]}` : match[3]);
    found.push({ y, m: Number(match[2]) }, { y, m: Number(match[1]) });
  } else {
    match = /^(\d{1,2})[-/.](\d{4}|\d{2})$/.exec(value);
    if (match) found.push({ y: Number(match[2].length === 2 ? `20${match[2]}` : match[2]), m: Number(match[1]) });
  }
  const name = MONTH_NAMES.findIndex((month) => new RegExp(`\\b${month.slice(0, 3)}`).test(value));
  const year = /\b(19|20)\d{2}\b/.exec(value)?.[0];
  if (name >= 0 && year) found.push({ y: Number(year), m: name + 1 });
  if (!found.length && /^(19|20)\d{2}$/.test(value)) found.push({ y: Number(value), m: null });
  return found;
}
const sameMonth = (shown, want) => shownMonths(shown).some((date) => date.y === want.y && (date.m === null || date.m === want.m));

/** Whether a box's text already says the profile's value (a role's own tolerance). */
function entrySays(role, shown, want) {
  if (!want) return true;
  const [now, wanted] = [entrySquash(shown), entrySquash(want)];
  if (!now) return false;
  if (now === wanted) return true;
  const core = (text) => entryWords(text).filter((word) => !ENTRY_GENERIC_WORDS.has(word)).join('');
  if (role === 'company') return core(shown) === core(want);
  if (role === 'location') return now.includes(entrySquash(String(want).split(',')[0]));
  if (role === 'school') {
    const [a, b] = [new Set(entryWords(shown)), entryWords(want)];
    return b.length > 0 && b.filter((word) => a.has(word)).length / b.length >= 0.75;
  }
  if (role === 'degree') {
    const level = (text) => /bachelor|\bbs\b|\bba\b|\bbsc\b|licen/i.test(text) ? 'bachelor' : /master|\bms\b|\bmsc\b|\bma\b|\bmba\b/i.test(text) ? 'master'
      : /ph\.?d|doctor/i.test(text) ? 'doctor' : /associate/i.test(text) ? 'associate' : /high school|secondary/i.test(text) ? 'school' : '';
    return Boolean(level(shown)) && level(shown) === level(want);
  }
  if (role === 'description') {
    const first = entrySquash(String(want).split('\n')[0]).slice(0, 40);
    return Boolean(first) && now.includes(first);
  }
  // A field of study in the site's own words (2026-12-06, the Manager: "Computer Science" is "Computer and
  // Information Science"): every word of the profile's field in it.
  if (role === 'field' || role === 'field of study') {
    const [a, b] = [new Set(entryWords(shown)), entryWords(want).filter((word) => word.length > 2 && !['and', 'the', 'for'].includes(word))];
    return b.length > 0 && b.every((word) => a.has(word));
  }
  return false;
}

/** How well a page entry fits a profile job or school (0: not at all). */
function entryFit(kind, entry, item) {
  if (kind === 'experience') {
    let score = 0;
    const company = entry.company?.value || '';
    if (company && entrySays('company', company, item.companyName)) score += 3;
    else if (company && entrySquash(company).includes(entrySquash(item.companyName).slice(0, 6))) score += 2;
    const title = new Set(entryWords(entry.title?.value));
    const want = entryWords(item.jobTitle);
    if (want.length) score += 2 * (want.filter((word) => title.has(word)).length / want.length);
    const start = profileMonth(item.startDate);
    const startShown = entry.start?.whole?.value || entry.start?.year?.value || '';
    if (start && startShown && shownMonths(startShown).some((date) => date.y === start.y)) score += 1;
    return score;
  }
  let score = 0;
  if (entry.school?.value && entrySays('school', entry.school.value, item.institution)) score += 3;
  // (An entry that is only a Degree box, YLD's Greenhouse: its degree alone makes it the same school.)
  if (entry.degree?.value && entrySays('degree', entry.degree.value, item.degree)) score += entry.school ? 1 : 2;
  if (entry.field?.value && entrySquash(entry.field.value).includes(entrySquash(item.fieldOfStudy).slice(0, 8))) score += 1;
  return score;
}

/** A date for one box, in the box's own form: a list's month / year, a browser date box, or its pattern. */
function entryDateValue(box, date, half) {
  const mm = String(date.m).padStart(2, '0');
  if (half === 'year') return String(date.y);
  if (half === 'month') {
    const named = (box.options || []).find((option) => String(option).trim().toLowerCase().startsWith(MONTH_NAMES[date.m - 1].slice(0, 3)));
    const numbered = (box.options || []).find((option) => Number(String(option).trim()) === date.m);
    return named || numbered || mm;
  }
  if (box.nativeType === 'month') return `${date.y}-${mm}`;
  if (box.kind === 'date') return `${date.y}-${mm}-01`;
  const pattern = String(box.placeholder || '').trim().toLowerCase();
  if (/^m{1,2}[\s/.-]y{4}$/.test(pattern)) return `${mm}${pattern.match(/[\s/.-]/)[0]}${date.y}`;
  if (/^m{1,2}[\s/.-]y{2}$/.test(pattern)) return `${mm}${pattern.match(/[\s/.-]/)[0]}${String(date.y).slice(2)}`;
  if (/^y{4}[\s/.-]m{1,2}$/.test(pattern)) return `${date.y}${pattern.match(/[\s/.-]/)[0]}${mm}`;
  if (/^d{1,2}[\s/.-]m{1,2}[\s/.-]y{4}$/.test(pattern)) { const s = pattern.match(/[\s/.-]/)[0]; return `01${s}${mm}${s}${date.y}`; }
  if (/^m{1,2}[\s/.-]d{1,2}[\s/.-]y{4}$/.test(pattern)) { const s = pattern.match(/[\s/.-]/)[0]; return `${mm}${s}01${s}${date.y}`; }
  if (/^y{4}[\s/.-]m{1,2}[\s/.-]d{1,2}$/.test(pattern)) { const s = pattern.match(/[\s/.-]/)[0]; return `${date.y}${s}${mm}${s}01`; }
  return `${mm}/${date.y}`;
}

/** A list's choice for a school or degree: the same one, else "Other" (then the name is typed). */
function entryChoice(role, box, want, study = '') {
  const options = (box.options || []).map((option) => String(option));
  if (!options.length) return { value: want };
  const same = options.find((option) => entrySquash(option) === entrySquash(want));
  if (same) return { value: same };
  // A degree among several of its level ("Bachelor of Arts (B.A)", "Bachelor of Science (B.S)"): by the field of
  // study, as on Workday (degreeOption), never simply the first one listed (2026-12-06).
  const level = role === 'degree' ? self.__qtsApplyAnswers?.degreeOption?.(want, options, study) : null;
  if (level) return { value: level };
  // (The closest wording first: "Computer and Information Science" before "Computer Science and Engineering
  // Technology", by the fewest extra words.)
  const exact = options.filter((option) => entrySays(role, option, want)).sort((a, b) => entryWords(a).length - entryWords(b).length)[0];
  if (exact) return { value: exact };
  const other = role === 'school' || role === 'field' ? options.find((option) => /^other\b/i.test(option.trim())) : null;
  return other ? { value: other, other: true } : { value: null };
}

async function checkProfileEntries(tabId, application, { seen, problem, say, notes, managerEditBaseline, throwIfStopped }) {
  const owned = new Set();
  const read = () => inForm(tabId, () => globalThis.__qtsApplyForm.profileEntries()).catch(() => null);
  let layout = await read();
  if (!layout || (!layout.experience?.found && !layout.education?.found)) return owned;
  const details = application.profileDetails || {};
  const byNewest = (items) => [...items].sort((a, b) => String(b.startDate || '').localeCompare(String(a.startDate || '')));
  const profile = { experience: byNewest(details.experiences || []), education: byNewest(details.educations || []) };
  const started = Date.now();
  const ownAll = (entry) => {
    for (const part of Object.values(entry || {})) for (const box of [part, part?.whole, part?.month, part?.year]) if (box?.id) owned.add(box.id);
  };
  const fill = async (box, value) => {
    if (!box?.id || value === null || value === undefined) return false;
    const field = { id: box.id, label: box.label, kind: box.kind, required: box.required, options: box.options || [], ...(box.placeholder ? { placeholder: box.placeholder } : {}), ...(box.nativeType ? { nativeType: box.nativeType } : {}), managerEditBaseline, entryBox: true };
    const outcome = await fillAndCheck(tabId, field, { value, source: 'profile' }, null, seen).catch(() => ({ ok: false }));
    return Boolean(outcome.ok || outcome.preserved);
  };
  const label = (kind) => (kind === 'experience' ? 'Experience' : 'Education');
  const name = (kind, item) => (kind === 'experience' ? `${item.jobTitle} · ${item.companyName}` : `${item.degree || ''} ${item.fieldOfStudy || ''} · ${item.institution}`.trim());

  /** The profile's values written into one entry where it says otherwise. Returns what changed. */
  const correct = async (kind, entry, item, number) => {
    const changed = [];
    // An entry's plain boxes (title, company, location) filled in ONE trip first (2026-12-06: one by one,
    // Workday's four jobs took 19 s); what that trip did not plainly fill goes one by one below.
    const done = new Set();
    const atOnce = async (list) => {
      const items = list.filter(([role, box, want]) => box?.id && want !== null && want !== undefined && want !== ''
        && ['text', 'textarea'].includes(box.kind) && !box.dateParts?.length && !entrySays(role, box.value, want))
        .map(([role, box, want]) => ({ role, box, want,
          field: { id: box.id, label: box.label, kind: box.kind, required: box.required, options: box.options || [], ...(box.placeholder ? { placeholder: box.placeholder } : {}), managerEditBaseline, entryBox: true },
          answer: { value: want, source: 'profile' } }));
      if (items.length < 2 || typeof fillManyAndCheck !== 'function') return;
      const results = await fillManyAndCheck(tabId, items).catch(() => new Map());
      for (const item of items) {
        const outcome = results.get(item.box.id);
        if (!outcome?.ok && !outcome?.preserved) continue;
        done.add(item.box.id);
        if (outcome.ok) changed.push(`${item.role} "${String(item.box.value || '—').slice(0, 40)}" → "${String(item.want).slice(0, 40)}"`);
      }
    };
    const set = async (role, box, want, shownAs = want) => {
      if (!box || want === null || want === undefined || want === '') return;
      if (done.has(box.id)) return;
      if (box.kind === 'checkbox' ? box.value === want : entrySays(role, box.value, shownAs)) return;
      if (await fill(box, want)) changed.push(`${role} "${String(box.value || (box.kind === 'checkbox' ? 'no' : '—')).slice(0, 40)}" → "${String(typeof want === 'boolean' ? (want ? 'ticked' : 'not ticked') : want).slice(0, 40)}"`);
      else problem(`${label(kind)} ${number}: set ${role} to "${String(want).slice(0, 60)}" yourself.`, { id: box.id });
    };
    const setDate = async (role, part, iso) => {
      const date = profileMonth(iso);
      if (!part || !date) return;
      if (part.whole) {
        if (sameMonth(part.whole.value, date)) return;
        // A date in parts (Workday's Month and Year boxes): typed part by part with real key presses.
        if (part.whole.dateParts?.length) {
          const typed = await fillDateParts(tabId, { ...part.whole, managerEditBaseline }, { y: date.y, m: date.m, d: 1 })
            .catch((error) => ({ ok: false, error: error?.message || String(error) }));
          if (typed.ok) changed.push(`${role} "${part.whole.value || '—'}" → "${typed.value || `${String(date.m).padStart(2, '0')}/${date.y}`}"`);
          else if (!typed.preserved) problem(`${label(kind)} ${number}: set ${role} to ${MONTH_NAMES[date.m - 1].slice(0, 3)} ${date.y} yourself (${typed.error}).`, { id: part.whole.id });
          return;
        }
        const value = entryDateValue(part.whole, date, 'whole');
        if (await fill(part.whole, value)) changed.push(`${role} → ${MONTH_NAMES[date.m - 1].slice(0, 3)} ${date.y}`);
        else problem(`${label(kind)} ${number}: set ${role} to ${MONTH_NAMES[date.m - 1].slice(0, 3)} ${date.y} yourself.`, { id: part.whole.id });
        return;
      }
      let ok = true;
      if (part.month && !shownMonths(`${part.month.value} ${date.y}`).some((shown) => shown.m === date.m)) ok = (await fill(part.month, entryDateValue(part.month, date, 'month'))) && ok;
      if (part.year && String(part.year.value || '').trim() !== String(date.y)) ok = (await fill(part.year, entryDateValue(part.year, date, 'year'))) && ok;
      if (!ok) problem(`${label(kind)} ${number}: set ${role} to ${MONTH_NAMES[date.m - 1].slice(0, 3)} ${date.y} yourself.`, { id: (part.month || part.year).id });
    };
    if (kind === 'experience') {
      await atOnce([['title', entry.title, item.jobTitle], ['company', entry.company, item.companyName], ...(entry.location && item.location ? [['location', entry.location, item.location]] : [])]);
      await set('title', entry.title, item.jobTitle);
      await set('company', entry.company, item.companyName);
      if (entry.location && item.location) await set('location', entry.location, item.location);
      await setDate('start date', entry.start, item.startDate);
      const current = Boolean(item.isCurrent || !item.endDate);
      if (entry.current) await set('currently work here', entry.current, current);
      if (!current) await setDate('end date', entry.end, item.endDate);
      const bullets = self.__qtsApplyAnswers.resumeBullets(application.job?.resumeText || '', item.companyName) || String(item.description || '').trim();
      if (entry.description && bullets) {
        const fitted = entry.description.maxLength ? bullets.slice(0, entry.description.maxLength) : bullets;
        await set('description', entry.description, fitted);
      }
    } else {
      const school = entry.school ? entryChoice('school', entry.school, item.institution) : null;
      if (school?.value) await set('school', entry.school, school.value, school.other ? school.value : item.institution);
      if (school?.other) {
        // "Other": the school's own name goes into the box the site shows for it.
        const again = (await read())?.education?.entries?.find((other) => other.school?.id === entry.school.id);
        const named = again && Object.values(again).find((box) => box?.id && box.kind !== 'checkbox' && /other|name|specify/i.test(box.label || '') && box.id !== entry.school.id && !box.value);
        if (named) await fill(named, item.institution);
      }
      const degree = entry.degree ? entryChoice('degree', entry.degree, item.degree, item.fieldOfStudy) : null;
      // A list whose choices show only once opened (Workday's Degree, 2026-12-06: "Bachelor's Degree" was not
      // in it): its other wordings in the same opening, then the degree by its level among what it showed.
      const helpers = self.__qtsApplyAnswers;
      if (degree?.value && !(entry.degree.options || []).length && !entrySays('degree', entry.degree.value, item.degree)
        && typeof helpers?.degreeOption === 'function') {
        const field = { id: entry.degree.id, label: entry.degree.label, kind: entry.degree.kind, required: entry.degree.required, options: [], managerEditBaseline, entryBox: true };
        const first = await fillAndCheck(tabId, field, { value: degree.value, source: 'profile', alternatives: helpers.degreeWordings(item.degree) }, null, seen).catch(() => ({ ok: false }));
        let ok = Boolean(first.ok || first.preserved);
        const level = !ok && first.choices?.length ? helpers.degreeOption(item.degree, first.choices, item.fieldOfStudy) : null;
        if (!ok) diag('degree-level', { choices: first.choices?.length || 0, sample: (first.choices || []).slice(0, 4).map((text) => String(text).slice(0, 30)), study: Boolean(item.fieldOfStudy), level: level || '' });
        if (level) {
          const again = await fillAndCheck(tabId, { ...field, options: first.choices }, { value: level, source: 'profile', intended: item.degree }, null, seen).catch(() => ({ ok: false }));
          ok = Boolean(again.ok || again.preserved);
        }
        if (ok) changed.push(`degree "${String(entry.degree.value || '—').slice(0, 40)}" → "${String(level || degree.value).slice(0, 40)}"`);
        else problem(`${label(kind)} ${number}: set degree to "${String(item.degree).slice(0, 60)}" yourself.`, { id: entry.degree.id });
      } else if (degree?.value) await set('degree', entry.degree, degree.value, item.degree);
      const field = entry.field ? entryChoice('field', entry.field, item.fieldOfStudy) : null;
      if (field?.value) await set('field of study', entry.field, field.value, item.fieldOfStudy);
      await setDate('start date', entry.start, item.startDate);
      if (!item.isCurrent) await setDate('end date', entry.end, item.endDate);
    }
    return changed;
  };

  for (const kind of ['experience', 'education']) {
    await throwIfStopped();
    if (!layout?.[kind]?.found) continue;
    const items = profile[kind];
    if (!items.length) continue;
    let entries = layout[kind].entries || [];
    entries.forEach(ownAll);
    // Only when the site requires them (2026-12-07, the Manager: "if not required, as upload resume, skip this unless
    // require to fill experience and education"; Workday's My Experience step). Required: the section says so (its
    // heading's "*" or "required", or the site's "at least one" message), or an entry on the page has a required box
    // still empty (the site checks it). Otherwise nothing is added or changed: the uploaded résumé carries them, and
    // the entries the site filled stay as they are. (Their boxes stay this step's: never sent to the AI.)
    const emptyRequired = (entry) => Object.values(entry || {}).some((part) => [part, part?.whole, part?.month, part?.year]
      .some((box) => box?.id && box.required && box.kind !== 'checkbox' && !String(box.value || '').trim()));
    const openOnly = layout[kind].required !== true;
    if (openOnly && !entries.some(emptyRequired)) {
      diag('entries-skipped', { kind, entries: entries.length });
      continue;
    }
    await say(`${label(kind)}: checking the entries against the profile…`);
    // 1. Each entry on the page with the profile's job or school that fits it best (each used once).
    const pairs = [];
    const free = new Set(items.map((_, index) => index));
    const scored = [];
    entries.forEach((entry, at) => items.forEach((item, index) => scored.push({ at, index, score: entryFit(kind, entry, item) })));
    for (const { at, index, score } of scored.sort((a, b) => b.score - a.score)) {
      if (score < 2 || !free.has(index) || pairs.some((pair) => pair.at === at)) continue;
      pairs.push({ at, index });
      free.delete(index);
    }
    // 2. Matched entries: corrected where they say otherwise.
    for (const { at, index } of pairs.sort((a, b) => a.at - b.at)) {
      await throwIfStopped();
      if (openOnly && !emptyRequired(entries[at])) continue;
      const changed = await correct(kind, entries[at], items[index], at + 1);
      if (changed.length) notes.push(`${label(kind)} ${at + 1}: ${changed.join('; ')}.`);
    }
    // 3. Empty entries already on the page take the profile's missing ones, in order.
    const isEmpty = (entry) => Object.values(entry).every((part) => {
      const boxes = [part, part?.whole, part?.month, part?.year].filter((box) => box?.id);
      return boxes.every((box) => (box.kind === 'checkbox' ? !box.value : !String(box.value || '').trim()));
    });
    const missing = [...free].sort((a, b) => a - b);
    for (const [at, entry] of entries.entries()) {
      if (!missing.length || pairs.some((pair) => pair.at === at) || !isEmpty(entry)) continue;
      if (openOnly && !emptyRequired(entry)) continue;
      const index = missing.shift();
      await correct(kind, entry, items[index], at + 1);
      notes.push(`${label(kind)} ${at + 1}: filled with ${name(kind, items[index])}.`);
    }
    // 4. Entries matching nothing in the profile: never deleted, listed for the Manager.
    for (const [at, entry] of entries.entries()) {
      if (pairs.some((pair) => pair.at === at) || isEmpty(entry)) continue;
      if (openOnly && !emptyRequired(entry)) continue;
      const said = kind === 'experience' ? `${entry.title?.value || '?'} · ${entry.company?.value || '?'}` : `${entry.school?.value || '?'}`;
      problem(`${label(kind)} ${at + 1} ("${said.slice(0, 60)}") matches nothing in the profile: check it, remove it if it is wrong.`, entry.title || entry.school || null);
    }
    // 5. Jobs or schools the page still lacks: added with the section's own Add, one at a time. The
    // entry a click opened is the one whose first box was not on the page before AND is still empty:
    // an entry already there is never taken for it (it would be written over, 2026-11-26).
    const kindStarted = Date.now();
    const anchorOf = (entry) => (entry.title || entry.school)?.id || null;
    const placed = new Set();
    const why = new Map();
    // A section whose entries have no job-title or school box (YLD's Greenhouse: "Education" = a Degree
    // list only) takes no more entries: one is enough and a new one cannot be told apart (2026-11-27).
    // (Not required: nothing added.)
    let canAdd = !openOnly && !(entries.length && entries.every((entry) => !anchorOf(entry)));
    // (No entry read, but the form already shows a lone "Degree" / "School" box: that box is the section.)
    if (canAdd && !entries.length && kind === 'education') {
      const plain = await inForm(tabId, () => globalThis.__qtsApplyForm.scanForAssist()
        .some((box) => !box.hidden && /^(degree|school|university|education|highest degree|level of education)\s*\*?$/i.test(String(box.label || '').trim()))).catch(() => false);
      if (plain) {
        canAdd = false;
        // That box is filled with the profile's degree as a question: nothing to add, nothing to report.
        missing.length = 0;
      }
    }
    for (const [count, index] of missing.entries()) {
      await throwIfStopped();
      if (!canAdd) continue;
      if (Date.now() - kindStarted > ENTRY_TIME_LIMIT[kind]) { why.set(index, 'QTS ran out of time on this section'); continue; }
      // Already shown on the page as text (a card the site imported, with its own Edit): never added twice.
      const shownName = kind === 'experience' ? items[index].companyName : items[index].institution;
      if (await inForm(tabId, (text) => globalThis.__qtsApplyForm.pageMentions(text), [shownName]).catch(() => false)) { placed.add(index); continue; }
      const point = await inForm(tabId, (k) => globalThis.__qtsApplyForm.entryAddPoint(k), [kind]).catch(() => null);
      if (!point) { why.set(index, 'QTS found no Add button for this section'); canAdd = false; continue; }
      const known = new Set(entries.map(anchorOf).filter(Boolean));
      await say(`${label(kind)}: adding ${count + 1} of ${missing.length}, ${name(kind, items[index])}…`);
      await realClick(tabId, point);
      let added = null;
      for (let waited = 0; waited < 8000 && !added; waited += 400) {
        await sleep(400);
        const now = await read();
        const opened = (now?.[kind]?.entries || []).find((entry) => anchorOf(entry) && !known.has(anchorOf(entry)) && isEmpty(entry));
        if (opened) {
          added = opened;
          layout = now;
          entries = now[kind].entries;
        }
      }
      // Nothing new and empty showed: no more clicks on Add (each would open one more entry); an
      // entry that opens late is filled by the sweep below.
      if (!added) { why.set(index, 'the Add button did not open a new entry'); canAdd = false; continue; }
      ownAll(added);
      const at = entries.indexOf(added) + 1;
      await correct(kind, added, items[index], at);
      placed.add(index);
      // An entry form with its own Save / Done (a small form or a pop-up): saved.
      const anchor = added.title || added.school;
      const save = anchor ? await inForm(tabId, (id) => globalThis.__qtsApplyForm.entrySavePoint(id), [anchor.id]).catch(() => null) : null;
      if (save) {
        await realClick(tabId, save);
        await sleep(800);
      }
      notes.push(`${label(kind)} ${at}: added ${name(kind, items[index])}.`);
      layout = (await read()) || layout;
      entries = layout?.[kind]?.entries || entries;
      entries.forEach(ownAll);
    }
    // 6. An empty entry still on the page (one that opened late, or one the site keeps) takes a job or
    // school still missing; one left over with required boxes (it stops the site's Continue) is named
    // for the Manager (QTS never deletes an entry).
    {
      if (missing.length) layout = (await read()) || layout;
      entries = layout?.[kind]?.entries || entries;
      entries.forEach(ownAll);
      const waiting = missing.filter((index) => !placed.has(index));
      const required = (entry) => Object.values(entry).some((part) => [part, part?.whole, part?.month, part?.year].some((box) => box?.required));
      for (const [at, entry] of entries.entries()) {
        if (!isEmpty(entry)) continue;
        if (openOnly && !emptyRequired(entry)) continue;
        const index = waiting.shift();
        if (index === undefined) {
          if (required(entry)) problem(`${label(kind)} ${at + 1} is empty: fill it, or delete it with its Delete button.`, entry.title || entry.school || null);
          continue;
        }
        await throwIfStopped();
        await correct(kind, entry, items[index], at + 1);
        notes.push(`${label(kind)} ${at + 1}: filled with ${name(kind, items[index])}.`);
      }
      if (!openOnly) for (const index of waiting) problem(`${label(kind)}: add ${name(kind, items[index])} yourself (${why.get(index) || 'QTS could not add it'}).`);
    }
  }
  diag('profile-entries', { ms: Date.now() - started, owned: owned.size });
  return owned;
}

async function fillApiFormPageBody(tabId, application, keepAlive, step, options, stepAttempts) {
  const helpers = self.__qtsApplyAnswers;
  // The step the AI requests count against (spendAiRequest: a limit per step, 2026-12-01).
  application.aiStep = step;
  // (A page read that fails while the page is between two addresses is tried once more, 2026-12-01.)
  const managerEditBaseline = await inForm(tabId, () => globalThis.__qtsApplyForm.managerEditRevision())
    .catch(async () => { await sleep(800); return inForm(tabId, () => globalThis.__qtsApplyForm.managerEditRevision()).catch(() => 0); });
  // The job site this page is on (its own form of a saved answer is used first): from the page itself.
  application.siteKey = helpers.siteKeyOf?.((await chrome.tabs.get(tabId).catch(() => null))?.url) || application.siteKey || '';
  const throwIfStopped = async () => {
    if (options.stop && await options.stop()) throw new ApplyStop('Stopped.', { skip: false, keepTab: false });
  };
  const say = (text) => options.onPhase?.(text);
  const used = {};
  const problems = [];
  const unresolved = [];
  const corrections = [];
  const seen = new Set();
  const metFields = new Map();
  const timings = { clean: 0, discovery: 0, ai: 0, upload: 0, fill: 0, checks: 0 };
  const stepStarted = Date.now();
  const aiCallsBefore = application.aiCalls || 0;
  let canAskAgain = false;
  // The AI request started beside the fill (startParallelAi, 2026-11-29), and whether one was sent.
  let parallelAi = null;
  let askedInParallel = false;
  let rechecked = false;
  let emptiedCount = 0;
  // Experience / Education corrections and additions, shown on the panel.
  const entryNotes = [];
  let documents = application.applyDocuments || null;
  // keep: about the page as a whole and not something a look at the page can see again.
  // (One per question and message, 2026-11-29: two "Still empty: "Please specify"." boxes were one
  // problem. The question's words, kind and required mark go with it, so the checklist lists a question
  // outside this pass's plan as its own.)
  // ---- The step record (2026-11-29, auto-apply-checklist.js) ----
  // One entry per question of this step, kept across this step's passes (and a restart): built from the
  // step's first read, updated right after each fill from that box's own read-back, never by reading the
  // whole page again. What is empty, what goes to the AI, the "new only" pass and the panel's counts are
  // read from it, box by box (never by question words). touched: the entries this pass met or changed.
  const records = self.__qtsStepRecords;
  const stepRecord = records.of(application, step);
  const touched = new Set();
  const note = (field, status, extra = {}) => {
    const entry = records.mark(stepRecord, field, status, extra);
    if (entry) touched.add(entry.key);
    return entry;
  };
  const entryOf = (field) => (field ? records.entryOf(stepRecord, field) : null);
  // Read before this pass: the entries an earlier pass met (the "new only" pass leaves them alone).
  const metBeforePass = new Set(stepRecord.questions.filter((entry) => entry.met).map((entry) => entry.key));
  const takeRead = (fields) => {
    for (const entry of records.mergeRead(stepRecord, fields || []).values()) if (entry.status === 'changed_by_manager') touched.add(entry.key);
  };
  const FAILED_PROBLEM = /did not take|did not accept|changed it after|upload failed|the site said/i;
  const problem = (message, field = null, kind = 'field', keep = false) => {
    const fieldId = field?.id ?? null;
    if (problems.some((entry) => entry.message === message && entry.fieldId === fieldId)) return;
    problems.push({ message, fieldId, kind, ...(keep ? { keep: true } : {}),
      ...(field?.label ? { label: String(field.label).slice(0, 300) } : {}), ...(field?.kind ? { fieldKind: field.kind } : {}),
      ...(typeof field?.required === 'boolean' ? { required: field.required } : {}) });
    // The record: a refused or changed answer failed; any other problem is the question's reason.
    if (fieldId == null || field?.kind === 'unread') return;
    const entry = entryOf(field);
    if (entry?.status === 'changed_by_manager') return;
    if (FAILED_PROBLEM.test(message) || kind === 'upload') note(field, 'failed', { reason: message });
    else if (entry && entry.status !== 'filled') note(field, entry.status === 'waiting_for_ai' ? 'empty' : entry.status, { reason: entry.reason || message });
  };
  const leave = (field, reason) => {
    if (!unresolved.some((entry) => entry.id === field.id)) {
      unresolved.push({ id: field.id, label: field.label, required: Boolean(field.required), ...(reason ? { reason } : {}) });
      // Left for the Manager (or the AI): empty in the record, with why ("not asked yet…" goes to the AI).
      const entry = entryOf(field);
      const refused = entry?.status === 'failed' || /the site did not take/i.test(reason || '');
      if (entry?.status !== 'changed_by_manager') note(field, refused ? 'failed' : 'empty', { reason: reason || '', left: true });
    }
  };
  const settle = (quietMs, maxMs) => inForm(tabId, (quiet, max) => globalThis.__qtsApplyForm.settled({ quietMs: quiet, maxMs: max }), [quietMs, maxMs]).catch(() => false);

  /** The step's result, after reading the page once more when anything was done on it. */
  const finish = async ({ checks = true } = {}) => {
    const checksStarted = Date.now();
    if (checks) {
      // The step's checks, read in ONE trip into the page (they were seven): attachments, required
      // questions still empty, whether the form is still shown, questions QTS could not read, frames
      // it cannot read, and the site's own error messages. Each read fails on its own, as before.
      const seen = await inForm(tabId, async () => {
        const api = globalThis.__qtsApplyForm;
        const safe = (read, fallback) => { try { return read(); } catch { return fallback; } };
        // (First, 2026-11-30: a box that holds its answer but still shows the site's "required" message
        // is touched, so the site checks it again; Greenhouse's dropdowns kept it until clicked.)
        try { await api.refreshRequiredMarks?.(); } catch { /* the checks below still run */ }
        let uploads = null;
        try {
          const verified = await api.verifyUploads();
          const missing = api.emptyRequiredUploads().filter((entry) => !verified.some((issue) => issue.id === entry.id));
          uploads = [...verified, ...missing.map((entry) => ({ ...entry, message: 'A required attachment is still missing. Check this upload manually.' }))];
        } catch { /* Reported below as "could not verify". */ }
        return {
          uploads,
          stillEmpty: safe(() => api.emptyRequired(), []),
          shown: safe(() => api.scanForm().filter((field) => !field.hidden).length, null),
          unread: safe(() => api.unreadRequired(), []),
          frames: safe(() => api.unreadableFrames(), []),
          errors: safe(() => api.fieldErrors(), []),
        };
      }).catch(() => null) || { uploads: null, stillEmpty: [], shown: null, unread: [], frames: [], errors: [] };
      const uploadProblems = seen.uploads || [{ id: null, label: 'Attachments', message: 'Could not verify the attachments. Check them before continuing.' }];
      for (const entry of uploadProblems) problem(entry.message, entry, 'upload');
      const listed = (entry) => problems.some((known) => known.fieldId && known.fieldId === entry.id);
      for (const entry of seen.stillEmpty || []) if (!listed(entry)) problem(`Still empty: "${entry.label}".`, { ...entry, required: true });
      const answeredIds = new Set(Object.values(used).map((answer) => answer.fieldId));
      for (const entry of unresolved) if (entry.required && !answeredIds.has(entry.id) && !listed(entry)) problem(`Still empty: "${entry.label}".`, entry);
      if (metFields.size && seen.shown === 0) problem('The application form is no longer shown on this page (it may have closed): open it again and check every answer before Submit.');
      // (The page's audit also lists optional questions QTS could not read since 2026-11-29: those are the
      // checklist's to show, as not verified; only a required one is a problem of this step.)
      for (const entry of (seen.unread || []).filter((item) => !listed(item) && item.required !== false)) {
        problem(entry.kind === 'unread' ? `QTS couldn't read this question — check it: "${entry.label}".` : `Still empty: "${entry.label}".`,
          { id: entry.id, label: entry.label, required: true, ...(entry.kind === 'unread' ? { kind: 'unread' } : {}) });
      }
      for (const host of [...new Set(seen.frames || [])]) problem(`Part of this page comes from ${host}, which QTS cannot read: check it for questions to answer.`);
      for (const text of seen.errors || []) problem(`The form shows: ${text}`);
      // What the site's Submit would refuse, without clicking it (2026-12-01): boxes the site's state does not
      // hold are given their answer again; what the browser's own check would refuse is listed by question.
      const submitCheck = await inPageWorld(tabId, pageSubmitCheck, ['data-qts-apply-field']).catch(() => null);
      if (submitCheck?.fixed?.length) diag('submit-check', { fixed: submitCheck.fixed.length });
      // A list showing QTS's answer while the form's own value is empty: picked again with a real click
      // (once), and the site remembered for real clicks (2026-12-01).
      for (const entry of submitCheck?.lost || []) {
        const answer = Object.values(used).find((item) => item?.fieldId === entry.id && item.step === step);
        const field = metFields.get(entry.id);
        if (!answer || !field || answer.value == null || typeof answer.value === 'boolean' || Array.isArray(answer.value)) continue;
        const again = await pickWithRealClick(tabId, field, String(answer.value), { force: true }).catch(() => ({ ok: false }));
        if (again.ok) {
          await rememberRealInputSite(tabId, 'list');
          diag('submit-check', { repicked: entry.id });
        } else {
          problem(`Submit will be refused here: "${entry.label}" (the list shows the answer, but the site did not take it: pick it again).`, { id: entry.id, label: entry.label, required: true });
        }
      }
      for (const entry of submitCheck?.refused || []) {
        const known = problems.some((item) => (entry.id && item.fieldId === entry.id) || (entry.label && String(item.message || '').includes(entry.label)));
        // (A question QTS already left for the Manager, with its reason, is not listed twice: only a box QTS
        // holds as filled, or one it never read, is a surprise at Submit.)
        const recorded = entry.id ? entryOf({ id: entry.id, label: entry.label }) : null;
        if (!known && (!recorded || recorded.status === 'filled')) problem(`Submit will be refused here: "${entry.label}" (${entry.message}).`, { id: entry.id, label: entry.label, required: true });
      }
      // The record, from this passive final check (2026-11-29): a box QTS filled that the page shows empty
      // now is empty again, and the questions QTS could not read are its unread entries (the safety net).
      for (const entry of seen.stillEmpty || []) {
        // (A résumé menu the import answered keeps showing "Select": its file is listed beside it.)
        if (application.importedMenus?.has(entry.id)) continue;
        if (entryOf(entry)?.status === 'filled') note(entry, 'empty', { reason: 'the site emptied it after QTS filled it', left: true });
      }
      records.syncUnread(stepRecord, seen.unread || []);
      for (const entry of stepRecord.questions) if (entry.status === 'unread') touched.add(entry.key);
    }
    // An AI answer that was never used (the fill ended first, or the box was answered meanwhile) leaves its
    // question as the page shows it: empty in the record (the checklist's look at the page says the rest).
    for (const entry of stepRecord.questions) {
      if (entry.status !== 'waiting_for_ai') continue;
      Object.assign(entry, { status: 'empty', reason: '' });
      touched.add(entry.key);
    }
    // Met in this pass: a later "new only" pass leaves these boxes alone.
    for (const id of metFields.keys()) {
      const entry = entryOf({ id });
      if (entry) { entry.met = true; touched.add(entry.key); }
    }
    timings.checks += Date.now() - checksStarted;
    const report = stepReport(step, metFields, used, problems, stepAttempts, { ...timings, total: Date.now() - stepStarted }, (application.aiCalls || 0) - aiCallsBefore);
    diag('step-report', report);
    // Left unanswered: by box (2026-11-29: another question with the same words being answered dropped
    // this one, so it never reached the automatic AI request). (And as the step record has it, 2026-11-29:
    // a box filled or changed by the Manager is not left.)
    const filledIds = new Set(Object.values(used).map((answer) => answer.fieldId).filter(Boolean));
    const left = unresolved.filter((entry) => !filledIds.has(entry.id) && !['filled', 'changed_by_manager'].includes(entryOf(entry)?.status));
    const recordEntries = stepRecord.questions.filter((entry) => touched.has(entry.key));
    // Where the step's time went (2026-12-01, the Manager: see on real jobs what is slow), parts of 0.5 s+.
    const secs = (ms) => `${(ms / 1000).toFixed(ms >= 10000 ? 0 : 1)} s`;
    const t = report.timingsMs || {};
    const parts = [['page', (t.wait || 0) + (t.page || 0)], ['uploads', (t.upload || 0) + (t.import || 0)], ['AI', t.ai || 0], ['filling', t.fill || 0], ['checks', t.checks || 0]]
      .filter(([, ms]) => ms >= 500).map(([name, ms]) => `${name} ${secs(ms)}`);
    const timeNote = t.total ? `Step ${step} took ${secs(t.total)}${parts.length ? `: ${parts.join(' · ')}` : ''}.` : '';
    const notes = [
      timeNote,
      emptiedCount ? `Removed ${emptiedCount} old value${emptiedCount === 1 ? '' : 's'} before filling.` : '',
      ...corrections.map((entry) => `"${entry.label}": the AI wrote "${entry.said.slice(0, 60)}"; QTS used the profile's "${entry.used.slice(0, 60)}".`),
      ...entryNotes,
    ].filter(Boolean);
    // askedInParallel: this fill sent the AI its questions itself (the runner's automatic request after it
    // then counts as the step's one extra round, for questions that appeared later).
    // recordEntries: the step record's entries this pass met or changed (the checklist's questions).
    return { used, problems, canAskAgain, report, unresolved: left, provisional: [], recordEntries, ...(askedInParallel ? { askedInParallel: true } : {}), ...(notes.length ? { notice: notes.join(' ') } : {}) };
  };

  // A question answered in this step that still shows its answer is never filled again (a page that
  // draws it anew after the pick gives it a new id).
  // (Never another question with the same words whose own box is still on the page, 2026-11-29: a second
  // "Please confirm" group was skipped as answered, its first option's label read as "Yes".)
  // (By the step record since 2026-11-29: the box's own entry, found again by its signature when the site
  // drew it anew, and the answer QTS filled into it; never another question's with the same words.)
  const usedOf = (entry) => (entry?.status === 'filled' && entry.usedKey && used[entry.usedKey]?.fieldId === entry.usedFieldId ? used[entry.usedKey] : null);
  const stillAnswered = async (field) => {
    const before = usedOf(entryOf(field));
    if (!before || before.step !== step) return false;
    return inForm(tabId, (entry, earlierId, text) => {
      const api = globalThis.__qtsApplyForm;
      if (earlierId && earlierId !== entry.id && api.findField?.(earlierId)) return false;
      if (!api.isUnanswered(entry)) return true;
      return api.choiceShown(entry.id, text);
    }, [field, before.fieldId || null, answerText(before.value)]).catch(() => false);
  };

  const needDocuments = async () => {
    if (documents) return documents;
    documents = await fetchApplyDocuments(application.attemptId, application.documentPaths);
    if (!self.__qtsSiteSessions.documentsBelong(documents.paths, application.candidate)) {
      documents = null;
      throw new ApplyStop(`The PDFs saved for this job are not named after ${candidateNameOf(application)}, so QTS did not attach them. Check the job's documents.`, { skip: false });
    }
    application.documentsFolder = documents.folder;
    application.applyDocuments = documents;
    return documents;
  };

  // Replace ordinary document attachments without importing or rebuilding the profile.
  const attachDocuments = async (plan) => {
    // Resume parsing can overwrite Education, Experience and Skills. Attach the
    // documents to their ordinary upload boxes without invoking profile import.
    const uploadStarted = Date.now();
    if (plan.uploads.length) await say('Attaching the documents…');
    let uploaded = false;
    const holds = (id) => inForm(tabId, (box) => globalThis.__qtsApplyForm.uploadHolds(box), [id]).catch(() => false);
    for (const { field, answer } of plan.uploads) {
      await throwIfStopped();
      if (await holds(field.id)) continue;
      const ready = await needDocuments();
      const file = { ...ready[answer.file], mimeType: 'application/pdf' };
      const name = answer.file === 'coverLetter' ? 'cover letter' : 'résumé';
      if (!file.base64) {
        if (field.required) problem(`Upload the ${name} by hand: "${field.label}".`, field, 'upload');
        continue;
      }
      // Each PDF once per application (2026-11-30, the Manager's rule): this PDF already went up (an earlier
      // step, the site's résumé import, an earlier look at this step), so it is not sent again.
      if (pdfUploadedOnce(application, file)) {
        if (await boxShowsUpload(tabId, field.id)) {
          note(field, 'filled', { answer: file.filename || name, source: 'documents', reason: '', left: false });
        } else {
          note(field, 'empty', { reason: `the ${name} was already uploaded once for this job`, left: true });
          if (field.required) problem(pdfOnceMessage(name, field.label), field, 'upload');
        }
        continue;
      }
      const outcome = await fillAndCheck(tabId, field, answer, file, seen);
      if (outcome.ok) {
        uploaded = true;
        if (file.filename) application.uploadedFileNames.add(file.filename);
        application.stuckBoxes.delete(field.id);
        note(field, 'filled', { answer: file.filename || name, source: 'documents', reason: '', left: false });
        continue;
      }
      // (2026-12-04) A site that swaps its upload box for the file's name once attached (Greenhouse): the box is
      // gone, the name shows. That is attached: counted, and remembered so the PDF is never sent again.
      if (outcome.gone && file.filename
        && await inForm(tabId, (name) => String(document.body?.innerText || '').includes(name), [file.filename]).catch(() => false)) {
        uploaded = true;
        application.uploadedFileNames.add(file.filename);
        application.stuckBoxes.delete(field.id);
        note(field, 'filled', { answer: file.filename, source: 'documents', reason: '', left: false });
        continue;
      }
      if (outcome.gone || outcome.preserved) continue;
      // Sent but not seen yet (a site redrawing its uploads while it reads the résumé, Telekom): looked
      // at again for up to 6 s once the page settles; shown by then, it is attached.
      if (outcome.manualUpload && !['rejected', 'mismatch'].includes(outcome.uploadState)) {
        let shown = false;
        for (let waited = 0; waited < 6000 && !shown; waited += 1000) {
          await sleep(1000);
          shown = await holds(field.id);
        }
        if (shown) {
          uploaded = true;
          if (file.filename) application.uploadedFileNames.add(file.filename);
          application.stuckBoxes.delete(field.id);
          note(field, 'filled', { answer: file.filename || name, source: 'documents', reason: '', left: false });
          continue;
        }
      }
      // A cover letter that could not be attached is typed instead where the site offers it.
      const typed = !outcome.manualUpload && answer.file === 'coverLetter' && application.job.coverLetterText
        && await inForm(tabId, (id) => globalThis.__qtsApplyForm.enterManually(id), [field.id]).catch(() => false);
      // (A résumé not attached is always told, also where the site leaves it optional: HiBob's "Add file",
      // 2026-12-06, showed "Nothing needs you" with no résumé sent.)
      if (!typed && (field.required || outcome.manualUpload || answer.file === 'resume')) problem(outcome.manualUpload ? outcome.error : `The ${name} upload failed: add it by hand ("${field.label}") from the folder above.`, field, 'upload');
    }
    if (uploaded) await settle(400, 4000);
    timings.upload += Date.now() - uploadStarted;
    return uploaded;
  };

  // A quick Ask AI (the page and step just filled, options.quick): straight to the questions still
  // empty. The page, its sign-in and its old values were seen to by that fill; what the Manager has
  // typed since is marked on each box as they type, so nothing needs looking at again.
  const quick = options.quick === true;
  // 0. The page: a sign-in or human check is the Manager's, and nothing is sent or filled for it.
  await inForm(tabId, (context) => globalThis.__qtsApplyForm.setUploadContext(context), [{ attemptId: application.attemptId, step }]);
  let phaseAt = Date.now();
  const phase = (name) => { timings[name] = (timings[name] || 0) + (Date.now() - phaseAt); phaseAt = Date.now(); };
  // (2026-11-29) The step was already found (navigation or the step watcher): a first step of 2 questions
  // is enough, and a wait that runs out never ends the application; the step is reported instead (a
  // read-only Review step, or a page with nothing to fill, used to stop the run after 25 s).
  let nothingToFill = false;
  if (!quick) {
    // A pop-up over the application form that hides all its questions (justjoin.it's "Create an account and
    // apply smarter" over its Easy Apply form, 2026-12-01): closed first, at most twice. Only a pop-up with
    // no questions of its own, and only while no question shows.
    const shownCount = () => inForm(tabId, () => globalThis.__qtsApplyForm.scanForAssist().filter((field) => !field.hidden && !field.disabled && !field.unrelated && !field.account).length).catch(() => 0);
    for (let closed = 0; closed < 2 && !(await shownCount())
      && await inForm(tabId, () => globalThis.__qtsApplyForm.closeBlockingPopup?.() ?? false).catch(() => false); closed += 1) {
      diag('popup-closed', { step });
      await sleep(600);
    }
    // (A later pass on the same step needs one look, not two steady ones, 2026-11-30.)
    // (A first step the page shows as the form's start with one question, Jobvite's location list, 2026-12-04:
    // one is enough; waiting for two took 25 s.)
    const formStart = step === 1 && !application.tabMoved
      && (await inForm(tabId, () => globalThis.__qtsApplyForm.classifyPage()?.type).catch(() => '')) === 'partial_application_form';
    const waited = await waitForFormFields(tabId, { minFields: step > 1 || application.tabMoved || formStart ? 1 : 2, pollMs: 300, steadyPolls: options.newOnly || options.onlyEmpty ? 1 : 2 }).then(() => true, (error) => {
      if (error instanceof ApplyStop && !/did not appear/i.test(String(error.message || ''))) throw error;
      return false;
    });
    if (!waited) {
      const visible = await inForm(tabId, () => globalThis.__qtsApplyForm.scanForAssist().filter((field) => !field.hidden && !field.disabled && !field.unrelated && !field.account).length).catch(() => 0);
      // (Decided after the page's kind is read below: an account or code page goes back to the finding.)
      if (!visible) nothingToFill = true;
    }
  }
  // A new step (after the Manager's Next) is read only once it has finished drawing: still for 0.5 s and
  // nothing loading, at most 5 s (2026-11-29: Workday draws a step in parts, and the questions that came
  // last were never filled). A pass for questions that appeared later needs no such wait.
  if (!quick && step > 1 && !options.newOnly && !options.again) {
    await inForm(tabId, () => globalThis.__qtsApplyForm.stepReady?.({ quietMs: 500, maxMs: 5000 }) ?? true).catch(() => true);
  }
  phase('wait');
  if (!quick && !options.newOnly && !options.onlyEmpty) await inForm(tabId, () => globalThis.__qtsApplyForm.declineCookies()).catch(() => false);
  const page = quick ? null : await inForm(tabId, () => globalThis.__qtsApplyForm.classifyPage()).catch(() => null);
  // An account or code page met here (the step was read while the site was still drawing it, Workday's
  // Create Account, 2026-11-29): handed back to the finding, which creates the account or signs in and
  // reads emailed codes by itself, as on the way to the form. Never left as "nothing to fill".
  if (['authentication_required', 'registration_required', 'verification_required', 'email_first_application'].includes(page?.type)) {
    throw new ApplyStop('An account or code page: QTS goes on to the form from here.', { skip: false, keepTab: true, pageType: page.type });
  }
  if (nothingToFill) {
    problem('The page shows no questions QTS can fill. If you clicked the site’s Submit, click "Submitted"; otherwise check the page.', null, 'field', true);
    return finish({ checks: false });
  }
  const gate = quick ? null : await inForm(tabId, () => globalThis.__qtsApplyForm.pageGate()).catch(() => null);
  if (gate?.kind === 'bot_check') {
    problem(`Solve the human check ("${String(gate.text).slice(0, 60)}") yourself. QTS does not get around it.`, null, 'field', true);
    return finish({ checks: false });
  }
  // The page scrolled down and back for sections drawn only when reached: on the step's first fill only
  // (2026-11-30: a pass for questions that appeared later, or the AI's round, scrolled the whole page again;
  // those questions are already on the page).
  const laterPass = Boolean(options.newOnly || options.onlyEmpty);
  if (!quick && !laterPass) await inForm(tabId, () => globalThis.__qtsApplyForm.revealLazySections()).catch(() => null);
  phase('page');

  // Boxes met on an earlier pass are the Manager's now: never emptied or filled again (only their
  // own Fill again or Ask AI again goes back over them).
  const metBefore = new Set(application.cleanedBoxes);
  // The old attachments' clean-up (after the résumé import, below): null until it has run.
  let cleaned = null;
  // The lists' choices read for the step's one AI request (by box id), and the lists that showed none when
  // opened (a search) or were not opened (a place): the rounds below take them as read, never opening them again.
  const listChoicesRead = new Map();
  const listChoicesNone = new Set();

  // ---- The AI beside the fill (2026-11-29, the Manager's choice; ONE request per step since 2026-12-07) ----
  // Every question of the step goes to the AI in ONE request (2026-12-07, the Manager: "must send all questions
  // to ai at a once per page or per step", "make sure no missing questions"), sent right after the step is read
  // and BEFORE the résumé import and the uploads (the Manager: "before uploading pdf, should send questions so
  // that can make autofilling more faster"): the AI answers while the site reads the résumé, QTS attaches the
  // documents and waits for the site. Only the request runs beside it: every click and key press in the tab
  // stays one after another.
  // Lists go WITH their choices (the Manager's rule: every option goes to the AI): the page's own list data
  // (React Select), the choices the job site publishes (Greenhouse), this site's same list read before, else
  // one look at the list (opened and closed again; nothing uploads yet, so clicking is safe). Never a search
  // typed letter by letter (2026-12-07, the Manager: "do not typing one by one letter, instead, full filling"):
  // a list that shows nothing until typed into (a city search) goes as "choicesUnknown" and its answer is pasted
  // whole when filled; a place (city, location, address, country) is not opened at all (its one try fills it).
  // Never sent: a box holding a value, links other than LinkedIn or GitHub, the cover letter (QTS types the
  // generated one), uploads, and nothing at all when nothing needs the AI. Its answers, when it replies, are
  // checked as every answer is (the profile's facts win) and filled; what the Manager typed meanwhile stays.
  // options.aiParallel: the runner's say (the fill on arrival, the AI on, no password box on the form).
  const startParallelAi = async (read) => {
    if (!options.aiParallel || quick || options.onlyEmpty || options.newOnly || options.again || parallelAi) return;
    // Boxes met on an earlier pass are the Manager's (as "reviewed" below). (Known once the clean-up has run;
    // before it, the step record below keeps them out.)
    const met = new Set((cleaned?.boxKeys || []).filter(([, key]) => metBefore.has(key)).map(([id]) => id));
    // (And as the step record has it, 2026-11-29: never a box filled, changed by the Manager, or already
    // waiting for the AI.)
    const open = read.filter((field) => !field.hidden && !field.disabled && !field.unrelated && !field.account && !field.managerChanged
      && !field.trackingValue && !field.cardForm && !field.otherLink && field.kind !== 'file' && !met.has(field.id)
      && !['filled', 'changed_by_manager', 'waiting_for_ai'].includes(entryOf(field)?.status))
      .map((field) => ({ ...field, managerEditBaseline }));
    if (!open.length) return;
    const empty = await onlyEmptyFields(tabId, open, new Set());
    if (!empty.length) return;
    const discoveryStarted = Date.now();
    // Choices the page already holds (React Select's own data) and those the job site publishes: nothing opened.
    await reactListOptions(tabId, empty).catch(() => 0);
    await addSiteChoices(tabId, empty).catch(() => 0);
    let plan = helpers.planApiFields(empty, application.candidate, application.savedAnswers, answerContext(application));
    const forAi = new Set(plan.ai.map((entry) => entry.field.id));
    const places = new Set(plan.ai.filter((entry) => entry.verifyWith?.place || entry.check?.place).map((entry) => entry.field.id));
    // The other lists the AI answers whose choices are not read yet: looked at once each.
    // (And a Workday prompt list, 2026-12-07: its groups opened in turn, "Job Boards" → "Job Boards - LinkedIn".)
    const lists = empty.filter((field) => (['combobox', 'menu'].includes(field.kind) || (field.kind === 'text' && field.workdayPrompt === true))
      && !(field.options?.length) && forAi.has(field.id) && !places.has(field.id));
    if (lists.length) {
      await say('Reading the questions…');
      const changedByLooking = await readComboboxOptions(tabId, lists, options.stop, application.candidate);
      for (const field of changedByLooking) problem(`Check "${field.label}": looking at its choices changed it; set it as it should be.`, field);
      // Decided again: the choices are known now.
      plan = helpers.planApiFields(empty, application.candidate, application.savedAnswers, answerContext(application));
    }
    for (const field of empty) {
      if (field.options?.length) {
        listChoicesRead.set(field.id, { options: field.options, ...(field.optionsSource ? { optionsSource: field.optionsSource } : {}), ...(field.optionsPartial ? { optionsPartial: true } : {}),
          ...(field.promptGroups ? { promptGroups: field.promptGroups } : {}) });
      } else if (lists.includes(field) || places.has(field.id)) listChoicesNone.add(field.id);
    }
    timings.discovery += Date.now() - discoveryStarted;
    const named = (field) => HAS_WORDS.test(field.label || '');
    const entries = plan.ai.filter((entry) => !entry.check && !entry.field.otherLink
      && !(named(entry.field) && application.aiRefused?.get(entry.field.label)));
    // As before, the automatic request comes only for a question nothing else answers ("not asked yet");
    // one whose own answer failed the answer check goes with it.
    if (!entries.some((entry) => !entry.typeProblem)) return;
    const fields = entries.map((entry) => entry.field);
    const signatures = questionSignatures(read);
    const abort = new AbortController();
    const before = application.aiAbortSignal;
    const signal = before && typeof AbortSignal.any === 'function' ? AbortSignal.any([before, abort.signal]) : abort.signal;
    application.parallelAiAbort = abort;
    application.aiAbortSignal = signal;
    // ChatGPT: its tab is not brought to the front for this request (the job's tab keeps working).
    application.aiInBackground = true;
    application.aiReview = [];
    application.aiUnanswered = [];
    application.onAi?.({ state: 'asking', provider: 'AI', focused: false });
    diag('ai-parallel', { step, questions: fields.length, lists: lists.length, unknownChoices: fields.filter((field) => ['combobox', 'menu'].includes(field.kind) && !field.options?.length).length });
    const started = Date.now();
    const promise = (async () => {
      let ok = false;
      try {
        const replied = await askAiForAnswers(application, fields, keepAlive);
        const notes = (application.aiReview || []).splice(0);
        const unanswered = (application.aiUnanswered || []).splice(0);
        ok = !aiSaidNothing(replied, notes);
        return { replied: replied || {}, reviewed: notes, unanswered };
      } catch (error) {
        return { error };
      } finally {
        timings.ai += Date.now() - started;
        application.aiInBackground = false;
        if (application.aiAbortSignal === signal) application.aiAbortSignal = before;
        if (application.parallelAiAbort === abort) application.parallelAiAbort = null;
        application.onAi?.({ state: 'done', provider: 'AI', focused: false, ok });
      }
    })();
    parallelAi = {
      promise,
      ids: new Set(fields.map((field) => field.id)),
      bySignature: new Map(fields.map((field) => [signatures.get(field.id)?.signature, field.id]).filter(([key]) => key)),
      byLoose: new Map(fields.map((field) => [signatures.get(field.id)?.loose, field.id]).filter(([key]) => key)),
      consumed: false,
    };
    // The record: these questions wait for the AI's answer (filled, or left with why, when it comes).
    for (const field of fields) note(field, 'waiting_for_ai', { reason: '', left: false });
    askedInParallel = true;
  };
  // The step's first read (2026-11-29: in every pass, not only with the AI beside the fill): the step
  // record is built from it, the AI request (when any) starts from it, the uploads below use it, and the
  // first round reuses it when the page's watcher saw nothing change since (no second whole-page read).
  // (Before the résumé import since 2026-12-07: the one AI request goes out first.)
  let startRead = null;
  let startWatched = false;
  if (!quick) {
    const first = await inForm(tabId, () => {
      const api = globalThis.__qtsApplyForm;
      return { fields: api.scanForAssist({ fullNotes: true }), stepName: api.stepNameNow?.() || '' };
    }).catch(() => null);
    startRead = first?.fields || null;
    if (first?.stepName && !stepRecord.stepName) stepRecord.stepName = String(first.stepName).slice(0, 80);
    if (startRead) {
      takeRead(startRead);
      startWatched = await inForm(tabId, () => typeof globalThis.__qtsApplyForm.watchForm === 'function' && globalThis.__qtsApplyForm.watchForm()).catch(() => false);
      await startParallelAi(startRead).catch((error) => {
        if (error instanceof ApplyStop) throw error;
        diag('ai-parallel-failed', { error: String(error?.message || error).slice(0, 160) });
      });
    }
  }
  phase('ask');

  // Résumé first (the Manager, 2026-11-27): a site's "Import resume from ▾" menu gets the résumé once
  // per application, the site fills the form from it, and QTS then fills everything as usual.
  // (After the step's one AI request is sent since 2026-12-07: the AI answers while the site reads the résumé.)
  // importDone: the site took the résumé in, so the page read above may have changed since.
  let importDone = false;
  if (!quick && !application.resumeImportTried) {
    let readError = '';
    const ready = await needDocuments().catch((error) => { readError = String(error?.message || error).slice(0, 300); return null; });
    // (2026-12-01: a PDF that could not be read was left out without a word; the panel only said the
    // upload was missing. The reason is shown now.)
    if (readError) problem(`The résumé and cover letter were not uploaded: ${readError}`, null, 'upload');
    // (Not when the résumé already went up in this application, 2026-11-30: each PDF once.)
    if (ready?.resume?.base64 && !pdfUploadedOnce(application, ready.resume)) {
      const imported = await inForm(tabId, (file) => globalThis.__qtsApplyForm.importResume(file), [{ ...ready.resume, mimeType: 'application/pdf' }]).catch(() => null);
      // No such menu: the site's own "Autofill from resume" upload box (Ashby), when shown and empty.
      if (!imported?.found) {
        const boxes = await inForm(tabId, () => globalThis.__qtsApplyForm.scanForm()).catch(() => []);
        const box = (boxes || []).find((field) => !field.hidden && helpers.isAutofillUpload(field));
        if (box) {
          application.resumeImportTried = true;
          const outcome = await fillAndCheck(tabId, box, { file: 'resume', source: 'documents' }, { ...ready.resume, mimeType: 'application/pdf' }, seen).catch(() => null);
          // Sent, and the site still reading it ("Autofill from resume" on Ashby, 2026-12-01: QTS looked too
          // soon, took it for not attached and uploaded the résumé a second time into "Resume"): the site is
          // given up to 15 s to finish; either way it went up, so it counts as the one upload.
          const pending = outcome?.manualUpload && outcome.uploadState === 'pending';
          if (pending) {
            await say('The site is reading the résumé…');
            for (let waited = 0; waited < 15000; waited += 500) {
              await sleep(500);
              if (!(await inForm(tabId, () => globalThis.__qtsApplyForm.pageUploadBusy()).catch(() => false))) break;
            }
          }
          // The site's own import is the résumé's one upload in this application.
          if (outcome?.ok || outcome?.preserved || pending) notePdfUploaded(application, ready.resume);
          if (outcome?.ok || outcome?.preserved || pending) {
            importDone = true;
            await say('The site is reading the résumé…');
            await sleep(1500);
            // (Also when the box showed the file at once, 2026-12-07: the AI's answers now come back while the
            // site still reads the résumé, and filling then lost them when the site redrew its form; before, the
            // AI request after the import made that wait. While the page says it is busy, at most 15 s.)
            for (let waited = 0; waited < 15000 && await inForm(tabId, () => globalThis.__qtsApplyForm.pageUploadBusy()).catch(() => false); waited += 500) await sleep(500);
            await settle(800, 6000);
          }
        }
      }
      if (imported?.found) {
        application.resumeImportTried = true;
        if (imported.ok) notePdfUploaded(application, ready.resume);
        if (imported.ok) {
          importDone = true;
          // (The résumé's own attachment menu, Jobvite's "Add Resume*": answered by this upload, 2026-12-08.)
          if (imported.menuId) {
            const menu = (startRead || []).find((field) => field.id === imported.menuId) || { id: imported.menuId, label: 'Resume', kind: 'menu', required: true };
            note(menu, 'filled', { answer: ready.resume.filename || 'résumé', source: 'documents' });
            application.importedMenus ||= new Set();
            application.importedMenus.add(imported.menuId);
          }
          await say('The site is reading the résumé…');
          await sleep(1500);
          // (While the page says it is busy reading it, at most 15 s, 2026-12-07: see the upload box above.)
          for (let waited = 0; waited < 15000 && await inForm(tabId, () => globalThis.__qtsApplyForm.pageUploadBusy()).catch(() => false); waited += 500) await sleep(500);
          await settle(800, 6000);
          await waitForFormFields(tabId, { minFields: 3, pollMs: 300, steadyPolls: 2 }).catch(() => null);
        } else if (imported.error) problem(imported.error, null, 'upload');
      }
    }
  }
  phase('import');

  // Replace ordinary answers directly; only stale attachments are removed up front.
  await throwIfStopped();
  application.uploadedFileNames ||= new Set();
  const cleanStarted = Date.now();
  cleaned = quick ? { keys: [], boxKeys: [], stuck: [], emptied: [] } : await inForm(tabId, (given) => globalThis.__qtsApplyForm.emptyOldAnswers(given), [{
    known: [...application.cleanedBoxes],
    seedOnly: application.seedCleanOnce === true,
    values: false,
    keepValues: [application.job?.title, application.job?.company].filter(Boolean),
    uploads: true,
    keepFiles: [...application.uploadedFileNames],
    // (The step goes into every box's key, 2026-12-01: see emptyOldAnswers.)
    stepKey: step,
  }]).catch(() => null);
  application.seedCleanOnce = false;
  timings.clean = Date.now() - cleanStarted;
  if (!cleaned) {
    problem('QTS could not inspect the existing attachments. Choose Fill again to retry.', null, 'field', true);
    canAskAgain = true;
    return finish({ checks: false });
  }
  for (const key of cleaned.keys || []) application.cleanedBoxes.add(key);

  // Attach this job's documents before replacing ordinary answers.
  let uploadedFirst = false;
  // (A "new only" pass, for questions that appeared later or a step met again, touches no upload.)
  if (!quick && !options.onlyEmpty && !options.newOnly) {
    // Look again after an attachment in case the site reveals another upload box.
    for (let pass = 0; pass < 3; pass += 1) {
      await throwIfStopped();
      // (The first look is the step's first read when there is one, 2026-11-29: not read twice. Not after the
      // site took the résumé in, 2026-12-07: that read came before it, and the site may have redrawn its form.)
      const shown = (pass === 0 && !importDone && startRead) || (await inForm(tabId, () => globalThis.__qtsApplyForm.scanForAssist({ fullNotes: true })).catch(() => [])) || [];
      const files = shown.filter((field) => field.kind === 'file' && !field.hidden && !field.disabled && !field.cardForm).map(field => ({ ...field, managerEditBaseline }));
      if (!files.length) break;
      const filePlan = helpers.planApiFields(files, application.candidate, application.savedAnswers, answerContext(application));
      if (filePlan.uploads.length) await needDocuments();
      const attached = await attachDocuments(filePlan);
      if (!attached) break;
      uploadedFirst = true;
      // (attachDocuments already waited for the page to settle: no second wait here, 2026-11-29.)
      // The site rebuilds its form after an import or upload (Oracle: "Uploading…", fields loading):
      // looked at again only once it is done and its boxes are there and steady (at most 90 s: the form
      // is hidden while a file is still uploading, and a cover letter can take a minute).
      await say('Waiting for the site to finish reading the documents…');
      let steady = 0;
      let last = -1;
      // As many boxes as the page showed before (at most 3): a page whose only box is the upload
      // (Dropbox's first step) is not waited on; one that hid its form while uploading (Oracle) is.
      const boxesBefore = Math.min(3, shown.filter((field) => !field.hidden && !field.disabled && field.kind !== 'file').length);
      // (A page that never shows itself busy and keeps its boxes is done at the first look: 3 steady
      // looks only after it was busy or its boxes changed, 2026-11-27: justjoin waited ~3 s for nothing.)
      let sawBusy = false;
      for (let waited = 0; waited < 90000 && steady < (sawBusy ? 3 : 1); waited += 500) {
        if (waited) await sleep(500);
        const look = await inForm(tabId, () => ({
          busy: globalThis.__qtsApplyForm.pageUploadBusy() || /fields-loading/i.test(document.body?.innerText || ''),
          boxes: globalThis.__qtsApplyForm.scanForAssist().filter((field) => !field.hidden && !field.disabled && field.kind !== 'file').length,
        })).catch(() => null);
        if (!look || look.busy || look.boxes < boxesBefore || (last !== -1 && look.boxes !== last)) sawBusy = true;
        steady = look && !look.busy && look.boxes >= boxesBefore && (last === -1 || look.boxes === last) ? steady + 1 : 0;
        last = look?.boxes ?? -1;
      }
    }
  }
  // (Ask AI goes over every box still empty, reviewed or not.)
  const reviewed =new Set(options.again || options.onlyEmpty ? [] : (cleaned.boxKeys || []).filter(([, key]) => metBefore.has(key)).map(([id]) => id));
  for (const box of cleaned.stuck || []) application.stuckBoxes.set(box.id ?? box.label, box);
  emptiedCount = (cleaned.emptied || []).length;
  // A short wait until the page is quiet (0.3 s when it already is), also after uploads: a site that reads
  // the résumé without showing it is busy may still be redrawing its form (kept, 2026-11-29 review).
  if (!quick) await settle(300, 1500);
  phase('settle');

  // Experience and Education (2026-11-26): every entry checked against the profile and corrected, the
  // missing jobs and schools added with the section's own Add; never deleted. Their boxes are this
  // step's, so the questions below never fill them. (Not in a "new only" pass: the entries were done.)
  if (!quick && !options.onlyEmpty && !options.newOnly && application.basicApply !== true) {
    const entryStarted = Date.now();
    const ownedEntries = await checkProfileEntries(tabId, application, { seen, problem, say, notes: entryNotes, managerEditBaseline, throwIfStopped })
      .catch((error) => { if (error instanceof ApplyStop) throw error; problem(`Experience / Education could not be checked: ${error?.message || error}`); return new Set(); });
    for (const id of ownedEntries) seen.add(id);
    timings.fill += Date.now() - entryStarted;
  }
  phase('entries');

  // The AI is called at most once per fill (one Ask AI = one call): a question that appears later in
  // this fill, or an answer the site refuses, is left for the Manager and the next Ask AI.
  let aiAsked = false;
  // Light fill (default; storage qtsApplyLightFill=false turns it off): after a round, the quick look
  // (address, number of boxes, error marks; no layout work) decides whether the page changed. Unchanged,
  // the next full read of every question is skipped; only the cheap "required question still empty"
  // check runs, and a full read follows only when it finds one to try again.
  const lightFill = (await chrome.storage.local.get('qtsApplyLightFill').catch(() => ({}))).qtsApplyLightFill !== false;
  const glanceKey = () => inForm(tabId, () => globalThis.__qtsApplyForm.stepGlance?.()?.key ?? null).catch(() => null);
  let quietAfterFill = false;
  // Places (city, location, address, country) filled in this pass: ONE try (the Manager's rule,
  // 2026-11-30/12-01): the extra round for required boxes still empty never fills them again.
  const placeTried = new Set();
  // The first round reuses the step's first read when the page's watcher saw no box appear or go since,
  // and no document went up (2026-11-29: one whole-page read at a step's start, not two). (Nor the site took the
  // résumé in after that read, 2026-12-07: its values may have changed with no box added or gone.)
  let reuseRead = null;
  if (startRead && startWatched && !uploadedFirst && !importDone) {
    const since = await inForm(tabId, () => globalThis.__qtsApplyForm.formChanges?.({ quietMs: 0, maxMs: 0 }) ?? null).catch(() => null);
    if (since && !since.added && !since.removed && !since.addressChanged) reuseRead = startRead;
  }
  // The "new only" pass, from the step record: a box an earlier pass met is left as it is.
  const metEarlier = (field) => Boolean(options.newOnly) && metBeforePass.has(entryOf(field)?.key);
  // Rounds: a question that appears after an earlier answer goes through the same steps, alone.
  for (let round = 0; round <= APPLY_FILL_ROUNDS; round += 1) {
    await throwIfStopped();
    if (quietAfterFill) {
      quietAfterFill = false;
      // Complete before review (as below, without the full read): a required question still empty
      // gets one more round, as if new.
      if (rechecked) break;
      rechecked = true;
      const empty = await inForm(tabId, () => globalThis.__qtsApplyForm.emptyRequired()).catch(() => []);
      let again = 0;
      for (const entry of empty || []) {
        if (problems.some((known) => known.fieldId && known.fieldId === entry.id)) continue;
        if (placeTried.has(entry.id)) continue;
        if (await stillAnswered(metFields.get(entry.id) || entry)) continue;
        seen.delete(entry.id);
        again += 1;
      }
      if (!again) break;
    }
    // 2. Read every question the page shows now (the first round: the step's first read, when unchanged).
    // Each read goes into the step record: a question that appeared is a new entry, a box drawn anew is
    // found again by its signature.
    const fields = (round === 0 && reuseRead) || await inFormOnceMore(tabId, () => globalThis.__qtsApplyForm.scanForAssist({ fullNotes: true }), [], []) || [];
    if (fields !== reuseRead) takeRead(fields);
    // Whether the page's watcher is there (2026-11-29, started right before the filling, see 5. and 6.).
    const watching = lightFill && await inForm(tabId, () => typeof globalThis.__qtsApplyForm.watchForm === 'function').catch(() => false);
    // The page as this round read it, to tell after the filling whether anything new appeared.
    const readKey = lightFill && !watching ? await glanceKey() : null;
    let fresh = [];
    for (const field of fields) {
      // (A card form's box is the entry step's; one it left that is required and still empty, Oracle's
      // "Degree*" in an opened Education card, is filled like any question, 2026-11-27.)
      // (Never a place: a past job's "Location" is where that job was, from its own profile entry, never the
      // candidate's own city, 2026-12-06.)
      if (field.cardForm && /\b(location|city|town|country|address|state|province|region)\b/i.test(field.label || '')) continue;
      if (field.cardForm && !(field.required && await inForm(tabId, (entry) => globalThis.__qtsApplyForm.isUnanswered(entry), [field]).catch(() => false))) continue;
      if (field.hidden || field.disabled || field.unrelated || field.account || (field.managerChanged && !options.again && !options.onlyEmpty) || field.trackingValue || reviewed.has(field.id) || metEarlier(field) || seen.has(field.id)) continue;
      if (!options.onlyEmpty && await stillAnswered(field)) {
        seen.add(field.id);
        // (Its answer follows the box the site drew anew: by the record's entry, never by its words.)
        const own = entryOf(field);
        if (usedOf(own)) {
          used[own.usedKey].fieldId = field.id;
          own.usedFieldId = field.id;
        }
        continue;
      }
      fresh.push({ ...field, managerEditBaseline });
    }
    // Ask AI: only boxes still empty (required or not); whatever holds a value stays. A "new only" pass
    // (2026-11-29: questions that appeared after the fill, or a step met again): boxes never met before
    // AND empty now; what the Manager typed, chose or cleared is never touched.
    const heldValue = options.onlyEmpty || options.newOnly ? fresh : [];
    if (options.onlyEmpty || options.newOnly) fresh = await onlyEmptyFields(tabId, fresh, seen);
    // Personal facts win (2026-11-29, the Manager's rule), in every pass: a box the site filled itself (a
    // country from where the visitor is, a city or a name read wrongly from the résumé) whose value is not
    // the candidate's personal fact (names, email, phone and its country code, city, postal code, country,
    // nationality) is filled with the profile's value though it is not empty, a box met on an earlier pass
    // too. What QTS wrote there, and whatever the Manager typed, chose or cleared, stays.
    {
      const kept = new Set(fresh.map((field) => field.id));
      const holding = [...heldValue.filter((field) => !kept.has(field.id)),
        ...fields.filter((field) => (reviewed.has(field.id) || metEarlier(field)) && !seen.has(field.id) && !field.hidden && !field.disabled && !field.unrelated && !field.account
          && !field.trackingValue && !field.cardForm).map((field) => ({ ...field, managerEditBaseline }))]
        .filter((field) => !field.managerChanged && field.kind !== 'file');
      if (holding.length) {
        const replace = await siteValuesToReplace(tabId, application, holding);
        for (const field of holding) seen.add(field.id);
        if (replace.size) {
          const order = new Map(fields.map((field, index) => [field.id, index]));
          fresh = [...fresh, ...holding.filter((field) => replace.has(field.id)).map((field) => ({ ...field, replacesSite: true }))]
            .sort((one, other) => (order.get(one.id) ?? 0) - (order.get(other.id) ?? 0));
        }
      }
    }
    if (!fresh.length) {
      // Complete before review: a required question still empty gets one more round, as if new.
      if (rechecked) break;
      rechecked = true;
      const empty = await inForm(tabId, () => globalThis.__qtsApplyForm.emptyRequired()).catch(() => []);
      let again = 0;
      for (const entry of empty || []) {
        if (problems.some((known) => known.fieldId && known.fieldId === entry.id)) continue;
        if (await stillAnswered(fields.find((field) => field.id === entry.id) || entry)) continue;
        seen.delete(entry.id);
        again += 1;
      }
      if (!again) break;
      continue;
    }
    for (const field of fresh) {
      seen.add(field.id);
      metFields.set(field.id, field);
      // (Met in this pass: the checklist lists it from its record entry.)
      const entry = entryOf(field);
      if (entry) touched.add(entry.key);
    }

    // Lists the AI must choose from are opened; a list the profile answers is not.
    await say('Reading the questions…');
    const discoveryStarted = Date.now();
    // The lists already read for the step's one AI request (2026-12-07): their choices as read then, never
    // opened again; a list that showed none (a search) or was not opened (a place) is not looked at again.
    if (listChoicesRead.size || listChoicesNone.size) {
      const sigs = parallelAi ? questionSignatures(fields) : null;
      for (const field of fresh) {
        if (field.options?.length) continue;
        let readId = listChoicesRead.has(field.id) || listChoicesNone.has(field.id) ? field.id : null;
        // (The box the site drew anew for that question since: by its signature, as the AI's answers are.)
        if (!readId && sigs) {
          const sig = sigs.get(field.id);
          readId = parallelAi.bySignature.get(sig?.signature) || parallelAi.byLoose.get(sig?.loose) || null;
        }
        if (readId && listChoicesRead.has(readId)) Object.assign(field, listChoicesRead.get(readId));
        else if (readId && listChoicesNone.has(readId)) field.choicesLooked = true;
      }
    }
    // React Select lists (Greenhouse…): every choice from the page's own list data at once, none opened
    // (2026-11-29), so the plan already takes each list's own wording. First: a list read here needs no
    // download below (Greenhouse's choices download took ~8 s on an EU board).
    await reactListOptions(tabId, fresh).catch(() => 0);
    // Choices the job site publishes (Greenhouse) fill in lists that show none until opened.
    await addSiteChoices(tabId, fresh).catch(() => 0);
    let plan = helpers.planApiFields(fresh, application.candidate, application.savedAnswers, answerContext(application));
    // A fill without the AI (Alt+F, the fill on arrival) never uses the choices of a question only the
    // AI answers: those lists are read when the Manager asks the AI (Ask AI), not now (~1-2 s each).
    // Still read: a list whose choices would let the profile or a saved answer answer it (a required
    // agreement picks "Acknowledge/Confirm" or "Yes" from its own choices), told by planning it with
    // sample choices.
    // (One clear yes: an agreement is chosen only when its list has exactly one.)
    // ("LinkedIn": "Where did you hear about us?" is answered from its own choices too.)
    // ("English": a "Preferred language" list.)
    const SAMPLE_CHOICES = ['Yes', 'No', 'LinkedIn', 'English'];
    const answerableWithChoices = (field) => ['combobox', 'select', 'menu', 'radio'].includes(field.kind) && !field.options?.length && (() => {
      const trial = helpers.planApiFields([{ ...field, options: SAMPLE_CHOICES }], application.candidate, application.savedAnswers, answerContext(application));
      return trial.code.some((entry) => entry.field.id === field.id) || trial.ai.some((entry) => entry.field.id === field.id && entry.check);
    })();
    // (Ask AI: the lists of the plan's AI questions, 2026-11-29; was every list on the page. Not a site's
    // value the profile's personal fact replaces: the AI is not asked about it, and its pick finds the fact.)
    // (Never a list already looked at for the step's one AI request, 2026-12-07.)
    const unread = (options.onlyEmpty && !options.noAi
      ? plan.ai.map((entry) => fresh.find((field) => field.id === entry.field.id)).filter((field) => field && !field.replacesSite)
      : plan.ai.filter((entry) => !entry.check).map((entry) => fresh.find((field) => field.id === entry.field.id)).filter(Boolean)
        .filter((field) => !options.noAi || answerableWithChoices(field)))
      .filter((field) => !field.choicesLooked);
    // A phone's country-code list is looked up too: one search for the candidate's country, then the
    // profile picks the number's own code from what it shows.
    // Not when the plan already has its answer (Oracle's "+40 (Romania)"): looking opens and searches
    // the list, which leaves some lists (Oracle's) unable to take the real pick after.
    for (const field of fresh) {
      if (field.kind === 'combobox' && /^((phone|telephone|mobile) )?country (phone |calling |dial(l)?ing )?code$|^(phone |telephone )?(dial(l)?ing|calling) code$/i.test(String(field.label || '').trim()) && !field.options?.length && !unread.includes(field)
        && !field.choicesLooked && !plan.code.some((entry) => entry.field.id === field.id)) unread.push(field);
    }
    const changedByLooking = await readComboboxOptions(tabId, unread, options.stop, application.candidate);
    for (const field of changedByLooking) problem(`Check "${field.label}": looking at its choices changed it; set it as it should be.`, field);
    // Decided again: the choices are known now.
    plan = helpers.planApiFields(fresh, application.candidate, application.savedAnswers, answerContext(application));
    timings.discovery += Date.now() - discoveryStarted;
    // (2026-12-05, the Manager's rule) A form whose own questions are clearly not in English: the job is removed
    // (as the panel's Remove does) and its tab closes, before anything is filled or any AI is asked.
    const foreignForm = formLanguageStop(fresh, plan);
    if (foreignForm) {
      const stop = new ApplyStop(foreignForm, { skip: false });
      stop.notEnglish = true;
      throw stop;
    }
    // Optional questions the plan leaves empty on purpose: listed in the panel with why (2026-12-01).
    for (const { field, reason } of plan.skipped || []) leave(field, `optional, left empty: ${reason}`);
    for (const { field, message } of plan.manager) {
      // A box that already holds an answer (picked on an earlier fill: a multi-select hides its picked
      // choices, so the saved answer seems missing from its list) is not flagged for the Manager.
      if (!(await inForm(tabId, (entry) => globalThis.__qtsApplyForm.isUnanswered(entry), [field]).catch(() => true))) {
        seen.add(field.id);
        continue;
      }
      problem(message, field);
      leave(field);
    }

    // The documents are read before the AI is asked: a file that cannot be read must not cost a request.
    if (plan.uploads.length) await needDocuments();

    // 3. One request for every question QTS may not answer by itself. Nothing has been filled yet.
    const answers = {};
    const asked = new Map();
    const toAsk = [];
    // The questions of this round the AI beside the fill was asked about, with the box id it was asked
    // for: the same box, or the box the site drew anew for that question (same words, kind and place
    // among same-worded questions) when the old one is gone.
    const pendingAi = [];
    const roundSignatures = parallelAi && !parallelAi.consumed ? questionSignatures(fields) : null;
    const roundIds = roundSignatures ? new Set(fields.map((field) => field.id)) : null;
    // (By the full signature first, then without the section heading, 2026-11-29.)
    const sentIdOf = (field) => {
      if (!roundSignatures) return null;
      if (parallelAi.ids.has(field.id)) return field.id;
      const sig = roundSignatures.get(field.id);
      for (const sentId of [parallelAi.bySignature.get(sig?.signature), parallelAi.byLoose.get(sig?.loose)]) {
        if (sentId && !roundIds.has(sentId)) return sentId;
      }
      return null;
    };
    const verify = (entry, answer) => {
      const verdict = helpers.verifyApiAnswer(entry, answer, { evidence: application.factSources?.evidence || '', instructions: application.answerPrompt?.template || '' });
      const { field } = entry;
      if (verdict.refused) {
        application.aiRefused?.set(field.label, verdict.refused);
        // The AI found nothing, and the profile says it (Romania's time zone, Dotmatics 2026-12-08): the profile's.
        const own = entry.check || entry.verifyWith || entry.fallback;
        if (own) return { ...own };
        leave(field, verdict.refused);
        if (field.required) problem(`Fill by hand: "${field.label}" — ${verdict.refused}.`, field);
        return null;
      }
      if (verdict.corrected) {
        corrections.push({ label: field.label, ...verdict.corrected });
        return { ...verdict.answer, checkedNote: `The AI wrote "${verdict.corrected.said.slice(0, 80)}". QTS used the profile.` };
      }
      return verdict.answer;
    };
    for (const entry of plan.ai) {
      const { field } = entry;
      asked.set(field.id, entry);
      // A box the site filled with something else than the profile's personal fact (above, 2026-11-29): the
      // profile's own value, never the AI's.
      if (field.replacesSite) {
        // (Also when the AI fills everything, 2026-12-06: a value the SITE put in a personal-fact box — its résumé
        // reading's wrong city — is corrected to the profile's; the AI is asked only about empty boxes.)
        const fix = entry.check || entry.verifyWith;
        if (fix) answers[field.id] = { ...fix };
        continue;
      }
      const named = HAS_WORDS.test(field.label || '');
      // This box's own answer from an earlier round of this fill (its box drawn anew), by the step
      // record (2026-11-29: was by question words, so a second "Please specify" took the first's answer).
      const earlier = usedOf(entryOf(field));
      if (earlier && 'value' in earlier) {
        const kept = verify(entry, earlier);
        if (kept) answers[field.id] = kept;
        continue;
      }
      const refused = named && application.aiRefused?.get(field.label);
      if (refused && (entry.check || entry.verifyWith || entry.fallback)) {
        answers[field.id] = { ...(entry.check || entry.verifyWith || entry.fallback) };
        continue;
      }
      if (refused) {
        leave(field, refused);
        if (field.required) problem(`Review "${field.label}": the AI's answer was not filled because ${refused}.`, field);
        continue;
      }
      // Already sent to the AI beside the fill (startParallelAi, 2026-11-29): its answer is filled once it
      // replies (below), never asked twice. (Not when the profile states it after all: that wins.)
      const sentId = entry.check ? null : sentIdOf(field);
      if (sentId) {
        pendingAi.push({ entry, sentId });
        // (The box the site drew anew for it waits for the AI too, in the record.)
        if (sentId !== field.id) note(field, 'waiting_for_ai', { reason: '', left: false });
        continue;
      }
      // The short extra round after the request beside the fill (options.askOnly, 2026-11-29): only the
      // questions not asked yet; one the AI already had stays as that request left it.
      // (Not one that appeared after this round's AI answers were filled, 2026-12-06: Acronis' "What country are
      // you applying to?" after "Work Eligibility": that one is "appeared after the AI was asked", for the next.)
      if (options.askOnly && !options.askOnly.includes(field.id) && !aiAsked) {
        if (entry.check) answers[field.id] = { ...entry.check };
        else leave(field, 'the AI was already asked about it: click Ask AI again, or fill it yourself');
        continue;
      }
      toAsk.push(entry);
    }
    if (parallelAi) parallelAi.consumed = true;
    // Ask AI (and ChatGPT's own send right after a fill) sends the plan's AI questions that are still
    // empty, required and optional (2026-11-29: was every empty box on the page, whose replies were then
    // thrown away for all but these). Never sent: diversity questions (profile only), newsletter /
    // marketing / job-alert tick boxes, uploads, links other than LinkedIn or GitHub (2026-11-26), boxes
    // left for the Manager. Emptiness is read again after option discovery, which can take time. A
    // question the plan wrote an instruction for (a declaration's favorable answer) goes with it.
    const requestFields = (options.onlyEmpty && !options.noAi
      ? await onlyEmptyFields(tabId, toAsk.map((entry) => entry.field), seen)
      : toAsk.map((entry) => entry.field))
      .filter((field) => !field.otherLink)
      .map((field) => asked.get(field.id)?.field || field);
    if (requestFields.length && (options.noAi || aiAsked)) {
      // The AI is asked only when the Manager clicks Ask AI, and once per click. Until then a question
      // the profile states takes the profile's value; the rest stay empty, listed for the Manager.
      // (verifyWith too, 2026-12-07: when the AI fills everything a profile fact carries only that; BambooHR's
      // Country showed the site's "United States", was kept out of the step's one AI request as not empty, and
      // stayed so with "Romania" in the profile.)
      for (const { field, check, verifyWith, fallback, typeProblem } of toAsk) {
        if (check || verifyWith || fallback) answers[field.id] = { ...(check || verifyWith || fallback) };
        else if (typeProblem) {
          // QTS's own answer is not what the question asks (the answer check, 2026-11-29): left empty, with why.
          leave(field, `${typeProblem}: click Ask AI, or fill it yourself`);
          problem(`Needs you: "${field.label}" was left empty, ${typeProblem}. Click Ask AI, or fill it yourself.`, field);
        } else leave(field, aiAsked ? 'appeared after the AI was asked: click Ask AI again, or fill it yourself' : 'not asked yet: click Ask AI, or fill it yourself');
      }
    } else if (requestFields.length) {
      aiAsked = true;
      let failure = null;
      let replied = {};
      let reviewed = [];
      if (!failure) {
        await throwIfStopped();
        application.onAi?.({ state: 'asking', provider: 'AI', focused: false });
        await say(`Asking the AI about ${requestFields.length} question${requestFields.length === 1 ? '' : 's'}…`);
        const aiStarted = Date.now();
        try {
          replied = await askAiForAnswers(application, requestFields, keepAlive);
          reviewed = (application.aiReview || []).splice(0);
          if (aiSaidNothing(replied, reviewed)) failure = 'its reply held no usable answers';
        } catch (error) {
          if (error instanceof ApplyStop) throw error;
          failure = error instanceof Error ? error.message : 'the AI did not answer';
        }
        timings.ai += Date.now() - aiStarted;
        application.onAi?.({ state: 'done', provider: 'AI', focused: false, ok: !failure });
      }
      if (failure) {
        // The AI's questions stay empty for "Ask AI again"; everything the profile and saved answers give
        // is still filled (2026-12-01: a failed call used to end the pass before anything was filled).
        application.aiUnanswered = [];
        application.aiReview = [];
        canAskAgain = true;
        problem(`The AI did not answer (${failure}). QTS filled what the profile and saved answers give; click Ask AI again for the rest, or fill them yourself.`, null, 'field', true);
        for (const entry of toAsk) {
          // (A profile fact the AI was to fill, verifyWith, 2026-12-07: the profile's value, as the message says.)
          if (entry.check || entry.verifyWith || entry.fallback) answers[entry.field.id] = { ...(entry.check || entry.verifyWith || entry.fallback) };
          else leave(entry.field, failure);
        }
      }
      for (const entry of failure ? [] : toAsk) {
        const { field } = entry;
        const reply = replied[field.id];
        if (reply) {
          const kept = verify(entry, reply);
          if (kept) answers[field.id] = kept;
        } else if (entry.check) {
          // The AI left it, but the profile states it.
          application.aiRefused?.delete(field.label);
          answers[field.id] = { ...entry.check };
        } else {
          const note = reviewed.find((item) => item.id === field.id)?.reason || (application.aiUnanswered || []).find((item) => item.id === field.id)?.reason || 'nothing given supports an answer';
          leave(field, note);
          // (The AI's answer, asked again with why, was still not what the question asks (the answer check,
          // 2026-11-29): listed for the Manager, optional or not.)
          if ((application.aiUnanswered || []).some((item) => item.id === field.id && item.typeProblem)) problem(`Needs you: "${field.label}" was left empty, the AI's answer did not fit (${note}).`, field);
          else if (entry.typeProblem) problem(`Needs you: "${field.label}" was left empty: ${entry.typeProblem}, and the AI gave no other answer.`, field);
          else if (field.required) problem(`Fill by hand: "${field.label}" — the AI gave no answer (${note}).`, field);
        }
      }
      application.aiUnanswered = [];
    }

    // 4. Documents a box that appeared later still needs (the page's own went up before the filling).
    await throwIfStopped();
    // Always looked at (2026-11-29 review): an upload box the site shows only after taking the résumé
    // (no busy sign meanwhile) is attached here. Boxes that already hold their file are skipped, and a
    // file is never sent twice.
    const uploaded = (await attachDocuments(plan)) || uploadedFirst;

    // 5. Everything, in page order, replacing anything the site put there.
    await throwIfStopped();
    await say('Filling the answers…');
    // From here the watcher counts the questions the answers make appear or go (lists QTS opened earlier
    // to read their choices are not counted).
    if (watching) await inForm(tabId, () => globalThis.__qtsApplyForm.watchForm()).catch(() => false);
    const fillStarted = Date.now();
    const fromCode = new Map(plan.code.map((entry) => [entry.field.id, entry.answer]));
    // The answer check (2026-11-29, the Manager's rule: no WRONG answer is filled, on any site): every answer
    // about to go in (the profile's, a rule's, a saved answer, a site's form of it, the AI's) is what its
    // question asks: an amount has a figure, a city is no country, a link is a link, a yes/no question gets
    // yes or no. One that is not stays out of its box, which is listed for the Manager with why.
    // (A function since 2026-11-29: the answers of the AI beside the fill are checked when they come.)
    const checkGiven = (list) => { for (const field of list) {
      const given = answers[field.id] || fromCode.get(field.id);
      const wrong = given && !given.file ? helpers.answerProblem?.(field, given.value, { candidate: application.candidate }) : '';
      if (!wrong) continue;
      delete answers[field.id];
      fromCode.delete(field.id);
      leave(field, wrong);
      problem(`Needs you: "${field.label}" was left empty, ${wrong}.`, field);
    } };
    checkGiven(fresh);
    const record = (field, answer) => {
      const key = usedKey(used, field);
      used[key] = { ...answer, step, fieldId: field.id, ...fieldFacts(field) };
      // "Other" picked for an answer the list lacks (2026-12-01, Duetto: "Romania" among 7 countries): the
      // answer itself goes into the "please specify" box that follows (answerContext otherSpecify).
      if (/^other\b/i.test(answerText(answer.value).trim()) && answer.intended && !/^other\b/i.test(String(answer.intended).trim())) {
        application.otherSpecify = { step, value: String(answer.intended) };
      }
      // The step record, right after the fill from this box's own read-back (fillAndCheck): filled.
      note(field, 'filled', { answer: answerText(answer.value), source: answer.source || null, reason: '', left: false, usedKey: key, usedFieldId: field.id });
      application.stuckBoxes.delete(field.id);
      // What QTS wrote in each box, for "personal facts win": a value QTS wrote is never taken for the site's.
      (application.qtsWrote ||= new Map()).set(field.id, answerText(answer.value));
    };
    /** Fills one answer: the AI's wordings, then the profile's value. { outcome, chosen }. */
    // A list or a search box (its choices show when it opens or as it is typed into).
    const listLike = (field, outcome) => ['combobox', 'menu'].includes(field.kind) || Boolean(field.searchable)
      || Boolean(outcome?.pickYourself) || (field.kind === 'text' && Boolean(outcome?.choices?.length));
    const squashOption = (text) => String(text ?? '').toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, '');
    const fillOne = async (field, given, entry) => {
      const { alternatives = [], ...first } = forField(field, given);
      // The profile's own value for a profile fact (check; verifyWith when the AI fills everything, 2026-12-06).
      const own = entry?.check || entry?.verifyWith;
      // (A place question keeps its one try whoever answered it, the AI included, 2026-11-30.)
      if (!first.place && own?.place) first.place = own.place;
      if (first.place) placeTried.add(field.id);
      let chosen = first;
      // A search box the AI gave several wordings for (its choices unknown until searched; Workday's "How Did You
      // Hear About Us?", 2026-12-07: "LinkedIn - Job Posting" found nothing and the step stayed blocked): its ONE
      // search, pasted whole, uses the shortest wording the best one contains ("LinkedIn"), so the list shows every
      // choice with it; the pick still looks for the best wording first. Never a place (its one try).
      const bestSquashed = typeof first.value === 'string' ? squashOption(first.value) : '';
      const searchText = field.suggest && field.kind === 'text' && !field.multiple && !first.place && first.source === 'ai' && bestSquashed
        ? alternatives.map(String).filter((wording) => {
          const squashed = squashOption(wording);
          return squashed.length >= 3 && squashed.length < bestSquashed.length && bestSquashed.includes(squashed);
        }).sort((a, b) => squashOption(a).length - squashOption(b).length)[0] || null
        : null;
      const box = searchText ? { ...field, searchText } : field;
      if (searchText) diag('search-text', { question: String(field.label || '').slice(0, 80), searched: searchText.slice(0, 40) });
      // A list gets the answer's other wordings with it, looked for in the same single opening
      // ("Mobile", else "Cell" / "Mobile Phone"): picked at once, no second round (2026-11-29).
      let outcome = await fillAndCheck(tabId, box, listLike(field) && alternatives.length && !Array.isArray(first.value) ? { ...first, alternatives } : first, null, seen);
      // The box redrawn meanwhile (2026-12-20, Greenhouse: the site rebuilds its form after the résumé import, and the AI's
      // answers came back on the boxes it had replaced, "not on the screen"; its own questions, race and veteran, stayed
      // empty): the same question found again on the page by its words and kind, and filled there once.
      if (!outcome?.ok && !outcome?.preserved && (outcome?.gone || /not on the screen|no longer (on|finds)|not found/i.test(String(outcome?.error || '')))) {
        const now = await inForm(tabId, () => globalThis.__qtsApplyForm.scanForm()).catch(() => []) || [];
        const same = now.filter((entry) => !entry.hidden && !entry.disabled && entry.id !== field.id && entry.kind === field.kind && entry.label === field.label);
        if (same.length === 1) {
          diag('box-found-again', { question: String(field.label || '').slice(0, 80), from: field.id, to: same[0].id });
          const again = { ...box, ...same[0], ...(box.searchText ? { searchText: box.searchText } : {}) };
          const retried = await fillAndCheck(tabId, again, listLike(field) && alternatives.length && !Array.isArray(first.value) ? { ...first, alternatives } : first, null, seen);
          if (retried?.ok) { field.id = same[0].id; outcome = retried; }
        }
      }
      // An address, city, location or country: that one try is all (2026-11-30, the Manager's rule).
      if (first.place) return { outcome, chosen };
      // Not taken, with no reason and nothing shown (Flowable's Workday "How Did You Hear About Us?", 2026-12-06:
      // "0 items selected" once, taken at once in the next run): the same answer once more after a moment.
      if (!outcome.ok && !outcome.gone && !outcome.preserved && !outcome.error && !(outcome.choices || []).length) {
        await sleep(800);
        const tried = await fillAndCheck(tabId, box, first, null, seen);
        diag('fill-again', { question: String(field.label || '').slice(0, 80), ok: Boolean(tried.ok) });
        outcome = tried;
        if (outcome.ok || outcome.gone || outcome.preserved) return { outcome, chosen };
      }
      // A list or search box (2026-11-29, the Manager's rule): one search with the answer, then a pick
      // from what the list shows. Not taken: at most ONE more pick, and only of a choice the list SHOWED
      // (another wording of the answer, the profile's value, the same fact in the list's words, or the
      // answer decided again with those choices); never typed again with other words or letters.
      if (!outcome.ok && !outcome.gone && !outcome.preserved && !Array.isArray(first.value) && listLike(field, outcome)) {
        // A list that showed no choices at all when opened (Workday's first list of a page still loading,
        // Centific 2026-12-06: "the list has no "Yes"", then left empty): opened once more after a moment.
        if (!(outcome.choices || []).length && /the list has no\b/.test(String(outcome.error || ''))) {
          await sleep(1500);
          const tried = await fillAndCheck(tabId, field, first, null, seen);
          diag('list-reopened', { question: String(field.label || '').slice(0, 80), ok: Boolean(tried.ok), choices: tried.choices?.length || 0 });
          if (tried.ok || tried.gone || tried.preserved) return { outcome: tried, chosen };
          outcome = tried;
        }
        const shown = [...new Set((outcome.choices || []).map((option) => String(option)).filter(Boolean))];
        const inShown = (value) => {
          if (value == null || Array.isArray(value)) return null;
          const want = squashOption(answerText(value));
          return want ? shown.find((option) => squashOption(option) === want) ?? null : null;
        };
        let pick = null;
        for (const value of alternatives) { pick = inShown(value); if (pick) break; }
        if (!pick && own && first.source === 'ai') pick = inShown(own.value);
        const fact = first.fact || own?.fact;
        const meant = first.intended ?? own?.intended ?? own?.value;
        if (!pick && fact && meant && shown.length) pick = inShown(helpers.sameFactOption(fact, String(meant), shown));
        if (!pick && shown.length && first.source !== 'ai') {
          const known = { ...field, ...choicesSeen(field, shown), options: shown };
          const again = helpers.planApiFields([known], application.candidate, application.savedAnswers, answerContext(application));
          const next = again.code.find((item) => item.field.id === field.id)?.answer || again.ai.find((item) => item.field.id === field.id)?.check;
          pick = next ? inShown(next.value) : null;
        }
        if (pick && squashOption(pick) !== squashOption(answerText(first.value))) {
          const next = { ...first, value: pick, ...(meant ? { intended: String(meant) } : {}) };
          const tried = await fillAndCheck(tabId, field, next, null, seen);
          if (tried.ok || tried.gone || tried.preserved) chosen = next;
          outcome = tried.ok || tried.gone || tried.preserved ? tried : { ...tried, choices: tried.choices?.length ? tried.choices : outcome.choices };
        }
        return { outcome, chosen };
      }
      for (const value of alternatives) {
        if (outcome.ok || outcome.gone || outcome.preserved) break;
        const next = { ...first, value };
        const tried = await fillAndCheck(tabId, field, next, null, seen);
        if (tried.ok || tried.gone || tried.preserved) chosen = next;
        outcome = tried.ok || tried.gone || tried.preserved || tried.choices?.length ? tried : { ...tried, choices: outcome.choices };
      }
      // A phone number the site refuses for its form. Too short once its country code is in a list of its own
      // ("Minimum 10 digits", TEKsystems 2026-12-08: "745 210 384" refused with "Romania (+40)" picked): the number
      // as written at home, with its leading 0, for countries whose numbers are written so; then the same in digits
      // only (TEKsystems refused "0745 210 384" too). Characters it does not allow ("Only use digits (0-9), dashes
      // (-) or parentheses ()", Twilio 2026-12-08: "+40 745 210 384" refused, its code in a list beside it): the
      // national number in digits only, then with its leading 0. Each form once; never one already tried.
      const phoneForms = (() => {
        if (outcome.ok || outcome.gone || outcome.preserved || !['text', 'tel'].includes(field.kind) || !/\b(phone|mobile|cell|telephone)\b/i.test(String(field.label || ''))) return [];
        const error = String(outcome.error || '');
        const tooShort = /\b(min(imum)?|at least|must (be|have|contain))\b[^.]{0,20}\b\d{1,2}\b[^.]{0,10}\bdigits?\b|\bdigits?\b[^.]{0,20}\b(min(imum)?|at least)\b/i.test(error);
        const badCharacters = /\bonly\b[^.]{0,20}\b(digits?|numbers?|numeric|numerals?)\b|\b(digits?|numbers?)\b[^.]{0,10}\bonly\b|\binvalid characters?\b|\bcharacters?\b[^.]{0,20}\bnot (allowed|permitted)\b/i.test(error);
        if (!tooShort && !badCharacters) return [];
        const number = String(application.candidate?.phone || '').trim();
        const code = self.__qtsAnswerRepresentations?.callingCodeOf?.(number);
        if (!code) return [];
        const TRUNK_ZERO = new Set(['+20', '+27', '+31', '+32', '+33', '+40', '+41', '+43', '+44', '+46', '+49', '+60', '+61', '+62', '+63', '+64', '+66', '+81', '+82', '+84', '+86', '+90', '+91', '+92', '+234', '+254', '+353', '+358', '+359', '+373', '+380', '+381', '+385', '+386', '+387', '+389', '+421']);
        const rest = number.replace(/^\+\s*/, '').slice(code.length - 1).replace(/^[\s.()-]+/, '');
        const digits = rest.replace(/\D/g, '');
        if (!digits) return [];
        const trunk = TRUNK_ZERO.has(code) && !digits.startsWith('0');
        const forms = tooShort ? (trunk ? [`0${rest}`, `0${digits}`] : []) : [digits, ...(trunk ? [`0${digits}`] : [])];
        const tried = new Set([first.value, ...alternatives].map((value) => String(value ?? '').trim()));
        return [...new Set(forms)].filter((form) => !tried.has(form));
      })();
      for (const form of phoneForms) {
        const next = { ...first, value: form, intended: String(application.candidate.phone) };
        const tried = await fillAndCheck(tabId, field, next, null, seen);
        diag('phone-local-form', { ok: Boolean(tried.ok || tried.preserved), digitsOnly: !/\D/.test(form) });
        if (tried.ok || tried.gone || tried.preserved) { chosen = next; outcome = tried; break; }
      }
      // A box the site wants as a plain number ("Please enter a number less than 999,999,999,999.99", TEKsystems' Desired
      // Salary 2026-12-08: a salary written with its currency and period was refused): the answer's own first number,
      // in digits only ("60,000" or "60.000" → 60000, "60k" → 60000). Once; never a phone.
      const plainNumber = (() => {
        if (outcome.ok || outcome.gone || outcome.preserved || !['text', 'number'].includes(field.kind) || /\b(phone|mobile|cell|telephone)\b/i.test(String(field.label || ''))) return '';
        if (!/\b(enter|must be|should be|only|use|requires?)\b[^.]{0,20}\b(a |an )?(valid |whole )?(number|numbers|numeric|digits?|integer)\b|\bnot a (valid )?number\b/i.test(String(outcome.error || ''))) return '';
        const text = answerText(first.value).trim();
        const match = text.match(/(\d{1,3}(?:[,.\s]\d{3})+|\d+)(?:[.,]\d{1,2})?\s*(k\b)?/i);
        if (!match) return '';
        const number = Number(match[1].replace(/[,.\s]/g, '')) * (match[2] ? 1000 : 1);
        return Number.isFinite(number) && String(number) !== text ? String(number) : '';
      })();
      if (plainNumber) {
        const next = { ...first, value: plainNumber };
        const tried = await fillAndCheck(tabId, field, next, null, seen);
        diag('plain-number', { ok: Boolean(tried.ok || tried.preserved) });
        if (tried.ok || tried.gone || tried.preserved) { chosen = next; outcome = tried; }
      }
      if (!outcome.ok && !outcome.gone && !outcome.preserved && own && first.source === 'ai') {
        const fallback = forField(field, { ...own });
        const tried = await fillAndCheck(tabId, field, fallback, null, seen);
        if (tried.ok || tried.gone || tried.preserved) chosen = fallback;
        outcome = tried.ok || tried.gone || tried.preserved || tried.choices?.length ? tried : { ...tried, choices: outcome.choices };
      }
      // The profile's fact in the words of the choices the field showed ("Rumunia" for "Romania").
      const fact = chosen.fact || own?.fact;
      const meant = chosen.intended ?? own?.intended ?? own?.value;
      if (!outcome.ok && !outcome.gone && !outcome.preserved && fact && meant && outcome.choices?.length) {
        const same = helpers.sameFactOption(fact, String(meant), outcome.choices);
        if (same) {
          const converted = { ...chosen, value: same, intended: String(meant) };
          const tried = await fillAndCheck(tabId, field, converted, null, seen);
          if (tried.ok || tried.gone || tried.preserved) chosen = converted;
          outcome = tried;
        }
      }
      // Decided again with the choices the list showed (planned before they were known): "Are you
      // Hispanic/Latino?" Yes / No from the profile's ethnicity, a disability list in its own words.
      if (!outcome.ok && !outcome.gone && !outcome.preserved && outcome.choices?.length && chosen.source !== 'ai') {
        const known = { ...field, ...choicesSeen(field, outcome.choices), options: outcome.choices };
        const again = helpers.planApiFields([known], application.candidate, application.savedAnswers, answerContext(application));
        const next = again.code.find((item) => item.field.id === field.id)?.answer || again.ai.find((item) => item.field.id === field.id)?.check;
        if (next && answerText(next.value) !== answerText(chosen.value)) {
          const retry = forField(field, next);
          const tried = await fillAndCheck(tabId, field, retry, null, seen);
          if (tried.ok || tried.gone || tried.preserved) chosen = retry;
          outcome = tried.ok || tried.gone || tried.preserved || tried.choices?.length ? tried : { ...tried, choices: outcome.choices };
        }
      }
      return { outcome, chosen };
    };
    const issues = [];
    const later = [];
    // One question, one by one (lists that open, search boxes, dates in parts, and any plain box the
    // batch below did not plainly fill).
    // emptyChecked: a box the batch already found empty and wrote into (its emptiness is not read again:
    // it now holds QTS's own answer, which the site refused, and must be retried or reported, 2026-11-29).
    const fillSingly = async (field, { emptyChecked = false } = {}) => {
      // The Manager may answer while discovery or the AI request is in flight. (A site's value the profile's
      // personal fact replaces is not empty, by its nature: the Manager's own edit still wins, see fillAndCheck.)
      if (options.onlyEmpty && !emptyChecked && !field.replacesSite && !(await inForm(tabId, (entry) => globalThis.__qtsApplyForm.isUnanswered(entry), [field]).catch(() => false))) return;
      const code = fromCode.get(field.id);
      const given = answers[field.id] || code;
      if (!given) {
        // Filled by the site from the résumé just attached: kept, and listed for the Manager.
        if (uploaded && field.kind !== 'file') {
          const value = await inForm(tabId, (id) => globalThis.__qtsApplyForm.shownValue(id), [field.id]).catch(() => '');
          if (value && !(await inForm(tabId, (entry) => globalThis.__qtsApplyForm.isUnanswered(entry), [field]).catch(() => true))) {
            const key = usedKey(used, field);
            used[key] = { value, source: 'site', step, fieldId: field.id, ...fieldFacts(field) };
            note(field, 'filled', { answer: String(value), source: 'site', reason: '', left: false, usedKey: key, usedFieldId: field.id });
          }
        }
        return;
      }
      const { outcome, chosen } = await fillOne(field, given, asked.get(field.id));
      if (outcome.gone || outcome.preserved) return;
      if (outcome.ok) {
        record(field, chosen);
        return;
      }
      if (asked.has(field.id) && chosen.source === 'ai') {
        const sent = asked.get(field.id).field;
        if (outcome.choices?.length) Object.assign(sent, choicesSeen(sent, outcome.choices));
        issues.push({ id: field.id, label: field.label, reason: `the site did not take "${[].concat(chosen.value).join(' | ')}": ${outcome.error}` });
      } else if (field.required) {
        // Looked at again once the whole page is filled (below): a site that redraws part of its form
        // meanwhile (Oracle after a Country pick) closes a list mid-pick, or marks a good answer late.
        later.push({ field, given, chosen, error: outcome.error });
      } else {
        // An optional answer the site refused: listed in the panel with why (2026-12-01: dropped silently).
        leave(field, `the site did not take "${answerText(chosen.value).slice(0, 80)}": ${outcome.error || 'not taken'}`);
      }
    };
    // Plain boxes in a row (text, email, numbers, native lists, radio and tick boxes) are filled at once,
    // in one trip into the page (2026-11-29): the page order stays, since each run of them is filled
    // where it stands, before the next list or upload. What the batch did not plainly fill goes one by one.
    let batch = [];
    // React Select lists whose choices came from React (part 1): picked together in one trip into the
    // page's world (2026-11-29). (Not for Ask AI's empty-only pass: there each list is looked at right
    // before it is filled, since the Manager may have answered it meanwhile.)
    let reactBatch = [];
    // A site that lost answers before (learned by the self-heal, 2026-12-01): its lists take real clicks and its
    // boxes real typing, one by one, never the quick batches.
    const realLists = await realPickFirst(tabId);
    const realText = await realTypeFirst(tabId);
    const reactBatchable = (field) => !realLists && !options.onlyEmpty && ['combobox', 'menu'].includes(field.kind) && field.optionsSource === 'react' && !field.optionsPartial;
    const batchable = (field) => fillsAtOnce(field) && !(realText && REAL_TYPE_KINDS.has(field.kind));
    const fillBatch = async () => {
      if (batch.length) {
        const items = batch;
        batch = [];
        await throwIfStopped();
        const results = await fillManyAndCheck(tabId, items.map(({ field, chosen }) => ({ field, answer: chosen })), { onlyEmpty: options.onlyEmpty === true });
        for (const { field, chosen } of items) {
          const outcome = results.get(field.id);
          if (outcome?.ok) record(field, chosen);
          else if (!outcome?.preserved && !outcome?.skipped) {
            await throwIfStopped();
            // (The batch already found it empty before writing: not read again, see fillSingly.)
            await fillSingly(field, { emptyChecked: true });
          }
        }
      }
      if (reactBatch.length) {
        const items = reactBatch;
        reactBatch = [];
        await throwIfStopped();
        const results = await reactListPickMany(tabId, items.map(({ field, chosen }) => ({ field, answer: chosen })));
        for (const { field, chosen } of items) {
          const outcome = results.get(field.id);
          if (outcome?.ok) record(field, chosen);
          else if (!outcome?.preserved) {
            // Not taken at once (no React list after all, a choice it lacks, a site mark): one by one,
            // with every fallback (deciding again with the list's choices, real clicks).
            await throwIfStopped();
            await fillSingly(field);
          }
        }
      }
    };
    // A country box first (2026-12-07): a state, province or city list under it is drawn from the country, and a
    // country set after it empties it (Ericsson's State/Province above Country of Residence). Else the page's order.
    const countryBox = (field) => ['select', 'menu', 'combobox', 'text'].includes(field.kind)
      && /\bcountry\b|^(land|wohnland|pays|pa[ií]s|kraj|paese)\b/i.test(String(field.label || ''))
      && !/\b(phone|dial|calling|code)\b/i.test(String(field.label || ''));
    const fillInOrder = async (given) => {
      const list = [...given.filter(countryBox), ...given.filter((field) => !countryBox(field))];
      for (const field of list) {
        await throwIfStopped();
        const given = answers[field.id] || fromCode.get(field.id);
        if (given?.place) placeTried.add(field.id);
        // (A site's value replaced in Ask AI's empty-only pass goes one by one: the batch skips boxes holding a value.)
        if (given && (batchable(field) || reactBatchable(field)) && !(field.replacesSite && options.onlyEmpty)) {
          const { alternatives = [], ...first } = forField(field, given);
          if (!alternatives.length) {
            (batchable(field) ? batch : reactBatch).push({ field, chosen: first });
            continue;
          }
        }
        await fillBatch();
        await fillSingly(field);
      }
      await fillBatch();
    };
    // The questions the AI beside the fill answers wait for it (2026-11-29): everything else first.
    const waitingForAi = new Set(pendingAi.map(({ entry }) => entry.field.id));
    await fillInOrder(waitingForAi.size ? fresh.filter((field) => !waitingForAi.has(field.id)) : fresh);
    if (pendingAi.length) {
      // Its reply (usually in by now), with the same checks as an answer asked after the fill: the
      // AI's own check (verify), the answer check, and only into boxes still empty now (the Manager may
      // have answered one meanwhile; what holds a value stays).
      await say('Waiting for the AI’s answers…');
      const reply = await parallelAi.promise;
      if (reply.error instanceof ApplyStop) throw reply.error;
      await throwIfStopped();
      const failure = reply.error ? (reply.error instanceof Error ? reply.error.message : 'the AI did not answer')
        : aiSaidNothing(reply.replied, reply.reviewed) ? 'its reply held no usable answers' : null;
      if (failure) {
        // Nothing of it is filled: its questions stay empty for "Ask AI again" or the Manager.
        canAskAgain = true;
        problem(`The AI did not answer (${failure}), so its questions were left empty. Click Ask AI again, or fill them yourself.`, null, 'field', true);
        // (Except what the profile gives, 2026-12-08: its value, as when the AI is asked after the fill.)
        const ownFilled = [];
        for (const { entry } of pendingAi) {
          const own = entry.check || entry.verifyWith || entry.fallback;
          if (own) { answers[entry.field.id] = { ...own }; ownFilled.push(fresh.find((item) => item.id === entry.field.id) || entry.field); }
          else leave(entry.field, failure);
        }
        if (ownFilled.length) await fillInOrder(ownFilled);
      } else {
        const toFill = [];
        for (const { entry, sentId } of pendingAi) {
          const { field } = entry;
          const given = reply.replied[sentId];
          if (given) {
            const kept = verify(entry, given);
            if (kept) {
              answers[field.id] = kept;
              toFill.push(fresh.find((item) => item.id === field.id) || field);
            }
            continue;
          }
          // No answer from the AI, and the profile gives one (Romania's time zone, Dotmatics 2026-12-08): the profile's.
          const own = entry.check || entry.verifyWith || entry.fallback;
          if (own) {
            answers[field.id] = { ...own };
            toFill.push(fresh.find((item) => item.id === field.id) || field);
            continue;
          }
          const note = reply.reviewed.find((item) => item.id === sentId)?.reason || reply.unanswered.find((item) => item.id === sentId)?.reason || 'nothing given supports an answer';
          leave(field, note);
          if (reply.unanswered.some((item) => item.id === sentId && item.typeProblem)) problem(`Needs you: "${field.label}" was left empty, the AI's answer did not fit (${note}).`, field);
          else if (entry.typeProblem) problem(`Needs you: "${field.label}" was left empty: ${entry.typeProblem}, and the AI gave no other answer.`, field);
          else if (field.required) problem(`Fill by hand: "${field.label}" — the AI gave no answer (${note}).`, field);
        }
        checkGiven(toFill);
        // Every box the AI was asked about gets its answer (2026-12-07): each was empty when the request went out
        // (before the résumé import and the uploads), so a value in it now is the site's own reading of the
        // résumé, not the Manager's; what the Manager typed or chose meanwhile stays (the fill's edit guard).
        // (Was only the boxes still empty: a city or phone the site read wrongly from the résumé stayed.)
        const answered = toFill.filter((field) => answers[field.id]);
        if (answered.length) await say('Filling the AI’s answers…');
        await fillInOrder(answered);
      }
    }
    if (later.length) await settle(800, 5000);
    for (const { field, given, chosen, error } of later) {
      await throwIfStopped();
      const wanted = answerText(chosen.value);
      const held = await inForm(tabId, (id) => globalThis.__qtsApplyForm.boxValue?.(id), [field.id]).catch(() => '');
      const squashed = (text) => String(text || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
      // The box's own text: the whole answer, or its start for a code list ("+40" for "+40 (Romania)").
      const holdsAnswer = (text) => {
        const own = squashed(text);
        return Boolean(own) && (own === squashed(wanted) || (field.kind === 'combobox' && own.length >= 2 && squashed(wanted).startsWith(own)));
      };
      if (holdsAnswer(held)) { record(field, chosen); continue; }
      // A list or search box already had its one search and pick: not typed again (2026-11-29), only
      // looked at once more below (a late red mark, Oracle).
      const listBox = ['combobox', 'menu'].includes(field.kind) || Boolean(field.searchable);
      const again = listBox ? { outcome: { ok: false, error } } : await fillOne(field, given, asked.get(field.id));
      if (again.outcome.ok || again.outcome.gone || again.outcome.preserved) { if (again.outcome.ok) record(field, again.chosen); continue; }
      // The site's red mark can stay a moment after a good pick (Oracle): the box holding the answer
      // with no error left on it after a short wait is done.
      // Oracle checks a list box when the cursor leaves it: the cursor is taken out first.
      await inForm(tabId, () => { const active = document.activeElement; if (active && active !== document.body) active.blur?.(); }).catch(() => null);
      // (2026-11-29: was a fixed 1.5 s) Looked at every 0.25 s: done as soon as the box holds the answer
      // and its red mark is gone, at most 1.5 s as before.
      let heldNow = '';
      let stillMarked = null;
      for (let waited = 0; waited < 1500; waited += 250) {
        await sleep(250);
        const look = await inForm(tabId, (id) => ({ held: globalThis.__qtsApplyForm.boxValue?.(id), marked: globalThis.__qtsApplyForm.fieldError?.(id) }), [field.id]).catch(() => null);
        heldNow = look?.held || '';
        stillMarked = look?.marked ?? null;
        if (holdsAnswer(heldNow) && !stillMarked) break;
      }
      if (holdsAnswer(heldNow) && !stillMarked) { record(field, chosen); continue; }
      problem(`Fill by hand: "${field.label}" — the site did not take "${wanted}" (${again.outcome.error || error}).`, field);
    }
    // What the site refused is never sent to the AI again on its own (the Manager asked for one call
    // per Ask AI): it is listed with the site's reason, for the Manager or their next Ask AI.
    const ASK_AI_AGAIN_ON_REFUSAL = false;
    if (ASK_AI_AGAIN_ON_REFUSAL && issues.length && application.geminiTurns?.length && !options.noAi) {
      const tried = new Map(issues.map((entry) => [entry.id, entry.reason]));
      const retry = plan.ai.map((entry) => entry.field).filter((field) => tried.has(field.id));
      await say('Asking the AI about the answers the site refused…');
      try {
        const aiStarted = Date.now();
        const fixed = await askAiToFix(application, issues, retry, keepAlive);
        timings.ai += Date.now() - aiStarted;
        application.aiReview = [];
        application.aiUnanswered = [];
        for (const field of retry) {
          const entry = asked.get(field.id);
          const kept = fixed[field.id] ? verify(entry, fixed[field.id]) : null;
          const { outcome, chosen } = kept ? await fillOne(field, kept, entry) : { outcome: { ok: false, error: 'the AI gave no other answer' }, chosen: null };
          if (outcome.gone || outcome.preserved) continue;
          if (outcome.ok) record(field, chosen);
          else {
            leave(field, tried.get(field.id));
            if (field.required) problem(`Fill by hand: "${field.label}" — the site said: ${outcome.error}. Tried: ${tried.get(field.id)}.`, field);
          }
        }
      } catch (error) {
        if (error instanceof ApplyStop) throw error;
        canAskAgain = true;
        for (const field of retry) {
          leave(field, tried.get(field.id));
          if (field.required) problem(`Fill by hand: "${field.label}" — ${tried.get(field.id)}.`, field);
        }
      }
    } else {
      for (const issue of issues) {
        const field = fresh.find((entry) => entry.id === issue.id);
        leave(field, issue.reason);
        if (field.required) problem(`Fill by hand: "${field.label}" — ${issue.reason}.`, field);
      }
    }
    timings.fill += Date.now() - fillStarted;
    // 6. The questions these answers unlock (2026-11-29): the watcher started at the read says, once the
    // page is quiet (at most 1.2 s), whether any question appeared. None: no re-read and no re-check of the
    // whole page: the read-back below checks every box QTS filled. New ones (or another address): the next
    // round reads the page again, as before. Without the watcher: the old quick look.
    // (A step of one or two questions waits longer: the answer may fetch the rest of the form, Jobvite's
    // "Location of Residence and Language", 2026-12-04, drew its form after the quiet check had ended.)
    const fewAsked = Object.values(used).filter((item) => item?.step === step).length <= 2;
    const changes = watching ? await inForm(tabId, (quietMs, maxMs) => globalThis.__qtsApplyForm.formChanges?.({ quietMs, maxMs }) ?? null,
      fewAsked ? [800, 4000] : [250, 1200]).catch(() => null) : null;
    if (changes) {
      diag('form-changes', { step, round, added: changes.added, removed: changes.removed, addressChanged: changes.addressChanged });
      // A question added (also one replacing another: one box went, one came) or another address: the next
      // round reads the page again. Nothing added: the required questions still empty get their one retry
      // (the top of the loop) before the step ends. (2026-12-01: "nothing more added than removed" ended the
      // rounds at once, so a question that replaced another was never read, and the retry never ran.)
      if (changes.added > 0 || changes.addressChanged) continue;
      quietAfterFill = true;
      continue;
    }
    await settle(350, 1500);
    // Nothing new on the page (same address, boxes and error marks): the next full read is skipped.
    if (lightFill && readKey !== null && (await glanceKey()) === readKey) quietAfterFill = true;
  }
  // 7. Read back (2026-11-25): every box QTS filled in this step must still show its answer now, after
  // the whole page is done (a site may change or empty a box later: a résumé import, a list that redraws
  // others). One trip reads them all; a box the site changed is filled once more, then, if it still does
  // not hold its answer, listed for the Manager. Usual reformatting is not a change: a phone shown
  // without its country code, "72,000" for "72000", a link without "https://www.". Dates and lists of
  // several picks are not compared (sites rewrite them).
  await throwIfStopped();
  phase('rounds');
  const toReadBack = Object.values(used)
    // (Never a box the step record holds as the Manager's, 2026-11-29: theirs is never filled again.)
    .filter((answer) => answer?.step === step && answer.fieldId && answer.source !== 'site' && metFields.has(answer.fieldId)
      && entryOf({ id: answer.fieldId })?.status !== 'changed_by_manager')
    .filter((answer) => !['file', 'date'].includes(metFields.get(answer.fieldId)?.kind) && !metFields.get(answer.fieldId)?.dateParts
      && !Array.isArray(answer.value) && answer.value !== undefined && answer.value !== null);
  if (toReadBack.length) {
    await say('Checking the answers…');
    const readBackStarted = Date.now();
    const looks = await inForm(tabId, (items) => {
      const api = globalThis.__qtsApplyForm;
      const squash = (text) => String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
      const digits = (text) => String(text ?? '').replace(/\D/g, '');
      return items.map(({ id, kind, text, bool, place, alternatives }) => {
        try {
          if (!api.findField?.(id)) return 'gone';
          // A place picked from the site's own list shows the site's words ("Cluj-Napoca, Cluj, ROU" for
          // "Cluj-Napoca, Cluj, Romania", 2026-12-01): the same city first is the same answer.
          if (place) {
            const city = squash(String(text).split(',')[0]);
            const shownPlace = squash(api.shownValue(id) || api.boxValue?.(id) || '');
            if (city.length >= 3 && shownPlace.startsWith(city)) return 'ok';
          }
          if (typeof bool === 'boolean') return api.findFieldChecked(id) === bool ? 'ok' : 'changed';
          // (2026-12-01) A tick box answered "Ticked" / "Not ticked" is read by its tick, not its words.
          if (kind === 'checkbox' && /^(not )?ticked$/i.test(String(text).trim())) return api.findFieldChecked(id) === /^ticked$/i.test(String(text).trim()) ? 'ok' : 'changed';
          // A box that shows no answer at all (its placeholder, nothing ticked) is changed, whatever
          // letters its placeholder shares with the answer (2026-11-29: "Select One" ends with "One").
          if (kind && api.isUnanswered({ id, kind })) return 'changed';
          if (['radio', 'checkbox'].includes(kind)) return api.optionChecked(id, text) || api.choiceShown(id, text) ? 'ok' : 'changed';
          if (['select', 'combobox', 'menu'].includes(kind) && api.choiceShown(id, text)) return 'ok';
          // (A typed box by its own value, 2026-12-01: Greenhouse's phone box read with its country
          // search's "244 results found", so the number never matched and was filled again every time.)
          const typedBox = ['text', 'tel', 'email', 'url', 'number', 'textarea'].includes(kind) ? String(api.boxValue?.(id) || '') : '';
          const shown = typedBox || String(api.shownValue(id) || api.boxValue?.(id) || '');
          const [now, wanted] = [squash(shown), squash(text)];
          if (!wanted) return 'ok';
          if (!now) return 'changed';
          if (now === wanted || now.endsWith(wanted) || wanted.endsWith(now) && now.length >= Math.min(6, wanted.length)) return 'ok';
          // One of the answer's own other wordings ("Bachelors" for "Bachelor's Degree", Workday 2026-12-06).
          if ((alternatives || []).some((other) => squash(other) && squash(other) === now)) return 'ok';
          // The same number in the site's own format (a phone with or without its code, "0264…").
          const [a, b] = [digits(shown), digits(text)];
          if (a.length >= 7 && b.length >= 7 && a.slice(-7) === b.slice(-7)) return 'ok';
          // A code list showing only its code ("+40" for "+40 (Romania)").
          if (['select', 'combobox', 'menu'].includes(kind) && now.length >= 2 && wanted.startsWith(now)) return 'ok';
          // A language level in the list's grouping ("C2 / C1" for "C1(Fluent)", 2026-12-01).
          const level = String(text).length <= 40 ? [...new Set((String(text).match(/\b[abc][12]\b/gi) || []).map((item) => item.toUpperCase()))] : [];
          if (['select', 'combobox', 'menu'].includes(kind) && level.length === 1 && new RegExp(`(^|[^A-Za-z0-9])${level[0]}([^0-9+]|$)`, 'i').test(shown)) return 'ok';
          // A long answer a box cut to its length limit.
          if (wanted.length > 60 && wanted.startsWith(now.slice(0, 40))) return 'ok';
          return 'changed';
        } catch {
          return 'gone';
        }
      });
    }, [toReadBack.map((answer) => ({
      id: answer.fieldId,
      kind: metFields.get(answer.fieldId)?.kind || '',
      text: answerText(answer.value),
      ...(Array.isArray(answer.alternatives) && answer.alternatives.length ? { alternatives: answer.alternatives.map(String) } : {}),
      ...(typeof answer.value === 'boolean' ? { bool: answer.value } : {}),
      ...(answer.place ? { place: true } : {}),
    }))]).catch(() => null);
    const changed = (looks || []).map((look, index) => (look === 'changed' ? toReadBack[index] : null)).filter(Boolean);
    for (const answer of changed) {
      await throwIfStopped();
      const field = metFields.get(answer.fieldId);
      // A place is ONE try (the Manager's rule, 2026-11-30): never filled a second time here.
      if (answer.place) {
        problem(`Check "${field.label}": pick "${answerText(answer.value).slice(0, 80)}" from the site's list yourself.`, field);
        continue;
      }
      const refill = await fillAndCheck(tabId, field, answer, null, seen).catch(() => ({ ok: false }));
      diag('read-back', { question: String(field.label || '').slice(0, 80), refilled: Boolean(refill.ok || refill.preserved) });
      if (refill.ok || refill.preserved || refill.gone) continue;
      problem(`Check "${field.label}": the site changed it after QTS filled it with "${answerText(answer.value).slice(0, 80)}".`, field);
    }
    timings.checks += Date.now() - readBackStarted;
  }
  await say('Checking the page…');
  return finish();
}

self.__qtsAutoApplyApi = {
  prepareSite,
  checkSiteAccount,
  candidateHolds,
  noteSiteUsed,
  hasNewQuestions,
  hostedApplyStop,
  describeNoRoute,
  fillPage: fillApiFormPage,
  releaseSites: (attemptId) => siteHolds.release(attemptId),
  // Lists with no choices read yet take them from the job site's own data (Greenhouse); how many did.
  addSiteChoices,
  // The candidate whose application holds this job's site in this Chrome now (null: free), and the site.
  // ('' for a platform nobody signs in to: never busy; Workday: the company's own address.)
  siteOfJob: (url) => {
    const sessions = self.__qtsSiteSessions;
    if (!sessions.originOf(url)) return '';
    return sessions.holdKeyOf(url);
  },
  siteHolder: (site) => (site ? siteHolds.holder(site) : null),
};
