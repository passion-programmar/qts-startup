(function bootstrapPageLauncher() {
// Manifest injection and active-tab restoration can race on a newly opened document.
if (globalThis.__qtsPageLauncherNavigationListener && hasValidExtensionContext()) return;

function hasValidExtensionContext() {
  try {
    return Boolean(chrome?.runtime?.id);
  } catch {
    return false;
  }
}

function transientExtensionMessageError(error) {
  return /extension context invalidated|could not establish connection|receiving end does not exist|message channel closed before a response was received/i
    .test(String(error?.message || error));
}

async function sendLauncherRuntimeMessage(message) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (!hasValidExtensionContext()) return null;
    try {
      return await chrome.runtime.sendMessage(message);
    } catch (error) {
      if (transientExtensionMessageError(error) && attempt === 0 && hasValidExtensionContext()) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        continue;
      }
      if (transientExtensionMessageError(error)) return null;
      throw error;
    }
  }
  return null;
}

async function initializeQtsPageLauncher() {
  if (!hasValidExtensionContext()) {
    document.querySelectorAll('[data-qts-page-launcher]').forEach((node) => node.remove());
    globalThis.__qtsPageLauncher = { excluded: true };
    return;
  }
  if (globalThis.__qtsPageLauncher) return;
  const revision = globalThis.__qtsLauncherActivityRevision || 0;
  const ownership = await sendLauncherRuntimeMessage({ type: 'QTS_GET_LAUNCHER_STATE' });
  if (revision !== (globalThis.__qtsLauncherActivityRevision || 0) && globalThis.__qtsLauncherActive === false) return;
  if (!ownership?.active || document.visibilityState === 'hidden') return;
  globalThis.__qtsLauncherActive = true;
  const pageAccess = await sendLauncherRuntimeMessage({ type: 'CHECK_EXTENSION_PAGE_ALLOWED', localOnly: true });
  if (!pageAccess?.ok || pageAccess.excluded) {
    globalThis.__qtsPageLauncher = { excluded: true };
    return;
  }

  // A launcher left by this extension before it was reloaded can no longer reach it.
  document.querySelectorAll('[data-qts-page-launcher]').forEach((node) => node.remove());
  const host = document.createElement('div');
  let active = true;
  let activationTimer = null;
  host.setAttribute('data-qts-page-launcher', '');
  host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483646;pointer-events:none;';
  const root = host.attachShadow({ mode: 'closed' });

  // While the actions panel is open the page moves left, so the panel never covers it (the Apply
  // and Get JD panels, which dock in the same place, take precedence).
  const MENU_WIDTH = 'min(384px, 48vw)';
  document.querySelectorAll('[data-qts-menu-dock]').forEach((node) => node.remove());
  const dock = document.createElement('style');
  dock.setAttribute('data-qts-menu-dock', '');
  dock.textContent = `
    html[data-qts-menu-docked="true"]:not([data-qts-apply-docked="true"]):not([data-qts-get-jd-docked="true"]) body { box-sizing: border-box !important; padding-right: ${MENU_WIDTH} !important; }
    html body { transition: padding-right .28s cubic-bezier(.2,.8,.2,1); }
  `;
  (document.head || document.documentElement).appendChild(dock);

  const style = document.createElement('style');
  style.textContent = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    /* Closed, the actions wait as a tab on the right edge, like the Apply panel when hidden. */
    .launcher { position: fixed; top: 50%; right: 0; font-family: Inter, ui-sans-serif, system-ui, sans-serif; pointer-events: auto; transform: translateY(-50%); transition: right .28s cubic-bezier(.2,.8,.2,1); }
    /* Signed out, the launcher is hidden; the toolbar icon opens the Sign In card instead. */
    .launcher:not(.signed-in) { display: none; }
    /* Open, the docked panel takes its place. */
    .launcher.open { display: none; }
    /* Q · T · S stacked in the header's Quality + Time + Speed colours, on a slim edge. */
    .main { position: relative; display: flex; flex-direction: column; align-items: center; gap: 3px; width: 34px; padding: 10px 0 8px; border: 1px solid rgb(148 163 184 / .18); border-right: 0; border-radius: 14px 0 0 14px; background: linear-gradient(180deg, #131c31, #0a0f1c); box-shadow: -8px 0 24px rgb(2 6 23 / .45), inset 1px 0 0 rgb(255 255 255 / .05); font: 800 12px/1 Inter, ui-sans-serif, system-ui, sans-serif; cursor: pointer; transition: transform .2s cubic-bezier(.2,.8,.2,1), background .2s ease; }
    .main::before { content: ""; position: absolute; top: 12px; bottom: 12px; left: -1px; width: 2px; border-radius: 2px; background: linear-gradient(180deg, #fcd34d, #e2e8f0 50%, #60a5fa); }
    .letter { display: grid; place-items: center; width: 22px; height: 22px; border-radius: 7px; }
    .letter.q { background: rgb(252 211 77 / .12); color: #fcd34d; }
    .letter.t { background: rgb(226 232 240 / .08); color: #e2e8f0; }
    .letter.s { background: rgb(96 165 250 / .14); color: #60a5fa; }
    .chev { margin-top: 2px; color: #66758c; font-size: 13px; transition: color .2s ease, transform .2s ease; }
    .main:hover .chev { color: #e2e8f0; transform: translateX(-2px); }
    .main:hover { transform: translateX(-4px); background: linear-gradient(180deg, #18233b, #0d1526); }
    .launcher.activated .main { animation: qts-pop .5s ease; }
    @keyframes qts-pop { 50% { transform: translateX(-6px); } }
    .main:focus-visible, .action:focus-visible, .close:focus-visible, .hide:focus-visible { outline: 3px solid #a78bfa; outline-offset: 3px; }
    /* One dot, the most urgent state: needs you (orange) > failed (red) > running (green). */
    .status-dot { position: absolute; top: -5px; left: -5px; z-index: 2; display: none; width: 12px; height: 12px; border: 2px solid #0a0f1c; border-radius: 50%; pointer-events: none; }
    .launcher.running .status-dot { display: block; background: #10b981; }
    .launcher.failed .status-dot { display: block; background: #ef4444; }
    .launcher.needs .status-dot { display: block; background: #f97316; }
    /* The actions, docked on the right like the Apply panel: the page moves left instead of being covered. */
    .menu { position: fixed; inset: 0 0 0 auto; display: flex; flex-direction: column; width: ${MENU_WIDTH}; height: 100vh; height: 100dvh; border-left: 1px solid #243047; overflow: hidden; background: #0a0f1c; color: #e2e8f0; color-scheme: dark; box-shadow: -12px 0 32px rgb(0 0 0 / 35%); font: 13px/1.5 Inter, ui-sans-serif, system-ui, sans-serif; pointer-events: auto; }
    .menu[hidden] { display: none; }
    .config-error { margin: 10px 14px 0; padding: 9px 11px; border: 1px solid #ef444466; border-radius: 10px; background: #450a0a99; color: #fecaca; font: 600 12px/1.4 Inter, ui-sans-serif, system-ui, sans-serif; overflow-wrap: anywhere; }
    .config-error[hidden] { display: none; }
    .brand { display: grid; flex: 0 0 64px; grid-template-columns: 42px 1fr auto; align-items: center; gap: 10px; padding: 8px 14px; border-bottom: 1px solid #243047; background: #0d1526; }
    .brand-logo { width: 42px; height: 42px; border: 1px solid #243047; border-radius: 9px; object-fit: contain; background: #070b13; }
    .brand-center { display: flex; min-width: 0; flex-direction: column; align-items: center; gap: 4px; }
    .pills { display: flex; align-items: center; gap: 3px; }
    .pill { padding: 4px 7px; border: 1px solid #34425a; border-radius: 999px; background: #111a2e; font-size: 10px; font-weight: 700; line-height: 1; white-space: nowrap; }
    .pill.q { color: #fcd34d; } .pill.t { color: #e2e8f0; } .pill.s { color: #60a5fa; }
    .plus { color: #66758c; font-size: 9px; }
    .subline { color: #66758c; font-size: 7px; font-weight: 700; letter-spacing: .14em; text-transform: uppercase; white-space: nowrap; }
    .hide { width: 30px; height: 30px; border: 1px solid #34425a; border-radius: 9px; background: #111a2e; color: #cbd5e1; font-size: 15px; cursor: pointer; }
    .hide:hover { background: #1a2438; }
    /* Today: one strip of three counts, each with its colour dot and a readable label. */
    .stats { display: grid; grid-template-columns: repeat(3, 1fr); margin-bottom: 4px; border: 1px solid #1f2a40; border-radius: 14px; overflow: hidden; background: linear-gradient(180deg, #111a2d, #0e1627); }
    .stat { display: flex; flex-direction: column; gap: 7px; min-width: 0; padding: 11px 12px 12px; }
    .stat + .stat { border-left: 1px solid #1f2a40; }
    .stat-label { display: flex; align-items: center; gap: 6px; overflow: hidden; color: #8b9ab3; font: 650 11px/1 Inter, ui-sans-serif, system-ui, sans-serif; text-overflow: ellipsis; white-space: nowrap; }
    .stat-label::before { content: ""; flex: none; width: 7px; height: 7px; border-radius: 50%; }
    .stat-value { color: #f8fafc; font: 750 22px/1 Inter, ui-sans-serif, system-ui, sans-serif; font-variant-numeric: tabular-nums; letter-spacing: -.02em; }
    /* Loading: a soft shimmer where a number will be; the number fades in when it arrives. */
    @keyframes qts-shimmer { from { background-position: 100% 0; } to { background-position: -100% 0; } }
    @keyframes qts-fade-in { from { opacity: 0; } to { opacity: 1; } }
    .is-loading { display: inline-block; color: transparent !important; border-radius: 6px; background: linear-gradient(90deg, #1a2438 25%, #2a3752 50%, #1a2438 75%); background-size: 200% 100%; animation: qts-shimmer 1.2s ease-in-out 25; /* at most ~30 s: loading ends sooner, and the panel has no endless animations */ }
    .stat-value.is-loading { width: 34px; height: 22px; }
    .ready.is-loading { width: 54px; height: 12px; vertical-align: -1px; }
    .stat-value.fresh, .ready.fresh { animation: qts-fade-in .25s ease-out; }
    .stats.failed { cursor: pointer; }
    .stats.failed .stat-value { color: #fbbf24; font-size: 17px; }
    .stats.failed:hover { border-color: #fbbf24; }
    .stat.urls .stat-label::before { background: #fcd34d; }
    .stat.jobs .stat-label::before { background: #e2e8f0; }
    .stat.applied .stat-label::before { background: #60a5fa; }
    .menu-list { display: flex; flex: 1 1 auto; flex-direction: column; gap: 8px; min-height: 0; overflow: auto; padding: 14px 14px 18px; scrollbar-color: #34425a transparent; scrollbar-width: thin; }
    .menu-list > * { flex-shrink: 0; }
    .label-top { display: flex; align-items: center; gap: 8px; margin-top: 10px; color: #7d8ba3; font-size: 10.5px; font-weight: 750; letter-spacing: .09em; text-transform: uppercase; }
    .label-top::after { content: ""; flex: 1; height: 1px; background: #1a2438; }
    .label-top:first-child { margin-top: 0; }
    .label-top[hidden], .label-top[hidden] + .tools-grid { display: none; }
    /* Signed in: who is signed in on the left, a small Sign Out on the right. */
    .menu-foot { display: flex; flex: 0 0 auto; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 14px; border-top: 1px solid #1f2a40; background: #0d1526; }
    .who { display: flex; min-width: 0; align-items: center; gap: 9px; }
    .who[hidden] { display: none; }
    .who-avatar { display: grid; flex: none; place-items: center; width: 30px; height: 30px; border-radius: 50%; background: linear-gradient(135deg, #6d5bd0, #3b82f6); color: #fff; font: 750 11px/1 Inter, ui-sans-serif, system-ui, sans-serif; }
    .who-text { display: flex; min-width: 0; flex-direction: column; gap: 2px; }
    .who-name { overflow: hidden; color: #e2e8f0; font: 650 12.5px/1.2 Inter, ui-sans-serif, system-ui, sans-serif; text-overflow: ellipsis; white-space: nowrap; }
    .who-role { color: #7d8ba3; font: 500 11px/1.2 Inter, ui-sans-serif, system-ui, sans-serif; text-transform: capitalize; }
    .menu-foot .action { width: auto; min-height: 34px; flex: none; grid-template-columns: 16px auto; column-gap: 7px; margin-left: auto; padding: 6px 12px; border-color: #2c3a55; border-radius: 10px; background: transparent; color: #fda4af; font-size: 12px; }
    .menu-foot .action:hover:not(:disabled) { border-color: rgb(244 63 94 / .5); background: rgb(244 63 94 / .08); }
    .menu-foot .action-icon { width: 16px; height: 16px; background: none; }
    .menu-foot .action-icon svg { width: 16px; height: 16px; }
    /* A mode or tool: icon, name, its status chip, then what a click does (Start, Stop, the switch). */
    .action { --tint: rgb(99 102 241 / .16); --ink: #a5b4fc; display: grid; grid-template-columns: 36px minmax(0, 1fr) auto auto; align-items: center; column-gap: 11px; row-gap: 3px; width: 100%; min-height: 56px; padding: 10px 12px; border: 1px solid #1f2a40; border-radius: 14px; background: #111a2d; color: #e6ebf5; font: 650 13.5px/1.2 Inter, ui-sans-serif, system-ui, sans-serif; text-align: left; cursor: pointer; transition: background .15s ease, border-color .15s ease; }
    .action[hidden] { display: none; }
    .action:hover:not(:disabled) { border-color: #2c3a55; background: #16213a; }
    .action:disabled { opacity: .6; cursor: progress; }
    .action-icon { display: grid; place-items: center; width: 36px; height: 36px; border-radius: 11px; background: var(--tint); color: var(--ink); }
    .action-icon svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
    .action-tag { grid-column: 3; grid-row: 1; padding: 3px 8px; border: 1px solid #34425a; border-radius: 999px; color: #94a3b8; font-size: 10.5px; font-weight: 700; white-space: nowrap; }
    .action-tag:empty { display: none; }
    .action-tag.on { border-color: rgb(16 185 129 / .45); background: rgb(16 185 129 / .1); color: #6ee7b7; }
    .action-tag.needs { border-color: rgb(249 115 22 / .5); background: rgb(249 115 22 / .1); color: #fdba74; }
    .action-tag.failed { border-color: rgb(239 68 68 / .5); background: rgb(239 68 68 / .1); color: #fca5a5; }
    /* What a click does, so the card never has to put "Cancel" in its name. */
    .work-mode::after { grid-column: 4; grid-row: 1; padding: 6px 11px; border-radius: 8px; background: var(--tint); color: var(--ink); font: 700 11px/1 Inter, ui-sans-serif, system-ui, sans-serif; white-space: nowrap; content: "Start"; }
    .work-mode.running::after { content: "Stop"; background: rgb(244 63 94 / .14); color: #fda4af; }
    .work-mode.busy::after { content: none; }
    /* Get JD is a switch: on while it checks each job page. */
    .work-mode.get-jd::after { content: ""; width: 34px; height: 20px; padding: 0; border-radius: 999px; background: radial-gradient(circle at 10px 50%, #cbd5e1 6px, transparent 6.5px), #2c3a55; }
    .work-mode.get-jd.running::after { background: radial-gradient(circle at 24px 50%, #fff 6px, transparent 6.5px), #10b981; }
    .action.get-jd .action-tag.on { display: none; }
    /* What the mode is doing now, under its name; it stays until the next change. */
    .action-detail { grid-column: 2 / -1; color: #8b9ab3; font: 500 11.5px/1.4 Inter, ui-sans-serif, system-ui, sans-serif; overflow-wrap: anywhere; }
    .action-detail:empty { display: none; }
    .action-detail.warn { color: #fdba74; }
    .action-detail.error { color: #fca5a5; }
    .action-detail.good { color: #6ee7b7; }
    .action.busy { cursor: not-allowed; opacity: .7; }
    /* A mode is one card: its button, its account, its job list and its items. */
    .row { display: flex; flex-direction: column; border: 1px solid #1f2a40; border-radius: 14px; overflow: hidden; background: #111a2d; transition: border-color .2s ease, box-shadow .2s ease; }
    .row[hidden] { display: none; }
    .row .action, .row .action:hover:not(:disabled) { border: 0; border-radius: 0; }
    .row .action { background: transparent; }
    .row:has(.action.running) { border-color: rgb(16 185 129 / .4); box-shadow: inset 3px 0 0 #10b981; background: linear-gradient(90deg, rgb(16 185 129 / .07), #111a2d 70%); }
    .row:has(.action-tag.needs) { border-color: rgb(249 115 22 / .45); box-shadow: inset 3px 0 0 #f97316; }
    .row:has(.action-tag.failed) { border-color: rgb(239 68 68 / .45); box-shadow: inset 3px 0 0 #ef4444; }
    /* A row's list (Apply's applications): items under the row, on a guide line. */
    .custom-form, .custom-cards { display: flex; flex-direction: column; gap: 8px; margin: 0 12px 10px; }
    .custom-form[hidden], .custom-cards:empty { display: none; }
    /* Custom's header: icon, title and Close on one line, the options under the title. */
    .custom-head { --tint: rgb(100 116 139 / .14); --ink: #94a3b8; display: grid; grid-template-columns: 30px minmax(0, 1fr) auto; grid-template-areas: "icon kinds close"; align-items: center; column-gap: 10px; row-gap: 7px; padding: 10px 12px; }
    .custom-head .action-icon { grid-area: icon; align-self: center; width: 30px; height: 30px; border-radius: 9px; }
    .custom-head .action-icon svg { width: 15px; height: 15px; }
    .custom-title { grid-area: title; color: #e6ebf5; font: 650 13.5px/1.2 Inter, ui-sans-serif, system-ui, sans-serif; }
    .custom-close { grid-area: close; padding: 3px 9px; border: 1px solid #34425a; border-radius: 999px; background: transparent; color: #94a3b8; font: 700 10.5px/1.2 Inter, ui-sans-serif, system-ui, sans-serif; cursor: pointer; }
    .custom-close:hover { border-color: #818cf8; color: #e2e8f0; }
    .custom-close:focus-visible { outline: 2px solid #a5b4fc; outline-offset: 2px; }
    .custom-close[hidden] { display: none; }
    /* (2026-12-03) Custom's "Easy Apply & djinni list ⤢": the full list as a page, in a new tab. */
    .custom-list-link { display: flex; align-items: center; gap: 10px; width: calc(100% - 24px); min-height: 46px; margin: 12px 12px 10px; padding: 7px 8px 7px 8px; border: 1px solid rgb(129 140 248 / .22); border-radius: 12px; background: linear-gradient(135deg, rgb(99 102 241 / .14), rgb(139 92 246 / .06) 60%, rgb(15 23 42 / 0)); color: #e2e8f0; font: 600 12px/1.2 Inter, ui-sans-serif, system-ui, sans-serif; text-align: left; cursor: pointer; transition: background .2s, border-color .2s, box-shadow .2s, transform .2s; }
    .custom-list-link:hover { border-color: rgb(165 180 252 / .55); background: linear-gradient(135deg, rgb(99 102 241 / .24), rgb(139 92 246 / .12) 60%, rgb(15 23 42 / 0)); box-shadow: 0 8px 22px -12px rgb(99 102 241 / .8); }
    .custom-list-link .custom-list-icon { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; width: 30px; height: 30px; border-radius: 9px; background: linear-gradient(135deg, #6366f1, #8b5cf6); color: #fff; box-shadow: 0 4px 12px -4px rgb(99 102 241 / .7); }
    .custom-list-link .custom-list-icon svg { width: 15px; height: 15px; }
    .custom-list-words { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
    .custom-list-name { color: #f1f5f9; font: 700 12.5px/1.2 Inter, ui-sans-serif, system-ui, sans-serif; }
    .custom-list-hint { color: #8a99b4; font: 500 10.5px/1.2 Inter, ui-sans-serif, system-ui, sans-serif; }
    .custom-list-link:focus-visible { outline: 2px solid #a5b4fc; outline-offset: 2px; }
    .custom-list-go { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; width: 26px; height: 26px; margin-left: auto; border: 1px solid rgb(148 163 184 / .2); border-radius: 8px; background: rgb(15 23 42 / .5); color: #a5b4fc; font-size: 13px; transition: background .2s, color .2s, transform .2s; }
    .custom-list-link:hover .custom-list-go { background: #6366f1; color: #fff; transform: translate(1px, -1px); }
    .custom-form { padding: 10px; border: 1px solid #243047; border-radius: 12px; background: #0b1322; }
    .custom-kinds, .custom-buttons, .custom-pair { display: flex; flex-wrap: wrap; gap: 6px; }
    .custom-pair > * { flex: 1 1 120px; }
    .custom-kind-radios { grid-area: kinds; flex-wrap: nowrap; gap: 14px; }
    /* Each kind its own colour (2026-12-10), as on the Easy Apply page: LinkedIn sky, djinni amber; a message purple. */
    .custom-kind-option { --kind: #94a3b8; display: inline-flex; flex: none; white-space: nowrap; align-items: center; gap: 7px; color: #cbd5e1; font: 600 12.5px/1.2 Inter, ui-sans-serif, system-ui, sans-serif; cursor: pointer; user-select: none; -webkit-user-select: none; }
    .custom-kind-option[data-kind="easy_apply"] { --kind: #38bdf8; }
    .custom-kind-option[data-kind="djinni"] { --kind: #fbbf24; }
    .custom-kind-option[data-kind="recruiter"] { --kind: #c084fc; }
    .custom-kind-option input { appearance: none; flex: none; width: 16px; height: 16px; margin: 0; border: 2px solid var(--kind); border-radius: 50%; background: transparent; cursor: pointer; transition: background .15s ease, box-shadow .15s ease; }
    .custom-kind-option:hover input:not(:disabled) { box-shadow: 0 0 0 3px color-mix(in srgb, var(--kind) 16%, transparent); }
    .custom-kind-option input:checked { background: radial-gradient(circle, var(--kind) 0 3.5px, transparent 4px); box-shadow: 0 0 0 3px color-mix(in srgb, var(--kind) 24%, transparent); }
    .custom-kind-option input:focus-visible { outline: 2px solid var(--kind); outline-offset: 2px; }
    .custom-kind-option:has(input:checked) { color: var(--kind); }
    .custom-kind-option:has(input:disabled) { opacity: .6; cursor: default; }
    .custom-kind-option:has(input:disabled) input { cursor: default; }
    .custom-for { color: #8b9ab3; font: 600 11.5px/1.3 Inter, ui-sans-serif, system-ui, sans-serif; }
    .custom-field { display: flex; flex-direction: column; gap: 3px; color: #7d8ba3; font: 700 10.5px/1.2 Inter, ui-sans-serif, system-ui, sans-serif; letter-spacing: .04em; text-transform: uppercase; }
    .custom-input { width: 100%; min-width: 0; padding: 7px 9px; border: 1px solid #2c3a55; border-radius: 9px; background: #081323; color: #e2e8f0; font: 500 12.5px/1.4 Inter, ui-sans-serif, system-ui, sans-serif; text-transform: none; letter-spacing: 0; color-scheme: dark; }
    textarea.custom-input { min-height: 90px; max-height: 260px; resize: vertical; }
    .custom-input:focus { outline: none; border-color: #818cf8; }
    /* Custom's account list: the panel's account dropdown, without the field label's capitals. */
    .custom-account { flex: none; text-transform: none; letter-spacing: 0; }
    /* The chosen candidate's ready jobs, under the account list. */
    .custom-ready { display: flex; flex-direction: column; gap: 6px; }
    .custom-ready:empty { display: none; }
    .custom-ready-head { color: #8b9ab3; font: 600 11.5px/1.3 Inter, ui-sans-serif, system-ui, sans-serif; }
    .custom-ready-head.good { color: #6ee7b7; font-weight: 700; }
    .custom-ready-job { display: flex; flex-direction: column; gap: 5px; padding: 8px 9px; border: 1px solid #243047; border-left: 3px solid #10b981; border-radius: 10px; background: #081323; }
    .custom-path { display: flex; align-items: baseline; gap: 6px; width: 100%; min-width: 0; padding: 4px 7px; border: 1px solid #243047; border-radius: 7px; background: #0b1322; color: #cbd5e1; text-align: left; cursor: pointer; }
    .custom-path:hover { border-color: #818cf8; }
    .custom-path-label { flex: none; color: #8b9ab3; font: 700 10.5px/1.4 Inter, ui-sans-serif, system-ui, sans-serif; }
    .custom-path-text { min-width: 0; word-break: break-all; font: 500 11px/1.4 ui-monospace, Consolas, monospace; }
    .custom-letter summary { color: #a5b4fc; font: 600 11.5px/1.4 Inter, ui-sans-serif, system-ui, sans-serif; cursor: pointer; }
    .custom-letter-text { max-height: 160px; margin-top: 4px; padding: 6px 8px; overflow: auto; border: 1px solid #243047; border-radius: 7px; background: #0b1322; color: #cbd5e1; font: 500 11.5px/1.45 Inter, ui-sans-serif, system-ui, sans-serif; white-space: pre-wrap; }
    .custom-btn { min-height: 30px; padding: 5px 11px; border: 1px solid #34425a; border-radius: 9px; background: #111a2e; color: #cbd5e1; font: 650 12px/1 Inter, ui-sans-serif, system-ui, sans-serif; cursor: pointer; }
    .custom-btn:hover:not(:disabled) { border-color: #818cf8; color: #f8fafc; }
    .custom-btn.on { border-color: rgb(99 102 241 / .6); background: rgb(99 102 241 / .18); color: #c7d2fe; }
    .custom-btn.primary { border-color: transparent; background: linear-gradient(180deg, #6366f1, #4f46e5); color: #fff; }
    .custom-btn.danger { color: #fda4af; }
    .custom-btn:disabled { opacity: .5; cursor: default; }
    .custom-buttons { justify-content: flex-end; }
    .custom-card .custom-buttons { justify-content: flex-start; }
    .custom-error { color: #fca5a5; font: 600 11.5px/1.4 Inter, ui-sans-serif, system-ui, sans-serif; }
    .bulk-box { display: flex; flex-direction: column; gap: 9px; padding: 11px; border: 1px solid rgb(129 140 248 / .35); border-radius: 14px; background: linear-gradient(180deg, rgb(99 102 241 / .10), rgb(11 19 34 / .95) 46%); box-shadow: 0 10px 28px -14px rgb(99 102 241 / .55), inset 0 1px 0 rgb(255 255 255 / .04); animation: bulk-box-in .18s ease-out; }
    .bulk-box[hidden] { display: none; }
    @keyframes bulk-box-in { from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: none; } }
    .bulk-box-head { display: flex; align-items: center; gap: 10px; }
    .bulk-box-icon { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; width: 30px; height: 30px; border-radius: 9px; background: linear-gradient(135deg, #6366f1, #8b5cf6); color: #fff; box-shadow: 0 4px 12px -4px rgb(99 102 241 / .7); }
    .bulk-box-icon svg { width: 15px; height: 15px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
    .bulk-box-words { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
    .bulk-box-name { color: #f1f5f9; font: 700 12.5px/1.2 Inter, ui-sans-serif, system-ui, sans-serif; }
    .bulk-box-hint { color: #8a99b4; font: 500 10.5px/1.2 Inter, ui-sans-serif, system-ui, sans-serif; }
    .bulk-box-count { margin-left: auto; padding: 3px 8px; border: 1px solid rgb(148 163 184 / .2); border-radius: 999px; background: rgb(15 23 42 / .6); color: #8a99b4; font: 650 10.5px/1.2 Inter, ui-sans-serif, system-ui, sans-serif; white-space: nowrap; transition: color .2s, border-color .2s, background .2s; }
    .bulk-box-count.on { border-color: rgb(129 140 248 / .5); background: rgb(99 102 241 / .16); color: #c7d2fe; }
    textarea.bulk-box-input { min-height: 112px; font: 500 12px/1.5 ui-monospace, SFMono-Regular, Consolas, monospace; }
    .bulk-box-error:empty { display: none; }
    .bulk-box-error.warn { color: #fdba74; }
    .bulk-box-count.over { border-color: rgb(249 115 22 / .55); background: rgb(249 115 22 / .14); color: #fdba74; }
    .bulk-box-scan:disabled { opacity: .45; cursor: not-allowed; box-shadow: none; }
    .bulk-box-actions { display: flex; justify-content: flex-end; gap: 8px; }
    .bulk-box-actions .custom-btn { min-height: 32px; padding: 6px 16px; border-radius: 10px; }
    .bulk-box-scan { box-shadow: 0 6px 16px -8px rgb(99 102 241 / .9); }
    .bulk-box-scan:hover:not(:disabled) { filter: brightness(1.08); }
    .bulk-box-cancel { background: transparent; }
    .custom-notice { color: #fdba74; font: 600 11.5px/1.4 Inter, ui-sans-serif, system-ui, sans-serif; }
    .custom-card { display: flex; flex-direction: column; gap: 4px; padding: 9px 10px; border: 1px solid #243047; border-left: 3px solid #a855f7; border-radius: 10px; background: #0b1322; }
    .custom-card.ready { border-left-color: #10b981; }
    .custom-card-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
    .custom-card-title { overflow: hidden; color: #f1f5f9; font: 700 12.5px/1.3 Inter, ui-sans-serif, system-ui, sans-serif; text-overflow: ellipsis; white-space: nowrap; }
    .custom-kind { flex: none; padding: 2px 7px; border: 1px solid #34425a; border-radius: 999px; color: #d8b4fe; font: 700 10px/1.2 Inter, ui-sans-serif, system-ui, sans-serif; }
    .custom-card-who { overflow: hidden; color: #8b9ab3; font: 500 11.5px/1.3 Inter, ui-sans-serif, system-ui, sans-serif; text-overflow: ellipsis; white-space: nowrap; }
    .custom-card-name { color: #f1f5f9; font-weight: 800; font-size: 12.5px; }
    .custom-card-status { color: #a5b4fc; font: 600 11.5px/1.3 Inter, ui-sans-serif, system-ui, sans-serif; }
    .custom-card-status.good { color: #6ee7b7; }
    .custom-card-status.bad { color: #fca5a5; }
    /* The pinned Easy Apply list (2026-12-01, the Manager: in the QTS panel, under Custom): the chosen
       candidate's Easy Apply and djinni jobs with their résumé status; the panel stays open on every page
       until the list's ✕. */
    .easy-pin { display: flex; flex: none; flex-direction: column; max-height: min(55vh, 520px); border: 1px solid #243047; border-left: 3px solid #10b981; border-radius: 12px; background: #0b1322; color: #e2e8f0; color-scheme: dark; font: 13px/1.45 Inter, ui-sans-serif, system-ui, sans-serif; }
    .easy-pin[hidden] { display: none; }
    .easy-pin-head { display: flex; align-items: center; gap: 6px; padding: 8px 8px 8px 12px; border-bottom: 1px solid #1e293b; }
    .easy-pin.folded .easy-pin-head { border-bottom: 0; }
    .easy-pin-title { flex: none; color: #6ee7b7; font: 800 12.5px/1.2 Inter, ui-sans-serif, system-ui, sans-serif; }
    .easy-pin-select { flex: 1 1 auto; min-width: 0; padding: 4px 6px; border: 1px solid #2c3a55; border-radius: 8px; background: #081323; color: #e2e8f0; font: 600 12px/1.3 Inter, ui-sans-serif, system-ui, sans-serif; color-scheme: dark; }
    .easy-pin-icon { flex: none; width: 26px; height: 26px; border: 1px solid #34425a; border-radius: 8px; background: #111a2e; color: #cbd5e1; font: 700 13px/1 Inter, ui-sans-serif, system-ui, sans-serif; cursor: pointer; }
    .easy-pin-icon:hover { border-color: #818cf8; color: #fff; }
    .easy-pin-body { display: flex; flex-direction: column; gap: 6px; padding: 8px 10px 10px; overflow: auto; }
    .easy-pin.folded .easy-pin-body { display: none; }
    .easy-pin-empty { color: #8b9ab3; font: 600 11.5px/1.4 Inter, ui-sans-serif, system-ui, sans-serif; }
    .action-sub { display: flex; flex-direction: column; gap: 6px; margin: 0 12px 12px 30px; padding-left: 12px; border-left: 2px solid rgb(249 115 22 / .35); }
    .action-sub[hidden] { display: none; }
    .action-sub.running { border-left-color: rgb(16 185 129 / .4); }
    .action-sub.failed { border-left-color: rgb(239 68 68 / .45); }
    .sub-status { display: flex; align-items: center; gap: 7px; margin-top: 3px; color: #a7f3d0; font: 600 11px/1.3 Inter, ui-sans-serif, system-ui, sans-serif; }
    .sub-status.error { color: #fca5a5; }
    [data-sub-for="get_jd"] .sub-status > span { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; }
    .sub-bar { flex: 0 0 46px; height: 4px; overflow: hidden; border-radius: 4px; background: #243047; }
    .sub-fill { display: block; height: 100%; border-radius: 4px; background: #10b981; transition: width .3s ease; }
    .sub-item { display: grid; grid-template-columns: 28px minmax(0, 1fr) auto; align-items: center; gap: 9px; width: 100%; padding: 7px 9px; border: 1px solid #243047; border-radius: 10px; background: #0b1322; color: #e2e8f0; text-align: left; cursor: pointer; transition: border-color .15s ease, background .15s ease; }
    .sub-item:hover { border-color: rgb(249 115 22 / .5); background: #16213a; }
    .sub-avatar { display: grid; place-items: center; width: 28px; height: 28px; border-radius: 8px; background: rgb(16 185 129 / .14); color: #6ee7b7; font: 800 11px/1 Inter, ui-sans-serif, system-ui, sans-serif; }
    .sub-text { display: flex; min-width: 0; flex-direction: column; gap: 2px; }
    .sub-name, .sub-job { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .sub-name { font: 650 12.5px/1.25 Inter, ui-sans-serif, system-ui, sans-serif; }
    .sub-job { color: #94a3b8; font: 500 11.5px/1.25 Inter, ui-sans-serif, system-ui, sans-serif; }
    .sub-go { color: #fdba74; font: 700 11px/1 Inter, ui-sans-serif, system-ui, sans-serif; white-space: nowrap; }
    .action.get-jd { --tint: rgb(14 165 233 / .16); --ink: #7dd3fc; }
    .action.generation { --tint: rgb(168 85 247 / .16); --ink: #d8b4fe; }
    .action.apply { --tint: rgb(16 185 129 / .16); --ink: #6ee7b7; }
    .action.auto-apply { --tint: rgb(59 130 246 / .16); --ink: #93c5fd; }
    /* Generation, Apply and Auto Apply share one card: the candidate on top, then the three modes. */
    .work-group { display: flex; flex-direction: column; border: 1px solid #1f2a40; border-radius: 14px; overflow: hidden; background: #111a2d; }
    .work-group .row { border: 0; border-top: 1px solid #1f2a40; border-radius: 0; background: transparent; }
    .candidate-block { display: flex; flex-direction: column; gap: 7px; padding: 12px 12px 11px; background: #0e1627; }
    .candidate-label { color: #7d8ba3; font: 750 10.5px/1 Inter, ui-sans-serif, system-ui, sans-serif; letter-spacing: .09em; text-transform: uppercase; }
    .candidate-summary { color: #8b9ab3; font: 500 11.5px/1.4 Inter, ui-sans-serif, system-ui, sans-serif; }
    .ready { margin-left: 8px; color: #7d8ba3; font: 600 11.5px/1 Inter, ui-sans-serif, system-ui, sans-serif; }
    .ready:empty { display: none; }
    /* (2026-12-03, the Manager: one line, modern) Each mode is one line:
         [icon] Name ............ [☰ Pick jobs  all 28] [Start]
       The row is a grid; the card spans it as a subgrid (icon | name | status | pick | start), so the name
       always ends where Pick jobs begins. Pick jobs and Start are real buttons on top of the card, which
       itself no longer takes clicks. */
    /* The three rows share one set of columns (the group is the grid, each row and card a subgrid), so
       every Pick jobs and every Start sit in one straight column. Spacing is by margins, not gaps, so the
       status column takes no room while it is empty. */
    .work-group { display: grid; grid-template-columns: auto minmax(0, 1fr) auto auto auto; container-type: inline-size; }
    .work-group > .candidate-block { grid-column: 1 / -1; }
    .work-row[data-mode="generation"] { --tint: rgb(168 85 247 / .16); --ink: #d8b4fe; }
    .work-row[data-mode="apply"] { --tint: rgb(16 185 129 / .16); --ink: #6ee7b7; }
    .work-row[data-mode="auto_apply"] { --tint: rgb(59 130 246 / .16); --ink: #93c5fd; }
    .work-group .row.work-row { grid-column: 1 / -1; display: grid; grid-template-columns: subgrid; }
    .work-group .row.work-row[hidden] { display: none; }
    .work-row > .action { grid-column: 1 / -1; grid-row: 1; grid-template-columns: subgrid; column-gap: 0; padding: 10px; font-size: 13px; pointer-events: none; cursor: default; }
    .work-row > .action::after { display: none; }
    .work-row > .action .action-icon { width: 32px; height: 32px; margin-right: 10px; border-radius: 10px; }
    .work-row > .action > span:nth-child(2) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .work-row > .action .action-line2 { grid-column: 2 / -1; grid-row: 2; display: flex; flex-wrap: wrap; align-items: center; gap: 4px 7px; min-width: 0; margin-top: 3px; }
    .work-row > .action .action-line2:has(> .action-tag:empty):has(> .action-detail:empty) { display: none; }
    .work-row > .action .action-line2 > .action-tag { grid-column: auto; grid-row: auto; }
    .work-row > .action .action-line2 > .action-detail { flex: 1 1 150px; min-width: 0; }
    .work-row .ready { display: none; }
    .work-row > .action-sub { grid-column: 1 / -1; grid-row: 2; }
    .work-jobs-toggle, .work-start-button { grid-row: 1; align-self: start; height: 30px; margin-top: 11px; border-radius: 9px; font: 650 11.5px/1 Inter, ui-sans-serif, system-ui, sans-serif; white-space: nowrap; cursor: pointer; transition: background .15s, border-color .15s, color .15s, opacity .15s; }
    .work-jobs-toggle { grid-column: 4; justify-self: stretch; display: inline-flex; align-items: center; gap: 5px; margin-left: 8px; padding: 0 4px 0 7px; border: 1px solid rgb(148 163 184 / .16); background: rgb(148 163 184 / .05); color: #cbd5e1; }
    .work-jobs-toggle .pick-count { margin-left: auto; }
    .work-jobs-toggle:hover:not(:disabled) { border-color: color-mix(in srgb, var(--ink) 40%, transparent); background: var(--tint); color: #f8fafc; }
    .work-jobs-toggle:disabled { opacity: .45; cursor: default; }
    .work-jobs-toggle:focus-visible, .work-start-button:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
    .pick-icon { display: inline-grid; place-items: center; width: 15px; height: 15px; color: var(--ink, #a5b4fc); }
    .pick-icon svg, .pick-back svg, .work-open svg { width: 100%; height: 100%; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
    .pick-back svg, .work-open svg { width: 16px; height: 16px; }
    .pick-count { min-width: 20px; padding: 4px 6px; border-radius: 6px; background: var(--tint); color: var(--ink); font: 750 10.5px/1 Inter, ui-sans-serif, system-ui, sans-serif; font-variant-numeric: tabular-nums; text-align: center; }
    .pick-count.some { background: var(--ink); color: #0b1322; }
    .pick-count.is-loading { animation: qts-pick-pulse 1.2s ease-in-out infinite; }
    @keyframes qts-pick-pulse { 50% { opacity: .35; } }
    .work-start-button { grid-column: 5; justify-self: stretch; min-width: 104px; margin: 11px 10px 0 6px; padding: 0 18px; border: 1px solid color-mix(in srgb, var(--ink) 28%, transparent); background: var(--tint); color: var(--ink); }
    .work-start-button:hover:not(:disabled) { background: color-mix(in srgb, var(--ink) 26%, transparent); color: #fff; }
    .work-start-button.running { border-color: rgb(244 63 94 / .4); background: rgb(244 63 94 / .14); color: #fda4af; }
    .work-start-button.running:hover:not(:disabled) { background: rgb(244 63 94 / .24); color: #fff; }
    .work-start-button:disabled { opacity: .4; cursor: not-allowed; }
    /* A narrow panel (48vw on a small window): "Pick" without "jobs". */
    @container (max-width: 340px) { .work-start-button { min-width: 88px; padding: 0 14px; } }
    .candidate-summary[hidden] { display: none; }
    /* The pick screen: in place of the main list, one scroll only. */
    .menu.picking .menu-list, .menu.picking .menu-foot { display: none; }
    .pick-view { --tint: rgb(167 139 250 / .16); --ink: #c4b5fd; --solid: #7c3aed; --solid-hover: #6d28d9; display: flex; flex: 1 1 auto; flex-direction: column; min-height: 0; }
    /* (2026-12-03) The whole pick screen in its mode's colour, the same as the mode's card. */
    .pick-view[data-mode="generation"] { --tint: rgb(168 85 247 / .16); --ink: #d8b4fe; --solid: #7c3aed; --solid-hover: #6d28d9; }
    .pick-view[data-mode="apply"] { --tint: rgb(16 185 129 / .16); --ink: #6ee7b7; --solid: #059669; --solid-hover: #047857; }
    .pick-view[data-mode="auto_apply"] { --tint: rgb(59 130 246 / .16); --ink: #93c5fd; --solid: #2563eb; --solid-hover: #1d4ed8; }
    .pick-view[hidden], .menu.signed-out .pick-view { display: none; }
    .pick-head { display: flex; flex: 0 0 auto; align-items: center; gap: 11px; padding: 12px 14px; border-bottom: 1px solid #1f2a40; background: #0d1526; }
    .pick-back { display: grid; flex: none; place-items: center; width: 34px; height: 34px; border: 1px solid #2c3a55; border-radius: 10px; background: transparent; color: #cbd5e1; cursor: pointer; transition: border-color .15s, background .15s; }
    .pick-back:hover { border-color: color-mix(in srgb, var(--ink) 45%, transparent); background: var(--tint); color: #fff; }
    .pick-back:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
    .pick-title { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
    .pick-line { display: flex; align-items: center; gap: 8px; min-width: 0; }
    .pick-name { flex: none; color: #f1f5f9; font: 700 14.5px/1.2 Inter, ui-sans-serif, system-ui, sans-serif; letter-spacing: -.01em; }
    .pick-mode { display: inline-flex; align-items: center; gap: 5px; min-width: 0; height: 22px; padding: 0 9px 0 7px; border-radius: 999px; background: var(--tint); color: var(--ink); font: 700 11px/1 Inter, ui-sans-serif, system-ui, sans-serif; white-space: nowrap; }
    .pick-mode-icon { display: inline-grid; flex: none; place-items: center; width: 13px; height: 13px; }
    .pick-mode-icon svg { width: 13px; height: 13px; fill: none; stroke: currentColor; stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round; }
    .pick-who { overflow: hidden; color: #8b9ab3; font: 500 11.5px/1.3 Inter, ui-sans-serif, system-ui, sans-serif; text-overflow: ellipsis; white-space: nowrap; }
    .work-account { flex: 1 1 auto; width: 100%; min-width: 0; height: 34px; padding: 0 10px; border: 1px solid #2c3a55; border-radius: 10px; background: #0b1322; color: #cbd5e1; font: 550 12.5px/1.4 Inter, ui-sans-serif, system-ui, sans-serif; color-scheme: dark; cursor: pointer; }
    .work-account:hover:not(:disabled) { border-color: #3b4b69; }
    /* The chosen account's label colour, as an accent on the left of its dropdown. */
    .work-account.labelled { border-left-width: 4px; }
    /* Each account's label as a chip in the Manager's colour (Chrome's customizable dropdown);
       older Chrome shows the plain "Name · Label" text. */
    .work-account .account-label { display: none; }
    @supports (appearance: base-select) {
      .work-account, .work-account::picker(select) { appearance: base-select; }
      .work-account { display: flex; align-items: center; }
      .work-account::picker-icon { color: #8190a7; }
      .work-account::picker(select) { max-height: 360px; margin-top: 4px; padding: 4px; border: 1px solid #2c3a55; border-radius: 10px; background: #0b1322; color: #cbd5e1; }
      .work-account optgroup { padding: 0; font: 700 12px/1.4 Inter, ui-sans-serif, system-ui, sans-serif; color: #f1f5f9; }
      .work-account optgroup::label, .work-account optgroup legend { padding: 6px 8px 2px; }
      .work-account option { display: flex; align-items: center; gap: 6px; padding: 4px 8px 4px 18px; border-radius: 6px; font: 500 12.5px/1.4 Inter, ui-sans-serif, system-ui, sans-serif; color: #cbd5e1; }
      .work-account > option { padding-left: 8px; }
      .work-account option:hover:not(:disabled), .work-account option:focus-visible { background: #1e293b; }
      .work-account option:checked { background: #1e3a5f; }
      .work-account option:disabled { color: #64748b; }
      .work-account option::checkmark { display: none; }
      .work-account .account-sep { display: none; }
      /* The chip sits at the right edge, after "— nothing ready", so names and labels line up. */
      .work-account .account-label { order: 1; margin-left: auto; flex: none; display: inline-block; padding: 0 6px; border-radius: 999px; font-size: 11px; font-weight: 600; line-height: 18px; white-space: nowrap; }
      .work-account option:disabled .account-label { opacity: .55; }
    }
    .work-account:focus-visible, .work-start:focus-visible, .work-refresh:focus-visible, .work-link:focus-visible { outline: 2px solid #a78bfa; outline-offset: 2px; }
    /* Tools: compact tiles, two per line, lighter than the work modes. */
    .tools-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
    .tools-grid .action { grid-template-columns: 30px minmax(0, 1fr); column-gap: 9px; min-height: 48px; padding: 8px 10px; border-radius: 12px; font-size: 12.5px; }
    .tools-grid .action-icon { width: 30px; height: 30px; border-radius: 9px; }
    .tools-grid .action-icon svg { width: 16px; height: 16px; }
    .tools-grid .action-icon + span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    /* (2026-12-03) The picker fills the pick screen: toolbar fixed at the top, the list scrolls, footer fixed. */
    .work-picker { display: flex; flex: 1 1 auto; flex-direction: column; min-height: 0; }
    .work-picker[hidden] { display: none; }
    .work-toolbar { display: flex; flex: 0 0 auto; flex-direction: column; gap: 8px; padding: 10px 14px; border-bottom: 1px solid #1f2a40; background: #0b1322; color: #94a3b8; font: 500 12px/1.4 Inter, ui-sans-serif, system-ui, sans-serif; }
    .work-search-row { display: flex; align-items: center; gap: 8px; }
    .work-search-wrap { position: relative; flex: 1; min-width: 0; }
    .work-search-icon { position: absolute; top: 50%; left: 11px; display: grid; place-items: center; width: 15px; height: 15px; color: #7d8ba3; pointer-events: none; transform: translateY(-50%); }
    .work-search-icon svg, .work-refresh svg { width: 15px; height: 15px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
    .work-search { width: 100%; height: 36px; padding: 0 10px 0 34px; border: 1px solid #2c3a55; border-radius: 10px; background: #081323; color: #e2e8f0; font: 500 12.5px/1 Inter, ui-sans-serif, system-ui, sans-serif; outline: none; transition: border-color .15s, box-shadow .15s; }
    .work-search:focus { border-color: color-mix(in srgb, var(--ink) 70%, transparent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--ink) 16%, transparent); }
    .work-search-wrap:focus-within .work-search-icon { color: var(--ink); }
    .work-search::placeholder { color: #7d8ba3; }
    .work-refresh { display: grid; flex: none; place-items: center; width: 36px; height: 36px; padding: 0; border: 1px solid #2c3a55; border-radius: 10px; background: transparent; color: #a3b0c5; cursor: pointer; transition: border-color .15s, background .15s, color .15s; }
    .work-refresh:hover:not(:disabled) { border-color: color-mix(in srgb, var(--ink) 45%, transparent); background: var(--tint); color: var(--ink); }
    .work-refresh:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
    .work-refresh:disabled { opacity: .5; cursor: wait; }
    .work-all { display: flex; align-items: center; gap: 10px; width: max-content; padding: 3px 2px; color: #cbd5e1; font-weight: 600; cursor: pointer; }
    .work-all input, .work-job input { width: 16px; height: 16px; flex-shrink: 0; margin: 0; accent-color: var(--solid); cursor: pointer; }
    .work-jobs { flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; scrollbar-color: #34425a transparent; scrollbar-width: thin; }
    .work-job { display: flex; align-items: center; gap: 12px; min-height: 52px; padding: 8px 10px 8px 16px; border-bottom: 1px solid #162036; cursor: pointer; transition: background .12s; }
    .work-job:hover { background: #101a2e; }
    .work-job:has(input:checked) { background: color-mix(in srgb, var(--ink) 5%, transparent); }
    .work-job:has(input:checked):hover { background: color-mix(in srgb, var(--ink) 9%, transparent); }
    .work-meta { display: flex; align-items: center; gap: 7px; min-width: 0; }
    .work-meta .work-domain { flex: 0 1 auto; min-width: 0; }
    .work-who { flex: none; max-width: 48%; overflow: hidden; padding: 2px 7px; border: 1px solid #26324a; border-radius: 999px; background: #131d31; color: #cbd5e1; font: 600 10.5px/1.35 Inter, ui-sans-serif, system-ui, sans-serif; text-overflow: ellipsis; white-space: nowrap; }
    .work-job.busy { cursor: not-allowed; opacity: .55; }
    .work-job[hidden], .work-note[hidden] { display: none; }
    .work-link { display: flex; flex: 1 1 auto; flex-direction: column; gap: 2px; min-width: 0; color: #e2e8f0; }
    .work-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 600 12.5px/1.4 Inter, ui-sans-serif, system-ui, sans-serif; }
    .work-domain { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #8b9ab3; font: 500 11px/1.4 Inter, ui-sans-serif, system-ui, sans-serif; }
    .work-open { display: grid; flex: none; place-items: center; width: 30px; height: 30px; border-radius: 8px; color: #7d8ba3; }
    .work-open:hover { background: var(--tint); color: var(--ink); }
    .work-open:focus-visible, .work-job:focus-within { outline: none; }
    .work-open:focus-visible { box-shadow: 0 0 0 2px var(--ink); }
    .work-note { padding: 12px 16px; color: #94a3b8; font: 400 12px/1.5 system-ui, sans-serif; }
    .work-note.error { color: #fca5a5; }
    .work-footer { display: flex; flex: 0 0 auto; flex-direction: column; gap: 8px; padding: 12px 14px; border-top: 1px solid #1f2a40; background: #0d1526; box-shadow: 0 -10px 24px -18px rgb(0 0 0 / .8); }
    .work-start-note { padding: 0; color: #fca5a5; }
    .work-footer-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
    .work-summary-box { display: flex; flex-direction: column; align-items: flex-start; gap: 3px; min-width: 0; }
    .work-summary { color: #e2e8f0; font: 650 12.5px/1.3 Inter, ui-sans-serif, system-ui, sans-serif; font-variant-numeric: tabular-nums; }
    .work-clear { padding: 0; border: 0; background: none; color: #8b9ab3; font: 600 11.5px/1.3 Inter, ui-sans-serif, system-ui, sans-serif; text-decoration: underline; text-decoration-color: rgb(139 154 179 / .4); text-underline-offset: 3px; cursor: pointer; }
    .work-clear:hover:not(:disabled) { color: var(--ink); text-decoration-color: currentColor; }
    .work-clear:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; border-radius: 3px; }
    .work-clear[hidden] { display: none; }
    /* [▷] Apply [85]: the mode's solid colour, a play icon, the count as a badge. */
    .work-start { display: inline-flex; align-items: center; gap: 8px; height: 38px; padding: 0 5px 0 13px; border: 0; border-radius: 11px; background: var(--solid); color: #fff; font: 700 13px/1 Inter, ui-sans-serif, system-ui, sans-serif; letter-spacing: .005em; cursor: pointer; box-shadow: inset 0 1px 0 rgb(255 255 255 / .14), 0 8px 20px -10px var(--solid); transition: background .15s, box-shadow .15s, opacity .15s; }
    .work-start:hover:not(:disabled) { background: var(--solid-hover); }
    .work-start:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
    .work-start-icon { display: grid; place-items: center; width: 14px; height: 14px; }
    .work-start-icon svg { width: 14px; height: 14px; fill: currentColor; stroke: currentColor; stroke-width: 1.6; stroke-linejoin: round; }
    .work-start-count { min-width: 28px; padding: 6px 8px; border-radius: 8px; background: rgb(255 255 255 / .2); font: 750 12px/1 Inter, ui-sans-serif, system-ui, sans-serif; font-variant-numeric: tabular-nums; text-align: center; }
    .work-start:disabled { opacity: .45; cursor: not-allowed; box-shadow: none; }
    .work-account:disabled { opacity: .5; cursor: not-allowed; }
    .work-buttons { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 6px; }
    .work-cancel { height: 38px; padding: 0 12px; border: 1px solid #704050; border-radius: 11px; background: transparent; color: #fda4af; font: 600 12px/1 Inter, ui-sans-serif, system-ui, sans-serif; cursor: pointer; }
    .work-cancel[hidden] { display: none; }
    .work-cancel:disabled { opacity: .5; cursor: wait; }
    .work-cancel:focus-visible { outline: 2px solid #fda4af; outline-offset: 2px; }
    .action.text-highlights { --tint: rgb(245 158 11 / .16); --ink: #fcd34d; }
    .action.page-exclusions { --tint: rgb(99 102 241 / .16); --ink: #a5b4fc; }
    .action.custom-urls { --tint: rgb(20 184 166 / .16); --ink: #5eead4; }
    .action.apply-pdf-folder { --tint: rgb(236 72 153 / .14); --ink: #f9a8d4; }
    .action.logout { --tint: rgb(244 63 94 / .16); --ink: #fda4af; }
    /* Cards stay clear of the docked actions. */
    :host([data-menu-open]) .preview, :host([data-menu-open]) .outcome { right: calc(${MENU_WIDTH} + 16px); }
    /* Signed out, the panel holds only the sign-in form; signed in, only the actions. */
    .menu.signed-out .menu-list, .menu.signed-out .menu-foot { display: none; }
    .sign-in-form { display: flex; flex: 1 1 auto; flex-direction: column; min-height: 0; overflow: auto; padding: 36px 20px 18px; }
    .sign-in-mark { display: flex; justify-content: center; gap: 6px; margin-bottom: 18px; }
    .sign-in-mark .letter { width: 40px; height: 40px; border-radius: 12px; font: 800 18px/1 Inter, ui-sans-serif, system-ui, sans-serif; box-shadow: inset 0 1px 0 rgb(255 255 255 / .06); }
    .sign-in-form[hidden] { display: none; }
    .sign-in-title { margin: 0 0 6px; color: #f8fafc; font: 750 21px/1.25 Inter, ui-sans-serif, system-ui, sans-serif; letter-spacing: -.02em; text-align: center; }
    .sign-in-note { margin: 0 auto 24px; max-width: 240px; color: #94a3b8; font: 500 13px/1.5 Inter, ui-sans-serif, system-ui, sans-serif; text-align: center; }
    .sign-in-secure { margin: auto 0 0; padding-top: 18px; color: #66758c; font: 500 11px/1.45 Inter, ui-sans-serif, system-ui, sans-serif; text-align: center; }
    .sign-in-form iframe { display: block; width: 100%; height: 206px; border: 0; background: transparent; color-scheme: dark; transition: height .2s ease; }
    .preview { position: fixed; top: 16px; right: 16px; width: min(390px, calc(100vw - 32px)); max-height: calc(100vh - 32px); overflow: auto; padding: 17px; border: 1px solid #cbd5e1; border-radius: 13px; background: #fff; color: #0f172a; box-shadow: 0 14px 42px #0f172a38; font: 13px/1.45 system-ui, sans-serif; pointer-events: auto; }
    .preview[hidden] { display: none; }
    .preview-header { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 11px; }
    .preview h2 { margin: 0; font-size: 17px; }
    .close { display: grid; place-items: center; width: 30px; height: 30px; padding: 0; border: 0; border-radius: 50%; background: #e2e8f0; color: #334155; font-size: 19px; cursor: pointer; }
    .local-note { margin: 0 0 12px; padding: 8px 10px; border-radius: 8px; background: #eef2ff; color: #3730a3; font-weight: 600; }
    .details { margin: 0; }
    .details div { margin-top: 9px; }
    .details dt { color: #64748b; font-size: 10px; font-weight: 800; letter-spacing: .06em; text-transform: uppercase; }
    .details dd { margin: 2px 0 0; overflow-wrap: anywhere; white-space: pre-wrap; }
    .description { max-height: 180px; overflow: auto; padding: 9px; border-radius: 8px; background: #f8fafc; }
    .launcher.get-jd-active { right: min(384px, 48vw); }
    /* A Get JD page that needs the Manager keeps an orange badge until the notice is resolved. */
    .outcome { position: fixed; right: 16px; bottom: 100px; z-index: 5; width: min(340px, calc(100vw - 32px)); padding: 14px 14px 12px; border: 1px solid #e2e8f0; border-left: 4px solid #10b981; border-radius: 14px; background: #fff; color: #0f172a; box-shadow: 0 18px 44px -12px #0f172a59; font: 13px/1.45 Inter, ui-sans-serif, system-ui, sans-serif; pointer-events: auto; animation: qts-card-in .28s cubic-bezier(.2,.9,.3,1.2) both; }
    .outcome[hidden] { display: none; }
    .outcome.tone-info { border-left-color: #3b82f6; }
    .outcome.tone-warn { border-left-color: #f97316; }
    .outcome.tone-error { border-left-color: #ef4444; }
    .outcome.get-jd-active { right: calc(min(384px, 48vw) + 16px); }
    .outcome-head { display: flex; align-items: flex-start; gap: 10px; }
    .outcome-message { flex: 1; margin: 0; font-weight: 600; overflow-wrap: anywhere; }
    .outcome .close { flex: none; width: 24px; height: 24px; font-size: 16px; }
    .outcome-countdown { margin: 6px 0 0; color: #475569; font-size: 12px; }
    .outcome-countdown[hidden] { display: none; }
    .outcome-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
    .outcome-actions:empty { display: none; }
    .outcome-actions button { padding: 6px 10px; border: 1px solid #cbd5e1; border-radius: 8px; background: #f8fafc; color: #0f172a; font: 700 12px/1.2 Inter, ui-sans-serif, system-ui, sans-serif; cursor: pointer; }
    .outcome-actions button.primary { border-color: #4f46e5; background: #4f46e5; color: #fff; }
    .outcome-actions button:disabled { opacity: .6; cursor: progress; }
    .outcome-auto { display: flex; align-items: center; gap: 6px; margin-top: 10px; color: #64748b; font-size: 12px; cursor: pointer; }
    @media (prefers-reduced-motion: reduce) {
      .is-loading, .stat-value.fresh, .ready.fresh { animation: none; }
      .main, .action, .launcher, .sign-in-form iframe { transition: none; }
      .main { animation: none !important; }
    }
    /* (2026-12-23, the Manager's design, clean for the dark panel) Each card keeps the panel's dark body; its action's
       color is a crisp gradient border, bright at the top-left by the icon and fading across. No glow halos or colored
       patches (they smudge on dark). Brighter on hover and while the mode runs. --rgb is the color, --edge-a its strength. */
    .action.get-jd, .row:has(> .action.get-jd) { --rgb: 14 165 233; }
    .action.generation, .work-row[data-mode="generation"] { --rgb: 168 85 247; }
    .action.apply, .work-row[data-mode="apply"] { --rgb: 16 185 129; }
    .action.auto-apply, .work-row[data-mode="auto_apply"] { --rgb: 59 130 246; }
    .action.bulk-add { --rgb: 124 108 246; --tint: rgb(124 108 246 / .2); --ink: #c4b5fd; }
    .action.text-highlights { --rgb: 245 158 11; }
    .action.page-exclusions { --rgb: 99 102 241; }
    .action.custom-urls { --rgb: 20 184 166; }
    .action.apply-pdf-folder { --rgb: 236 72 153; }
    .action.logout { --rgb: 244 63 94; }
    .work-group, .stats { --rgb: 129 140 248; }
    .custom-row { --rgb: 167 139 250; }
    .row:has(> .action.get-jd), .work-group, .custom-row, .stats, .tools-grid .action, .menu-foot .action.logout {
      --card: linear-gradient(180deg, rgb(17 26 46 / .96), rgb(11 19 34 / .98));
      --edge: linear-gradient(135deg, rgb(var(--rgb) / var(--edge-a, .62)), rgb(var(--rgb) / .1) 55%, rgb(var(--rgb) / calc(var(--edge-a, .62) * .45)));
      border-color: transparent;
      background: var(--card) padding-box, var(--edge) border-box;
      box-shadow: 0 10px 22px -16px rgb(0 0 0 / .7);
      transition: box-shadow .2s ease, transform .2s ease;
    }
    .work-group, .stats { --edge-a: .5; }
    .menu-foot .action.logout { --edge-a: .55; }
    .row:has(> .action.get-jd):hover, .custom-row:hover, .tools-grid .action:hover:not(:disabled) { --edge-a: .95; }
    .tools-grid .action:hover:not(:disabled) { transform: translateY(-1px); }
    /* Bulk add: its filled icon, like the open box. */
    .action.bulk-add .action-icon { background: linear-gradient(135deg, #6366f1, #8b5cf6); color: #fff; }
    /* Running: the edge at full color, the green running strip and a faint flat tint. */
    .row:has(> .action.get-jd.running) { --edge-a: 1; background: linear-gradient(rgb(var(--rgb) / .07), rgb(var(--rgb) / .07)) padding-box, var(--card) padding-box, var(--edge) border-box; box-shadow: inset 3px 0 0 #10b981, 0 10px 22px -16px rgb(0 0 0 / .7); }
    .work-group:has(.work-row > .action.running) { --rgb: 16 185 129; --edge-a: .85; }
    .work-group .row.work-row:has(> .action.running) { background: rgb(var(--rgb) / .07); box-shadow: inset 3px 0 0 #10b981; }
    /* Needs you / failed keep their warning colors and strip. */
    .menu .row:has(.action-tag.needs) { --rgb: 249 115 22; --edge-a: .9; box-shadow: inset 3px 0 0 #f97316; }
    .menu .row:has(.action-tag.failed) { --rgb: 239 68 68; --edge-a: .9; box-shadow: inset 3px 0 0 #ef4444; }
    /* The Custom card's footer (2026-12-23, the Manager's pick): Bulk add | Easy Apply list, split by a line, each an
       icon and its name. Without Bulk add (Super Admin has not turned it on) the list fills it. The paste box opens
       in the footer's place, styled like the Easy Apply form. */
    .custom-foot { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); border-top: 1px solid rgb(148 163 184 / .13); }
    .custom-foot > [hidden] { display: none !important; }
    .custom-foot:has(> .action.bulk-add[hidden]) > .custom-list-link { grid-column: 1 / -1; }
    .custom-row.bulk-open > .custom-foot { display: none; }
    .custom-foot .job-tile { position: relative; display: flex; align-items: center; gap: 9px; width: 100%; min-height: 46px; margin: 0; padding: 8px 12px; border: 0; border-radius: 0; background: transparent; box-shadow: none; color: #e6ebf5; text-align: left; cursor: pointer; transition: background .15s ease; }
    .custom-foot > .action.bulk-add:not([hidden]) { border-right: 1px solid rgb(148 163 184 / .13); }
    .custom-foot .job-tile:hover:not(:disabled) { border-color: rgb(148 163 184 / .13); background: rgb(var(--rgb) / .08); }
    .custom-foot .job-tile:focus-visible { outline: 2px solid #a5b4fc; outline-offset: -2px; }
    .custom-foot .job-tile .action-icon, .custom-foot .job-tile .custom-list-icon { flex: 0 0 auto; width: 28px; height: 28px; border-radius: 8px; color: #fff; box-shadow: none; }
    .custom-foot .job-tile .action-icon svg, .custom-foot .job-tile .custom-list-icon svg { width: 15px; height: 15px; }
    .custom-foot .job-tile-words { display: flex; min-width: 0; }
    .custom-foot .job-tile-name { overflow: hidden; color: #f1f5f9; font: 700 12.5px/1.2 Inter, ui-sans-serif, system-ui, sans-serif; white-space: nowrap; text-overflow: ellipsis; }
    .custom-list-link { --rgb: 56 189 248; }
    .custom-foot .custom-list-icon { background: linear-gradient(135deg, #0ea5e9, #2563eb); }
    .custom-foot .custom-list-go { position: absolute; top: 5px; left: 31px; width: 15px; height: 15px; margin: 0; border: 1px solid #0b1322; border-radius: 5px; background: #13203a; color: #7dd3fc; font-size: 9px; }
    .custom-foot .custom-list-link:hover .custom-list-go { background: #0ea5e9; color: #fff; }
    .custom-foot:has(> .action.bulk-add[hidden]) .custom-list-go { top: 50%; right: 12px; left: auto; width: 24px; height: 24px; border-radius: 7px; font-size: 12px; transform: translateY(-50%); }
    .custom-row > .bulk-box { margin: 0 12px 12px; border: 1px solid #243047; border-radius: 12px; background: #0b1322; box-shadow: none; }
    @media (prefers-reduced-motion: reduce) { .tools-grid .action:hover:not(:disabled) { transform: none; } }
`;

  const launcher = document.createElement('div');
  launcher.className = 'launcher';
  const main = document.createElement('button');
  main.className = 'main';
  main.type = 'button';
  main.setAttribute('aria-label', 'Open QTS actions');
  main.setAttribute('aria-expanded', 'false');
  for (const letter of ['q', 't', 's']) {
    main.append(Object.assign(document.createElement('span'), { className: `letter ${letter}`, textContent: letter.toUpperCase() }));
  }
  main.append(Object.assign(document.createElement('span'), { className: 'chev', textContent: '‹' }));
  main.title = 'Show the QTS panel';
  const statusDot = document.createElement('span');
  statusDot.className = 'status-dot';
  launcher.append(main, statusDot);

  // The actions panel, docked on the right like the Apply panel (same header).
  const menu = document.createElement('aside');
  menu.className = 'menu';
  menu.hidden = true;
  menu.setAttribute('aria-label', 'QTS actions');
  const menuBrand = document.createElement('header');
  menuBrand.className = 'brand';
  const menuLogo = document.createElement('img');
  menuLogo.className = 'brand-logo';
  menuLogo.alt = 'WYS';
  menuLogo.src = chrome.runtime.getURL('assets/account-logo.png');
  const menuBrandCenter = document.createElement('div');
  menuBrandCenter.className = 'brand-center';
  const pills = document.createElement('div');
  pills.className = 'pills';
  for (const [className, text] of [['pill q', 'Quality'], ['plus', '+'], ['pill t', 'Time'], ['plus', '+'], ['pill s', 'Speed']]) {
    pills.append(Object.assign(document.createElement('span'), { className, textContent: text }));
  }
  menuBrandCenter.append(pills, Object.assign(document.createElement('span'), { className: 'subline', textContent: 'Built for precision bidding' }));
  const menuHide = document.createElement('button');
  menuHide.className = 'hide';
  menuHide.type = 'button';
  menuHide.textContent = '›';
  menuHide.title = 'Hide the panel';
  menuHide.setAttribute('aria-label', 'Close QTS actions');
  menuBrand.append(menuLogo, menuBrandCenter, menuHide);
  const menuList = document.createElement('div');
  menuList.className = 'menu-list';
  const menuFoot = document.createElement('div');
  menuFoot.className = 'menu-foot';
  // (2026-12-03, the Manager) "Pick jobs" opens its own screen over the whole panel instead of a short
  // list inside the card: a header with ← back, then the mode's picker (search and Select all fixed at
  // the top, one scrolling list, the selected count and Start fixed at the bottom).
  const pickView = Object.assign(document.createElement('section'), { className: 'pick-view', hidden: true });
  const pickHead = Object.assign(document.createElement('div'), { className: 'pick-head' });
  const pickBack = Object.assign(document.createElement('button'), { type: 'button', className: 'pick-back', title: 'Back (Esc)' });
  pickBack.setAttribute('aria-label', 'Back to the QTS actions');
  // (2026-12-03) "Pick jobs" with the mode as a chip in its colour, then the account under it.
  const pickTitle = Object.assign(document.createElement('div'), { className: 'pick-title' });
  const pickLine = Object.assign(document.createElement('div'), { className: 'pick-line' });
  const pickName = Object.assign(document.createElement('span'), { className: 'pick-name', textContent: 'Pick jobs' });
  const pickMode = Object.assign(document.createElement('span'), { className: 'pick-mode' });
  const pickModeIcon = Object.assign(document.createElement('span'), { className: 'pick-mode-icon' });
  const pickModeText = document.createElement('span');
  pickMode.append(pickModeIcon, pickModeText);
  pickLine.append(pickName, pickMode);
  const pickWho = Object.assign(document.createElement('span'), { className: 'pick-who' });
  pickTitle.append(pickLine, pickWho);
  pickHead.append(pickBack, pickTitle);
  pickView.append(pickHead);
  // (2026-12-09, the Manager) Esc does nothing in the QTS panel: the back arrow leaves the job list.
  pickBack.addEventListener('click', () => closePickView());
  // (2026-12-11) The Manager's assigned QTS address could not be used: said at the top of the panel.
  const configError = Object.assign(document.createElement('div'), { className: 'config-error', hidden: true });
  configError.setAttribute('role', 'alert');
  const showConfigError = (value) => {
    configError.textContent = value?.error || '';
    configError.hidden = !value?.error;
  };
  chrome.storage.local.get('qtsServerConfigError').then((stored) => showConfigError(stored.qtsServerConfigError)).catch(() => {});
  menu.append(menuBrand, configError, menuList, pickView, menuFoot);

  // Line icons (24×24, stroked), built as SVG nodes: no markup strings reach the page's DOM.
  const ICONS = {
    get_jd: ['M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14z', 'M20 20l-4.2-4.2'],
    bulk_add: ['M4 6h11', 'M4 12h11', 'M4 18h7', 'M18 14v8', 'M14 18h8'],
    generation: ['M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z', 'M14 3v5h5', 'M9 13h6', 'M9 17h4'],
    apply: ['M21 3L10 14', 'M21 3l-6.5 18-4.5-7-7-4.5z'],
    auto_apply: ['M13 2L4 14h8l-1 8 9-12h-8z'],
    custom: ['M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z', 'M19 16v4', 'M17 18h4'],
    text_highlights: ['M12 20h9', 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z'],
    page_exclusions: ['M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z', 'M5.6 5.6l12.8 12.8'],
    auto_apply_custom_urls: ['M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7', 'M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7'],
    apply_pdf_folder: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'],
    sign_out: ['M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4', 'M16 17l5-5-5-5', 'M21 12H9'],
    sign_in: ['M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4', 'M10 17l5-5-5-5', 'M15 12H3'],
    pick_list: ['M9 6h11', 'M9 12h11', 'M9 18h11', 'M4.5 6h.01', 'M4.5 12h.01', 'M4.5 18h.01'],
    back: ['M19 12H5', 'M11 18l-6-6 6-6'],
    open_link: ['M14 4h6v6', 'M10 14L20 4', 'M20 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h5'],
    refresh: ['M20 12a8 8 0 1 1-2.34-5.66', 'M20 4v5h-5'],
    play: ['M8 5.5v13l10-6.5z'],
  };
  function setIcon(element, name) {
    if (!element || element.dataset.icon === name) return;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    for (const d of ICONS[name] || []) {
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', d);
      svg.append(path);
    }
    element.dataset.icon = name;
    element.replaceChildren(svg);
  }

  // The Custom row's parts (its button, form and cards), set when the row is built below.
  let customUi = null;
  let bulkUi = null; // (2026-12-23) Bulk add's paste box, in the panel under its button.
  // In this order; tools show only for a Manager assigned them.
  const actions = [
    ['Work'],
    ['get_jd', 'Get JD', 'get_jd', 'get-jd'],
    ['generation', 'Generation', 'generation', 'generation'],
    ['apply', 'Apply', 'apply', 'apply'],
    ['auto_apply', 'Auto Apply', 'auto_apply', 'auto-apply'],
    ['custom', 'Custom', 'custom', 'custom'],
    // Bulk add (2026-12-22): paste many job links; each is read, hinted and saved after review.
    ['bulk_add', 'Bulk add', 'bulk_add', 'bulk-add'],
    ['Tools'],
    ['text_highlights', 'Highlight', 'text_highlights', 'text-highlights'],
    ['page_exclusions', 'Site Setting', 'page_exclusions', 'page-exclusions'],
    ['auto_apply_custom_urls', 'Custom URLs', 'auto_apply_custom_urls', 'custom-urls'],
    ['apply_pdf_folder', 'Apply PDFs folder', 'apply_pdf_folder', 'apply-pdf-folder'],
    ['session', 'Sign In', 'sign_in', 'logout'],
  ];
  // Today's counts, above the actions: new job URLs (each job once), job rows added, applications.
  const stats = document.createElement('div');
  stats.className = 'stats';
  for (const [key, label, title] of [
    ['urls', 'New', 'New jobs added today: each job once, however many candidates got it'],
    ['jobs', 'Job', 'Job rows added today: one per candidate'],
    ['applied', 'Applied', 'Applications submitted today'],
  ]) {
    const tile = document.createElement('div');
    tile.className = `stat ${key}`;
    tile.title = title;
    tile.append(
      Object.assign(document.createElement('span'), { className: 'stat-label', textContent: label }),
      Object.assign(document.createElement('span'), { className: 'stat-value', textContent: '–' }),
    );
    stats.append(tile);
  }
  menuList.append(Object.assign(document.createElement('div'), { className: 'label-top', textContent: 'Today' }), stats);

  // One candidate for Generation, Apply and Auto Apply; each mode keeps its own job list for it.
  const WORK_MODES = ['generation', 'apply', 'auto_apply'];
  const WORK_CANDIDATE_KEY = 'qtsWorkCandidate';
  const WORK_ACCOUNTS_CACHE_TTL_MS = 30_000;
  const workPickers = new Map();
  let accountsRequest = null;
  let accountsVersion = 0;
  const workGroup = Object.assign(document.createElement('div'), { className: 'work-group' });
  const candidateBlock = Object.assign(document.createElement('div'), { className: 'candidate-block' });
  const candidateSelect = Object.assign(document.createElement('select'), { className: 'work-account' });
  candidateSelect.dataset.workCandidate = '';
  candidateSelect.setAttribute('aria-label', 'Candidate for Generation, Apply and Auto Apply');
  candidateSelect.add(new Option('All accounts', ''));
  const candidateSummary = Object.assign(document.createElement('div'), { className: 'candidate-summary' });
  candidateBlock.append(
    Object.assign(document.createElement('span'), { className: 'candidate-label', textContent: 'Candidate' }),
    candidateSelect,
    candidateSummary,
  );
  workGroup.append(candidateBlock);
  const candidate = { select: candidateSelect, accounts: [], loaded: false };
  // Tools sit in a two-column grid after their heading; who is signed in sits beside Sign Out.
  const toolsGrid = Object.assign(document.createElement('div'), { className: 'tools-grid' });
  // (2026-12-23, the Manager's pick) The Custom card's footer: Bulk add (only when Super Admin turned it on for the
  // Manager) on the left, the Easy Apply list on the right; alone, the list fills the footer.
  const customFoot = Object.assign(document.createElement('div'), { className: 'custom-foot' });
  const who = Object.assign(document.createElement('div'), { className: 'who', hidden: true });
  const whoAvatar = Object.assign(document.createElement('span'), { className: 'who-avatar' });
  const whoName = Object.assign(document.createElement('span'), { className: 'who-name' });
  const whoRole = Object.assign(document.createElement('span'), { className: 'who-role' });
  const whoText = Object.assign(document.createElement('span'), { className: 'who-text' });
  whoText.append(whoName, whoRole);
  who.append(whoAvatar, whoText);
  menuFoot.append(who);
  const TOOL_ACTIONS = ['text_highlights', 'page_exclusions', 'auto_apply_custom_urls', 'apply_pdf_folder'];
  for (const [action, label, icon, className] of actions) {
    if (!label) {
      const heading = document.createElement('div');
      heading.className = 'label-top';
      heading.textContent = action;
      menuList.appendChild(heading);
      if (action === 'Tools') menuList.appendChild(toolsGrid);
      continue;
    }
    const button = document.createElement('button');
    button.className = `action ${className}${['get_jd', 'generation', 'apply', 'auto_apply'].includes(action) ? ' work-mode' : ''}`;
    if (TOOL_ACTIONS.includes(action)) button.title = label;
    button.type = 'button';
    button.dataset.action = action;
    if (action === 'apply_pdf_folder' || action === 'bulk_add') button.hidden = true;
    button.setAttribute('aria-label', label);
    const iconElement = document.createElement('span');
    iconElement.className = 'action-icon';
    setIcon(iconElement, icon);
    const labelElement = document.createElement('span');
    labelElement.textContent = label;
    const tag = document.createElement('span');
    tag.className = 'action-tag';
    const detail = document.createElement('span');
    detail.className = 'action-detail';
    button.append(iconElement, labelElement, tag, detail);
    if (action === 'custom') {
      // Custom: a pasted JD (Easy Apply, Djinni, or a recruiter's message): its form and its cards, here.
      const row = document.createElement('div');
      row.className = 'row custom-row';
      const form = Object.assign(document.createElement('div'), { className: 'custom-form', hidden: true });
      const cards = Object.assign(document.createElement('div'), { className: 'custom-cards' });
      // (2026-12-03) The Easy Apply and djinni jobs as a full page of the QTS site, in a new tab.
      const listLink = Object.assign(document.createElement('button'), { type: 'button', className: 'custom-list-link job-tile', title: 'Open the Easy Apply and djinni list in a new tab' });
      const listIcon = Object.assign(document.createElement('span'), { className: 'pick-icon' });
      setIcon(listIcon, 'pick_list');
      // (2026-12-10 redesign) An icon tile, the name with a short line under it, and an arrow chip.
      listIcon.className = 'pick-icon custom-list-icon';
      // (2026-12-23, the Manager) Half of the card's footer now: a short name, no line under it.
      const listWords = Object.assign(document.createElement('span'), { className: 'custom-list-words job-tile-words' });
      listWords.append(Object.assign(document.createElement('span'), { className: 'custom-list-name job-tile-name', textContent: 'Easy Apply list' }));
      listLink.append(listIcon, listWords, Object.assign(document.createElement('span'), { className: 'custom-list-go', textContent: '↗' }));
      listLink.addEventListener('click', () => openEasyApplyPage(easyPin.candidateId || ''));
      // (2026-12-10, the user) Easy Apply / Djinni / Message (a recruiter's message) as radio options on one line
      // under the row's title: choosing one opens the form for that kind (and switches it while open); Close clears it.
      const kinds = Object.assign(document.createElement('div'), { className: 'custom-kinds custom-kind-radios' });
      kinds.setAttribute('role', 'radiogroup');
      kinds.setAttribute('aria-label', 'New custom job');
      const radios = [['easy_apply', 'Easy Apply'], ['djinni', 'Djinni'], ['recruiter', 'Message']].map(([value, text]) => {
        const option = Object.assign(document.createElement('label'), { className: 'custom-kind-option' });
        option.dataset.kind = value;
        const radio = Object.assign(document.createElement('input'), { type: 'radio', name: 'qts-custom-kind', value });
        radio.addEventListener('change', () => { if (radio.checked) chooseCustomKind(value); });
        // The option already chosen, clicked again: the form closes (there is no Close chip).
        option.addEventListener('click', (event) => {
          if (!custom.open || customDraft.kind !== value || !radio.checked) return;
          event.preventDefault();
          toggleCustomForm();
        });
        option.append(radio, Object.assign(document.createElement('span'), { textContent: text }));
        kinds.append(option);
        return radio;
      });
      // (2026-12-10, the user: redesigned, nothing unneeded) One header: the icon, "Custom" and, while the
      // form is open, Close; the options under the title. Then the form, the list link, the message cards.
      // The row's button (data-action "custom", runAction) is that Close chip; the counts are gone: the
      // Easy Apply and djinni jobs are on the list page, and a message's job has its own card.
      button.className = 'custom-close';
      button.replaceChildren('Close');
      button.setAttribute('aria-label', 'Close the custom job form');
      button.hidden = true;
      const head = Object.assign(document.createElement('div'), { className: 'custom-head' });
      // (2026-12-10, the user: no "Custom" title; the options sit beside the icon.)
      head.append(iconElement, kinds, button);
      customFoot.append(listLink);
      row.append(head, form, cards, customFoot);
      customUi = { row, button, form, cards, radios };
      menuList.appendChild(row);
      continue;
    }
    if (['get_jd', 'generation', 'apply', 'auto_apply'].includes(action)) {
      // A work row: its button, then a list under it (the applications waiting, for Apply).
      const row = document.createElement('div');
      row.className = 'row';
      const sub = document.createElement('div');
      sub.className = 'action-sub';
      sub.dataset.subFor = action;
      sub.hidden = true;
      row.append(button, sub);
      if (WORK_MODES.includes(action)) {
        // The mode's ready count (kept for the code that reads it; shown only on Pick jobs since 2026-12-03).
        labelElement.append(Object.assign(document.createElement('span'), { className: 'ready' }));
        // (2026-12-03, the Manager: one line, modern) [icon] Name ........ [☰ Pick jobs  all 28] [Start]
        // Pick jobs carries the only count. Only the Start button starts (or stops) a run: the card itself
        // no longer reacts to a click, so a click that misses Pick jobs never starts Apply by accident.
        row.classList.add('work-row');
        row.dataset.mode = action;
        button.tabIndex = -1;
        // The status chip (Running, Busy, Failed, Waiting for you) leads the line under the name, so the
        // name's line always has room: [chip] what the mode is doing now.
        const line2 = Object.assign(document.createElement('span'), { className: 'action-line2' });
        line2.append(tag, detail);
        button.append(line2);
        const toggle = Object.assign(document.createElement('button'), { type: 'button', className: 'work-jobs-toggle', disabled: true });
        toggle.dataset.workToggle = action;
        const toggleIcon = Object.assign(document.createElement('span'), { className: 'pick-icon' });
        setIcon(toggleIcon, 'pick_list');
        // (2026-12-05, the Manager) No "Pick jobs" words: the list icon and the count only; the name stays
        // in the hover tip and the aria-label.
        toggle.title = 'Pick jobs';
        const toggleCount = Object.assign(document.createElement('span'), { className: 'pick-count', textContent: '…' });
        toggle.append(toggleIcon, toggleCount);
        const startButton = Object.assign(document.createElement('button'), { type: 'button', className: 'work-start-button', textContent: 'Start', title: `Start ${label}` });
        startButton.setAttribute('aria-label', `Start ${label}`);
        // The card's own click does the work (start, or stop while running); a disabled card ignores it.
        startButton.addEventListener('click', () => { button.click(); startButton.disabled = button.disabled; });
        const panel = Object.assign(document.createElement('div'), { className: 'work-picker', hidden: true });
        panel.dataset.workPicker = action;
        workPickers.set(action, { label, toggle, toggleCount, startButton, panel, open: false, loaded: false, jobs: [], selected: new Set(), version: 0, loading: false });
        toggle.addEventListener('click', () => toggleWorkJobs(action));
        row.replaceChildren(button, toggle, startButton, sub);
        pickView.append(panel);
        workGroup.append(row);
        if (action === 'generation') menuList.appendChild(workGroup);
        continue;
      }
      menuList.appendChild(row);
      continue;
    }
    if (action === 'bulk_add') {
      // Bulk add: the left half of the Custom card's footer (its name only); its paste box opens in that card,
      // in the footer's place, while open.
      button.classList.add('job-tile');
      labelElement.className = 'job-tile-words';
      labelElement.replaceChildren(Object.assign(document.createElement('span'), { className: 'job-tile-name', textContent: label }));
      customFoot.prepend(button);
      bulkUi = buildBulkBox(customUi?.row || customFoot);
      continue;
    }
    (action === 'session' ? menuFoot : TOOL_ACTIONS.includes(action) ? toolsGrid : menuList).appendChild(button);
  }
  // The Tools heading shows only when one of its tools does.
  const toolsHeading = [...menuList.querySelectorAll('.label-top')].find((heading) => heading.textContent === 'Tools');
  setIcon(pickBack, 'back');

  // The accounts once, with every mode's ready count (one request, cached briefly).
  async function loadWorkAccounts() {
    const cached = accountsRequest;
    if (cached && (cached.expiresAt === Infinity || cached.expiresAt > Date.now())) return cached.promise;
    const version = accountsVersion;
    const select = candidate.select;
    const previous = select.value;
    select.replaceChildren(new Option('Loading accounts…', ''));
    select.options[0].disabled = true;
    // The "N ready" counts shimmer until the accounts arrive (or fail).
    candidate.loading = true;
    renderCandidate();
    const entry = { promise: null, expiresAt: Infinity };
    const request = (async () => {
      const [reply, stored] = await Promise.all([
        chrome.runtime.sendMessage({ type: 'QTS_WORK_ITEMS', mode: 'all' }),
        chrome.storage.local.get([WORK_CANDIDATE_KEY]).catch(() => ({})),
      ]);
      if (version !== accountsVersion) return;
      if (!reply?.ok) throw new Error(reply?.error || 'Could not load accounts.');
      candidate.accounts = Array.isArray(reply.accounts) ? reply.accounts : [];
      candidate.loaded = true;
      candidate.loading = false;
      select.replaceChildren(new Option(candidate.accounts.length ? 'All accounts' : 'No accounts', ''));
      for (const [categoryName, accounts] of accountGroups(candidate.accounts)) {
        const group = document.createElement('optgroup');
        group.label = categoryName;
        for (const account of accounts) {
          const ready = WORK_MODES.some((mode) => readyCount(account, mode) > 0);
          const option = accountOption(account);
          if (!ready) option.append(' — nothing ready');
          option.title = `${categoryName} · ${option.textContent}`;
          option.disabled = !ready;
          group.appendChild(option);
        }
        select.appendChild(group);
      }
      const wanted = previous || (typeof stored?.[WORK_CANDIDATE_KEY] === 'string' ? stored[WORK_CANDIDATE_KEY] : '');
      select.value = wanted;
      if (select.value !== wanted || select.selectedOptions[0]?.disabled) select.value = '';
      if (select.value !== previous) resetWorkPickers();
      entry.expiresAt = Date.now() + WORK_ACCOUNTS_CACHE_TTL_MS;
      renderCandidate();
    })().catch((error) => {
      if (version !== accountsVersion) return;
      if (accountsRequest === entry) accountsRequest = null;
      candidate.loading = false;
      select.replaceChildren(new Option('Could not load accounts — focus to retry', ''));
      select.options[0].disabled = true;
      renderCandidate();
      showToast(error.message, 'error');
      throw error;
    });
    entry.promise = request;
    accountsRequest = entry;
    return request;
  }

  // The accounts grouped under each account's category (A–Z), by name within it.
  function accountGroups(accounts) {
    const groups = new Map();
    for (const account of accounts) {
      const categoryName = account.categoryName || 'Global';
      if (!groups.has(categoryName)) groups.set(categoryName, []);
      groups.get(categoryName).push(account);
    }
    const byName = (a, b) => String(a.name || '').localeCompare(String(b.name || ''));
    return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([name, list]) => [name, list.sort(byName)]);
  }

  // One account as a dropdown option: Candidate Name · Label (the category is the group); a missing
  // label is left out. The label is its own chip, coloured as the Manager set it; " · " shows only as
  // plain text (older Chrome).
  function accountOption(account) {
    const option = new Option('', account.id);
    option.append(account.name || '');
    if (account.category) {
      option.append(Object.assign(document.createElement('span'), { className: 'account-sep', textContent: ' · ' }),
        labelChip(account.category, account.categoryColor));
    }
    return option;
  }

  // A label chip in the Manager's colour, with black or white text, whichever reads better on it.
  function labelChip(text, color) {
    const background = /^#[0-9a-f]{6}$/i.test(color || '') ? color : '#334155';
    const [r, g, b] = [1, 3, 5].map((offset) => {
      const channel = parseInt(background.slice(offset, offset + 2), 16) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    const chip = Object.assign(document.createElement('span'), { className: 'account-label', textContent: text });
    chip.style.backgroundColor = background;
    chip.style.color = 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? '#000000' : '#ffffff';
    return chip;
  }

  function readyCount(account, mode) {
    return Number(account?.counts?.[mode]) || 0;
  }

  // (2026-12-24, the Manager) Fresh ready counts, brought with Today's counts: each mode's "all N" moves
  // while Auto Apply works. An account missing from them has nothing ready now (blocked, or no category).
  function applyReadyCounts(ready) {
    if (!candidate.loaded) return;
    let changed = false;
    for (const account of candidate.accounts) {
      const fresh = ready[account.id] || {};
      const counts = Object.fromEntries(WORK_MODES.map((mode) => [mode, Number(fresh[mode]) || 0]));
      if (WORK_MODES.some((mode) => readyCount(account, mode) !== counts[mode])) {
        account.counts = { ...account.counts, ...counts };
        changed = true;
      }
    }
    if (changed) renderCandidate();
  }

  // (2026-12-24) An Auto Apply job ended: a submitted one leaves the job lists already opened (their
  // "all N" counts the list), and Today's counts, with the ready counts, are asked again. Only the tab
  // being looked at reacts (a hidden tab's panel is inactive), and the panel asks at most every 5 s.
  function autoApplyJobEnded(run) {
    if (run?.submitted === true && run.jobId) {
      for (const mode of ['apply', 'auto_apply']) {
        const picker = workPickers.get(mode);
        if (!picker?.loaded || !picker.jobs.some((job) => job.id === run.jobId)) continue;
        picker.jobs = picker.jobs.filter((job) => job.id !== run.jobId);
        picker.selected.delete(run.jobId);
        updateWorkPicker(mode);
      }
    }
    refreshDailyCounts();
  }

  function chosenAccount() {
    return candidate.accounts.find((account) => account.id === candidate.select.value) || null;
  }

  // ---- Custom: a pasted JD with no job page (Easy Apply, or a recruiter's message) ----
  // + New opens the form here; Generate résumé saves the job (pinned to this Chrome, made here
  // first) and the form closes into a card; the card's Submitted saves the bid, Give back removes it.
  const customDraft = { kind: 'easy_apply', candidateId: '', title: '', company: '', description: '', url: '', note: '' };
  // mode: the Manager's Get JD matching ("gemini": Easy Apply's AI picks the Applying candidates, as
  // Get JD does; anything else: the Manager picks the account). result: the last AI check's answer.
  const custom = { open: false, jobs: [], busy: false, error: '', notice: '', result: '', loaded: false, armed: '', timer: null, mode: '' };
  const customSend = (body) => chrome.runtime.sendMessage({ type: 'QTS_CUSTOM', ...body }).catch(() => null);
  // The Djinni button (2026-12-10): a djinni.co job, made like Easy Apply, for the candidates marked Live on
  // Djinni (People › Djinni); QTS saves it as an Easy Apply job with its djinni.co address.
  const handApplied = () => customDraft.kind === 'easy_apply' || customDraft.kind === 'djinni';
  const DJINNI_URL = /^https?:\/\/([a-z0-9-]+\.)*djinni\.co(\/|$)/i;
  // (2026-12-10, the Manager) Easy Apply and Djinni always find their candidates with the AI (Groq first),
  // whether or not Gemini matching is on for this Manager; Message is one chosen candidate, no AI.
  const easyApplyWithAi = () => handApplied();

  function chooseCustomKind(value) {
    closeBulkBox({ clear: true });
    customDraft.kind = value;
    if (!custom.open) { toggleCustomForm({ focusForm: false }); customToTop(); return; }
    custom.error = '';
    renderCustomForm();
    customToTop();
  }

  // (2026-12-10, the Manager) A radio clicked: the Custom row (radios + form) scrolls to the panel's top.
  function customToTop() {
    const row = customUi?.row;
    if (!row || row.hidden) return;
    requestAnimationFrame(() => {
      // Too little below the form to scroll that far (a short form, the end of the list): room is
      // added under the list while the form is open, so the row always reaches the top.
      menuList.style.paddingBottom = '';
      const top = Math.max(0, row.getBoundingClientRect().top - menuList.getBoundingClientRect().top + menuList.scrollTop - 8);
      const short = top - (menuList.scrollHeight - menuList.clientHeight);
      if (short > 0) {
        const base = parseFloat(getComputedStyle(menuList).paddingBottom) || 0;
        menuList.style.paddingBottom = `${base + short}px`;
      }
      menuList.scrollTo({ top, behavior: 'smooth' });
    });
  }

  // Bulk add (2026-12-23, the Manager's design): the button opens a paste box in the panel; Scan reads the links
  // and shows them on the Bulk add page (one tab only: an open one comes forward); Cancel brings the button back.
  // (2026-12-23) row is the Custom card: open, the box takes the footer's place; Cancel brings the footer back.
  // One thing open at a time: the box closes the Easy Apply / Djinni / Message form, and choosing one closes the box.
  function buildBulkBox(row) {
    const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
    const icon = el('span', { className: 'bulk-box-icon' });
    setIcon(icon, 'bulk_add');
    const count = el('span', { className: 'bulk-box-count', textContent: '0 links' });
    const input = el('textarea', { className: 'custom-input bulk-box-input', placeholder: 'https://jobs.example.com/…\nhttps://boards.greenhouse.io/…', spellcheck: false });
    input.setAttribute('aria-label', 'Job links');
    const error = el('div', { className: 'custom-error bulk-box-error', role: 'alert' });
    const cancel = el('button', { type: 'button', className: 'custom-btn bulk-box-cancel', textContent: 'Cancel' });
    const scan = el('button', { type: 'button', className: 'custom-btn primary bulk-box-scan', textContent: 'Scan' });
    const box = el('div', { className: 'bulk-box', hidden: true },
      el('div', { className: 'bulk-box-head' }, icon,
        el('span', { className: 'bulk-box-words' }, el('span', { className: 'bulk-box-name', textContent: 'Bulk add' }), el('span', { className: 'bulk-box-hint', textContent: 'Paste job links, one per line (up to 50)' })),
        count),
      input, error, el('div', { className: 'bulk-box-actions' }, cancel, scan));
    row.append(box);
    // The same job counts once: tracking tags, # parts and a trailing slash do not make a new link (as Bulk add reads them).
    const TRACKING = /^(utm_\w+|gh_src|source|src|ref|referrer|lever-source|lever-origin|trk|trackingid|refid|mc_\w+|fbclid|gclid|origin|coref|applysourceoverride)$/i;
    const linkKey = (raw) => {
      try {
        const url = new URL(raw.replace(/[).;\]]+$/, ''));
        url.hash = '';
        for (const key of [...url.searchParams.keys()]) if (TRACKING.test(key)) url.searchParams.delete(key);
        if (/ashbyhq\.com$/i.test(url.hostname)) url.pathname = url.pathname.replace(/\/application\/?$/, '');
        url.pathname = url.pathname.replace(/\/+$/, '') || '/';
        return url.hostname.toLowerCase() + url.pathname + url.search;
      } catch { return null; }
    };
    const links = () => new Set((input.value.match(/https?:\/\/[^\s<>"'`,]+/gi) || []).map(linkKey).filter(Boolean)).size;
    // More than 50 links: warned, and Scan stays off until the Manager removes some (the Manager's choice, 2026-12-23).
    const MAX = 50;
    const showCount = () => {
      const n = links();
      const over = n > MAX;
      count.textContent = over ? `${n} links · max ${MAX}` : `${n} link${n === 1 ? '' : 's'}`;
      count.classList.toggle('on', n > 0 && !over);
      count.classList.toggle('over', over);
      scan.disabled = over;
      error.classList.toggle('warn', over);
      error.textContent = over ? `Only ${MAX} links can be scanned at once. Remove ${n - MAX}, then Scan; paste the rest in a second Scan.` : '';
    };
    input.addEventListener('input', showCount);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { event.stopPropagation(); closeBulkBox({ clear: true }); }
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) scan.click();
    });
    // Cancel empties the box: Bulk add opens empty again.
    cancel.addEventListener('click', () => closeBulkBox({ clear: true }));
    scan.addEventListener('click', async () => {
      if (!links()) { error.textContent = 'Paste at least one job link.'; input.focus(); return; }
      if (links() > MAX) { showCount(); return; }
      scan.disabled = true; scan.textContent = 'Scanning…';
      const response = await chrome.runtime.sendMessage({ type: 'QTS_BULK_ADD_SCAN', text: input.value }).catch(() => null);
      scan.textContent = 'Scan'; showCount();
      if (!response?.ok) { error.textContent = response?.error || 'Bulk add could not start.'; return; }
      closeBulkBox({ clear: true });
      setOpen(false);
    });
    return { row, box, input, count, error, scan };
  }
  function openBulkBox() {
    if (!bulkUi) return;
    if (custom.open) toggleCustomForm({ focusForm: false });
    bulkUi.row.classList.add('bulk-open');
    bulkUi.box.hidden = false;
    setTimeout(() => {
      bulkUi.box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      bulkUi.input.focus({ preventScroll: true });
    }, 0);
  }
  function closeBulkBox({ clear = false } = {}) {
    if (!bulkUi) return;
    bulkUi.row.classList.remove('bulk-open');
    bulkUi.box.hidden = true;
    bulkUi.error.textContent = '';
    if (clear) {
      bulkUi.input.value = ''; bulkUi.count.textContent = '0 links'; bulkUi.count.classList.remove('on', 'over');
      bulkUi.scan.disabled = false; bulkUi.error.classList.remove('warn');
    }
  }

  function toggleCustomForm({ focusForm = true } = {}) {
    if (!customUi) return;
    custom.open = !custom.open;
    custom.accountCancelled = false;
    if (!custom.open) menuList.style.paddingBottom = '';
    custom.error = '';
    renderCustom();
    if (custom.open && focusForm) setTimeout(() => customUi.form.querySelector('textarea')?.focus({ preventScroll: true }), 0);
    // The accounts again (at most every 30 s): a LinkedIn status changed in People counts at once.
    if (custom.open) loadWorkAccounts().then(() => { if (custom.open) renderCustomForm(); }).catch(() => {});
    if (custom.open) {
      customSend({ op: 'mode' }).then((reply) => {
        const mode = reply?.ok && reply.mode ? reply.mode : 'manual';
        if (mode !== custom.mode) { custom.mode = mode; if (custom.open) renderCustomForm(); }
      });
    }
    loadCustomJobs();
  }

  async function loadCustomJobs({ timed = false } = {}) {
    // (timed: the cards' own refresh, which the worker skips while the Manager is away from the PC.)
    const reply = await customSend({ op: 'list', ...(timed ? { timed: true } : {}) });
    if (reply?.ok) {
      custom.jobs = reply.jobs || [];
      custom.loaded = true;
      if (reply.notice) custom.notice = reply.notice;
      else if (reply.generation === 'waiting') custom.notice = 'Waiting: a Chrome running Generation writes it first; otherwise Generation starts here when Apply / Auto Apply stops.';
    }
    // Only the cards and the row's counts: the form is left alone, so a JD being typed keeps its
    // place and focus while the cards update.
    renderCustomCardsOnly();
    // While a résumé is being made, the cards look again (only with the panel shown): every minute for
    // one this Chrome makes, every 5 minutes for one made in another Chrome (2026-11-28: every 8 s for
    // all, which kept the database awake). A failed one waits for the server's retry.
    clearTimeout(custom.timer);
    const pending = custom.jobs.filter((job) => !job.ready && job.generationStatus !== 'failed');
    if (pending.length) {
      const every = pending.some((job) => job.here !== false) ? 60_000 : 5 * 60_000;
      custom.timer = setTimeout(() => { if (launcher.classList.contains('open')) loadCustomJobs({ timed: true }); }, every);
    }
  }

  function customField(label, node) {
    const wrap = Object.assign(document.createElement('label'), { className: 'custom-field' });
    wrap.append(Object.assign(document.createElement('span'), { textContent: label }), node);
    return wrap;
  }
  function customInput(key, placeholder, multiline = false) {
    const node = document.createElement(multiline ? 'textarea' : 'input');
    if (!multiline) node.type = 'text';
    node.className = 'custom-input';
    node.placeholder = placeholder;
    node.value = customDraft[key];
    node.addEventListener('input', () => { customDraft[key] = node.value; });
    return node;
  }
  const customButton = (text, className, onClick) => {
    const node = Object.assign(document.createElement('button'), { type: 'button', className: `custom-btn ${className}`.trim(), textContent: text });
    node.disabled = custom.busy;
    node.addEventListener('click', onClick);
    return node;
  };

  function renderCustomForm() {
    const form = customUi.form;
    form.hidden = !custom.open;
    form.replaceChildren();
    custom.readyBox = null;
    // The row's options: the open form's kind chosen, none while it is closed.
    for (const radio of customUi.radios) {
      radio.checked = custom.open && radio.value === customDraft.kind;
      radio.disabled = custom.busy;
    }
    if (!custom.open) return;
    // The account this job is for: its own choice here (the one chosen at the top, when there is one).
    if (!candidate.loaded) loadWorkAccounts().then(() => { if (custom.open) renderCustomForm(); }).catch(() => {});
    // By the LinkedIn signal the Manager sets in People: Easy Apply lists the "Applying" accounts, a
    // recruiter message the "Live" and "Applying" (Easy Apply) ones (2026-12-05; Live only before); a
    // server too old to send the status lists them all. Djinni: the accounts marked Live on Djinni.
    const djinni = customDraft.kind === 'djinni';
    const sendsStatus = candidate.accounts.some((entry) => typeof (djinni ? entry.djinniStatus : entry.linkedinStatus) === 'string');
    const wantedStatuses = customDraft.kind === 'easy_apply' ? ['applying'] : ['live', 'applying'];
    const offered = !sendsStatus ? candidate.accounts
      : djinni ? candidate.accounts.filter((entry) => entry.djinniStatus === 'live')
        : candidate.accounts.filter((entry) => wantedStatuses.includes(entry.linkedinStatus));
    // (A Message account cancelled by hand stays unchosen: not the panel's account again.)
    if ((!customDraft.candidateId && !custom.accountCancelled) || (customDraft.candidateId && !offered.some((entry) => entry.id === customDraft.candidateId))) {
      const chosen = chosenAccount();
      customDraft.candidateId = chosen && offered.some((entry) => entry.id === chosen.id) ? chosen.id : '';
    }
    // No account with the status this kind needs (LinkedIn Applying / Live, Djinni Live).
    const noneApplying = candidate.loaded && sendsStatus && !offered.length;
    // Easy Apply with the AI: the AI checks the chosen Applying candidate only, or every Applying
    // candidate ("All Applying candidates"), as Get JD does; the job is saved for each one it matches.
    // (Until the mode is known, no list shows.)
    const aiPicks = easyApplyWithAi();
    if (true) {
      // The same dropdown as the panel's account list: grouped by category, each label as a chip,
      // and the chosen account's label colour as the accent on its left.
      const accountSelect = Object.assign(document.createElement('select'), { className: 'work-account custom-account' });
      accountSelect.append(Object.assign(new Option(!candidate.loaded ? 'Loading accounts…'
        : noneApplying ? (djinni ? 'No account is Live on Djinni (Candidates › Djinni)'
          : `No account is set to ${customDraft.kind === 'easy_apply' ? 'Easy Apply' : 'Live or Easy Apply'} (Candidates › LinkedIn)`)
          : aiPicks ? (djinni ? 'All Djinni Live candidates' : 'All Applying candidates')
            // Message (2026-12-10, the Manager): one candidate must be chosen; once chosen, this first
            // line cancels the choice.
            : customDraft.kind === 'recruiter' && customDraft.candidateId ? '✕ Cancel (no account)' : 'Choose an account…', ''),
        { disabled: (!aiPicks && !(customDraft.kind === 'recruiter' && customDraft.candidateId)) || !candidate.loaded || noneApplying }));
      for (const [categoryName, accounts] of accountGroups(offered)) {
        const group = document.createElement('optgroup');
        group.label = categoryName;
        for (const entry of accounts) {
          const option = accountOption(entry);
          option.title = `${categoryName} · ${option.textContent}`;
          group.append(option);
        }
        accountSelect.append(group);
      }
      accountSelect.value = customDraft.candidateId;
      const accent = () => {
        const chosen = offered.find((entry) => entry.id === accountSelect.value);
        const color = /^#[0-9a-f]{6}$/i.test(chosen?.categoryColor || '') ? chosen.categoryColor : '';
        accountSelect.classList.toggle('labelled', Boolean(color));
        accountSelect.style.borderLeftColor = color;
      };
      accent();
      accountSelect.addEventListener('change', () => {
        customDraft.candidateId = accountSelect.value;
        accent();
        // Message: the first line reads Cancel while one is chosen, Choose… when none is.
        custom.accountCancelled = !accountSelect.value;
        if (customDraft.kind === 'recruiter') { renderCustomForm(); return; }
        renderCustomReady();
        // An Easy Apply (or Djinni) candidate chosen: their list is pinned on every page until ✕ (2026-12-01).
        if (handApplied() && accountSelect.value) pinEasyApply(accountSelect.value);
      });
      form.append(customField('Account', accountSelect));
      // The chosen candidate's jobs of this kind whose résumé is made: ready to apply, with the PDFs'
      // full paths and the cover letter (kept fresh by every card refresh).
      // (2026-12-10, the Manager) Not shown any more: ready jobs are on the Easy Apply page.
      custom.readyBox = null;
    } else custom.readyBox = null;
    // (2026-12-10) The switched-off "Read this page" button is removed (the user's request): paste the job.
    form.append(customField('Job description', customInput('description', 'Paste the job description', true)));
    const names = Object.assign(document.createElement('div'), { className: 'custom-pair' });
    // With the AI, title and company may stay empty: it reads them from the job description.
    names.append(
      customField('Title', customInput('title', aiPicks ? 'Optional: the AI reads it' : 'Senior DevOps Engineer')),
      customField('Company', customInput('company', aiPicks ? 'Optional: the AI reads it' : 'Compuco')),
    );
    form.append(names);
    if (customDraft.kind === 'easy_apply') form.append(customField('Easy Apply URL', customInput('url', 'https://www.linkedin.com/jobs/view/…')));
    if (djinni) form.append(customField('Djinni job URL', customInput('url', 'https://djinni.co/jobs/…')));
    form.append(customField('Note', customInput('note', customDraft.kind === 'recruiter' ? 'Recruiter, where, what they asked…' : 'Optional')));
    if (custom.error) form.append(Object.assign(document.createElement('div'), { className: 'custom-error', textContent: custom.error }));
    if (custom.result) form.append(Object.assign(document.createElement('div'), { className: 'custom-notice', textContent: custom.result }));
    const buttons = Object.assign(document.createElement('div'), { className: 'custom-buttons' });
    const waitingForMode = false;
    const primary = aiPicks
      ? customButton(custom.busy ? 'Checking…' : 'Find candidates', 'primary', () => matchEasyApplyJob())
      : customButton(custom.busy ? 'Saving…' : 'Generate résumé', 'primary', () => createCustomJob());
    if (waitingForMode || (aiPicks && noneApplying)) primary.disabled = true;
    buttons.append(
      customButton('Cancel', '', () => { custom.open = false; custom.error = ''; custom.result = ''; renderCustom(); }),
      primary,
    );
    form.append(buttons);
  }

  // Easy Apply with the AI: the normal Get JD check on the pasted job, with the Applying candidates
  // only; its matches are saved and made at once, and the form closes into their cards.
  // The Djinni button with another site's address would be saved as a LinkedIn Easy Apply job: stopped here.
  function djinniUrlMissing() {
    if (customDraft.kind !== 'djinni' || DJINNI_URL.test(customDraft.url.trim())) return false;
    custom.error = 'Paste the djinni job address (https://djinni.co/jobs/…).';
    renderCustom();
    return true;
  }

  async function matchEasyApplyJob() {
    if (custom.busy || djinniUrlMissing()) return;
    custom.busy = true;
    custom.error = '';
    custom.result = '';
    renderCustom();
    // candidateId: the chosen Applying candidate only; "" (All Applying candidates): every one.
    const reply = await customSend({ op: 'match', job: { ...customDraft } });
    custom.busy = false;
    if (!reply?.ok) {
      custom.error = reply?.error || 'Could not reach QTS. Try again.';
      renderCustom();
      return;
    }
    custom.jobs = reply.jobs || custom.jobs;
    if (reply.saved > 0) {
      // (Saved for the one chosen candidate: their list is pinned; "All Applying candidates" leaves it.)
      if (customDraft.candidateId) pinEasyApply(customDraft.candidateId);
      // Saved: the form empties and closes into the new cards; the next job can start at once.
      Object.assign(customDraft, { title: '', company: '', description: '', url: '', note: '' });
      custom.open = false;
      custom.notice = reply.notice || (reply.generation === 'waiting'
        ? 'Waiting: a Chrome running Generation writes it first; otherwise Generation starts here when Apply / Auto Apply stops.' : '');
      showToast(reply.message, 'success');
    } else {
      // Nothing saved (no match, or all had it): the form stays, with the AI's answer.
      custom.result = reply.message || (customDraft.kind === 'djinni' ? 'No Djinni Live candidate matches this job.' : 'No Applying candidate matches this job.');
    }
    renderCustom();
    loadCustomJobs();
  }

  async function readCustomPage() {
    if (custom.reading) return;
    custom.reading = true;
    custom.error = '';
    renderCustom();
    const reply = await customSend({ op: 'read_page' });
    custom.reading = false;
    if (reply?.ok && reply.job) {
      // Only what was found is written; anything already typed by hand stays when the page lacks it.
      for (const key of ['description', 'title', 'company', 'url']) {
        if (reply.job[key]) customDraft[key] = reply.job[key];
      }
      if (customDraft.description.length < 50) custom.error = 'Only part of the job was found: paste the job description.';
    } else {
      custom.error = reply?.error || 'Could not read this page. Paste the job description instead.';
    }
    renderCustom();
  }

  async function createCustomJob() {
    const account = candidate.accounts.find((entry) => entry.id === customDraft.candidateId);
    if (!account) { custom.error = 'Choose the account for this job.'; renderCustom(); return; }
    if (djinniUrlMissing()) return;
    // One Message job per candidate at a time (the Manager, 2026-12-10; the server checks it too).
    if (customDraft.kind === 'recruiter' && custom.jobs.some((job) => job.kind === 'recruiter' && job.candidateId === account.id)) {
      custom.error = 'Not saved: this candidate already has a Message job. Click Submitted or Give back on it first.';
      renderCustom();
      return;
    }
    custom.busy = true;
    custom.error = '';
    renderCustom();
    const reply = await customSend({ op: 'create', job: { ...customDraft, candidateId: account.id } });
    custom.busy = false;
    if (!reply?.ok) {
      custom.error = reply?.error || 'Could not reach QTS. Try again.';
      renderCustom();
      return;
    }
    // Saved: the form empties and closes into its card; the next one can start at once.
    // (An Easy Apply or Djinni job: its candidate's list is pinned, showing it being made, 2026-12-01.)
    if (handApplied()) pinEasyApply(account.id);
    Object.assign(customDraft, { title: '', company: '', description: '', url: '', note: '' });
    custom.open = false;
    custom.jobs = reply.jobs || custom.jobs;
    custom.notice = reply.notice || (reply.generation === 'waiting' ? 'Waiting: a Chrome running Generation writes it first; otherwise Generation starts here when Apply / Auto Apply stops.' : '');
    renderCustom();
    loadCustomJobs();
  }

  async function customJobAction(job, op) {
    custom.busy = true;
    renderCustom();
    const reply = await customSend({ op, jobId: job.id });
    custom.busy = false;
    if (reply?.ok) {
      custom.jobs = reply.jobs || [];
      custom.notice = reply.notice || '';
      showToast(op === 'submitted' ? `Bid saved: ${job.company} · ${job.title}` : `Removed: ${job.company} · ${job.title}`, 'success');
    } else showToast(reply?.error || 'Could not reach QTS. Try again.', 'error');
    renderCustom();
  }

  function renderCustomCards() {
    const cards = customUi.cards;
    cards.replaceChildren();
    if (custom.notice) cards.append(Object.assign(document.createElement('div'), { className: 'custom-notice', textContent: custom.notice }));
    // (2026-12-10, the Manager) Easy Apply and djinni jobs are handled on the Easy Apply page ("Easy Apply &
    // djinni list"), so the panel shows no cards for them; only a recruiter message's jobs, which that page
    // does not list, keep their card here. A candidate pinned for Easy Apply: only their own.
    const pinned = easyPin.candidateId;
    for (const job of custom.jobs.filter((entry) => entry.kind === 'recruiter' && (!pinned || entry.candidateId === pinned))) {
      const card = Object.assign(document.createElement('div'), { className: `custom-card${job.ready ? ' ready' : ''}` });
      const head = Object.assign(document.createElement('div'), { className: 'custom-card-head' });
      head.append(
        Object.assign(document.createElement('span'), { className: 'custom-card-title', textContent: `${job.company} · ${job.title}`, title: job.note || '' }),
        Object.assign(document.createElement('span'), { className: 'custom-kind', textContent: job.kind === 'recruiter' ? 'Recruiter' : 'Easy Apply' }),
      );
      // The account's name in bold, so each card's candidate is seen at a glance; the note after it.
      const who = Object.assign(document.createElement('div'), { className: 'custom-card-who', title: job.candidate + (job.note ? ` · ${job.note}` : '') });
      who.append(Object.assign(document.createElement('strong'), { className: 'custom-card-name', textContent: job.candidate }));
      if (job.note) who.append(document.createTextNode(` · ${job.note}`));
      card.append(head, who);
      // Every Chrome shows every custom job: one pasted in another Chrome says where.
      const madeIn = job.madeIn ? ` · made in ${job.madeIn}` : '';
      const status = job.ready ? `Résumé ready${madeIn}`
        : job.generationStatus === 'failed' ? `Résumé failed${job.generationError ? `: ${job.generationError}` : ''}${madeIn}`
          : job.makingIn ? `Making the résumé in ${job.makingIn}…${madeIn}` : `Making the résumé…${madeIn}`;
      card.append(Object.assign(document.createElement('div'), { className: `custom-card-status${job.ready ? ' good' : job.generationStatus === 'failed' ? ' bad' : ''}`, textContent: status }));
      const buttons = Object.assign(document.createElement('div'), { className: 'custom-buttons' });
      if (job.ready && job.resumeFolder) {
        buttons.append(customButton('📁 Path', '', async () => {
          // The folder's full path (from Chrome's downloads), else the short "Downloads\…" form.
          const path = job.resumeFolderPath || `Downloads\\${job.resumeFolder.replace(/\//g, '\\').replace(/\\+$/, '')}`;
          showToast(await copyPlain(path) ? `Copied: ${path}` : 'Could not copy. Try again.', 'info');
        }));
      }
      if (job.ready && job.coverLetterText) {
        buttons.append(customButton('Letter', '', async () => showToast(await copyPlain(job.coverLetterText) ? 'Copied: cover letter' : 'Could not copy. Try again.', 'info')));
      }
      if (job.url) buttons.append(customButton('Open URL', '', () => window.open(job.url, '_blank', 'noopener')));
      if (job.ready) buttons.append(customButton('Submitted', 'primary', () => customJobAction(job, 'submitted')));
      // Give back asks once more (it deletes the job and its résumé PDFs on this PC).
      const sure = custom.armed === job.id;
      buttons.append(customButton(sure ? 'Sure?' : 'Give back', 'danger', () => {
        if (!sure) {
          custom.armed = job.id;
          renderCustom();
          setTimeout(() => { if (custom.armed === job.id) { custom.armed = ''; renderCustom(); } }, 4000);
          return;
        }
        custom.armed = '';
        customJobAction(job, 'remove');
      }));
      card.append(buttons);
      cards.append(card);
    }
  }

  function renderCustom() {
    if (!customUi) return;
    if (!custom.open) menuList.style.paddingBottom = '';
    renderCustomForm();
    renderCustomCardsOnly();
  }

  // "Ready to apply" under the form's chosen candidate: their jobs of this kind (Easy Apply or
  // recruiter message) whose résumé is made, each with the PDFs' full paths (a click copies one), the
  // cover letter, Open URL and Submitted.
  function renderCustomReady() {
    const box = custom.readyBox;
    if (!box) return;
    box.replaceChildren();
    const id = customDraft.candidateId;
    if (!id || !custom.loaded) return;
    const name = candidate.accounts.find((entry) => entry.id === id)?.name || 'this candidate';
    // Djinni jobs are saved as Easy Apply ones: told apart by their djinni.co address.
    const isDjinni = (job) => job.kind === 'djinni' || (job.kind === 'easy_apply' && DJINNI_URL.test(job.url || ''));
    const mine = custom.jobs.filter((job) => job.candidateId === id && (customDraft.kind === 'djinni' ? isDjinni(job)
      : job.kind === customDraft.kind && !isDjinni(job)));
    const ready = mine.filter((job) => job.ready);
    const making = mine.filter((job) => !job.ready && job.generationStatus !== 'failed').length;
    box.append(Object.assign(document.createElement('div'), {
      className: `custom-ready-head${ready.length ? ' good' : ''}`,
      textContent: ready.length ? `Ready to apply for ${name} (${ready.length})`
        : `No job ready to apply for ${name} yet${making ? ` · ${making} being made` : ''}.`,
    }));
    for (const job of ready) {
      const row = Object.assign(document.createElement('div'), { className: 'custom-ready-job' });
      row.append(Object.assign(document.createElement('div'), { className: 'custom-card-title', textContent: `${job.company} · ${job.title}`, title: job.note || '' }));
      const pathLine = (label, path) => {
        if (!path) return;
        const line = Object.assign(document.createElement('button'), { type: 'button', className: 'custom-path', title: `Copy: ${path}` });
        line.append(
          Object.assign(document.createElement('span'), { className: 'custom-path-label', textContent: label }),
          Object.assign(document.createElement('span'), { className: 'custom-path-text', textContent: path }),
        );
        line.addEventListener('click', async () => showToast(await copyPlain(path) ? `Copied: ${path}` : 'Could not copy. Try again.', 'info'));
        row.append(line);
      };
      pathLine('Résumé', job.resumePath || `Downloads\\${String(job.resumeLocalPath || '').replace(/\//g, '\\')}`);
      pathLine('Cover letter', job.coverLetterPath || '');
      if (job.coverLetterText) {
        // The letter's text, folded: opened to read it; Copy letter copies it whole.
        const letter = Object.assign(document.createElement('details'), { className: 'custom-letter' });
        letter.append(
          Object.assign(document.createElement('summary'), { textContent: 'Cover letter text' }),
          Object.assign(document.createElement('div'), { className: 'custom-letter-text', textContent: job.coverLetterText }),
        );
        row.append(letter);
      }
      const buttons = Object.assign(document.createElement('div'), { className: 'custom-buttons' });
      if (job.coverLetterText) {
        buttons.append(customButton('Copy letter', '', async () => showToast(await copyPlain(job.coverLetterText) ? 'Copied: cover letter' : 'Could not copy. Try again.', 'info')));
      }
      if (job.url) buttons.append(customButton('Open URL', '', () => window.open(job.url, '_blank', 'noopener')));
      buttons.append(customButton('Submitted', 'primary', () => customJobAction(job, 'submitted')));
      row.append(buttons);
      box.append(row);
    }
  }

  // ---- The pinned Easy Apply panel (2026-12-01, the Manager) ----
  // Choosing a candidate for Easy Apply (Custom) pins their Easy Apply and djinni jobs, with each résumé's
  // status, on every page of this Chrome until ✕; the header's list switches the candidate. Kept in
  // chrome.storage (every tab follows). Refreshed only in the tab in front, and only while a résumé is
  // still being made (each look is a server call).
  const EASY_PIN_KEY = 'qtsEasyApplyPinV1';
  const EASY_PIN_OFF = true;
  const easyPin = { candidateId: '', name: '', folded: false, jobs: [], loaded: false, armed: '', busy: false, timer: null, lookedAt: 0 };
  const easyPinCard = Object.assign(document.createElement('section'), { className: 'easy-pin', hidden: true });
  easyPinCard.setAttribute('aria-label', 'Easy Apply jobs');
  // At the top of the QTS panel: seen as soon as the panel opens on a page, without scrolling.
  menuList.insertBefore(easyPinCard, menuList.firstChild);
  // Pinned, the QTS panel opens by itself once on each page (its own ✕ or Esc still closes it there).
  let easyPinOpenedHere = false;
  const easyPinSave = () => chrome.storage.local.set({ [EASY_PIN_KEY]: easyPin.candidateId ? { candidateId: easyPin.candidateId, name: easyPin.name, folded: easyPin.folded } : null }).catch(() => {});

  /** Pins a candidate's Easy Apply list (from Custom's account choice or a saved Easy Apply job). */
  function pinEasyApply(candidateId) {
    // (2026-12-10, the Manager) Off: the list is on the extension's Easy Apply page, not pinned in the panel.
    if (EASY_PIN_OFF || !candidateId) return;
    const name = candidate.accounts.find((entry) => entry.id === candidateId)?.name || '';
    if (candidateId === easyPin.candidateId && name === easyPin.name) return;
    Object.assign(easyPin, { candidateId, name, jobs: [], loaded: false, armed: '' });
    easyPinSave();
    renderEasyPin();
    loadEasyPin();
  }

  async function loadEasyPin({ timed = false } = {}) {
    clearTimeout(easyPin.timer);
    const id = easyPin.candidateId;
    if (!id || !launcher.classList.contains('signed-in')) return;
    easyPin.lookedAt = Date.now();
    const reply = await customSend({ op: 'list', candidateId: id, ...(timed ? { timed: true } : {}) });
    if (id !== easyPin.candidateId) return;
    if (reply?.ok) {
      easyPin.jobs = (reply.jobs || []).filter((job) => job.candidateId === id && ['easy_apply', 'djinni'].includes(job.kind));
      easyPin.loaded = true;
    }
    renderEasyPin();
    // Again while a résumé is being made: every minute for one made in this Chrome, else every 5 minutes.
    const pending = easyPin.jobs.filter((job) => !job.ready && job.generationStatus !== 'failed');
    if (pending.length) {
      const every = pending.some((job) => job.here !== false) ? 60_000 : 5 * 60_000;
      easyPin.timer = setTimeout(() => { if (document.visibilityState === 'visible') loadEasyPin({ timed: true }); }, every);
    }
  }

  async function easyPinAction(job, op) {
    easyPin.busy = true;
    renderEasyPin();
    const reply = await customSend({ op, jobId: job.id, candidateId: easyPin.candidateId });
    easyPin.busy = false;
    if (reply?.ok) {
      showToast(op === 'submitted' ? `Bid saved: ${job.company} · ${job.title}` : `Removed: ${job.company} · ${job.title}`, 'success');
      if (reply.notice) showToast(reply.notice, 'info');
      // The Custom cards follow too.
      if (customUi && custom.loaded) loadCustomJobs().catch(() => {});
    } else showToast(reply?.error || 'Could not reach QTS. Try again.', 'error');
    loadEasyPin();
  }

  // (2026-12-03, the Manager) The QTS site's Easy Apply page in a new tab, beside this one, with this candidate
  // (the background knows the site's address).
  function openEasyApplyPage(candidateId) {
    chrome.runtime.sendMessage({ type: 'QTS_OPEN_EASY_APPLY_PAGE', candidateId: candidateId || '' })
      .then((reply) => { if (!reply?.ok) showToast(reply?.error || 'Could not open the list.', 'error'); })
      .catch(() => showToast('Could not open the list. Reload this page and try again.', 'error'));
  }

  function renderEasyPin() {
    const card = easyPinCard;
    const shown = Boolean(easyPin.candidateId) && launcher.classList.contains('signed-in') && active;
    card.hidden = !shown;
    if (!shown) return;
    card.classList.toggle('folded', easyPin.folded);
    card.replaceChildren();
    const head = Object.assign(document.createElement('div'), { className: 'easy-pin-head' });
    const ready = easyPin.jobs.filter((job) => job.ready).length;
    head.append(Object.assign(document.createElement('span'), { className: 'easy-pin-title', textContent: `Easy Apply${easyPin.loaded ? ` · ${ready}/${easyPin.jobs.length}` : ''}` }));
    // Switch: the candidates set to Applying on LinkedIn or Live on Djinni in People (2026-12-06; all of
    // them from a server too old to say).
    const select = Object.assign(document.createElement('select'), { className: 'easy-pin-select', title: 'Switch candidate' });
    const sendsStatus = candidate.accounts.some((entry) => typeof entry.linkedinStatus === 'string');
    const offered = candidate.accounts.filter((entry) => !sendsStatus || entry.linkedinStatus === 'applying' || entry.djinniStatus === 'live' || entry.id === easyPin.candidateId);
    if (!offered.some((entry) => entry.id === easyPin.candidateId)) select.append(new Option(easyPin.name || 'Candidate', easyPin.candidateId));
    for (const [categoryName, accounts] of accountGroups(offered)) {
      const group = Object.assign(document.createElement('optgroup'), { label: categoryName });
      for (const entry of accounts) group.append(accountOption(entry));
      select.append(group);
    }
    select.value = easyPin.candidateId;
    // The other candidates are read only when the list is opened (no server call on every page).
    const loadChoices = () => { if (!candidate.loaded) loadWorkAccounts().then(() => renderEasyPin()).catch(() => {}); };
    select.addEventListener('pointerdown', loadChoices);
    select.addEventListener('focus', loadChoices);
    select.addEventListener('change', () => pinEasyApply(select.value));
    const fold = Object.assign(document.createElement('button'), { type: 'button', className: 'easy-pin-icon', textContent: easyPin.folded ? '▴' : '▾', title: easyPin.folded ? 'Show the list' : 'Fold the list' });
    fold.addEventListener('click', () => { easyPin.folded = !easyPin.folded; easyPinSave(); renderEasyPin(); });
    const close = Object.assign(document.createElement('button'), { type: 'button', className: 'easy-pin-icon', textContent: '✕', title: 'Close (choose a candidate for Easy Apply in Custom to pin again)' });
    close.addEventListener('click', () => { clearTimeout(easyPin.timer); Object.assign(easyPin, { candidateId: '', name: '', jobs: [], loaded: false }); easyPinSave(); renderEasyPin(); });
    // (2026-12-03) ⤢ The whole list as a page of the QTS site, in a new tab, for this candidate.
    const full = Object.assign(document.createElement('button'), { type: 'button', className: 'easy-pin-icon', textContent: '⤢', title: 'Open the full list in a new tab' });
    full.setAttribute('aria-label', 'Open the Easy Apply and djinni list in a new tab');
    full.addEventListener('click', () => openEasyApplyPage(easyPin.candidateId));
    head.append(select, full, fold, close);
    const body = Object.assign(document.createElement('div'), { className: 'easy-pin-body' });
    if (!easyPin.loaded) body.append(Object.assign(document.createElement('div'), { className: 'easy-pin-empty', textContent: 'Loading…' }));
    else if (!easyPin.jobs.length) body.append(Object.assign(document.createElement('div'), { className: 'easy-pin-empty', textContent: `No Easy Apply or djinni job for ${easyPin.name || 'this candidate'} yet.` }));
    const button = (text, className, onClick) => {
      const node = Object.assign(document.createElement('button'), { type: 'button', className: `custom-btn ${className}`.trim(), textContent: text });
      node.disabled = easyPin.busy;
      node.addEventListener('click', onClick);
      return node;
    };
    // Ready first, then being made, then failed.
    const order = (job) => (job.ready ? 0 : job.generationStatus === 'failed' ? 2 : 1);
    for (const job of [...easyPin.jobs].sort((a, b) => order(a) - order(b))) {
      const row = Object.assign(document.createElement('div'), { className: `custom-card${job.ready ? ' ready' : ''}` });
      const top = Object.assign(document.createElement('div'), { className: 'custom-card-head' });
      top.append(
        Object.assign(document.createElement('span'), { className: 'custom-card-title', textContent: `${job.company} · ${job.title}`, title: `${job.company} · ${job.title}${job.note ? ` · ${job.note}` : ''}` }),
        Object.assign(document.createElement('span'), { className: 'custom-kind', textContent: job.kind === 'djinni' ? 'djinni' : 'Easy Apply' }),
      );
      const madeIn = job.madeIn ? ` · made in ${job.madeIn}` : '';
      const status = job.ready ? `✅ Résumé ready${madeIn}`
        : job.generationStatus === 'failed' ? `❌ Résumé failed${job.generationError ? `: ${job.generationError}` : ''}`
          : job.makingIn ? `⏳ Making the résumé in ${job.makingIn}…` : '⏳ Waiting for the résumé…';
      row.append(top, Object.assign(document.createElement('div'), { className: `custom-card-status${job.ready ? ' good' : job.generationStatus === 'failed' ? ' bad' : ''}`, textContent: status }));
      const buttons = Object.assign(document.createElement('div'), { className: 'custom-buttons' });
      if (job.ready && job.resumeFolder) {
        buttons.append(button('📁 Path', '', async () => {
          const path = job.resumeFolderPath || `Downloads\\${job.resumeFolder.replace(/\//g, '\\').replace(/\\+$/, '')}`;
          showToast(await copyPlain(path) ? `Copied: ${path}` : 'Could not copy. Try again.', 'info');
        }));
      }
      if (job.ready && job.coverLetterText) buttons.append(button('Letter', '', async () => showToast(await copyPlain(job.coverLetterText) ? 'Copied: cover letter' : 'Could not copy. Try again.', 'info')));
      if (job.url) buttons.append(button('Open URL', '', () => window.open(job.url, '_blank', 'noopener')));
      if (job.ready) buttons.append(button('Submitted', 'primary', () => easyPinAction(job, 'submitted')));
      // Give back asks once more (it deletes the job and its résumé PDFs on this PC).
      const sure = easyPin.armed === job.id;
      buttons.append(button(sure ? 'Sure?' : 'Give back', 'danger', () => {
        if (!sure) {
          easyPin.armed = job.id;
          renderEasyPin();
          setTimeout(() => { if (easyPin.armed === job.id) { easyPin.armed = ''; renderEasyPin(); } }, 4000);
          return;
        }
        easyPin.armed = '';
        easyPinAction(job, 'remove');
      }));
      row.append(buttons);
      body.append(row);
    }
    card.append(head, body);
  }

  /** The pin as stored (another tab may have switched or closed it), then its list. */
  async function syncEasyPin() {
    const stored = (await chrome.storage.local.get(EASY_PIN_KEY).catch(() => ({})))[EASY_PIN_KEY];
    // Off (2026-12-10): a pin stored before is cleared, so the panel no longer shows or opens for it.
    if (EASY_PIN_OFF && stored) chrome.storage.local.remove(EASY_PIN_KEY).catch(() => {});
    const id = !EASY_PIN_OFF && typeof stored?.candidateId === 'string' ? stored.candidateId : '';
    const changed = id !== easyPin.candidateId;
    Object.assign(easyPin, { candidateId: id, name: String(stored?.name || ''), folded: stored?.folded === true });
    if (changed) Object.assign(easyPin, { jobs: [], loaded: false, armed: '' });
    renderEasyPin();
    if (id && (changed || !easyPin.loaded)) loadEasyPin();
    // Pinned: the QTS panel is kept open, so the list is at hand on every page (once per page; closed
    // here by its own ✕ or Esc, it stays closed on this page).
    if (id && !easyPinOpenedHere && active && launcher.classList.contains('signed-in') && !launcher.classList.contains('open')) {
      easyPinOpenedHere = true;
      setOpen(true);
      // (At its top, where the list is: not wherever a running mode's row had scrolled it.)
      menuList.scrollTop = 0;
      setTimeout(() => { menuList.scrollTop = 0; }, 400);
    }
    // Only this candidate's other Custom jobs under it (their Easy Apply ones are in the list).
    if (customUi && custom.loaded) renderCustomCards();
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[EASY_PIN_KEY]) syncEasyPin().catch(() => {});
  });
  // Back in this tab after a while: the list looks again (at most every 30 s).
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && easyPin.candidateId && Date.now() - easyPin.lookedAt > 30_000) loadEasyPin({ timed: true });
  });

  /** The row's label and counts, and the cards; the form is not rebuilt. */
  function renderCustomCardsOnly() {
    if (!customUi) return;
    renderCustomReady();
    // (2026-12-10, the user: no Close chip; clicking the chosen option again closes the form.)
    customUi.button.hidden = true;
    renderCustomCards();
  }

  // The dropdown's accent (the label colour), the summary line, and each mode's ready count.
  function renderCandidate() {
    const account = chosenAccount();
    const select = candidate.select;
    const color = /^#[0-9a-f]{6}$/i.test(account?.categoryColor || '') ? account.categoryColor : '';
    select.classList.toggle('labelled', Boolean(color));
    select.style.borderLeftColor = color;
    select.title = account ? select.selectedOptions[0]?.title || '' : 'Every account';
    const counts = Object.fromEntries(WORK_MODES.map((mode) => [mode, account
      ? readyCount(account, mode)
      : candidate.accounts.reduce((sum, item) => sum + readyCount(item, mode), 0)]));
    // (2026-12-03, the Manager) Once loaded, no summary line: each mode's card shows its own "N ready".
    candidateSummary.textContent = !candidate.loaded ? 'Choose one candidate for all three modes, or work through every account.' : '';
    candidateSummary.hidden = candidate.loaded;
    for (const mode of WORK_MODES) {
      const ready = menu.querySelector(`[data-action="${mode}"] .ready`);
      if (ready) {
        const loading = !candidate.loaded && candidate.loading === true;
        const text = candidate.loaded ? `${counts[mode]} ready` : '';
        if (text && ready.textContent !== text) { ready.classList.remove('fresh'); void ready.offsetWidth; ready.classList.add('fresh'); }
        ready.textContent = text;
        ready.classList.toggle('is-loading', loading);
      }
      updateWorkPicker(mode);
    }
  }

  function resetWorkPickers() {
    for (const picker of workPickers.values()) {
      picker.version += 1;
      picker.open = false; picker.loaded = false; picker.loading = false;
      picker.jobs = []; picker.selected.clear(); picker.error = ''; picker.hasMore = false; picker.search = '';
    }
  }

  function chooseCandidate() {
    resetWorkPickers();
    for (const mode of WORK_MODES) rowNotes.delete(mode);
    // Remembered in this Chrome, so every tab's panel starts with the same candidate.
    chrome.storage.local.set({ [WORK_CANDIDATE_KEY]: candidate.select.value }).catch(() => {});
    renderCandidate();
  }
  candidateSelect.addEventListener('focus', () => loadWorkAccounts().catch(() => {}));
  candidateSelect.addEventListener('change', chooseCandidate);
  // Rendered when the panel first opens (catchUpPanel).

  function loadAllWorkAccounts() {
    loadWorkAccounts().catch(() => {});
  }

  // One pick screen at a time: opening a mode's closes any other; its ticks stay for the next time.
  function toggleWorkJobs(mode) {
    const picker = workPickers.get(mode);
    const opening = !picker.open;
    for (const [other, each] of workPickers) {
      if (other !== mode && each.open) { each.open = false; renderWorkPicker(other); }
    }
    picker.open = opening;
    picker.startNote = '';
    if (picker.open && !picker.loaded && !picker.loading) loadWorkJobs(mode);
    else renderWorkPicker(mode);
    if (opening) picker.panel.querySelector('.work-search')?.focus({ preventScroll: true });
  }

  function closePickView() {
    for (const [mode, picker] of workPickers) {
      if (!picker.open) continue;
      picker.open = false;
      renderWorkPicker(mode);
      picker.toggle.focus({ preventScroll: true });
    }
    syncPickView();
  }

  // The pick screen shows while a mode's picker is open, in place of the main list.
  function syncPickView() {
    const [mode, open] = [...workPickers].find(([, picker]) => picker.open) || [];
    menu.classList.toggle('picking', Boolean(open));
    pickView.hidden = !open;
    if (!open) return;
    // The whole screen takes the mode's colour (Generation purple, Apply green, Auto Apply blue).
    pickView.dataset.mode = mode;
    setIcon(pickModeIcon, mode);
    pickModeText.textContent = open.label;
    pickWho.textContent = chosenAccount()?.name || 'All accounts';
  }

  // A mode's jobs for the chosen candidate, all eligible ones checked; loaded when first needed.
  async function loadWorkJobs(mode) {
    const picker = workPickers.get(mode), version = ++picker.version;
    const candidateId = candidate.select.value;
    picker.jobs = []; picker.selected.clear(); picker.error = ''; picker.hasMore = false; picker.search = '';
    picker.loading = true;
    picker.loaded = false;
    renderWorkPicker(mode);
    try {
      // No candidate chosen: every candidate's ready jobs, each with its name.
      const reply = await chrome.runtime.sendMessage(candidateId ? { type: 'QTS_WORK_ITEMS', mode, candidateId } : { type: 'QTS_WORK_ITEMS', mode, allCandidates: true });
      if (picker.version !== version) return;
      if (!reply?.ok) throw new Error(reply?.error || 'Could not load jobs.');
      picker.jobs = reply.jobs;
      picker.hasMore = reply.hasMore;
      picker.selected = new Set(reply.jobs.filter(job => job.selectable !== false
        && !(['apply', 'auto_apply'].includes(mode) && job.customUrl === true)).map(job => job.id));
      picker.loaded = true;
    } catch (error) {
      if (picker.version === version) picker.error = error.message;
    } finally {
      if (picker.version === version) { picker.loading = false; renderWorkPicker(mode); }
    }
  }

  async function cancelWorkPicker(action) {
    const picker = workPickers.get(action);
    if (picker.cancelling) return;
    const scroll = picker.panel.querySelector('.work-jobs')?.scrollTop || 0;
    picker.cancelling = true;
    candidate.select.disabled = true;
    renderWorkPicker(action);
    const cancellingList = picker.panel.querySelector('.work-jobs');
    if (cancellingList) cancellingList.scrollTop = scroll;
    try {
      const stored = await chrome.storage.local.get(['qtsExtensionStatus', 'qtsApplyKind']);
      const running = action === 'generation' ? stored.qtsExtensionStatus === 'generation'
        : stored.qtsExtensionStatus === 'apply' && (stored.qtsApplyKind === 'auto') === (action === 'auto_apply');
      if (running) {
        const reply = await chrome.runtime.sendMessage({ type: 'QTS_PAGE_ACTION', action: 'cancel_status', expectedAction: action });
        if (!reply?.ok) throw new Error(reply?.error || 'Could not cancel this run.');
        if (reply.warning) rowNotes.set(action, [reply.message, 'warn']);
        else rowNotes.delete(action);
      }
      // Stop the run, keeping this account's list and checked jobs available for review.
      // Choosing another account uses loadWorkJobs and its existing stale-response guard.
      picker.error = '';
    } catch (error) {
      picker.error = error.message || 'Could not cancel this run.';
    } finally {
      picker.cancelling = false;
      await syncModeActions();
      const list = picker.panel.querySelector('.work-jobs');
      if (list) list.scrollTop = scroll;
    }
  }

  // The job list is built once (renderWorkPicker) and then only updated (updateWorkPicker): typing in
  // its search box hides and shows rows, and a tick changes one box and the counts. Rebuilding up to
  // 200 rows and the search box on every key made typing and ticking lag.
  const jobMatches = (job, query) => !query || [job.title, job.company, job.url, job.candidateName].some(value => String(value || '').toLowerCase().includes(query));

  function syncWorkToggle(action) {
    const picker = workPickers.get(action);
    const account = chosenAccount();
    // (2026-12-03) Pick jobs is always on the card's line (so nothing jumps) and holds the mode's only count:
    // "all 28" (every ready job), "9 of 28" once some are unticked, "0" (disabled) with nothing ready, "…" while
    // the accounts load. For the chosen candidate, or with no candidate chosen, every candidate's jobs.
    const count = account ? readyCount(account, action) : candidate.accounts.reduce((sum, each) => sum + readyCount(each, action), 0);
    const total = picker.loaded ? picker.jobs.length : count;
    const picked = picker.loaded ? picker.selected.size : count;
    const some = picker.loaded && picked < total;
    picker.toggleCount.textContent = !candidate.loaded ? (candidate.loading ? '…' : '–') : !total ? '0' : some ? `${picked} of ${total}` : `all ${total}`;
    picker.toggleCount.classList.toggle('some', some);
    picker.toggleCount.classList.toggle('is-loading', !candidate.loaded && candidate.loading === true);
    picker.toggle.disabled = !picker.open && (!candidate.loaded || !total);
    picker.toggle.setAttribute('aria-expanded', String(picker.open));
    picker.toggle.setAttribute('aria-label', `Pick jobs for ${picker.label} (${picker.toggleCount.textContent} picked)`);
    picker.toggle.title = !candidate.loaded ? 'Loading the accounts…' : !total ? `Nothing ready for ${picker.label}` : `Pick which jobs ${picker.label} works on`;
    // (2026-12-05, the Manager) No ready job, or every job unticked: Start is off for this mode.
    picker.noJobs = candidate.loaded && (!total || picked === 0);
    refreshStartButton(action);
  }

  /**
   * A mode's Start button (2026-12-05): off while the mode is busy, or while it is not running and has
   * no job to work on ("0", or every job unticked). Stop always works while it runs.
   */
  function refreshStartButton(action) {
    const picker = workPickers.get(action);
    const startButton = picker?.startButton;
    if (!startButton) return;
    const noJobs = !picker.running && Boolean(picker.noJobs);
    startButton.disabled = Boolean(picker.busyText) || noJobs;
    startButton.title = picker.busyText || (noJobs ? `Nothing to start: no job ready for ${picker.label}` : picker.defaultTitle || startButton.title);
  }

  /** Brings the built list up to date with the search and the ticks, without rebuilding it. */
  function updateWorkPicker(action) {
    const picker = workPickers.get(action), refs = picker.refs;
    // Built for another state (closed, another job list, loading, an error): built again instead.
    if (!refs || !refs.list.isConnected || !picker.open || refs.jobs !== picker.jobs
      || refs.loading !== picker.loading || refs.error !== picker.error || refs.hasMore !== picker.hasMore) {
      renderWorkPicker(action);
      return;
    }
    syncWorkToggle(action);
    const query = String(picker.search || '').trim().toLowerCase();
    let shown = 0, selectedVisible = 0;
    refs.refresh.disabled = picker.loading || Boolean(picker.cancelling);
    const button = menu.querySelector(`[data-action="${action}"]`);
    const running = button.classList.contains('running');
    // Stop run shows only while this mode runs; ← in the header leaves the screen.
    refs.cancel.textContent = picker.cancelling ? 'Stopping…' : 'Stop run';
    refs.cancel.disabled = Boolean(picker.cancelling);
    refs.cancel.hidden = !running && !picker.cancelling;
    for (const job of picker.jobs) {
      const entry = refs.rows.get(job.id);
      if (!entry) continue;
      const match = jobMatches(job, query);
      entry.row.hidden = !match;
      entry.check.checked = !job.busy && picker.selected.has(job.id);
      entry.check.disabled = Boolean(picker.cancelling || job.busy || job.selectable === false);
      if (!match) continue;
      shown += 1;
      if (picker.selected.has(job.id)) selectedVisible += 1;
    }
    refs.all.checked = shown > 0 && selectedVisible === shown;
    refs.all.indeterminate = selectedVisible > 0 && selectedVisible < shown;
    refs.all.disabled = !shown || Boolean(picker.cancelling);
    const noMatch = query && !shown && !picker.loading ? 'No jobs match your search.' : '';
    refs.noMatch.textContent = noMatch;
    refs.noMatch.hidden = !noMatch;
    const hiddenSelected = picker.selected.size - selectedVisible;
    const hiddenNote = query && hiddenSelected > 0 ? `${hiddenSelected} selected job${hiddenSelected === 1 ? ' is' : 's are'} hidden by this filter.` : '';
    refs.hiddenNote.textContent = hiddenNote;
    refs.hiddenNote.hidden = !hiddenNote;
    refs.summary.textContent = `${picker.selected.size} of ${picker.jobs.length} selected${query ? ` · ${shown} shown` : ''}`;
    refs.clear.hidden = !picker.selected.size;
    refs.clear.disabled = Boolean(picker.cancelling);
    refs.allText.textContent = `Select all · ${shown}`;
    refs.startCount.textContent = String(picker.selected.size);
    refs.start.setAttribute('aria-label', `${START_WORDS[action]} ${picker.selected.size} job${picker.selected.size === 1 ? '' : 's'}`);
    refs.start.disabled = picker.cancelling || picker.loading || !picker.selected.size || button.disabled || running;
    refs.startNote.textContent = picker.startNote || '';
    refs.startNote.hidden = !picker.startNote;
  }

  // (2026-12-03) The pick screen's main button: [▷ play icon] verb [count badge], in the mode's colour.
  const START_WORDS = { generation: 'Generate', apply: 'Apply', auto_apply: 'Auto Apply' };

  function renderWorkPicker(action) {
    const picker = workPickers.get(action), panel = picker.panel;
    syncWorkToggle(action);
    picker.refs = null;
    // Typing in the search box survives a rebuild (the list arriving after it opened).
    const root = panel.getRootNode();
    const searchHadFocus = Boolean(root.activeElement?.classList?.contains('work-search') && panel.contains(root.activeElement));
    panel.replaceChildren(); panel.hidden = !picker.open;
    syncPickView();
    if (panel.hidden) return;
    // (2026-12-03) Fixed at the top: search + Refresh, then Select all. Then one scrolling list, then the
    // count and Start fixed at the bottom.
    const toolbar = Object.assign(document.createElement('div'), { className: 'work-toolbar' });
    const allLabel = Object.assign(document.createElement('label'), { className: 'work-all' });
    const allText = document.createElement('span');
    const all = Object.assign(document.createElement('input'), { type: 'checkbox' });
    all.addEventListener('change', () => {
      const query = String(picker.search || '').trim().toLowerCase();
      for (const job of picker.jobs) {
        if (!jobMatches(job, query)) continue;
        if (all.checked) picker.selected.add(job.id); else picker.selected.delete(job.id);
      }
      updateWorkPicker(action);
    });
    allLabel.append(all, allText);
    const refresh = Object.assign(document.createElement('button'), { type: 'button', className: 'work-refresh', title: 'Refresh the list', disabled: picker.loading || Boolean(picker.cancelling) });
    refresh.setAttribute('aria-label', 'Refresh the list');
    setIcon(refresh, 'refresh');
    refresh.addEventListener('click', () => loadWorkJobs(action));
    const search = Object.assign(document.createElement('input'), { type: 'search', className: 'work-search', placeholder: 'Title, URL, company', value: picker.search || '' });
    search.setAttribute('aria-label', 'Filter jobs by title, URL or company');
    // The same box stays while typing: only the rows below are hidden or shown.
    search.addEventListener('input', () => { picker.search = search.value; updateWorkPicker(action); });
    const searchWrap = Object.assign(document.createElement('div'), { className: 'work-search-wrap' });
    const searchIcon = Object.assign(document.createElement('span'), { className: 'work-search-icon' });
    setIcon(searchIcon, 'get_jd');
    searchWrap.append(searchIcon, search);
    const searchRow = Object.assign(document.createElement('div'), { className: 'work-search-row' });
    searchRow.append(searchWrap, refresh);
    toolbar.append(searchRow, allLabel); panel.append(toolbar);
    const list = Object.assign(document.createElement('div'), { className: 'work-jobs' });
    const rows = new Map();
    for (const job of picker.jobs) {
      // The whole row is the tick (a label); the small ↗ at its end opens the job in a new tab.
      const row = Object.assign(document.createElement('label'), { className: `work-job${job.busy ? ' busy' : ''}`, title: job.busy ? 'Already in progress; cannot select.' : job.url });
      const check = Object.assign(document.createElement('input'), { type: 'checkbox', checked: !job.busy && picker.selected.has(job.id) });
      check.disabled = Boolean(picker.cancelling || job.busy || job.selectable === false);
      check.setAttribute('aria-label', `Select ${job.title}`);
      check.dataset.jobId = job.id;
      check.addEventListener('change', () => {
        if (check.checked) picker.selected.add(job.id);
        else picker.selected.delete(job.id);
        updateWorkPicker(action);
      });
      let url;
      try { const parsed = new URL(job.url); if (['https:', 'http:'].includes(parsed.protocol)) url = parsed; } catch { /* Invalid saved addresses are never executable links. */ }
      const text = Object.assign(document.createElement('span'), { className: 'work-link' });
      const title = Object.assign(document.createElement('span'), { className: 'work-title', textContent: job.title, title: job.url });
      // (2026-12-03) Second line: company · site, then the candidate as a small chip at its end, so the same
      // job for several candidates ("All accounts") reads apart at a glance.
      const meta = Object.assign(document.createElement('span'), { className: 'work-meta' });
      const domain = Object.assign(document.createElement('span'), { className: 'work-domain', textContent: [job.company, url?.hostname.replace(/^www\./, '') || 'Link unavailable', job.customUrl ? 'Custom URL · off by default' : '', job.busy ? 'In progress · unavailable' : ''].filter(Boolean).join(' · '), title: job.url });
      meta.append(domain);
      if (job.candidateName) meta.append(Object.assign(document.createElement('span'), { className: 'work-who', textContent: job.candidateName, title: job.candidateName }));
      text.append(title, meta);
      row.append(check, text);
      if (url) {
        const open = Object.assign(document.createElement('a'), { className: 'work-open', href: url.href, target: '_blank', rel: 'noopener noreferrer', title: `Open the job: ${url.href}` });
        open.setAttribute('aria-label', `Open ${job.title} in a new tab`);
        setIcon(open, 'open_link');
        row.append(open);
      }
      list.append(row);
      rows.set(job.id, { row, check });
    }
    const noMatch = Object.assign(document.createElement('div'), { className: 'work-note', hidden: true });
    const hiddenNote = Object.assign(document.createElement('div'), { className: 'work-note', hidden: true });
    list.append(noMatch, hiddenNote);
    if (picker.loading || picker.error || !picker.jobs.length || picker.hasMore) {
      list.append(Object.assign(document.createElement('div'), { className: `work-note${picker.error ? ' error' : ''}`, textContent: picker.loading ? 'Loading jobs…' : picker.error || (picker.hasMore ? 'Showing the first 200 eligible jobs. Refresh after this batch.' : (candidate.select.value ? 'No eligible jobs for this account.' : 'No eligible jobs.')) }));
    }
    panel.append(list);
    const footer = Object.assign(document.createElement('div'), { className: 'work-footer' });
    const startNote = Object.assign(document.createElement('div'), { className: 'work-note work-start-note', hidden: true, role: 'alert' });
    // [▷] Apply [85]: a real play icon, the mode's verb, and the count as a badge, in the mode's colour.
    const start = Object.assign(document.createElement('button'), { type: 'button', className: 'work-start' });
    const startIcon = Object.assign(document.createElement('span'), { className: 'work-start-icon' });
    setIcon(startIcon, 'play');
    const startCount = Object.assign(document.createElement('span'), { className: 'work-start-count' });
    start.append(startIcon, Object.assign(document.createElement('span'), { textContent: START_WORDS[action] }), startCount);
    const button = menu.querySelector(`[data-action="${action}"]`);
    // Start runs the picked jobs; the screen closes so the card shows the run, unless it failed to start.
    start.addEventListener('click', async () => {
      picker.startNote = '';
      await runAction(action, button);
      const note = rowNotes.get(action);
      if (note?.[1] === 'error') { picker.startNote = note[0]; updateWorkPicker(action); return; }
      closePickView();
    });
    const cancel = Object.assign(document.createElement('button'), { type: 'button', className: 'work-cancel', textContent: picker.cancelling ? 'Stopping…' : 'Stop run', disabled: Boolean(picker.cancelling), hidden: true });
    cancel.setAttribute('aria-label', `Stop the ${picker.label} run`);
    cancel.addEventListener('click', () => cancelWorkPicker(action));
    const buttons = Object.assign(document.createElement('div'), { className: 'work-buttons' });
    buttons.append(cancel, start);
    // "85 of 85 selected", and Clear (unticks every job) under it.
    const summaryBox = Object.assign(document.createElement('div'), { className: 'work-summary-box' });
    const summary = Object.assign(document.createElement('span'), { className: 'work-summary' });
    const clear = Object.assign(document.createElement('button'), { type: 'button', className: 'work-clear', textContent: 'Clear', title: 'Untick every job' });
    clear.addEventListener('click', () => { picker.selected.clear(); updateWorkPicker(action); });
    summaryBox.append(summary, clear);
    const footerRow = Object.assign(document.createElement('div'), { className: 'work-footer-row' });
    footerRow.append(summaryBox, buttons);
    footer.append(startNote, footerRow); panel.append(footer);
    picker.refs = {
      list, rows, all, allText, refresh, cancel, noMatch, hiddenNote, summary, clear, start, startCount, startNote,
      jobs: picker.jobs, loading: picker.loading, error: picker.error, hasMore: picker.hasMore,
    };
    // Ticks, counts, filter and the start button come from the one update.
    updateWorkPicker(action);
    if (searchHadFocus) { search.focus({ preventScroll: true }); search.setSelectionRange(search.value.length, search.value.length); }
  }

  // Credentials are typed in an extension-origin frame, never in this page's DOM,
  // so page scripts and session-replay tools cannot observe the key presses.
  // It is a section of the actions panel: signed out, the panel shows only this.
  const signInForm = document.createElement('section');
  signInForm.className = 'sign-in-form';
  signInForm.hidden = true;
  signInForm.setAttribute('aria-label', 'QTS Manager sign in');
  const signInMark = document.createElement('div');
  signInMark.className = 'sign-in-mark';
  for (const letter of ['q', 't', 's']) {
    signInMark.append(Object.assign(document.createElement('span'), { className: `letter ${letter}`, textContent: letter.toUpperCase() }));
  }
  const signInSecure = document.createElement('p');
  signInSecure.className = 'sign-in-secure';
  signInSecure.textContent = '🔒 Typed in QTS’s own secure frame: this page cannot see it.';
  signInForm.append(
    signInMark,
    Object.assign(document.createElement('h2'), { className: 'sign-in-title', textContent: 'Welcome back' }),
    Object.assign(document.createElement('p'), { className: 'sign-in-note', textContent: 'Sign in to your QTS Manager account to start bidding.' }),
    signInSecure,
  );
  menu.insertBefore(signInForm, menuFoot);
  let signInFrame = null;

  const preview = document.createElement('section');
  preview.className = 'preview';
  preview.hidden = true;
  preview.setAttribute('aria-label', 'Extracted job details');
  const previewHeader = document.createElement('div');
  previewHeader.className = 'preview-header';
  const heading = document.createElement('h2');
  heading.textContent = 'Get JD preview';
  const close = document.createElement('button');
  close.className = 'close';
  close.type = 'button';
  close.setAttribute('aria-label', 'Close Get JD preview');
  close.textContent = '×';
  previewHeader.append(heading, close);
  const localNote = document.createElement('p');
  localNote.className = 'local-note';
  localNote.textContent = 'Local extraction only. Gemini was not called.';
  const details = document.createElement('dl');
  details.className = 'details';
  preview.append(previewHeader, localNote, details);


  // How Get JD ended on this page: a closing countdown, or a notice with the actions that resolve it.
  const outcomeCard = document.createElement('section');
  outcomeCard.className = 'outcome';
  outcomeCard.hidden = true;
  outcomeCard.setAttribute('role', 'status');
  outcomeCard.setAttribute('aria-live', 'polite');
  const outcomeHead = document.createElement('div');
  outcomeHead.className = 'outcome-head';
  const outcomeMessage = document.createElement('p');
  outcomeMessage.className = 'outcome-message';
  const outcomeClose = document.createElement('button');
  outcomeClose.className = 'close';
  outcomeClose.type = 'button';
  outcomeClose.setAttribute('aria-label', 'Hide this message');
  outcomeClose.textContent = '×';
  outcomeHead.append(outcomeMessage, outcomeClose);
  const outcomeCountdown = document.createElement('p');
  outcomeCountdown.className = 'outcome-countdown';
  const outcomeActions = document.createElement('div');
  outcomeActions.className = 'outcome-actions';
  const outcomeAuto = document.createElement('label');
  outcomeAuto.className = 'outcome-auto';
  const outcomeAutoInput = document.createElement('input');
  outcomeAutoInput.type = 'checkbox';
  outcomeAuto.append(outcomeAutoInput, document.createTextNode('Close finished job tabs automatically'));
  outcomeCard.append(outcomeHead, outcomeCountdown, outcomeActions, outcomeAuto);

  // The daily "Clear applied jobs?" question: asked at the first Get JD start after 4:00 PM
  // Romania time, once across all Chromes. Get JD starts either way.
  const cleanupStyle = document.createElement('style');
  cleanupStyle.textContent = `
    .cleanup { position: fixed; inset: 0; z-index: 5; display: grid; place-items: center; padding: 16px; background: #0f172a8c; pointer-events: auto; font: 14px/1.5 Inter, ui-sans-serif, system-ui, sans-serif; }
    .cleanup[hidden] { display: none; }
    .cleanup-card { width: min(420px, 100%); padding: 22px; border-radius: 16px; background: #fff; color: #0f172a; box-shadow: 0 24px 60px #0f172a59; }
    .cleanup-card h2 { margin: 0 0 8px; font-size: 17px; }
    .cleanup-card p { margin: 0; color: #475569; font-size: 13px; }
    .cleanup-buttons { display: flex; justify-content: flex-end; gap: 10px; margin-top: 18px; }
    .cleanup-buttons button { min-height: 38px; padding: 0 16px; border-radius: 10px; font: 600 13px Inter, ui-sans-serif, system-ui, sans-serif; cursor: pointer; }
    .cleanup-later { border: 1px solid #cbd5e1; background: #fff; color: #334155; }
    .cleanup-yes { border: 0; background: #4f46e5; color: #fff; }
  `;
  const cleanup = document.createElement('div');
  cleanup.className = 'cleanup';
  cleanup.hidden = true;
  cleanup.setAttribute('role', 'alertdialog');
  cleanup.setAttribute('aria-modal', 'true');
  const cleanupCard = document.createElement('div');
  cleanupCard.className = 'cleanup-card';
  const cleanupTitle = document.createElement('h2');
  cleanupTitle.textContent = 'Clear applied jobs?';
  const cleanupText = document.createElement('p');
  const cleanupButtons = document.createElement('div');
  cleanupButtons.className = 'cleanup-buttons';
  const cleanupLater = document.createElement('button');
  cleanupLater.type = 'button';
  cleanupLater.className = 'cleanup-later';
  cleanupLater.textContent = 'Not now';
  const cleanupYes = document.createElement('button');
  cleanupYes.type = 'button';
  cleanupYes.className = 'cleanup-yes';
  cleanupYes.textContent = 'Yes, remove';
  cleanupButtons.append(cleanupLater, cleanupYes);
  cleanupCard.append(cleanupTitle, cleanupText, cleanupButtons);
  cleanup.append(cleanupCard);

  function askAppliedCleanup(count) {
    cleanupText.textContent = `${count} job row${count === 1 ? ' is' : 's are'} already applied. Remove ${count === 1 ? 'it' : 'them'} from the Jobs page? Their bids stay on the Bids page.`;
    cleanup.hidden = false;
    cleanupLater.focus();
    cleanupLater.onclick = () => { cleanup.hidden = true; };
    cleanupYes.onclick = async () => {
      cleanupYes.disabled = true;
      try {
        const result = await chrome.runtime.sendMessage({ type: 'QTS_PAGE_ACTION', action: 'clear_applied_jobs' });
        if (!result?.ok) throw new Error(result?.error || 'Could not clear the applied jobs.');
        showToast(result.message || 'Applied jobs cleared.', 'success');
      } catch (error) {
        showToast(error?.message || 'Could not clear the applied jobs.', 'error');
      } finally {
        cleanupYes.disabled = false;
        cleanup.hidden = true;
      }
    };
  }

  root.append(style, cleanupStyle, launcher, menu, preview, outcomeCard, cleanup);
  (document.documentElement || document.body).appendChild(host);

  // The panel is kept up to date only while it shows. Closed, a sync updates just the tab itself
  // (signed in or not, and its dot), and the panel catches up before it opens: filling the hidden
  // panel on every page and every tab switch was about half of the launcher's work on a page.
  let panelStale = true;
  let catchingUp = false;
  const panelShowing = () => catchingUp || launcher.classList.contains('open');
  async function catchUpPanel() {
    if (!panelStale) return;
    panelStale = false;
    catchingUp = true;
    try {
      renderCandidate();
      await Promise.all([syncModeActions(), syncTextHighlightAction()]);
    } finally {
      catchingUp = false;
    }
  }

  function setOpen(open) {
    if (!open) { clearTimeout(countsTimer); keepCountsFresh(false); }
    // Opened without catching up first (the Sign In card, a test): it catches up now.
    if (open && panelStale) catchUpPanel().catch(() => {});
    // The Custom cards (this Chrome's pasted jobs) as they are now.
    if (open && customUi && launcher.classList.contains('signed-in')) loadCustomJobs().catch(() => {});
    launcher.classList.toggle('open', open);
    // Today's counts belong to every way the panel opens (its button, the toolbar icon, a shortcut):
    // read now, alongside the candidate lists, and every minute while it stays open.
    if (open) refreshDailyCounts();
    keepCountsFresh(open);
    menu.hidden = !open;
    host.toggleAttribute('data-menu-open', open);
    document.documentElement?.setAttribute('data-qts-menu-docked', open ? 'true' : 'false');
    main.setAttribute('aria-expanded', String(open));
    main.setAttribute(
      'aria-label',
      launcher.classList.contains('signed-in')
        ? open ? 'Close QTS actions' : 'Open QTS actions'
        : 'Sign in to QTS',
    );
  }

  // (2026-12-09, the Manager) Opened in a tab, the panel stays open there (next pages in the tab,
  // coming back to the tab) until the Manager closes it: the QTS button, Alt+Q or its ✕. The worker
  // keeps the choice per tab; nothing else closes it for good.
  let keptOpen = false;
  function rememberOpen(open) {
    keptOpen = open;
    chrome.runtime.sendMessage({ type: 'QTS_LAUNCHER_KEEP_OPEN', open }).catch(() => {});
  }
  async function restoreKeptOpen() {
    const reply = await chrome.runtime.sendMessage({ type: 'QTS_LAUNCHER_KEEP_OPEN_GET' }).catch(() => null);
    keptOpen = reply?.open === true;
    if (!keptOpen || !active || launcher.classList.contains('open')) return;
    if (!(await syncSessionAction())) return;
    if (workPanelShown()) return;
    await catchUpPanel().catch(() => {});
    setOpen(true);
    loadAllWorkAccounts();
  }

  // (2026-12-09, the Manager) While Get JD's or Auto Apply's panel shows, only that panel shows: the
  // actions panel steps aside, and comes back after it when the Manager keeps it open.
  const workPanelShown = () => ['data-qts-get-jd-docked', 'data-qts-apply-docked']
    .some((name) => document.documentElement?.getAttribute(name) === 'true');
  function syncGetJdDocking() {
    const docked = document.documentElement?.getAttribute('data-qts-get-jd-docked') === 'true';
    const workPanel = workPanelShown();
    if (workPanel && launcher.classList.contains('open')) setOpen(false);
    if (!workPanel && keptOpen && !launcher.classList.contains('open') && launcher.classList.contains('signed-in')) setOpen(true);
    launcher.classList.toggle('get-jd-active', docked);
    outcomeCard.classList.toggle('get-jd-active', docked);
  }

  const getJdDockObserver = new MutationObserver(syncGetJdDocking);
  getJdDockObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-qts-get-jd-docked', 'data-qts-apply-docked'],
  });
  syncGetJdDocking();

  // Text to the clipboard: the Clipboard API where the page allows it; a page whose permissions policy
  // turns it off (Workday) is copied with a copy command whose text is set here (no error logged).
  async function copyPlain(value) {
    const text = String(value ?? '');
    const policy = document.permissionsPolicy || document.featurePolicy;
    let allowed = true;
    try { allowed = !policy?.allowsFeature || policy.allowsFeature('clipboard-write'); } catch {}
    if (allowed && navigator.clipboard?.writeText) {
      try { await navigator.clipboard.writeText(text); return true; } catch {}
    }
    let done = false;
    const onCopy = (event) => { event.clipboardData?.setData('text/plain', text); event.preventDefault(); done = true; };
    document.addEventListener('copy', onCopy, true);
    try { document.execCommand('copy'); } catch {} finally { document.removeEventListener('copy', onCopy, true); }
    return done;
  }

  // All toasts on the page share one stack (content/page-toast.js).
  function showToast(message, type = 'info') {
    globalThis.__qtsPageToast?.show(message, { type, key: `qts-launcher:${type}:${message}` });
  }

  function showSignInForm() {
    menu.classList.add('signed-out');
    setOpen(true);
    if (!signInFrame) {
      signInFrame = document.createElement('iframe');
      signInFrame.title = 'QTS Manager sign in';
      signInFrame.src = chrome.runtime.getURL('signin/signin.html');
      signInFrame.addEventListener('load', () => signInFrame?.focus(), { once: true });
      signInForm.insertBefore(signInFrame, signInSecure);
    } else {
      signInFrame.focus();
    }
    signInForm.hidden = false;
  }

  // closePanel: false when signing in succeeded, so the panel turns to the actions.
  function hideSignInForm(closePanel = true) {
    const shown = !signInForm.hidden;
    signInForm.hidden = true;
    // Removing the frame discards anything typed into it.
    signInFrame?.remove();
    signInFrame = null;
    if (shown && closePanel && menu.classList.contains('signed-out')) setOpen(false);
  }

  // The toolbar icon: signed out it shows or hides the Sign In card; signed in it opens or closes the actions.
  async function toggleFromToolbar() {
    if (await syncSessionAction()) {
      const opening = !launcher.classList.contains('open');
      // Up to date before it shows, so a click never acts on an old row.
      if (opening) await catchUpPanel();
      setOpen(opening);
      rememberOpen(opening);
      if (launcher.classList.contains('open')) loadAllWorkAccounts();
      main.focus();
      return;
    }
    if (signInForm.hidden) showSignInForm();
    else hideSignInForm();
  }

  function playActivation() {
    if (!active) return;
    launcher.classList.remove('activated');
    void launcher.offsetWidth; // Restart the ripple if it is still running.
    launcher.classList.add('activated');
    clearTimeout(activationTimer);
    activationTimer = setTimeout(() => launcher.classList.remove('activated'), 1800);
  }

  // The sign-in frame reports its content height so the card fits an error message without a scrollbar.
  const onWindowMessage = (event) => {
    if (!signInFrame || event.source !== signInFrame.contentWindow) return;
    const height = Number(event.data?.qtsSignInHeight);
    if (Number.isFinite(height) && height > 0) signInFrame.style.height = `${Math.min(Math.ceil(height), 400)}px`;
  };

  async function syncTextHighlightAction(refresh = false) {
    // The Tools rows show only in the open panel: closed, nothing is asked (see catchUpPanel).
    if (!panelShowing()) {
      panelStale = true;
      return;
    }
    const highlightButton = menu.querySelector('[data-action="text_highlights"]');
    const exclusionsButton = menu.querySelector('[data-action="page_exclusions"]');
    const customUrlsButton = menu.querySelector('[data-action="auto_apply_custom_urls"]');
    const applyPdfFolderButton = menu.querySelector('[data-action="apply_pdf_folder"]');
    const autoApplyRow = menu.querySelector('[data-action="auto_apply"]')?.closest('.row');
    const bulkAddButton = menu.querySelector('[data-action="bulk_add"]');
    if (!highlightButton && !exclusionsButton && !customUrlsButton && !applyPdfFolderButton && !autoApplyRow && !bulkAddButton) return;
    const signedIn = await syncSessionAction();
    if (!signedIn) {
      // Signed out, Auto Apply shows as before; signing in asks for the account first.
      if (autoApplyRow) autoApplyRow.hidden = false;
      if (bulkAddButton) bulkAddButton.hidden = true;
      if (highlightButton) highlightButton.hidden = true;
      if (exclusionsButton) exclusionsButton.hidden = true;
      if (customUrlsButton) customUrlsButton.hidden = true;
      if (applyPdfFolderButton) applyPdfFolderButton.hidden = true;
      toolsHeading.hidden = true;
      return;
    }
    const response = await chrome.runtime.sendMessage({ type: 'GET_MANAGER_EXTENSION_FEATURES', localOnly: !refresh });
    if (highlightButton) {
      highlightButton.hidden = response?.ok !== true || response.canManageTextHighlights !== true;
      highlightButton.dataset.tabId = response?.tabId == null ? '' : String(response.tabId);
    }
    if (exclusionsButton) {
      exclusionsButton.hidden = response?.ok !== true
        || (response.canManagePageExclusions !== true && response.canManageJobDetectionUrlRules !== true);
      exclusionsButton.dataset.tabId = response?.tabId == null ? '' : String(response.tabId);
    }
    if (customUrlsButton) {
      customUrlsButton.hidden = response?.ok !== true || response.canManageJobDetectionUrlRules !== true;
      customUrlsButton.dataset.tabId = response?.tabId == null ? '' : String(response.tabId);
    }
    if (applyPdfFolderButton) {
      // Every Manager saves the QTS_Resume folder: Generation needs it too, not only Apply.
      applyPdfFolderButton.hidden = response?.ok !== true;
    }
    // Bulk add shows only for a Manager Super Admin switched it on for.
    if (bulkAddButton) {
      bulkAddButton.hidden = response?.ok !== true || response.canUseBulkAdd !== true;
      if (bulkAddButton.hidden) closeBulkBox();
    }
    if (autoApplyRow) {
      // Apply set to Off in Settings hides Auto Apply (ChatGPT and AI APIs both show it; they only pick
      // its AI). A run already going stays visible so the Manager can still stop it, and an unknown
      // answer (offline) changes nothing.
      const stored = await chrome.storage.local.get(['qtsExtensionStatus', 'qtsApplyKind']);
      const running = stored.qtsExtensionStatus === 'apply' && stored.qtsApplyKind === 'auto';
      autoApplyRow.hidden = response?.ok === true && response.canUseApply !== true && !running;
    }
    toolsHeading.hidden = Boolean(
      highlightButton?.hidden !== false
      && exclusionsButton?.hidden !== false
      && customUrlsButton?.hidden !== false
      && applyPdfFolderButton?.hidden !== false
    );
  }

  // The Get JD panel is injected on demand instead of on every page.
  async function ensureGetJdPanel() {
    if (typeof globalThis.__qtsInitializeGetJdReview !== 'function') {
      const response = await chrome.runtime.sendMessage({ type: 'QTS_ENSURE_GET_JD_PANEL' });
      if (!response?.ok) throw new Error(response?.error || 'The QTS panel could not load on this page.');
    }
    await globalThis.__qtsInitializeGetJdReview?.();
  }

  async function openManagerPanel(button, panel, permissionKey, permissionName, options = {}) {
    setOpen(false);
    button.disabled = true;
    try {
      const response = await chrome.runtime.sendMessage({
        type: 'GET_MANAGER_EXTENSION_FEATURES',
        refresh: true,
      });
      // permissionKey null: any signed-in Manager may open this panel.
      const hasPermission = permissionKey === null
        || (Array.isArray(permissionKey)
          ? permissionKey.some((key) => response?.[key] === true)
          : response?.[permissionKey] === true);
      if (!response?.ok || !hasPermission) {
        button.hidden = true;
        throw new Error(response?.error || `Ask your Super Admin for ${permissionName}.`);
      }
      if (!Number.isInteger(response.tabId)) {
        throw new Error('The current page is unavailable for Manager settings.');
      }
      await ensureGetJdPanel();
      const managerPanel = globalThis.__qtsGetJdReview;
      if (typeof managerPanel?.openManagerSettings !== 'function') {
        throw new Error('The QTS Manager panel is not ready. Reload this page and try again.');
      }
      await managerPanel.openManagerSettings(panel, response.tabId, {
        canManageTextHighlights: response.canManageTextHighlights === true,
        canManagePageExclusions: response.canManagePageExclusions === true,
        canManageJobDetectionUrlRules: response.canManageJobDetectionUrlRules === true,
        canUseApply: response.canUseApply === true,
      }, options);
    } catch (error) {
      showToast(error?.message || 'Could not open Manager settings.', 'error');
    } finally {
      button.disabled = false;
    }
  }

  async function openHighlightPanel(button) {
    await openManagerPanel(
      button,
      'text-highlights',
      'canManageTextHighlights',
      'text highlight management',
    );
  }

  async function openPageExclusionPanel(button, options = {}) {
    await openManagerPanel(
      button,
      'page-exclusions',
      ['canManagePageExclusions', 'canManageJobDetectionUrlRules'],
      'URL settings access',
      options,
    );
  }

  async function openAutoApplyCustomUrlsPanel(button) {
    await openManagerPanel(
      button,
      'auto-apply-custom-urls',
      'canManageJobDetectionUrlRules',
      'Custom URLs access',
    );
  }

  // Open to every signed-in Manager (no extra permission): Generation needs the folder too.
  async function openApplyPdfFolderPanel(button) {
    await openManagerPanel(
      button,
      'apply-pdf-folder',
      null,
      'a Manager account',
    );
  }

  // Get JD outcome card: the countdown before a finished tab closes, or a notice that keeps the badge.
  let currentOutcome = null;
  let outcomeTimer = null;
  let outcomeHideTimer = null;

  function clearOutcomeTimers() {
    clearInterval(outcomeTimer);
    clearTimeout(outcomeHideTimer);
    outcomeTimer = null;
    outcomeHideTimer = null;
  }

  function clearOutcome() {
    clearOutcomeTimers();
    currentOutcome = null;
    outcomeCard.hidden = true;
    refreshModeActions();
  }

  const OUTCOME_ACTIONS = {
    open_description: 'Open description',
    try_again: 'Try again',
    send_anyway: 'Send anyway',
    never_on_site: 'Never on this site',
  };

  async function canBlockUrls() {
    const response = await chrome.runtime.sendMessage({ type: 'GET_MANAGER_EXTENSION_FEATURES' }).catch(() => null);
    return response?.ok === true && response.canManageJobDetectionUrlRules === true;
  }

  async function runOutcomeAction(action, button) {
    const outcome = currentOutcome;
    if (!outcome) return;
    if (action === 'open_description' && outcome.descriptionUrl) {
      location.assign(outcome.descriptionUrl);
      return;
    }
    if (action === 'never_on_site') {
      const urlButton = menu.querySelector('[data-action="page_exclusions"]');
      outcomeCard.hidden = true;
      await openPageExclusionPanel(urlButton || button, { prefillBlockedUrl: outcome.blockedUrlFragment || '' });
      return;
    }
    button.disabled = true;
    try {
      const response = await chrome.runtime.sendMessage({ type: 'QTS_GET_JD_RETRY', force: action === 'send_anyway' });
      if (!response?.ok) throw new Error(response?.error || 'Could not run Get JD again.');
      clearOutcome();
      showToast(action === 'send_anyway' ? 'Sending this page to Get JD…' : 'Checking this page again…');
    } catch (error) {
      showToast(error?.message || 'Could not run Get JD again.', 'error');
      button.disabled = false;
    }
  }

  async function showOutcome(outcome) {
    if (!active) return;
    if (outcome?.kind === 'clear') {
      clearOutcome();
      return;
    }
    if (!outcome?.message || (outcome.pageUrl && outcome.pageUrl !== location.href)) return;
    clearOutcomeTimers();
    currentOutcome = outcome;
    outcomeCard.className = `outcome tone-${outcome.tone || 'success'}`;
    syncGetJdDocking();
    outcomeMessage.textContent = outcome.message;
    outcomeAutoInput.checked = outcome.autoClose !== false;
    outcomeActions.replaceChildren();
    const actions = Array.isArray(outcome.actions) ? outcome.actions : [];
    const allowBlocking = actions.includes('never_on_site') && await canBlockUrls();
    if (!active || currentOutcome !== outcome) return;
    actions
      .filter((action) => OUTCOME_ACTIONS[action] && (action !== 'never_on_site' || allowBlocking))
      .forEach((action, index) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = OUTCOME_ACTIONS[action];
        if (index === 0) button.className = 'primary';
        button.addEventListener('click', () => runOutcomeAction(action, button));
        outcomeActions.appendChild(button);
      });
    outcomeCard.hidden = false;
    refreshModeActions();
    const seconds = outcome.closeDeadline
      ? Math.max(0, Math.ceil((outcome.closeDeadline - Date.now()) / 1000))
      : Number(outcome.closeInSeconds) || 0;
    if (outcome.kind !== 'done') {
      outcomeCountdown.hidden = true;
      return;
    }
    if (seconds <= 0) {
      // Nothing to close here (auto-close is off or not allowed on this tab): the message fades out.
      outcomeCountdown.hidden = true;
      outcomeHideTimer = setTimeout(clearOutcome, 6000);
      return;
    }
    const keepOpen = document.createElement('button');
    keepOpen.type = 'button';
    keepOpen.className = 'primary';
    keepOpen.textContent = 'Keep open';
    keepOpen.addEventListener('click', () => {
      keepOutcomeTabOpen();
      clearOutcomeTimers();
      outcomeCountdown.textContent = 'This tab stays open.';
      keepOpen.remove();
      outcomeHideTimer = setTimeout(clearOutcome, 4000);
    });
    outcomeActions.appendChild(keepOpen);
    let remaining = seconds;
    const tick = () => {
      outcomeCountdown.hidden = false;
      outcomeCountdown.textContent = `Closing this tab in ${remaining} s…`;
    };
    tick();
    outcomeTimer = setInterval(() => {
      remaining -= 1;
      if (remaining > 0) {
        tick();
        return;
      }
      clearOutcomeTimers();
      outcomeCountdown.textContent = 'Closing…';
      chrome.runtime.sendMessage({ type: 'QTS_GET_JD_CLOSE_TAB', pageUrl: outcome.pageUrl })
        .then((response) => {
          if (response?.ok) return;
          outcomeCountdown.textContent = 'This tab stays open.';
          keepOpen.remove();
          outcomeHideTimer = setTimeout(clearOutcome, 4000);
        })
        .catch(() => {});
    }, 1000);
  }

  outcomeClose.addEventListener('click', () => {
    if (currentOutcome?.kind === 'done') keepOutcomeTabOpen();
    // Hiding a notice keeps the orange dot (opening the panel shows it again); hiding a countdown also keeps the tab open.
    if (currentOutcome?.kind === 'notice') {
      clearOutcomeTimers();
      outcomeCard.hidden = true;
    } else {
      clearOutcome();
    }
  });
  outcomeAutoInput.addEventListener('change', () => {
    const enabled = outcomeAutoInput.checked;
    chrome.runtime.sendMessage({ type: 'QTS_SET_GET_JD_AUTO_CLOSE', enabled }).catch(() => {});
    if (!enabled && outcomeTimer) {
      keepOutcomeTabOpen();
      clearOutcomeTimers();
      outcomeCountdown.textContent = 'Auto-close is off. This tab stays open.';
      outcomeActions.querySelector('.primary')?.remove();
      outcomeHideTimer = setTimeout(clearOutcome, 4000);
    }
  });

  function keepOutcomeTabOpen() {
    chrome.runtime.sendMessage({ type: 'QTS_GET_JD_KEEP_OPEN' }).catch(() => {});
    if (currentOutcome) {
      currentOutcome = { ...currentOutcome, closeInSeconds: 0, closeDeadline: 0 };
      globalThis.__qtsPendingLauncherOutcome = currentOutcome;
    }
  }

  function appendDetail(label, value, className = '') {
    const wrapper = document.createElement('div');
    const term = document.createElement('dt');
    term.textContent = label;
    const description = document.createElement('dd');
    description.textContent = value || 'Not detected';
    if (className) description.className = className;
    wrapper.append(term, description);
    details.appendChild(wrapper);
  }

  function showPreview(job) {
    details.replaceChildren();
    appendDetail('Title', job?.title);
    appendDetail('Company', job?.company);
    appendDetail('URL', job?.jobUrl);
    appendDetail('Job description', job?.description, 'description');
    preview.hidden = false;
  }

  // The footer names who is signed in (display name and role only; never a token).
  async function syncWho(signedIn) {
    const user = signedIn ? (await chrome.storage.local.get(['qtsSessionUser'])).qtsSessionUser : null;
    const name = String(user?.displayName || user?.name || '').trim();
    who.hidden = !name;
    if (!name) return;
    whoName.textContent = name;
    whoName.title = name;
    whoRole.textContent = String(user.role || '').replace(/_/g, ' ');
    whoAvatar.textContent = name.split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase();
  }

  async function syncSessionAction() {
    const button = menu.querySelector('[data-action="session"], [data-session-action]');
    if (!button) return launcher.classList.contains('signed-in');
    // The service worker publishes only the session expiry; the token never reaches this page.
    const stored = await chrome.storage.local.get(['authExpiresAt']);
    const expiresAt = Number(stored.authExpiresAt) || 0;
    const signedIn = expiresAt > Date.now();
    const wasSignedIn = launcher.classList.contains('signed-in');
    launcher.classList.toggle('signed-in', signedIn);
    // Signed in just after the panel opened: read today's counts now.
    if (signedIn && !wasSignedIn) refreshDailyCounts();
    menu.classList.toggle('signed-out', !signedIn);
    // The pinned Easy Apply panel: shown while signed in, with its candidate as stored.
    syncEasyPin().catch(() => {});
    button.dataset.sessionAction = signedIn ? 'sign_out' : 'sign_in';
    button.setAttribute('aria-label', signedIn ? 'Sign Out' : 'Sign In');
    const label = button.querySelector('.action-icon + span');
    setIcon(button.querySelector('.action-icon'), signedIn ? 'sign_out' : 'sign_in');
    if (label) label.textContent = signedIn ? 'Sign Out' : 'Sign In';
    syncWho(signedIn).catch(() => {});
    // Signed out, an open Sign In card stays put: sign-in clears the old session first, which lands here mid-login.
    if (signedIn) {
      hideSignInForm(false);
    } else {
      if (signInForm.hidden) setOpen(false);
      preview.hidden = true;
      if (expiresAt > 0) {
        chrome.storage.local.set({ qtsExtensionStatus: null, qtsGetJdOn: false }).catch((error) => {
          if (!launcherContextGone(error)) console.error('[QTS extension] Could not clear expired extension status:', error);
        });
      }
    }
    return signedIn;
  }

  // Every status has one home: each mode's row (a chip and one line of what it is doing), this
  // page's Get JD result in its card, and the tab's one dot for the most urgent state. What a click
  // answered (a failure, or a warning) stays under its row until the next click: [text, 'error' | 'warn'].
  const rowNotes = new Map();
  let pageNote = null;

  // A row's list: one card per item (an application waiting, the job Generation writes). Each card
  // has who and which job, an optional status line (with a step bar), and Open, which shows its tab.
  // tone colours the list's guide line: needs (orange), running (green) or failed (red).
  function renderSub(action, items, tone = '') {
    const list = menu.querySelector(`[data-sub-for="${action}"]`);
    list.replaceChildren();
    list.hidden = !items.length;
    list.className = `action-sub ${tone}`.trim();
    for (const entry of items) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'sub-item';
      item.title = entry.openTitle || 'Show its page';
      const initials = entry.avatar || String(entry.name || '').split(/\s+/).filter(Boolean).slice(0, 2).map((word) => word[0].toUpperCase()).join('');
      const text = document.createElement('span');
      text.className = 'sub-text';
      text.append(
        Object.assign(document.createElement('span'), { className: 'sub-name', textContent: entry.name || 'Candidate' }),
        Object.assign(document.createElement('span'), { className: 'sub-job', textContent: [entry.company, entry.title].filter(Boolean).join(' · ') }),
      );
      if (entry.status) {
        const status = Object.assign(document.createElement('span'), { className: `sub-status ${entry.statusType || ''}`.trim() });
        if (entry.progress != null) {
          const bar = Object.assign(document.createElement('span'), { className: 'sub-bar' });
          const fill = Object.assign(document.createElement('span'), { className: 'sub-fill' });
          fill.style.width = `${Math.round(Math.min(Math.max(entry.progress, 0), 1) * 100)}%`;
          bar.append(fill);
          status.append(bar);
        }
        status.append(Object.assign(document.createElement('span'), { textContent: entry.status }));
        text.append(status);
      }
      item.append(
        Object.assign(document.createElement('span'), { className: 'sub-avatar', textContent: initials || '?' }),
        text,
        Object.assign(document.createElement('span'), { className: 'sub-go', textContent: entry.goLabel || 'Open ›' }),
      );
      item.addEventListener('click', async () => {
        const reply = entry.onOpen ? await entry.onOpen().catch((error) => ({ ok: false, error: error?.message })) : await chrome.runtime.sendMessage(entry.open).catch(() => null);
        if (!reply?.ok) showToast(reply?.error || 'QTS could not show that page.', 'error');
      });
      list.appendChild(item);
    }
  }

  // Today's counts, read while the panel is open: when it opens, when the sign-in is known (it can
  // come just after opening), every minute, and (at most every 5 seconds) after a job is saved or an
  // application changes. A failed read is tried again a few seconds later (3 times), so the tiles
  // never stay on "–" because of one slow or failed answer.
  let countsAskedAt = 0;
  let countsTimer = null;
  let countsRetries = 0;
  let countsEvery = null;
  // (2026-11-28: was every minute, which kept the database awake while a panel stayed open; the counts
  // are read again on opening and after each application or saved job anyway.)
  const COUNTS_REFRESH_MS = 10 * 60_000;
  const COUNTS_RETRY_MS = 3_000;
  const COUNTS_MAX_RETRIES = 3;
  function showCountsProblem(message) {
    stats.title = message ? `Today's counts could not be read: ${message}` : '';
  }
  const countValues = () => [...stats.querySelectorAll('.stat-value')];
  const countsShown = () => countValues().every((value) => /^\d+$/.test(value.textContent));
  // Loading: shimmer, unless numbers already show (a refresh keeps them, so nothing flickers).
  function showCountsLoading() {
    stats.classList.remove('failed');
    if (countsShown()) return;
    for (const value of countValues()) { value.textContent = ''; value.classList.add('is-loading'); }
  }
  function showCountsFailed(message) {
    showCountsProblem(message);
    if (countsShown()) return;
    stats.classList.add('failed');
    stats.title = `Today's counts could not be read: ${message} Click to try again.`;
    for (const value of countValues()) { value.classList.remove('is-loading'); value.textContent = '⚠'; }
  }
  stats.addEventListener('click', () => { if (stats.classList.contains('failed')) refreshDailyCounts(); });
  function refreshDailyCounts({ retry = false, timed = false } = {}) {
    if (!active) return;
    if (!launcher.classList.contains('open') || !launcher.classList.contains('signed-in')) return;
    if (!retry) countsRetries = 0;
    showCountsLoading();
    clearTimeout(countsTimer);
    const wait = retry ? COUNTS_RETRY_MS : Math.max(0, countsAskedAt + 5000 - Date.now());
    countsTimer = setTimeout(async () => {
      if (!active || !launcher.classList.contains('open') || !launcher.classList.contains('signed-in')) return;
      countsAskedAt = Date.now();
      // (timed: the 10-minute refresh, which the worker skips while the Manager is away from the PC.)
      // (2026-12-24) ready: each account's ready counts come back too, so "all 31" stays fresh (no extra call).
      const reply = await chrome.runtime.sendMessage({ type: 'QTS_DAILY_COUNTS', ...(timed ? { timed: true } : {}), ...(candidate.loaded ? { ready: true } : {}) })
        .catch((error) => ({ ok: false, error: error instanceof Error ? error.message : String(error) }));
      if (!reply?.ok) {
        const message = String(reply?.error || reply?.message || 'Unknown error.');
        // This page's QTS is from before an extension reload: it no longer reaches the extension; the
        // reloaded page's own panel takes over. Nothing to show or log.
        if (/extension context invalidated/i.test(message)) return;
        // The extension's worker restarted while it was asked (a reload, or Chrome woke it again): the
        // answer was lost, not refused. Asked again quietly; only the last failed try is shown and logged.
        const restarted = /message channel closed|receiving end does not exist|could not establish connection/i.test(message);
        if (countsRetries < COUNTS_MAX_RETRIES) {
          if (!restarted) showCountsProblem(message);
          countsRetries += 1;
          refreshDailyCounts({ retry: true });
        } else {
          console.warn('[QTS launcher] Could not refresh daily counts:', message);
          showCountsProblem(message);
          showCountsFailed(message);
        }
        return;
      }
      // Skipped (away): the counts shown stay as they are.
      if (reply.skipped === true) return;
      countsRetries = 0;
      showCountsProblem('');
      stats.classList.remove('failed');
      for (const key of ['urls', 'jobs', 'applied']) {
        const value = stats.querySelector(`.stat.${key} .stat-value`);
        const text = String(Number(reply[key]) || 0);
        const changed = value.textContent !== text;
        value.classList.remove('is-loading');
        value.textContent = text;
        if (changed) { value.classList.remove('fresh'); void value.offsetWidth; value.classList.add('fresh'); }
      }
      if (reply.ready && typeof reply.ready === 'object') applyReadyCounts(reply.ready);
    }, wait);
  }
  // While the panel is open the counts stay fresh; closed, nothing is asked.
  function keepCountsFresh(open) {
    clearInterval(countsEvery);
    countsEvery = open ? setInterval(() => refreshDailyCounts({ timed: true }), COUNTS_REFRESH_MS) : null;
  }

  // Each Generation job running at once keeps its state in its own key (the first one the original key).
  const GENERATION_LANE_STATE_KEYS = ['qtsGenerationBrowserState', ...[1, 2, 3, 4].map((lane) => `qtsGenerationBrowserState:${lane}`)];

  // Generation's steps, as its browser state names them (6 in all).
  const GENERATION_STEPS = {
    preparing_prompt: [1, 'Preparing the prompt'],
    opening_chatgpt: [2, 'Opening ChatGPT'],
    sending_prompt: [3, 'Sending the prompt'],
    waiting_for_response: [4, 'ChatGPT is writing'],
    validating_response: [5, 'Checking the answer'],
    response_saved: [6, 'Making the PDFs'],
    downloading: [6, 'Downloading the PDFs'],
  };

  // Two switches per Chrome: Get JD on/off (qtsGetJdOn) and the work slot (qtsExtensionStatus:
  // generation or apply). Each running mode turns its own button into its own Cancel.
  async function syncModeActions() {
    const stored = await chrome.storage.local.get([
      'qtsExtensionStatus', 'qtsGetJdOn', ...GENERATION_LANE_STATE_KEYS, 'qtsGenerationNotice', 'qtsApplyState',
      'qtsApplyKind', 'qtsAutoApplyState', 'qtsGetJdNotificationState', 'authExpiresAt', 'qtsSessionUser',
    ]);
    const workStatus = stored.qtsExtensionStatus;
    const getJdOn = stored.qtsGetJdOn === true;
    // Closed, only the tab's dot is updated: the rows, lists and pickers wait for catchUpPanel.
    const render = panelShowing();
    if (!render) panelStale = true;
    // Apply and Auto Apply share the work slot ('apply'); qtsApplyKind says which holds it.
    const autoApplyOn = workStatus === 'apply' && stored.qtsApplyKind === 'auto';
    const rows = {
      get_jd: { label: 'Get JD', active: getJdOn },
      generation: { label: 'Generation', active: workStatus === 'generation' },
      apply: { label: 'Apply', active: workStatus === 'apply' && !autoApplyOn },
      auto_apply: { label: 'Auto Apply', active: autoApplyOn },
    };

    if (getJdOn) {
      rows.get_jd.chip = ['On', 'on'];
      rows.get_jd.detail = currentOutcome?.kind === 'notice'
        ? ['This page needs you: see the card beside the panel.', 'warn']
        : pageNote?.url === location.href ? [pageNote.text, ''] : ['Checking each job page you open.', ''];
    }
    const results = render && getJdOn && Number(stored.authExpiresAt) > Date.now()
      ? globalThis.__qtsGetJdNotifications?.recentResults(stored.qtsGetJdNotificationState, stored) || [] : [];
    // This page's manual review, left with "‹ QTS" or Cancel: one click goes back to it.
    const review = globalThis.__qtsGetJdReview;
    const checking = review?.draftAvailable?.() === true;
    const checked = review?.checkedAvailable?.() === true;
    const reviewItems = render && getJdOn && review?.manualReviewAvailable?.() ? [{
      name: checking ? 'Check this job before Gemini' : checked ? 'Show this job\'s check' : 'Choose candidates for this page',
      company: document.title || location.hostname,
      avatar: '✓', goLabel: checking ? 'Check ›' : checked ? 'Show ›' : 'Review ›',
      openTitle: checking ? 'Show the job read from this page' : checked ? 'Show the progress or result of the check' : 'Show the candidates for this job',
      onOpen: async () => { setOpen(false); review.openReview(); return { ok: true }; },
    }] : [];
    if (render) renderSub('get_jd', [...reviewItems, ...results.map((entry) => {
      let site = ''; try { site = new URL(entry.pageUrl).hostname; } catch { /* Historical entries can lack a URL. */ }
      const time = Number(entry.updatedAt) > 0 ? new Date(entry.updatedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
      return {
        name: entry.title || entry.pageTitle || site || 'Job result', company: entry.company || site,
        title: entry.label || (entry.status === 'success' ? 'Completed' : entry.status),
        avatar: ({ saved: '✓', updated: '✓', review: '!', partial: '!', failed: '×', skipped: '↷', cancelled: '–' })[entry.outcome] || '•',
        status: [entry.message, time].filter(Boolean).join(' · '),
        statusType: ['failed', 'partial'].includes(entry.outcome) ? 'error' : '',
        openTitle: 'Show the existing job tab, or reopen its page if it has closed',
        goLabel: 'Open page ›', open: { type: 'QTS_OPEN_GET_JD_RESULT', operationId: entry.operationId },
      };
    })]);
    // Generation's latest step (with its job) or notice, whichever is newer. Several jobs at once
    // (Concurrent Generation): one state per lane, each job with its own card.
    const laneStates = GENERATION_LANE_STATE_KEYS.map((key) => stored[key]).filter((entry) => entry && typeof entry === 'object');
    const state = [...laneStates].sort((left, right) => (Date.parse(right.updatedAt) || 0) - (Date.parse(left.updatedAt) || 0))[0] || {};
    const notice = stored.qtsGenerationNotice || {};
    const fromState = state.message ? { text: state.message, type: state.messageType, at: Date.parse(state.updatedAt) || 0, job: true } : null;
    const latest = [
      fromState,
      notice.message && { text: notice.message, type: 'info', at: Date.parse(notice.updatedAt) || 0 },
    ].filter(Boolean).sort((left, right) => right.at - left.at)[0];
    const step = GENERATION_STEPS[state.phase];
    const jobFailed = latest?.job === true && latest.type === 'error';
    let generationCards = [];
    if (rows.generation.active || latest?.type === 'error') {
      rows.generation.chip = latest?.type === 'error' ? ['Failed', 'failed'] : ['Running', 'on'];
      // The jobs being written (or the one that failed) as cards under the row, oldest lane first.
      const laneCards = laneStates.map((laneState) => {
        const laneStep = GENERATION_STEPS[laneState.phase];
        const laneFailed = laneState === state && jobFailed;
        if (!laneState.jobId || !(laneFailed || (rows.generation.active && laneStep))) return null;
        return {
          name: laneState.candidateName,
          company: laneState.company,
          title: laneState.jobTitle,
          status: laneFailed ? laneState.message : `${laneStep[0]}/6 · ${laneStep[1]}`,
          statusType: laneFailed ? 'error' : '',
          progress: laneFailed ? null : laneStep[0] / 6,
          open: { type: 'QTS_SHOW_GENERATION', ...(Number.isInteger(laneState.chatTabId) ? { chatTabId: laneState.chatTabId } : {}) },
          openTitle: 'Show the ChatGPT tab writing it',
        };
      }).filter(Boolean);
      if (laneCards.length) {
        generationCards = laneCards;
        rows.generation.detail = jobFailed
          ? ['This job failed: see why below.', 'error']
          : laneCards.length > 1
            ? [`Writing ${laneCards.length} résumés and cover letters at once.`, '']
            : ['Writing the résumé and cover letter, one job at a time.', ''];
      } else {
        rows.generation.detail = latest ? [latest.text, latest.type === 'error' ? 'error' : ''] : ['Looking for the next ready job.', ''];
      }
    }
    if (render) renderSub('generation', generationCards, jobFailed ? 'failed' : 'running');

    // Apply's or Auto Apply's application (one engine since 2026-11-28): its step and what it waits for,
    // from its run state.
    const engineRow = autoApplyOn ? 'auto_apply' : workStatus === 'apply' ? 'apply' : null;
    const autoRun = engineRow ? (stored.qtsAutoApplyState?.runs || [])[0] : null;
    const AUTO_PHASES = {
      starting: 'Opening the form',
      filling: 'Filling',
      ai: 'Asking the AI about the questions left',
      next: 'Going to the next step',
      needs_you: 'Needs you: see the panel on the form',
      final: 'Ready: check it, then click the site\'s Submit',
      submitted: 'Submitted? Answer on the panel',
    };
    if (engineRow) {
      const waiting = ['needs_you', 'final', 'submitted'].includes(autoRun?.phase);
      rows[engineRow].chip = waiting ? ['Waiting for you', 'needs'] : ['Running', 'on'];
      rows[engineRow].detail = autoRun
        ? [`Step ${autoRun.step || 1} · ${autoRun.phase === 'ai' && autoRun.ai ? `Asking ${autoRun.ai.provider}${autoRun.ai.focused ? ' (its tab is shown while it answers)' : ' (in the background)'}` : AUTO_PHASES[autoRun.phase] || 'Working'}${autoRun.unresolved ? ` · ${autoRun.unresolved} left for you` : ''}`, waiting ? 'warn' : '']
        : ['Looking for a ready job.', ''];
    }

    // One work slot per Chrome: the other mode says why it cannot start instead of failing on a click.
    const busy = {
      generation: workStatus === 'apply' ? `${autoApplyOn ? 'Auto Apply' : 'Apply'} is running in this Chrome. Stop it first.` : '',
      apply: workStatus === 'generation' ? 'Generation is running in this Chrome. Stop it first.'
        : autoApplyOn ? 'Auto Apply is running in this Chrome. Stop it first.' : '',
      auto_apply: workStatus === 'generation' ? 'Generation is running in this Chrome. Stop it first.'
        : workStatus === 'apply' && !autoApplyOn ? 'Apply is running in this Chrome. Stop it first.' : '',
    };
    if (workStatus === 'cancel') {
      for (const action of ['generation', 'apply', 'auto_apply']) busy[action] = 'Stopping the previous run. You can choose the next account while it finishes.';
    }

    let failed = false;
    for (const [action, row] of Object.entries(rows)) {
      const note = rowNotes.get(action);
      const chip = note?.[1] === 'error' ? ['Failed', 'failed'] : busy[action] ? ['Busy', ''] : row.chip;
      const detail = note || (busy[action] ? [busy[action], ''] : row.detail);
      if (chip?.[1] === 'failed') failed = true;
      const button = render ? menu.querySelector(`[data-action="${action}"]`) : null;
      if (!button) continue;
      const active = row.active;
      button.classList.toggle('running', active);
      button.classList.toggle('busy', Boolean(busy[action]));
      button.disabled = Boolean(busy[action]);
      button.dataset.modeAction = active ? (action === 'get_jd' ? 'cancel_get_jd' : 'cancel_status') : action;
      const defaultLabel = row.label;
      // The name stays; the Stop button (or Get JD's switch) at the end says what a click does.
      button.setAttribute('aria-label', active ? `Cancel ${defaultLabel}` : defaultLabel);
      button.title = active ? `Stop ${defaultLabel}` : `Start ${defaultLabel}`;
      // (2026-12-03) The mode's real Start button says the same: Start, Stop while it runs, dimmed while busy.
      const startPicker = workPickers.get(action);
      if (startPicker?.startButton) {
        startPicker.startButton.textContent = active ? 'Stop' : 'Start';
        startPicker.startButton.classList.toggle('running', active);
        startPicker.startButton.setAttribute('aria-label', active ? `Stop ${defaultLabel}` : `Start ${defaultLabel}`);
        startPicker.running = active;
        startPicker.busyText = busy[action] ? String(busy[action]) : '';
        startPicker.defaultTitle = button.title;
        refreshStartButton(action);
      }
      if (action === 'get_jd') button.setAttribute('aria-pressed', String(active));
      const tag = button.querySelector('.action-tag');
      tag.textContent = chip?.[0] || '';
      tag.className = `action-tag ${chip?.[1] || ''}`.trim();
      const line = button.querySelector('.action-detail');
      line.textContent = detail?.[0] || '';
      line.className = `action-detail ${detail?.[1] || ''}`.trim();
    }

    // The running application's card, under the row of the mode that runs it (Apply or Auto Apply).
    // (2026-12-10: Apply's old list read a removed variable, so window.open, "open.map is not a function".)
    const runCard = autoRun ? [{
      name: autoRun.candidate,
      company: autoRun.company,
      title: autoRun.title,
      status: `Step ${autoRun.step || 1} · ${AUTO_PHASES[autoRun.phase] || 'Working'}`,
      statusType: ['needs_you', 'final', 'submitted'].includes(autoRun.phase) ? 'warn' : '',
      open: { type: 'QTS_SHOW_APPLICATION', attemptId: autoRun.attemptId },
      openTitle: 'Show this application',
    }] : [];
    if (render) renderSub('apply', engineRow === 'apply' ? runCard : [], 'running');
    if (render) renderSub('auto_apply', engineRow === 'auto_apply' ? runCard : [], 'running');

    const needs = currentOutcome?.kind === 'notice'
      || ['needs_you', 'final', 'submitted'].includes(autoRun?.phase);
    launcher.classList.toggle('needs', needs);
    launcher.classList.toggle('failed', !needs && failed);
    launcher.classList.toggle('running', !needs && !failed && Object.values(rows).some((row) => row.active));
    if (!render) return;
    // The candidate stays fixed while a run uses it.
    candidate.select.disabled = ['generation', 'apply'].includes(workStatus)
      || [...workPickers.values()].some((picker) => picker.cancelling);
    // Every status change of a run lands here: the open lists are only updated, never rebuilt.
    for (const action of workPickers.keys()) updateWorkPicker(action);
  }

  function refreshModeActions() {
    syncModeActions().catch((error) => {
      console.warn('[QTS launcher] Could not refresh workflow status:', error);
    });
  }

  async function runAction(action, button) {
    if (action === 'custom') {
      toggleCustomForm();
      return;
    }
    if (action === 'bulk_add') {
      if (!(await syncSessionAction())) { showSignInForm(); return; }
      // (2026-12-23) A paste box opens under the button; Scan there reads the links and shows the Bulk add page.
      openBulkBox();
      return;
    }
    if (action === 'text_highlights') {
      await openHighlightPanel(button);
      return;
    }
    if (action === 'page_exclusions') {
      await openPageExclusionPanel(button);
      return;
    }
    if (action === 'auto_apply_custom_urls') {
      await openAutoApplyCustomUrlsPanel(button);
      return;
    }
    if (action === 'apply_pdf_folder') {
      await openApplyPdfFolderPanel(button);
      return;
    }
    // The panel stays open: the row itself shows what the click changed.
    const row = ['get_jd', 'generation', 'apply', 'auto_apply'].includes(action) ? action : null;
    if (row) rowNotes.delete(row);
    button.disabled = true;
    try {
      const resolvedAction = action === 'session'
        ? button.dataset.sessionAction || 'sign_in'
        : button.dataset.modeAction || action;
      if (resolvedAction === 'sign_in') {
        showSignInForm();
        return;
      }
      if (resolvedAction !== 'sign_out' && !(await syncSessionAction())) {
        showSignInForm();
        return;
      }
      // A chosen candidate scopes the run to its checked jobs (all of them if the list was never opened);
      // "All accounts" sends no selection, so the mode works through every account.
      const picker = workPickers.get(resolvedAction);
      let selection;
      // No candidate chosen: the checked jobs of every candidate once the list was opened (else all jobs).
      if (picker && (candidate.select.value || picker.loaded || picker.loading)) {
        if (!picker.loaded && !picker.loading) await loadWorkJobs(resolvedAction);
        if (picker.loading) throw new Error('The jobs are still loading. Try again in a moment.');
        if (picker.error) throw new Error(picker.error);
        if (!picker.selected.size) {
          throw new Error(picker.jobs.length ? 'Select at least one job before starting.' : `Nothing is ready for ${picker.label}${candidate.select.value ? ' for this candidate' : ''}.`);
        }
        selection = { candidateId: candidate.select.value || null, jobIds: [...picker.selected] };
      }
      const response = await chrome.runtime.sendMessage({
        type: 'QTS_PAGE_ACTION',
        action: resolvedAction,
        ...(resolvedAction === 'cancel_status' ? { expectedAction: action } : {}),
        ...(selection ? { selection } : {}),
      });
      // No QTS_Resume folder saved yet: nothing started. The row says so and the folder setting opens.
      if (response?.resumeFolderRequired && row) {
        rowNotes.set(row, [response.error, 'warn']);
        const folderButton = menu.querySelector('[data-action="apply_pdf_folder"]');
        if (folderButton) await openApplyPdfFolderPanel(folderButton);
        return;
      }
      if (!response?.ok) throw new Error(response?.error || 'Could not run this QTS action.');
      if (resolvedAction === 'sign_out') {
        preview.hidden = true;
        hideSignInForm();
        globalThis.__qtsPageToast?.clear();
        await syncSessionAction();
      } else if (['get_jd', 'generation', 'apply', 'auto_apply', 'cancel_status', 'cancel_get_jd'].includes(resolvedAction)) {
        if (row && response.warning) rowNotes.set(row, [response.message || 'Started with a warning.', 'warn']);
        if (resolvedAction === 'get_jd') {
          showToast(response.message || 'Get JD is on. QTS checks each job page you open.', 'success');
          if (response.appliedCleanupCount > 0) askAppliedCleanup(response.appliedCleanupCount);
        } else if (resolvedAction === 'cancel_get_jd') {
          showToast('Get JD is off.', 'info');
        }
        await syncModeActions();
      }
    } catch (error) {
      if (row) rowNotes.set(row, [error?.message || 'Could not run this QTS action.', 'error']);
      else showToast(error?.message || 'Could not run this QTS action.', 'error');
    } finally {
      button.disabled = false;
      if (row) refreshModeActions();
    }
  }

  // Keyboard shortcuts (manifest commands, changeable in Chrome). Their toasts have no duplicate
  // key: pressing one on, off and on again shows each change.
  const shortcutToast = (message, type) => globalThis.__qtsPageToast?.show(message, { type });

  // A shortcut pressed while signed out opens Sign In and says what to do then.
  async function signedInForShortcut(shortcut, purpose) {
    if (await syncSessionAction()) return true;
    showSignInForm();
    shortcutToast(`Sign in to QTS first, then ${shortcut ? `press ${shortcut}` : 'use the shortcut'} to ${purpose}.`, 'warn');
    return false;
  }

  // The Get JD shortcut (Alt+G): what a click on Get JD's row does, then a toast says what changed.
  // A second press while the first is still switching is ignored.
  let getJdShortcutRunning = false;
  async function toggleGetJdFromShortcut(shortcut) {
    if (getJdShortcutRunning) return;
    getJdShortcutRunning = true;
    const toast = shortcutToast;
    const pressAgain = (turnedOn) => (shortcut ? ` Press ${shortcut} to turn it ${turnedOn ? 'off' : 'on again'}.` : '');
    rowNotes.delete('get_jd');
    try {
      if (!(await signedInForShortcut(shortcut, 'turn on Get JD'))) return;
      const turnOn = (await chrome.storage.local.get('qtsGetJdOn')).qtsGetJdOn !== true;
      const response = await chrome.runtime.sendMessage({ type: 'QTS_PAGE_ACTION', action: turnOn ? 'get_jd' : 'cancel_get_jd' });
      if (!response?.ok) throw new Error(response?.error || `Could not turn Get JD ${turnOn ? 'on' : 'off'}.`);
      toast(
        turnOn ? `Get JD is on. QTS checks each job page you open.${pressAgain(true)}` : `Get JD is off.${pressAgain(false)}`,
        turnOn ? 'success' : 'info',
      );
      if (turnOn && response.appliedCleanupCount > 0) askAppliedCleanup(response.appliedCleanupCount);
    } catch (error) {
      const message = error?.message || 'Could not switch Get JD.';
      rowNotes.set('get_jd', [message, 'error']);
      toast(message, 'error');
    } finally {
      getJdShortcutRunning = false;
      refreshModeActions();
    }
  }

  // The Highlight shortcut (Alt+H): open, the panel closes as its Back button does; otherwise what a
  // click on the Highlight button does (another settings page open switches to Highlight). Without
  // access the button's own check says to ask the Super Admin; a press while it opens is ignored.
  async function toggleHighlightsFromShortcut(shortcut) {
    const review = globalThis.__qtsGetJdReview;
    if (review?.openManagerSettingsPanel?.() === 'text-highlights') {
      review.closeManagerSettings();
      return;
    }
    if (!(await signedInForShortcut(shortcut, 'open Highlight'))) return;
    const button = menu.querySelector('[data-action="text_highlights"]');
    if (!button || button.disabled) return;
    await openHighlightPanel(button);
  }

  async function handleLauncherClick() {
    // The launcher is only visible while signed in; a session that just expired hides it here.
    if (!(await syncSessionAction())) return;
    const review = globalThis.__qtsGetJdReview;
    if (review?.manualReviewAvailable?.()) {
      setOpen(false);
      review.openReview();
      return;
    }
    const opening = !launcher.classList.contains('open');
    // Up to date before it shows, so a click never acts on an old row.
    if (opening) await catchUpPanel();
    setOpen(opening);
    rememberOpen(opening);
    // Opening QTS ends any idle back-off: this Chrome checks for work right away.
    if (opening) chrome.runtime.sendMessage({ type: 'QTS_ACTIVITY' }).catch(() => {});
    if (opening) loadAllWorkAccounts();
    if (opening) syncTextHighlightAction(true).catch(() => {});
    // A Get JD notice hidden earlier shows again beside the panel (the orange dot stands for it).
    if (opening && currentOutcome?.kind === 'notice') outcomeCard.hidden = false;
  }
  main.addEventListener('click', () => {
    handleLauncherClick().catch((error) => {
      console.warn('[QTS launcher] Could not switch panels:', error);
    });
  });
  menu.querySelectorAll('[data-action]').forEach((button) => {
    button.addEventListener('click', () => runAction(button.dataset.action, button));
  });
  // Signed out, closing the panel also discards what was typed into the sign-in form.
  menuHide.addEventListener('click', () => {
    if (!signInForm.hidden) hideSignInForm();
    else { setOpen(false); rememberOpen(false); }
  });
  close.addEventListener('click', () => { preview.hidden = true; });
  // Page-wide listeners belong to this launcher instance and are removed by disable().
  const onStorageChanged = (changes, area) => {
    if (!active || area !== 'local') return;
    if (changes.qtsServerConfigError) showConfigError(changes.qtsServerConfigError.newValue);
    if (changes.authExpiresAt) {
      accountsVersion += 1;
      accountsRequest = null;
      candidate.accounts = []; candidate.loaded = false;
      candidate.select.replaceChildren(new Option('All accounts', ''));
      resetWorkPickers();
      renderCandidate();
      // What the panel lists for the previous session (its results, candidates and jobs) goes at
      // once, open or not; the rest fills when the panel next opens.
      for (const action of ['get_jd', 'generation', 'apply', 'auto_apply']) renderSub(action, []);
      syncSessionAction()
        .then(() => syncTextHighlightAction())
        .catch((error) => console.warn('[QTS launcher] Could not sync session after authentication changed:', error));
      // Sign-in always clears the previous session first, so a fresh expiry means a new sign-in.
      // The panel stays open and turns to the actions: that is the confirmation.
      if (changes.authExpiresAt.newValue && !changes.authExpiresAt.oldValue) {
        hideSignInForm(false);
        playActivation();
        // A new sign-in reads what Super Admin allows now (Apply, Auto Apply, tools), not the copy
        // saved before; the rows follow when it arrives (below).
        chrome.runtime.sendMessage({ type: 'GET_MANAGER_EXTENSION_FEATURES', refresh: true }).catch(() => {});
      }
    }
    // What Super Admin allows changed (a new copy after a sign-in or a settings change): the Auto Apply
    // row and the tools follow at once, also while the panel is open.
    if (changes.qtsManagerExtensionFeatures && !changes.authExpiresAt) {
      syncTextHighlightAction().catch((error) => console.warn('[QTS launcher] Could not refresh Manager tools:', error));
    }
    if (changes.qtsExtensionStatus || changes.qtsGetJdOn || GENERATION_LANE_STATE_KEYS.some((key) => changes[key])
      || changes.qtsGenerationNotice || changes.qtsApplyState || changes.qtsApplyKind || changes.qtsAutoApplyState
      || changes.qtsGetJdNotificationState || changes.authExpiresAt || changes.qtsSessionUser) refreshModeActions();
    // An application ended (submitted or not): APPLY may have changed.
    if (changes.qtsApplyState) refreshDailyCounts();
    const autoLast = changes.qtsAutoApplyState?.newValue?.last;
    if (autoLast?.endedAt && autoLast.endedAt !== changes.qtsAutoApplyState.oldValue?.last?.endedAt) autoApplyJobEnded(autoLast);
  };
  const onRuntimeMessage = (message) => {
    if (!active) return;
    if (message?.type === 'QTS_HIDE_SIGN_IN_FRAME') {
      hideSignInForm();
      return;
    }
    // A job saved here changes today's counts.
    if (message?.type === 'QTS_GET_JD_RESULT_UPDATED') {
      if (['complete', 'saved'].includes(message.result?.status)) refreshDailyCounts();
      return;
    }
    if (message?.type === 'QTS_GET_JD_OUTCOME') {
      showOutcome(message.outcome).catch(() => {});
      return;
    }
    // Get JD found no job on this page: said once, under Get JD in the panel, for this address.
    if (message?.type === 'QTS_NOT_JOB_PAGE') {
      pageNote = { url: location.href, text: 'This page is not a job page.' };
      refreshModeActions();
    }
  };
  // (2026-12-09, the Manager) Esc does nothing: the panel, its preview and the Sign In card close only
  // with their own buttons or the QTS toggle.
  function attachListeners() {
    chrome.storage.onChanged.addListener(onStorageChanged);
    chrome.runtime.onMessage.addListener(onRuntimeMessage);
    window.addEventListener('message', onWindowMessage);
  }
  function detachListeners() {
    chrome.storage.onChanged.removeListener(onStorageChanged);
    chrome.runtime.onMessage.removeListener(onRuntimeMessage);
    window.removeEventListener('message', onWindowMessage);
  }
  attachListeners();

  syncSessionAction().catch((error) => {
    console.warn('[QTS launcher] Could not refresh session status:', error);
  });
  refreshModeActions();
  // Get JD injects its review only after an admitted navigation produces a result.
  // Launcher activation alone must not initialize candidate loading on an old page.
  syncTextHighlightAction().catch((error) => {
    console.warn('[QTS text highlights] Could not verify Manager access:', error);
  });
  restoreKeptOpen().catch(() => {});
  globalThis.__qtsPageLauncher = {
    excluded: false,
    setOpen,
    showPreview,
    syncSessionAction,
    syncModeActions,
    syncTextHighlightAction,
    openPageExclusionPanel,
    toggleFromToolbar,
    toggleGetJdFromShortcut,
    toggleHighlightsFromShortcut,
    setActive(value) {
      if (active === value && (!value || host.isConnected)) return;
      active = value;
      // (The pinned Easy Apply panel goes and comes with the launcher on this page.)
      renderEasyPin();
      if (!active) {
        setOpen(false);
        hideSignInForm();
        getJdDockObserver.disconnect();
        detachListeners();
        clearTimeout(countsTimer);
        clearTimeout(activationTimer);
        clearOutcomeTimers();
        launcher.classList.remove('activated');
        dock.remove();
        host.remove();
      } else {
        (document.head || document.documentElement).appendChild(dock);
        document.documentElement.appendChild(host);
        attachListeners();
        getJdDockObserver.observe(document.documentElement, {
          attributes: true, attributeFilter: ['data-qts-get-jd-docked', 'data-qts-apply-docked'],
        });
        syncGetJdDocking();
        syncSessionAction().catch((error) => {
          console.warn('[QTS launcher] Could not refresh session status:', error);
        });
        refreshModeActions();
        syncTextHighlightAction().catch((error) => {
          console.warn('[QTS launcher] Could not refresh Manager tools:', error);
        });
        const outcome = globalThis.__qtsPendingLauncherOutcome;
        if (outcome) showOutcome(outcome).catch(() => {});
        restoreKeptOpen().catch(() => {});
      }
    },
    disable() {
      setOpen(false);
      preview.hidden = true;
      hideSignInForm();
      getJdDockObserver.disconnect();
      active = false;
      detachListeners();
      clearTimeout(countsTimer);
      clearTimeout(activationTimer);
      clearOutcomeTimers();
      document.documentElement?.removeAttribute('data-qts-menu-docked');
      dock.remove();
      host.remove();
      globalThis.__qtsPageLauncher = { excluded: true };
    },
  };
  // A focus switch can arrive while asynchronous access/session checks were running.
  if (globalThis.__qtsLauncherActive === false || document.visibilityState === 'hidden') {
    globalThis.__qtsPageLauncher.setActive(false);
  } else if (globalThis.__qtsPendingLauncherOutcome) {
    showOutcome(globalThis.__qtsPendingLauncherOutcome).catch(() => {});
  }
}

let pageLauncherInitialization = null;

// Overlapping restores (navigation plus a rule change) share one initialization instead of adding two launchers.
function initializeQtsPageLauncherOnce() {
  if (globalThis.__qtsPageLauncher) return Promise.resolve();
  if (!pageLauncherInitialization) {
    pageLauncherInitialization = initializeQtsPageLauncher().finally(() => {
      pageLauncherInitialization = null;
      // Focus can return while the first ownership query is still resolving. Reconcile that
      // one missed activation after it settles, rather than starting another concurrent mount.
      if (globalThis.__qtsLauncherActive === true && !globalThis.__qtsPageLauncher) {
        refreshPageLauncherActivity().catch(() => {});
      }
    });
  }
  return pageLauncherInitialization;
}

function restorePageLauncher() {
  if (globalThis.__qtsLauncherActive !== true) return;
  if (!globalThis.__qtsPageLauncher?.excluded) return;
  globalThis.__qtsPageLauncher = null;
  initializeQtsPageLauncherOnce().catch((error) => {
    if (!launcherContextGone(error)) console.error('[QTS extension] Could not restore page actions:', error);
  });
}

globalThis.__qtsInitializePageLauncher = initializeQtsPageLauncherOnce;
// A keyboard shortcut's message, and the launcher method that answers it.
const SHORTCUT_RUNS = new Map([
  ['QTS_GET_JD_SHORTCUT', 'toggleGetJdFromShortcut'],
  ['QTS_HIGHLIGHT_SHORTCUT', 'toggleHighlightsFromShortcut'],
]);

// Direct fallback for the Chrome command keys. Chrome can deliver the command, deliver no
// command, or change the binding; the same action is deduplicated by the timestamp below.
if (!globalThis.__qtsFallbackShortcutKeydown) {
  globalThis.__qtsFallbackShortcutKeydown = true;
  document.addEventListener('keydown', (event) => {
    if (event.repeat || event.isComposing || event.ctrlKey || event.shiftKey || event.metaKey) return;
    if (!event.altKey) return;
    const key = event.key.toLowerCase();
    if (key !== 'q' && key !== 'g' && key !== 'h') return;
    // A listener left by an extension that was reloaded or updated: Chrome throws "Extension context
    // invalidated" on any call it makes. It stays quiet; Chrome's own Alt+Q reaches the new extension,
    // which adds fresh page scripts to this tab (sendToLauncher), with their own listener.
    if (!hasValidExtensionContext()) return;
    if (key === 'q') {
      event.preventDefault();
      chrome.runtime.sendMessage({ type: 'QTS_SHORTCUT_ALT_Q' }).then((response) => {
        if (!response?.ok) globalThis.__qtsPageToast?.show(response?.error || 'QTS could not open on this page.', { type: 'error' });
      }).catch(() => {});
      return;
    }
    event.preventDefault();
    globalThis.__qtsFallbackShortcutHandled = { key, at: Date.now() };
    if (key === 'g') {
      chrome.storage.local.get('qtsGetJdOn').then((stored) => {
        const turnOn = stored.qtsGetJdOn !== true;
        return chrome.runtime.sendMessage({ type: 'QTS_PAGE_ACTION', action: turnOn ? 'get_jd' : 'cancel_get_jd' });
      }).then((response) => {
        if (!response?.ok) throw new Error(response?.error || 'Could not switch Get JD.');
        const turnOn = response.status === 'get_jd';
        globalThis.__qtsPageToast?.show(turnOn
          ? 'Get JD is on. QTS checks each job page you open. Press Alt+G to turn it off.'
          : 'Get JD is off. Press Alt+G to turn it on again.', { type: turnOn ? 'success' : 'info' });
        globalThis.__qtsPageLauncher?.syncModeActions?.();
      }).catch((error) => {
        globalThis.__qtsPageToast?.show(error?.message || 'Could not switch Get JD.', { type: 'error' });
      });
    } else {
      const run = globalThis.__qtsPageLauncher?.toggleHighlightsFromShortcut;
      if (typeof run === 'function') run('Alt+H');
    }
  });
}
// These listeners outlive any one launcher so a disabled launcher can come back.
if (!globalThis.__qtsPageLauncherNavigationListener) {
  globalThis.__qtsPageLauncherNavigationListener = true;
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'QTS_GET_JD_OUTCOME') {
      globalThis.__qtsPendingLauncherOutcome = message.outcome;
      return;
    }
    if (message?.type === 'QTS_LAUNCHER_ACTIVE') {
      updatePageLauncherActivity(message.active === true);
      return;
    }
    if (message?.type === 'QTS_TOOLBAR_ICON_CLICKED') {
      // A click before the page finishes loading starts the launcher early instead of being dropped.
      refreshPageLauncherActivity()
        .then(() => initializeQtsPageLauncherOnce())
        .then(async () => {
          const pageLauncher = globalThis.__qtsPageLauncher;
          if (!pageLauncher || pageLauncher.excluded) {
            sendResponse({ ok: false, excluded: true });
            return;
          }
          await pageLauncher.toggleFromToolbar();
          sendResponse({ ok: true });
        })
        .catch((error) => {
          if (!launcherContextGone(error)) console.error('[QTS extension] Could not respond to the toolbar icon:', error);
          sendResponse({ ok: false });
        });
      return true;
    }
    const shortcutRun = SHORTCUT_RUNS.get(message?.type);
    if (shortcutRun) {
      const fallback = globalThis.__qtsFallbackShortcutHandled;
      const fallbackKey = message.type === 'QTS_GET_JD_SHORTCUT' ? 'g' : 'h';
      if (fallback?.key === fallbackKey && Date.now() - fallback.at < 700) {
        sendResponse({ ok: true });
        return true;
      }
      // Started like the toolbar icon. Without a launcher here (QTS turned off on this page), the
      // service worker answers instead: it switches Get JD itself, or says Highlight cannot open here.
      refreshPageLauncherActivity()
        .then(() => initializeQtsPageLauncherOnce())
        .then(async () => {
          const pageLauncher = globalThis.__qtsPageLauncher;
          if (typeof pageLauncher?.[shortcutRun] !== 'function' || globalThis.__qtsLauncherActive !== true) {
            sendResponse({ ok: false, excluded: pageLauncher?.excluded === true });
            return;
          }
          await pageLauncher[shortcutRun](String(message.shortcut || ''));
          sendResponse({ ok: true });
        })
        .catch((error) => {
          console.error(`[QTS extension] Could not respond to the ${message.type} shortcut:`, error);
          sendResponse({ ok: false });
        });
      return true;
    }
    if (message?.type !== 'QTS_PAGE_URL_CHANGED') return;
    if (message.excluded) {
      globalThis.__qtsPageLauncher?.disable?.();
      return;
    }
    restorePageLauncher();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !(changes.qtsManagerJobDetectionUrlRules || changes.authExpiresAt)) return;
    if (globalThis.__qtsLauncherActive !== true) return;
    chrome.runtime.sendMessage({ type: 'CHECK_EXTENSION_PAGE_ALLOWED', localOnly: true })
      .then((response) => {
        if (!response?.ok) return;
        if (response.excluded) globalThis.__qtsPageLauncher?.disable?.();
        else restorePageLauncher();
      })
      .catch((error) => { if (!launcherContextGone(error)) console.error('[QTS extension] Could not apply URL exclusions:', error); });
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') updatePageLauncherActivity(false);
    else refreshPageLauncherActivity().catch(() => {});
  });
  window.addEventListener('pagehide', () => updatePageLauncherActivity(false));
  window.addEventListener('pageshow', () => refreshPageLauncherActivity().catch(() => {}));
  window.addEventListener('focus', () => refreshPageLauncherActivity().catch(() => {}));
}

function updatePageLauncherActivity(value) {
  globalThis.__qtsLauncherActivityRevision = (globalThis.__qtsLauncherActivityRevision || 0) + 1;
  const active = value && document.visibilityState !== 'hidden';
  globalThis.__qtsLauncherActive = active;
  const instance = globalThis.__qtsPageLauncher;
  if (instance?.setActive) instance.setActive(active);
  else if (active) {
    if (instance?.excluded) globalThis.__qtsPageLauncher = null;
    initializeQtsPageLauncherOnce().catch(() => {});
  }
}

// A tab opened before the extension was reloaded keeps its old page scripts, cut off from the new
// extension ("Extension context invalidated"): nothing to report, the page gets new scripts on reload.
function launcherContextGone(error) {
  try {
    if (!globalThis.chrome?.runtime?.id) return true;
  } catch {
    return true;
  }
  return /extension context invalidated/i.test(String(error?.message || error));
}

async function refreshPageLauncherActivity() {
  if (launcherContextGone()) return;
  const revision = globalThis.__qtsLauncherActivityRevision || 0;
  const result = await sendLauncherRuntimeMessage({ type: 'QTS_GET_LAUNCHER_STATE' });
  if (revision !== (globalThis.__qtsLauncherActivityRevision || 0)) return;
  updatePageLauncherActivity(result?.active === true);
}

function initializePageLauncherAfterLoad() {
  refreshPageLauncherActivity().catch((error) => {
    if (launcherContextGone(error)) return;
    console.error('[QTS extension] Could not verify page access:', error);
  });
}

if (document.readyState !== 'loading') initializePageLauncherAfterLoad();
else document.addEventListener('DOMContentLoaded', initializePageLauncherAfterLoad, { once: true });
})();
