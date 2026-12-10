// The extension's Easy Apply and djinni page (2026-12-10, the Manager): the site's /easy-apply list, filters and
// buttons, in the QTS panel's dark look, read with the extension's own sign-in (QTS_CUSTOM hand_list), so it
// opens in any Chrome where the extension is signed in, with no site sign-in. Opened by the panel's ⤢.
(() => {
  const SOURCES = [['all', 'All'], ['linkedin', 'LinkedIn'], ['djinni', 'djinni']];
  const STATES = [['ready', 'Ready', 'circleCheck', 'c-ready'], ['making', 'Making', 'dotDashed', 'c-making'], ['failed', 'Failed', 'circleX', 'c-failed']];
  const ORDER = { ready: 0, making: 1, waiting: 2, failed: 3 };
  const ICONS = {
    layers: ['M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z', 'm22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65', 'm22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65'],
    circleCheck: ['@12,12,10', 'm9 12 2 2 4-4'],
    dotDashed: ['M10.1 2.18a9.93 9.93 0 0 1 3.8 0', 'M17.6 3.71a9.95 9.95 0 0 1 2.69 2.7', 'M21.82 10.1a9.93 9.93 0 0 1 0 3.8', 'M20.29 17.6a9.95 9.95 0 0 1-2.7 2.69', 'M13.9 21.82a9.94 9.94 0 0 1-3.8 0', 'M6.4 20.29a9.95 9.95 0 0 1-2.69-2.7', 'M2.18 13.9a9.93 9.93 0 0 1 0-3.8', 'M3.71 6.4a9.95 9.95 0 0 1 2.7-2.69', '@12,12,1'],
    circleX: ['@12,12,10', 'm15 9-6 6', 'm9 9 6 6'],
    eye: ['M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0', '@12,12,3'],
    copy: ['M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z', 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2'],
    mail: ['M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z', 'm22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7'],
    check: ['M20 6 9 17l-5-5'],
    undo: ['M9 14 4 9l5-5', 'M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11'],
    inbox: ['M22 12h-6l-2 3h-4l-2-3H2', 'M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z'],
    alert: ['@12,12,10', 'M12 8v4', 'M12 16h.01'],
  };
  const NS = 'http://www.w3.org/2000/svg';
  const icon = (name, cls = '') => {
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    if (cls) svg.setAttribute('class', cls);
    for (const d of ICONS[name]) {
      if (d.startsWith('@')) {
        const [cx, cy, r] = d.slice(1).split(',');
        const c = document.createElementNS(NS, 'circle');
        c.setAttribute('cx', cx); c.setAttribute('cy', cy); c.setAttribute('r', r);
        svg.append(c);
      } else {
        const p = document.createElementNS(NS, 'path');
        p.setAttribute('d', d);
        svg.append(p);
      }
    }
    return svg;
  };
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const btn = (cls, title, ...children) => {
    const node = el('button', cls);
    node.type = 'button';
    if (title) node.title = title;
    node.append(...children);
    return node;
  };
  const $ = (id) => document.getElementById(id);

  const params = new URLSearchParams(location.search);
  const view = { rows: [], loaded: false, error: '', candidate: params.get('candidate') || '', source: 'all', state: '', search: '', armed: '', busy: new Set(), errors: new Map() };

  let toastTimer;
  function toast(text) {
    let node = document.querySelector('.toast');
    if (!node) { node = el('div', 'toast'); document.body.append(node); }
    node.textContent = text;
    node.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.remove('show'), 1800);
  }
  async function copy(text, said) {
    try { await navigator.clipboard.writeText(text); toast(`Copied: ${said}`); return true; } catch { toast('Could not copy. Try again.'); return false; }
  }
  const ask = (message) => chrome.runtime.sendMessage(message).catch((error) => ({ ok: false, error: error?.message || 'The QTS extension did not answer.' }));

  let lastLoad = 0;
  async function load() {
    lastLoad = Date.now();
    $('refresh').classList.add('spin');
    const reply = await ask({ type: 'QTS_CUSTOM', op: 'hand_list' });
    $('refresh').classList.remove('spin');
    view.loaded = true;
    if (reply?.ok) { view.rows = reply.jobs || []; view.error = ''; } else if (reply?.signedOut) {
      view.error = 'Sign in to QTS in the extension (the QTS panel on any page), then click Refresh.';
    } else if (/unknown custom action/i.test(reply?.error || '')) {
      view.error = 'The QTS server does not have this list yet: it comes with the next QTS update.';
    } else view.error = reply?.error || 'The list could not be read. Click Refresh.';
    render();
  }

  const inState = (job, state) => !state || (state === 'making' ? job.state === 'making' || job.state === 'waiting' : job.state === state);
  const initials = (name) => String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0].toUpperCase()).join('');

  function render() {
    const rows = view.rows;
    const candidates = [...new Map(rows.map((job) => [job.candidateId, job.candidate])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
    if (view.candidate && view.loaded && !view.error && !candidates.some(([id]) => id === view.candidate)) view.candidate = '';
    const select = $('candidate');
    const all = el('option', '', 'All candidates');
    all.value = '';
    select.replaceChildren(all);
    for (const [id, name] of candidates) { const option = el('option', '', name); option.value = id; select.append(option); }
    select.value = view.candidate;

    const forCandidate = rows.filter((job) => !view.candidate || job.candidateId === view.candidate);
    const forSource = forCandidate.filter((job) => view.source === 'all' || job.source === view.source);
    const words = view.search.trim().toLowerCase();
    const shown = forSource.filter((job) => inState(job, view.state))
      .filter((job) => !words || [job.title, job.company, job.candidate].some((text) => String(text || '').toLowerCase().includes(words)))
      .sort((a, b) => a.candidate.localeCompare(b.candidate) || ORDER[a.state] - ORDER[b.state] || String(b.createdAt).localeCompare(String(a.createdAt)));

    const ready = rows.filter((job) => job.state === 'ready').length;
    $('summary').textContent = !view.loaded ? 'Loading…' : view.error ? 'Not loaded' : `${rows.length} job${rows.length === 1 ? '' : 's'} · ${ready} ready to apply · ${candidates.length} candidate${candidates.length === 1 ? '' : 's'}`;

    const sources = $('sources');
    sources.replaceChildren();
    for (const [key, label] of SOURCES) {
      const count = key === 'all' ? forCandidate.length : forCandidate.filter((job) => job.source === key).length;
      const on = view.source === key;
      const b = btn(`seg${on ? ' on' : ''}`, '', key === 'all' ? icon('layers') : el('span', `src ${key === 'djinni' ? 'dj' : 'in'}`, key === 'djinni' ? 'dj' : 'in'), document.createTextNode(label), el('span', 'n', String(count)));
      b.setAttribute('aria-pressed', String(on));
      b.addEventListener('click', () => { view.source = key; render(); });
      sources.append(b);
    }
    const states = $('states');
    states.replaceChildren();
    for (const [key, label, iconName, color] of STATES) {
      const count = forSource.filter((job) => inState(job, key)).length;
      const on = view.state === key;
      const b = btn(`state${on ? ' on' : ''}${count ? '' : ' none'}`, on ? 'Show every résumé state' : `Only ${label.toLowerCase()} résumés`, icon(iconName, color), document.createTextNode(label), el('span', 'n', String(count)));
      b.setAttribute('aria-pressed', String(on));
      b.addEventListener('click', () => { view.state = on ? '' : key; render(); });
      states.append(b);
    }

    const list = $('list');
    list.replaceChildren();
    if (!view.loaded) {
      const cards = el('div', 'cards');
      for (let i = 0; i < 4; i += 1) cards.append(el('div', 'skeleton'));
      list.append(cards);
      return;
    }
    if (view.error || !shown.length) {
      const box = el('div', `state-box${view.error ? ' bad' : ''}`);
      box.append(icon(view.error ? 'alert' : 'inbox'),
        el('strong', '', view.error ? 'The list could not be shown' : rows.length ? 'No job matches these filters' : 'No Easy Apply or djinni job waiting'),
        el('p', '', view.error || (rows.length ? 'Change the filters or the search above.' : 'Jobs appear here once Get JD or Custom saves them.')));
      list.append(box);
      return;
    }
    const groups = new Map();
    for (const job of shown) {
      if (!groups.has(job.candidateId)) groups.set(job.candidateId, []);
      groups.get(job.candidateId).push(job);
    }
    for (const jobs of groups.values()) {
      const section = el('section', 'group');
      const head = el('div', 'group-head');
      const meta = el('span', 'group-meta');
      const readyHere = jobs.filter((job) => job.state === 'ready').length;
      meta.append(document.createTextNode(`${jobs.length} job${jobs.length === 1 ? '' : 's'} · `), el(readyHere ? 'b' : 'span', '', `${readyHere} ready`));
      head.append(el('span', 'avatar', initials(jobs[0].candidate)), el('span', 'group-name', jobs[0].candidate), meta);
      const cards = el('div', 'cards');
      for (const job of jobs) cards.append(jobCard(job));
      section.append(head, cards);
      list.append(section);
    }
  }

  function jobCard(job) {
    const card = el('article', `job ${job.state}`);
    // The job: its title (opens the job), source tag, then company and note.
    const info = el('div', 'info');
    const line = el('div', 'title-line');
    if (job.url) {
      const a = el('a', 'title', job.title);
      a.href = job.url; a.target = '_blank'; a.rel = 'noreferrer'; a.title = `${job.title}\n${job.url}`;
      line.append(a);
    } else line.append(el('span', 'title', job.title));
    line.append(el('span', `src ${job.source === 'djinni' ? 'dj' : 'in'}`, job.source === 'djinni' ? 'dj' : 'in'));
    const sub = el('div', 'sub', job.company || '');
    sub.title = [job.company, job.note].filter(Boolean).join(' · ');
    if (job.pasted) sub.append(el('span', 'tag', 'pasted'));
    if (job.note) sub.append(el('span', 'tag', job.note));
    info.append(line, sub);

    const look = {
      ready: ['circleCheck', 'Ready'], making: ['dotDashed', `Making in ${job.makingIn}`],
      waiting: ['dotDashed', 'Waiting for résumé'], failed: ['circleX', 'Failed'],
    }[job.state] || ['dotDashed', job.state];
    const pill = el('span', `pill ${job.state}`);
    if (job.error) pill.title = job.error;
    pill.append(icon(look[0]), el('span', '', look[1]));

    // Actions: résumé open / copy path, Letter, Submitted, Give back (asks once more).
    const actions = el('div', 'actions');
    const busy = view.busy.has(job.id);
    if (job.state === 'ready' && job.resumeFolder) {
      const path = job.resumeFolderPath || `Downloads\\${String(job.resumeFolder).replace(/\//g, '\\').replace(/\\+$/, '')}`;
      const open = btn('icon', 'Open résumé', icon('eye'));
      open.addEventListener('click', async () => {
        const reply = await ask({ type: 'QTS_OPEN_RESUME_PDF', folder: job.resumeFolder });
        if (!reply?.ok) toast(reply?.error || 'The résumé could not be opened.');
      });
      const copyPath = btn('icon', `Copy path: ${path}`, icon('copy'));
      copyPath.addEventListener('click', () => copy(path, 'the folder path'));
      const bar = el('span', 'icons');
      bar.append(open, copyPath);
      actions.append(bar);
    }
    if (job.coverLetter) {
      const letter = btn('btn', 'Copy the cover letter', icon('mail'), document.createTextNode('Letter'));
      letter.addEventListener('click', async () => {
        if (!(await copy(job.coverLetter, 'cover letter'))) return;
        letter.classList.add('ok');
        letter.replaceChildren(icon('check'), document.createTextNode('Copied'));
        setTimeout(() => { letter.classList.remove('ok'); letter.replaceChildren(icon('mail'), document.createTextNode('Letter')); }, 1500);
      });
      actions.append(letter);
    }
    if (job.state === 'ready') {
      const submit = btn('btn submit', 'I applied: save the bid and take the job off this list', icon('check'), document.createTextNode('Submitted'));
      submit.disabled = busy;
      submit.addEventListener('click', () => act(job, 'submitted'));
      actions.append(submit);
    }
    const sure = view.armed === job.id;
    const back = btn(`btn back${sure ? ' sure' : ''}`, job.state === 'making' ? 'Its résumé is being made right now' : 'Remove this job and its résumé PDFs', icon('undo'), document.createTextNode(sure ? 'Sure?' : 'Give back'));
    back.disabled = busy || job.state === 'making';
    back.addEventListener('click', () => {
      if (!sure) {
        view.armed = job.id;
        render();
        setTimeout(() => { if (view.armed === job.id) { view.armed = ''; render(); } }, 4000);
        return;
      }
      view.armed = '';
      act(job, 'remove');
    });
    actions.append(back);
    card.append(info, pill, actions);
    if (view.errors.get(job.id)) card.append(el('p', 'err', view.errors.get(job.id)));
    return card;
  }

  async function act(job, op) {
    view.busy.add(job.id);
    view.errors.delete(job.id);
    render();
    const reply = await ask({ type: 'QTS_CUSTOM', op, jobId: job.id });
    view.busy.delete(job.id);
    if (!reply?.ok) {
      view.errors.set(job.id, reply?.error || (op === 'submitted' ? 'Could not save the bid. Try again.' : 'Could not give the job back. Try again.'));
      render();
      return;
    }
    toast(reply.notice || (op === 'submitted' ? 'Bid saved' : 'Job given back'));
    await load();
  }

  $('candidate').addEventListener('change', (event) => {
    view.candidate = event.target.value;
    // Kept in the address, so a reload opens the same candidate.
    const url = new URL(location.href);
    if (view.candidate) url.searchParams.set('candidate', view.candidate); else url.searchParams.delete('candidate');
    history.replaceState(null, '', url);
    render();
  });
  $('search').addEventListener('input', (event) => { view.search = event.target.value; render(); });
  $('refresh').addEventListener('click', () => load());

  // A résumé being made: the list is read again every 20 s, only while this page is in view.
  setInterval(() => {
    if (document.visibilityState === 'visible' && view.rows.some((job) => job.state === 'making' || job.state === 'waiting')) load();
  }, 20000);
  // Back on this tab after a while (applying elsewhere): read once more, at most once a minute.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && view.loaded && Date.now() - lastLoad > 60000) load();
  });

  render();
  load();
})();
