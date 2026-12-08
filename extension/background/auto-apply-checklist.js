// Auto Apply's checklist: every question met on every step of an application, with where it stands,
// kept from step to step and checked again against the page itself (never only against what the
// filling reported). Built from what the step's filling already knows (its report, problems,
// provisional and unresolved answers) and the page's own read-only look (__qtsApplyForm.auditForm).
// Categories:
//   verified        the page shows the answer QTS filled (or one the Manager or the site put there)
//   optional_empty  optional, left empty
//   needs_input     needs the Manager: a fact the profile lacks, or a question nothing could answer
//   provisional     an AI answer the documents do not show, to accept or edit
//   failed          the site did not take an answer, or cleared it
//   blocked         a sign-in wall or human check stands in the way
//   unknown         QTS could not read it, or it no longer finds it: not verified
const CHECKLIST_LABELS = {
  verified: 'Verified',
  optional_empty: 'Optional, left empty',
  needs_input: 'Needs your answer',
  provisional: 'Provisional AI answer: accept or edit',
  failed: 'Did not take: check it',
  blocked: 'Blocked: sign-in or human check',
  unknown: 'Not verified: check it',
};
// What stops "I submitted it" (and holds the site's Submit) until it is dealt with.
const CHECKLIST_BLOCKING = new Set(['needs_input', 'provisional', 'failed', 'blocked']);

const plainValue = (value) => String(value ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
const sameValue = (intended, shown) => {
  const a = plainValue(intended).replace(/[^\p{L}\p{N}]/gu, '');
  const b = plainValue(shown).replace(/[^\p{L}\p{N}]/gu, '');
  if (!a || !b) return false;
  if (a === b) return true;
  // A short answer counts only as a whole word (2026-11-29: "Male" is in "Female", "No" in "None");
  // a long one may be cut or reworded around ("+40 (Romania)" for "+40").
  if (Math.min(a.length, b.length) < 5) {
    const words = (value) => ` ${plainValue(value).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
    return words(shown).includes(words(intended)) || words(intended).includes(words(shown));
  }
  return b.includes(a) || a.includes(b);
};
// A question's words as compared (case and spacing aside).
const questionWords = (label) => String(label || '').replace(/\s+/g, ' ').trim().toLowerCase();

// ---- The step record (2026-11-29, the Manager's plan) ----
// One plain object per application step, kept by the runner and saved with the review (a restart keeps
// it): { step, stepName, questions: [{ id, signature, label, kind, required, options, answer, source,
// status, reason }] }. It says, box by box, what QTS knows about each question, so what is empty, what
// goes to the AI and what the panel counts are never decided by question words (two "Please specify"
// boxes are two questions; a box the site drew anew is the same question). Statuses:
//   empty               nothing QTS filled (yet), or the site emptied it again
//   filled              QTS filled it and the box's own read-back showed the answer (or the page shows one)
//   failed              the site did not take the answer, or changed it after
//   waiting_for_ai      sent to the AI beside the fill, its answer not in yet
//   changed_by_manager  the Manager typed, chose or cleared it: theirs, never filled again by itself
//   unread              a question the page shows whose answer box QTS could not read (the safety net)
// Built from the step's first read; one entry is updated right after each fill from that box's own
// read-back; the page's watcher (a recheck) adds questions that appeared and marks boxes the site cleared.
const RECORD_STATUSES = new Set(['empty', 'filled', 'failed', 'waiting_for_ai', 'changed_by_manager', 'unread']);
const signatureWords = (text) => String(text || '').toLowerCase().replace(/\(\s*(required|optional)\s*\)/g, ' ')
  .replace(/[*✱]/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
// A box that is a question to answer (not a site's search, newsletter or sign-in box, nor a password).
const recordQuestion = (field) => field && field.id != null && !field.hidden && field.shown !== false && !field.disabled
  && !field.unrelated && !field.account && field.kind !== 'password' && field.kind !== 'unread' && field.kind !== 'page';

/**
 * Each shown box's signature, which survives the site drawing it anew: its words, its kind, its section
 * heading and which of the boxes with those same three it is, in page order (so same-worded questions
 * never merge). loose: the same without the section, for a page whose headings changed. Map id → { signature, loose }.
 */
function questionSignatures(fields) {
  const counts = new Map();
  const out = new Map();
  for (const field of fields || []) {
    if (!field || field.hidden || field.shown === false) continue;
    const loose = `${signatureWords(field.label)}|${field.kind || ''}`;
    const full = `${loose}|${signatureWords(field.sectionHeading).slice(0, 80)}`;
    const looseIndex = counts.get(`l ${loose}`) || 0;
    const fullIndex = counts.get(`f ${full}`) || 0;
    counts.set(`l ${loose}`, looseIndex + 1);
    counts.set(`f ${full}`, fullIndex + 1);
    out.set(field.id, { signature: `${full}|${fullIndex}`, loose: `${loose}|${looseIndex}` });
  }
  return out;
}

/** The application's record of a step (made when first met). */
function stepRecordOf(application, step, stepName = '') {
  if (!(application.stepRecords instanceof Map)) application.stepRecords = new Map();
  let record = application.stepRecords.get(step);
  if (!record) {
    record = { step, stepName: String(stepName || ''), questions: [] };
    application.stepRecords.set(step, record);
  } else if (stepName && !record.stepName) record.stepName = String(stepName);
  return record;
}

const nextRecordKey = (record) => `q${1 + record.questions.reduce((most, entry) => Math.max(most, Number(String(entry.key || '').slice(1)) || 0), 0)}`;
const recordOptions = (field) => (Array.isArray(field.options) ? field.options.slice(0, 60).map((option) => String(option).slice(0, 120)) : []);

/**
 * A read of the page merged into the record: each box is found by its id, else (its box drawn anew, the
 * old one gone from this read) by its signature, else by its loose signature; a box never met becomes a
 * new entry (empty, or changed_by_manager when the Manager changed it). fields: scanForAssist or
 * auditForm. Returns Map id → entry for the boxes of this read.
 */
function mergeRead(record, fields, { answeredAs = null } = {}) {
  const list = (fields || []).filter(Boolean);
  const readIds = new Set(list.map((field) => field.id));
  const signatures = questionSignatures(list);
  const taken = new Set();
  const out = new Map();
  for (const field of list) {
    if (!recordQuestion(field)) continue;
    const sig = signatures.get(field.id) || { signature: '', loose: '' };
    const free = (entry) => !taken.has(entry) && entry.status !== 'unread' && !readIds.has(entry.id);
    let entry = record.questions.find((item) => item.id === field.id && item.status !== 'unread' && !taken.has(item))
      || (sig.signature && record.questions.find((item) => free(item) && item.signature === sig.signature))
      || (sig.loose && record.questions.find((item) => free(item) && item.loose === sig.loose))
      || null;
    if (!entry) {
      entry = { key: nextRecordKey(record), id: field.id, signature: sig.signature, loose: sig.loose, label: String(field.label || '').slice(0, 300), kind: field.kind || '',
        required: Boolean(field.required), options: recordOptions(field), answer: '', source: null, status: 'empty', reason: '' };
      if (answeredAs) Object.assign(entry, answeredAs(field) || {});
      record.questions.push(entry);
    } else {
      Object.assign(entry, { id: field.id, signature: sig.signature, loose: sig.loose, label: String(field.label || entry.label || '').slice(0, 300), kind: field.kind || entry.kind,
        required: Boolean(field.required) || (entry.required && entry.kind === field.kind) });
      const options = recordOptions(field);
      if (options.length) entry.options = options;
    }
    if (field.labelUnresolved) entry.labelUnresolved = true;
    // The Manager's own change: theirs from now on.
    if (field.managerChanged && entry.status !== 'changed_by_manager') Object.assign(entry, { status: 'changed_by_manager', reason: '' });
    taken.add(entry);
    out.set(field.id, entry);
  }
  return out;
}

/** The record's entry of a box: by its id, else by its signature among this read (fields) when given. */
function recordEntryOf(record, field, fields = null) {
  if (!record || !field) return null;
  const own = record.questions.find((entry) => entry.id === field.id && entry.status !== 'unread');
  if (own || !fields) return own || null;
  const sig = questionSignatures(fields).get(field.id);
  if (!sig) return null;
  const readIds = new Set(fields.map((item) => item.id));
  return record.questions.find((entry) => entry.status !== 'unread' && !readIds.has(entry.id) && entry.signature === sig.signature) || null;
}

/** One entry updated (made when the box was never read: a box met only now). */
function markRecord(record, field, status, extra = {}) {
  if (!record || !field || field.id == null || !RECORD_STATUSES.has(status)) return null;
  let entry = record.questions.find((item) => item.id === field.id && (status === 'unread') === (item.status === 'unread'));
  if (!entry) {
    entry = { key: nextRecordKey(record), id: field.id, signature: '', loose: '', label: String(field.label || '').slice(0, 300), kind: field.kind || '',
      required: Boolean(field.required), options: recordOptions(field), answer: '', source: null, status: 'empty', reason: '' };
    record.questions.push(entry);
  }
  Object.assign(entry, { status, ...extra });
  if (typeof extra.reason === 'string') entry.reason = extra.reason.slice(0, 300);
  if (extra.answer !== undefined) entry.answer = String(extra.answer ?? '').slice(0, 2000);
  return entry;
}

/**
 * The page as the watcher's recheck saw it (auditForm), into the record: questions that appeared are
 * added (empty; filled by the page when it shows an answer), a box QTS filled that the site emptied is
 * empty again, a box the Manager changed is theirs, and the questions QTS could not read (the safety net)
 * are its unread entries. Nothing is filled from here.
 */
function syncRecordWithLook(record, look) {
  if (!record || !look) return;
  const shown = (look.fields || []).filter((field) => field.shown !== false);
  const byId = mergeRead(record, shown, { answeredAs: (field) => (field.answered && field.kind !== 'file' ? { status: 'filled', source: 'page', answer: String(field.value || '').slice(0, 2000) } : null) });
  for (const field of shown) {
    const entry = byId.get(field.id);
    if (!entry || entry.status === 'changed_by_manager' || field.kind === 'file') continue;
    if (entry.status === 'filled' && !field.answered) Object.assign(entry, { status: 'empty', reason: 'the site emptied it after it was filled' });
    else if (['empty', 'failed'].includes(entry.status) && field.answered && !field.issue) Object.assign(entry, { status: 'filled', source: entry.source || 'page', answer: String(field.value || '').slice(0, 2000), reason: '' });
  }
  syncUnread(record, look.unread || [], look.unreadAnswered || []);
}

/** The safety net's questions (the page's audit) as the record's unread entries, as the page shows them now. */
function syncUnread(record, unread, answered = []) {
  if (!record) return;
  const now = new Set();
  for (const item of unread || []) {
    if (item.kind === 'empty') {
      // A box QTS read whose question the page marks required: required, and still empty.
      const entry = record.questions.find((question) => question.id === item.id && question.status !== 'unread');
      if (entry) entry.required = true;
      continue;
    }
    const key = item.id || `label:${item.label}`;
    now.add(key);
    const entry = record.questions.find((question) => question.status === 'unread' && (question.id || `label:${question.label}`) === key);
    const values = { label: String(item.label || '').slice(0, 300), kind: 'unread', required: item.required !== false,
      reason: item.issue ? `The site shows: ${item.issue}` : "QTS couldn't read this question" };
    if (entry) Object.assign(entry, values);
    else record.questions.push({ key: nextRecordKey(record), id: item.id || null, signature: '', loose: '', options: [], answer: '', source: null, status: 'unread', ...values });
  }
  const shownAnswered = new Set((answered || []).flatMap((item) => [item.id, item.label]).filter(Boolean));
  record.questions = record.questions.filter((entry) => entry.status !== 'unread' || now.has(entry.id || `label:${entry.label}`) || shownAnswered.has(entry.id) || shownAnswered.has(entry.label));
}

/** The record's counts, as the panel shows them. */
function recordCounts(records) {
  const all = [...(records || [])].flatMap((record) => record?.questions || []);
  const count = (status) => all.filter((entry) => entry.status === status).length;
  return {
    found: all.length,
    filled: count('filled'),
    changedByManager: count('changed_by_manager'),
    unread: count('unread'),
    waitingForAi: count('waiting_for_ai'),
    failed: count('failed'),
    requiredOpen: all.filter((entry) => entry.required && ['empty', 'failed', 'unread', 'waiting_for_ai'].includes(entry.status)).length,
    optionalEmpty: all.filter((entry) => !entry.required && entry.status === 'empty').length,
  };
}

/** The questions left for the AI on a step: empty, and left as "not asked yet" by the fill. */
function recordAiQuestions(record) {
  // (Also one that appeared only after the AI's answers were filled, 2026-12-06: Acronis' "Work Eligibility"
  // came with the AI's "location you are applying to"; it goes in the step's short extra round.)
  return (record?.questions || []).filter((entry) => entry.status === 'empty' && /^(not asked yet|appeared after the AI was asked)/.test(entry.reason || ''))
    .map((entry) => ({ id: entry.id, label: entry.label, required: Boolean(entry.required), reason: entry.reason }));
}

/** What nothing answered yet, for the panel's list and the bid: empty or failed boxes QTS left, with why. */
function recordUnresolved(records) {
  return [...(records || [])].flatMap((record) => (record?.questions || [])
    .filter((entry) => ['empty', 'failed'].includes(entry.status) && entry.reason && entry.left === true)
    .map((entry) => ({ id: entry.id, label: entry.label, required: Boolean(entry.required), reason: entry.reason, step: record.step })));
}

self.__qtsStepRecords = {
  signatures: questionSignatures, of: stepRecordOf, mergeRead, entryOf: recordEntryOf, mark: markRecord,
  syncLook: syncRecordWithLook, syncUnread, counts: recordCounts, aiQuestions: recordAiQuestions, unresolved: recordUnresolved,
  // Saved with the review (a restart keeps it) and read back.
  save: (records) => [...(records instanceof Map ? records.values() : [])].map((record) => JSON.parse(JSON.stringify(record))),
  restore: (saved) => new Map((Array.isArray(saved) ? saved : []).filter((record) => record && Number.isFinite(record.step)).map((record) => [record.step, { ...record, questions: Array.isArray(record.questions) ? record.questions : [] }])),
};

function createChecklist(saved = []) {
  // Keyed by step and question box (2026-11-29: by question words cut to 80 characters, two questions
  // with the same words were one entry, so an empty required one hid behind a verified one, and every
  // unnamed question was one entry). A page-wide item (an error, a gate) by its words. A question found
  // again after the site redrew its box (a new id) is matched by its kind and words, in page order.
  // (By the step record's own key since 2026-11-29: a question keeps its entry when the site draws its
  // box anew, and two same-worded questions never share one. Questions met only by a recheck, before any
  // fill, are kept by box until the record takes them.)
  const keyOf = (step, label, fieldId = null, kind = null, recordKey = null) => (recordKey && kind !== 'page' && kind !== 'unread' ? `${step}|@${recordKey}`
    : fieldId && kind !== 'page' ? `${step}|#${fieldId}` : `${step}|${String(label || '').trim()}`);
  const entries = new Map(saved.map((entry) => [keyOf(entry.step, entry.label, entry.fieldId, entry.kind, entry.recordKey), entry]));
  const heldBox = (step, fieldId) => fieldId != null && [...entries.values()].some((entry) => entry.step === step && entry.fieldId === fieldId && !['page', 'unread'].includes(entry.kind));
  const put = (step, label, values) => {
    const key = keyOf(step, label, values.fieldId, values.kind, values.recordKey);
    if (!entries.has(key) && values.recordKey && values.fieldId != null) {
      // The same box listed before by its id (a question a recheck added): kept, under the record's key.
      for (const [oldKey, old] of entries) {
        if (old.step !== step || old.fieldId !== values.fieldId || old.recordKey || ['page', 'unread'].includes(old.kind)) continue;
        entries.delete(oldKey);
        entries.set(key, old);
        break;
      }
    }
    const entry = { ...(entries.get(key) || { step, label: String(label || '').trim() || 'A question QTS could not name' }), ...values };
    entries.set(key, entry);
    return entry;
  };
  // An entry whose box the site redrew: kept under its new box (an entry of the record keeps its key).
  const rekey = (entry, fieldId) => {
    if (!fieldId || entry.fieldId === fieldId) return;
    for (const [key, value] of entries) if (value === entry) entries.delete(key);
    entry.fieldId = fieldId;
    entries.set(keyOf(entry.step, entry.label, fieldId, entry.kind, entry.recordKey), entry);
  };
  const FAILED_MESSAGE = /did not take|did not accept|rejected|refused|not one of|could not be|was cleared|invalid/i;

  /**
   * A step's filling, as the filling saw it. filled: fillFormPage's result; used: the answers by
   * question (with fieldId, value, source); provisional: the application's provisional answers.
   */
  function addStep(step, filled, used, provisional) {
    // Page-wide messages kept from the last pass are that pass's: this one says its own.
    for (const [key, entry] of entries) if (entry.step === step && entry.keep === true) entries.delete(key);
    const byId = new Map(Object.values(used || {}).filter((answer) => answer.fieldId && answer.step === step).map((answer) => [answer.fieldId, answer]));
    // (A question's first problem is its own; a later one about the same box does not replace it.)
    const flagged = new Map();
    for (const entry of (filled.problems || []).filter((item) => item.fieldId)) if (!flagged.has(entry.fieldId)) flagged.set(entry.fieldId, entry);
    const pending = new Map([...provisional.values()].filter((entry) => entry.step === step).map((entry) => [entry.id, entry]));
    const planned = new Set();
    // (From the step record since 2026-11-29: each question this pass met or changed, by its record
    // entry and key, with the status its own box's read-back gave. Other flows: the step's report.)
    // (A box the Manager changed is left to the look at the page below, which sees whether it holds an answer.)
    const recordPlan = Array.isArray(filled.recordEntries) ? filled.recordEntries.filter((question) => !['unread', 'changed_by_manager'].includes(question.status)).map((question) => ({
      fieldId: question.id, question: question.label, type: question.kind, required: Boolean(question.required), recordKey: question.key,
      status: question.status === 'filled' ? 'verified' : question.labelUnresolved && question.status === 'empty' ? 'unresolved' : question.status, reason: question.reason || '',
    })) : null;
    for (const field of recordPlan || filled.report?.plan || []) {
      planned.add(field.fieldId);
      const answer = byId.get(field.fieldId);
      const problem = flagged.get(field.fieldId);
      const base = { fieldId: field.fieldId, kind: field.type, required: Boolean(field.required), intended: answer ? String(answer.file ? answer.file : answer.value ?? '') : '', source: answer?.source || null,
        ...(field.recordKey ? { recordKey: field.recordKey } : {}) };
      if (pending.has(field.fieldId) && !pending.get(field.fieldId).accepted) {
        put(step, field.question, { ...base, category: 'provisional', issue: pending.get(field.fieldId).reason });
      } else if (field.status === 'verified') {
        put(step, field.question, { ...base, category: 'verified', issue: answer?.checkedNote || '' });
      } else if (problem) {
        const message = String(problem.message || '');
        put(step, field.question, { ...base, category: FAILED_MESSAGE.test(message) ? 'failed' : 'needs_input', issue: message });
      } else if (field.status === 'failed') {
        put(step, field.question, { ...base, category: 'failed', issue: field.reason || 'The site did not take the answer.' });
      } else if (field.status === 'waiting_for_ai') {
        put(step, field.question, { ...base, category: field.required ? 'needs_input' : 'optional_empty', issue: 'The AI’s answer did not come in time: click Ask AI, or fill it yourself.' });
      } else if (field.status === 'unresolved') {
        put(step, field.question, { ...base, category: 'unknown', issue: 'QTS could not tell what this box asks.' });
      } else {
        put(step, field.question, { ...base, category: field.required ? 'needs_input' : 'optional_empty', issue: field.required ? 'Required and still empty.' : '' });
      }
    }
    // A problem about a question outside this pass's plan (2026-11-29: a question that appeared after the
    // last round, an upload whose box changed, one the safety net found): its own entry, never dropped.
    for (const problem of flagged.values()) {
      if (planned.has(problem.fieldId)) continue;
      const message = String(problem.message || '');
      const label = problem.label || /"([^"]+)"/.exec(message)?.[1] || message;
      const unread = problem.fieldKind === 'unread';
      put(step, label, {
        fieldId: problem.fieldId, kind: unread ? 'unread' : problem.fieldKind || (problem.kind === 'upload' ? 'file' : 'unknown'),
        required: problem.required !== false, intended: '', source: null,
        category: FAILED_MESSAGE.test(message) ? 'failed' : 'needs_input', issue: message,
      });
    }
    // What the page shows as a whole (no single question): an unreadable part, an error, a closed form.
    for (const entry of (filled.problems || []).filter((item) => !item.fieldId)) {
      put(step, entry.message, { fieldId: null, kind: 'page', required: true, category: /cannot read|couldn't read/i.test(entry.message) ? 'unknown' : 'failed', issue: entry.message, ...(entry.keep ? { keep: true, title: 'Needs you', issue: '' } : {}) });
    }
  }

  /** The Manager accepted a provisional answer as it is (by its box when known, else by its question). */
  function accept(step, label, fieldId = null) {
    const open = [...entries.values()].filter((entry) => entry.step === step && entry.category === 'provisional');
    const byBox = fieldId ? open.filter((entry) => entry.fieldId === fieldId) : [];
    for (const entry of byBox.length ? byBox : open.filter((entry) => entry.label === String(label || '').trim())) {
      Object.assign(entry, { category: 'verified', issue: 'Accepted by you.' });
    }
  }

  /**
   * The current step checked again on the page itself (look: auditForm()). An answer the page no
   * longer shows is failed; one the Manager has given meanwhile is verified; a question that appeared
   * since is added; one QTS no longer finds is not verified. Earlier steps keep their last state.
   */
  function recheck(step, look, provisional, record = null) {
    if (!look) {
      for (const entry of entries.values()) if (entry.step === step && entry.category === 'verified') Object.assign(entry, { category: 'unknown', issue: 'QTS could not read the page again to check it.' });
      return;
    }
    const shown = new Map(look.fields.map((field) => [field.id, field]));
    const pendingOf = (() => {
      const mine = [...provisional.values()].filter((entry) => entry.step === step);
      const byId = new Map(mine.map((entry) => [entry.id, entry]));
      const byLabel = new Map(mine.map((entry) => [entry.label, entry]));
      return (entry) => byId.get(entry.fieldId) || byLabel.get(entry.label);
    })();
    const seen = new Set();
    // Each entry's own box first; then, for an entry whose box is gone (the site redrew it), the first
    // box not yet taken with the same kind and words (a long question: the words the report kept), in
    // page order, so two same-worded questions keep their places (2026-11-29).
    const mine = [...entries.values()].filter((item) => item.step === step && !['page', 'unread'].includes(item.kind) && item.category !== 'blocked');
    // (2026-11-29) An entry of the step record follows its record entry's box: the record found the box
    // again by its signature when the site drew it anew (syncLook, right before this check).
    const recordBox = new Map((record?.questions || []).filter((question) => question.status !== 'unread').map((question) => [question.key, question.id]));
    for (const entry of mine) {
      const boxNow = entry.recordKey ? recordBox.get(entry.recordKey) : null;
      if (boxNow != null && boxNow !== entry.fieldId && shown.has(boxNow) && !mine.some((other) => other !== entry && other.fieldId === boxNow)) rekey(entry, boxNow);
    }
    for (const entry of mine) if (entry.fieldId && shown.has(entry.fieldId)) seen.add(entry.fieldId);
    const sameQuestion = (entry, field) => {
      if ((entry.kind || '') !== (field.kind || '')) return false;
      const [a, b] = [questionWords(entry.label), questionWords(field.label)];
      return Boolean(a) && (a === b || (a.length >= 60 && b.startsWith(a)));
    };
    for (const entry of mine) {
      let field = entry.fieldId ? shown.get(entry.fieldId) : null;
      if (!field) {
        field = look.fields.find((candidate) => !seen.has(candidate.id) && candidate.shown !== false && sameQuestion(entry, candidate)) || null;
        if (field) {
          seen.add(field.id);
          rekey(entry, field.id);
        }
      }
      // The résumé's own attachment menu (Jobvite's "Add Resume ▾", 2026-12-08: answered by the résumé import, then
      // hidden behind "Matei Rusu.pdf · remove" and taken for an answer the page lost): attached when the page shows a
      // résumé file.
      if (entry.category === 'verified' && (field ? field.resumeMenu : entry.kind === 'menu' && /(^|[^\p{L}])(cv|resume|résumé)([^\p{L}]|$)/iu.test(entry.label || ''))) {
        const named = (look.fileNames || []).find((name) => /cv|resume|résumé|lebenslauf/i.test(name))
          || (look.fileNames || []).find((name) => /\.pdf$/i.test(name) && !/cover|letter|motivation/i.test(name));
        if (named) {
          Object.assign(entry, { category: 'verified', issue: `The site shows "${named}" attached.` });
          continue;
        }
      }
      // An upload whose box the site removed after taking the file: attached when the page shows
      // a file of that kind (a CV or résumé, a cover letter).
      if (!field && entry.kind === 'file' && entry.category === 'verified') {
        const coverWanted = /cover|letter|motivation/i.test(`${entry.label} ${entry.intended}`);
        const wanted = coverWanted ? /cover|letter|motivation/i : /cv|resume|résumé|lebenslauf/i;
        // (2026-12-01: QTS names the résumé after the candidate, "Andrei Sava.pdf", so a PDF that is not
        // the cover letter is the résumé; Greenhouse removes the box once the file is taken.)
        const named = (look.fileNames || []).find((name) => wanted.test(name))
          || (!coverWanted && (look.fileNames || []).find((name) => /\.pdf$/i.test(name) && !/cover|letter|motivation/i.test(name)));
        Object.assign(entry, named ? { category: 'verified', issue: `The site shows "${named}" attached.` } : { category: 'unknown', issue: 'QTS no longer finds this upload on the page: check that the file is attached.' });
        continue;
      }
      if (!field) {
        if (entry.category !== 'optional_empty') Object.assign(entry, { category: 'unknown', issue: 'QTS no longer finds this question on the page.' });
        continue;
      }
      seen.add(field.id);
      Object.assign(entry, { shown: field.value, required: entry.required || field.required, siteError: Boolean(field.issue) });
      const waiting = pendingOf(entry);
      if (waiting && !waiting.accepted) {
        // Edited on the page: the Manager's answer now.
        if (field.answered && !sameValue(waiting.value, field.value)) Object.assign(entry, { category: 'verified', issue: 'Edited by you.' });
        else Object.assign(entry, { category: 'provisional', issue: waiting.reason });
        continue;
      }
      if (field.issue) {
        // (The site's own error on a question needs the Manager, required or not: siteError, 2026-11-29.)
        Object.assign(entry, { category: 'failed', issue: `The site shows: ${field.issue}` });
      } else if (!field.answered) {
        // (A résumé QTS meant to attach but the page does not hold needs the Manager also where the site leaves
        // it optional: HiBob's "Add file", 2026-12-06, ended as "Nothing needs you" with no résumé.)
        // (Known by the file QTS meant, or by an earlier "upload failed" on a CV / résumé box: a failed upload
        // has no intended file.)
        // (By the problem's own words too, 2026-12-07: Kake's box reads "Click or drag file to this area to upload",
        // and its "The résumé upload failed" turned into "optional, left empty" on the next look.)
        const fileText = `${entry.label || ''} ${entry.issue || ''}`;
        const resumeMissing = field.kind === 'file' && (entry.intended === 'resume'
          || (['needs_input', 'failed'].includes(entry.category) && /(^|[^\p{L}])(cv|resume|résumé|lebenslauf)([^\p{L}]|$)/iu.test(fileText) && !/cover|letter|motivation/i.test(fileText)));
        Object.assign(entry, entry.category === 'verified'
          ? { category: 'failed', issue: 'The page no longer shows the answer QTS filled.' }
          : field.required || resumeMissing ? { category: 'needs_input', issue: entry.issue || (resumeMissing ? 'The résumé is not attached: attach it yourself from the job’s folder.' : 'Required and still empty.') } : { category: 'optional_empty', issue: '' });
      } else if (entry.category === 'verified' && entry.intended && field.kind !== 'file' && field.value && !sameValue(entry.intended, field.value)) {
        // (Answered, but its value cannot be read: it stays verified.)
        Object.assign(entry, { category: 'unknown', issue: `The page shows "${String(field.value).slice(0, 60)}", not what QTS filled: check it.` });
      } else if (entry.category !== 'verified') {
        // Answered now (by the Manager or the site).
        Object.assign(entry, { category: 'verified', issue: 'Answered on the page.' });
      }
    }
    // Questions that appeared since the filling (a dependent one), or were never met: every shown box no
    // entry holds is its own entry (2026-11-29: by box, so a second "Please specify" is listed too, and an
    // optional box without a readable label is listed as one QTS could not name, never left out).
    for (const field of look.fields.filter((item) => item.shown !== false && !seen.has(item.id))) {
      if (heldBox(step, field.id)) continue;
      // (Under its record entry when the record has it, 2026-11-29: one entry per question.)
      const recordKey = (record?.questions || []).find((question) => question.id === field.id && question.status !== 'unread')?.key;
      put(step, field.label, {
        ...(recordKey ? { recordKey } : {}),
        fieldId: field.id, kind: field.kind, required: field.required, intended: '', source: null, shown: field.value, siteError: Boolean(field.issue),
        category: field.issue ? 'failed' : field.answered ? 'verified' : field.labelUnresolved ? 'unknown' : field.required ? 'needs_input' : 'optional_empty',
        issue: field.issue ? `The site shows: ${field.issue}` : field.answered ? 'Answered on the page.'
          : field.labelUnresolved ? 'QTS could not tell what this box asks.' : field.required ? 'A question that appeared after filling: required and still empty.' : '',
      });
    }
    // Questions QTS could not read itself (the page's audit, 2026-11-29): a required one needs the Manager
    // (it counts in "Needs you", "required unresolved" and "questions found"), an optional one is listed
    // as not verified; one the page now shows answered is verified, one gone is removed. A box QTS read
    // whose question the page marks required ("empty") needs the Manager too.
    const unreadIds = new Set();
    for (const unread of look.unread || []) {
      if (unread.kind === 'empty') {
        const entry = [...entries.values()].find((item) => item.step === step && item.fieldId === unread.id && !['page', 'unread'].includes(item.kind));
        if (entry && !['verified', 'failed', 'provisional'].includes(entry.category)) Object.assign(entry, { required: true, category: 'needs_input', issue: 'The page marks it required, and it is still empty.' });
        else if (!entry) put(step, unread.label, { fieldId: unread.id || null, kind: 'unknown', required: true, category: 'needs_input', issue: 'The page marks it required, and it is still empty.' });
        continue;
      }
      if (unread.id) unreadIds.add(unread.id);
      const required = unread.required !== false;
      // (Optional ones in "Needs you" too since 2026-11-29, the coverage safety net: a question QTS could
      // not read is the Manager's to answer or check, whether it is marked required or not.)
      put(step, unread.label, {
        fieldId: unread.id || null, kind: 'unread', required, category: 'needs_input', siteError: Boolean(unread.issue),
        issue: unread.issue ? `The site shows: ${unread.issue}` : required ? "QTS couldn't read this question: answer it on the page." : "QTS couldn't read this question: check it on the page.",
      });
    }
    const answeredUnread = new Set((look.unreadAnswered || []).flatMap((item) => [item.id, item.label]).filter(Boolean));
    for (const [key, entry] of entries) {
      if (entry.step !== step || entry.kind !== 'unread' || unreadIds.has(entry.fieldId)) continue;
      if (answeredUnread.has(entry.fieldId) || answeredUnread.has(entry.label)) Object.assign(entry, { category: 'verified', issue: 'Answered on the page (QTS could not read this question itself).', siteError: false });
      else entries.delete(key);
    }
    for (const host of [...new Set(look.frames || [])]) put(step, `Part of the page from ${host}`, { fieldId: null, kind: 'page', required: false, category: 'unknown', issue: `QTS cannot read this part of the page (${host}): check it for questions.` });
    // (An error the page shows on one question is listed with that question, not twice, 2026-11-29.)
    const shownOnQuestion = new Set([...look.fields.map((field) => field.issue), ...(look.unread || []).map((unread) => unread.issue)].filter(Boolean));
    for (const text of (look.errors || []).filter((item) => !shownOnQuestion.has(item))) put(step, `The form shows: ${text}`, { fieldId: null, kind: 'page', required: true, category: 'failed', issue: text });
    if (look.gate) put(step, look.gate.kind === 'login' ? 'Sign-in wall' : 'Human check', { fieldId: null, kind: 'page', required: true, category: 'blocked', issue: `${look.gate.kind === 'login' ? 'The site asks to sign in' : 'The site asks for a human check'} ("${look.gate.text}").` });
    if (look.blockers?.includes('captcha')) put(step, 'Security check (CAPTCHA)', { fieldId: null, kind: 'page', required: true, category: 'blocked', issue: 'The page shows a CAPTCHA: solve it yourself before Submit.' });
    // Page-level entries from before that are gone now (the error was fixed). (A question QTS could not
    // read is a question entry since 2026-11-29: one kept as a page entry from before is replaced.)
    for (const [key, entry] of entries) {
      if (entry.step !== step || entry.kind !== 'page') continue;
      const still = (look.errors || []).some((text) => entry.label === `The form shows: ${text}` && !shownOnQuestion.has(text))
        || [...new Set(look.frames || [])].some((host) => entry.label === `Part of the page from ${host}`)
        || (look.gate && entry.category === 'blocked' && !/CAPTCHA/.test(entry.label))
        || (look.blockers?.includes('captcha') && /CAPTCHA/.test(entry.label))
        || entry.hold === true || entry.keep === true
        || /no longer shown on this page/.test(entry.issue);
      if (!still) entries.delete(key);
    }
  }

  /**
   * Auto Apply with APIs: what stops Submit about this candidate on this step, as it is now (another
   * account signed in, a personal answer or document that is not theirs). Replaces the last check's.
   */
  function setHolds(step, messages) {
    for (const [key, entry] of entries) if (entry.step === step && entry.hold === true) entries.delete(key);
    for (const message of messages || []) {
      put(step, message, { fieldId: null, kind: 'page', required: true, category: 'blocked', hold: true, title: 'Candidate check', issue: '' });
    }
  }

  /** The checklist for the panel: open items first, by step; totals; what blocks "I submitted it". */
  function summary(currentStep, records = null) {
    const all = [...entries.values()];
    const order = ['blocked', 'failed', 'needs_input', 'provisional', 'unknown', 'optional_empty', 'verified'];
    const items = all
      .map((entry) => ({
        step: entry.step, label: entry.label, category: entry.category, title: entry.title || CHECKLIST_LABELS[entry.category], issue: entry.issue || '', required: Boolean(entry.required), kind: entry.kind || null,
        // The site's own error on it: it needs the Manager even when optional (2026-11-29).
        ...(entry.siteError ? { siteError: true } : {}),
        fieldId: entry.step === currentStep ? entry.fieldId || null : null,
        // An earlier step is not on this page: its state is as it was when QTS left it.
        where: entry.step === currentStep ? `step ${entry.step}` : `step ${entry.step} (earlier: use the site's Back to see it)`,
      }))
      .sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category) || a.step - b.step);
    const needsYou = items.filter((item) => CHECKLIST_BLOCKING.has(item.category) || (item.category === 'unknown' && item.required));
    const blocking = items.filter((item) => CHECKLIST_BLOCKING.has(item.category) && (item.required || item.siteError || item.category !== 'failed'));
    const totals = Object.fromEntries(order.map((category) => [category, items.filter((item) => item.category === category).length]));
    // The step records' own counts (2026-11-29): "questions found" and the rest, box by box.
    const record = records ? recordCounts(records instanceof Map ? records.values() : records) : null;
    return { items, totals, needsYou: needsYou.length, blocking: blocking.length, ...(record ? { record } : {}) };
  }

  return { addStep, accept, recheck, setHolds, summary, save: () => [...entries.values()] };
}

self.__qtsAutoApplyChecklist = { create: createChecklist, LABELS: CHECKLIST_LABELS };
