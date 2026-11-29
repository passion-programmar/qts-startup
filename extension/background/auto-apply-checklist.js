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

function createChecklist(saved = []) {
  // Keyed by step and question box (2026-11-29: by question words cut to 80 characters, two questions
  // with the same words were one entry, so an empty required one hid behind a verified one, and every
  // unnamed question was one entry). A page-wide item (an error, a gate) by its words. A question found
  // again after the site redrew its box (a new id) is matched by its kind and words, in page order.
  const keyOf = (step, label, fieldId = null, kind = null) => (fieldId && kind !== 'page' ? `${step}|#${fieldId}` : `${step}|${String(label || '').trim()}`);
  const entries = new Map(saved.map((entry) => [keyOf(entry.step, entry.label, entry.fieldId, entry.kind), entry]));
  const put = (step, label, values) => {
    const key = keyOf(step, label, values.fieldId, values.kind);
    const entry = { ...(entries.get(key) || { step, label: String(label || '').trim() || 'A question QTS could not name' }), ...values };
    entries.set(key, entry);
    return entry;
  };
  // An entry whose box the site redrew: kept under its new box.
  const rekey = (entry, fieldId) => {
    if (!fieldId || entry.fieldId === fieldId) return;
    for (const [key, value] of entries) if (value === entry) entries.delete(key);
    entry.fieldId = fieldId;
    entries.set(keyOf(entry.step, entry.label, fieldId, entry.kind), entry);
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
    for (const field of filled.report?.plan || []) {
      planned.add(field.fieldId);
      const answer = byId.get(field.fieldId);
      const problem = flagged.get(field.fieldId);
      const base = { fieldId: field.fieldId, kind: field.type, required: Boolean(field.required), intended: answer ? String(answer.file ? answer.file : answer.value ?? '') : '', source: answer?.source || null };
      if (pending.has(field.fieldId) && !pending.get(field.fieldId).accepted) {
        put(step, field.question, { ...base, category: 'provisional', issue: pending.get(field.fieldId).reason });
      } else if (field.status === 'verified') {
        put(step, field.question, { ...base, category: 'verified', issue: answer?.checkedNote || '' });
      } else if (problem) {
        const message = String(problem.message || '');
        put(step, field.question, { ...base, category: FAILED_MESSAGE.test(message) ? 'failed' : 'needs_input', issue: message });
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
  function recheck(step, look, provisional) {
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
      // An upload whose box the site removed after taking the file: attached when the page shows
      // a file of that kind (a CV or résumé, a cover letter).
      if (!field && entry.kind === 'file' && entry.category === 'verified') {
        const wanted = /cover|letter|motivation/i.test(`${entry.label} ${entry.intended}`) ? /cover|letter|motivation/i : /cv|resume|résumé|lebenslauf/i;
        const named = (look.fileNames || []).find((name) => wanted.test(name));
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
        Object.assign(entry, entry.category === 'verified'
          ? { category: 'failed', issue: 'The page no longer shows the answer QTS filled.' }
          : field.required ? { category: 'needs_input', issue: entry.issue || 'Required and still empty.' } : { category: 'optional_empty', issue: '' });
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
      if (entries.has(keyOf(step, field.label, field.id, field.kind))) continue;
      put(step, field.label, {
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
        const entry = entries.get(keyOf(step, unread.label, unread.id));
        if (entry && !['verified', 'failed', 'provisional'].includes(entry.category)) Object.assign(entry, { required: true, category: 'needs_input', issue: 'The page marks it required, and it is still empty.' });
        else if (!entry) put(step, unread.label, { fieldId: unread.id || null, kind: 'unknown', required: true, category: 'needs_input', issue: 'The page marks it required, and it is still empty.' });
        continue;
      }
      if (unread.id) unreadIds.add(unread.id);
      const required = unread.required !== false;
      put(step, unread.label, {
        fieldId: unread.id || null, kind: 'unread', required, category: required ? 'needs_input' : 'unknown', siteError: Boolean(unread.issue),
        issue: unread.issue ? `The site shows: ${unread.issue}` : required ? 'QTS could not read this required question: answer it on the page.' : 'QTS could not read this question: check it on the page.',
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
  function summary(currentStep) {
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
    return { items, totals, needsYou: needsYou.length, blocking: blocking.length };
  }

  return { addStep, accept, recheck, setHolds, summary, save: () => [...entries.values()] };
}

self.__qtsAutoApplyChecklist = { create: createChecklist, LABELS: CHECKLIST_LABELS };
