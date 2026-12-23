// Bulk add page (2026-12-22): paste up to 50 job links; each job is read, given its category hint and Best
// fit ticks; the Manager changes anything and presses Save all. A full extension page (the side panel was
// too narrow for a long list): the list on the left, the chosen job on the right. The work runs in the
// service worker (background/bulk-add.js); this page shows it and sends the Manager's changes.
(function initBulkAddPage() {
  const send = (message) => chrome.runtime.sendMessage(message).catch((error) => ({ ok: false, error: String(error?.message || error) }));
  const app = document.getElementById('app');
  let current = null; let lastJson = ''; let filter = 'all'; let selectedId = null; let pending = false;
  const fullText = new Map(); // rowId → the job's whole text (the list carries only its start)

  const el = (tag, props = {}, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter((c) => c != null && c !== false));
    return node;
  };
  // A label's text colour that reads on its background (same rule as the Get JD review).
  const labelInk = (background) => {
    const rgb = [1, 3, 5].map((offset) => { const c = parseInt(background.slice(offset, offset + 2), 16) / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2] > 0.179 ? '#000000' : '#ffffff';
  };

  // Still being read: in the normal queue, or waiting for / in a hidden browser tab.
  const BUSY = ['queued', 'reading', 'tab_queued', 'tab_reading'];
  const READY = (r) => ['ready', 'save_failed'].includes(r.status);
  const NEEDS = (r) => ['needs_tab', 'error'].includes(r.status);
  const BUSY_TEXT = { queued: 'Waiting…', reading: 'Reading…', tab_queued: 'Waiting for a hidden tab…', tab_reading: 'Reading in a hidden tab…' };
  const MARK = { ready: ['', ''], save_failed: ['⚠', 'bad'], saved: ['✔', 'good'], saving: ['…', 'skip'], needs_tab: ['⚠', 'warn'], error: ['⚠', 'warn'], queued: ['·', 'skip'], reading: ['…', 'skip'], tab_queued: ['·', 'skip'], tab_reading: ['…', 'skip'] };
  const shown = () => (current?.rows || []).filter((r) => filter === 'all' || (filter === 'ready' && READY(r)) || (filter === 'needs' && NEEDS(r)) || (filter === 'saved' && r.status === 'saved'));

  async function init() {
    const access = await send({ type: 'QTS_BULK_ADD_ACCESS' });
    if (access?.ok !== true) {
      app.replaceChildren(el('div', { className: 'paste' }, el('div', { className: 'paste-card' },
        el('h1', { textContent: 'Bulk add' }), el('p', { textContent: access?.error || 'Bulk add is not available.' }))));
      return;
    }
    await refresh();
    setInterval(refresh, 1000);
  }

  async function refresh() {
    const response = await send({ type: 'QTS_BULK_ADD_STATE' });
    const json = JSON.stringify(response?.state || null) + filter + selectedId;
    if (json === lastJson && !pending) return;
    // Never redraw under the Manager's typing in the job's title or company: wait until the field is left.
    if (current && document.activeElement?.matches?.('.detail input[type=text]')) { pending = true; return; }
    pending = false; lastJson = json; current = response?.state || null;
    render(response?.ok === false ? response.error : '');
  }

  async function act(message) {
    const response = await send(message);
    lastJson = ''; pending = false;
    await refresh();
    if (response?.ok === false && response.error) { const box = app.querySelector('.error'); if (box) box.textContent = response.error; }
    return response;
  }

  function render(error) {
    const errorBox = el('p', { className: 'error', role: 'alert', textContent: error || '' });
    if (!current) { renderPaste(errorBox); return; }
    const rows = current.rows;
    if (!rows.some((r) => r.id === selectedId)) selectedId = (rows.find(READY) || rows[0])?.id || null;
    const done = rows.filter((r) => !BUSY.includes(r.status)).length;
    const counts = { ready: rows.filter(READY).length, needs: rows.filter(NEEDS).length, saved: rows.filter((r) => r.status === 'saved').length };
    const notes = [current.notes?.closed ? `${current.notes.closed} closed job(s) removed` : '', current.notes?.duplicates ? `${current.notes.duplicates} duplicate link(s) dropped` : '', current.notes?.invalid ? `${current.notes.invalid} not a link` : '', current.notes?.tooMany ? `${current.notes.tooMany} over the 50 limit left out` : ''].filter(Boolean).join(' · ');

    const chips = el('div', { className: 'chips' });
    for (const [key, label, n] of [['all', 'All', rows.length], ['ready', 'Ready', counts.ready], ['needs', 'Needs you', counts.needs], ['saved', 'Saved', counts.saved]]) {
      chips.append(el('button', { type: 'button', className: `chip${filter === key ? ' on' : ''}`, textContent: `${label} ${n}`, onclick: () => { filter = key; lastJson = ''; refresh(); } }));
    }
    const top = el('header', { className: 'top' },
      el('div', { className: 'brand' }, el('strong', { textContent: 'Bulk add' }), el('span', { textContent: 'Review each job, then Save all.' })),
      el('div', {}, el('div', { className: 'summary', textContent: `${rows.length} jobs · ready ${counts.ready} · need you ${counts.needs}${counts.saved ? ` · saved ${counts.saved}` : ''}` }),
        notes ? el('div', { className: 'notes', textContent: notes }) : null),
      done < rows.length ? el('div', { className: 'progress' }, el('div', { className: 'bar' }, el('span', { style: `width:${Math.round((100 * done) / rows.length)}%` })),
        el('div', { className: 'notes', textContent: `Reading ${done} of ${rows.length}…` })) : null,
      chips);

    const list = el('div', { className: 'list', tabIndex: 0, ariaLabel: 'Jobs' });
    list.append(el('div', { className: 'list-head' }, el('span'), el('span'), el('span', { textContent: 'Job' }), el('span', { textContent: 'Company' }), el('span', { textContent: 'Hint' }), el('span', { textContent: 'Picks', style: 'text-align:right' })));
    const visible = shown();
    if (!visible.length) list.append(el('div', { className: 'empty', textContent: 'No jobs here.' }));
    visible.forEach((row) => list.append(renderRow(row)));
    list.addEventListener('keydown', (event) => {
      if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
      event.preventDefault();
      const at = visible.findIndex((r) => r.id === selectedId);
      const next = visible[Math.min(visible.length - 1, Math.max(0, at + (event.key === 'ArrowDown' ? 1 : -1)))];
      if (next) select(next.id);
    });

    const picked = rows.filter((r) => r.include && READY(r));
    const bottom = el('footer', { className: 'bottom' },
      el('span', { className: 'count', textContent: `${picked.length} job(s) · ${picked.reduce((n, r) => n + r.ticked.length, 0)} candidate pick(s)` }),
      el('button', { type: 'button', className: 'save', textContent: current.saving ? 'Saving…' : 'Save all', disabled: current.saving || !picked.length, onclick: () => act({ type: 'QTS_BULK_ADD_SAVE' }) }),
      el('button', { type: 'button', className: 'cancel', textContent: 'Clear', disabled: current.saving, onclick: () => { if (confirm('Clear the whole list? Saved jobs stay saved.')) act({ type: 'QTS_BULK_ADD_CLEAR' }); } }));

    const scroll = [app.querySelector('.list')?.scrollTop || 0, app.querySelector('.detail')?.scrollTop || 0];
    const sameJob = app.querySelector('.detail')?.dataset.rowId === selectedId;
    const detail = renderDetail(rows.find((r) => r.id === selectedId));
    app.replaceChildren(top, errorBox, el('div', { className: 'main' }, list, detail), bottom);
    list.scrollTop = scroll[0];
    if (sameJob) detail.scrollTop = scroll[1];
  }

  function renderPaste(errorBox) {
    const area = el('textarea', { placeholder: 'Paste job links here, one per line (up to 50)…', ariaLabel: 'Job links' });
    const start = el('button', { type: 'button', className: 'save', textContent: 'Read jobs' });
    start.addEventListener('click', async () => {
      start.disabled = true;
      const response = await act({ type: 'QTS_BULK_ADD_START', text: area.value });
      if (!response?.ok) start.disabled = false;
    });
    app.replaceChildren(errorBox, el('div', { className: 'paste' }, el('div', { className: 'paste-card' },
      el('h1', { textContent: 'Bulk add' }),
      el('p', { textContent: 'Each job is read (in a hidden tab when a site needs one), gets its category hint, and its best candidates are ticked. LinkedIn links are left for you. Nothing is saved until you press Save all.' }),
      area, el('div', {}, start))));
    area.focus();
  }

  function select(id) {
    selectedId = id; lastJson = ''; pending = false;
    refresh().then(() => app.querySelector('.row.selected')?.scrollIntoView({ block: 'nearest' }));
  }

  function renderRow(row) {
    const job = row.job || {};
    const [markText, markClass] = MARK[row.status] || ['·', 'skip'];
    const first = READY(row)
      ? el('input', { type: 'checkbox', checked: row.include, disabled: current.saving || !row.ticked.length, title: 'Save this job', ariaLabel: 'Save this job' })
      : el('span');
    if (READY(row)) {
      first.addEventListener('click', (event) => event.stopPropagation());
      first.addEventListener('change', () => act({ type: 'QTS_BULK_ADD_UPDATE', rowId: row.id, include: first.checked }));
    }
    const subText = BUSY_TEXT[row.status] || (job.needsCheck && READY(row) ? 'Check the title and company' : row.message || job.location || '');
    const node = el('div', { className: `row${row.id === selectedId ? ' selected' : ''}`, role: 'button', tabIndex: -1, onclick: () => select(row.id) },
      first,
      el('span', { className: `mark ${markClass}`, textContent: markText }),
      el('div', { className: 'cell' },
        el('div', { className: 'title', textContent: job.title || row.url, title: job.title || row.url }),
        subText ? el('div', { className: `sub${(job.needsCheck && READY(row)) || NEEDS(row) || row.status === 'save_failed' ? ' warn' : ''}`, textContent: subText, title: subText }) : null),
      el('div', { className: 'company', textContent: job.company || '', title: job.company || '' }),
      el('div', { className: 'hint-cell', textContent: row.hint?.category || (READY(row) ? 'No hint' : ''), title: row.hint ? [row.hint.category, row.hint.subarea].filter(Boolean).join(' · ') : '' }),
      el('div', { className: 'picks', textContent: READY(row) || row.status === 'saved' ? String(row.ticked.length) : '' }));
    return node;
  }

  function renderDetail(row) {
    const box = el('section', { className: 'detail', ariaLabel: 'Job' });
    if (!row) { box.append(el('p', { className: 'notes', textContent: 'Choose a job on the left.' })); return box; }
    box.dataset.rowId = row.id;
    const job = row.job || {};
    const editable = READY(row) && !current.saving;
    box.append(el('h2', { textContent: job.title || 'Job' }),
      el('a', { className: 'link', href: row.url, target: '_blank', rel: 'noopener', textContent: `${row.url} ↗` }));

    if (BUSY.includes(row.status)) { box.append(el('p', { className: 'msg', textContent: BUSY_TEXT[row.status] })); return box; }
    if (NEEDS(row)) {
      box.append(el('p', { className: 'msg', textContent: row.message || 'This job could not be read.' }),
        el('div', { className: 'row-actions' },
          el('button', { type: 'button', className: 'btn', textContent: 'Open in tab', onclick: () => act({ type: 'QTS_BULK_ADD_OPEN', rowId: row.id }) }),
          el('button', { type: 'button', className: 'btn', textContent: 'Retry', onclick: () => act({ type: 'QTS_BULK_ADD_RETRY', rowId: row.id }) }),
          el('button', { type: 'button', className: 'btn', textContent: 'Remove', disabled: current.saving, onclick: () => act({ type: 'QTS_BULK_ADD_REMOVE', rowId: row.id }) })));
      return box;
    }

    const title = el('input', { type: 'text', value: job.title || '', disabled: !editable, ariaLabel: 'Job title', placeholder: 'Job title' });
    const company = el('input', { type: 'text', value: job.company || '', disabled: !editable, ariaLabel: 'Company', placeholder: 'Company' });
    title.addEventListener('change', () => act({ type: 'QTS_BULK_ADD_UPDATE', rowId: row.id, title: title.value }));
    company.addEventListener('change', () => act({ type: 'QTS_BULK_ADD_UPDATE', rowId: row.id, company: company.value }));
    box.append(el('div', { className: 'fields' }, el('label', { textContent: 'Title', htmlFor: 'job-title' }), Object.assign(title, { id: 'job-title' }),
      el('label', { textContent: 'Company', htmlFor: 'job-company' }), Object.assign(company, { id: 'job-company' })));
    const facts = [job.location, job.workplaceType, job.employmentType].filter(Boolean).join(' · ');
    if (facts) box.append(el('p', { className: 'facts', textContent: facts }));
    if (job.needsCheck && READY(row)) box.append(el('p', { className: 'msg', textContent: 'Check the title and company: QTS is not sure of them. Fix them above, then save.' }));
    if (row.message) box.append(el('p', { className: `msg${row.status === 'saved' ? ' good' : ''}`, textContent: row.message }));
    box.append(row.hint?.category
      ? el('div', { className: 'category-hint' }, 'Hint: ', el('strong', { textContent: row.hint.category }), row.hint.subarea ? ` · ${row.hint.subarea}` : '', row.hint.second ? ` · also ${row.hint.second}` : '')
      : el('p', { className: 'notes', textContent: 'No hint (category unclear): tick candidates yourself.' }));

    // Every candidate, Best fit first, then by category, like the Get JD review.
    const best = row.profiles.filter((p) => p.hintRank && (p.hintRank <= 3 || p.hintTicked)).sort((a, b) => a.hintRank - b.hintRank);
    if (best.length) box.append(el('div', { className: 'section', textContent: 'Best fit' }), el('div', { className: 'people' }, ...best.map((p) => person(row, p, true))));
    const bestIds = new Set(best.map((p) => p.id));
    const groups = new Map();
    for (const p of row.profiles.filter((x) => !bestIds.has(x.id))) { if (!groups.has(p.categoryName)) groups.set(p.categoryName, []); groups.get(p.categoryName).push(p); }
    for (const [name, people] of [...groups].sort((a, b) => a[0].localeCompare(b[0]))) {
      box.append(el('div', { className: 'section', textContent: name }), el('div', { className: 'people' }, ...people.map((p) => person(row, p, false))));
    }

    box.append(el('div', { className: 'section', textContent: `Job description${job.descriptionLength ? ` · ${job.descriptionLength.toLocaleString()} characters` : ''}` }));
    const jd = el('div', { className: 'jd', textContent: fullText.get(row.id) ?? `${job.description || ''}${job.descriptionLength > 600 ? '…' : ''}` });
    box.append(jd);
    if (!fullText.has(row.id) && job.descriptionLength > 600) {
      send({ type: 'QTS_BULK_ADD_ROW', rowId: row.id }).then((r) => { if (r?.ok) { fullText.set(row.id, r.description); if (jd.isConnected) jd.textContent = r.description; } });
    }
    if (READY(row)) {
      box.append(el('div', { className: 'row-actions' },
        el('button', { type: 'button', className: 'btn', textContent: 'Remove from the list', disabled: current.saving, onclick: () => act({ type: 'QTS_BULK_ADD_REMOVE', rowId: row.id }) })));
    }
    return box;
  }

  // One candidate: box, ① badge, name with its coloured label, category (or "Already has this job") under it.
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

  init();
})();
