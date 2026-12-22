// Bulk add panel (2026-12-22): paste up to 50 job links; each job is read without opening a tab, given
// its category hint and Best fit ticks; the Manager changes anything and presses Save all. The work runs
// in the service worker (background/bulk-add.js); this panel shows it and sends the Manager's changes.
// It is a page of the QTS panel and looks like Get JD's "Save this job" review: "‹ QTS" goes back.
(function initBulkAddPanel() {
  if (globalThis.__qtsBulkAddPanel) return;
  const send = (message) => chrome.runtime.sendMessage(message).catch((error) => ({ ok: false, error: String(error?.message || error) }));
  let host = null; let root = null; let timer = null; let lastJson = ''; let current = null; let filter = 'all';
  const expanded = new Set();

  // The QTS panel's dark look (content/get-jd-review.js), so Bulk add reads as one of its pages.
  const STYLE = `
    :host { all: initial; }
    .panel { position: fixed; inset: 0 0 0 auto; z-index: 2147483646; display: flex; flex-direction: column; box-sizing: border-box; width: min(384px, 48vw); height: 100vh; height: 100dvh; border-left: 1px solid #243047; background: #0a0f1c; color: #e2e8f0; color-scheme: dark; box-shadow: -12px 0 32px rgb(0 0 0 / 35%); font: 13px/1.5 Inter, ui-sans-serif, system-ui, sans-serif; }
    .content { display: flex; flex: 1 1 auto; flex-direction: column; min-height: 0; padding: 12px 14px 0; }
    button { font: 600 12px/1.2 Inter, ui-sans-serif, system-ui, sans-serif; cursor: pointer; }
    button:disabled { opacity: .5; cursor: default; }
    .review-bar { display: flex; flex: 0 0 auto; align-items: center; gap: 10px; padding: 0 0 12px; }
    .review-back { min-height: 32px; padding: 0 11px; border: 1px solid #2c3a55; border-radius: 9px; background: #111a2d; color: #cbd5e1; font: 650 12px/1 Inter, ui-sans-serif, system-ui, sans-serif; }
    .review-back:hover { border-color: #3b4b69; background: #16213a; }
    .review-title { display: flex; min-width: 0; flex-direction: column; gap: 2px; }
    .review-title strong { color: #f8fafc; font: 700 14px/1.2 Inter, ui-sans-serif, system-ui, sans-serif; }
    .review-title span { color: #8b9ab3; font: 500 11.5px/1.3 Inter, ui-sans-serif, system-ui, sans-serif; }
    .summary { flex: 0 0 auto; margin: 0 0 6px; color: #cbd5e1; font-size: 12px; }
    .muted { color: #8b9ab3; font-size: 11.5px; }
    .bar { flex: 0 0 auto; height: 5px; margin: 2px 0 8px; border-radius: 3px; background: #1f2a40; overflow: hidden; }
    .bar span { display: block; height: 100%; background: linear-gradient(90deg, #6d5bd0, #4f6ef7); }
    .chips { display: flex; flex: 0 0 auto; flex-wrap: wrap; gap: 6px; margin: 2px 0 10px; }
    .chip { padding: 5px 10px; border: 1px solid #2c3a55; border-radius: 999px; background: #0b1322; color: #cbd5e1; font-size: 12px; }
    .chip.on { border-color: #8b7cf6; background: #1e1b3a; color: #ddd6fe; }
    .list { flex: 1 1 auto; min-height: 0; overflow: auto; scrollbar-color: #34425a transparent; scrollbar-width: thin; }
    .paste { display: flex; flex-direction: column; gap: 8px; }
    textarea { box-sizing: border-box; width: 100%; min-height: 220px; padding: 8px 10px; border: 1px solid #2c3a55; border-radius: 9px; background: #0b1322; color: #e2e8f0; font: 12px/1.45 ui-monospace, SFMono-Regular, Consolas, monospace; resize: vertical; }
    textarea:focus, .field input:focus { border-color: #8b7cf6; outline: none; box-shadow: 0 0 0 2px rgb(139 124 246 / .2); }
    .job { margin: 0 0 8px; padding: 8px 12px 6px; border: 1px solid #1f2a40; border-radius: 14px; background: #111a2d; }
    .job-head { display: flex; align-items: flex-start; gap: 9px; }
    .job-head input { margin-top: 2px; }
    .job-text { flex: 1; min-width: 0; }
    .job-title { color: #f1f5f9; font-size: 12.5px; font-weight: 650; line-height: 1.35; overflow-wrap: anywhere; }
    .job-sub { color: #8b9ab3; font-size: 11.5px; overflow-wrap: anywhere; }
    .mark { flex: 0 0 15px; text-align: center; font-weight: 700; }
    .mark.warn { color: #fbbf24; } .mark.bad { color: #fca5a5; } .mark.skip { color: #64748b; } .mark.good { color: #6ee7b7; }
    .more { flex: 0 0 auto; min-height: 24px; padding: 0 8px; border: 1px solid #2c3a55; border-radius: 7px; background: #0b1322; color: #cbd5e1; font-size: 11px; }
    .category-hint { margin: 7px 0 4px; padding: 6px 9px; border-radius: 8px; background: #1e3a5f; color: #dbeafe; font-size: 11.5px; line-height: 1.4; }
    .group-heading { margin: 6px 0 0; padding: 6px 2px 4px; border-bottom: 1px solid #1f2a40; color: #7d8ba3; font-size: 10.5px; letter-spacing: .09em; text-transform: uppercase; }
    .profile { display: flex; align-items: center; gap: 9px; min-height: 30px; padding: 3px 4px; border-bottom: 1px solid #18233a; border-radius: 6px; }
    .profile:last-child { border-bottom: 0; }
    .profile:hover { background: #16213a; }
    .profile.locked { opacity: .65; }
    .profile-name { min-width: 0; color: #e6ebf5; font-size: 12.5px; font-weight: 600; }
    .profile-name small { display: block; color: #8b9ab3; font-size: 10.5px; font-weight: 500; }
    .candidate-label { display: inline-block; margin-left: 6px; padding: 1px 6px; border-radius: 4px; font-size: 10px; font-weight: 600; line-height: 15px; }
    .hint-rank { display: inline-flex; flex: 0 0 auto; align-items: center; justify-content: center; width: 18px; height: 18px; border-radius: 50%; background: #2563eb; color: #fff; font-size: 11px; font-weight: 700; }
    input[type=checkbox] { flex: 0 0 auto; width: 15px; height: 15px; margin: 0; accent-color: #8b7cf6; }
    .field { display: grid; grid-template-columns: 58px 1fr; align-items: center; gap: 6px; margin: 6px 0 0; color: #8b9ab3; font-size: 11px; font-weight: 650; }
    .field input { box-sizing: border-box; width: 100%; padding: 6px 8px; border: 1px solid #2c3a55; border-radius: 9px; background: #0b1322; color: #e2e8f0; font: 12px Inter, ui-sans-serif, system-ui, sans-serif; }
    .jd { margin: 6px 0 2px; padding: 6px 8px; border: 1px solid #1f2a40; border-radius: 9px; background: #0b1322; color: #94a3b8; font-size: 11px; white-space: pre-wrap; max-height: 110px; overflow: auto; }
    .open-link { color: #93c5fd; font-size: 11.5px; }
    .row-actions { display: flex; gap: 6px; margin: 6px 0 2px; }
    .row-actions button { min-height: 26px; padding: 0 9px; border: 1px solid #2c3a55; border-radius: 8px; background: #0b1322; color: #cbd5e1; }
    .row-actions button:hover:not(:disabled) { border-color: #3b4b69; background: #16213a; }
    .msg { margin: 4px 0 2px; color: #fbbf24; font-size: 11.5px; }
    .msg.good { color: #6ee7b7; }
    .error { margin: 0 0 6px; color: #fca5a5; font-size: 12px; }
    .error:empty { display: none; }
    .actions { display: flex; flex: 0 0 auto; align-items: center; gap: 8px; margin: 10px -14px 0; padding: 10px 14px; border-top: 1px solid #1f2a40; background: #0d1526; }
    .actions .count { flex: 1; min-width: 0; color: #cbd5e1; font-size: 11.5px; }
    .save { min-height: 40px; padding: 0 18px; border: 0; border-radius: 10px; background: linear-gradient(135deg, #6d5bd0, #4f6ef7); color: #fff; font-weight: 700; }
    .save:hover:not(:disabled) { background: linear-gradient(135deg, #5e4cc4, #405fe8); }
    .cancel { min-height: 40px; padding: 0 14px; border: 1px solid #2c3a55; border-radius: 10px; background: transparent; color: #cbd5e1; }
    a { color: #93c5fd; }
  `;

  const el = (tag, props = {}, ...children) => { const node = Object.assign(document.createElement(tag), props); node.append(...children.filter((c) => c != null && c !== false)); return node; };
  // A label's text colour that reads on its background (same rule as the Get JD review).
  const labelInk = (background) => {
    const rgb = [1, 3, 5].map((offset) => { const c = parseInt(background.slice(offset, offset + 2), 16) / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2] > 0.179 ? '#000000' : '#ffffff';
  };

  function open() {
    if (!host) {
      host = document.createElement('div');
      host.id = 'qts-bulk-add-panel';
      root = host.attachShadow({ mode: 'closed' });
      root.append(el('style', { textContent: STYLE }), el('div', { className: 'panel', role: 'dialog', ariaLabel: 'Bulk add jobs' }));
      document.documentElement.appendChild(host);
    }
    lastJson = '';
    refresh();
    clearInterval(timer);
    timer = setInterval(refresh, 1000);
  }

  function close() {
    clearInterval(timer); timer = null;
    host?.remove(); host = null; root = null;
  }

  // "‹ QTS": back to the QTS panel. The list stays; Bulk add reopens it as it was.
  function back() {
    close();
    const launcher = globalThis.__qtsPageLauncher;
    launcher?.setOpen?.(true);
    launcher?.syncModeActions?.().catch?.(() => {});
  }

  async function refresh() {
    const response = await send({ type: 'QTS_BULK_ADD_STATE' });
    if (!root) return;
    const json = JSON.stringify(response?.state || null) + filter + [...expanded].join();
    if (json === lastJson) return;
    lastJson = json; current = response?.state || null;
    render(response?.ok === false ? response.error : '');
  }

  async function act(message) {
    const response = await send(message);
    lastJson = ''; await refresh();
    if (response?.ok === false && response.error) { const box = root?.querySelector('.error'); if (box) box.textContent = response.error; }
    return response;
  }

  // Still being read: in the normal queue, or waiting for / in a hidden browser tab.
  const BUSY = ['queued', 'reading', 'tab_queued', 'tab_reading'];
  const READY = (r) => ['ready', 'save_failed'].includes(r.status);
  const NEEDS = (r) => ['needs_tab', 'error'].includes(r.status);

  function render(error) {
    const panel = root.querySelector('.panel');
    const content = el('div', { className: 'content' });
    const bar = el('div', { className: 'review-bar' },
      el('button', { type: 'button', className: 'review-back', textContent: '‹ QTS', ariaLabel: 'Back to the QTS panel', onclick: back }),
      el('span', { className: 'review-title' }, el('strong', { textContent: 'Bulk add' }), el('span', { textContent: current ? 'Review each job, then Save all.' : 'Paste job links: each is read, hinted and ticked.' })));
    const errorBox = el('p', { className: 'error', textContent: error || '' });
    if (!current) {
      const area = el('textarea', { placeholder: 'Paste job links here, one per line (up to 50)…', ariaLabel: 'Job links' });
      content.append(bar, errorBox, el('div', { className: 'list' }, el('div', { className: 'paste' },
        el('p', { className: 'muted', textContent: 'Each job is read without opening a tab, gets its category hint, and its best candidates are ticked. Nothing is saved until you press Save all.' }), area)));
      const start = el('button', { type: 'button', className: 'save', textContent: 'Read jobs' });
      start.addEventListener('click', async () => { start.disabled = true; const r = await act({ type: 'QTS_BULK_ADD_START', text: area.value }); if (!r?.ok && root) { const s = root.querySelector('.save'); if (s) s.disabled = false; } });
      content.append(el('div', { className: 'actions' }, el('span', { className: 'count' }), start));
      panel.replaceChildren(content);
      return;
    }
    const rows = current.rows;
    const done = rows.filter((r) => !BUSY.includes(r.status)).length;
    const counts = { ready: rows.filter(READY).length, needs: rows.filter(NEEDS).length, saved: rows.filter((r) => r.status === 'saved').length };
    const notes = [current.notes?.closed ? `${current.notes.closed} closed job(s) removed` : '', current.notes?.duplicates ? `${current.notes.duplicates} duplicate link(s) dropped` : '', current.notes?.invalid ? `${current.notes.invalid} not a link` : '', current.notes?.tooMany ? `${current.notes.tooMany} over the 50 limit left out` : ''].filter(Boolean).join(' · ');
    // (append() would write a missing part as the text "null", so the parts are filtered first.)
    content.append(...[bar, errorBox,
      el('p', { className: 'summary', textContent: `${rows.length} jobs · ready ${counts.ready} · need you ${counts.needs}${counts.saved ? ` · saved ${counts.saved}` : ''}` }),
      notes ? el('p', { className: 'muted', textContent: notes, style: 'margin:-2px 0 6px' }) : null,
      done < rows.length ? el('div', { className: 'bar' }, el('span', { style: `width:${Math.round((100 * done) / rows.length)}%` })) : null,
      done < rows.length ? el('p', { className: 'muted', textContent: `Reading ${done} of ${rows.length}…`, style: 'margin:0 0 6px' }) : null].filter(Boolean));
    const chips = el('div', { className: 'chips' });
    for (const [key, label, n] of [['all', 'All', rows.length], ['ready', 'Ready', counts.ready], ['needs', 'Needs you', counts.needs], ['saved', 'Saved', counts.saved]]) {
      chips.append(el('button', { type: 'button', className: `chip${filter === key ? ' on' : ''}`, textContent: `${label} ${n}`, onclick: () => { filter = key; lastJson = ''; refresh(); } }));
    }
    const list = el('div', { className: 'list' });
    rows.filter((r) => filter === 'all' || (filter === 'ready' && READY(r)) || (filter === 'needs' && NEEDS(r)) || (filter === 'saved' && r.status === 'saved'))
      .forEach((row) => list.append(renderRow(row)));
    const picked = rows.filter((r) => r.include && READY(r));
    content.append(chips, list, el('div', { className: 'actions' },
      el('span', { className: 'count', textContent: `${picked.length} job(s) · ${picked.reduce((n, r) => n + r.ticked.length, 0)} candidate pick(s)` }),
      el('button', { type: 'button', className: 'save', textContent: current.saving ? 'Saving…' : 'Save all', disabled: current.saving || !picked.length, onclick: () => act({ type: 'QTS_BULK_ADD_SAVE' }) }),
      el('button', { type: 'button', className: 'cancel', textContent: 'Clear', disabled: current.saving, onclick: () => act({ type: 'QTS_BULK_ADD_CLEAR' }) })));
    const scroll = root.querySelector('.list')?.scrollTop || 0;
    panel.replaceChildren(content);
    list.scrollTop = scroll;
  }

  function renderRow(row) {
    const box = el('div', { className: 'job' });
    const job = row.job || {};
    const mark = { saved: ['✔', 'good'], saving: ['…', 'skip'], needs_tab: ['⚠', 'warn'], error: ['⚠', 'warn'], closed: ['✖', 'skip'], queued: ['·', 'skip'], reading: ['…', 'skip'], tab_queued: ['·', 'skip'], tab_reading: ['…', 'skip'] }[row.status] || ['·', 'skip'];
    const head = el('div', { className: 'job-head' });
    if (READY(row)) {
      const include = el('input', { type: 'checkbox', checked: row.include, disabled: current.saving || !row.ticked.length, title: 'Save this job', ariaLabel: 'Save this job' });
      include.addEventListener('change', () => act({ type: 'QTS_BULK_ADD_UPDATE', rowId: row.id, include: include.checked }));
      head.append(include);
    } else head.append(el('span', { className: `mark ${mark[1]}`, textContent: mark[0] }));
    const sub = [job.company, job.location].filter(Boolean).join(' · ');
    head.append(el('div', { className: 'job-text' },
      el('div', { className: 'job-title', textContent: job.title || row.url, title: row.url }),
      job.title && sub ? el('div', { className: 'job-sub', textContent: sub }) : null,
      { reading: 'Reading…', tab_queued: 'Waiting for a hidden tab…', tab_reading: 'Reading in a hidden tab…' }[row.status] ? el('div', { className: 'job-sub', textContent: { reading: 'Reading…', tab_queued: 'Waiting for a hidden tab…', tab_reading: 'Reading in a hidden tab…' }[row.status] }) : null));
    if (READY(row) || row.status === 'saved') {
      const opened = expanded.has(row.id);
      head.append(el('button', { type: 'button', className: 'more', textContent: opened ? 'Less' : 'All', title: opened ? 'Show only the best fits' : 'All candidates, title and company', onclick: () => { if (opened) expanded.delete(row.id); else expanded.add(row.id); lastJson = ''; refresh(); } }));
    }
    box.append(head);

    if (READY(row) || row.status === 'saved' || row.status === 'saving') {
      box.append(row.hint?.category
        ? el('div', { className: 'category-hint' }, 'Hint: ', el('strong', { textContent: row.hint.category }), row.hint.subarea ? ` · ${row.hint.subarea}` : '', row.hint.second ? ` · also ${row.hint.second}` : '')
        : el('div', { className: 'muted', textContent: 'No hint (category unclear): tick candidates yourself.', style: 'margin:6px 0 2px' }));
      // Read from a plain page or an Oracle site: the title or company is a best guess.
      if (job.needsCheck && READY(row)) box.append(el('div', { className: 'msg', textContent: 'Check the title and company (open All to edit).' }));
      const best = row.profiles.filter((p) => p.hintRank && (p.hintRank <= 3 || p.hintTicked)).sort((a, b) => a.hintRank - b.hintRank);
      if (expanded.has(row.id)) {
        if (best.length) box.append(el('div', { className: 'group-heading', textContent: 'Best fit' }), ...best.map((p) => person(row, p, true)));
        const bestIds = new Set(best.map((p) => p.id));
        const groups = new Map();
        for (const p of row.profiles.filter((x) => !bestIds.has(x.id))) { if (!groups.has(p.categoryName)) groups.set(p.categoryName, []); groups.get(p.categoryName).push(p); }
        for (const [name, people] of [...groups].sort((a, b) => a[0].localeCompare(b[0]))) box.append(el('div', { className: 'group-heading', textContent: name }), ...people.map((p) => person(row, p, false)));
        const title = el('input', { value: job.title || '', disabled: current.saving, ariaLabel: 'Job title' });
        const company = el('input', { value: job.company || '', disabled: current.saving, ariaLabel: 'Company' });
        title.addEventListener('change', () => act({ type: 'QTS_BULK_ADD_UPDATE', rowId: row.id, title: title.value }));
        company.addEventListener('change', () => act({ type: 'QTS_BULK_ADD_UPDATE', rowId: row.id, company: company.value }));
        box.append(el('label', { className: 'field' }, 'Title', title), el('label', { className: 'field' }, 'Company', company),
          el('div', { className: 'jd', textContent: `${job.description || ''}${job.descriptionLength > 600 ? '…' : ''}` }),
          el('a', { className: 'open-link', href: row.url, target: '_blank', rel: 'noopener', textContent: 'Open the job page ↗' }));
      } else {
        best.forEach((p) => box.append(person(row, p, true)));
        const locked = row.profiles.filter((p) => p.state !== 'available');
        if (locked.length) box.append(el('div', { className: 'muted', textContent: `Already has this job: ${locked.map((p) => p.name).join(', ')}`, style: 'margin:4px 0 2px' }));
      }
    }
    if (NEEDS(row)) {
      const actions = el('div', { className: 'row-actions' });
      actions.append(el('button', { type: 'button', textContent: 'Open in tab', onclick: () => act({ type: 'QTS_BULK_ADD_OPEN', rowId: row.id }) }), el('button', { type: 'button', textContent: 'Retry', onclick: () => act({ type: 'QTS_BULK_ADD_RETRY', rowId: row.id }) }));
      actions.append(el('button', { type: 'button', textContent: 'Remove', disabled: current.saving, onclick: () => act({ type: 'QTS_BULK_ADD_REMOVE', rowId: row.id }) }));
      box.append(actions);
    }
    if (row.message) box.append(el('div', { className: `msg${row.status === 'saved' ? ' good' : ''}`, textContent: row.message }));
    return box;
  }

  // One candidate row, like the Get JD review: box, ① badge, name with its coloured label, category under it.
  function person(row, p, withRank) {
    const available = p.state === 'available';
    const input = el('input', { type: 'checkbox', checked: available ? row.ticked.includes(p.id) : true, disabled: !available || current.saving || !READY(row) });
    input.dataset.profileId = p.id;
    input.addEventListener('change', () => {
      const ticked = new Set(row.ticked);
      if (input.checked) ticked.add(p.id); else ticked.delete(p.id);
      act({ type: 'QTS_BULK_ADD_UPDATE', rowId: row.id, ticked: [...ticked] });
    });
    const color = /^#[0-9a-f]{6}$/i.test(p.labelColor || '') ? p.labelColor : '#e2e8f0';
    const name = el('span', { className: 'profile-name' }, `${p.name}${available ? '' : ' 🔒'}`,
      el('span', { className: 'candidate-label', textContent: p.label || 'No label', style: `background:${color};color:${labelInk(color)}` }),
      el('small', { textContent: available ? (withRank ? p.categoryName : '') : 'Already has this job' }));
    return el('label', { className: `profile${available ? '' : ' locked'}` }, input, withRank && p.hintRank ? el('span', { className: 'hint-rank', textContent: String(p.hintRank) }) : null, name);
  }

  globalThis.__qtsBulkAddPanel = { open, close };
})();
