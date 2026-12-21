// Apply's form engine, injected into an application page. It reads the form's fields (shown and
// hidden, inside open and closed shadow roots), fills them the way a person would so React forms
// accept the values, attaches files, and reports CAPTCHAs, login walls, field errors, and the page's
// result after Submit. It never clicks Submit by itself: the Manager does, after reviewing (the
// service worker calls clickButton('submit') only with Super Admin's automatic Submit option). On a
// job page without a form it finds the button that starts the application (clickStart), the way a
// person would. It also reads back what the form shows, for the record of what was submitted.

(function initQtsApplyForm(global) {
  const FIELD_ATTRIBUTE = 'data-qts-apply-field';
  const DROP_ATTRIBUTE = 'data-qts-apply-drop';
  const MENU_ATTRIBUTE = 'data-qts-apply-menu';
  const SEEN_ATTRIBUTE = 'data-qts-apply-seen';
  const RADIO_GROUP_ATTRIBUTE = 'data-qts-apply-radiogroup';
  // Lives with the document across reinjection and worker retries. Records belong to logical
  // upload destinations, not disposable DOM inputs, and never authorize an automatic resend.
  const uploadState = global.__qtsApplyUploadState ||= { entries: new Map(), roots: new WeakMap(), nextRoot: 0, context: '' };
  // When the Manager last typed or clicked on this page (once per document, across reinjection):
  // the 1.5-second step check waits while they work (stepGlance).
  const interaction = global.__qtsApplyInteraction ||= (() => {
    const state = { at: 0 };
    const note = () => { state.at = Date.now(); };
    for (const type of ['keydown', 'pointerdown', 'input']) document.addEventListener(type, note, { capture: true, passive: true });
    return state;
  })();
  // Every wait on the page (2026-11-30): Chrome runs a hidden tab's timers at most once a second (once a
  // minute after 5 minutes), so with several jobs at once a 50 ms wait in a tab the Manager was not
  // looking at took up to 1 s, and a fill with dozens of them crawled. In a hidden tab the wait is timed
  // by QTS's background worker (apply-runner.js, QTS_WAIT), whose timers Chrome does not slow; a shown
  // tab, or a page without the extension's messaging, waits as before.
  const pause = (ms) => new Promise((resolve) => {
    const length = Math.max(0, Math.min(Number(ms) || 0, 15000));
    const runtime = typeof chrome !== 'undefined' ? chrome.runtime : null;
    if (document.visibilityState !== 'hidden' || !runtime?.id) {
      setTimeout(resolve, length);
      return;
    }
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    try {
      runtime.sendMessage({ type: 'QTS_WAIT', ms: length }, () => { void runtime.lastError; finish(); });
    } catch {
      setTimeout(finish, length);
      return;
    }
    // (No answer, e.g. the extension was reloaded: the slow page timer ends the wait anyway.)
    setTimeout(finish, length + 2000);
  });
  // English first, then the words Polish, German, French, Spanish, Portuguese, and Italian sites use.
  const SUBMIT_TEXT = /^(submit|submit application|submit your application|send application|apply|apply now|send|send (my |your )?(cv|resume|application)|submit (my |your )?(cv|resume)|aplikuj|wyślij( zgłoszenie| aplikację| cv)?|zaaplikuj|(bewerbung )?(absenden|senden)|jetzt bewerben|envoyer( ma candidature)?|postuler|enviar( candidatura| solicitud)?|candidatar(-se)?|invia( candidatura)?)$/i;
  const NEXT_TEXT = /^(next|continue|save (and|&) continue|next step|proceed|dalej|weiter|suivant|siguiente|continuar|avanti)$/i;
  // (2026-11-29: also "I am interested", "Click here to apply", "Quick apply", "View & apply", "Start
  // applying", "Apply in 2 minutes", "Apply via email", "Continue to company site".)
  const START_TEXT = /^(apply|apply now|apply (for|to) (this |the |a )?[^|]{2,60}|apply (online|here|today)|apply for job|apply (to )?(this |the )?job|start (your |my )?application|begin (your )?application|i(['’]?m| am) interested( in this (job|role|position|opportunity|vacancy))?|click (here )?to apply|quick ?apply|express apply|start applying|view (&|and) apply|apply in \d+ (clicks?|minutes?|mins?)|apply (via|by|with|using) e-?mail( only)?|aplikuj( teraz)?|zaaplikuj|(jetzt )?bewerben|postuler|aplicar( ahora)?|candidatar(-se)?|candidati( ora)?|apply (directly )?(on|at|via|through) (the )?(employer|company|hiring company|recruiter)['’]?s? (site|website|page|career(s)? (site|page))|apply (on|at) (company|employer) (site|website)|apply externally|apply on website|(continue|go|proceed) to (the )?(application|apply|employer['’]?s? site)|(continue|go|proceed) to (the )?(company|employer)['’]?s? (site|website|page|career(s)? (site|page)))$/i;
  // The start of an application in the other languages of MSK's job sites (2026-11-29): German, French,
  // Spanish, Portuguese, Italian, Dutch, Polish and Romanian ("Online bewerben", "Postuler maintenant",
  // "Postúlate", "Candidate-se", "Candidati subito", "Solliciteer nu", "Aplikuj szybko", "Aplică acum").
  // A localized Apply was no start at all, and the English "Login" beside it was clicked instead. The
  // whole control text, as START_TEXT; the u flag reads the letters outside a–z.
  const START_TEXT_INTL = new RegExp(`^(${[
    String.raw`(jetzt |hier |direkt |schnell |einfach |gleich )?(online[- ])?bewerben( sie sich)?( jetzt| hier| online)?`,
    String.raw`bewirb dich( jetzt| hier| online)?|zu[rm] (online[- ])?bewerbung(sformular)?|(jetzt )?(online[- ])?bewerbung starten`,
    String.raw`(jetzt )?schnell ?bewerbung|(auf|f(ü|ue)r) diese (stelle|position|stellenanzeige|anzeige) bewerben|manuell bewerben`,
    String.raw`postuler( maintenant| en ligne| ici| directement| manuellement| (à|a) (cette |l['’] ?)offre| (à|a) ce poste)?|postulez( maintenant| ici| en ligne)?`,
    String.raw`je (postule|candidate)( maintenant)?|candidater( maintenant| en ligne| manuellement)?|(d(é|e)poser|envoyer) (ma|une|votre) candidature`,
    String.raw`aplica( ahora| ya)?|aplicar( ahora| ya| manualmente| a (esta|la) (oferta|vacante|posici(ó|o)n))?|quiero (postularme|aplicar)`,
    String.raw`post(u|ú)la(r|rme|rse|te)( ahora| ya| manualmente| a (esta|la) (oferta|vacante))?|inscr(i|í)birme( (a|en) (esta|la) oferta)?|inscr(i|í)b(irse|ete) (a|en) (esta|la) oferta|inscr(i|í)b(ete|irse|irme)( ahora| ya| aqu(i|í))?`,
    // (Teamtailor's Spanish job page, 2026-12-04: "Enviar solicitud" opens the form; on a form it stays its Submit.)
    String.raw`solicitar( empleo| (el|este) (puesto|empleo|trabajo))?|enviar (mi |una )?(candidatura|solicitud)`,
    // Swedish, Norwegian, Danish and Finnish (Carla's Teamtailor page, "Skicka ansökan", 2026-12-04; on a form it stays its Submit).
    String.raw`skicka( in)? (din |en )?ans(ö|o)kan|ans(ö|o)k( nu| h(ä|a)r)?|s(ö|o)k (tj(ä|a)nsten|jobbet)|s(ø|o)k( n(å|a)| stillingen)?|send( inn)? (s(ø|o)knad|ans(ø|o)gning)|s(ø|o)g( stillingen| nu)?|ans(ø|o)g( nu)?|hae( nyt| paikkaa)?|l(ä|a)het(ä|a) hakemus`,
    String.raw`candidat(e-se|ar-me|ar-se)( agora| j(á|a)| manualmente| (à|a) vaga)?|candidatar (à|a) vaga|quero (me )?candidatar(-me)?|aplicar (agora|para (a|esta) vaga)`,
    String.raw`candidati( subito| adesso| ora| online| manualmente)?|invia (la tua |la )?candidatura|rispondi all['’] ?annuncio`,
    String.raw`solliciteer( nu| direct| online| hier)?|reageer( nu| direct| online| op (deze )?vacature)|(direct |nu |online |handmatig )?solliciteren|(direct|nu|online) reageren`,
    String.raw`aplikuj( teraz| szybko| online| tutaj| r(ę|e)cznie| na (to|te) stanowisko| na stronie pracodawcy)?|zaaplikuj( teraz)?|aplikuj(ę|e)`,
    String.raw`z(ł|l)(ó|o)(ż|z) (aplikacj(ę|e)|cv)|wy(ś|s)lij (cv|aplikacj(ę|e)|zg(ł|l)oszenie)|przejd(ź|z) do aplikacji`,
    String.raw`aplic(ă|a)( acum| online| manual| (pentru|la) (acest|aceast(ă|a)) (job|post|pozi(ț|ţ|t)ie|ofert(ă|a)))?|candideaz(ă|a)( acum)?|trimite (cv|cv-ul|candidatura)( t(ă|a))?`,
  ].join('|')})$`, 'iu');
  // Starting with the résumé read by the site (Workday's "Autofill with Resume").
  const RESUME_START = /^(autofill|apply|start|continue) with (your |my )?(r[eé]sum[eé]|cv)$/i;
  const MANUAL_TEXT = /^(apply manually|manual application|apply without .{1,30}|fill (out|in) (the )?(form|application)( manually)?|fill (it|this|everything) (in|out)( manually)?|fill in manually|enter (it )?manually|type (it )?in manually|enter (your )?(details|information) manually|continue (manually|without .{1,30})|(continue|apply|proceed|check ?out) as (a )?guest|guest (application|apply|checkout)|skip( for now| this step| sign[ -]?in| login)?|i don['’]?t have an account)$/i;
  const ACCOUNT_ACTION_TEXT = /^(sign ?in|log ?in|register|sign ?up|create (an |your )?account|candidate login|candidate portal|apply with an account)$/i;
  // (2026-11-29: whole words, so a job title in "Apply for …" is never refused: "Registered Nurse",
  // "SharePoint Developer", "UX Design Intern", "Audio Mixing Engineer", "Blog Integrations Lead".)
  const NOT_START = /\b(linkedin|indeed|seek|xing|glassdoor)\b|\beasy apply\b|\bwith (google|facebook|apple|github|resume|cv|r[eé]sum[eé])(?![a-z])|\b(later|save|share|refer|alerts?|similar)\b|\b(sign|log)[- ]?in\b|\bregister\b|\bautofill\b/i;
  // Auto Apply with APIs: more ways of saying "start the application".
  const API_START_TEXT = /^(get started|start now|start here|apply to this job|i want to apply|continue to apply|continue application|proceed to apply|apply on (the )?(company|employer)['’]?s? (site|website|page)|view and apply|go to application|application( form)?)$/i;
  // Job boards whose own "Apply" is their hosted application: only a way out to the employer counts there.
  // (And Welcome to the Jungle, whose own Apply asks for a board account, 2026-12-04.)
  const HOSTED_BOARD = /(^|\.)(indeed|ziprecruiter|glassdoor|monster|simplyhired|welcometothejungle|cord)\.[a-z.]+$/i;
  const EMPLOYER_WORDS = /company|employer|external|website|career/i;
  const isStartText = (text) => START_TEXT.test(text) || START_TEXT_INTL.test(text);
  // "Apply for <job title>": only the words around the title are judged; the title itself refuses only
  // an alert, similar jobs or a job board ("Apply for a job alert", "Apply to similar jobs").
  const notStart = (text) => {
    const titled = /^apply (for|to) (this |the |a )?(.+)$/i.exec(String(text || ''));
    return titled ? /\b(job ?alerts?|alerts?|similar (jobs?|roles?|positions?)|linkedin|indeed|xing|seek|glassdoor)\b/i.test(titled[3]) : NOT_START.test(text);
  };
  // A company's own "Easy Apply" (N-iX's careers site, 2026-12-04) starts its form; a job board's never does.
  const BOARD_HOST = /(^|\.)(linkedin|indeed|ziprecruiter|glassdoor|monster|simplyhired|xing|djinni|seek|stepstone|dice|jooble|careerbuilder)\.[a-z.]+$/i;
  const companyEasyApply = (text) => /^easy apply( now)?$/i.test(String(text || '').trim()) && !BOARD_HOST.test(location.hostname);
  const startWords = (text, apiFlow) => ((isStartText(text) || (apiFlow && API_START_TEXT.test(text))) && !notStart(text)) || companyEasyApply(text);
  // Job-site systems whose form a company page embeds in a frame; opening the frame shows the form.
  const FORM_FRAME = /greenhouse\.io\/(embed\/)?job_app|boards(\.eu)?\.greenhouse\.io|jobs(\.eu)?\.lever\.co|jobs\.ashbyhq\.com|apply\.workable\.com|smartrecruiters\.com|recruitee\.com|teamtailor\.com|personio\.(de|com)|bamboohr\.com|jobvite\.com|breezy\.hr|comeet\.(co|com)|pinpointhq\.com|join\.com|homerun\.co|applytojob\.com/i;
  const DROP_WORDS = /drag|drop|upload|browse|choose/i;
  const DROP_TEXT = /\b(drag|drop)\b[^.]{0,40}\b(files?|here|cv|resume|résumé|document)\b|\bclick to upload\b|\bbrowse (files|computer)\b|\bchoose (a )?file\b/i;
  const MENU_ITEMS = '[role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], [role="menuitem"]';
  const POPUP_ITEM = /^(option|menuitem|menuitemcheckbox|menuitemradio)$/;
  const CONFIRMED_TEXT = /thank(s| you) for (applying|your application|your interest|submitting)|application (has been |was )?(received|submitted|sent)|we['’]?ve received your application|we have received your application|successfully (applied|submitted)|your application (is|was|has been) (complete|submitted|received)|application submitted/i;
  // "Please select" in the languages job sites use: a dropdown's placeholder, never an answer.
  // (2026-11-29: also "Nothing selected", "Start typing…" and the other EU languages the candidates apply
  // in: Romanian "Selectați", Czech "Vyberte", Hungarian "Válasszon", Nordic "Välj", Turkish "Seçiniz",
  // Greek, Cyrillic, Croatian, Lithuanian, Latvian. Read as answers, such lists were never filled or listed.)
  const PLACEHOLDER_WORDS = String.raw`(please )?(select|choose|pick)\b|bitte (aus)?w(ä|ae)hlen|(aus)?w(ä|ae)hlen sie|ausw(ä|ae)hlen|veuillez (s(é|e)lectionner|choisir)|s(é|e)lectionne(r|z)?\b|choisi(r|ssez)\b|seleccion(e|a|ar)\b|elija\b|selecione\b|escolha\b|selezion(a|are)\b|scegli\b|wybierz|kliknij|kies\b|selecteer\b|maak een keuze`
    + String.raw`|nothing selected|none selected|not selected|no selection|make a (selection|choice)|(click|tap) to (select|choose)|start typing|begin typing|type to search`
    + String.raw`|selecta(ț|ţ|t)i\b|selecteaz(ă|a)\b|alege(ț|ţ|t)i\b|alege\b|vyberte|zvolte|(kérjük )?v(á|a)lasszon|v(á|a)lassz\b|v(ä|a)lj\b|v(æ|ae)lg\b|velg\b|valitse|se(ç|c)iniz|se(ç|c)in\b|επιλέξτε|выберите|оберіть|виберіть|изберете|odaberite|izaberite|izberite|pasirinkite|izv(ē|e)lieties`;
  // (A placeholder in a frame too, 2026-11-29: "-- Select --", "[Select]", "(Choose one)".)
  const PLACEHOLDER_OPTION = new RegExp(String.raw`^(-+$|—|–|-+\s*none\s*-+|[\s\-–—_*.…\[(<«]*(${PLACEHOLDER_WORDS}))`, 'i');
  const answerable = (text) => Boolean(text) && !PLACEHOLDER_OPTION.test(text);
  const IMAGE_CAPTCHA = /\bcaptcha\b|type (the )?(below |above )?(image )?(text|characters|letters|code|word)s? (shown |in |from |below |above )*(the )?(image|picture)?|type (the )?below image|enter (the )?(code|characters|text|letters) (shown |in |from )+(the )?(image|picture)/i;

  const READ_REUSE_MS = 1500;
  const pageChanges = global.__qtsApplyPageChanges ||= (() => {
    const state = { version: 0, observer: null };
    const counts = (records) => records.some((record) => !(record.type === 'attributes' && String(record.attributeName || '').startsWith('data-qts')));
    state.observer = new MutationObserver((records) => { if (counts(records)) state.version += 1; });
    const options = { subtree: true, childList: true, attributes: true, characterData: true };
    state.observer.observe(document.documentElement, options);
    const watched = new WeakSet();
    state.watch = (root) => {
      if (!root || watched.has(root)) return;
      watched.add(root);
      try { state.observer.observe(root, options); } catch { /* A root that cannot be watched ends reuse by age only. */ }
    };
    state.current = () => {
      if (counts(state.observer.takeRecords())) state.version += 1;
      return state.version;
    };
    const bump = () => { state.version += 1; };
    for (const type of ['input', 'change', 'focusin', 'focusout']) document.addEventListener(type, bump, { capture: true, passive: true });
    window.addEventListener('resize', bump, { passive: true });
    return state;
  })();
  // QTS's own panels on a page (each in its own shadow root).
  const QTS_UI_HOSTS = ['data-qts-apply-review', 'data-qts-page-launcher', 'data-qts-page-toast', 'data-qts-get-jd-ui'];

  function shadowRootOf(element) {
    if (element.shadowRoot) return element.shadowRoot;
    try {
      return globalThis.chrome?.dom?.openOrClosedShadowRoot?.(element) || null;
    } catch {
      return null;
    }
  }

  /** A frame's document when the browser lets this page read it (the same site); null otherwise. */
  function frameDocument(frame) {
    try {
      return frame.contentDocument || null;
    } catch {
      return null;
    }
  }

  /**
   * Every element under root, including inside open and closed shadow roots and inside frames from
   * the same site (another site's frame cannot be read; unreadableFrames reports those).
   */
  // The page's elements walked once and kept while nothing changed (2026-11-30: a single page read walked
  // all of them five or six times, ~30 ms each on a Workday page). Same rules as the read reuse below:
  // any change, a new address, or READ_REUSE_MS. Callers only read the list.
  let elementsKept = null;
  function allElements(root = document) {
    if (root !== document) return walkElements(root);
    const version = pageChanges.current();
    if (elementsKept && elementsKept.version === version && elementsKept.href === location.href && Date.now() - elementsKept.at < READ_REUSE_MS) return elementsKept.found;
    const found = walkElements(root);
    elementsKept = { found, version: pageChanges.current(), href: location.href, at: Date.now() };
    return found;
  }
  function walkElements(root) {
    const found = [];
    const visit = (node) => {
      for (const element of node.querySelectorAll('*')) {
        // QTS's own panels (in closed shadow roots) are never part of the page: nothing in them is
        // read, filled or clicked (a Start search once pressed the panel's own Skip).
        if (QTS_UI_HOSTS.some((name) => element.hasAttribute(name))) continue;
        found.push(element);
        const shadow = shadowRootOf(element);
        if (shadow) {
          pageChanges.watch?.(shadow);
          visit(shadow);
        }
        if (element.tagName === 'IFRAME') {
          const inner = frameDocument(element);
          if (inner?.documentElement) {
            pageChanges.watch?.(inner.documentElement);
            visit(inner);
          }
        }
      }
    };
    visit(root);
    return found;
  }

  // Frames that never hold application questions: security checks, video, maps, ads, payments.
  const NOT_FORM_FRAME = /captcha|recaptcha|hcaptcha|turnstile|challenges\.cloudflare|youtube|vimeo|wistia|maps\.google|google\.com\/maps|doubleclick|googletagmanager|facebook|twitter|linkedin\.com\/embed|stripe|paypal|intercom|zendesk|hotjar/i;

  /**
   * Shown frames from another site that may hold part of the form and cannot be read: their
   * addresses, so the Manager is told rather than Apply claiming the page is complete.
   */
  function unreadableFrames() {
    return allElements()
      .filter((element) => element.tagName === 'IFRAME' && isShown(element) && !frameDocument(element)?.documentElement)
      .filter((frame) => {
        const box = frame.getBoundingClientRect();
        return box.width >= 300 && box.height >= 200 && /^https?:/i.test(frame.src || '') && !NOT_FORM_FRAME.test(frame.src);
      })
      .map((frame) => {
        try {
          return new URL(frame.src).host;
        } catch {
          return frame.src.slice(0, 80);
        }
      });
  }

  // Job-board sites whose application form a company page embeds in a frame.
  const APPLICATION_FRAME_HOST = /(?:^|\.)(?:greenhouse\.io|lever\.co|ashbyhq\.com|myworkdayjobs\.com|myworkdaysite\.com|icims\.com|jobvite\.com|smartrecruiters\.com|workable\.com|recruitee\.com|teamtailor\.com|bamboohr\.com|breezy\.hr|applytojob\.com|personio\.(?:de|com)|rippling\.com)$/i;

  /**
   * The address of a job board's application form shown in a frame QTS cannot read (another site,
   * "Apply for this job" on a company page embedding Greenhouse), when the page has no form of its
   * own; '' otherwise. Opened in the tab itself, the form can be filled.
   */
  function embeddedApplicationUrl() {
    const ownQuestions = scanForm().filter((field) => !field.hidden && !field.disabled && !unrelatedBox(findField(field.id) || document.body));
    if (ownQuestions.length >= 2) return '';
    const frame = allElements().find((element) => {
      if (element.tagName !== 'IFRAME' || !isShown(element) || frameDocument(element)?.documentElement) return false;
      const box = element.getBoundingClientRect();
      if (box.width < 300 || box.height < 200) return false;
      try {
        const url = new URL(element.src, location.href);
        return /^https:$/.test(url.protocol) && APPLICATION_FRAME_HOST.test(url.hostname);
      } catch {
        return false;
      }
    });
    return frame ? new URL(frame.src, location.href).href : '';
  }

  /** The elements under root matching a selector, inside page components (shadow roots) too. */
  function deepQuery(root, selector) {
    if (!root) return [];
    // The root's own shadow root too: a list component keeps its options there.
    const own = root.nodeType === 1 ? shadowRootOf(root) : null;
    return [...allElements(root), ...(own ? allElements(own) : [])].filter((element) => element.matches(selector));
  }

  const REVEAL_CLASS = /(^|\s)(aos-|wow\b|reveal|fade-?in|animate__|sal-|scroll-?anim)/i;
  // Moved down only, waiting to slide up as it fades in (Innovecs's form boxes, 2026-12-08: opacity 0 and 68 px lower
  // until scrolled to, by a script with no class of its own). A step slid sideways out of view is not this.
  const SLID_DOWN = /^matrix\(1, 0, 0, 1, 0, -?[1-9][\d.]*\)$/;
  function revealPending(element) {
    let found = false;
    for (let node = element; node && node.nodeType === 1 && node !== document.body; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.opacity !== '0') continue;
      if (!(node.hasAttribute('data-w-id') || node.hasAttribute('data-aos') || REVEAL_CLASS.test(String(node.className || '')) || SLID_DOWN.test(style.transform))) return false;
      found = true;
    }
    return found;
  }
  /** Whether an element is unseen only because an animation that draws it in is still running. */
  function animatingIn(element) {
    let found = false;
    for (let node = element; node && node.nodeType === 1 && node !== document.body; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.opacity !== '0' && style.visibility !== 'hidden') continue;
      const running = typeof node.getAnimations === 'function' ? node.getAnimations().filter((animation) => animation.playState !== 'finished') : [];
      if (!running.length) return false;
      found = true;
    }
    return found;
  }
  function isShown(element) {
    if (!element?.isConnected) return false;
    // Helper inputs that libraries hide from people (React Select's validation input) are not fields.
    if (element.closest('[aria-hidden="true"]')) return false;
    if (typeof element.checkVisibility === 'function') {
      if (element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return true;
      // An open ng-select list still placing itself (its panel at opacity 0 until a frame runs, ~2 s in a
      // tab not in view, catch-talents 2026-12-04: every pick waited for it): its options are shown.
      if (element.closest?.('ng-dropdown-panel, .ng-dropdown-panel') && element.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true })) return true;
      // A block a scroll animation keeps see-through until it is scrolled to (Webflow's data-w-id, AOS, WOW:
      // OpsFleet's whole application form, 2026-12-04): shown, when every see-through parent is such a block.
      if (element.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true }) && revealPending(element)) return true;
      // A list opening with a fade-in that has not run yet (2026-12-05, Teamtailor's tick menu: visibility hidden at
      // its first frame while the window is not drawn, e.g. behind other windows or a tab not in view): shown.
      if (element.checkVisibility() && animatingIn(element)) return true;
      // A list's own search box that the list draws invisible once it holds an answer (React Select sets its
      // opacity to 0, 2026-12-01): shown while the list it belongs to is. Taken for hidden, every answered list
      // left the step's questions, and the step was taken for a new one ("moved on") and filled again.
      if (element.tagName === 'INPUT' && (element.getAttribute('role') === 'combobox' || element.hasAttribute('aria-autocomplete'))
        && element.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true })) {
        const control = element.parentElement?.closest('[class*="control" i], [class*="select" i], [role="combobox"]');
        return Boolean(control && control.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }));
      }
      return false;
    }
    const style = getComputedStyle(element);
    return style.display !== 'none' && style.visibility !== 'hidden' && element.getClientRects().length > 0;
  }

  /**
   * The length limit a text box shows instead of a maxlength (Deel's "0 / 500" counter, "Must be at most 500
   * characters", 2026-12-04: a 524-character answer was refused), or 0. Read in the box's own block only.
   */
  function counterLimit(control) {
    if (!['TEXTAREA', 'INPUT'].includes(control?.tagName)) return 0;
    for (let node = control.parentElement, depth = 0; node && depth < 3 && node !== document.body; node = node.parentElement, depth += 1) {
      if (node.querySelectorAll('input:not([type="hidden"]), textarea, select').length > 1) break;
      for (const leaf of node.querySelectorAll('*')) {
        if (leaf.children.length) continue;
        const text = String(leaf.textContent || '').trim();
        const limit = /^\d{1,5}\s*\/\s*(\d{2,5})$/.exec(text)?.[1] || /\b(?:at most|max(?:imum)?(?: of)?|up to|no more than)\s+(\d{2,5})\s+(?:characters|chars)\b/i.exec(text)?.[1];
        if (limit && Number(limit) >= 20) return Number(limit);
      }
    }
    return 0;
  }

  /**
   * A typed box that is there only to catch bots (a "honeypot", 2026-11-25): pushed far off the screen,
   * clipped or shrunk to a pixel, so no person can see it, or kept out of the keyboard order with a
   * trap's name ("website", "honeypot", "hp"…). Filling one marks the application as spam, so it is
   * treated as hidden and never filled. File inputs, ticks and radios are hidden by many sites on
   * purpose and are not judged here.
   */
  const TRAP_NAME = /^(hp|hpt|honey|honey[-_ ]?pot|bot|bot_?check|website|url|homepage|home_?page|fax|nickname|leave_?(this_?)?(blank|empty)|confirm_?email_?address|email_?confirm_?2|address_?2_?trap)$/i;
  function botTrap(control, tag, type) {
    if (!['INPUT', 'TEXTAREA'].includes(tag) || ['file', 'checkbox', 'radio', 'hidden', 'range'].includes(type)) return false;
    if (control.getAttribute('role') === 'combobox' || control.getAttribute('aria-autocomplete')) return false;
    // Only a box that also says it is a trap (its name, or a label like "Leave this field empty"):
    // real list boxes can be 2 px wide while empty (React Select) or sit off screen behind a widget.
    const nameSays = TRAP_NAME.test(String(control.name || '').trim()) || TRAP_NAME.test(String(control.id || '').trim());
    const labelSays = () => {
      const own = control.id ? control.getRootNode().querySelector?.(`label[for="${CSS.escape(control.id)}"]`)?.textContent || '' : '';
      const words = cleanText(`${control.getAttribute('aria-label') || ''} ${control.placeholder || ''} ${own}`);
      return /\b(leave (this|it) (field )?(blank|empty)|do not (fill|complete) (this|it)|if you are (a )?human)\b/i.test(words);
    };
    // (A box kept from people and the keyboard alike, aria-hidden with tabindex -1: Oracle's "honey-pot", 2026-12-01.)
    if (control.getAttribute('aria-hidden') === 'true' && control.getAttribute('tabindex') === '-1') return true;
    if (!nameSays && !labelSays()) return false;
    if (control.getAttribute('tabindex') === '-1') return true;
    const rect = control.getBoundingClientRect();
    const page = control.ownerDocument.documentElement;
    // (Measured on the whole page, not the visible part: a box scrolled out of view is no trap.)
    const [left, right, bottom] = [rect.left + scrollX, rect.right + scrollX, rect.bottom + scrollY];
    if (right < -200 || bottom < -200 || left > Math.max(page.scrollWidth, innerWidth) + 200) return true;
    if (rect.width <= 2 || rect.height <= 2) return true;
    const style = getComputedStyle(control);
    return /rect\(\s*0(px)?,?\s*0(px)?,?\s*0(px)?,?\s*0(px)?\s*\)/.test(style.clip || '') || /inset\(\s*(50|100)%/.test(style.clipPath || '');
  }


  function cleanText(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
  }

  function textOf(element) {
    return cleanText(element?.innerText || element?.textContent || '');
  }

  /**
   * A box's words without the choices a list inside it holds (2026-11-29): "Gender" for <label>Gender
   * <select>…</select></label> and "Highest degree *" for a table row, never "Gender Please select Female
   * Male" (the AI was asked the wrong question). A box with no list inside: its text, as textOf.
   */
  /**
   * A label's words without the box it wraps (2026-12-05, Paylocity: <label for> holding "State" and the
   * list box showing "Select a state" became "State Select a state"). Only for a text or list box: a tick
   * box's or radio's words often sit beside it inside the same part. Falls back to textBesides.
   */
  function ownLabelWords(label, control) {
    if (!label) return '';
    if (label.contains(control) && !['checkbox', 'radio'].includes(String(control.type || '').toLowerCase())) {
      const parts = [];
      for (const child of label.childNodes) {
        if (child.nodeType === 3) parts.push(child.textContent || '');
        else if (child.nodeType === 1 && !child.contains(control) && !child.matches('select, [role="listbox"], datalist, option, script, style, template')) {
          parts.push(child.innerText ?? child.textContent ?? '');
        }
      }
      const own = cleanText(parts.join(' '));
      if (hasWords(own)) return own;
    }
    return textBesides(label);
  }
  function textBesides(node) {
    if (!node?.querySelector?.('select, [role="listbox"], datalist')) return textOf(node);
    const parts = [];
    for (const child of node.childNodes) {
      if (child.nodeType === 3) parts.push(child.textContent || '');
      else if (child.nodeType === 1 && !child.matches('select, [role="listbox"], datalist, option, script, style, template')
        && !(typeof child.checkVisibility === 'function' && !child.checkVisibility())) {
        parts.push(child.querySelector('select, [role="listbox"], datalist') ? textBesides(child) : (child.innerText ?? child.textContent ?? ''));
      }
    }
    return cleanText(parts.join(' '));
  }

  /**
   * The nearest enclosing element matching a selector, out of page components too (2026-11-29:
   * Element.closest stops at a shadow root, so a dropdown inside <x-select> in a form was in no form).
   */
  function closestAcross(element, selector) {
    for (let node = element; node; node = node.parentElement || node.getRootNode?.()?.host || null) {
      if (node.matches?.(selector)) return node;
    }
    return null;
  }

  /** The question a control answers: its label, aria label, fieldset legend, or nearby question text. */
  /**
   * A page component's own label attribute around the control (Zoho's cx-prop-label="Last Name",
   * label="Email", data-label="City"): the question when no <label> names it.
   */
  function componentLabel(control) {
    let node = control.parentElement || control.getRootNode()?.host;
    for (let depth = 0; node && depth < 6; depth += 1) {
      // Only a component around this one control: a section holding other fields names them all.
      if (node.querySelectorAll?.('input:not([type="hidden"]), textarea, select').length > 2) break;
      for (const attribute of node.attributes || []) {
        if (!/(^|-)label$/i.test(attribute.name) || attribute.name === 'aria-label' || /class|style|position|direction/i.test(attribute.name)) continue;
        const text = cleanText(attribute.value);
        if (text && /\p{L}{2}/u.test(text) && text.length <= 200) return text;
      }
      node = node.parentElement || node.getRootNode?.()?.host;
    }
    return '';
  }

  // A label has words: a lone required mark ("*") is not a question (SmartRecruiters' screening
  // questions label each box with just "*" and show the question beside it).
  const hasWords = (text) => /\p{L}{2}/u.test(String(text || ''));
  // (A label that is only the required/optional mark is no question, 2026-12-05: ClearCompany's phone box was
  // "Optional", its placeholder "Mobile Phone" being the question.)
  const MARK_ONLY = /^\s*[(*]?\s*(optional|required|mandatory|opcional|obligatori[oa]|facultatif|obligatoire|optionnel|pflichtfeld|wymagane|opcjonalne|obrigat[oó]rio|facoltativo|obbligatorio)\s*[)*:]?\s*$/i;
  const worded = (text) => (hasWords(text) && !MARK_ONLY.test(String(text)) ? text : '');

  /**
   * A fieldset's legend when it names only this question: a fieldset holding other questions is a
   * section ("2. Profile", "3.Questions" on Pinpoint), and its title is no question's. '' otherwise.
   */
  function ownLegendText(control) {
    const fieldset = control.closest('fieldset');
    const legend = fieldset?.querySelector(':scope > legend') || fieldset?.querySelector('legend');
    if (!legend || !textOf(legend) || sectionFieldset(fieldset, control)) return '';
    return textOf(legend);
  }

  /** A fieldset holding other questions than this control's (a page section), not this question's own. */
  function sectionFieldset(fieldset, control) {
    if (!fieldset) return false;
    const name = control.getAttribute?.('name');
    return [...fieldset.querySelectorAll(FIELD_CONTROLS)].some((other) => other !== control && !other.contains(control)
      && other.type !== 'hidden' && isShown(other) && !(name && other.getAttribute?.('name') === name));
  }

  /**
   * The <label for> of a choice pair whose boxes add a suffix to its id (Rails/Pinpoint: label for
   * "…_boolean_answer", boxes "…_boolean_answer_true" / "…_false"). Null when none.
   */
  function prefixLabel(control) {
    const id = control.id || '';
    const stem = id.replace(/_[^_]+$/, '');
    if (!stem || stem === id) return null;
    const label = control.getRootNode().querySelector?.(`label[for="${CSS.escape(stem)}"]`);
    return label && !label.contains(control) && textOf(label) ? label : null;
  }

  // ariaLabel false (a dropdown button, 2026-11-29): its aria-label is skipped, as it often adds the
  // value shown and "Required" ("Do you require sponsorship? Select One Required").
  function labelFor(control, { ariaLabel: useAria = true } = {}) {
    const root = control.getRootNode();
    // aria-labelledby first, as browsers name a field: a wrapping <label> may hold only an icon's
    // fallback text ("SVGs not supported by this browser.", Workable).
    // (Never a text that holds the control itself, 2026-11-29: vue-select's box names its input and
    // shows the value chosen, so "Hybrid" became the question.)
    const labelledBy = control.getAttribute('aria-labelledby');
    if (labelledBy) {
      const text = worded(labelledBy.split(/\s+/).map((id) => root.getElementById?.(id))
        .map((node) => (!node || node === control || node.contains(control) ? '' : textOf(node))).filter(Boolean).join(' '));
      if (text) return text;
    }
    if (control.id) {
      const label = worded(ownLabelWords(root.querySelector?.(`label[for="${CSS.escape(control.id)}"]`), control));
      if (label) return label;
    }
    // A wrapping <label> named by aria-labelledby (Rippling's upload: "Résumé", its own text only "Drop or
    // select (.doc / .docx / .pdf)", 2026-12-04); a status line ("Total 0 file selected") is no name.
    const wrapLabel = control.closest('label');
    const wrapNamedBy = wrapLabel?.getAttribute('aria-labelledby');
    if (wrapNamedBy) {
      const text = worded(wrapNamedBy.split(/\s+/).map((id) => root.getElementById?.(id))
        .map((node) => (!node || node.contains(control) ? '' : textOf(node))).filter((part) => part && !/^total \d+ files? selected$/i.test(part.trim())).join(' '));
      if (text) return text;
    }
    // (Without the choices of a list inside the label, 2026-11-29.)
    const wrapping = worded(ownLabelWords(control.closest('label'), control));
    if (wrapping) return wrapping;
    // A list component whose <label for> names the component, not its inner input (Angular ng-select:
    // <ng-select id="language0">…<input role="combobox"></ng-select><label for="language0">), catchHR.
    for (let host = control.parentElement, depth = 0; host && depth < 6; host = host.parentElement, depth += 1) {
      if (!host.id || host.tagName === 'FORM') continue;
      const named = worded(textOf(root.querySelector?.(`label[for="${CSS.escape(host.id)}"]`)));
      if (!named) continue;
      // "Select language level" in a row that names its language ("English"): "English – language level".
      if (/^\s*select (language|skill) level\b/i.test(named)) {
        const row = host.parentElement?.parentElement;
        const name = row && [...row.children].map((child) => (child.contains(host) ? '' : cleanText(child.innerText || ''))).find((text) => text && text.length <= 40);
        if (name) return `${name}: ${named.replace(/^\s*select\s+/i, '')}`;
      }
      return named;
    }
    const ariaLabel = useAria ? worded(cleanText(control.getAttribute('aria-label'))) : '';
    // A list's search box named only "Search" (Rippling's phone code: aria-label "Search" inside
    // data-testid="phone_number-code", 2026-12-05): the nearest wrapper's test id, in words, names the question.
    if (ariaLabel && /^(search|select|choose|type to search)\W*$/i.test(ariaLabel)) {
      for (let node = control.parentElement, depth = 0; node && depth < 8 && node.tagName !== 'FORM'; node = node.parentElement, depth += 1) {
        const testId = node.getAttribute?.('data-testid') || '';
        if (!/^[a-z]+([_-][a-z]+)+$/i.test(testId)) continue;
        const words = testId.replace(/[_-]+/g, ' ').toLowerCase();
        if (/\b(controller|wrapper|container|input|search|select|dropdown|field|root)\b/.test(words)) continue;
        return words.charAt(0).toUpperCase() + words.slice(1);
      }
    }
    if (ariaLabel) return ariaLabel;
    // A label drawn as a plain element beside the box in its own row (Contact Form 7's floating
    // <span class="form-field-label">Enter Your Name</span> after the input, Innovecs 2026-12-04).
    for (let row = control.parentElement, depth = 0; row && depth < 3 && row.tagName !== 'FORM'; row = row.parentElement, depth += 1) {
      if (row.querySelectorAll('input:not([type="hidden"]), select, textarea').length > 1) break;
      const tag = [...row.querySelectorAll('[class*="label" i]')].find((node) => !node.contains(control)
        && /(^|[-_\s])(field-?label|form-?label|input-?label|label)([-_\s]|$)/i.test(String(node.className || '')) && textOf(node).length <= 120);
      const text = tag && worded(textOf(tag));
      if (text) return text;
    }
    const component = worded(componentLabel(control));
    if (component) return component;
    const prefixed = worded(textOf(prefixLabel(control)));
    if (prefixed) return prefixed;
    const legend = worded(ownLegendText(control));
    if (legend) return legend;
    // A question block: the nearest worded text before the control that is its own: never another
    // field's <label for>, never text holding a field, and with no other field between the text and
    // this control (that text is the other field's question).
    const before = (element, later) => Boolean(element.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING);
    // A <label for> naming another field on the page is that field's; one naming nothing that
    // exists (Ashby's "Location" for a missing id) may still be this question's.
    const labelsOther = (element) => {
      if (element.tagName !== 'LABEL' || !element.htmlFor || element.htmlFor === control.id) return false;
      const target = element.getRootNode().getElementById?.(element.htmlFor);
      return Boolean(target && target !== control && !target.contains(control) && target.matches(FIELD_CONTROLS));
    };
    // (Up to 7 levels, 2026-12-05: Recruiterflow's React Select sits 6 levels under its <p> question.)
    for (let node = control.parentElement, depth = 0; node && depth < 7; node = node.parentElement, depth += 1) {
      // Levels 6 and 7: only the text right before the control's own branch (Recruiterflow's <p> question beside
      // its list), never a heading further away (N-iX's "Easy apply" above the whole form, 2026-12-05).
      if (depth >= 5) {
        const branch = [...node.children].find((child) => child.contains(control));
        // (The branch must hold this control alone: Kake's fieldset of Name, Email and Location sits under a notice.)
        if (!branch || deepQuery(branch, FIELD_CONTROLS).some((other) => other !== control && !other.contains(control) && other.type !== 'hidden' && isShown(other))) break;
        const before = branch.previousElementSibling;
        if (before && before.matches('p, label, legend, h3, h4, h5, h6, [class*="label" i], [class*="question" i]') && !before.querySelector(FIELD_CONTROLS) && hasWords(textOf(before)) && textOf(before).length <= 300) return textOf(before);
        if (deepQuery(node, FIELD_CONTROLS).some((other) => other !== control && !other.contains(control) && other.type !== 'hidden' && isShown(other))) break;
        continue;
      }
      const fieldsHere = [...node.querySelectorAll(FIELD_CONTROLS)].filter((other) => other !== control && other.type !== 'hidden' && isShown(other));
      // Texts before the control with no other field between them and it, nearest last.
      const headings = [...node.querySelectorAll('label, legend, [class*="label" i], [class*="question" i], h2, h3, h4, h5, h6, [role="heading"], p')]
        .filter((element) => !element.contains(control) && before(element, control) && hasWords(textOf(element))
          && !labelsOther(element) && !element.querySelector(FIELD_CONTROLS)
          && !fieldsHere.some((other) => before(element, other) && before(other, control)));
      if (!headings.length) {
        // A text exists, but another field sits between it and this control: it is that field's.
        if (fieldsHere.some((other) => before(other, control))) break;
        continue;
      }
      // A real <label> or <legend> names the question; a paragraph after it only describes it.
      const heading = [...headings].reverse().find((element) => ['LABEL', 'LEGEND'].includes(element.tagName)) || headings[headings.length - 1];
      return textOf(heading).slice(0, 300);
    }
    // Inside a page component: the question around the component on the page.
    const outside = root.host ? labelFor(root.host) : '';
    if (outside) return outside;
    // Nothing names it for sure: its own placeholder or title, or text around it that holds no other
    // field. '' when none: the question is unresolved (scanForm marks it), never guessed.
    const hint = worded(cleanText(control.getAttribute('placeholder') || control.getAttribute('aria-placeholder') || control.getAttribute('title')));
    // A placeholder that is only an example or a format ("e.g. Berlin", "DD/MM/YYYY") is no question
    // (2026-11-29): the text around the box ("Current city") goes first.
    if (hint && exampleText(hint)) return worded(ownTextAround(control)) || hint;
    return hint || worded(ownTextAround(control));
  }

  // An example or a format written in a box (2026-11-29): "e.g. Berlin", "z.B. 5000", "Example: Ana",
  // "DD/MM/YYYY", "+40 712 345 678", "name@example.com", "https://…".
  const EXAMPLE_TEXT = /^(e\.\s?g\.|e\.?g\b|eg[.:]|z\.\s?b\.|ex(ample)?\s*[.:]|for example|i\.\s?e\.|par ex|por ej|np\.)/i;
  function exampleText(text) {
    const words = cleanText(text);
    return EXAMPLE_TEXT.test(words) || DATE_FORMAT.test(words) || /^[\d\s+().\/-]+$/.test(words)
      || /^[\w.+-]+@[\w-]+\.[\w.]+$/.test(words) || /^(https?:\/\/|www\.)/i.test(words);
  }

  // Elements that are a field (or one option of one).
  // (Also Revolut People's multi-select: a div named by aria-label inside its "MultiSelect__Wrapper".)
  const MULTI_SELECT = '[class*="MultiSelect__Wrapper"] > [aria-label], [class*="MultiSelect__Wrapper"] > [data-testid]';
  const FIELD_CONTROLS = `input:not([type="hidden"]), textarea, select, [role="combobox"], [role="radio"], [role="checkbox"], [role="listbox"], [role="radiogroup"], button[aria-pressed], [contenteditable="true"], ${MULTI_SELECT}`;
  // Where a dropdown button is a question: inside the form, or (Workday, which has no <form>) inside
  // the box the site keeps for one question ("formField-countryDropdown").
  const QUESTION_HOLDER = 'form, fieldset, [data-automation-id^="formField-"]';
  // Workday's date box (its Month / Day / Year parts and its calendar button).
  const DATE_WRAPPER = '[data-automation-id="dateInputWrapper"]';
  // A date part's own name (its aria-label), in the languages job sites use.
  const DATE_PART_WORDS = {
    month: /^(month|mm|mois|monat|mes|mese|maand|m[ěe]s[ií]c|miesi[aą]c|luna|h[óo]nap)$/i,
    day: /^(day|dd|jour|tag|d[ií]a|giorno|dag|dzie[nń]|zi|nap)$/i,
    year: /^(year|yyyy|yy|ann[ée]e|jahr|a[ñn]o|anno|jaar|rok|an|[ée]v)$/i,
  };
  // An empty part as a date box shows it.
  const DATE_PART_SHOWN = { month: 'MM', day: 'DD', year: 'YYYY' };

  // ---- Links to the candidate's own pages (2026-11-26, the Manager's decision) ----
  // Only LinkedIn and GitHub are filled, from the profile. Any other link box (Twitter/X, Website,
  // Portfolio, a blog, an "Other" link beside them) is marked otherLink: left empty, never asked of an
  // AI, and left out of the Answer copy.
  // (A "Public Profile" box is the LinkedIn one, 2026-11-27.)
  // (And a bare first "Link 1" / "Link" / "URL" box, Oracle's: the LinkedIn one, 2026-11-27.)
  const OWN_LINK = /linked\s?in|git\s?hub|^\s*(your )?(public|online|professional|social) profile( (url|link))?\s*\*?\s*$|^\s*(site )?(link|url)( 1)?\s*\*?\s*$/i;
  const LINK_NAME = /\b(urls?|links?|web ?sites?|web ?pages?|home ?pages?|portfolios?|personal (site|page)|blogs?|twitter|facebook|instagram|tiktok|youtube|dribbble|behance|medium|stack ?overflow|gitlab|bitbucket|kaggle|leetcode|hackerrank|mastodon|substack|codepen|xing|social (media|profiles?|networks?)|google scholar|scholar profile|orcid|researchgate|hugging ?face|bluesky|threads|telegram|dev\.to|hashnode)\b|^x$|^x\s*[/(]|\(x\)|\/\s*x\b|\bx\.com\b/i;
  // A question about something else that only mentions a site ("How did you hear about us? Website…").
  const ASKS_SOMETHING_ELSE = /^(how|why|what|where|when|which|who|whom|whose|do|does|did|are|is|was|were|have|has|had|can|could|would|will|should|may)\b/i;
  const OTHER_LABEL = /^(any )?others?( (links?|urls?|web ?sites?|profiles?|social( media)?|pages?))?$/i;
  const bareLabel = (text) => cleanText(text).replace(/\s*\((optional|required)\)\s*$/i, '').replace(/[\s*✱:]+$/, '');
  /** Whether a scanned box asks for a link (any site's). */
  function linkBoxField(field) {
    if (!['text', 'url', 'textarea'].includes(field.kind) || field.options?.length) return false;
    if (field.kind === 'url' || /^\s*(https?:\/\/|www\.)/i.test(field.placeholder || '')) return true;
    const label = bareLabel(field.label);
    return label.length <= 60 && !ASKS_SOMETHING_ELSE.test(label) && LINK_NAME.test(label);
  }
  /** Marks every link box that is not LinkedIn or GitHub (an "Other" box counts when a link box is beside it). */
  function markOtherLinks(fields) {
    const shown = fields.filter((field) => !field.hidden);
    const links = new Set(shown.filter(linkBoxField));
    shown.forEach((field, index) => {
      const beside = [shown[index - 1], shown[index + 1]].some((other) => other && links.has(other));
      const other = OTHER_LABEL.test(bareLabel(field.label)) && ['text', 'url', 'textarea'].includes(field.kind) && !field.options?.length && beside;
      if ((links.has(field) || other) && !OWN_LINK.test(`${field.label || ''} ${field.placeholder || ''}`)) field.otherLink = true;
    });
    return fields;
  }

  /** The text of the boxes around a control, up to the first one that holds another field; '' when none. */
  function ownTextAround(control) {
    const up = (node) => node.parentElement || node.parentNode?.host || null;
    for (let node = up(control), depth = 0; node && depth < 4; node = up(node), depth += 1) {
      if (deepQuery(node, FIELD_CONTROLS).some((other) => other !== control && !other.contains(control) && isShown(other))) return '';
      // (A list's own choices are not its question, 2026-11-29: a cell holding only the select is passed.)
      const text = textBesides(node);
      if (hasWords(text)) return text.slice(0, 300);
    }
    return '';
  }

  /**
   * The question of a block of controls (radio or checkbox options, a styled upload): the text of
   * the nearest enclosing block, without the options' own texts and button words.
   */
  function questionAround(control, optionTexts = []) {
    // Out of a page component too: its option sits in a shadow root, the question outside it.
    const up = (node) => node.parentElement || node.parentNode?.host || null;
    for (let node = up(control), depth = 0; node && depth < 7; node = up(node), depth += 1) {
      let text = textBesides(node);
      for (const option of optionTexts) if (option) text = text.split(option).join(' ');
      text = cleanText(text.replace(/\b(attach|dropbox|google drive|enter manually|remove|upload|browse)\b/gi, ' '));
      if (text.replace(/[*✱:]/g, '').trim().length > 2) return text.slice(0, 300);
    }
    return '';
  }

  // "Required" in the languages job sites use (2026-11-29), for a mark written after the question.
  const REQUIRED_WORDS = String.raw`required|mandatory|obligatory|pflicht(?:feld|angabe)?|obligatoire|obligatorio|obbligatorio|obrigat[oó]rio|wymagane|obowi[aą]zkowe|obligatoriu|verplicht|povinn[éeýá]|k[öo]telez[őo]`;
  // A required mark in a label (2026-11-29: also "Full name*:", "City * :", "Phone (mandatory)",
  // "Geburtsdatum (Pflichtfeld)", "Email - Required"; they read as optional and never held Submit).
  const REQUIRED_LABEL = new RegExp(String.raw`[*✱]\s*[:：]?\s*$|[*✱]\s|\(required\)|^[*✱]|^required\b|[(\[]\s*(?:${REQUIRED_WORDS})\s*[)\]]|[-–—·|,]\s*(?:${REQUIRED_WORDS})\s*[:：]?\s*$`, 'i');
  // A label that ends with the word itself ("Email Required", Workday's aria-labels), unless the question
  // asks about something required ("Is visa sponsorship required").
  const TRAILING_REQUIRED = new RegExp(String.raw`\s(?:${REQUIRED_WORDS})\s*[:：]?\s*$`, 'i');
  const ASKS_ABOUT_REQUIRED = /\b(is|are|be|been|not|if|when|visa|sponsorship|permit|authori[sz]ation|documents?|experience|years?|skills?|qualifications?|travel|relocation|degree|licen[cs]e)\s+(required|mandatory)\s*[:：]?\s*$/i;
  const labelSaysRequired = (label) => REQUIRED_LABEL.test(label || '') || (TRAILING_REQUIRED.test(label || '') && !ASKS_ABOUT_REQUIRED.test(label || ''));

  function isRequired(control, label) {
    return control.required
      || control.getAttribute('aria-required') === 'true'
      || labelSaysRequired(label)
      // A choice group that says it is required (aria-required on its radiogroup, group or fieldset).
      || Boolean(control.closest?.('[role="radiogroup"][aria-required="true"], [role="group"][aria-required="true"], fieldset[aria-required="true"]'))
      || labelMarkedRequired(control)
      || drawnRequired(control);
  }

  /**
   * A question label whose asterisk the page draws with CSS (Ashby: class "_required_…" and ::after "*"),
   * for a box or for a group of radio or tick boxes under one question.
   */
  function drawnRequired(control) {
    const own = control.id ? control.getRootNode().querySelector?.(`label[for="${CSS.escape(control.id)}"]`) : null;
    const group = control.closest?.('fieldset, [role="radiogroup"], [role="group"]');
    // A section's fieldset (holding other questions) says nothing about this one.
    const heading = group && !(group.matches('fieldset') && sectionFieldset(group, control)) ? group.querySelector(':scope > label, :scope > legend') : null;
    const drawn = (element, part) => { try { return String(getComputedStyle(element, part).content || ''); } catch { return ''; } };
    const marked = (element) => (/(^|[\s_-])required([\s_-]|$)/i.test(String(element.className || '')) && !/not[-_]?required|optional/i.test(String(element.className || '')))
      || /[*✱]/.test(drawn(element, '::after')) || /[*✱]/.test(drawn(element, '::before'));
    return [own, heading, prefixLabel(control)].some((label) => label && !label.contains(control)
      && (marked(label) || [...label.querySelectorAll('span, strong, em, abbr')].some(marked)));
  }

  /** A <label for> styled "required" (Rails forms draw its asterisk with CSS). */
  function labelMarkedRequired(control) {
    const own = control.id ? control.getRootNode().querySelector?.(`label[for="${CSS.escape(control.id)}"]`) : null;
    return Boolean(own && /(^|\s)required(\s|$)/i.test(String(own.className || '')));
  }

  /** The unit a number or slider counts in (Teamtailor's notice slider says data-unit="Weeks"). */
  function unitOf(control, label, isolated = false) {
    for (let node = control, depth = 0; node && depth < 4; node = node.parentElement, depth += 1) {
      if (isolated && node !== control && node.querySelectorAll('input, select, textarea').length > 1) break;
      const unit = node.getAttribute?.('data-unit') || node.querySelector?.('[data-unit]')?.getAttribute('data-unit');
      if (unit) return cleanText(unit).toLowerCase();
    }
    return String(label).toLowerCase().match(/\b(days?|weeks?|months?)\b/)?.[1] ?? null;
  }

  /** The question a block's control belongs to: its block's label or legend, else the block's text. */
  /**
   * A choice group's own name, as the page declares it: its fieldset's legend, or the role="radiogroup"
   * / role="group" aria-labelledby or aria-label (Workable → "Gender"). '' when it declares none.
   * Read before any text around the options, which may be an option icon's fallback text
   * ("SVGs not supported by this browser.").
   */
  function declaredGroupName(element) {
    let group = element.closest('[role="radiogroup"], [role="group"], fieldset')
      || element.querySelector?.('[role="radiogroup"], [role="group"], fieldset');
    // A section's fieldset (it holds other questions) does not name this group.
    if (group?.matches('fieldset') && sectionFieldset(group, group.contains(element) && element.matches?.(FIELD_CONTROLS) ? element : group.querySelector(FIELD_CONTROLS) || element)) {
      group = element.closest('[role="radiogroup"], [role="group"]');
    }
    if (!group) return { text: '', group: null };
    const root = group.getRootNode();
    const text = [
      textOf(group.matches('fieldset') ? group.querySelector(':scope > legend') : null),
      ...(group.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)
        .map((id) => root.getElementById?.(id)).filter((named) => named && !named.contains(element)).map(textOf),
      cleanText(group.getAttribute('aria-label') || ''),
    ].find((entry) => /[a-z]{2}/i.test(entry || '')) || '';
    return { text: text.slice(0, 300), group };
  }

  function blockQuestion(element) {
    const declared = declaredGroupName(element);
    if (declared.text) return { text: declared.text, block: declared.group.parentElement || declared.group };
    for (let node = element.parentElement, depth = 0; node && depth < 6; node = node.parentElement, depth += 1) {
      const heading = node.querySelector('label, legend, h3, h4, [class*="label" i]');
      if (heading && !heading.contains(element) && textOf(heading)) return { text: textOf(heading).slice(0, 300), block: node };
    }
    return { text: questionAround(element), block: element.parentElement };
  }

  // Words saying an upload reads the résumé to fill the form (apply-answers.js decides on the label too).
  const AUTOFILL_NEAR = /auto-?fill|auto-?complete|auto-?populate|pre-?fill|easy apply|\b(parse|import)\b[^.]{0,30}\b(resume|résumé|cv)s?\b/i;

  /**
   * Whether an upload's own section says it reads the résumé to fill the form (Zoho's "Autofill
   * Application" above "Upload your resume"). Stops at a section holding another upload.
   */
  /** The nearest enclosing element with one of these tag names, across shadow roots too. */
  function hostTag(element, names) {
    for (let node = element; node; node = node.parentElement || node.getRootNode?.()?.host || null) {
      if (names.includes(node.tagName)) return node;
    }
    return null;
  }

  function autofillSection(element) {
    // SmartRecruiters' "Easy Apply: autocomplete your application" drop box.
    if (hostTag(element, ['OC-APPLY-WITH-RESUME'])) return true;
    for (let node = element.parentElement, depth = 0; node && depth < 6; node = node.parentElement, depth += 1) {
      if (node.querySelectorAll('input[type="file"]').length > 1) return false;
      const text = textOf(node);
      if (text.length > 500) return false;
      if (AUTOFILL_NEAR.test(text)) return true;
    }
    return false;
  }

  // A button's words on an upload ("Choose file", "Browse", "or drag and drop here"), not its question.
  const UPLOAD_ACTION = /^(or )?(choose|select|browse|upload|attach|add|drop|drag)\b[^.]{0,40}$|drag (and|&) drop|no file (chosen|selected)|^\*$/i;

  /**
   * An upload's question ("Resume", "Cover letter"): the texts its input is labelled by, then its
   * own <label>, leaving out button words. Empty when only button words name it.
   */
  function uploadQuestion(control) {
    // SmartRecruiters' own résumé box (named only "Choose a file or drop it here").
    if (hostTag(control, ['OC-RESUME-UPLOAD'])) return 'Resume';
    const root = control.getRootNode();
    // (Also the texts naming its wrapping <label>: Rippling's "Résumé" / "Cover letter", 2026-12-04, its
    // status line "Total 0 file selected" left out.)
    const named = [control.getAttribute('aria-labelledby'), control.closest('label')?.getAttribute('aria-labelledby')]
      .join(' ').split(/\s+/).filter(Boolean)
      .map((id) => textOf(root.getElementById?.(id)))
      .concat(control.id ? [...(root.querySelectorAll?.(`label[for="${CSS.escape(control.id)}"]`) || [])].map(textOf) : [])
      .map((text) => cleanText(text.replace(/[*✱]/g, ' ')))
      .filter((text) => text && !UPLOAD_ACTION.test(text) && !/^total \d+ files? selected$/i.test(text));
    if (named.length) return named[0].slice(0, 200);
    return uploadGroupQuestion(control);
  }

  /**
   * The question of the labelled group an upload sits in, when its own label is only its
   * button ("Attach"): Greenhouse's role="group" aria-labelledby → "Resume/CV", "Cover Letter".
   */
  function uploadGroupQuestion(control, asWritten = false) {
    const root = control.getRootNode();
    for (let node = control.parentElement, depth = 0; node && depth < 8; node = node.parentElement, depth += 1) {
      if (node.getAttribute('role') !== 'group') continue;
      const written = [
        ...(node.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean).map((id) => textOf(root.getElementById?.(id))),
        node.getAttribute('aria-label') || '',
      ].join(' ').trim();
      const text = cleanText(written.replace(/[*✱]/g, ' '));
      // asWritten: with its required mark, for reading whether the upload is required.
      if (text && !UPLOAD_ACTION.test(text)) return (asWritten ? written : text).slice(0, 200);
    }
    return '';
  }

  /**
   * The heading of the section an upload sits in: the last heading before it on the page ("Add a
   * cover letter" above a box named only "Upload file"), so it gets the right document.
   */
  function headingAbove(control) {
    let anchor = control;
    while (anchor.getRootNode() !== document && anchor.getRootNode().host) anchor = anchor.getRootNode().host;
    let found = '';
    // (Also a short line styled as a header, Phenom's <div class="markdown-as-header">Additional
    // Attachments :</div>, 2026-11-27.)
    for (const heading of document.querySelectorAll('h1, h2, h3, h4, legend, [role="heading"], [class*="as-header" i], [class*="section-header" i], [class*="section-title" i]')) {
      if (heading.contains(anchor) || !(heading.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
      // (An upload's instruction line, "Upload either DOC, DOCX, … (2MB max)", is no heading.)
      if (isShown(heading) && textOf(heading) && textOf(heading).length <= 80
        && !/^(upload|drag|drop|supported|accepted|allowed|max(imum)?|file types?|formats?|or)\b/i.test(textOf(heading).trim())) found = textOf(heading);
    }
    return cleanText(found).slice(0, 120);
  }

  // A text written as a date format ("DD/MM/YYYY", "mm-dd-yy").
  const DATE_FORMAT = /^[dmy]{1,4}[./\- ][dmy]{1,4}[./\- ][dmy]{1,4}$/i;

  /**
   * A read-only box that shows the chosen file's name and opens the file picker when clicked, its file box
   * made only then (Screenloop's "Choose file" beside "Browse", 2026-12-01): an upload question.
   */
  function fileChooserBox(control) {
    if (control?.tagName !== 'INPUT' || !control.readOnly || !['text', ''].includes((control.getAttribute('type') || '').toLowerCase())) return false;
    return /\b(choose|select|attach|upload) (a |your )?file\b|\bno file\b|\bfile ?name\b|\bbrowse\b/i.test(`${control.placeholder || ''} ${control.name || ''} ${control.id || ''}`);
  }

  /** A read-only box that opens a picker: a list (typed list, popup) or a date picker. */
  function readOnlyPicker(control) {
    if (control.tagName !== 'INPUT') return false;
    if (isTypedList(control) || control.hasAttribute('aria-haspopup') || (control.getAttribute('type') || '').toLowerCase() === 'date') return true;
    if (DATE_FORMAT.test(cleanText(control.placeholder))) return true;
    return /date|picker|calendar/i.test(`${control.className} ${control.id} ${control.name}`);
  }

  /**
   * The fixed start a box shows before it ("https://linkedin.com/in/", "github.com/", "@"): short
   * text right before the box (or before the wrapper it sits in) that looks like an address.
   */
  function boxPrefix(element) {
    for (const before of [element.previousElementSibling, element.parentElement?.previousElementSibling]) {
      if (!before || before.tagName === 'LABEL' || before.querySelector?.('input, select, textarea, button')) continue;
      const text = cleanText(before.textContent);
      if (text && text.length <= 60 && /[/.@]/.test(text) && !/\s/.test(text)) return text;
    }
    return '';
  }

  /**
   * A value without the box's fixed start: "linkedin.com/in/ana-pop" in a box after
   * "https://linkedin.com/in/" is "ana-pop". Other values stay as they are.
   */
  function withoutBoxPrefix(element, value) {
    const prefix = boxPrefix(element);
    if (!prefix) return value;
    const plain = (text) => String(text).trim().replace(/^https?:\/\//i, '').replace(/^www\./i, '').toLowerCase();
    const start = plain(prefix);
    const text = String(value).trim().replace(/^https?:\/\//i, '').replace(/^www\./i, '');
    if (!start || !text.toLowerCase().startsWith(start)) return value;
    return text.slice(start.length).replace(/\/+$/, '') || value;
  }

  /**
   * A phone box holding only a dialling code ("+49", "0049"), put there by its country picker: no
   * number yet, so it is empty and gets the candidate's number.
   */
  function onlyDialCode(control, label = '') {
    const phone = (control.getAttribute?.('type') || '').toLowerCase() === 'tel'
      || /phone|mobile|telefon|\btel\b|handy|cellular|kom[oó]rk/i.test(`${label} ${control.name || ''} ${control.id || ''} ${control.autocomplete || ''}`);
    return phone && /^\s*(\+|00)\s?\d{1,4}\s*$/.test(String(control.value || ''));
  }

  /** Choices that are mostly dialing codes ("+40", "Romania (+40)"). */
  function dialCodeList(options) {
    return options.length >= 2 && options.filter((text) => /\+\s?\d{1,4}\b/.test(text)).length >= options.length / 2;
  }

  // A box labelled only "Country code" (or "Code") is a phone's country code when a phone box sits
  // beside it (Greenhouse's new forms: "Country code" search list next to "Phone Number"). Named so,
  // it is answered from the candidate's number instead of being read like an unknown list.
  const BARE_CODE_LABEL = /^\s*(country\s*)?code\s*\*?\s*$/i;
  function besidePhone(control) {
    const up = (node) => node.parentElement || node.parentNode?.host || null;
    const phoneBox = (input) => input !== control && ((input.getAttribute('type') || '').toLowerCase() === 'tel'
      || /phone|mobile|telefon|\btel\b/i.test(`${input.name || ''} ${input.id || ''} ${input.autocomplete || ''} ${input.getAttribute('aria-label') || ''}`));
    for (let box = up(control), depth = 0; box && depth < 4; box = up(box), depth += 1) {
      if (deepQuery(box, 'input').some(phoneBox)) return true;
    }
    return /phone|mobile|telefon/i.test(blockQuestion(control).text || '');
  }

  /** An editable box that is a field: the outermost editable element (an editor's writing area). */
  function isEditorHost(element) {
    const editable = element.getAttribute?.('contenteditable');
    return editable !== null && editable !== undefined && editable !== 'false' && element.isContentEditable
      && !element.parentElement?.isContentEditable && !insideQtsUi(element);
  }

  /** The hidden textarea an editor writes into for the page (Froala, Quill keep the original). */
  function editorPartner(editor) {
    for (let node = editor.parentElement, depth = 0; node && depth < 5; node = node.parentElement, depth += 1) {
      const textarea = [...node.querySelectorAll('textarea')].find((element) => !isShown(element));
      if (textarea) return textarea;
    }
    return null;
  }

  /** The editor shown in place of a hidden textarea, if any. */
  function editorOf(textarea) {
    for (let node = textarea.parentElement, depth = 0; node && depth < 5; node = node.parentElement, depth += 1) {
      const editor = deepQuery(node, '[contenteditable]').find((element) => isEditorHost(element) && isShown(element));
      if (editor) return editor;
    }
    return null;
  }

  /** Whether a control sits in a <form>, out of page components too. */
  function insideForm(control) {
    for (let node = control; node; node = node.parentElement || node.getRootNode?.()?.host || null) {
      if (node.tagName === 'FORM') return true;
    }
    return false;
  }

  // Languages as each names itself: a dropdown of these is the page's language switcher.
  const LANGUAGE_NAMES = /^(english|deutsch|français|francais|español|espanol|polski|português|portugues|italiano|nederlands|українська|русский|čeština|cestina|slovenčina|slovencina|magyar|română|romana|svenska|dansk|norsk|suomi|türkçe|turkce|ελληνικά|български|hrvatski|srpski|lietuvių|latviešu|eesti|日本語|中文|한국어|简体中文|繁體中文)$/i;

  /** The page's own language switcher: a dropdown of languages named in their own words, with no question of its own. */
  function languageSwitcher(select) {
    const options = [...select.options].map(optionText).filter(Boolean);
    if (options.length < 3) return false;
    // A switcher says so itself (mozilla.org: name="lang" in a "language-switcher" form, each option
    // lang="en-CA"); else most options are language names, a region in brackets allowed ("English (British)").
    const named = `${select.name} ${select.id} ${select.className} ${select.form?.className || ''} ${select.form?.id || ''}`;
    const tagged = [...select.options].filter((option) => /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(option.getAttribute('lang') || '')).length;
    const declared = /lang(uage)?[-_ ]?(switch|select|picker|chooser|menu)|^lang$/i.test(select.name) || /language[-_]?switch/i.test(named);
    const languageNames = options.filter((text) => LANGUAGE_NAMES.test(text.replace(/\s*\([^)]*\)\s*$/, ''))).length;
    // Declared by the page itself: a switcher even when labelled "Language".
    if (declared && tagged >= options.length * 0.6) return true;
    if (languageNames < options.length * 0.6) return false;
    const label = labelFor(select);
    return !label || options.every((text) => label.includes(text)) || !/\?|language|speak|interview/i.test(label);
  }

  /** An upload's label texts as the page writes them ("Resume/CV *"), for its required mark. */
  function uploadLabelsAsWritten(control, blockLabel = '') {
    const root = control.getRootNode();
    return [
      ...(control.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean).map((id) => textOf(root.getElementById?.(id))),
      ...(control.id ? [...(root.querySelectorAll?.(`label[for="${CSS.escape(control.id)}"]`) || [])].map(textOf) : []),
      textOf(control.closest('label')),
      blockLabel,
      uploadGroupQuestion(control, true),
    ].filter(Boolean).find((text) => isRequired(control, text)) || '';
  }

  /**
   * Upload areas without a file field of their own (Dropzone keeps its input outside the page's
   * form): the innermost element that says "drop your file", unless a file input sits next to it.
   */
  function dropZones() {
    const zones = [];
    for (const element of allElements()) {
      if (!['DIV', 'LABEL', 'BUTTON', 'SPAN', 'SECTION', 'P'].includes(element.tagName)) continue;
      // (Every word DROP_TEXT needs is in the raw text whenever it is in the shown text, 2026-11-30.)
      if (!DROP_WORDS.test(element.textContent || '') || !isShown(element)) continue;
      const text = textOf(element);
      if (!text || text.length > 160 || !DROP_TEXT.test(text)) continue;
      if ([...element.children].some((child) => DROP_TEXT.test(textOf(child)))) continue;
      const { text: question, block } = blockQuestion(element);
      if (block?.querySelector('input[type="file"]')) continue;
      // "or drag and drop here" beside a real file input (Workable) is that upload, not another one.
      // (Out of a component's shadow part too: Loxo's <better-file-input> draws its box inside one.)
      const up = (node) => node.parentElement || node.getRootNode?.()?.host || null;
      let near = up(element);
      for (let depth = 0; near && depth < 4 && !near.querySelector('input[type="file"]'); depth += 1) near = up(near);
      if (near?.querySelector('input[type="file"]')) continue;
      zones.push({ element, question });
    }
    return zones;
  }

  /** A button that opens a menu of choices (Teamtailor's "Select an option"), with its choices. */
  function menuChoices(button) {
    const listId = button.getAttribute('aria-controls');
    if (!listId || !/^(menu|listbox|true)$/i.test(button.getAttribute('aria-haspopup') || '')) return null;
    const list = button.getRootNode().getElementById?.(listId);
    const items = list ? [...list.querySelectorAll(MENU_ITEMS)] : [];
    return items.length >= 2 ? items : null;
  }

  /**
   * A dropdown button's question: its block's label ("Country"), never its accessible name, which
   * often adds the current choice ("Country United States").
   */
  function menuLabel(control) {
    // A component's own label first: the text next to the button may be its current value ("-None-").
    const component = componentLabel(control);
    if (component) return component;
    // A button inside its own <label> (Revolut People): that label's words, without the value shown.
    const wrapper = control.tagName === 'INPUT' ? control.closest('label') : null;
    if (wrapper) {
      const words = cleanText(wrapper.innerText || wrapper.textContent || '');
      const value = cleanText(control.value || '');
      const named = value && words.endsWith(value) ? words.slice(0, -value.length).trim() : words;
      if (named) return named;
    }
    const own = textOf(control);
    const withoutOwn = (text) => {
      const label = cleanText(text);
      return own && label.endsWith(own) ? label.slice(0, -own.length).trim() : label;
    };
    const root = control.getRootNode();
    // (2026-11-29) What names this very button first: its <label for>, then what its aria-labelledby
    // points to (never the button or a box holding it, which add the value shown). Then the question its
    // own group declares (Workday's role="group" box, a fieldset's legend), then the nearest text before
    // it with no other question between (labelFor's rule: the old block search took the first label of
    // any box around the button, another question's on a page without one box per question), then the
    // words around it without its value. Last its aria-label without the value and "Required": a
    // dropdown is never left without its question when the page names it at all.
    const forLabel = control.id ? worded(textOf(root.querySelector?.(`label[for="${CSS.escape(control.id)}"]`))) : '';
    if (forLabel) return forLabel;
    const pointed = worded(withoutOwn((control.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)
      .map((id) => root.getElementById?.(id)).filter((node) => node && node !== control && !node.contains(control)).map(textOf).join(' ')));
    if (pointed) return pointed;
    const OTHER_QUESTIONS = `${FIELD_CONTROLS}, button[aria-haspopup], [role="button"][aria-haspopup]`;
    const elsewhere = (node) => deepQuery(node, OTHER_QUESTIONS).some((other) => other !== control && !other.contains(control) && !control.contains(other) && isShown(other));
    const declared = declaredGroupName(control);
    if (declared.text && declared.group && !elsewhere(declared.group)) return withoutOwn(declared.text);
    const near = worded(withoutOwn(labelFor(control, { ariaLabel: false })));
    if (near && near !== own && !placeholderLike(near)) return near;
    const up = (node) => node.parentElement || node.parentNode?.host || null;
    for (let node = up(control), depth = 0; node && depth < 4; node = up(node), depth += 1) {
      if (elsewhere(node)) break;
      const text = worded(withoutOwn(cleanText(textBesides(node).replace(own, ' '))));
      if (text && !placeholderLike(text)) return text.slice(0, 300);
    }
    return ariaQuestion(control);
  }

  // A dropdown's aria-label as its question (2026-11-29): without the value it shows and a trailing
  // "Required" / "Optional" ("Do you require sponsorship? Select One Required" → "Do you require
  // sponsorship?"). '' when it has no words of its own.
  function ariaQuestion(control) {
    let text = cleanText(control.getAttribute('aria-label'));
    if (!ASKS_ABOUT_REQUIRED.test(text)) text = text.replace(new RegExp(String.raw`[\s,;:–—-]*[(\[]?\s*(?:${REQUIRED_WORDS}|optional)\s*[)\]]?\s*$`, 'i'), '').trim();
    const own = textOf(control);
    if (own && text.endsWith(own)) text = text.slice(0, -own.length).trim();
    return worded(text.replace(/[\s,;:–—-]+$/, '').trim());
  }

  /** Whether a dropdown's own aria-label ends with "Required" (Workday: "… Select One Required"). */
  function ariaSaysRequired(control) {
    const name = cleanText(control.getAttribute('aria-label'));
    return !ASKS_ABOUT_REQUIRED.test(name) && new RegExp(String.raw`(^|[\s,;:–—-])[(\[]?\s*(?:${REQUIRED_WORDS})\s*[)\]]?\s*$|[*✱]\s*$`, 'i').test(name);
  }

  /** Whether a hidden helper box beside a dropdown button says the question is required (2026-11-29). */
  function helperRequired(control) {
    for (let node = control.parentElement, depth = 0; node && depth < 2; node = node.parentElement, depth += 1) {
      if ([...node.querySelectorAll('input, select')].some((box) => box !== control && !isShown(box) && (box.required || box.getAttribute('aria-required') === 'true'))) return true;
    }
    return false;
  }

  // A chosen chip's remove mark ("None of the above ✕", "Yes✕") is not part of the choice; only the
  // marks at the very end are removed, so "C++", "R&D", or "2×2 grid" keep every character.
  const CHIP_REMOVE_MARK = /\s*[✕✖×✗]+$/u;
  function itemText(item) {
    const own = cleanText(item.getAttribute('data-search-text') || textOf(item)).replace(CHIP_REMOVE_MARK, '');
    if (own || !item.getAttribute) return own;
    // A choice with no words of its own (Radix's <button role="radio"> beside its <label for>,
    // 2026-11-29): its aria-label, the texts it is labelled by, or its <label for>.
    const root = item.getRootNode();
    return cleanText(item.getAttribute('aria-label')
      || (item.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean).map((id) => textOf(root.getElementById?.(id))).join(' ')
      || (item.id ? textOf(root.querySelector?.(`label[for="${CSS.escape(item.id)}"]`)) : ''));
  }

  // What opens a menu of choices: a button, or a non-text element marked as a dropdown (Zoho's
  // <div role="combobox" aria-haspopup="listbox">). A typed combobox is an <input> and handled apart.
  /**
   * A typed list: an input with role="combobox" (also a type="search" one), or one that says it
   * suggests from a list (aria-autocomplete="list|both", aria-haspopup="listbox") without that role.
   */
  function isTypedList(control) {
    if (control.tagName !== 'INPUT') return false;
    const type = (control.getAttribute('type') || '').toLowerCase();
    if (['hidden', 'submit', 'button', 'image', 'reset', 'password', 'checkbox', 'radio', 'file'].includes(type)) return false;
    return control.getAttribute('role') === 'combobox'
      || /^(list|both)$/i.test(control.getAttribute('aria-autocomplete') || '')
      || /^listbox$/i.test(control.getAttribute('aria-haspopup') || '');
  }

  function isMenuButton(control) {
    const role = control.getAttribute('role');
    // (Also an <input type="button"> that opens a list: Revolut People's dropdowns.)
    return control.tagName === 'BUTTON' || role === 'button'
      || (control.tagName === 'INPUT' && control.type === 'button' && /^(listbox|menu|true)$/i.test(control.getAttribute('aria-haspopup') || ''))
      || (role === 'combobox' && control.tagName !== 'INPUT' && control.hasAttribute('aria-haspopup'));
  }

  // A dropdown that opens a list without saying aria-haspopup (Radix / shadcn SelectTrigger:
  // <button role="combobox" aria-controls aria-expanded>, 2026-11-29); outside a form no native select
  // sits beside it, and it was read nowhere.
  const radixTrigger = (control) => control.getAttribute('role') === 'combobox' && control.tagName !== 'INPUT'
    && (control.hasAttribute('aria-controls') || control.hasAttribute('aria-expanded'));
  // A plain <button> a <label for> names, showing only a list's prompt ("Select...", Billennium's Contract Type,
  // 2026-12-04): a list that says nothing of itself (no role, no aria-haspopup).
  // (Still one once answered: it then shows its answer, "Romania", not its prompt.)
  const placeholderButton = (control) => control.tagName === 'BUTTON' && Boolean(control.id)
    // (In the other languages of the job sites too: eRecruiter's "Wybierz", 2026-12-04.)
    && (control.getAttribute(MENU_ATTRIBUTE) === 'lazy' || /^(select|choose|pick|please (select|choose)|wybierz|bitte w(ä|ae)hlen|ausw(ä|ae)hlen|choisir|s(é|e)lectionner|seleccionar|selecione|seleziona|alege(ți|ti)?)\b[^.]{0,20}(\.{2,3}|…)?$/iu.test(cleanText(control.textContent || '')))
    && Boolean(control.getRootNode().querySelector?.(`label[for="${CSS.escape(control.id)}"]`));

  // The page's own parts, never the application (2026-11-29): header, menus, toolbars, tabs, search, footer.
  const PAGE_PARTS = 'header, nav, footer, [role="banner"], [role="navigation"], [role="contentinfo"], [role="toolbar"], [role="menubar"], [role="menu"], [role="tablist"], [role="search"], search';
  // A results list's own tools (filters, sorting), not questions.
  const RESULT_TOOLS = '[class*="filter" i], [class*="facet" i], [class*="sort-by" i], [class*="sortby" i], [id*="filter" i], [data-automation-id*="filter" i]';
  // A page tool's own words ("Sort by", "Share", "Language", "All locations"), never a question's value.
  const PAGE_TOOL_WORDS = /^(sort|filter|share|view|language|lang|currency|menu|more|options|actions|settings|account|profile|help|all)\b/i;
  // A dropdown that imports or attaches, not a question: told by its OWN words only (2026-11-29: the
  // question's label was tested too, so "Is all the information in your resume accurate?" was dropped).
  const MENU_ACTION = /^\s*(import|auto-?fill|upload|attach)\b|\bapply with\b|\b(import|auto-?fill|fill( in)?) (from|with)\b|\bfrom (linkedin|indeed|(your |my )?(r[eé]sum[eé]|cv))\b/i;
  // (Its shown words only: a résumé picker, an icon's "SVGs not supported" fallback text.)
  const MENU_ACTION_SHOWN = /\bsvgs?\b|\b(r[eé]sum[eé]|cv)s?\b/i;

  /**
   * Whether a dropdown button is a question of the application (2026-11-29, the Manager's rule that no
   * question is missed). Inside the form, a fieldset or Workday's question box it is, as before (across
   * page components too). Elsewhere (a page without <form>: Workday steps whose boxes are no
   * "formField-…", React and Vue forms) it is when it sits in none of the page's own parts, is no page
   * tool, has its question, and shows it asks something: a placeholder ("Select One"), a required mark,
   * a question ending in "?", or the site's own error mark. A job page's filters stay out. (Read after
   * menuMayAsk, which leaves out the page's own tools.)
   */
  function menuQuestion(control, label) {
    if (closestAcross(control, QUESTION_HOLDER)) return true;
    if (!hasWords(label)) return false;
    if (isRequired(control, label) || ariaSaysRequired(control) || helperRequired(control) || /\?\s*[*✱]?\s*$/.test(label)
      || control.getAttribute('aria-invalid') === 'true') return true;
    // A placeholder alone counts only under a question of three words or more: a job page's filter
    // ("Location", "Select location") is no question. (A shorter one is still listed by the page's audit.)
    const own = textOf(control);
    return (placeholderLike(own) || control.hasAttribute('data-placeholder'))
      && label.split(/\s+/).filter((word) => /\p{L}{2}/u.test(word)).length >= 3;
  }

  /** A dropdown outside the form that is one of the page's own tools: in its parts, a filter, sort, share, language. */
  function pageToolMenu(control) {
    const own = textOf(control);
    return PAGE_TOOL_WORDS.test(own) || CHOICE_ACTION.test(own) || Boolean(closestAcross(control, PAGE_PARTS)) || Boolean(closestAcross(control, RESULT_TOOLS))
      || insideQtsUi(control) || cookieBanner(control);
  }
  // Read before a dropdown's question is looked for (cheap): one in the form, or one that is no page tool.
  const menuMayAsk = (control) => Boolean(closestAcross(control, QUESTION_HOLDER)) || !pageToolMenu(control);

  /**
   * A box a person types into, in a dropdown button's own small box (2026-11-29): a phone number beside
   * its country-flag button, an amount beside its currency. The button is then that box's, not a
   * question of its own. Helper inputs a list library keeps beside its button (hidden, see-through, out
   * of the keyboard order, 1 px, read-only) are no such box (Workday, MUI: the dropdown was dropped), nor
   * a box with a question's words between it and the button (another row's "First name"), and the climb
   * stops at the question's own label, before another question's box.
   */
  function typedBoxBeside(control) {
    const TYPED = ['', 'text', 'tel', 'number', 'email', 'search', 'url'];
    const typed = (box) => box !== control && !control.contains(box) && box.getAttribute('aria-hidden') !== 'true'
      && box.getAttribute('tabindex') !== '-1' && !box.disabled && !box.readOnly
      && (box.tagName === 'TEXTAREA' || (box.tagName === 'INPUT' && TYPED.includes((box.getAttribute('type') || '').toLowerCase())))
      && isShown(box) && (() => { const rect = box.getBoundingClientRect(); return rect.width > 2 && rect.height > 2; })();
    const follows = (a, b) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    // Question words between the button and the box: the box is another question's.
    const wordsBetween = (node, box) => {
      const [first, last] = follows(control, box) ? [control, box] : [box, control];
      return [...node.querySelectorAll('label, legend, [class*="question" i], [class*="label" i], h2, h3, h4, h5, h6, p')]
        .some((text) => follows(first, text) && follows(text, last) && !text.contains(first) && !text.contains(last)
          && !control.contains(text) && !box.contains(text) && hasWords(textOf(text)));
    };
    // (A button inside its own label, Revolut People's, is looked at within that label only.)
    const wrapping = control.closest('label');
    if (wrapping) return deepQuery(wrapping, 'input, textarea').some(typed);
    const up = (node) => node.parentElement || node.parentNode?.host || null;
    // (At most three boxes up, and no further than the first box holding another question's box or
    // words: the climb stays small on a long form.)
    for (let node = up(control), depth = 0; node && depth < 3; node = up(node), depth += 1) {
      const boxes = (depth === 0 ? deepQuery(node, 'input, textarea') : [...node.querySelectorAll('input, textarea')]).filter(typed);
      if (boxes.some((box) => !wordsBetween(node, box))) return true;
      if (boxes.length || [...node.querySelectorAll('label, legend, [class*="question" i]')].some((text) => !text.contains(control) && hasWords(textOf(text)))) return false;
    }
    return false;
  }

  // Choice buttons a page draws itself: pressable ones side by side (Ashby's Yes / No).
  function pressButtons(element) {
    const pressable = [...element.children].filter((child) => child.tagName === 'BUTTON' && child.hasAttribute('aria-pressed'));
    if (pressable.length) return pressable;
    // Plain buttons used as choices (cord.com's "Onsite / Hybrid / Remote", 2026-11-26): a box holding
    // only short buttons, none of them an action, under a question label of its own field.
    const children = [...element.children];
    const buttons = children.filter((child) => child.tagName === 'BUTTON' && (child.type || 'button') === 'button');
    if (buttons.length < 2 || buttons.length !== children.length) return [];
    const words = buttons.map((button) => cleanText(button.innerText || button.textContent || ''));
    if (words.some((text) => !text || text.length > 40 || CHOICE_ACTION.test(text))) return [];
    const field = element.parentElement;
    const label = field && [...field.children].find((child) => child !== element && /^(LABEL|LEGEND|H3|H4|P)$/.test(child.tagName) && hasWords(textOf(child)));
    return label ? buttons : [];
  }
  // Button words that act (never a choice): navigation, sending, files, adding and removing.
  const CHOICE_ACTION = /^(submit|send|next|back|previous|continue|apply|cancel|save|upload|attach|browse|add|remove|delete|clear|edit|sign|log ?in|register|search|close|show|more|less|skip|done|ok|reset)\b/i;

  /** Two or more short pressable buttons in a question's block are one choice question. */
  function isPressGroup(element) {
    if (element.tagName === 'BUTTON' || element.hasAttribute('role')) return false;
    let buttonChildren = 0;
    for (let child = element.firstElementChild; child && buttonChildren < 2; child = child.nextElementSibling) if (child.tagName === 'BUTTON') buttonChildren += 1;
    if (buttonChildren < 2) return false;
    // A text editor's toolbar (Bold, Italic, Underline) is not a question.
    if (element.closest('[role="toolbar"], [class*="toolbar" i]')) return false;
    const buttons = pressButtons(element);
    return buttons.length >= 2 && buttons.every((button) => { const text = itemText(button); return text && text.length <= 40; })
      && Boolean(blockQuestion(element).text);
  }

  // A styled radio group's choices: role="radio" items, or pressable buttons.
  function groupItems(group) {
    const radios = [...group.querySelectorAll('[role="radio"]')];
    if (radios.length) return radios;
    // Tick boxes drawn as one choice (Revolut People): each option's label.
    if (group.matches?.(TICK_CHOICE_GROUP)) return [...group.querySelectorAll('input[type="checkbox"]')].map((box) => box.closest('label') || box);
    return pressButtons(group);
  }

  // Revolut People's single-choice questions: tick boxes inside one "RadioButtons-…" group.
  const TICK_CHOICE_GROUP = '[data-testid^="RadioButtons"]';
  const isChosen = (item) => item.getAttribute('aria-checked') === 'true' || item.getAttribute('aria-pressed') === 'true'
    || (item.tagName === 'LABEL' && item.querySelector('input[type="checkbox"], input[type="radio"]')?.checked === true)
    // A plain button choice says it only by its state or class ("selected", "active", data-state="on").
    || item.getAttribute('aria-selected') === 'true' || /^(on|checked|active|selected)$/i.test(item.getAttribute('data-state') || '')
    || (item.tagName === 'BUTTON' && /(^|[\s_-])(selected|is-selected|active|is-active|checked|chosen)($|[\s_-])/i.test(String(item.className)));

  // Ashby draws a required question's asterisk with CSS: its heading's class says "required".
  function headingRequired(element) {
    const heading = blockQuestion(element).block?.querySelector('label, legend');
    return Boolean(heading && !heading.contains(element) && /required/i.test(String(heading.className)));
  }

  /**
   * A styled dropdown button (Radix and shadcn: role="combobox") whose real choices sit in the
   * hidden native select next to it, which the page keeps for its form.
   */
  function listboxChoices(button) {
    const isListbox = button.getAttribute('role') === 'combobox' || /^listbox$/i.test(button.getAttribute('aria-haspopup') || '');
    if (!isListbox || button.tagName === 'INPUT') return null;
    const select = button.parentElement?.querySelector('select');
    const options = select ? [...select.options].map(optionText).filter((text) => text && !PLACEHOLDER_OPTION.test(text)) : [];
    return options.length >= 2 ? options : null;
  }

  /**
   * A press as a mouse makes it, at the element's centre: Radix opens and picks on pointer events,
   * and ignores a pick where the pointer has not moved since the list opened.
   */
  function press(element) {
    element.scrollIntoView?.({ block: 'nearest' });
    const box = element.getBoundingClientRect();
    const init = {
      bubbles: true, cancelable: true, composed: true, button: 0, pointerType: 'mouse', isPrimary: true,
      clientX: box.left + box.width / 2, clientY: box.top + box.height / 2,
    };
    element.dispatchEvent(new PointerEvent('pointermove', init));
    element.dispatchEvent(new PointerEvent('pointerdown', init));
    element.dispatchEvent(new MouseEvent('mousedown', init));
    element.dispatchEvent(new PointerEvent('pointerup', init));
    element.dispatchEvent(new MouseEvent('mouseup', init));
    element.click();
  }

  function optionText(option) {
    return cleanText(option.label || option.textContent);
  }

  /**
   * A select's answerable choices: not its placeholder, whether it says "Select…" or asks the
   * question itself ("Do you need a visa…?"), which has no value or cannot be chosen.
   */
  function realOptions(select) {
    return [...select.options]
      // (Nor a hidden one, nor a first option kept as a sentinel, "-1" / "null", 2026-11-29; "none" may
      // be a real answer, "None" years.)
      .filter((option) => option.value !== '' && !option.disabled && !option.hidden
        && !(option.index === 0 && /^(-1|null|select|undefined)$/i.test(String(option.value).trim())))
      .map(optionText)
      .filter((text) => text && !PLACEHOLDER_OPTION.test(text));
  }

  // This file is injected again for every call; the prefix keeps new ids from repeating earlier ones.
  const idPrefix = Math.random().toString(36).slice(2, 6);
  let nextFieldNumber = 1;
  // Each field's box, remembered by its id (for this document, across the engine being sent again):
  // finding a box no longer walks every element of the page each time (many times per question).
  // A remembered box counts only while it is still on the page with that id; else it is searched.
  const fieldCache = global.__qtsApplyFieldCache ||= new Map();
  function fieldId(element) {
    let id = element.getAttribute(FIELD_ATTRIBUTE);
    // A copy of a box QTS already marked (2026-11-29: a site's "Add another language" clones the row
    // with QTS's mark): the copy is another question and gets its own id, so both are filled and listed.
    const holder = id ? fieldCache.get(id) : null;
    if (holder && holder !== element && holder.isConnected && holder.getAttribute(FIELD_ATTRIBUTE) === id) id = '';
    if (!id) {
      id = `f${idPrefix}${nextFieldNumber++}`;
      element.setAttribute(FIELD_ATTRIBUTE, id);
    }
    fieldCache.set(id, element);
    return id;
  }

  // A QTS marker tag, written only when missing or different: rewriting the same value on every
  // scan still counts as a page change for the site's own watchers.
  function mark(element, name, value) {
    if (element.getAttribute(name) !== value) element.setAttribute(name, value);
  }

  function findField(id) {
    const remembered = fieldCache.get(id);
    if (remembered?.isConnected && remembered.getAttribute(FIELD_ATTRIBUTE) === id) return remembered;
    // Not remembered, or the site rebuilt it: searched the long way, as before.
    const found = allElements().find((element) => element.getAttribute(FIELD_ATTRIBUTE) === id) || null;
    if (found) fieldCache.set(id, found);
    else fieldCache.delete(id);
    return found;
  }

  // The whole-page read reused while the page has not changed (2026-11-30: after one fill the page was read
  // again whole some ten times: the step's checks, the checklist, the step's shape, the answers…). Any
  // change ends the reuse: a box or element added, removed or changed (QTS's own marks aside), typing, a
  // choice, focus moving, the window resized, and at most READ_REUSE_MS after the read. Changes still
  // waiting to be reported are taken first (takeRecords), so a change made a moment ago always counts.
  const pageReads = new Map();
  function reusedRead(key, read) {
    const version = pageChanges.current();
    const kept = pageReads.get(key);
    if (kept && kept.version === version && kept.href === location.href && Date.now() - kept.at < READ_REUSE_MS) {
      return kept.fields.map((field) => ({ ...field }));
    }
    const fields = read();
    // (The read itself may mark boxes; only changes made after it end the reuse.)
    pageReads.set(key, { fields, version: pageChanges.current(), href: location.href, at: Date.now() });
    return fields.map((field) => ({ ...field }));
  }

  /** The form's fields, one entry per question; radios and checkbox groups are one field each. */
  function scanForm() {
    return reusedRead('form', scanFormNow);
  }

  function scanFormNow() {
    const fields = [];
    const groups = new Map();
    const formNumbers = new Map();
    const formNumber = (form) => { if (!formNumbers.has(form)) formNumbers.set(form, formNumbers.size); return formNumbers.get(form); };
    const firstControls = new Map();
    // Choice groups read in this scan (2026-11-29): by their element, never by a mark a copied row carries.
    const ariaGroups = new Set();
    const tickGroupsRead = new Set();
    for (const control of allElements()) {
      const tag = control.tagName;
      const type = (control.getAttribute('type') || '').toLowerCase();
      // select2's search box and combobox: the hidden select behind them is the question (picked typed
      // into the search box, select2 empties it, and the answer read back as "").
      if (insideSelect2Face(control) || control.closest?.('[data-select-menu]')) continue;
      // A list's own search box in its pop-up panel (HiBob's Angular currency list, 2026-12-04): taken for a
      // question, it stopped counting as the list's search box, and "EUR" was never typed there.
      if (tag === 'INPUT' && control.closest('.cdk-overlay-pane, .select2-dropdown, .chosen-drop')
        && !control.closest('[role="dialog"], [role="alertdialog"], mat-dialog-container, .mat-mdc-dialog-container')) continue;
      // A rich-text editor (Froala, Quill, ProseMirror, Trix): an editable box, often over a hidden
      // textarea the page sends; answered as a text box (a cover letter, a message).
      if (isEditorHost(control)) {
        const partner = editorPartner(control);
        const label = (partner && labelFor(partner)) || labelFor(control) || blockQuestion(control).text;
        fields.push({
          id: fieldId(control),
          label,
          kind: 'textarea',
          richEditor: true,
          required: isRequired(control, label) || Boolean(partner && isRequired(partner, label)),
          hidden: !isShown(control),
          disabled: control.getAttribute('aria-disabled') === 'true',
          ...(partner?.maxLength > 0 ? { maxLength: partner.maxLength } : {}),
          ...(textOf(control) ? { filled: true } : {}),
        });
        continue;
      }
      // The hidden textarea behind such an editor is the editor's, not a question of its own.
      if (tag === 'TEXTAREA' && !isShown(control) && editorOf(control)) continue;
      // The page's own controls are not questions: its language switcher, or a dropdown in its
      // header, navigation, or footer outside any form.
      if (tag === 'SELECT' && (languageSwitcher(control)
        || (!insideForm(control) && control.closest('header, nav, footer, [role="banner"], [role="navigation"], [role="contentinfo"]')))) continue;
      // Pressable choice buttons (Ashby's Yes / No) are one question, answered like a radio group;
      // the tick box the page keeps hidden beside them is not a question of its own.
      if (isPressGroup(control)) {
        const label = blockQuestion(control).text;
        mark(control, RADIO_GROUP_ATTRIBUTE, 'press');
        fields.push({
          id: fieldId(control),
          label,
          kind: 'radio',
          required: isRequired(control, label) || headingRequired(control),
          options: pressButtons(control).map(itemText),
          hidden: !isShown(control),
          disabled: pressButtons(control).every((button) => button.disabled),
        });
        continue;
      }
      if (tag === 'INPUT' && control.closest(`[${RADIO_GROUP_ATTRIBUTE}="press"]`)) continue;
      // Tick boxes that are one choice (Revolut People's "RadioButtons-…"): the group is the question.
      const tickGroup = tag === 'INPUT' && control.type === 'checkbox' ? control.closest(TICK_CHOICE_GROUP) : null;
      if (tickGroup) {
        if (tickGroupsRead.has(tickGroup)) continue;
        tickGroupsRead.add(tickGroup);
        const items = groupItems(tickGroup);
        // The question is the text just before the group (its options are inside it), or before one of
        // its boxes a few levels up ("Interview transcripts" sits above the group's wrapper).
        let label = '';
        for (let node = tickGroup, up = 0; !label && node && up < 4; node = node.parentElement, up += 1) {
          const before = node.previousElementSibling;
          const text = cleanText(before?.innerText || before?.textContent || '');
          if (text && text.length < 300) label = text;
        }
        if (!label) label = blockQuestion(tickGroup.parentElement || tickGroup).text || labelFor(tickGroup);
        mark(tickGroup, RADIO_GROUP_ATTRIBUTE, '1');
        fields.push({
          id: fieldId(tickGroup),
          label,
          kind: 'radio',
          required: tickGroup.hasAttribute('required') || isRequired(tickGroup, label),
          options: items.map(itemText).filter(Boolean),
          hidden: !items.some((item) => isShown(item)),
          disabled: false,
        });
        continue;
      }
      // A list drawn as a plain box with no input until opened (SoftServe's "Where did you hear about
      // us?": <div class="select"> in a "select-wrapper", named by the label above it): opened to pick from.
      if (tag === 'DIV' && /(^|\s)select(\s|$)/.test(String(control.className || '')) && /select-wrapper/.test(String(control.parentElement?.className || ''))
        && !control.querySelector('input, select, textarea') && isShown(control)) {
        const field = control.parentElement.parentElement;
        const label = cleanText(field?.querySelector(':scope > label')?.textContent || '') || blockQuestion(control).text;
        if (label) {
          mark(control, MENU_ATTRIBUTE, 'lazy');
          fields.push({
            id: fieldId(control),
            label,
            kind: 'menu',
            lazy: true,
            required: /\*\s*$/.test(label) || isRequired(control, label),
            options: [],
            hidden: false,
            disabled: false,
          });
          continue;
        }
      }
      // Revolut People's multi-select (no input: a box named by aria-label): a list opened to pick from.
      if (control.matches?.(MULTI_SELECT)) {
        // Named by aria-label, else by its test id when that is words ("Preferred work locations").
        const testId = control.getAttribute('data-testid') || '';
        const label = cleanText(control.getAttribute('aria-label')) || (/^[A-Za-z][A-Za-z ]+$/.test(testId) ? cleanText(testId) : '') || blockQuestion(control).text;
        mark(control, MENU_ATTRIBUTE, 'lazy');
        fields.push({
          id: fieldId(control),
          label,
          kind: 'menu',
          lazy: true,
          multiple: true,
          required: control.hasAttribute('required') || isRequired(control, label),
          options: [],
          hidden: !isShown(control),
          disabled: control.getAttribute('aria-disabled') === 'true',
        });
        continue;
      }
      // Menus count only inside the form (a "Share page" menu is not a question). Workday's form has
      // no <form>: each question sits in its own "formField-…" box (Country, Phone Device Type, Degree).
      // (And anywhere in the application that is no page tool, 2026-11-29: see menuQuestion.)
      // (A dropdown button read while its list is open, 2026-12-06: its question by menuLabel as when closed,
      // never its aria-label, Workday's " Select One Required" beside the legend "Work Eligibility".)
      if (isMenuButton(control) && !control.closest(DATE_WRAPPER) && menuChoices(control) && menuMayAsk(control)
        && menuQuestion(control, control.tagName === 'BUTTON' ? menuLabel(control) || labelFor(control) : labelFor(control))) {
        const label = control.tagName === 'BUTTON' ? menuLabel(control) || labelFor(control) : labelFor(control);
        mark(control, MENU_ATTRIBUTE, '1');
        fields.push({
          id: fieldId(control),
          label,
          kind: 'menu',
          required: isRequired(control, label),
          options: menuChoices(control).map(itemText).filter(answerable),
          ...(isMultiple(control, label) ? { multiple: true } : {}),
          hidden: !isShown(control),
          disabled: control.disabled,
        });
        continue;
      }
      // A salary's own currency menu beside its amount box (HiBob's <b-currency-value-select>): a
      // question of its own, "Salary expectations currency" (2026-11-27).
      if (isMenuButton(control) && /^(menu|listbox|true)$/i.test(control.getAttribute('aria-haspopup') || '')
        && control.closest('b-currency-value-select, [class*="currency" i], [data-testid*="currency" i]')) {
        const question = labelFor(control.closest('b-currency-value-select, [class*="currency" i], [data-testid*="currency" i]').querySelector('input')) || blockQuestion(control).text || 'Salary';
        const label = `${question} currency`;
        mark(control, MENU_ATTRIBUTE, 'lazy');
        fields.push({ id: fieldId(control), label, kind: 'menu', lazy: true, required: isRequired(control, label), options: [], hidden: !isShown(control), disabled: control.disabled });
        continue;
      }
      // A menu whose choices exist only while it is open (Radix DropdownMenu): read by opening it.
      // A menu button beside an input (a phone number's country flag) belongs to that input.
      // (2026-11-29: anywhere in the application, not only in a form or Workday's question box (see
      // menuQuestion); a Radix trigger that says no aria-haspopup too; never dropped for the hidden helper
      // boxes a list library keeps beside its button (typedBoxBeside), nor for a question that only
      // mentions a résumé: the button's own words decide. A box holding its own typed input is that
      // input's (the input is the question).)
      if ((isMenuButton(control) || radixTrigger(control)) && !control.closest(DATE_WRAPPER)
        && !/calendar|date ?picker/i.test(control.getAttribute('aria-label') || '')
        && (/^(menu|listbox|true)$/i.test(control.getAttribute('aria-haspopup') || '') || radixTrigger(control) || placeholderButton(control)) && !listboxChoices(control)
        && menuMayAsk(control) && !typedBoxBeside(control)
        && !deepQuery(control, 'input:not([type="hidden"]), textarea').some((box) => isShown(box) || isTypedList(box))
        // "Import resume from…" and autofill pickers are not questions.
        && !MENU_ACTION.test(textOf(control)) && !MENU_ACTION.test(cleanText(control.getAttribute('aria-label'))) && !MENU_ACTION_SHOWN.test(textOf(control))) {
        const label = menuLabel(control);
        if (menuQuestion(control, label)) {
          mark(control, MENU_ATTRIBUTE, 'lazy');
          fields.push({
            id: fieldId(control),
            label,
            kind: 'menu',
            lazy: true,
            required: isRequired(control, label) || ariaSaysRequired(control) || helperRequired(control),
            ...(isMultiple(control, label) ? { multiple: true } : {}),
            // (The résumé's own attachment menu, Jobvite's "Add Resume*" → [Select ▾]: QTS's résumé import fills it,
            // never the AI or a pick, 2026-12-08.)
            ...(resumeMenuButton(control) ? { resumeMenu: true } : {}),
            options: [],
            hidden: !isShown(control),
            disabled: control.disabled,
          });
          continue;
        }
      }
      if (tag !== 'INPUT' && listboxChoices(control)) {
        const label = menuLabel(control);
        mark(control, MENU_ATTRIBUTE, 'listbox');
        fields.push({
          id: fieldId(control),
          label,
          kind: 'menu',
          required: isRequired(control, label),
          options: listboxChoices(control),
          ...(isMultiple(control, label) ? { multiple: true } : {}),
          hidden: !isShown(control),
          disabled: control.disabled,
        });
        continue;
      }
      // A styled tick box (role="checkbox" on a button) is one yes/no box.
      // (So is a switch, 2026-11-29: Radix's <button role="switch"> was no field, only its hidden box.)
      if (tag !== 'INPUT' && ['checkbox', 'switch'].includes(control.getAttribute('role'))) {
        // One choice of a "select all that apply" group whose real tick box sits inside it (2026-12-05, Workable:
        // <div role="checkbox"> around <input type="checkbox">, five in a role="group"): the group, read from
        // those boxes, is the question; each choice is not a yes/no question of its own as well.
        if (control.querySelector('input[type="checkbox"]')
          && (control.closest('[role="group"], fieldset')?.querySelectorAll('[role="checkbox"]').length || 0) >= 2) continue;
        // Its own words sit next to it ("I agree to the terms"); a far-off heading would be another question.
        const label = cleanText(control.getAttribute('aria-label')) || questionAround(control) || labelFor(control);
        fields.push({
          id: fieldId(control),
          label,
          kind: 'checkbox',
          required: isRequired(control, label),
          hidden: !isShown(control),
          disabled: control.disabled || control.getAttribute('aria-disabled') === 'true',
        });
        continue;
      }
      // A styled radio group (role="radiogroup" around role="radio" buttons) is one question.
      // (Also when the page keeps hidden radios beside the buttons for its form, 2026-11-29: Radix and
      // shadcn put an aria-hidden <input type="radio"> next to each <button role="radio"> inside a form;
      // the group was read only through those hidden radios, so it was never filled or listed.)
      const bubbleRadios = (group) => {
        const natives = [...group.querySelectorAll('input[type="radio"]')];
        return natives.length > 0 && natives.every((input) => input.getAttribute('aria-hidden') === 'true' && !input.closest('[role="radio"]'));
      };
      if (control.getAttribute('role') === 'radiogroup' && (!control.querySelector('input[type="radio"]') || bubbleRadios(control))) {
        const items = [...control.querySelectorAll('[role="radio"]')];
        if (items.length >= 2) {
          // (Its declared name first, every id of its aria-labelledby, 2026-11-29: a two-id name found
          // nothing and the first option's neighbour, "No", became the question.)
          const label = cleanText(control.getAttribute('aria-label')) || declaredGroupName(control).text || labelForGroup(items[0]) || labelFor(control);
          mark(control, RADIO_GROUP_ATTRIBUTE, '1');
          ariaGroups.add(control);
          fields.push({
            id: fieldId(control),
            label,
            kind: 'radio',
            required: control.getAttribute('aria-required') === 'true' || isRequired(control, label),
            options: items.map(itemText).filter(Boolean),
            hidden: !isShown(control),
            disabled: control.getAttribute('aria-disabled') === 'true',
          });
        }
        continue;
      }
      // The hidden radios of a group read above are that group's, not a second question.
      if (tag === 'INPUT' && type === 'radio' && ariaGroups.size && ariaGroups.has(control.closest('[role="radiogroup"]'))) continue;
      // Choices marked role="radio" with no role="radiogroup" around them (2026-11-29: a role="group", a
      // fieldset or a plain box holds them, "Work arrangement: Remote / Hybrid / On-site"): one question,
      // answered like a styled radio group, held by the nearest box with two or more of them.
      if (tag !== 'INPUT' && control.getAttribute('role') === 'radio' && !control.closest('[role="radiogroup"]') && !closestAcross(control, PAGE_PARTS)) {
        let holder = null;
        for (let node = control.parentElement, depth = 0; node && depth < 4 && !holder; node = node.parentElement, depth += 1) {
          if (node.querySelectorAll('[role="radio"]').length >= 2) holder = node;
        }
        if (holder && !ariaGroups.has(holder) && !holder.closest(`[${RADIO_GROUP_ATTRIBUTE}="press"]`)) {
          const items = [...holder.querySelectorAll('[role="radio"]')];
          const label = declaredGroupName(holder).text || labelForGroup(control) || labelFor(holder);
          mark(holder, RADIO_GROUP_ATTRIBUTE, '1');
          ariaGroups.add(holder);
          fields.push({
            id: fieldId(holder),
            label,
            kind: 'radio',
            required: holder.getAttribute('aria-required') === 'true' || isRequired(holder, label) || isRequired(control, label),
            options: items.map(itemText).filter(Boolean),
            hidden: !items.some((item) => isShown(item)),
            disabled: items.every((item) => item.getAttribute('aria-disabled') === 'true'),
          });
        }
        continue;
      }
      // Selectize keeps the real choices in the hidden select it replaced (Traffit's lists).
      const selectize = tag === 'INPUT' && control.closest('.selectize-control');
      if (selectize) {
        // The replaced select keeps the input's id without "-selectized", usually just before the control.
        const byId = control.id && control.getRootNode().getElementById?.(control.id.replace(/-selectized$/, ''));
        const original = byId?.tagName === 'SELECT' ? byId
          : selectize.previousElementSibling?.tagName === 'SELECT' ? selectize.previousElementSibling : null;
        const options = original ? realOptions(original) : [];
        // Selectize may move the choices out of that select; then they are read by opening the list.
        // The visible input's own label; the hidden select's would be its fieldset's section heading.
        const label = labelFor(control) || blockQuestion(selectize).text;
        mark(control, MENU_ATTRIBUTE, options.length ? 'listbox' : 'lazy');
        fields.push({
          id: fieldId(control),
          label,
          kind: 'menu',
          // Typing opens and filters a Selectize list; a click does not reopen a focused one.
          searchable: true,
          ...(options.length ? {} : { lazy: true }),
          required: Boolean(original?.required) || isRequired(control, label),
          ...(original?.multiple ? { multiple: true } : {}),
          options,
          hidden: !isShown(control),
          disabled: control.disabled,
        });
        continue;
      }
      // A date typed in parts (Workday's Month and Year boxes, 2026-11-26): ONE question, read at its
      // first part and named by the date's own label ("From", "To"); the other parts are its own.
      if (datePartOf(control)) {
        const parts = datePartsAround(control);
        if (parts?.length) {
          if (parts[0] !== control) continue;
          const label = dateQuestion(parts);
          // Shown when a person sees it: its boxes, else the digits drawn beside them (Workday may make
          // the boxes themselves see-through and mark the digits aria-hidden), else the date's box.
          const seen = (node) => Boolean(node?.isConnected) && (typeof node.checkVisibility === 'function'
            ? node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : node.getClientRects().length > 0);
          const face = (part) => datePartFace(part);
          fields.push({
            id: fieldId(control),
            label,
            kind: 'text',
            dateParts: parts.map(datePartOf),
            placeholder: dateFormatOf(parts),
            required: parts.some((part) => isRequired(part, label)),
            hidden: !parts.some((part) => isShown(part) || seen(face(part)) || seen(part.closest(DATE_WRAPPER))),
            disabled: parts.every((part) => part.disabled || part.getAttribute('aria-disabled') === 'true'),
            ...(dateText(control) ? { filled: true } : {}),
          });
          continue;
        }
      }
      // A typed list: role="combobox" (also on type="search" boxes), or a box that says it suggests
      // from a list (aria-autocomplete, aria-haspopup="listbox") without that role.
      const isCombobox = isTypedList(control);
      // A search box inside the form is a question too (2026-11-29: "Which university did you attend?"
      // typed into a type="search" box was never read). The site's own search stays out: one outside any
      // form, in role="search", <search>, the header, navigation or footer, or a list's own filter box.
      const siteSearch = type === 'search' && (!insideForm(control) || Boolean(closestAcross(control, PAGE_PARTS))
        || Boolean(control.closest('[role="listbox"], [class*="dropdown" i], [class*="popover" i], [class*="popup" i], [class*="select2" i], [class*="chosen" i], .bs-searchbox')));
      if (tag === 'INPUT' && (['hidden', 'submit', 'button', 'image', 'reset', 'password'].includes(type) || siteSearch) && !isCombobox) continue;
      if (!['INPUT', 'TEXTAREA', 'SELECT'].includes(tag) && !isCombobox) continue;
      // Workday's Skills box (2026-12-06, the Manager: "do not fill skills section, skip it"): never a question,
      // so nothing is typed, removed or asked of the AI there; its chips stay as they are.
      if (workdaySkillsBox(control)) continue;
      // No text names this box for sure: its name attribute is only a hint ("first_name"), and the
      // question is marked unresolved, so it is never answered as if it were another question.
      // A dropdown with no label of its own whose choices are dialing codes is a phone's country code.
      // So is one labelled only "Country" beside a phone box when its choices are dialing codes
      // ("RO +40"), and a box labelled only "Number" in a phone question is the phone number.
      let ownLabelText = labelFor(control);
      // A label that is only a prompt ("Your answer" under each of Deel's questions, 2026-12-04: five questions
      // all named "Your answer", and the AI wrote the same essay into Location and LinkedIn): the question above.
      if (/^\s*(your )?(answer|response|reply)( here)?\s*\*?\s*$|^\s*(type|write|enter) (here|your (answer|response|text))\s*\.{0,3}\s*$|^\s*enter text\s*$/i.test(ownLabelText || '')) {
        let above = '';
        for (let node = control.parentElement, depth = 0; node && depth < 5 && !above; node = node.parentElement, depth += 1) {
          const before = node.previousElementSibling;
          const words = before && !before.querySelector('input, textarea, select') ? cleanText(before.textContent || '') : '';
          if (words && words.length <= 300 && cleanText(words) !== cleanText(ownLabelText)) above = words;
        }
        if (above) ownLabelText = above;
      }
      // A lone tick box labelled only "Confirm" / "I agree" / "Yes" under a fieldset heading (Greenhouse
      // talent-pool consent): the heading is its question.
      if (type === 'checkbox' && /^\s*(i )?(confirm|agree|accept|consent|yes|ok)\s*\*?\s*$/i.test(ownLabelText || '')) {
        const legend = control.closest('fieldset')?.querySelector(':scope > legend');
        const heading = legend && textOf(legend).trim();
        if (heading && heading.length > 10) ownLabelText = heading;
      }
      const dialList = tag === 'SELECT' && dialCodeList(realOptions(control));
      const named = ((ownLabelText && BARE_CODE_LABEL.test(ownLabelText) || dialList && /^\s*country\s*\*?\s*$/i.test(ownLabelText || '')) && besidePhone(control)
        ? 'Phone country code'
        : ownLabelText && /^\s*(number|no\.?)\s*\*?\s*$/i.test(ownLabelText) && tag === 'INPUT'
          && (type === 'tel' || /phone|mobile|telefon/i.test(blockQuestion(control).text || '')) ? 'Phone number' : ownLabelText)
        || (dialList ? 'Phone country code' : '');
      const labelUnresolved = !named && type !== 'radio' && type !== 'checkbox' && type !== 'file';
      const label = named || (labelUnresolved ? cleanText(String(control.name || control.id || '').replace(/[_\-[\].]+/g, ' ')) : '');
      // A styled radio or tick box hides its input and shows its label instead.
      const ownLabel = (type === 'radio' || type === 'checkbox')
        ? control.closest('label') || (control.id && control.getRootNode().querySelector?.(`label[for="${CSS.escape(control.id)}"]`))
        : null;
      const shown = type === 'file' ? isShown(control.closest('div, label, section') || control) || uploadAreaShown(control)
        : (isShown(control) && !botTrap(control, tag, type)) || Boolean(ownLabel && isShown(ownLabel)) || Boolean(tag === 'SELECT' && selectWidget(control))
          // A see-through radio laid over its drawn label, the label hidden only from screen readers (Eightfold's
          // "Are you legally authorized…", Twilio 2026-12-08: read as hidden, "QTS couldn't read this question").
          || Boolean(ownLabel && ownLabel.closest('[aria-hidden="true"]') && !control.closest('[aria-hidden="true"]')
            && control.checkVisibility?.({ checkOpacity: false, checkVisibilityCSS: true }) && control.getBoundingClientRect().height >= 8
            && ownLabel.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }))
          // A slider drawn by the page over an invisible range input (Teamtailor): shown with its holder.
          || Boolean(type === 'range' && control.parentElement && isShown(control.parentElement))
          // A list component's 0-wide search input (Angular ng-select): shown with its component.
          || Boolean(control.getAttribute('role') === 'combobox' && control.closest('ng-select, .ng-select') && isShown(control.closest('ng-select, .ng-select')));
      // A component's own inner file box (Loxo's <better-file-input>): the upload the form sends is the
      // named input the component holds in the page itself, so the inner one is not a second upload.
      if (type === 'file' && control.getRootNode?.()?.host?.querySelector?.('input[type="file"]')) continue;
      // A slider's own "edit number" box (Teamtailor) is the same question as the slider: read once.
      if (type === 'number' && !labelFor(control) && control.closest('[data-controller*="range"]')?.querySelector('input[type="range"]')) continue;
      // (Radios without a name too, 2026-11-29: each was a "text" question named by its option and read
      // as answered, its value being "on"; now one question per holder, see namelessRadios.)
      const nameless = type === 'checkbox' ? namelessGroup(control) : type === 'radio' && !control.name ? namelessRadios(control) : null;
      if ((type === 'radio' || type === 'checkbox') && (control.name || nameless)) {
        // (Per form: the same name in two forms is two questions, 2026-12-08.)
        const key = nameless ? `${type}:nameless:${groupKeyOf(nameless)}` : `${type}:${control.name}${control.form ? `@${formNumber(control.form)}` : ''}`;
        const option = choiceText(control);
        if (!groups.has(key)) {
          const field = {
            id: fieldId(control),
            label: '',
            kind: type === 'radio' ? 'radio' : 'checkbox-group',
            required: control.required || control.getAttribute('aria-required') === 'true',
            options: [],
            hidden: !shown,
            disabled: control.disabled,
          };
          groups.set(key, field);
          firstControls.set(field.id, control);
          fields.push(field);
        }
        const field = groups.get(key);
        field.options.push(option);
        field.hidden = field.hidden && !shown;
        continue;
      }
      // A text box that only shows an upload's file name (SoftServe's "Attach Resume/CV" beside its
      // file input) is the upload's, not a question of its own.
      // (Only a box nobody types into, or one showing a file's name, 2026-11-29: "Full name as it appears
      // on your CV *" and "Resume headline" in a section with the upload were dropped.)
      if (tag === 'INPUT' && type !== 'file' && /attach|upload|r[eé]sum[eé]|\bcv\b/i.test(label)
        && (control.readOnly || control.disabled || SHOWN_FILE_NAME.test(String(control.value || ''))
          // (A box beside the file input in the upload's own wrapper, SoftServe's twin id="resume", 2026-12-05.)
          || Boolean(control.parentElement?.querySelector(':scope > input[type="file"]')))
        && deepQuery(blockQuestion(control).block || control.parentElement || document.body, 'input[type="file"]').length) continue;
      // A styled upload's input has no useful label of its own ("Attach"); its question names it.
      const blockLabel = type === 'file' ? blockQuestion(control).text : '';
      const fieldLabel = type === 'file'
        ? (uploadQuestion(control)
          || (/resume|résumé|\bcv\b|cover|letter|file|attach|upload|document|portfolio/i.test(blockLabel)
            ? blockLabel
            // The text around it is another question's (Loxo: a consent sentence), but its own name says
            // which document it takes ("resume_uploaded_file[]").
            : /cover[_\s-]?letter/i.test(`${control.name} ${control.id}`) ? 'Cover letter'
              // (Also "…CandidatesCvUpload…", an ASP.NET name, elevato.net, 2026-12-01.)
              : /resume|\bcv\b|[_-]cv[_-]?|cv_?upload/i.test(`${control.name} ${control.id}`) || /[a-z]Cv[A-Z_]/.test(`${control.name} ${control.id}`) ? 'Resume'
                : cleanText(`${questionAround(control)} ${control.id || control.name || ''}`)))
        : label;
      // A read-only box of an Alpine list whose menu sits beside it (PeopleForce's selectComponentController:
      // [data-select-menu] with [data-value][data-text] items, 2026-12-04): a list with those choices, not a
      // text box QTS cannot type into.
      const alpineMenu = tag === 'INPUT' && control.readOnly ? control.closest('[x-data]')?.querySelector('[data-select-menu]') : null;
      const alpineChoices = alpineMenu ? [...alpineMenu.querySelectorAll('[data-value][data-text]')].map((node) => cleanText(node.getAttribute('data-text'))).filter(Boolean) : [];
      if (alpineChoices.length) {
        // Named only by the choice it shows (its title, "PLN - Polish Złoty", PeopleForce's currency beside "Desired base
        // compensation", 2026-12-05): the block's own label names it; a currency list is that question's currency.
        let alpineLabel = fieldLabel;
        if (!alpineLabel || sameWords(alpineLabel, control.value) || alpineChoices.some((choice) => sameWords(choice, alpineLabel))) {
          let own = '';
          for (let node = control.closest('[x-data]')?.parentElement, depth = 0; node && depth < 4 && !own; node = node.parentElement, depth += 1) {
            own = cleanText(textOf(node.querySelector(':scope > label')));
          }
          const named = control.closest('[data-cy]')?.getAttribute('data-cy') || '';
          const currency = /currency/i.test(named) || alpineChoices.filter((choice) => /^[A-Z]{3}\b/.test(choice)).length >= alpineChoices.length * 0.8;
          alpineLabel = currency ? `${own || 'Salary'} currency` : (own || cleanText(named.replace(/[_-]+/g, ' ').replace(/\b(select|career|application|form)\b/gi, ' ')) || alpineLabel);
        }
        fields.push({
          id: fieldId(control), label: alpineLabel, kind: 'menu', options: alpineChoices,
          required: isRequired(control, fieldLabel), hidden: !shown, disabled: control.disabled,
        });
        continue;
      }
      const field = {
        id: fieldId(control),
        label: fieldLabel,
        kind: tag === 'TEXTAREA' ? 'textarea'
          : tag === 'SELECT' ? 'select'
            : isCombobox ? 'combobox'
              // A box marked as a number spinner (HiBob's salary amount, type="tel"): a number box.
              : control.getAttribute('role') === 'spinbutton' && tag === 'INPUT' ? 'number'
                : fileChooserBox(control) ? 'file'
                  : ['email', 'tel', 'url', 'number', 'date', 'file', 'checkbox', 'range'].includes(type) ? type : 'text',
        // An upload's name drops its "*", so its required mark is read from its label texts as written.
        required: isRequired(control, fieldLabel) || (type === 'file' && isRequired(control, uploadLabelsAsWritten(control, blockLabel))),
        hidden: !shown,
        // Read-only only stops Apply when it is not a picker: a date picker or a list box takes its
        // value through a popup, so it is still a question; a locked prefilled box is left alone.
        disabled: control.disabled || (control.readOnly && !readOnlyPicker(control) && !fileChooserBox(control)),
        ...(control.readOnly && readOnlyPicker(control) ? { readOnlyPicker: true } : {}),
        ...(fileChooserBox(control) ? { chooserBox: true } : {}),
        // The browser's own month, week and time boxes take one exact format.
        ...(['month', 'week', 'time', 'datetime-local'].includes(type) ? { nativeType: type } : {}),
        // A text box that searches a list (a city box with map suggestions): its answer is chosen from
        // the list, so a city is searched with its country ("Cluj-Napoca, Romania", 2026-11-29).
        ...(tag === 'INPUT' && !isCombobox && suggestsFromList(control) ? { suggest: true } : {}),
        // Workday's prompt box (2026-12-07): its list may open on groups ("Job Boards") holding the choices.
        ...(tag === 'INPUT' && control.getAttribute('data-uxi-widget-type') === 'selectinput' && !workdaySkillsBox(control) ? { workdayPrompt: true } : {}),
        ...(labelUnresolved ? { labelUnresolved: true } : {}),
        // Named only by its placeholder ("Your city"): usable, but the question text is less sure.
        ...(named && type !== 'file' && cleanText(control.placeholder) === named ? { labelConfidence: 'low' } : {}),
        ...(tag === 'SELECT' && control.multiple ? { multiple: true } : {}),
        ...(control.maxLength > 0 ? { maxLength: control.maxLength } : (counterLimit(control) ? { maxLength: counterLimit(control) } : {})),
        // What an upload takes ("image/*" for a photo), so Apply never puts a document there.
        ...(type === 'file' && control.accept ? { accept: String(control.accept).slice(0, 200) } : {}),
        ...(type === 'file' && autofillSection(control) ? { autofill: true } : {}),
        // The section's heading tells an upload named only "Upload file" which document it takes.
        ...(type === 'file' && headingAbove(control) ? { section: headingAbove(control) } : {}),
        // Date fields typed as text show their format here (DD/MM/YYYY).
        ...(control.placeholder ? { placeholder: String(control.placeholder).slice(0, 40) } : {}),
        // The question's help text ("Gross annual, in EUR"), so the AI answers in the form it asks for.
        ...(helpText(control) ? { note: helpText(control) } : {}),
        // "Select all that apply": a list that takes several choices.
        ...(isCombobox && isMultiple(control, fieldLabel) ? { multiple: true } : {}),
        // Workday's "Type to Add Skills": one chip per skill (2026-12-06: the AI's whole list was searched as one
        // text and an unrelated skill picked).
        ...(tag === 'INPUT' && !isCombobox && workdaySkillsBox(control) ? { multiple: true } : {}),
        // Text already in the box (a site may remember the previous applicant).
        // A phone box holding only the dialling code its country picker put there ("+49") is empty.
        ...(['TEXTAREA', 'INPUT'].includes(tag) && !['file', 'checkbox', 'radio', 'range'].includes(type) && control.value && !onlyDialCode(control, fieldLabel) ? { filled: true } : {}),
      };
      if (type === 'number' || type === 'range') {
        const unit = unitOf(control, fieldLabel);
        if (unit) field.unit = unit;
        if (control.min !== '' && Number.isFinite(Number(control.min))) field.min = Number(control.min);
        if (control.max !== '' && Number.isFinite(Number(control.max))) field.max = Number(control.max);
      }
      if (tag === 'SELECT') {
        field.options = realOptions(control);
      }
      // Choices already in the page are read without opening anything: a typed list's own list (even
      // closed), or the suggestions a <datalist> offers a text box (only some of what it takes).
      if (isCombobox || control.list) {
        const read = domChoices(control);
        if (read.options.length) {
          field.options = read.options;
          if (!isCombobox || read.partial) field.optionsPartial = true;
        }
      }
      fields.push(field);
    }
    for (const zone of dropZones()) {
      mark(zone.element, DROP_ATTRIBUTE, '1');
      fields.push({
        id: fieldId(zone.element),
        label: zone.question,
        kind: 'file',
        drop: true,
        required: isRequired(zone.element, zone.question),
        hidden: false,
        disabled: false,
        ...(autofillSection(zone.element) ? { autofill: true } : {}),
        ...(headingAbove(zone.element) ? { section: headingAbove(zone.element) } : {}),
      });
    }
    // An "Add file" button that makes its file box only when clicked (HiBob: "Resume* / Upload your
    // resume / [+ Add file]", no file box on the page): an upload of its own (2026-11-27). The extension
    // hands the file to the box the page makes (background, uploadByButton).
    for (const button of allElements().filter((element) => element.matches?.('button, [role="button"]') && isShown(element)
      && /^\+?\s*(add|upload|attach|choose|select) (a )?(file|document|resume|résumé|cv)s?$/i.test(textOf(element).trim()))) {
      let block = button.parentElement;
      for (let depth = 0; block && depth < 4 && !/[a-z]{3}/i.test(cleanText(block.innerText || '').replace(textOf(button), '')); depth += 1) block = block.parentElement;
      if (!block || deepQuery(block, 'input[type="file"]').length || fields.some((field) => field.kind === 'file' && findField(field.id) && block.contains(findField(field.id)))) continue;
      // A file box right beside the block is this button's own (Workday: "Drop files here or [Select files]"
      // with its file box next to the drop area, 2026-12-06: one upload listed twice, "Required" on the second).
      let around = block.parentElement;
      for (let depth = 0; around && depth < 2 && !around.querySelector('input[type="file"]'); depth += 1) around = around.parentElement;
      if (around && around.querySelectorAll('input[type="file"]').length === 1) continue;
      const lines = String(block.innerText || '').split(/\n+/).map((line) => cleanText(line)).filter((line) => line && line !== textOf(button).trim());
      const question = lines[0] || 'Attachment';
      fields.push({
        id: fieldId(button), label: question.replace(/\s*\*\s*$/, ''), kind: 'file', buttonUpload: true,
        required: /\*/.test(question) || isRequired(button, question), hidden: false, disabled: false,
      });
    }
    for (const field of fields) {
      const control = firstControls.get(field.id);
      if (!control) continue;
      const question = questionAround(control, field.options);
      // A single checkbox is one yes/no box, named by its own text when it has words, else by its block.
      if (field.kind === 'checkbox-group' && field.options.length === 1) {
        const own = field.options[0];
        field.kind = 'checkbox';
        // Only "Confirm" / "I agree" / "Yes" (Greenhouse talent-pool consent): its question block names it.
        // (2026-12-05: also "Acknowledged", "I understand", "Agreed", "Confirmed", "I have read".)
        const bare = /^\s*(i )?(confirm(ed)?|agreed?|accept(ed)?|consent|yes|ok|acknowledged?|understood|understand|have read( (it|this|the above))?)\s*\*?\s*$/i.test(own || '');
        // (All the text above a bare "I agree", not its first paragraph only: Patrianna's second paragraph
        // says the box is about being contacted for future roles, 2026-11-27.)
        let above = '';
        if (bare) {
          for (let node = control.parentElement, depth = 0; node && depth < 5 && !above; node = node.parentElement, depth += 1) {
            const text = cleanText(String(node.innerText || '').replace(own, ' '));
            if (text.length > 20 && deepQuery(node, 'input:not([type="hidden"]), textarea, select').length === 1) above = text;
          }
        }
        field.label = own && /[a-z]{3}/i.test(own) && !(bare && (above || question) && (above || question).length > 10) ? own : (above || question).slice(0, 900);
        // A short box label under its own heading (2026-12-05, Greenhouse: legend "Recorded Future – Candidate
        // Privacy Notice EMEA *", box "Acknowledged"): the heading says what the box is about, so both are the question.
        const legend = ownLegendText(control);
        if (legend && own && own.length <= 60 && !sameWords(legend, own) && !wordsOf(legend).includes(wordsOf(own))) {
          field.label = `${legend.replace(/\s*\*\s*$/, '')}: ${own}`;
        }
        delete field.options;
      } else {
        field.label = declaredGroupName(control).text || question || labelForGroup(control);
      }
      field.required = field.required || isRequired(control, field.label);
    }
    markOtherLinks(fields);
    // The same words asked more than once on the page (2026-11-29: two language rows "Language" /
    // "Level", a reference's "Phone"): from the second on, each question says which one it is
    // ("Language (2)"), so no record, list or check takes one for the other. The first keeps the page's
    // words; repeatOf keeps them for the second on.
    const repeats = new Map();
    for (const field of fields) {
      if (field.hidden || field.kind === 'file' || !hasWords(field.label)) continue;
      const key = `${field.kind}|${cleanText(field.label).toLowerCase()}`;
      const count = (repeats.get(key) || 0) + 1;
      repeats.set(key, count);
      if (count > 1) Object.assign(field, { repeatOf: field.label, label: `${field.label} (${count})` });
    }
    return fields;
  }

  // A site's own required or error message is not help text.
  // (Nor a chips box's count of what is in it, Workday's "1 item selected, Magento Go": sent as the skills
  // question's note, the AI gave back "Magento Go", 2026-12-06.)
  const NOT_HELP = /required|mandatory|invalid|error|must be|please (enter|fill|select)|cannot be (empty|blank)|^\s*\d+ items? selected\b/i;

  /** The help text a field points to (aria-describedby), without the site's error messages. */
  function helpText(control) {
    return fullHelpText(control).slice(0, 200);
  }

  function fullHelpText(control) {
    const root = control.getRootNode();
    const text = String(control.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean)
      .map((id) => textOf(root.getElementById?.(id) || document.getElementById(id)))
      .filter((entry) => entry && !NOT_HELP.test(entry))
      .join(' ');
    return text || inlineHelp(control);
  }

  /**
   * A hint written between a question's label and its box, not linked to the box (Ashby: "Gross annual
   * base salary range (before tax), please use local currency"): short text with no box in it.
   */
  function inlineHelp(control) {
    for (let node = control, depth = 0; node?.parentElement && depth < 4; node = node.parentElement, depth += 1) {
      const parent = node.parentElement;
      const label = [...parent.children].find((child) => child !== node && ['LABEL', 'LEGEND'].includes(child.tagName));
      if (!label) continue;
      const between = [];
      let after = false;
      for (const child of parent.children) {
        if (child === label) { after = true; continue; }
        if (child === node || child.contains(control)) break;
        if (after && !child.querySelector('input, select, textarea, button, [role="radio"], [role="checkbox"], [role="combobox"]')) between.push(textOf(child));
      }
      return between.filter((entry) => entry && entry.length <= 300 && !NOT_HELP.test(entry)).join(' ');
    }
    return '';
  }

  const MULTIPLE_TEXT = /select all that apply|all that apply|select (one or more|several|multiple|any)|choose (all|one or more|several|multiple)|multiple (choices|answers|selections?)|(select|choose|pick) up to \d/i;

  /** Whether a typed list takes several choices: marked so, or its question says so. */
  // (2026-12-05) Also a menu whose choices are tick items (Teamtailor's "Select one or more options":
  // role="menuitemcheckbox"), a list whose button or box says so in its own words, and Revolut People's
  // multi-select: each takes every choice that fits, never just one.
  function isMultiple(control, label) {
    if (control.getAttribute('aria-multiselectable') === 'true') return true;
    const listId = control.getAttribute('aria-controls') || control.getAttribute('aria-owns');
    const list = listId && control.getRootNode().getElementById?.(listId);
    if (list?.getAttribute('aria-multiselectable') === 'true') return true;
    if (list && list.querySelector('[role="menuitemcheckbox"]') && !list.querySelector('[role="menuitemradio"]')) return true;
    if (control.matches?.(MULTI_SELECT)) return true;
    const ownWords = `${control.getAttribute('aria-label') || ''} ${control.getAttribute('placeholder') || ''} ${['BUTTON', 'DIV'].includes(control.tagName) ? textOf(control).slice(0, 120) : ''}`;
    return MULTIPLE_TEXT.test(label || '') || MULTIPLE_TEXT.test(ownWords);
  }
  /** Whether a list's choice shows as chosen by its own marks (ticked in a list that takes several). */
  function choiceMarkedChosen(option) {
    const node = option?.closest?.('[role="option"], [role="menuitemcheckbox"], [role="menuitemradio"], [aria-checked], [aria-selected]') || option;
    return Boolean(node && (node.getAttribute('aria-checked') === 'true' || node.getAttribute('aria-selected') === 'true'));
  }

  function labelForGroup(control) {
    const legendText = ownLegendText(control);
    if (legendText) return legendText;
    const prefixed = prefixLabel(control);
    if (prefixed) return textOf(prefixed);
    const group = control.closest('[role="radiogroup"], [role="group"]');
    // (Every id it names, 2026-11-29: "a1 a2" was looked up as one id and found nothing.)
    if (group?.getAttribute('aria-labelledby')) {
      const root = group.getRootNode();
      const text = cleanText(group.getAttribute('aria-labelledby').split(/\s+/).filter(Boolean)
        .map((id) => root.getElementById?.(id)).filter((node) => node && !node.contains(control)).map(textOf).join(' '));
      if (text) return text;
    }
    if (group?.getAttribute('aria-label')) return cleanText(group.getAttribute('aria-label'));
    // The text before the group, never another option of it (2026-11-29: the first option's neighbour,
    // "No" or "Night", became the question).
    const CHOICE = '[role="radio"], [role="option"], [role="checkbox"], [role="switch"], input, select, textarea';
    for (let node = control.parentElement, depth = 0; node && depth < 6; node = node.parentElement, depth += 1) {
      const heading = [...node.children].find((child) => !child.contains(control) && textOf(child) && !child.matches(CHOICE) && !child.querySelector(CHOICE));
      if (heading) return textOf(heading).slice(0, 300);
    }
    return '';
  }

  function shownListboxes() {
    return allElements().filter((element) => element.getAttribute('role') === 'listbox' && isShown(element));
  }

  /**
   * The list a search box opened: the one it names (aria-controls), else one that appeared when it
   * opened. Never another field's list that happens to be open (a phone number's country list).
   */
  function listFor(input, before) {
    const listId = input.getAttribute('aria-controls') || input.getAttribute('aria-owns');
    const root = input.getRootNode();
    // React Select names its list after the input ("react-select-<input id>-listbox").
    const named = (listId && root.getElementById?.(listId)) || (input.id && root.getElementById?.(`react-select-${input.id}-listbox`));
    if (named) return named;
    return shownListboxes().find((list) => !before.includes(list)) || null;
  }

  // At most this many choices go to the AI; a list with more is marked partial, never complete.
  const MAX_CHOICES = 300;
  const sleep = pause;

  // (2026-12-20, faster dropdown reading) A list's choices are read as soon as they show, never after a
  // fixed wait: looked at every 50 ms, at most as long as the fixed wait was, so a slow site gets the same time.
  const LOOK_MS = 50;

  /** check()'s first truthy answer, looked for every LOOK_MS for at most ms; null when none came. */
  async function waitUntil(check, ms) {
    let found = check();
    for (let waited = 0; !found && waited < ms; waited += LOOK_MS) {
      await pause(LOOK_MS);
      found = check();
    }
    return found || null;
  }

  // Choices that kept their count this long are all there (a list drawn in parts, a row at a time, is read whole).
  const SETTLED_MS = 150;

  /**
   * Whether read() shows choices within ms, and their count has stayed the same for SETTLED_MS: true as
   * soon as it has (or, at ms, when some show); false when none showed in time.
   */
  async function choicesSettle(read, ms) {
    let count = (read() || []).length;
    let steady = 0;
    for (let waited = 0; waited < ms; waited += LOOK_MS) {
      await pause(LOOK_MS);
      const now = (read() || []).length;
      steady = now && now === count ? steady + LOOK_MS : 0;
      count = now;
      if (steady >= SETTLED_MS) return true;
    }
    return count > 0;
  }

  /**
   * A typed list's choices already in the page, read without opening it: a <datalist>, or the
   * options of the list it names (aria-controls), even while that list is closed. { options, partial }.
   */
  function domChoices(control) {
    let texts = [];
    if (control.list?.options?.length) {
      texts = [...new Set([...control.list.options].map((option) => cleanText(option.value || option.label || option.textContent)).filter(answerable))];
    } else {
      const listId = control.getAttribute('aria-controls') || control.getAttribute('aria-owns');
      const list = listId ? (control.getRootNode().getElementById?.(listId) || document.getElementById(listId)) : null;
      texts = list ? [...new Set(deepQuery(list, '[role="option"]').map(itemText).filter(answerable))] : [];
    }
    return { options: texts.slice(0, MAX_CHOICES), partial: texts.length > MAX_CHOICES };
  }

  /**
   * What a typed list holds before Apply looks at its choices: its value, and the words around it
   * (chips), so looking can be checked to have changed nothing.
   */
  function fieldState(input) {
    return { value: input.value, around: textAround(input) };
  }

  /** The words around a box (its chips, its question), without any list open beside it. */
  function textAround(input) {
    const { block } = blockQuestion(input.getRootNode()?.host || input);
    let text = textOf(block);
    for (const list of deepQuery(block, '[role="listbox"], [role="menu"]')) {
      const listText = textOf(list);
      if (listText) text = text.split(listText).join(' ');
    }
    return text.replace(/\s+/g, ' ').trim();
  }

  /**
   * After looking at a list's choices: a value it changed is put back; words that appeared around it
   * (a chip a tag box created) cannot be, and are reported. true when anything had changed.
   */
  function restoreAfterLooking(input, state) {
    let changed = false;
    if (input.value !== state.value) {
      setNativeValue(input, state.value);
      changed = true;
    }
    // A list left open beside the box is not a change; anything else around it (a new chip) is.
    if (textAround(input) !== state.around) changed = true;
    return changed;
  }

  /** The element that scrolls a list's choices: the list itself or a box around it. */
  function scrollerOf(list) {
    for (let node = list, depth = 0; node && depth < 4 && node !== document.body; node = node.parentElement, depth += 1) {
      const style = getComputedStyle(node);
      if (node.scrollHeight > node.clientHeight + 5 && /(auto|scroll)/.test(`${style.overflowY} ${style.overflow}`)) return node;
    }
    return null;
  }

  /**
   * A search list that shows nothing when opened: sample searches ("a", "e", ...) bring up its
   * choices, collected and never picked. Only typing events are sent (no "change", which a tag box
   * takes as a new tag); the box is emptied after and checked to be as it was.
   * { options, partial: true, changed }.
   */
  async function searchComboboxChoices(id, queries = ['a', 'e', 'i', 'o', 'u', '1']) {
    const input = findField(id);
    if (!input || input.tagName !== 'INPUT') return { options: [], partial: true, changed: false };
    const state = fieldState(input);
    const found = new Set();
    const typeQuietly = (text) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(input, text);
      else input.value = text;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    markShownChoices();
    input.focus();
    // Sample searches by default; a list QTS knows what to look for in (a phone's country) gets that.
    for (const query of queries) {
      typeQuietly(query);
      input.dispatchEvent(new KeyboardEvent('keyup', { key: query, bubbles: true, composed: true }));
      for (let waited = 0; waited < 1500; waited += 300) {
        await sleep(300);
        const texts = shownChoiceTexts(id);
        if (texts.length) {
          for (const text of texts) found.add(text);
          break;
        }
      }
      if (found.size > MAX_CHOICES) break;
    }
    typeQuietly(state.value);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
    input.blur();
    await sleep(100);
    const options = [...found].filter(answerable);
    return { options: options.slice(0, MAX_CHOICES), partial: true, changed: restoreAfterLooking(input, state) };
  }

  /** The choices sample searches bring up (only some of the list's). */
  async function searchComboboxOptions(id) {
    return (await searchComboboxChoices(id)).options;
  }

  /**
   * A typed list's choices, read by opening it, and closed again with nothing picked: opened with a
   * click (the arrow key, which can mark a choice a site then commits, only when a click opens
   * nothing); a list that loads more rows as it scrolls is scrolled to its end and back. The box is
   * checked to be as it was. { options, partial, changed }: partial when more rows may exist.
   */
  async function discoverComboboxChoices(id) {
    const input = findField(id);
    if (!input) return { options: [], partial: false, changed: false };
    const state = fieldState(input);
    const before = shownListboxes();
    const found = new Set();
    const collect = (list) => {
      for (const text of deepQuery(list, '[role="option"]').map(itemText).filter(answerable)) found.add(text);
    };
    // Each way of opening it is followed as soon as its list shows choices (2026-12-20: fixed waits of
    // 0.4 s, 0.3 s and 0.4 s), at most as long as before.
    const withChoices = () => {
      const shown = listFor(input, before);
      return shown && deepQuery(shown, '[role="option"]').length ? shown : null;
    };
    input.focus();
    input.click?.();
    let list = await waitUntil(withChoices, 400) || listFor(input, before);
    if (!list || !deepQuery(list, '[role="option"]').length) {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      list = await waitUntil(withChoices, 300) || listFor(input, before);
    }
    // React Select (Greenhouse's new job boards) opens only when its outer box is pressed, the way a
    // person's mouse does it: a press on the box around the text input.
    if (!list || !deepQuery(list, '[role="option"]').length) {
      const box = input.closest('[class*="control"], [class*="Control"]') || input.parentElement;
      if (box) {
        box.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, view: window }));
        list = await waitUntil(withChoices, 400) || listFor(input, before);
      }
    }
    // A list that opened empty, or says it is loading (aria-busy, "Loading…"), is waited for while it
    // loads: up to 1.5 seconds when it gives no sign, 3 seconds while it says it is loading.
    // (Looked at every 0.1 s, was 0.3 s, 2026-12-20.)
    const loading = (element) => element?.getAttribute('aria-busy') === 'true' || /^(loading|searching|please wait)\b/i.test(textOf(element));
    for (let waited = 0; list && (!deepQuery(list, '[role="option"]').length || loading(list)) && waited < (loading(list) ? 3000 : 1500); waited += 100) {
      await sleep(100);
      list = listFor(input, before) || list;
    }
    // Read once its choices stop growing (a list drawn in parts), within 0.3 s.
    if (list && deepQuery(list, '[role="option"]').length) await choicesSettle(() => deepQuery(listFor(input, before) || list, '[role="option"]'), 300);
    list = listFor(input, before) || list;
    collect(list);
    let partial = false;
    const scroller = list && scrollerOf(list);
    if (scroller) {
      for (let step = 0; step < 15; step += 1) {
        const size = found.size;
        scroller.scrollTop = scroller.scrollHeight;
        scroller.dispatchEvent(new Event('scroll'));
        // More rows read as soon as they come (was a fixed 0.3 s a step); none within 0.3 s: the list's end.
        await waitUntil(() => { collect(listFor(input, before) || list); return found.size > size; }, 300);
        collect(listFor(input, before) || list);
        if (found.size === size) break;
        // Still growing after the last step: more rows may exist.
        if (step === 14 || found.size > MAX_CHOICES) partial = true;
        if (found.size > MAX_CHOICES) break;
      }
      scroller.scrollTop = 0;
    }
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    input.blur();
    await sleep(100);
    const options = [...found];
    return { options: options.slice(0, MAX_CHOICES), partial: partial || options.length > MAX_CHOICES, changed: restoreAfterLooking(input, state) };
  }

  /** Comboboxes (React Select and similar) show their options only when opened; opening reads them. */
  async function readComboboxOptions(id) {
    return (await discoverComboboxChoices(id)).options;
  }

  /**
   * A dropdown's choices as the page holds them now, read without opening anything (a select, a
   * typed list's named list or datalist, a menu's list, a hidden select): null when they are not in
   * the page and only opening it would show them.
   */
  function currentChoices(id) {
    const element = findField(id);
    if (!element) return null;
    if (element.tagName === 'SELECT') return realOptions(element);
    if (isTypedList(element) || element.list) {
      const read = domChoices(element);
      return read.options.length ? read.options : null;
    }
    const menu = menuChoices(element);
    if (menu) return menu.map(itemText).filter(answerable);
    return listboxChoices(element);
  }

  /** A typed list's state by its id, before the service worker opens it with real clicks to look. */
  function fieldStateOf(id) {
    const input = findField(id);
    return input?.tagName === 'INPUT' ? fieldState(input) : null;
  }

  /** After a real-click look: the value put back if it changed; true when anything had changed. */
  function restoreFieldState(id, state) {
    const input = findField(id);
    return input && state ? restoreAfterLooking(input, state) : false;
  }

  /** A menu's choices, read by opening it and closing it again (they exist only while it is open). */
  /**
   * The choices of the list a dropdown points to (aria-controls), shown now; null when it names
   * none, so another dropdown's list left open is never read as this one's.
   */
  function controlledChoices(button) {
    const id = button.getAttribute('aria-controls');
    const list = id ? (button.getRootNode().getElementById?.(id) || document.getElementById(id)) : null;
    const items = list ? [...list.querySelectorAll(MENU_ITEMS)].filter((item) => isShown(item) && answerable(itemText(item))) : [];
    return items.length ? items : null;
  }

  async function readMenuOptions(id) {
    const button = findField(id);
    if (!button) return [];
    // Read as soon as THIS menu's choices show (2026-12-20: was a fixed 0.6 s, 1.2 s when the first press
    // did not open it), at most that long. Choices showing before the press never count as it opening.
    markShownChoices();
    const fresh = () => {
      const items = shownChoices().filter((element) => !element.hasAttribute(SEEN_ATTRIBUTE) && answerable(itemText(element)));
      return items.length ? items : null;
    };
    const own = () => controlledChoices(button) || panelChoices(button) || fresh();
    press(button);
    if (!(await choicesSettle(own, 600)) && button.hasAttribute('aria-expanded') && button.getAttribute('aria-expanded') !== 'true') {
      button.click();
      await choicesSettle(own, 600);
    }
    const options = (controlledChoices(button) || panelChoices(button) || shownChoices()).map(itemText).filter(answerable);
    for (const target of [document.activeElement, button]) {
      target?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
    }
    // Closed as soon as the menu says so (was a fixed 0.2 s); one that says nothing gets the 0.2 s.
    if (button.hasAttribute('aria-expanded')) await waitUntil(() => button.getAttribute('aria-expanded') !== 'true', 200);
    else await pause(200);
    // A dropdown that ignores Escape is closed with another click, so its list does not stay open.
    if (button.getAttribute('aria-expanded') === 'true') {
      button.click();
      await pause(200);
    }
    return [...new Set(options)].slice(0, 300);
  }

  function setNativeValue(element, value) {
    const prototype = element.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype
      : element.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
    if (setter) setter.call(element, value);
    else element.value = value;
    // A slider set on purpose (to its lowest, "0 weeks' notice") is answered, not left at its start.
    if (element.type === 'range') element.setAttribute('data-qts-range-set', '1');
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  }

  /** A radio's or checkbox's own text: its wrapping label or label[for], else its value. */
  function choiceText(control) {
    return textOf(control.closest('label'))
      || textOf(control.id && control.getRootNode().querySelector?.(`label[for="${CSS.escape(control.id)}"]`))
      // A radio inside a page component (<x-radio>Yes</x-radio>): the component's own words.
      || worded(textOf(control.getRootNode().host))
      // Text written right after the box with no <label> (Manatal: <input type=checkbox value="checked">
      // <span>I agree to the terms…</span>): the words a person reads beside it.
      || siblingText(control)
      // A value that is only a state word ("checked", "on", "true") is not the question.
      || (/^(checked|on|true|false|yes|no|1|0|selected)$/i.test(String(control.value || '').trim()) ? '' : control.value);
  }

  /** The words right after a control, up to a line break or the next control. */
  function siblingText(control) {
    const parts = [];
    for (let node = control.nextSibling; node; node = node.nextSibling) {
      if (node.nodeType === 1 && (node.tagName === 'BR' || node.matches?.('input, select, textarea, button') || node.querySelector?.('input, select, textarea, button'))) break;
      parts.push(node.textContent || '');
      if (parts.join(' ').length > 400) break;
    }
    return cleanText(parts.join(' '));
  }

  // Same type only: Rails pairs a checkbox with a hidden input of the same name.
  /**
   * Tick boxes without a name that share one question (Ashby: "Which ethnicity(ies) do you identify
   * with?" as a fieldset of nameless boxes): their fieldset or group, so they are one list question,
   * not one "free text" question per box. Null for a lone box.
   */
  function namelessGroup(control) {
    if (control.type !== 'checkbox') return null;
    // A fieldset or group; else the nearest block holding several boxes and nothing else to fill
    // (JazzHR: <div class="form-group"><label>Question</label><label><input type=checkbox>…</label>…).
    let holder = control.closest('fieldset, [role="group"]');
    if (!holder) {
      for (let node = control.parentElement, depth = 0; node && depth < 4; node = node.parentElement, depth += 1) {
        if (node.querySelectorAll('input[type="checkbox"]').length < 2) continue;
        if (node.querySelector('select, textarea, input:not([type="checkbox"]):not([type="hidden"])')) return null;
        holder = node;
        break;
      }
    }
    if (!holder) return null;
    const boxes = [...holder.querySelectorAll('input[type="checkbox"]')];
    if (boxes.length < 2) return null;
    // No names, or one name per box (Ashby names each box by its option: name="White").
    const names = boxes.map((box) => box.name).filter(Boolean);
    if (names.length && (names.length !== boxes.length || new Set(names).size !== names.length)) return null;
    // The holder asks one question of its own (a legend or a label that names no box).
    // (2026-12-04, Workable) Or the group is named by aria-labelledby: role="group" with every box required,
    // "Select all that apply" in its question.
    const labelledBy = holder.getAttribute('aria-labelledby');
    const question = [...holder.children].find((child) => /^(LEGEND|LABEL)$/.test(child.tagName) && !child.htmlFor?.includes?.('checkbox') && !child.querySelector('input'))
      || (labelledBy && labelledBy.split(/\s+/).map((id) => holder.getRootNode().getElementById?.(id) || document.getElementById(id)).find((node) => node && textOf(node).trim()));
    if (!question) return null;
    return boxes.length >= 3 || MULTIPLE_TEXT.test(textOf(question)) ? holder : null;
  }

  const groupKeys = new WeakMap();
  let nextGroupKey = 0;
  function groupKeyOf(holder) {
    if (!groupKeys.has(holder)) groupKeys.set(holder, ++nextGroupKey);
    return groupKeys.get(holder);
  }

  /**
   * Radios without a name that share one question (2026-11-29: React forms bind radios by state and give
   * them no name; each became a "text" question named by its option and read as answered, its value
   * being "on"): the nearest box holding two or more of them; a lone one is its own group.
   */
  function namelessRadios(control) {
    if (control.type !== 'radio' || control.name) return null;
    for (let node = control.parentElement, depth = 0; node && depth < 5; node = node.parentElement, depth += 1) {
      if ([...node.querySelectorAll('input[type="radio"]')].filter((radio) => !radio.name).length >= 2) return node;
    }
    return control;
  }

  function controlsOfGroup(first) {
    const holder = namelessGroup(first);
    if (holder) return [...holder.querySelectorAll('input[type="checkbox"]')];
    if (first.type === 'checkbox' && !first.name) return [first];
    // Nameless radios: the ones of their own box, never every nameless radio of the page (2026-11-29).
    if (first.type === 'radio' && !first.name) {
      const radios = namelessRadios(first);
      return radios === first ? [first] : [...radios.querySelectorAll('input[type="radio"]')].filter((radio) => !radio.name);
    }
    const root = first.getRootNode();
    // (Only its own form's: two forms may use the same name, Innovecs's "privacy_policy" in its hidden Recommend a
    // friend form and in the application, 2026-12-08.)
    const local = [...root.querySelectorAll(`input[type="${first.type}"][name="${CSS.escape(first.name)}"]`)].filter((control) => control.form === first.form);
    // Page components keep each option in its own shadow root: the group spans them.
    if (local.length > 1 || root === document) return local;
    return allElements().filter((control) => control.tagName === 'INPUT' && control.type === first.type && control.name === first.name);
  }

  /** Whether a file input takes this file: no accept list, or one naming its type or extension. */
  function acceptsFile(input, file) {
    const types = String(input.accept || '').toLowerCase().split(',').map((entry) => entry.trim()).filter(Boolean);
    if (!types.length) return true;
    const mime = String(file.mimeType || '').toLowerCase();
    const extension = `.${String(file.filename || '').split('.').pop()?.toLowerCase()}`;
    return types.some((entry) => entry === '*/*' || entry === mime || entry === extension
      || (entry.endsWith('/*') && mime.startsWith(entry.slice(0, -1))));
  }

  function base64ToFile(base64, filename, mimeType) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return new File([bytes], filename, { type: mimeType || 'application/pdf' });
  }

  /** Fills one field; returns { ok, value } with what the field holds afterwards. */
  async function fillField(id, value, file = null, guard = null, { quick = false } = {}) {
    if (managerEditedSince({ ...guard, id })) return { preserved: true };
    const element = findField(id);
    if (!element) return { ok: false, error: 'The field is no longer on the page.' };
    // A date in parts keeps only real key presses: the worker types it (fillDateParts).
    if (datePartOf(element)) return { ok: false, error: 'This date takes real key presses, part by part.', realDate: true };
    if (element.hasAttribute(DROP_ATTRIBUTE)) {
      return fillUpload(element, file);
    }
    if (element.hasAttribute(MENU_ATTRIBUTE)) return pickMenuChoice(element, value);
    if (isEditorHost(element)) return fillEditor(element, value);
    if (element.hasAttribute(RADIO_GROUP_ATTRIBUTE)) {
      const wanted = cleanText(value).toLowerCase();
      const item = groupItems(element).find((entry) => itemText(entry).toLowerCase() === wanted);
      if (!item) return { ok: false, error: `"${value}" is not an option.` };
      if (isChosen(item)) return { ok: true, value: itemText(item) };
      // A plain button choice may say it was chosen only by changing its look (its class).
      const before = String(item.className);
      press(item);
      await pause(200);
      const marked = item.tagName === 'BUTTON' && !item.hasAttribute('aria-pressed') && String(item.className) !== before;
      return { ok: isChosen(item) || marked, value: itemText(item) };
    }
    // (A switch too, 2026-11-29: Radix's <button role="switch">, set by a click like a styled tick box.)
    if (element.tagName !== 'INPUT' && ['checkbox', 'switch'].includes(element.getAttribute('role'))) {
      if ((element.getAttribute('aria-checked') === 'true') !== Boolean(value)) element.click();
      await pause(150);
      return { ok: (element.getAttribute('aria-checked') === 'true') === Boolean(value), value: element.getAttribute('aria-checked') === 'true' };
    }
    const type = (element.getAttribute('type') || '').toLowerCase();
    if (type === 'file') {
      return fillUpload(element, file);
    }
    if (type === 'radio' || (type === 'checkbox' && element.name && controlsOfGroup(element).length > 1)) {
      const wanted = [].concat(value).map((entry) => cleanText(entry).toLowerCase());
      for (const control of controlsOfGroup(element)) {
        const shouldBeChecked = wanted.includes(choiceText(control).toLowerCase());
        if (control.checked !== shouldBeChecked && (type === 'radio' ? shouldBeChecked : true)) {
          control.click();
          // A page that draws its own box around a hidden input (role="radio", Workable) takes the
          // click on that box when the input ignores it (React may undo the input's own click a moment later).
          const box = control.closest('[role="radio"], [role="checkbox"]');
          if (box) {
            await sleep(100);
            if (control.checked !== shouldBeChecked) {
              box.click();
              await sleep(100);
            }
          }
        }
      }
      const checked = controlsOfGroup(element).filter((control) => control.checked).map(choiceText);
      // Done only when exactly the wanted choices are the ticked ones (not just any tick).
      {
        const ticked = checked.map((text) => text.toLowerCase());
        const exact = ticked.length === wanted.length && wanted.every((entry) => ticked.includes(entry));
        return exact ? { ok: true, value: checked.join(', ') } : { ok: false, value: checked.join(', '), error: `The site shows "${checked.join(', ') || 'nothing'}" ticked, not "${[].concat(value).join(', ')}".` };
      }
      return { ok: checked.length > 0, value: checked.join(', ') };
    }
    if (type === 'checkbox') {
      if (element.checked !== Boolean(value)) element.click();
      return { ok: element.checked === Boolean(value), value: element.checked };
    }
    if (element.tagName === 'SELECT' && element.multiple) {
      // Several choices: each one selected, every other one left unselected.
      const wanted = [].concat(value).map((entry) => cleanText(entry).toLowerCase());
      const options = [...element.options];
      const missing = wanted.filter((text) => !options.some((entry) => optionText(entry).toLowerCase() === text));
      if (missing.length) return { ok: false, error: `"${missing.join('", "')}" is not an option.` };
      for (const entry of options) entry.selected = wanted.includes(optionText(entry).toLowerCase());
      element.dispatchEvent(new Event('input', { bubbles: true }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
      if (selectWidget(element)?.classList.contains('chosen-container')) element.dispatchEvent(new Event('chosen:updated'));
      const picked = [...element.selectedOptions].map(optionText);
      return { ok: picked.length === wanted.length, value: picked.join(', ') };
    }
    if (element.tagName === 'SELECT') {
      const option = [...element.options].find((entry) => optionText(entry).toLowerCase() === cleanText(value).toLowerCase());
      if (!option) return { ok: false, error: `"${value}" is not an option.` };
      // A hidden select drawn as a widget beside it (jQuery nice-select): its own item is clicked, so the
      // widget shows the choice and the site's script sets the select; the select itself as a fallback.
      const widget = selectWidget(element);
      const item = widget && [...widget.querySelectorAll('li[data-value], [data-value]')].find((entry) => entry.getAttribute('data-value') === option.value);
      if (item) {
        press(widget);
        await sleep(150);
        press(item);
        await sleep(150);
      }
      if (managerEditedSince({ ...guard, id })) return { preserved: true };
      if (element.value !== option.value) setNativeValue(element, option.value);
      // Chosen draws the choice only when told the select changed.
      if (widget?.classList.contains('chosen-container')) element.dispatchEvent(new Event('chosen:updated'));
      return { ok: element.value === option.value, value: optionText(option) };
    }
    if (isTypedList(element)) {
      // A list that takes several choices gets each one in turn.
      const picked = [];
      for (const one of [].concat(value)) {
        // Already holding this choice: left as it is, never opened again.
        if (sameWords(element.value, one) || choiceShown(id, one)) {
          picked.push(cleanText(one));
          continue;
        }
        const result = await pickInCombobox(element, one, guard);
        if (!result.ok) return { ...result, value: picked.join(', ') };
        picked.push(result.value);
      }
      return { ok: picked.length > 0, value: picked.join(', ') };
    }
    // A phone box beside a country-code picker: the picker on the number's country, the rest typed.
    // A box after a fixed start ("https://linkedin.com/in/") takes only what follows it.
    const typed = withoutBoxPrefix(element, await fitPhoneToPicker(element, String(value)));
    // A search box (Lever's location, Google Places) keeps a value only when a suggestion is picked:
    // up to 700 ms for its list. A plain box (name, email, website) that says nothing of a list is
    // looked at once (each look reads the whole page): no list is coming.
    const mayList = Boolean(element.getAttribute('aria-autocomplete') || element.getAttribute('role') === 'combobox'
      || element.getAttribute('aria-controls') || element.getAttribute('aria-owns') || element.hasAttribute('list')
      || SUGGEST_HINT.test([element.className, element.id, element.name, element.parentElement?.className].map((part) => String(part || '')).join(' '))
      || /\b(location|city|town|address|place|school|university|company|employer)\b/i.test(labelFor(element) || ''));
    // Suggestions already showing (another field's list) are marked, so only this box's are used.
    if (mayList) markShownChoices();
    if (managerEditedSince({ ...guard, id })) return { preserved: true };
    element.focus();
    setNativeValue(element, typed);
    let suggestion = null;
    // Filled with others at once (fillAndInspectMany, 2026-11-29): a box that says nothing of a list is
    // not waited for one by one; the batch waits once for all of them.
    const waitFor = mayList ? 700 : quick ? 0 : 100;
    for (let waited = 0; waited < waitFor; waited += mayList ? 50 : 100) {
      await pause(mayList ? 50 : 100);
      suggestion = mayList ? pickSuggestion(element, typed) : null;
      if (suggestion) break;
    }
    if (managerEditedSince({ ...guard, id })) return { preserved: true };
    // A box that turned out to search a list ("No Items." or choices under it, none of them this
    // answer): typed text alone is no answer there (Workday's "Type to Add Skills" kept the text and
    // the site took nothing). It is marked as a search box, emptied, and filled with real input
    // (search, Enter, pick) by the worker.
    // (Only on real evidence, 2026-11-29: suggestions of its own showed, or a box with its own list says it
    // found nothing. A free-text Company or City box beside a page-wide "no results" message is no search box.)
    const ownListBox = Boolean(element.getAttribute('aria-autocomplete') || element.getAttribute('role') === 'combobox'
      || element.getAttribute('aria-controls') || element.getAttribute('aria-owns') || element.hasAttribute('list'));
    // A box with no list of its own: only suggestions shown right at it count (2026-12-06: Workday's City
    // box was taken for a search box when another box's list redrew further down the form, and emptied).
    const atBox = (entry) => {
      if (ownListBox) return true;
      const [box, item] = [element.getBoundingClientRect(), entry.getBoundingClientRect()];
      return item.top < box.bottom + 400 && item.bottom > box.top - 400 && item.left < box.right && item.right > box.left;
    };
    if (!suggestion && mayList && (suggestionElements(id).some(atBox) || (ownListBox && listSaysNothing(id)))) {
      element.setAttribute(SEARCH_BOX_ATTRIBUTE, '1');
      setNativeValue(element, '');
      return { ok: false, suggest: true, error: 'a search box: searched and picked with real input' };
    }
    if (suggestion) {
      suggestion.click();
      await pause(300);
    }
    // Left, as a person leaves it: sites that keep a value only on leaving the box (focus-out) take it.
    element.blur();
    if (!quick || mayList) await pause(100);
    // Sites reformat numbers: "5000" shows as "5,000", and a country picker keeps "600 100 200" of "+48 600 100 200".
    const digits = (text) => String(text).replace(/\D/g, '');
    const reformatted = digits(element.value).length >= 4 && digits(String(value)).endsWith(digits(element.value));
    // A picked suggestion counts only when the box now holds it (the typed text's words).
    const tookSuggestion = Boolean(suggestion) && closeChoice(element.value, typed.split(',')[0]);
    return { ok: Boolean(element.value) && (element.value === typed || element.value === String(value) || reformatted || tookSuggestion), value: element.value };
  }

  /**
   * One choice in a search list: "Warsaw, Poland" searches "Warsaw" and then picks the option that
   * matches the whole answer best. Nothing typed stays when no option matches; the options the list
   * showed come back, so the AI can choose one of them.
   */
  async function pickInCombobox(element, value, guard = null) {
    const edited = () => managerEditedSince({ ...guard, id: element.getAttribute(FIELD_ATTRIBUTE) });
    const answer = cleanText(value).toLowerCase();
    const search = String(value).split(',')[0].trim();
    const before = shownListboxes();
    let seen = [];
    const squash = (text) => unaccent(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    // exact: only the same choice (case and punctuation aside), for a whole list nothing filtered.
    const findMatch = async (waitMs, exact = false) => {
      let options = [];
      for (let waited = 0; waited < waitMs && !options.length; waited += 300) {
        await pause(300);
        const list = listFor(element, before);
        options = deepQuery(list, '[role="option"]').filter((option) => answerable(itemText(option)));
      }
      if (options.length) seen = options.map(itemText);
      const same = options.find((option) => squash(itemText(option)) === squash(answer));
      if (exact || same) return same || null;
      return options.find((option) => closeChoice(itemText(option), value))
        // "Warsaw" (what was typed) in "Warsaw, Masovian Voivodeship, Poland".
        || options.find((option) => closeChoice(itemText(option), search));
    };
    // A choice counts only when the box shows it after the click: a click alone is not an answer.
    const take = async (choice) => {
      if (edited()) return { preserved: true };
      const picked = itemText(choice);
      choice.click();
      await sleep(200);
      const id = element.getAttribute(FIELD_ATTRIBUTE);
      return sameWords(element.value, picked) || closeChoice(element.value, picked) || (id && choiceShown(id, picked))
        ? { ok: true, value: picked }
        : { ok: false, error: `The list did not take "${picked}".`, choices: [...new Set(seen)].slice(0, 300) };
    };
    // Click first: a list that shows its choices when opened is picked from, with nothing typed.
    element.focus();
    element.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    element.click?.();
    let match = await findMatch(1200, true);
    if (match) return take(match);
    // No choices shown, or not this one among them: typed to search.
    if (edited()) return { preserved: true };
    setNativeValue(element, search);
    match = await findMatch(3000);
    // (A box that searches only on real key presses gets the service worker's real input instead:
    // nothing is ever typed letter by letter.)
    if (!match) {
      if (edited()) return { preserved: true };
      setNativeValue(element, '');
      return { ok: false, error: `No option matching "${value}".`, choices: [...new Set(seen)].slice(0, 300) };
    }
    return take(match);
  }

  /**
   * "+40 264 420 463" as "264 420 463" when a country-code picker beside the box (a flag button,
   * a select) already shows "+40": typed whole, the site would read "+40 +40 264…". Any other value,
   * or a picker showing another code, is typed as it is.
   */
  // A country code as a picker shows it: "+40", "🇷🇴 +40", "RO +40".
  const DIAL_CODE = /^[^\p{L}\p{N}+]*(?:\p{Lu}{2}\s*)?\+\s?(\d{1,4})\s*$/u;

  /**
   * The country-code picker beside a phone box, however a site draws it (a button, a select, a
   * component, plain text): { node, code }, found in the boxes around the phone box up to the one
   * holding another question. null when there is none.
   */
  function dialPicker(element) {
    const up = (node) => node.parentElement || node.parentNode?.host || null;
    for (let box = up(element), depth = 0; box && depth < 5; box = up(box), depth += 1) {
      // A box holding another question's field is past this phone box: no picker of its own there.
      const others = deepQuery(box, 'input:not([type="hidden"]), textarea')
        .filter((input) => input !== element && !String(input.value || '').match(DIAL_CODE) && isShown(input));
      if (others.length) return null;
      for (const node of deepQuery(box, '*')) {
        if (node === element || node.contains(element) || !isShown(node)) continue;
        const shown = node.tagName === 'SELECT' ? optionText(node.selectedOptions?.[0] || { textContent: '' })
          : node.tagName === 'INPUT' ? node.value : textOf(node);
        const code = String(shown).match(DIAL_CODE)?.[1];
        if (!code) continue;
        // The part a person clicks: the select, the button or dropdown it is, holds, or sits in.
        const CLICKABLE = 'button, select, [role="combobox"], [role="button"], [aria-haspopup]';
        const clickable = node.matches(CLICKABLE) ? node
          : deepQuery(node, CLICKABLE).find((inner) => isShown(inner)) || node.closest(CLICKABLE) || node;
        return { node: clickable, code };
      }
    }
    return null;
  }

  /** The digits after a number's country code, with the spacing the number had ("+40 264 484 948" → "264 484 948"). */
  const afterCode = (number, code) => number.replace(/^\+\s*/, '').slice(code.length).replace(/^[\s.()-]+/, '');

  /**
   * A country phone code asked as its own question in the number's section (Workday's "Country Phone
   * Code" showing "Romania (+40)"): its code, or null. Only a question labelled as a calling code,
   * and only one showing a "+code".
   */
  const CALLING_CODE_LABEL = /\b(country (phone |dial(l)?ing |calling )?code|phone (country )?code|calling code|dial(l)?ing code)\b/i;
  function separateCallingCode(element) {
    const coded = separateCodeField(element);
    if (!coded) return null;
    const block = blockQuestion(coded.node).block || coded.node.parentElement;
    return coded.code || String(textOf(block)).match(/\+\s?(\d{1,4})\b/)?.[1] || null;
  }

  /**
   * The phone's country code asked as its own question beside the number box, on any site
   * ("Country code [Romania (+40) ▼]" above "Phone number"; "Dialing code [+40]"): { node, code },
   * code being the digits it shows now ("40", '' when none). The nearest one to the box; null when
   * there is none.
   */
  /**
   * The calling code's digits an international number starts with ("40264484948" → "40"), by the
   * ITU numbering plan; the same rule as callingCodeOf in shared/answer-representations.js (this
   * file is injected on its own).
   */
  function numberCallingCode(digits) {
    if (!/^[1-9]\d{5,}$/.test(digits)) return '';
    if (/^[17]/.test(digits)) return digits[0];
    return digits.slice(0, /^(2[07]|3[0-469]|4[013-9]|5[1-8]|6[0-6]|8[1246]|9[0-58])/.test(digits) ? 2 : 3);
  }

  function separateCodeField(element) {
    const up = (node) => node.parentElement || node.parentNode?.host || null;
    const isCodeQuestion = (node) => {
      if (node === element || node.contains(element) || !isShown(node)) return false;
      const label = cleanText(`${labelFor(node)} ${node.getAttribute('aria-label') || ''}`);
      return CALLING_CODE_LABEL.test(label) || BARE_CODE_LABEL.test(labelFor(node) || '')
        || (node.tagName === 'SELECT' && dialCodeList(realOptions(node)));
    };
    for (let box = up(element), depth = 0; box && depth < 7; box = up(box), depth += 1) {
      const node = deepQuery(box, 'input:not([type="hidden"]), select, button, [role="combobox"], [role="button"]').find(isCodeQuestion);
      if (!node) continue;
      const shown = node.tagName === 'SELECT' ? optionText(node.selectedOptions?.[0] || { textContent: '' })
        : node.tagName === 'INPUT' ? String(node.value || '') : textOf(node);
      const code = shown.match(/\+\s?(\d{1,4})\b/)?.[1]
        || (node.tagName === 'INPUT' ? shown.match(/^\s*(?:00)?(\d{1,4})\s*$/)?.[1] : '') || '';
      return { node, code };
    }
    return null;
  }

  /**
   * A phone number for a box beside a country-code picker, with the picker on the number's own
   * country: "+40 264 484 948" types "264 484 948" with the picker on +40. A picker on another code
   * is first switched to the number's (a choice showing "+40"); when it cannot be, or there is no
   * picker, the whole number is typed as it is.
   */
  async function fitPhoneToPicker(element, value) {
    const number = value.trim();
    if (!/^\+\d[\d\s().-]{5,}$/.test(number)) return value;
    const digits = number.replace(/\D/g, '');
    const codeOf = (text) => String(text).match(/\+\s?(\d{1,4})\b/)?.[1] || '';
    // Another country's code: the choice with the number's code, the longest that fits (+420 before +4).
    const best = (texts) => texts.filter((text) => codeOf(text) && digits.startsWith(codeOf(text)))
      .sort((a, b) => codeOf(b).length - codeOf(a).length)[0];
    const picker = dialPicker(element);
    if (!picker) {
      // The code asked as its own question beside the box (any site; Workday's "Country Phone Code:
      // Romania (+40)"): the number without it, when it shows the number's own code. A list still on
      // another code (or none) is first put on the number's; a code box showing no code, or another
      // code it cannot be switched from, keeps the whole number.
      const coded = separateCodeField(element);
      if (!coded) return value;
      let code = coded.code || separateCallingCode(element) || '';
      // A typed code box still empty (filled after this box, as a search list is): QTS puts the
      // number's own code there, so the number goes without it.
      if (!code && coded.node.tagName === 'INPUT' && !coded.node.readOnly && !coded.node.disabled
        && !String(coded.node.value || '').trim()) code = numberCallingCode(digits);
      // A code question still on ANOTHER code (the site's default, "United States of America (+1)"):
      // QTS puts it on the number's own code (its own question, from the profile), so the number goes
      // without its code (2026-11-29: "+40 252233356" stayed whole and Workday said "Enter a valid
      // format for Phone Number" once the code was Romania (+40)). A real <select> is switched below.
      const own = numberCallingCode(digits);
      if (own && code && code !== own && coded.node.tagName !== 'SELECT') code = own;
      if (coded.node.tagName === 'SELECT' && !(code && digits.startsWith(code))) {
        const wanted = best([...coded.node.options].map(optionText));
        const option = wanted && [...coded.node.options].find((entry) => optionText(entry) === wanted);
        if (option) { setNativeValue(coded.node, option.value); code = codeOf(wanted); }
      }
      return code && digits.startsWith(code) ? afterCode(number, code) || value : value;
    }
    if (digits.startsWith(picker.code)) return afterCode(number, picker.code) || value;
    if (picker.node.tagName === 'SELECT') {
      const option = [...picker.node.options].find((entry) => optionText(entry) === best([...picker.node.options].map(optionText)));
      if (!option) return value;
      setNativeValue(picker.node, option.value);
    } else {
      press(picker.node);
      await pause(500);
      const choices = shownChoices().filter((choice) => !choice.contains(element));
      const wanted = best(choices.map(itemText));
      const choice = wanted && choices.find((entry) => itemText(entry) === wanted);
      if (!choice) {
        // Closed with its own toggle: an Escape reaching the page would also close a dialog the form is in.
        if (shownChoices().some((entry) => !entry.contains(element))) press(picker.node);
        return value;
      }
      choice.click();
      await pause(300);
    }
    const now = dialPicker(element);
    return now && digits.startsWith(now.code) ? afterCode(number, now.code) || value : value;
  }

  /**
   * A rich-text editor takes text as typing gives it: everything in it selected, then the text
   * inserted through the browser's editing, so the editor's own model updates. Its hidden textarea
   * gets the editor's content too. ok when the editor shows the text.
   */
  async function fillEditor(editor, value) {
    const text = String(value ?? '');
    const owner = editor.ownerDocument;
    editor.focus();
    owner.getSelection()?.selectAllChildren(editor);
    if (!owner.execCommand('insertText', false, text)) {
      editor.textContent = text;
      editor.dispatchEvent(new Event('input', { bubbles: true }));
    }
    await sleep(200);
    const partner = editorPartner(editor);
    if (partner) setNativeValue(partner, editor.innerHTML);
    editor.blur();
    const shown = textOf(editor);
    const start = cleanText(text).slice(0, 40);
    return { ok: Boolean(start) && cleanText(shown).includes(start), value: shown.slice(0, 2000) };
  }

  // A file's name as a site shows it once attached ("Radu_Star_CV.pdf"), not an allowed-types note
  // (".pdf", "(.pdf, .doc)", "Accepted file formats are .pdf and .docx" on Pinpoint): a letter, digit,
  // _ or - right before the extension.
  const SHOWN_FILE_NAME = /(?:[\p{L}\p{N}_()-][\p{L}\p{N}_ ()-]*)?[\p{L}\p{N}_)-]\.(pdf|docx?|rtf|odt|txt)\b/iu;

  // Never use a common parent containing a sibling upload as attachment evidence.
  function uploadControls(scope) {
    const nodes = [scope, ...deepQuery(scope, 'input[type="file"], [' + DROP_ATTRIBUTE + ']')]
      .filter(node => node?.matches?.('input[type="file"], [' + DROP_ATTRIBUTE + ']'));
    return [...new Set(nodes)].filter(node => !node.hasAttribute(DROP_ATTRIBUTE) || !deepQuery(node, 'input[type="file"]').length);
  }

  function uploadScope(element) {
    let scope = element;
    for (let node = element.parentNode, depth = 0; node && depth < 6; node = node.parentNode, depth++) {
      if (node === element.ownerDocument.body || node === element.ownerDocument.documentElement) break;
      if (uploadControls(node).length > 1) break;
      if (deepQuery(node, 'input:not([type="file"]):not([type="hidden"]), select, textarea').some(isShown)) break;
      scope = node;
      if (node.nodeType === 11 || node.matches?.('[role="group"], fieldset, section, form')) break;
    }
    return scope;
  }

  function setUploadContext(context = {}) {
    uploadState.context = JSON.stringify([context.attemptId || '', context.step || 0]);
  }

  function uploadIdentity(element) {
    const root = element.getRootNode();
    const owner = element.ownerDocument;
    if (!uploadState.roots.has(owner)) uploadState.roots.set(owner, ++uploadState.nextRoot);
    const shadowPath = [];
    for (let current = root; current.host; current = current.host.getRootNode()) {
      const host = current.host;
      shadowPath.unshift([host.tagName, host.id || '', [...host.getRootNode().querySelectorAll(host.tagName)].indexOf(host)]);
    }
    const question = node => cleanText(uploadQuestion(node) || blockQuestion(node).text || node.name || 'Upload').toLowerCase();
    const form = element.closest('form');
    const forms = [...root.querySelectorAll('form')];
    const peers = uploadControls(form || root).filter(node => question(node) === question(element));
    return JSON.stringify([uploadState.context, element.ownerDocument.location?.href || '', uploadState.roots.get(owner), shadowPath,
      form ? forms.indexOf(form) : -1, headingAbove(element), question(element), Math.max(0, peers.indexOf(element))]);
  }

  // A class that marks an error itself ("error", "field-error", "is-invalid"), never a utility class that
  // only styles one when it comes ("aria-invalid:border-red", Tailwind / shadcn, on Workfully's button).
  const ERROR_CLASS = /^(?!.*:)[\w-]*(error|invalid)[\w-]*$/i;
  // (Never an item of a dropdown list: a list widget marks its items with such classes too; Dropbox's
  // "Other" school item once its box was emptied.)
  const errorMarked = (node) => node.getAttribute?.('role') === 'alert'
    || (!node.matches?.('button, [role="button"], a') && !node.closest?.('[role="listbox"], [role="option"], select, [class*="choices__list"], [class*="dropdown"], [class*="__menu"]')
      && String(node.className?.baseVal ?? node.className ?? '').split(/\s+/).some((name) => ERROR_CLASS.test(name)));
  function uploadError(element, scope = uploadScope(element)) {
    const errors = [scope, ...deepQuery(scope, '[role="alert"], [class*="error" i], [class*="invalid" i]')];
    const message = errors.filter(node => errorMarked(node)
      && isShown(node) && !node.contains(element) && textOf(node).length < 300).map(textOf).find(Boolean);
    return message || (element.getAttribute?.('aria-invalid') === 'true' ? 'The site marks this upload as invalid.' : '');
  }

  // A short status line ("Uploading…", "Uploading 45%"), never a sentence of instructions (Personio's "Should you have
  // any difficulties in uploading your files, please contact us", 2026-12-04: the page looked busy for 90 s).
  const BUSY_WORDS = /\b(uploading|processing upload|scanning file)\b/i;
  function busyLine(scope) {
    return [scope, ...deepQuery(scope, '*')].some((node) => {
      const text = textOf(node);
      return text && text.length <= 60 && BUSY_WORDS.test(text) && !/\b(difficult|problem|issue|trouble|please|contact|if you)\w*/i.test(text)
        && (node === scope || isShown(node));
    });
  }
  function uploadBusy(scope) {
    return [scope, ...deepQuery(scope, '[aria-busy="true"], [role="progressbar"], progress')].some(node =>
      node.getAttribute?.('aria-busy') === 'true' || (node.matches?.('[role="progressbar"], progress') && isShown(node)
        && Number(node.getAttribute('aria-valuenow') || node.value || 0) < Number(node.getAttribute('aria-valuemax') || node.max || 100)))
      || (BUSY_WORDS.test(textOf(scope)) && busyLine(scope));
  }

  /** Whether the page is still uploading or reading a file anywhere (its form may be hidden meanwhile). */
  function pageUploadBusy() {
    if (!document.body) return false;
    // The page's words or a busy mark anywhere; a progress bar only inside an upload's own area (a
    // form's "0% complete" bar, Dropbox's, is no upload).
    if (BUSY_WORDS.test(textOf(document.body)) && busyLine(document.body)) return true;
    if (deepQuery(document.body, '[aria-busy="true"]').some((node) => isShown(node))) return true;
    return deepQuery(document.body, 'input[type="file"]').some((input) => uploadBusy(uploadScope(input)));
  }

  function exactFilenameShown(scope, filename) {
    const escaped = filename.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
    const pattern = new RegExp('(^|[^\\p{L}\\p{N}_-])' + escaped + '(?![\\p{L}\\p{N}_.-])', 'iu');
    // ShadowRoot.textContent concatenates adjacent labels and attachment names without spaces.
    // (Also a box that shows the attached file's name as its value: SoftServe's "Attach Resume/CV".)
    return [scope, ...deepQuery(scope, '*')].some(node => pattern.test(textOf(node))
      || (node.tagName === 'INPUT' && node.type !== 'file' && pattern.test(String(node.value || ''))));
  }

  function uploadHolds(id) {
    const element = findField(id);
    if (!element || uploadError(element) || uploadBusy(uploadScope(element))) return false;
    return Boolean(element.files?.length || SHOWN_FILE_NAME.test(textOf(uploadScope(element))) || fileNameBox(element));
  }

  /**
   * A box beside an upload that shows the attached file's name as its value (SoftServe's read-only
   * "Attach Resume/CV" next to its file input, which empties itself once the site took the file).
   */
  function fileNameBox(element) {
    const block = blockQuestion(element).block || element.parentElement;
    if (!block) return null;
    return deepQuery(block, 'input:not([type="file"]):not([type="hidden"])')
      .find((box) => SHOWN_FILE_NAME.test(String(box.value || '')) && deepQuery(block, 'input[type="file"]').length === 1) || null;
  }

  /**
   * Whether an opened list put the cursor in its own search box (a text box that is no question of
   * the form: "Start typing your city"), so typing goes there and nowhere else.
   */
  function popupSearchFocused() {
    const active = focusedElement();
    if (!active || active.tagName !== 'INPUT' || !['text', 'search', ''].includes((active.getAttribute('type') || '').toLowerCase())) return false;
    if (active.hasAttribute(FIELD_ATTRIBUTE) || !isShown(active)) return false;
    return Boolean(active.closest('[role="dialog"], [role="listbox"], [class*="popup" i], [class*="popover" i], [class*="dropdown" i], [class*="menu" i], [id*="popup" i]'))
      || /\b(search|type|start typing|filter)\b/i.test(active.getAttribute('placeholder') || '');
  }

  /** The inner file box of a component holding this page input (Loxo's <better-file-input>), or null. */
  function componentFileBox(element) {
    if (!element?.matches?.('input[type="file"]') || element.files?.length) return null;
    const host = element.parentElement;
    const inner = host ? shadowRootOf(host)?.querySelector('input[type="file"]') : null;
    return inner && inner !== element ? inner : null;
  }

  async function inspectUpload(element, file) {
    if (!element?.isConnected) return { state: 'uncertain', error: 'The upload control changed before its attachment could be verified.' };
    if (!element.matches('input[type="file"]')) {
      const inputs = deepQuery(element, 'input[type="file"]');
      if (inputs.length === 1) return inspectUpload(inputs[0], file);
    }
    // A form-associated component (Loxo's <better-file-input>) keeps the file in its own inner box and
    // sends it itself; the page's input beside it stays empty. The inner box is what is checked.
    const inner = componentFileBox(element);
    if (inner?.files?.length) return inspectUpload(inner, file);
    // (It may keep the file to itself and only show its name: the name it shows is the sign.)
    if (inner && cleanText(shadowRootOf(element.parentElement)?.textContent || '').includes(file.filename)) return { state: 'confirmed' };
    const scope = uploadScope(element);
    const issue = uploadError(element);
    if (issue) return { state: 'rejected', error: issue };
    if (uploadBusy(scope)) return { state: 'pending', error: 'The site is still uploading or checking this document.' };
    if (element.files?.length) {
      if (element.files.length !== 1) return { state: 'mismatch', error: 'This upload contains multiple files. Review them and remove unintended attachments manually.' };
      // Native selection can be checked exactly, including a wrong PDF with the same filename.
      const binary = atob(file.base64);
      for (const attached of element.files) {
        if (attached.name !== file.filename || attached.size !== binary.length) continue;
        const bytes = new Uint8Array(await attached.arrayBuffer());
        if (bytes.every((byte, index) => byte === binary.charCodeAt(index))) return { state: 'selected' };
      }
      return { state: 'mismatch', error: 'This upload contains a different document. Check it before replacing it manually.' };
    }
    if (exactFilenameShown(scope, file.filename)) return { state: 'confirmed' };
    if (SHOWN_FILE_NAME.test(textOf(scope))) return { state: 'mismatch', error: 'This upload shows a different filename. Check the attachment manually.' };
    // The file's name shown in a box beside the upload (SoftServe).
    const nameBox = fileNameBox(element);
    if (nameBox) return exactFilenameShown(nameBox.parentElement || nameBox, file.filename) ? { state: 'confirmed' } : { state: 'mismatch', error: 'This upload shows a different filename. Check the attachment manually.' };
    return { state: 'empty' };
  }

  const acceptedUpload = state => state === 'selected' || state === 'confirmed';
  function uploadOutcome(record, observation) {
    record.state = observation.state;
    return acceptedUpload(observation.state)
      ? { ok: true, value: record.file.filename, uploadState: observation.state }
      : { ok: false, manualUpload: true, uploadState: observation.state,
        error: observation.error || 'This PDF was already sent, but its attachment cannot be confirmed. Check the site; attach it manually if missing to avoid a duplicate.' };
  }

  function currentUpload(key, original) {
    if (original.isConnected) return original;
    return uploadControls(original.ownerDocument).find(node => uploadIdentity(node) === key) || null;
  }

  async function settleUpload(record, original, key) {
    let observation = { state: 'uncertain' };
    // A selected native FileList is usable for form submission, not proof of remote receipt.
    for (let elapsed = 0; elapsed <= 5000; elapsed += 250) {
      observation = await inspectUploadRecord(record, key, original);
      if (observation.state === 'rejected' || observation.state === 'mismatch') break;
      if (elapsed >= 750 && acceptedUpload(observation.state)) break;
      if (elapsed < 5000) await sleep(250);
    }
    if (observation.state === 'empty') observation.state = 'uncertain';
    return uploadOutcome(record, observation);
  }

  async function fillUpload(element, file) {
    if (!file?.base64 || !file.filename) return { ok: false, error: 'No file to attach.' };
    const key = uploadIdentity(element);
    const previous = uploadState.entries.get(key);
    if (previous) {
      if (previous.file.filename !== file.filename || previous.file.base64 !== file.base64) {
        return { ok: false, manualUpload: true, error: 'A different document was already assigned to this upload. Review the attachment manually.' };
      }
      if (previous.promise) return previous.promise;
      return uploadOutcome(previous, await inspectUpload(element, file));
    }
    const record = { file, state: 'pending', sent: false, promise: null, context: uploadState.context, pageUrl: location.href, element, scope: uploadScope(element), id: fieldId(element), label: uploadQuestion(element) || blockQuestion(element).text || 'Attachment' };
    uploadState.entries.set(key, record);
    record.promise = (async () => {
      const before = await inspectUpload(element, file);
      if (before.state !== 'empty') return uploadOutcome(record, before);
      let input = element.matches('input[type="file"]') ? element : null;
      if (!input) {
        const ownInputs = deepQuery(element, 'input[type="file"]');
        if (ownInputs.length === 1) input = ownInputs[0];
      }
      if (input && !acceptsFile(input, file)) return uploadOutcome(record, { state: 'rejected', error: 'This upload does not accept this PDF type.' });
      // A hidden upload behind an "Attach resume" / "Paste resume" choice (JazzHR): the attach choice
      // is clicked first, so the page shows the file and sends it as an upload, not as pasted text.
      if (input && !isShown(input)) {
        for (let node = input.parentElement, depth = 0; node && depth < 5; node = node.parentElement, depth += 1) {
          const attach = [...node.querySelectorAll('a, button, [role="button"]')].find((entry) => isShown(entry)
            && /^(attach|upload|choose)( (a |your )?(resume|résumé|cv|file|document))?( file)?$/i.test(textOf(entry).trim()));
          if (attach) { attach.click(); await pause(400); break; }
        }
      }
      const transfer = new DataTransfer();
      transfer.items.add(base64ToFile(file.base64, file.filename, file.mimeType));
      record.sent = true;
      if (input) {
        // A component that holds the form's input and draws its own upload box (Loxo's
        // <better-file-input>, 2026-11-26) shows a file only through its inner box: the file goes
        // there first, so the box shows it and the component sets the form's input itself.
        const host = input.parentElement && shadowRootOf(input.parentElement) ? input.parentElement : null;
        const inner = host ? shadowRootOf(host)?.querySelector('input[type="file"]') : null;
        if (inner && acceptsFile(inner, file)) {
          inner.files = transfer.files;
          inner.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
          inner.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
          // (It may clear the form's input while it takes the file: that input is filled after it.)
          await sleep(800);
        }
        if (!input.files?.length || inner) {
          input.files = transfer.files;
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
        }
      } else if (element.matches('button, [role="button"]')) {
        // An "Add file" button whose page makes the file box on click (HiBob): the extension has set
        // the page to hand this file to that box (no file picker); the click starts it.
        element.click();
        for (let waited = 0; waited < 6000 && !exactFilenameShown(uploadScope(element), file.filename); waited += 300) await sleep(300);
        return exactFilenameShown(uploadScope(element), file.filename) ? uploadOutcome(record, { state: 'confirmed' }) : settleUpload(record, element, key);
      } else {
        for (const type of ['dragenter', 'dragover', 'drop']) element.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
      }
      return settleUpload(record, input || element, key);
    })().catch(error => uploadOutcome(record, { state: 'uncertain', error: error.message || 'Could not verify the upload.' }));
    try { return await record.promise; } finally { record.promise = null; }
  }

  async function inspectUploadRecord(record, key, original = record.element) {
    const element = currentUpload(key, original);
    if (element) return inspectUpload(element, record.file);
    // Some accepted widgets remove the input, keeping only the attachment row.
    if (record.scope.isConnected && uploadControls(record.scope).length <= 1) {
      const issue = uploadError(original, record.scope);
      if (issue) return { state: 'rejected', error: issue };
      if (uploadBusy(record.scope)) return { state: 'pending', error: 'The site is still processing this document.' };
      if (exactFilenameShown(record.scope, record.file.filename)) return { state: 'confirmed' };
    }
    return { state: 'uncertain', error: 'The upload changed or disappeared. Check that the intended document is attached.' };
  }

  async function verifyUploads() {
    const problems = [];
    for (const [key, record] of uploadState.entries) {
      if (record.context !== uploadState.context || record.pageUrl !== location.href) continue;
      // A site still uploading or reading the file (Oracle shows "Uploading…" for many seconds): waited
      // for, up to 20 s, before it counts as a problem.
      let observed = await inspectUploadRecord(record, key);
      for (let waited = 0; observed?.state === 'pending' && waited < 20000; waited += 1000) {
        await sleep(1000);
        observed = await inspectUploadRecord(record, key);
      }
      const result = uploadOutcome(record, observed);
      // A site that redrew its upload area (Oracle after its résumé import) loses the box QTS used:
      // the file's own name shown on the page, with nothing still uploading, is the document attached.
      // (Never one the site rejected, or a different file: those stay problems.)
      const shownOnPage = !result.ok && !['rejected', 'mismatch'].includes(observed?.state) && record.file?.filename && document.body
        && !uploadBusy(document.body) && exactFilenameShown(document.body, record.file.filename);
      if (!result.ok && !shownOnPage) {
        const element = currentUpload(key, record.element);
        problems.push({ id: element ? fieldId(element) : record.id, label: record.label, message: result.error });
      }
    }
    return problems;
  }

  /**
   * Required uploads left empty (a page that reloaded loses its files): for the Manager, never
   * assumed done. Photo uploads count too; Apply never fills those.
   */
  function emptyRequiredUploads() {
    return scanForm()
      .filter((field) => field.kind === 'file' && field.required && !field.hidden && !field.disabled && !uploadHolds(field.id))
      .map((field) => ({ id: field.id, label: field.label }));
  }

  async function pickMenuChoice(button, value) {
    // Several answers (a list taking several choices, 2026-12-05): each picked in turn, one at a time.
    if (Array.isArray(value)) {
      const values = value.map((entry) => String(entry ?? '').trim()).filter(Boolean);
      if (!values.length) return { ok: false, error: 'no answer' };
      for (const entry of values) {
        const one = await pickMenuChoice(button, entry);
        if (!one.ok) return one;
      }
      return { ok: true, value: textOf(button) };
    }
    const wanted = cleanText(value).toLowerCase();
    // Already showing this choice: left as it is, never opened again (a multi-select shows its picks
    // beside its name, "Preferred work locations Romania": picking Romania again would untick it).
    if (sameWords(textOf(button), value)) return { ok: true, value: textOf(button) };
    if (button.matches?.(MULTI_SELECT)) {
      const picked = textOf(button).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ');
      const wantedWords = String(value).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
      if (wantedWords && ` ${picked} `.includes(` ${wantedWords} `)) return { ok: true, value: textOf(button) };
    }
    if (['listbox', 'lazy'].includes(button.getAttribute(MENU_ATTRIBUTE))) {
      // The choices appear in a popup (often outside the form) only once the button is pressed.
      if (button.getAttribute('aria-expanded') !== 'true') press(button);
      // Some dropdowns open only on a plain click (Zoho).
      await pause(400);
      if (button.hasAttribute('aria-expanded') && button.getAttribute('aria-expanded') !== 'true') button.click();
      const ownList = () => controlledChoices(button);
      // The popup may word an option differently from the hidden list ("EUR Euro" for "EUREuro").
      const squash = (text) => String(text).toLowerCase().replace(/[^a-z0-9]+/g, '');
      const target = squash(wanted);
      let option = null;
      let searched = false;
      for (let waited = 0; waited < 3000 && !option; waited += 250) {
        await pause(250);
        // A long list draws only its first choices; its own search box (focused when it opens,
        // Revolut People's country list) is given the answer to bring it into view.
        const search = focusedElement();
        if (!searched && waited >= 500 && search && search !== button && search.tagName === 'INPUT'
          && /^(search|text)$/i.test(search.type || 'text') && !search.hasAttribute(FIELD_ATTRIBUTE)) {
          searched = true;
          setNativeValue(search, String(value));
          search.dispatchEvent(new Event('input', { bubbles: true }));
        }
        const shown = ownList() || shownChoices();
        option = shown.find((element) => squash(itemText(element)) === target)
          || shown.find((element) => squash(itemText(element)) && (target.includes(squash(itemText(element))) || squash(itemText(element)).includes(target)))
          || null;
      }
      if (!option) {
        if (button.getAttribute('aria-expanded') === 'true') button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return { ok: false, error: `"${value}" is not an option.` };
      }
      const picked = itemText(option);
      // Already ticked in a list taking several choices: a press would untick it.
      if (choiceMarkedChosen(option)) {
        if (button.getAttribute('aria-expanded') === 'true') button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return { ok: true, value: picked };
      }
      press(option);
      await pause(300);
      // A Selectize input is empty; its box shows the choice.
      // (A button-type input shows its choice as its own value: Revolut People's.)
      // (A Selectize list: its chosen items only; its box also keeps every choice once opened, 2026-12-01.)
      const display = button.tagName === 'INPUT'
        ? (button.type === 'button' && button.value ? cleanText(button.value)
          : button.closest('.selectize-control') ? shownValue(button.getAttribute(FIELD_ATTRIBUTE) || '') || ''
            : textOf(button.closest('[class*="control" i]') || button.parentElement))
        : textOf(button);
      const shownNow = squash(display);
      return { ok: Boolean(shownNow) && (squash(picked).includes(shownNow) || shownNow.includes(squash(picked))), value: display };
    }
    const items = menuChoices(button) || [];
    const item = items.find((entry) => itemText(entry).toLowerCase() === wanted);
    if (!item) return { ok: false, error: `"${value}" is not an option.` };
    // Already ticked (a tick menu taking several choices): a click would untick it.
    if (choiceMarkedChosen(item)) return { ok: true, value: itemText(item) };
    if (button.getAttribute('aria-expanded') !== 'true') button.click();
    await pause(300);
    item.click();
    await pause(300);
    const picked = item.getAttribute('aria-checked') === 'true' || item.getAttribute('aria-selected') === 'true'
      || textOf(button).toLowerCase().includes(wanted.slice(0, 20));
    if (button.getAttribute('aria-expanded') === 'true') button.click();
    return { ok: picked, value: itemText(item) };
  }

  /**
   * A search or suggestion box (city, school, country, skills…): a typed list (role="combobox",
   * aria-autocomplete, a listbox popup), a box with a datalist, or one a site marks as an
   * autocomplete. It gets the service worker's real input (Chrome's own), never simulated typing.
   */
  const SUGGEST_HINT = /(autocomplete|auto-complete|typeahead|type-ahead|suggest|places|pac-target|location-input|tag-?input|tagsinput|select2-search|chosen-search)/i;
  // A box that searches a list or adds a tag only when Enter is pressed (2026-11-29): Workday's "Type to
  // Add Skills" (data-automation-id "searchBox"), "Press Enter to add", "Type and hit enter".
  const ENTER_HINT = /\b(type to (add|search|select)|press enter|hit enter|enter to (add|search|select|confirm)|type and (press|hit) enter)\b/i;
  const SEARCH_AUTOMATION = /searchBox|multiselectInput|typeahead|autocomplete|promptSearch/i;
  // A box seen to behave as a search (a list or "No Items" appeared when text went in): one from then on.
  const SEARCH_BOX_ATTRIBUTE = 'data-qts-search-box';
  function enterHint(id) {
    const element = findField(id);
    if (!element || element.tagName !== 'INPUT') return false;
    // Workday's prompt boxes search only on Enter and keep showing their categories meanwhile
    // ("Career Site", "Paid Job Board"): Enter at once, no wait for a list ('now', 2026-12-06).
    if (element.getAttribute('data-uxi-widget-type') === 'selectinput' || element.closest('[data-automation-id="multiselectInputContainer"]')) return 'now';
    const words = cleanText(`${element.placeholder || ''} ${element.getAttribute('aria-label') || ''} ${labelFor(element) || ''} ${element.getAttribute('aria-description') || ''}`);
    return ENTER_HINT.test(words) || SEARCH_AUTOMATION.test(element.getAttribute('data-automation-id') || '');
  }
  function suggestionBox(id) {
    return suggestsFromList(findField(id));
  }
  /** Whether a text box searches a list as it is typed into (Google Places, a skills or school search). */
  function suggestsFromList(element) {
    if (!element || element.tagName !== 'INPUT' || element.readOnly || element.disabled) return false;
    const type = (element.getAttribute('type') || 'text').toLowerCase();
    if (!['text', 'search', ''].includes(type)) return false;
    if (element.hasAttribute(SEARCH_BOX_ATTRIBUTE)) return true;
    const words = cleanText(`${element.placeholder || ''} ${element.getAttribute('aria-label') || ''} ${labelFor(element) || ''} ${element.getAttribute('aria-description') || ''}`);
    if (ENTER_HINT.test(words) || SEARCH_AUTOMATION.test(element.getAttribute('data-automation-id') || '')) return true;
    // Workday's prompt boxes ("How Did You Hear About Us?", "Country Phone Code"): the input has no
    // automation id of its own, only its container does (2026-12-06: typed as plain text, the site took nothing).
    if (element.getAttribute('data-uxi-widget-type') === 'selectinput' || element.closest('[data-automation-id="multiselectInputContainer"]')) return true;
    if (isTypedList(element) || element.hasAttribute('list')) return true;
    const hints = [element.className, element.id, element.name, element.getAttribute('data-role'), element.getAttribute('data-type'), element.parentElement?.className]
      .map((value) => String(value || '')).join(' ');
    return SUGGEST_HINT.test(hints);
  }

  /**
   * Enter pressed in a search or tag box must never send the form (2026-11-29): a one-line box in a
   * form with a submit button submits it on Enter (the browser's "implicit submission"). For ms
   * milliseconds the form's submit, and the click a browser makes on its default button (detail 0, never
   * a real mouse click), are stopped before the page sees them. The box's own Enter (search, add a tag)
   * still works.
   */
  function guardImplicitSubmit(ms = 900) {
    const until = Date.now() + ms;
    const stop = (event) => {
      if (Date.now() > until) return;
      if (event.type === 'submit') { event.preventDefault(); event.stopImmediatePropagation(); return; }
      if (event.detail !== 0) return;
      const button = event.target?.closest?.('button, input[type="submit"], input[type="image"]');
      if (!button) return;
      const type = (button.getAttribute('type') || (button.tagName === 'BUTTON' ? 'submit' : '')).toLowerCase();
      if (type === 'submit' || type === 'image') { event.preventDefault(); event.stopImmediatePropagation(); }
    };
    window.addEventListener('submit', stop, true);
    window.addEventListener('click', stop, true);
    pause(ms + 100).then(() => {
      window.removeEventListener('submit', stop, true);
      window.removeEventListener('click', stop, true);
    });
    return true;
  }

  /** The suggestions this box shows now (its own list, or ones that appeared since markShownChoices). */
  function suggestionElements(id) {
    const element = findField(id);
    if (!element) return [];
    const listId = element.getAttribute('aria-controls') || element.getAttribute('aria-owns');
    const ownList = listId ? (element.getRootNode().getElementById?.(listId) || null) : null;
    // A list another question names as its own (Twilio's phone code list, 2026-12-08: still drawn after its pick, its
    // choices drawn anew, and the plain City box beside it took its 254 countries for its suggestions). Not one named
    // by a part of this box's own widget (a combobox around it, its arrow button).
    const widget = ownBox(element) || element.parentElement;
    const othersLists = ownList ? [] : deepQuery(document, 'input[aria-controls], input[aria-owns], [role="combobox"][aria-controls], [role="combobox"][aria-owns], button[aria-controls]')
      .filter((other) => other !== element && !other.contains(element) && !element.contains(other) && !widget?.contains(other))
      .flatMap((other) => `${other.getAttribute('aria-controls') || ''} ${other.getAttribute('aria-owns') || ''}`.split(/\s+/).filter(Boolean)
        .map((ref) => other.getRootNode().getElementById?.(ref)).filter(Boolean))
      // (Never a part of the page holding this box: an accordion or tab button names its whole section.)
      .filter((list) => !list.contains(element));
    // Only this box's own list when it names one; else suggestions that appeared since typing began.
    // Another box's list (even one a stray key opened again) is never used.
    return allElements().filter((entry) => isShown(entry) && !entry.contains(element) && !othersLists.some((list) => list.contains(entry)) && (
      entry.getAttribute('role') === 'option'
      || /(^|\s)(pac-item|dropdown-location|location-result|autocomplete-item|suggestion)/i.test(entry.className || '')
      // react-select's choices (Pinpoint): <div class="react-select__option"> with no option role.
      || /(^|\s)[\w-]*select__option(\s|$)/i.test(entry.className || '')
      // Oracle Candidate Experience's cx-select: <div class="cx-select__list-item-container"> (a click picks it).
      || /(^|\s)[\w-]*select__list-item-container(\s|$)/i.test(entry.className || '')
      // SmartRecruiters' city search: <div class="c-spl-autocomplete-default-option">.
      || /(^|\s)[\w-]*autocomplete[\w-]*-option(\s|$)/i.test(entry.className || '')
      // Workday's search results (after Enter): <div data-automation-id="promptOption">.
      || entry.getAttribute('data-automation-id') === 'promptOption'
    )).filter((entry) => (ownList ? ownList.contains(entry) : !entry.hasAttribute(SEEN_ATTRIBUTE)))
      .filter((entry) => !entry.closest('[data-automation-id="selectedItemList"]'))
      .filter((entry) => answerable(itemText(entry)));
  }
  // ---- Workday's grouped prompt lists (2026-12-07) ----
  // A Workday prompt box opens a list that may hold groups ("Job Boards", "Website", each with an arrow at its side)
  // whose own choices ("Job Boards - LinkedIn") show when the group is clicked, under a back arrow and the group's
  // title. Clicking a group picks nothing. The Manager (Flowable's "How Did You Hear About Us?"): "job boards, then
  // linkedin". The list draws only the rows in its view, so it is scrolled to read or reach the others.
  function workdayPromptPopup(element) {
    const widget = element?.getAttribute?.('data-uxi-multiselect-id');
    if (!widget || element.getAttribute('data-uxi-widget-type') !== 'selectinput') return null;
    return document.querySelector(`[data-automation-id="responsiveMonikerPrompt"][data-associated-widget="${CSS.escape(widget)}"]`);
  }
  // (Open while its popup shows: its list itself is about 1 px tall for a moment as it opens or changes group.)
  function workdayPromptList(id) {
    const popup = workdayPromptPopup(findField(id));
    const list = popup?.querySelector('[data-automation-id="activeListContainer"]');
    return list && (isShown(popup) || isShown(list)) ? { popup, list } : null;
  }
  /**
   * The open list once it stops changing size (Workday animates it open and from group to group, 2026-12-07: read or
   * clicked meanwhile, it showed no rows): { popup, list }, or null when it is not open.
   */
  async function workdayPromptStill(id) {
    let last = -1;
    for (let waited = 0; waited <= 1500; waited += 100) {
      const open = workdayPromptList(id);
      if (!open) return null;
      const height = Math.round(open.list.getBoundingClientRect().height);
      if (height >= 24 && height === last) return open;
      last = height;
      await pause(100);
    }
    return workdayPromptList(id);
  }
  /** The open list's group title ('' at its top level), or null when this box's Workday list is not open. */
  function workdayPromptTitle(id) {
    const open = workdayPromptList(id);
    if (!open) return null;
    return open.popup.querySelector('[data-automation-id="backButton"]')
      ? cleanText(open.popup.querySelector('[data-automation-id="promptTitle"]')?.textContent || '') : '';
  }
  const workdayRowText = (option) => cleanText(option?.getAttribute('data-automation-label') || option?.textContent || '');
  /**
   * Every row of the open list, scrolled through: { title, total, items: [{ text, group }], partial }. A list of more
   * than `limit` rows is not scrolled (partial).
   */
  async function workdayPromptRead(id, limit = 60) {
    const open = await workdayPromptStill(id);
    if (!open) return null;
    const { list } = open;
    const total = Number(list.querySelector('[aria-setsize]')?.getAttribute('aria-setsize')) || 0;
    const seen = new Map();
    const collect = () => {
      for (const row of list.querySelectorAll('[data-automation-id="menuItem"]')) {
        const text = workdayRowText(row.querySelector('[data-automation-id="promptOption"]'));
        const node = row.querySelector('[data-uxi-widget-type="multiselectlistitem"]');
        if (text && !seen.has(text)) seen.set(text, { text, group: node?.getAttribute('data-uxi-multiselectlistitem-hassidecharm') === 'true' });
      }
    };
    collect();
    if (total <= limit) {
      const start = list.scrollTop;
      for (let step = 0; step < 20 && seen.size < total; step += 1) {
        const before = list.scrollTop;
        list.scrollTop = before + Math.max(32, list.clientHeight - 32);
        if (list.scrollTop === before) break;
        await pause(120);
        collect();
      }
      if (list.scrollTop !== start) {
        list.scrollTop = start;
        await pause(80);
      }
    }
    return { title: workdayPromptTitle(id) ?? '', total, items: [...seen.values()], partial: total > seen.size };
  }
  /** Where to click the open list's row with this exact text, or its back arrow ('back'); null when not reachable. */
  async function workdayPromptPoint(id, text) {
    const open = await workdayPromptStill(id);
    if (!open) return null;
    const reachable = (element, inside = element) => {
      const centre = element && centreOf(element, 'nearest');
      if (!centre) return null;
      if (element.ownerDocument !== document) return centre;
      const hit = deepElementFromPoint(centre.x, centre.y);
      return hit && inside.contains(hit) ? centre : null;
    };
    if (text === 'back') return reachable(open.popup.querySelector('[data-automation-id="backButton"]'));
    const { list } = open;
    const find = () => [...list.querySelectorAll('[data-automation-id="promptOption"]')].find((option) => workdayRowText(option) === text) || null;
    let option = find();
    // Not drawn: the list scrolled from its top until it shows (at most 20 views).
    if (!option && list.scrollTop > 0) {
      list.scrollTop = 0;
      await pause(120);
      option = find();
    }
    for (let step = 0; !option && step < 20; step += 1) {
      const before = list.scrollTop;
      list.scrollTop = before + Math.max(32, list.clientHeight - 32);
      if (list.scrollTop === before) break;
      await pause(120);
      option = find();
    }
    return option ? reachable(option, option.closest('[data-automation-id="menuItem"]') || option) : null;
  }

  /**
   * Whether this box's list says its search found nothing ("No options" in React Select, "No results",
   * "0 matches found" read aloud by Oracle): the search is answered, no need to wait for more.
   */
  const NOTHING_FOUND = /^(no (options|results?|matches|items|suggestions)( found)?|nothing found|0 (results|matches)( found)?|keine (ergebnisse|optionen))\.?$/i;
  function listSaysNothing(id) {
    const element = findField(id);
    if (!element) return false;
    const listId = element.getAttribute('aria-controls') || element.getAttribute('aria-owns');
    const own = listId ? element.getRootNode().getElementById?.(listId) : null;
    const box = ownBox(element) || element.parentElement;
    const places = [own, box, box?.parentElement].filter(Boolean);
    return places.some((place) => deepQuery(place, '*').some((node) => node.children.length === 0 && isShown(node) && NOTHING_FOUND.test(cleanText(node.textContent || ''))))
      // (Only one shown, 2026-12-04: Teamtailor keeps a hidden "No results found" live region in the page at all
      // times, so its place search was given up before Google's suggestions came.)
      || deepQuery(document, '[aria-live]').some((node) => isShown(node) && /^0 (results|matches)|no (results|matches)/i.test(cleanText(node.textContent || '')));
  }
  /**
   * Whether this box's list still says it is loading its matches ("Loading", "Searching…"): Enter then
   * empties some boxes (Lever's location, 2026-12-01), so it waits until the matches show.
   */
  const LIST_LOADING = /^(loading|searching|please wait)(\.{0,3}|…)$/i;
  function listLoading(id) {
    const element = findField(id);
    if (!element) return false;
    const listId = element.getAttribute('aria-controls') || element.getAttribute('aria-owns');
    const own = listId ? element.getRootNode().getElementById?.(listId) : null;
    const box = ownBox(element) || element.parentElement;
    const places = [own, box, box?.parentElement].filter(Boolean);
    return places.some((place) => deepQuery(place, '*').some((node) => node.children.length === 0 && isShown(node) && LIST_LOADING.test(cleanText(node.textContent || ''))));
  }

  /** The visible widget a site draws over a hidden select (jQuery nice-select), or null. */
  function selectWidget(select) {
    if (!select || isShown(select)) return null;
    const next = select.nextElementSibling;
    // (Also jQuery select2: the select marked select2-hidden-accessible, its face the container after it,
    // careers-page.com / Manatal 2026-12-04. Setting the select and sending "change" redraws the face.)
    const face = next && (/(^|\s)nice-select(\s|$)/.test(String(next.className || ''))
      || (next.classList.contains('select2-container') && select.classList.contains('select2-hidden-accessible'))
      // (And jQuery Chosen, softgarden 2026-12-04: its face the .chosen-container after the select, redrawn
      // on "chosen:updated".)
      || next.classList.contains('chosen-container'));
    return face && isShown(next) ? next : null;
  }
  /** A part of a select2 or Chosen face (its search box, its combobox) whose hidden select is the real question. */
  function insideSelect2Face(control) {
    const container = control.closest?.('.select2-container, .chosen-container');
    const select = container?.previousElementSibling;
    return Boolean(select?.tagName === 'SELECT' && !isShown(select)
      && (container.classList.contains('chosen-container') || select.classList.contains('select2-hidden-accessible')));
  }

  /** Whether a tick box is ticked now. */
  function findFieldChecked(id) {
    const element = findField(id);
    return Boolean(element && element.checked);
  }

  /** The text in the box itself, nothing around it ("+40" where the box shows "+40 Country code"). */
  function boxValue(id) {
    const element = findField(id);
    if (element && datePartOf(element)) return dateText(element);
    return element && 'value' in element ? String(element.value || '') : '';
  }
  /** Whether this box says its list is open now (aria-expanded on it or on its combobox). */
  function listOpen(id) {
    const element = findField(id);
    if (!element) return false;
    const owner = element.closest('[aria-expanded]');
    return (element.getAttribute('aria-expanded') || owner?.getAttribute('aria-expanded')) === 'true';
  }
  function suggestionTexts(id) {
    return suggestionElements(id).map(itemText).slice(0, 300);
  }
  /** The suggestion matching an answer: the same one, else the closest (exact: only the same one). */
  // Letters without their accents: a site's list spells a place its own way (Greenhouse's "Braşov, Romania" with
  // ş for the profile's "Brașov" with ș, 2026-12-07, and the right choice was never matched).
  function unaccent(text) {
    return String(text ?? '').normalize('NFKD').replace(/\p{M}+/gu, '');
  }
  function suggestionChoiceElement(id, value, exact = false) {
    const squash = (text) => unaccent(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    const entries = suggestionElements(id);
    if (exact) return entries.find((entry) => squash(itemText(entry)) === squash(value)) || null;
    // A skill (Workday's skills box): the same skill, or one holding its every word with at most two more
    // ("Python (Programming Language)"); never a related one ("AWS Elastic Kubernetes Service" for "AWS").
    if (workdaySkillsBox(findField(id))) {
      return entries.find((entry) => squash(itemText(entry)) === squash(value)) || closeSkillChoice(entries, value);
    }
    const first = String(value).split(',')[0].trim();
    return entries.find((entry) => squash(itemText(entry)) === squash(value))
      || selfAppliedChoice(entries.filter((entry) => closeChoice(itemText(entry), value)))
      || selfAppliedChoice(entries.filter((entry) => wordsOf(first).trim() && wordsOf(itemText(entry)).startsWith(wordsOf(first))))
      || selfAppliedChoice(entries.filter((entry) => closeChoice(itemText(entry), first)))
      || oneTypoChoice(entries, value, squash)
      || allWordsChoice(entries, value)
      || null;
  }
  // Several of the site's choices fit the answer ("LinkedIn - Contacted" and "LinkedIn - Job Posting", MDLZ's Workday
  // 2026-12-06: the first was taken): never one saying someone else contacted or referred the candidate when another
  // fits, and a job ad's first.
  const OTHERS_DID = /\b(contacted|recruiter|reached out|referr\w*|in-?mail|sourced|headhunt\w*|approached)\b/i;
  const JOB_AD = /\bjob\s*(post\w*|ad\w*|board|listing|site)|\bposting\b|\badvert\w*|\bcareers? (site|page|website)\b/i;
  function selfAppliedChoice(found) {
    if (found.length < 2) return found[0] || null;
    const own = found.filter((entry) => !OTHERS_DID.test(itemText(entry)));
    const pool = own.length ? own : found;
    return pool.find((entry) => JOB_AD.test(itemText(entry))) || pool[0];
  }
  // The answer's every word in a choice of the site's own wording (Workday's Field of Study: "Computer and
  // Information Science" for "Computer Science", 2026-12-06): an answer of two words or more, the choice with
  // the fewest words, only when no other is as short.
  const MINOR_WORDS = new Set(['and', 'of', 'the', 'in', 'for', 'with', 'to', 'a', 'an', 'or', '&']);
  /** Workday's skills box (its question block "formField-skills"). */
  function workdaySkillsBox(element) {
    return Boolean(element?.closest?.('[data-automation-id="formField-skills"]'));
  }
  // The skills chips QTS added on this page (squashed), kept while the page lives: Workday's own chips (from
  // its reading of the résumé) are not the candidate's answer.
  const ownSkillChips = new Set();
  /** The chips now in a Workday skills box that say one of QTS's skills, noted as QTS's. Returns how many. */
  function noteOwnChips(id, values = []) {
    const element = findField(id);
    const pills = element?.tagName === 'INPUT' && workdaySkillsBox(element) ? workdayPills(element) : null;
    if (!pills) return 0;
    let noted = 0;
    for (const value of [].concat(values)) {
      const at = pills.findIndex((pill) => squashAnswer(pill) === squashAnswer(value));
      const index = at >= 0 ? at : closeSkillIndex(pills, value);
      if (index >= 0) { ownSkillChips.add(squashAnswer(pills[index])); noted += 1; }
    }
    return noted;
  }
  /**
   * Where to click to remove one chip of a Workday skills box that QTS did not add and that is none of
   * QTS's skills (Workday's "Magento Go"): its ✕, or null when none is left. (Never called for a box the
   * Manager changed: see realSuggestionFill.)
   */
  function strangeChipDelete(id, values = []) {
    const element = findField(id);
    const container = element?.closest?.('[data-automation-id="multiSelectContainer"]');
    if (!container || !workdaySkillsBox(element)) return null;
    const chipText = (chip) => cleanText(chip.querySelector('[data-automation-id="promptOption"]')?.textContent || chip.getAttribute('aria-label') || '');
    for (const chip of container.querySelectorAll('[data-automation-id="selectedItem"]')) {
      const text = chipText(chip);
      if (!text || ownSkillChips.has(squashAnswer(text))) continue;
      if ([].concat(values).some((value) => squashAnswer(value) === squashAnswer(text) || closeSkillIndex([text], value) === 0)) continue;
      // (Its ✕ is marked aria-hidden, as decoration, so isShown never takes it, 2026-12-06: by what the screen
      // shows instead; scrolled to the middle, the page's fixed header covers the top edge; the spot must be it.)
      const charm = chip.querySelector('[data-automation-id="DELETE_charm"]');
      if (!charm?.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      const point = centreOf(charm);
      const hit = point ? document.elementFromPoint(point.x, point.y) : null;
      if (hit && (hit === charm || charm.contains(hit))) return { ...point, text };
    }
    return null;
  }
  /** The shortest shown skill holding the answer's every word, with at most two words more (one more for "Go"). */
  function closeSkillChoice(entries, value) {
    const at = closeSkillIndex(entries.map((entry) => itemText(entry)), value);
    return at >= 0 ? entries[at] : null;
  }
  // (2026-12-06: "AWS VPN" was taken for "AWS". Only the same skill in other words: its name with its own words
  // in brackets, "Python (Programming Language)", "Amazon Web Services (AWS)", or a maker's name in front,
  // "Microsoft Azure", "Apache Kafka".)
  const SKILL_MAKERS = /^(microsoft|amazon|aws|google|apache|hashicorp|oracle|ibm|red hat|atlassian|adobe|salesforce|sap)\s+/i;
  function closeSkillIndex(texts, value) {
    const squash = (text) => String(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    const wanted = squash(value);
    if (!wanted) return -1;
    const fits = (text) => {
      const whole = String(text).trim();
      if (squash(whole) === wanted) return true;
      const bracket = /^(.*?)\s*\(([^()]+)\)\s*$/.exec(whole);
      if (bracket && (squash(bracket[1]) === wanted || squash(bracket[2]) === wanted)) return true;
      const plainName = bracket ? bracket[1] : whole;
      return SKILL_MAKERS.test(plainName) && squash(plainName.replace(SKILL_MAKERS, '')) === wanted;
    };
    const hits = texts.map((text, index) => ({ index, text: String(text) })).filter(({ text }) => fits(text));
    return hits.sort((one, other) => one.text.length - other.text.length)[0]?.index ?? -1;
  }
  function allWordsChoice(entries, value) {
    const at = allWordsIndex(entries.map((entry) => itemText(entry)), value);
    return at >= 0 ? entries[at] : null;
  }
  /** allWordsChoice on texts: the index of the text holding every word of the answer, or -1. */
  function allWordsIndex(texts, value) {
    const split = (text) => wordsOf(text).trim().split(/\s+/).filter(Boolean);
    const wanted = split(value).filter((word) => word.length >= 3 && !MINOR_WORDS.has(word));
    if (wanted.length < 2) return -1;
    const holding = texts.map((text, index) => ({ index, words: split(text) }))
      .filter(({ words }) => wanted.every((word) => words.includes(word)))
      .sort((one, other) => one.words.length - other.words.length);
    if (!holding.length || (holding[1] && holding[1].words.length === holding[0].words.length)) return -1;
    return holding[0].index;
  }
  // A site's own misspelling of the answer (Palo Alto's Workday lists "Linkedln", a small L for the I,
  // 2026-12-06): one letter more, less or different, in an answer of 6 letters or more, and only when
  // exactly one shown choice is that close.
  function oneTypoChoice(entries, value, squash) {
    const wanted = squash(value);
    if (wanted.length < 6) return null;
    const close = entries.filter((entry) => oneEditApart(squash(itemText(entry)), wanted));
    return close.length === 1 ? close[0] : null;
  }
  /** Whether two squashed texts differ by at most one letter (more, less or different). */
  function oneEditApart(a, b) {
    if (a === b || Math.abs(a.length - b.length) > 1) return a === b;
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
    if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
    return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
  }
  /**
   * The choices a Workday prompt box holds (its pills: "Linkedln", "Romania (+40)"), or null for any other
   * box. Its pills are its value, never suggestions to click (2026-12-06: a pill was clicked as a choice).
   */
  function workdayPills(element) {
    const container = element?.closest?.('[data-automation-id="multiSelectContainer"]');
    if (!container) return null;
    return [...container.querySelectorAll('[data-automation-id="selectedItem"]')]
      .map((pill) => cleanText(pill.querySelector('[data-automation-id="promptOption"]')?.textContent
        || String(pill.getAttribute('aria-label') || '').replace(/,\s*press delete to clear value\.?$/i, '')))
      .filter(Boolean);
  }
  /** The suggestion matching an answer, with where to click it: the same one, else the closest. */
  function suggestionChoiceBox(id, value, exact = false) {
    /**
     * Where a click really lands on the choice: what the screen shows at its centre must be the choice
     * (a sticky header or another copy of the list can sit there). Moved into view the least first, then
     * to the middle; null when neither shows it.
     */
    const reachable = (entry) => {
      // Never scrolled to the middle: a page scroll closes some open lists (Oracle's).
      for (const block of ['nearest']) {
        const centre = centreOf(entry, block);
        if (!centre) continue;
        if (entry.ownerDocument !== document) return centre;
        const hit = deepElementFromPoint(centre.x, centre.y);
        // The choice itself (or something inside it), never a wrapper around the box and its list.
        if (hit && (hit === entry || entry.contains(hit))) return centre;
      }
      return null;
    };
    // exact: the whole list shows (nothing typed yet), so only the same choice, never a close one.
    const choice = suggestionChoiceElement(id, value, exact);
    const centre = choice && reachable(choice);
    return centre ? { ...centre, text: itemText(choice) } : null;
  }

  /** The element shown at a point, inside shadow roots too. */
  function deepElementFromPoint(x, y) {
    let hit = document.elementFromPoint(x, y);
    while (hit?.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    return hit;
  }

  /** Empties a text box Apply does not answer, so nothing someone else typed there is sent. */
  function clearField(id) {
    const element = findField(id);
    // (A date in parts takes only key presses: never emptied from here.)
    if (!element || element.readOnly || element.disabled || !element.value || datePartOf(element)) return false;
    setNativeValue(element, '');
    element.dispatchEvent(new Event('blur', { bubbles: true }));
    return !element.value;
  }

  /**
   * This box's suggestion matching what was typed: only from the list the box names, or from
   * suggestions that appeared since typing began (markShownChoices before it). Another field's
   * list left open is never used. Matched by whole words: "Warsaw" finds "Warsaw, Masovian…".
   */
  function pickSuggestion(element, typed) {
    const listId = element.getAttribute('aria-controls') || element.getAttribute('aria-owns');
    const ownList = listId ? (element.getRootNode().getElementById?.(listId) || null) : null;
    const entries = allElements().filter((entry) => isShown(entry) && !entry.contains(element) && (
      entry.getAttribute('role') === 'option'
      || /(^|\s)(pac-item|dropdown-location|location-result|autocomplete-item|suggestion)/i.test(entry.className || '')
    )).filter((entry) => (ownList ? ownList.contains(entry) : !entry.hasAttribute(SEEN_ATTRIBUTE)));
    const first = typed.split(',')[0].trim();
    return entries.find((entry) => wordsOf(first).trim() && wordsOf(itemText(entry)).startsWith(wordsOf(first)))
      || entries.find((entry) => closeChoice(itemText(entry), typed))
      || null;
  }

  /**
   * The site's complaint about one field right after it was filled: the field marked invalid, or an
   * error message in its question block. '' when the site accepted it.
   */
  /**
   * One question in ONE trip (they were three: is it a suggestion box, fill it, did the site complain):
   * fills the box and reads the site's reaction a moment later. A suggestion box is not filled here
   * ({ suggest: true }): it gets Chrome's real input from the service worker, as before.
   * { suggest } | { result } | { result, issue, unanswered }.
   */
  async function fillAndInspect(id, value, field) {
    if (managerEditedSince({ ...field, id })) return { result: { preserved: true } };
    if (value != null && typeof value !== 'boolean' && suggestionBox(id)) return { suggest: true };
    const result = await fillField(id, value, null, field);
    // Turned out to be a search box while typing: the worker searches and picks with real input.
    if (result?.suggest) return { suggest: true };
    if (!result?.ok) return { result };
    // About the time the next trip used to take: a site that checks on change has shown its message.
    await sleep(60);
    const issue = fieldIssue(id);
    return { result, issue, unanswered: issue ? isUnanswered({ ...(field || {}), id }) : false };
  }

  /**
   * Several plain answers at once (2026-11-29): each one written by fillField exactly as fillAndInspect
   * does, without a trip back to the extension between them, then ONE short wait and every box read
   * back. entries: [{ id, value, field, onlyEmpty }]. Returns { [id]: { result, issue, unanswered } |
   * { skipped } | { suggest } | { error } }; anything not plainly taken is filled one by one afterwards.
   */
  async function fillAndInspectMany(entries) {
    const out = {};
    for (const { id, value, field, onlyEmpty } of entries || []) {
      try {
        const entry = { ...(field || {}), id };
        if (onlyEmpty && !isUnanswered(entry)) { out[id] = { skipped: true }; continue; }
        if (managerEditedSince(entry)) { out[id] = { result: { preserved: true } }; continue; }
        if (value != null && typeof value !== 'boolean' && suggestionBox(id)) { out[id] = { suggest: true }; continue; }
        // quick: no wait per box for messages; the one wait below covers them all.
        const result = await fillField(id, value, null, field, { quick: true });
        out[id] = result?.suggest ? { suggest: true } : { result };
        // (2026-12-01) The page draws each answer before the next box is filled: a form that keeps all its
        // answers in one store and builds each change from its last drawing kept only the last of several
        // answers given in one go (Elastic's lists; some sites' text boxes too).
        if (entries.length > 1) await pause(20);
      } catch (error) {
        out[id] = { error: String(error?.message || error).slice(0, 160) };
      }
    }
    // One wait for all: a site that checks on change has shown its messages.
    await sleep(120);
    for (const { id, field } of entries || []) {
      const entry = out[id];
      if (!entry?.result?.ok) continue;
      entry.issue = fieldIssue(id);
      entry.unanswered = entry.issue ? isUnanswered({ ...(field || {}), id }) : false;
    }
    return out;
  }

  // A watcher on the form (2026-11-29): from the moment QTS read the questions, it counts questions that
  // appear or go, so after filling QTS knows without reading the whole page again whether anything new
  // showed up ("If yes, explain…"). QTS's own panels are never counted.
  // (Also dropdown buttons, 2026-11-29: Workday's "Select One" questions are buttons; a Languages entry
  // added by a fill brings "Language" and "Overall" as buttons only, and they were never read.)
  const WATCHED_CONTROLS = 'input:not([type="hidden"]), select, textarea, [role="combobox"], [role="radiogroup"], [role="listbox"], [role="radio"], [role="checkbox"], [role="switch"], [contenteditable="true"], button[aria-haspopup], [role="button"][aria-haspopup]';
  let formWatch = null;
  function watchForm() {
    formWatch?.observer.disconnect();
    const state = { added: 0, removed: 0, changedAt: Date.now(), href: location.href };
    const control = (node) => node?.nodeType === 1 && !QTS_UI_HOSTS.some((name) => node.closest?.(`[${name}]`))
      && (node.matches(WATCHED_CONTROLS) || Boolean(node.querySelector(WATCHED_CONTROLS)));
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) if (control(node)) state.added += 1;
        for (const node of record.removedNodes) if (node?.nodeType === 1 && (node.matches?.(WATCHED_CONTROLS) || node.querySelector?.(WATCHED_CONTROLS))) state.removed += 1;
      }
      state.changedAt = Date.now();
    });
    observer.observe(document.documentElement, { subtree: true, childList: true });
    formWatch = { observer, state };
    return true;
  }
  /**
   * What changed since watchForm (or the last call): { added, removed, addressChanged }, once the page has
   * been quiet for quietMs (at least quietMs, at most maxMs). null when nothing is watching.
   */
  async function formChanges({ quietMs = 250, maxMs = 1200 } = {}) {
    if (!formWatch) return null;
    const started = Date.now();
    while (Date.now() - started < maxMs && (Date.now() - started < quietMs || Date.now() - formWatch.state.changedAt < quietMs)) await sleep(50);
    const { added, removed, href } = formWatch.state;
    formWatch.state.added = 0;
    formWatch.state.removed = 0;
    return { added, removed, addressChanged: location.href !== href };
  }

  /**
   * A site's "This field is required" left under a box that holds its answer (2026-11-30, Greenhouse's
   * dropdowns): many forms check a box again only when it loses focus, and a choice set through the
   * list's own code never focused it, so the message stayed until the Manager clicked the box. The box is
   * focused and left again, as a person's click and Tab do; the site then checks it again. The message the
   * box shows after that, '' when none.
   */
  async function touchField(id) {
    const element = findField(id);
    if (!element) return '';
    const target = element.matches('input, textarea, select, button, [tabindex]')
      ? element
      : element.querySelector('input:not([type="hidden"]), textarea, select, button, [tabindex]') || element;
    target.focus?.({ preventScroll: true });
    target.dispatchEvent(new FocusEvent('focusin', { bubbles: true, composed: true }));
    await pause(60);
    target.blur?.();
    target.dispatchEvent(new FocusEvent('focusout', { bubbles: true, composed: true }));
    target.dispatchEvent(new FocusEvent('blur', { composed: true }));
    await pause(200);
    return fieldIssue(id);
  }

  // A site's own "this is required" words under a box (the same words the background reads as such).
  const REQUIRED_ISSUE = /required|mandatory|cannot be (empty|blank)|wymagane|obowi[aą]zkowe|pflicht|obligatoire|obligatorio|obbligatorio|obrigat[oó]rio/i;
  /**
   * At a step's end (2026-11-30): every box that holds an answer but still shows the site's "required"
   * message is touched once (touchField), so the site checks it again. How many were touched.
   */
  async function refreshRequiredMarks() {
    let touched = 0;
    for (const field of scanForm()) {
      if (touched >= 30) break;
      if (field.hidden || field.disabled || field.kind === 'file' || isUnanswered(field)) continue;
      if (!REQUIRED_ISSUE.test(fieldIssue(field.id) || '')) continue;
      await touchField(field.id);
      touched += 1;
    }
    return touched;
  }

  function fieldIssue(id) {
    const element = findField(id);
    if (!element) return '';
    const block = element.matches('input[type="file"], [' + DROP_ATTRIBUTE + ']') ? uploadScope(element) : blockQuestion(element).block;
    // Inside page components too: a component shows its own field's error in its shadow root.
    // (Never a success notice in an alert region: Workday's "Andrei Sava.pdf successfully uploaded" was read as
    // the skills box's and the résumé's error, 2026-12-06.)
    const message = deepQuery(block, '[role="alert"], [class*="error" i], [class*="invalid" i]')
      .filter((node) => errorMarked(node) && isShown(node) && !node.contains(element) && textOf(node) && textOf(node).length < 300
        && !SUCCESS_NOTICE.test(textOf(node)))
      .map(textOf)[0];
    if (message) return message;
    // The marks CSS-in-JS sites use (2026-11-29: Workday's data-automation-id="errorMessage" with
    // generated classes was never read): looked for in the field's own box only, never another
    // question's, and only when the block shows such a mark at all.
    if (block?.querySelector?.('[data-automation-id*="error" i], [id*="error" i]')) {
      const own = ownQuestionBox(element);
      const marked = own !== element ? blockError(own) : '';
      if (marked) return marked;
    }
    // The error the box points to itself: aria-errormessage while it is marked invalid, or an error in
    // its aria-describedby ("This field is required").
    const root = element.getRootNode();
    const invalid = element.getAttribute('aria-invalid') === 'true';
    for (const [attribute, always] of [['aria-errormessage', invalid], ['aria-describedby', false]]) {
      for (const ref of String(element.getAttribute(attribute) || '').split(/\s+/).filter(Boolean)) {
        const node = root.getElementById?.(ref) || document.getElementById(ref);
        const text = node && isShown(node) ? textOf(node) : '';
        if (text && text.length < 300 && (always || ERROR_START.test(text) || DESCRIBED_ERROR.test(text))) return text;
      }
    }
    return invalid ? 'The site marks this answer as invalid.' : '';
  }

  // A notice that something went right ("Andrei Sava.pdf successfully uploaded"), never one saying it failed.
  const SUCCESS_NOTICE = {
    test: (text) => /\b(success(fully)?|uploaded|upload complete|saved)\b/i.test(text)
      && !/\b(fail\w*|error|not|unable|invalid|cannot|couldn['’]?t|could not)\b/i.test(text),
  };
  // An error a box's own description says (2026-11-29); help that only asks or explains ("Please enter
  // your name", "Must be a valid email") is none, since it is shown all the time.
  const DESCRIBED_ERROR = /\b(is required|is mandatory|cannot be (empty|blank)|is (not valid|invalid)|invalid (format|value|email|phone|date|number))\b/i;

  /** A field's own box: the largest one around it that holds no other question (2026-11-29). */
  function ownQuestionBox(element) {
    const group = element.tagName === 'INPUT' && ['radio', 'checkbox'].includes(element.type) ? new Set(controlsOfGroup(element)) : null;
    let own = element;
    for (let node = element.parentElement, depth = 0; node && depth < 6 && node !== document.body; node = node.parentElement, depth += 1) {
      const other = [...node.querySelectorAll(`${FIELD_CONTROLS}, button[aria-haspopup], [role="button"][aria-haspopup]`)]
        .some((control) => control !== element && !element.contains(control) && !control.contains(element) && !group?.has(control) && control.type !== 'hidden' && isShown(control));
      if (other) break;
      own = node;
    }
    return own;
  }

  // For real clicks (the service worker's debugger input), which some dropdowns require: Greenhouse's
  // React Select and BambooHR's menus ignore simulated events.

  function centreOf(element, block = 'center') {
    // Instant: a page with smooth scrolling would still be moving when the position is measured.
    // A choice in an open list: block 'nearest' (an item in view is not moved; a page scroll closes
    // some lists, Oracle's cx-select among them).
    if (block === 'upper') {
      // A list's box near the top of the screen, so the list it opens has room below it.
      element.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'instant' });
      const top = element.getBoundingClientRect().top;
      const wanted = Math.round(innerHeight * 0.22);
      if (Math.abs(top - wanted) > 8) element.ownerDocument?.defaultView?.scrollBy?.({ top: top - wanted, behavior: 'instant' });
    } else element.scrollIntoView({ block, inline: 'nearest', behavior: 'instant' });
    const box = element.getBoundingClientRect();
    if (!box.width || !box.height) return null;
    // Inside a frame its box is measured from the frame: the frames' own places are added.
    let [left, top] = [box.left, box.top];
    for (let frame = element.ownerDocument?.defaultView?.frameElement; frame; frame = frame.ownerDocument?.defaultView?.frameElement) {
      const outer = frame.getBoundingClientRect();
      left += outer.left + frame.clientLeft;
      top += outer.top + frame.clientTop;
    }
    const x = Math.round(left + box.width / 2);
    const y = Math.round(top + box.height / 2);
    // A real click lands where the screen shows it; off the screen it would hit something else.
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return null;
    return { x, y };
  }

  /**
   * The box drawn around a field's input (React Select's "control"), only when it holds this field
   * alone: a page's "form-control" wrapper around several questions is not it, and clicking its
   * centre would land on another question.
   */
  function ownBox(element) {
    const box = element.closest('[class*="control" i]');
    return box && box !== element && holdsOnly(box, element) ? box : null;
  }

  /** Whether a box holds no field but this one (helper inputs a page hides do not count). */
  function holdsOnly(box, element) {
    return ![...box.querySelectorAll('input, textarea, select, [role="combobox"]')]
      .some((other) => other !== element && other.type !== 'hidden' && !other.closest('[aria-hidden="true"]'));
  }

  /** Where to click to open a field: its centre on screen after scrolling it into view. */
  function boxOf(id) {
    const element = findField(id);
    if (!element) return null;
    // React Select's input is a sliver inside its box; the box is what a person clicks.
    const target = isTypedList(element)
      ? ownBox(element) || element
      : element;
    // A box that opens a list (Oracle's cx-select, React Select…) goes near the top of the screen.
    const opensList = isTypedList(element) || element.getAttribute('role') === 'combobox' || element.getAttribute('aria-haspopup') === 'listbox';
    return centreOf(target, opensList ? 'upper' : 'center');
  }

  /** The element that has the cursor, inside shadow roots too. */
  function focusedElement() {
    let active = document.activeElement;
    // Into page components and frames from the same site.
    for (;;) {
      if (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
      else if (active?.tagName === 'IFRAME' && frameDocument(active)?.activeElement) active = frameDocument(active).activeElement;
      else return active;
    }
  }

  /**
   * Whether the cursor is in this field (or what it typed into belongs to it), putting it there when a
   * click did not. Real key presses go wherever the cursor is, so nothing is typed until this is true.
   */
  function cursorInField(id) {
    const element = findField(id);
    if (!element) return false;
    // (A Workday chips box: only its input itself. Its chip list sits over the input once it holds chips, a
    // click there focuses the list, and typing went nowhere, 2026-12-06.)
    const chipsBox = element.tagName === 'INPUT' && Boolean(workdayPills(element));
    const inField = () => {
      const active = focusedElement();
      if (chipsBox) return active === element;
      return Boolean(active) && (active === element || element.contains(active) || Boolean(ownBox(element)?.contains(active)));
    };
    if (!inField()) element.focus?.();
    return inField();
  }

  /** The choices an open list shows, by role or by the class names list libraries use. */
  function shownChoices() {
    return allElements().filter((element) => isShown(element) && textOf(element) && (
      POPUP_ITEM.test(element.getAttribute('role') || '')
      || (element.tagName === 'LI' && element.closest('[role="listbox"], [role="menu"]'))
      || /(^|[\s_-])(option|menu-?item|dropdown-?item|select-?item)([\s_-]|$)|(^|\s)(pac-item|dropdown-location|location-result|autocomplete-item|suggestion)/i.test(String(element.className || ''))
      // An Alpine list's items (PeopleForce: [data-select-menu] [data-value][data-text], 2026-12-04).
      || (element.hasAttribute('data-text') && element.hasAttribute('data-value') && element.closest('[data-select-menu]'))
      // Oracle Candidate Experience's cx-select items.
      || /(^|\s)[\w-]*select__list-item-container(\s|$)/i.test(String(element.className || ''))
      // SmartRecruiters' city search items.
      || /(^|\s)[\w-]*autocomplete[\w-]*-option(\s|$)/i.test(String(element.className || ''))
    )).filter((element, index, all) => !all.some((other, otherIndex) => otherIndex !== index && element.contains(other) && textOf(other) === textOf(element)));
  }

  /** Marks the choices showing before a list is opened, so only the list's own are used after. */
  function markShownChoices() {
    // Marks from an earlier look are cleared: a list hidden then shown again counts as new.
    for (const element of allElements()) if (element.hasAttribute(SEEN_ATTRIBUTE)) element.removeAttribute(SEEN_ATTRIBUTE);
    for (const element of shownChoices()) element.setAttribute(SEEN_ATTRIBUTE, '1');
    return true;
  }

  /**
   * The opened list's choices: inside the list the field names (React Select's own listbox) when it
   * has one, else those that appeared since markShownChoices, else any popup items.
   */
  /**
   * A plain <button> list whose open panel follows it, its choices plain buttons too (Billennium's Contract
   * Type, 2026-12-04: no roles, no option classes; "Select All" / "Clear All" are no choices). null when not.
   */
  function panelChoices(trigger) {
    if (trigger?.tagName !== 'BUTTON' || !trigger.nextElementSibling || !isShown(trigger.nextElementSibling)) return null;
    const own = [...trigger.nextElementSibling.querySelectorAll('button, [role="button"]')]
      .filter((button) => isShown(button) && textOf(button) && !/^(select|clear|deselect) all$|^(done|apply|close|ok|cancel)$/i.test(textOf(button).trim()));
    return own.length >= 2 ? own : null;
  }
  function openedChoices(id) {
    const input = id ? findField(id) : null;
    const panel = panelChoices(input);
    if (panel) return panel;
    const ownList = input?.tagName === 'INPUT' ? listFor(input, shownListboxes()) : null;
    const choices = shownChoices();
    if (ownList) {
      const inside = choices.filter((element) => ownList.contains(element));
      if (inside.length) return inside;
    }
    const fresh = choices.filter((element) => !element.hasAttribute(SEEN_ATTRIBUTE));
    return fresh.length ? fresh : choices.filter((element) => POPUP_ITEM.test(element.getAttribute('role') || ''));
  }

  /**
   * How many choices of THIS list show now (2026-11-29): inside the list the field names, else those that
   * appeared since markShownChoices; never the popup items already there before (openedChoices' last
   * fallback), so a list still loading is not taken as open.
   */
  function freshChoiceCount(id) {
    const input = id ? findField(id) : null;
    const ownList = input?.tagName === 'INPUT' ? listFor(input, shownListboxes()) : null;
    const choices = shownChoices();
    const inside = ownList ? choices.filter((element) => ownList.contains(element)) : [];
    return (inside.length ? inside : choices.filter((element) => !element.hasAttribute(SEEN_ATTRIBUTE)))
      .filter((element) => itemText(element)).length;
  }

  function shownChoiceTexts(id) {
    // A search list's prompts ("Type to search", "No options") are not choices.
    return [...new Set(openedChoices(id).map(itemText).filter(Boolean))]
      .filter((text) => !/^(no options|no results|no matches|nothing found|no items|type to search|start typing|loading\.*|search\.*)$/i.test(text) && !/^type .* to search/i.test(text))
      .slice(0, 300);
  }

  /** A text's words, spaced, so "UK" is found in "UK (United Kingdom)" but never in "Ukraine". Accents aside. */
  const wordsOf = (text) => ` ${unaccent(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
  /** The same words, case and punctuation aside ("Romania" and "romania "); never two empty texts. */
  const sameWords = (one, other) => wordsOf(one).trim() !== '' && wordsOf(one) === wordsOf(other);

  /**
   * Whether a choice holds the answer's whole words: "Poland" in "Poland +48", "Associate" in
   * "Associate's degree", and "Warsaw, Poland" in "Warsaw, Masovian Voivodeship, Poland" (each part).
   */
  function closeChoice(choice, answer) {
    const words = wordsOf(choice);
    const has = (part) => wordsOf(part).trim() && words.includes(wordsOf(part));
    const parts = String(answer).split(',').filter((part) => part.trim());
    return has(answer) || (parts.length > 1 && parts.every(has));
  }

  /**
   * The opened list's choice matching an answer, with where to click it. exact: only the same
   * choice (case and punctuation aside), for a whole list that nothing typed has narrowed.
   */
  // The answer's own option in a list just opened (2026-11-29), whatever the site calls its options (no
  // role, no "option" class: plain elements). Before the list opens, markAnswerTargets marks every element
  // already showing the answer's text (a label, a summary, the question itself); after, answerOptionBox
  // takes the element that NEWLY shows exactly that text, nearest to the field. Only the exact text counts.
  const PRE_ATTRIBUTE = 'data-qts-apply-pre';
  const squashAnswer = (text) => unaccent(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  function answerTextElements(target) {
    return allElements().filter((element) => {
      if (element.matches('input, textarea, select, option, label, legend, h1, h2, h3, h4, h5, h6, script, style')) return false;
      const raw = element.textContent || '';
      if (!raw || raw.length > target.length * 3 + 40 || !isShown(element)) return false;
      if (squashAnswer(itemText(element)) !== target) return false;
      // The innermost element holding the text (not every wrapper around it).
      return ![...element.children].some((child) => squashAnswer(child.textContent || '') === target);
    });
  }
  function markAnswerTargets(value) {
    for (const element of allElements()) if (element.hasAttribute(PRE_ATTRIBUTE)) element.removeAttribute(PRE_ATTRIBUTE);
    const target = squashAnswer(value);
    if (!target) return 0;
    const found = answerTextElements(target);
    for (const element of found) element.setAttribute(PRE_ATTRIBUTE, '1');
    return found.length;
  }
  function answerOptionElement(id, value) {
    const target = squashAnswer(value);
    const field = id ? findField(id) : null;
    if (!target || !field) return null;
    const near = field.getBoundingClientRect();
    const found = answerTextElements(target)
      .filter((element) => !element.hasAttribute(PRE_ATTRIBUTE) && !element.contains(field) && !field.contains(element));
    if (!found.length) return null;
    const distance = (element) => {
      const box = element.getBoundingClientRect();
      return Math.abs(box.top - near.bottom) + Math.abs(box.left - near.left) / 10;
    };
    return found.sort((one, other) => distance(one) - distance(other))[0];
  }
  function answerOptionBox(id, value) {
    const best = answerOptionElement(id, value);
    const centre = best && centreOf(best, 'nearest');
    return centre ? { ...centre, text: itemText(best) } : null;
  }

  function choiceElement(value, id, exact = false) {
    const squash = (text) => String(text).toLowerCase().replace(/[^a-z0-9À-ɏ]+/g, '');
    const target = squash(value);
    const choices = openedChoices(id);
    if (exact) return choices.find((element) => squash(itemText(element)) === target) || null;
    return choices.find((element) => squash(itemText(element)) === target)
      || choices.find((element) => closeChoice(itemText(element), value))
      // "Warsaw" (the part typed) in Lever's "Warsaw, Warszawa, Mazowieckie, POL".
      || choices.find((element) => closeChoice(itemText(element), String(value).split(',')[0]))
      || levelChoice(choices, value)
      || null;
  }
  /**
   * A language level in the list's own grouping (2026-12-01, Workable: "C1(Fluent)" against "C2 / C1",
   * "B2", "B1"): the one option naming the same CEFR level. Only for a short answer that names one level.
   */
  function levelChoice(choices, value) {
    const text = String(value ?? '');
    const levels = text.length <= 40 ? [...new Set((text.match(/\b[abc][12]\b/gi) || []).map((level) => level.toUpperCase()))] : [];
    if (levels.length !== 1) return null;
    const names = (element) => new RegExp(`(^|[^A-Za-z0-9])${levels[0]}([^0-9+]|$)`, 'i').test(itemText(element));
    const matching = choices.filter(names);
    return matching.length === 1 ? matching[0] : null;
  }
  /**
   * The matching choice of an open list that a real click cannot reach: drawn in a fixed pop-up partly off
   * the screen (HiBob's currency list opening upwards past the top, 2026-12-04, where scrolling cannot help).
   * Pressed inside the page; its text, or '' when there is none such.
   */
  function pressOffscreenChoice(values, id, exact = false) {
    for (const value of [].concat(values)) {
      const choice = choiceElement(value, id, exact);
      if (!choice) continue;
      if (choiceBox(value, id, exact)) return '';
      pressInPage(choice);
      return itemText(choice);
    }
    return '';
  }
  function choiceBox(value, id, exact = false) {
    const choice = choiceElement(value, id, exact);
    // A choice out of view inside a long list (kake.co's 246 countries, 2026-12-01): scrolled into view in
    // the list's own box only. Scrolling the page closed the list before the click.
    let scrolled = false;
    for (let box = choice?.parentElement, depth = 0; box && depth < 6; box = box.parentElement, depth += 1) {
      if (box.scrollHeight <= box.clientHeight + 4 || !/auto|scroll/.test(getComputedStyle(box).overflowY)) continue;
      const item = choice.getBoundingClientRect();
      const frame = box.getBoundingClientRect();
      if (item.top < frame.top || item.bottom > frame.bottom) box.scrollTop += item.top - frame.top - (frame.height - item.height) / 2;
      scrolled = true;
      break;
    }
    const centre = choice && centreOf(choice, scrolled ? 'nearest' : 'center');
    return centre ? { ...centre, text: itemText(choice) } : null;
  }

  // ---- Inside the page first (2026-11-30, the Manager's choice) ----
  // A site-made list or a search box is first answered with events sent inside the page, no real mouse
  // or keys: opened, its option clicked, and read back as after real input. Only a pick the site really
  // took counts (the box shows it AND the list closed; for a tag box, the chip). Not taken (the site
  // ignores events from a script, or no option showed): the list is closed, the text put in removed,
  // and the caller goes on with real input exactly as before. Nothing is ever typed into a list's own
  // search box here (what broke a list before, 2026-11-29).
  function pressInPage(element) {
    const box = element.getBoundingClientRect();
    const at = {
      bubbles: true, cancelable: true, composed: true, view: window, button: 0,
      clientX: box.left + box.width / 2, clientY: box.top + Math.min(box.height / 2, 12),
    };
    const pointer = { ...at, pointerId: 1, pointerType: 'mouse', isPrimary: true };
    element.dispatchEvent(new PointerEvent('pointerover', pointer));
    element.dispatchEvent(new MouseEvent('mouseover', at));
    element.dispatchEvent(new PointerEvent('pointerdown', { ...pointer, buttons: 1 }));
    element.dispatchEvent(new MouseEvent('mousedown', { ...at, buttons: 1 }));
    if (element.matches?.('input, textarea, select, button, [tabindex]')) element.focus?.({ preventScroll: true });
    element.dispatchEvent(new PointerEvent('pointerup', pointer));
    element.dispatchEvent(new MouseEvent('mouseup', at));
    element.dispatchEvent(new MouseEvent('click', { ...at, detail: 1 }));
  }
  const IN_PAGE_KEYS = {
    Enter: { key: 'Enter', code: 'Enter', keyCode: 13, which: 13 },
    Escape: { key: 'Escape', code: 'Escape', keyCode: 27, which: 27 },
  };
  function keyInPage(element, key, types = ['keydown', 'keyup']) {
    const known = IN_PAGE_KEYS[key];
    const upper = String(key).toUpperCase();
    const init = known || { key, code: /^[A-Z]$/.test(upper) ? `Key${upper}` : /^[0-9]$/.test(key) ? `Digit${key}` : '', keyCode: upper.charCodeAt(0), which: upper.charCodeAt(0) };
    for (const type of types) element.dispatchEvent(new KeyboardEvent(type, { ...init, bubbles: true, cancelable: true, composed: true }));
  }
  /** Whether a box holds a picked choice the way the real-input path reads it back. */
  function holdsPick(id, text) {
    const squash = (value) => String(value).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    const picked = squash(text);
    const held = squash(shownValue(id));
    if (held && picked && (held.includes(picked) || (held.length >= 2 && picked.includes(held)))) return true;
    if (choiceShown(id, text)) return true;
    const own = squash(boxValue(id));
    return own.length >= 2 && (own === picked || picked.startsWith(own));
  }
  /**
   * Whether the list a pick came from is gone: the option no longer shown, or a list that says whether it
   * is open (aria-expanded) saying closed. (A box without that mark is never taken as closed by itself: a
   * search box already holds the typed text, which matches its option even when the click was ignored.)
   */
  function pickClosedList(id, option) {
    if (!option.isConnected || !isShown(option)) return true;
    const element = findField(id);
    const marked = Boolean(element && (element.hasAttribute("aria-expanded") || element.closest("[aria-expanded]")));
    return marked && !listOpen(id);
  }
  async function closeListInPage(id, element, target) {
    if (!listOpen(id) && !freshChoiceCount(id)) return;
    keyInPage(element, 'Escape');
    await pause(80);
    if (listOpen(id)) pressInPage(target);
  }

  /**
   * A site-made list answered inside the page: opened with a click sent in the page and its option
   * clicked the same way. texts: the answer, then its other wordings (each only exactly). exact: only the
   * same choice (a searchable list, whose whole list shows). { ok, text } | { ok: false, reason, host }.
   */
  async function pickListInPage(id, texts, exact = false, multiple = false) {
    const host = location.host;
    const element = findField(id);
    if (!element || !isShown(element) || element.disabled) return { ok: false, reason: 'not shown', host };
    const wordings = [].concat(texts).map((text) => String(text ?? '').trim()).filter(Boolean).slice(0, 8);
    if (!wordings.length) return { ok: false, reason: 'no answer', host };
    const target = isTypedList(element) ? ownBox(element) || element : element;
    markShownChoices();
    markAnswerTargets(wordings[0]);
    if (!listOpen(id)) pressInPage(target);
    let option = null;
    for (let waited = 0; waited <= 700 && !option; waited += 50) {
      option = choiceElement(wordings[0], id, exact) || answerOptionElement(id, wordings[0])
        || wordings.slice(1).map((text) => choiceElement(text, id, true)).find(Boolean) || null;
      if (!option) await pause(50);
    }
    // A list slower than 0.7 s to show its choices (Workday's Degree, 2026-12-06: ~1 s): up to 0.6 s more for
    // them, looked at once more, and then closed (left open, the real click after would close it instead).
    for (let waited = 0; !option && waited < 600 && !freshChoiceCount(id); waited += 100) await pause(100);
    if (!option) {
      option = choiceElement(wordings[0], id, exact) || answerOptionElement(id, wordings[0])
        || wordings.slice(1).map((text) => choiceElement(text, id, true)).find(Boolean) || null;
    }
    if (!option) {
      await closeListInPage(id, element, target);
      return { ok: false, reason: 'no option showed', host };
    }
    const text = itemText(option);
    // A list taking several choices (2026-12-05, Teamtailor's tick menu) stays open after each pick, and a
    // second press unticks: a choice already ticked is left as it is; a pick counts once it shows ticked.
    const many = multiple || choiceMarkedChosen(option) || Boolean(option.closest?.('[role="menuitemcheckbox"], [aria-multiselectable="true"]'));
    if (many && choiceMarkedChosen(option)) {
      await closeListInPage(id, element, target);
      return { ok: true, text, host };
    }
    pressInPage(option);
    for (let waited = 0; waited < 600; waited += 50) {
      await pause(50);
      if (many && (choiceMarkedChosen(option) || (option.isConnected && holdsPick(id, text)))) {
        await closeListInPage(id, element, target);
        return { ok: true, text, host };
      }
      if (holdsPick(id, text) && pickClosedList(id, option)) return { ok: true, text, host };
    }
    await closeListInPage(id, element, target);
    // A menu that stays open after its pick and shows it as a chip, with no tick on the choice (Customertimes'
    // Nationalities, 2026-12-08): shown once the menu is closed = taken. Called "not taken", the real click after
    // it unticked the pick again. (Never a box that is typed in: its own text matches its option.)
    if (element.tagName !== 'INPUT' && !isTypedList(element) && holdsPick(id, text)) return { ok: true, text, host };
    return { ok: false, reason: 'not taken', host };
  }

  /**
   * A search or suggestion box answered inside the page: the whole text set at once as typed, then its
   * suggestion clicked in the page, or Enter sent in the page where the box searches or adds on Enter.
   * { ok, text } | { ok: false, reason, host }. Not taken: the box is emptied again.
   */
  async function suggestInPage(id, wanted) {
    const host = location.host;
    const element = findField(id);
    const text = String(wanted ?? '').trim();
    if (!element || element.tagName !== 'INPUT' || !isShown(element) || element.readOnly || element.disabled) return { ok: false, reason: 'not shown', host };
    if (!text) return { ok: false, reason: 'no answer', host };
    const squash = (value) => String(value).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    if (squash(shownValue(id)) === squash(text) && !listOpen(id)) return { ok: true, text, host };
    // A Workday box: real keys only (2026-12-06, Genesys: text set from the page is not its search, so the Enter
    // sent after it picked the list's highlighted item, "African-American Studies" for "Computer Science").
    if (workdayPills(element)) return { ok: false, reason: 'real input only', host };
    const target = isTypedList(element) ? ownBox(element) || element : element;
    markShownChoices();
    markAnswerTargets(text);
    pressInPage(target);
    element.focus?.({ preventScroll: true });
    // The whole text at once, as typed: the input event a typed text sends, with its last letter's key
    // press around it (a box that searches only on key presses).
    const last = [...text].pop() || '';
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    keyInPage(element, last, ['keydown', 'keypress']);
    if (setter) setter.call(element, text); else element.value = text;
    element.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: text }));
    keyInPage(element, last, ['keyup']);
    let entered = false;
    const enter = () => {
      if (entered) return;
      entered = true;
      guardImplicitSubmit(900);
      keyInPage(element, 'Enter', ['keydown', 'keypress', 'keyup']);
    };
    if (enterHint(id)) enter();
    let option = null;
    let reason = 'nothing showed';
    for (let waited = 0; waited < 2500 && !option; waited += 100) {
      await pause(100);
      option = suggestionChoiceElement(id, text) || answerOptionElement(id, text);
      if (option) break;
      if (entered && enterTook(id, text)) return { ok: true, text, host };
      const nothing = listSaysNothing(id);
      const shown = suggestionElements(id).length;
      if (!entered && (nothing || (!shown && waited >= 300))) { enter(); continue; }
      // The site shows nothing for text put in from the page (it reads only real keys): real input next.
      if (!shown && !listOpen(id) && waited >= 800) break;
      if (nothing && waited >= 900) { reason = 'nothing found'; break; }
    }
    if (option) {
      const picked = itemText(option);
      pressInPage(option);
      for (let waited = 0; waited < 600; waited += 50) {
        await pause(50);
        if (holdsPick(id, picked) && pickClosedList(id, option)) return { ok: true, text: picked, host };
      }
      reason = 'not taken';
    }
    // Not taken: the list closed and what was put in removed, so real input starts from an empty box.
    keyInPage(element, 'Escape');
    if (setter) setter.call(element, ''); else element.value = '';
    element.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'deleteContentBackward' }));
    await pause(50);
    return { ok: false, reason, host };
  }

  /**
   * Where to click one option of a radio or tick-box group (its label, or a styled role="radio"),
   * and whether it is now checked. For a real click when the site ignores simulated ones.
   */
  function optionOf(id, value) {
    const element = findField(id);
    if (!element) return null;
    const wanted = cleanText(value).toLowerCase();
    if (element.hasAttribute(RADIO_GROUP_ATTRIBUTE)) {
      return groupItems(element).find((entry) => itemText(entry).toLowerCase() === wanted) || null;
    }
    // (A radio without a name too, 2026-11-29: its own box's radios.)
    const control = element.name || element.type === 'radio' ? controlsOfGroup(element).find((entry) => choiceText(entry).toLowerCase() === wanted) : null;
    if (!control) return null;
    // The label is what a person clicks; a styled radio hides the input itself.
    return control.closest('label') || (control.id && control.getRootNode().querySelector?.(`label[for="${CSS.escape(control.id)}"]`)) || control;
  }

  function optionBox(id, value) {
    const option = optionOf(id, value);
    return option ? centreOf(option) : null;
  }

  function optionChecked(id, value) {
    const element = findField(id);
    if (!element) return false;
    if (element.hasAttribute(RADIO_GROUP_ATTRIBUTE)) {
      const option = optionOf(id, value);
      return Boolean(option && isChosen(option));
    }
    const wanted = cleanText(value).toLowerCase();
    return controlsOfGroup(element).some((entry) => entry.checked && choiceText(entry).toLowerCase() === wanted);
  }

  const PLACEHOLDER = new RegExp(String.raw`^(|-+|–|—|-+\s*none\s*-+|–?\s*select\s*–?|(${PLACEHOLDER_WORDS}).*)$`, 'i');
  // A placeholder in its frame (2026-11-29): "-- Select --", "[Select]", "— Please choose —", "(none)",
  // or nothing but dashes, dots, stars and arrows ("▼", "...").
  const PLACEHOLDER_FRAME = /^[\s\-–—_*.…\[\](){}<>«»▼▾⌄↓:|]+|[\s\-–—_*.…\[\](){}<>«»▼▾⌄↓:|]+$/g;
  /** Whether a shown text is a placeholder, not an answer. */
  function placeholderLike(text) {
    const raw = cleanText(text);
    if (PLACEHOLDER.test(raw)) return true;
    if (raw.length > 60) return false;
    const inner = raw.replace(PLACEHOLDER_FRAME, '');
    return !inner || PLACEHOLDER.test(inner) || (inner !== raw && /^none$/i.test(inner));
  }

  /**
   * Whether a native select shows its placeholder (2026-11-29): no value, a choice nobody can pick (a
   * disabled or hidden "Choose…"), a first option kept as a sentinel ("-1", "null"), or placeholder
   * words ("Selectați", "-- Select --").
   */
  function selectShowsPlaceholder(select) {
    const option = select.selectedOptions?.[0];
    return !select.value || !option || option.disabled || option.hidden
      || (option.index === 0 && /^(-1|null|select|undefined)$/i.test(String(option.value).trim()))
      || placeholderLike(optionText(option));
  }

  /**
   * What a list widget itself says about showing its placeholder, before any words are read
   * (2026-11-29): true (Radix's data-placeholder, an aria-placeholder shown, the hidden native select or
   * MUI's value box it keeps beside its button left empty), false (that select or box holds a choice),
   * null (the widget does not say).
   */
  function placeholderShownBy(element) {
    if (element.tagName === 'SELECT') return null;
    // A Selectize list (Traffit's, 2026-12-01): answered only when its box holds a chosen item. (Its box
    // also keeps the choices once opened, div.option with no role, which read as an answer.)
    const selectize = element.closest('.selectize-control');
    if (selectize) return !selectize.querySelector('.selectize-input > .item');
    const shown = textOf(element);
    const marked = element.getAttribute('data-placeholder');
    if (marked !== null && (marked === '' || cleanText(marked) === shown)) return true;
    const aria = cleanText(element.getAttribute('aria-placeholder') || '');
    if (aria && aria === shown) return true;
    for (let node = element.parentElement, depth = 0; node && depth < 2; node = node.parentElement, depth += 1) {
      const native = node.querySelector('input[class*="nativeInput" i]');
      if (native) return !String(native.value || '').trim();
      const selects = [...node.querySelectorAll('select')].filter((select) => !isShown(select));
      // (Only a select that is this widget's: no other list in the same box.)
      if (selects.length === 1 && !deepQuery(node, 'button[aria-haspopup], [role="combobox"], select').some((other) => other !== element && other !== selects[0]
        && !element.contains(other) && !other.contains(element) && isShown(other))) return selectShowsPlaceholder(selects[0]);
    }
    return null;
  }

  /** Whether a scanned field still has no answer, whatever kind it is. */
  function isUnanswered(field) {
    const element = findField(field.id);
    // (A question QTS no longer finds is not answered, 2026-11-29: the site redrew it or the page moved
    // on; read as answered, it dropped out of the panel's open list and "Needs you".)
    if (!element) return true;
    // A date in parts is answered only when every part shows a number ("MM/2016" is not).
    if (datePartOf(element)) return !dateComplete(element);
    if (element.hasAttribute(RADIO_GROUP_ATTRIBUTE)) return !groupItems(element).some(isChosen);
    if (field.kind === 'radio' || field.kind === 'checkbox-group') return !controlsOfGroup(element).some((control) => control.checked);
    if (field.kind === 'checkbox') return element.tagName === 'INPUT' ? !element.checked : element.getAttribute('aria-checked') !== 'true';
    if (isEditorHost(element)) return !textOf(element);
    // An upload: taken when the box or the site shows it (Loxo's <better-file-input> keeps the file in its own
    // part and empties the page's box, 2026-12-04: the panel listed an attached résumé as "left empty").
    if (field.kind === 'file' && element.matches?.('input[type="file"]')) return !uploadAccepted(field.id);
    // A slider still at its lowest value (Teamtailor's "How many years…?" starts at 0): not answered yet.
    if (element.tagName === 'INPUT' && element.type === 'range') return String(element.value) === String(element.min || 0) && !element.hasAttribute('data-qts-range-set');
    if (field.kind === 'select') return element.tagName === 'SELECT' ? selectShowsPlaceholder(element) : !element.value;
    if (field.kind === 'menu' || field.kind === 'combobox') {
      // (The widget's own signs first, then its words, frames and other languages too, 2026-11-29.)
      const structural = placeholderShownBy(element);
      if (structural !== null) return structural;
      const shown = shownValue(field.id).replace(/[×✕]/g, '').trim();
      return placeholderLike(shown);
    }
    // A Workday prompt box: answered by its pills, its own input stays empty (2026-12-06).
    const pills = element.tagName === 'INPUT' ? workdayPills(element) : null;
    // (Its skills box: answered only when every chip is one QTS added (or the Manager changed it). Workday's own
    // reading of the résumé put "Magento Go" there for "Go", 2026-12-06, also ~10 s after the upload, once
    // QTS had filled it: such a chip makes it unanswered, and the next round puts it right with the same answer.)
    if (pills && workdaySkillsBox(element) && !managerChanged(element, field || {})) return !pills.length || pills.some((pill) => !ownSkillChips.has(squashAnswer(pill)));
    if (pills) return !pills.length;
    // (Only an input mask is no answer either, 2026-11-29: "__/__/____", "(___) ___-____", nor the box's
    // own format written into it, "DD/MM/YYYY".)
    const value = String(element.value || '').trim();
    return !value || onlyDialCode(element, field.label) || !/[\p{L}\p{N}]/u.test(value)
      || (DATE_FORMAT.test(value) && value === cleanText(element.placeholder || ''));
  }

  // An upload the site took: the box still holds the file, or the site shows it as attached in the
  // upload's own area (Greenhouse moves the file out of the box). Real evidence only (2026-11-29): the
  // file's name, a control that removes or replaces it, or a short status of its own ("Uploaded",
  // "Upload successful"). An instruction line ("Accepted file types: .pdf, .doc", "Files must be
  // uploaded in PDF format") is none: an empty upload counted as attached.
  const ATTACHED_STATUS = /^[✓✔]?\s*(uploaded|attached|upload(ed)? (complete|completed|successful(ly)?|succeeded)|successfully (uploaded|attached)|file (uploaded|attached)|success)[.!]?$/i;
  const ATTACHED_ACTION = /\b(remove|replace|delete|change) (the )?(file|attachment|document|r[eé]sum[eé]|cv)\b/i;
  /**
   * An upload set from inside the page that the site's own box did not take (SoftServe's Vue box, 2026-12-04):
   * the box holds the file, yet its block shows no file name and still says the field is required.
   */
  function uploadRefused(id, filename) {
    const element = findField(id);
    if (!element?.matches?.('input[type="file"]') || !filename) return false;
    // The upload's own block: up to the last parent holding no other question's box (its "required" line sits
    // beside the upload's small wrapper, not in it).
    // (Not counting a box of the upload's own, SoftServe's see-through text box with the same id and label.)
    const twin = (other) => (element.id && other.id === element.id)
      || (element.getAttribute('aria-labelledby') && other.getAttribute('aria-labelledby') === element.getAttribute('aria-labelledby'));
    let block = uploadScope(element);
    for (let node = block.parentElement, depth = 0; node && depth < 3 && node !== document.body; node = node.parentElement, depth += 1) {
      if (deepQuery(node, 'input:not([type="file"]):not([type="hidden"]), select, textarea').some((other) => isShown(other) && !twin(other))) break;
      block = node;
    }
    const text = textOf(block);
    // (Its error may show only later: a single-file box whose block still shows just its prompt counts too.)
    return !text.includes(filename) && (/\b(is required|field is required|required field|this field is required|pflichtfeld|obligatoriu|wymagane|obligatoire|obligatorio)\b/i.test(text)
      || (!element.multiple && /\b(upload|choose|select|attach|browse|add) (a )?(file|cv|resume|r[ée]sum[ée]|document)\b|\bdrag (and|&) drop\b|\b(dodaj|wybierz|za(ł|l)(ą|a)cz) plik|\bdatei (ausw(ä|ae)hlen|hochladen|hinzuf(ü|ue)gen)|\bchoisir un fichier|\bseleccionar archivo/iu.test(text)));
  }
  function uploadAccepted(id) {
    const element = findField(id);
    if (!element) return false;
    const inner = componentFileBox(element);
    if (element.files?.length || inner?.files?.length) return true;
    // A "Choose file" box that shows the chosen file's name.
    if (fileChooserBox(element)) return SHOWN_FILE_NAME.test(cleanText(element.value));
    const evidence = (scope) => {
      if (!scope) return false;
      const text = textOf(scope);
      if (SHOWN_FILE_NAME.test(text) || ATTACHED_ACTION.test(text) || removeControls(scope, element).length) return true;
      return deepQuery(scope, '*').some((node) => !node.children.length && isShown(node) && ATTACHED_STATUS.test(textOf(node)));
    };
    if (inner) {
      const own = shadowRootOf(element.parentElement);
      const words = cleanText(own?.textContent || '');
      if (SHOWN_FILE_NAME.test(words) || ATTACHED_ACTION.test(words)) return true;
      // Its parts one by one: the joined text runs words together ("Andrei Sava.pdfUpload File", Loxo 2026-12-04).
      if (own && deepQuery(own, '*').some((node) => SHOWN_FILE_NAME.test(textOf(node)))) return true;
    }
    if (fileNameBox(element) || evidence(uploadScope(element))) return true;
    // An input kept in a hidden box (Teamtailor): the visible upload area around it shows the file.
    // (Never past a box holding another question, whose words may name another file.)
    for (let node = element.parentElement, up = 0; node && node !== document.body && up < 6; node = node.parentElement, up += 1) {
      if (node.querySelectorAll('input[type="file"]').length > 1) break;
      if (deepQuery(node, 'input:not([type="file"]):not([type="hidden"]), select, textarea').some(isShown)) break;
      if (isShown(node) && evidence(node)) return true;
    }
    return false;
  }

  /**
   * Auto Apply's read-only look at the whole page as it is now, for its checklist: every question
   * shown with its current value, whether it is answered, and the error the site shows for it; plus
   * what the page shows as a whole (errors, unreadable parts, a sign-in wall or human check).
   * Nothing is filled or clicked.
   */
  function auditForm() {
    // One read of the page's questions for the whole look (2026-11-29: it read them three times).
    const scanned = scanForm();
    const values = new Map(currentAnswers(scanned).map((entry) => [entry.id, entry.value]));
    // Hidden boxes too: a site hides its file inputs and a list's input once a choice is made; only
    // shown ones count as new questions (shown).
    // (With each question's section heading and the Manager's mark, 2026-11-29: the step record finds a
    // redrawn box again by its signature, and a box the Manager changed is theirs.)
    // (Never a box of another form on the page, a footer newsletter, 2026-12-04.)
    const fields = withSectionHeadings(scanned.filter((field) => (!field.disabled || field.kind === 'file')
      && !(findField(field.id) && unrelatedBox(findField(field.id))))).map((field) => {
      const answered = field.kind === 'file' ? uploadAccepted(field.id) : !isUnanswered(field);
      const element = findField(field.id);
      // A list drawn by the page (React Select) shows its choice next to its input, not in it.
      // (No answer shows no value, 2026-11-29: never its placeholder, "Select One".)
      const value = !answered && field.kind !== 'file' ? ''
        : ['combobox', 'menu'].includes(field.kind) ? shownValue(field.id).replace(/[×✕]/g, '').trim() || values.get(field.id) : values.get(field.id);
      return {
        id: field.id,
        label: field.label,
        kind: field.kind,
        shown: !field.hidden,
        required: Boolean(field.required),
        labelUnresolved: Boolean(field.labelUnresolved),
        answered,
        value: String(Array.isArray(value) ? value.join(', ') : value ?? ''),
        issue: fieldIssue(field.id),
        ...(field.sectionHeading ? { sectionHeading: field.sectionHeading } : {}),
        ...(element && managerChanged(element, field) ? { managerChanged: true } : {}),
        ...(field.resumeMenu ? { resumeMenu: true } : {}),
      };
    });
    // File names the page shows as attached (a site that removes its file box after an upload).
    const fileNames = [...new Set(String(document.body?.innerText || '').match(/[\w .()'-]{1,80}\.(pdf|docx?|rtf|txt|odt)\b/gi) || [])].map((name) => name.trim()).slice(0, 10);
    const audit = questionAudit(scanned);
    return { fields, fileNames, errors: fieldErrors(), unread: audit.unread, unreadAnswered: audit.answered, frames: unreadableFrames(), gate: pageGate(), blockers: detectBlockers() };
  }

  /**
   * Auto Apply: what the current form step looks like (its address and the questions it shows), to
   * tell the Manager's Next (another step) from a question appearing on the same step. Errors the
   * page shows come with it, so a refused Next is seen too.
   */
  function stepShape() {
    // (scanForAssist marks the site's own search, newsletter and sign-in boxes, which are no step's questions.)
    const shown = scanForAssist().filter((field) => !field.hidden && !field.unrelated && !field.account);
    const labels = shown.filter((field) => field.kind !== 'file' && field.label).map((field) => String(field.label).trim().slice(0, 80));
    // boxes: every box the step shows, uploads too (2026-11-30: a next step with only an upload had no
    // labels, and the step watch never took it for a step, so it was never filled).
    // ids: the boxes themselves (QTS's mark stays on a box the site keeps), so a page that only changed its
    // words (Traffit switched from Polish to English, 2026-12-01) is still the same step.
    return { path: `${location.pathname}${location.hash}`, labels: [...new Set(labels)].sort(), errors: fieldErrors().slice(0, 10), stepName: stepNameNow(), boxes: shown.length, ids: shown.map((field) => field.id).slice(0, 120) };
  }

  /**
   * The step's own name where the site shows one (2026-11-29): the current item of its progress bar
   * (aria-current="step", Workday's progressBarActiveStep: "My Information", "Application Questions").
   * Two steps with different names are different steps, however alike their questions are.
   */
  function stepNameNow() {
    const current = deepQuery(document, '[data-automation-id="progressBarActiveStep"], [aria-current="step"]')
      .find((node) => isShown(node) && !QTS_UI_HOSTS.some((name) => node.closest?.(`[${name}]`)));
    return current ? cleanText(textOf(current)).slice(0, 80) : '';
  }

  /**
   * Whether the page shows it is still loading (2026-11-29): something marked busy, an indefinite
   * progress bar or spinner, Workday's loading marks. A form's own "Step 2 of 5" bar (a progress bar with
   * a value) is no loading. QTS's own panels never count.
   */
  function pageLoading() {
    const ours = (node) => QTS_UI_HOSTS.some((name) => node.closest?.(`[${name}]`));
    return deepQuery(document.body || document, '[aria-busy="true"], [role="progressbar"]:not([aria-valuenow]), [data-automation-id*="loading" i], [class*="spinner" i], [class*="loading" i]')
      .some((node) => {
        if (ours(node) || !isShown(node) || node === document.body || node === document.documentElement) return false;
        // (Not a form control, e.g. a "ui-spinner" number box, nor a wrapper over most of the page, 2026-11-29.)
        if (node.matches('input, select, textarea, button') || node.querySelector('input:not([type="hidden"]), select, textarea')) return false;
        const box = node.getBoundingClientRect();
        if (box.width < 8 || (box.width * box.height > 0.5 * innerWidth * innerHeight)) return false;
        return !/\b(complete|step \d)/i.test(cleanText(node.getAttribute('aria-label') || ''));
      });
  }

  /**
   * A new step read only once it has finished drawing (2026-11-29: Workday draws a step in parts, and
   * the questions that came last were never filled): the page unchanged for quietMs and showing nothing
   * loading, at most maxMs. Resolves true when ready, false when the time ran out.
   */
  async function stepReady({ quietMs = 500, maxMs = 5000 } = {}) {
    const started = Date.now();
    while (Date.now() - started < maxMs) {
      const left = maxMs - (Date.now() - started);
      const quiet = await settled({ quietMs, maxMs: Math.max(quietMs + 50, Math.min(left, 2000)) });
      if (quiet && !pageLoading()) return true;
      if (!quiet && Date.now() - started >= maxMs) break;
      await sleep(150);
    }
    return false;
  }

  /**
   * Auto Apply's quick look between full checks (stepShape): the address, how many boxes the page
   * has, and its error marks, read without any layout or style lookups and without writing to the
   * page. A different key means something changed and the full check runs. busy: the Manager typed
   * or clicked in the last 1.5 seconds.
   */
  function stepGlance() {
    let boxes = 0;
    let invalid = 0;
    let alerts = '';
    let words = '';
    for (const element of allElements()) {
      if (element.matches(INTERACTIVE)) boxes += 1;
      if (words.length < 3000 && /^(LABEL|LEGEND|H1|H2|H3|H4)$/.test(element.tagName)) words += `${(element.textContent || '').trim().slice(0, 60)}|`;
      if (element.getAttribute('aria-invalid') === 'true') invalid += 1;
      else if (element.getAttribute('role') === 'alert' || /(^|\s|-)error(-message)?($|\s|-)/i.test(typeof element.className === 'string' ? element.className : '')
        // (And Workday's own error marks, 2026-11-29: its red outlines after Save and Continue changed nothing here.)
        || /error/i.test(element.getAttribute('data-automation-id') || '')) {
        alerts += `${(element.textContent || '').trim().slice(0, 120)}|`;
      }
    }
    return {
      key: `${location.pathname}${location.hash}#${boxes}#${invalid}#${alerts.slice(0, 2000)}#${words}`,
      busy: Date.now() - interaction.at < 1500,
    };
  }

  /**
   * Required questions on the page that still have no answer, whatever kind they are: the check
   * that an application is complete before Submit. Uploads are left to the site's own check.
   */
  function emptyRequired() {
    return scanForm()
      .filter((field) => field.required && !field.hidden && !field.disabled && field.kind !== 'file' && isUnanswered(field)
        // (Never a box of another form, a footer newsletter's "Enter your email*", 2026-12-04.)
        && !unrelatedBox(findField(field.id) || document.body))
      .map((field) => ({ id: field.id, label: field.label }));
  }

  // ---- The safety net: questions read the way a person reads them (the coverage audit) ----

  // A question shown as required: "Name *", "Email (required)", or a heading styled required (Ashby).
  // (2026-11-29: also "City *:", a leading "* Name", "Phone (mandatory)", "Geburtsdatum (Pflichtfeld)",
  // "Email - Required", "Email Required".)
  const REQUIRED_MARK = new RegExp(String.raw`[*✱]\s*[:：]?\s*$|^\s*[*✱]\s*[^\s*✱]|[(\[]\s*(?:${REQUIRED_WORDS})\s*[)\]]\s*[:：]?\s*$|[-–—·|,]\s*(?:${REQUIRED_WORDS})\s*[:：]?\s*$`, 'i');
  const requiredMarked = (text) => REQUIRED_MARK.test(text) || (TRAILING_REQUIRED.test(text) && !ASKS_ABOUT_REQUIRED.test(text));
  /** A question's words without its required mark ("Phone (mandatory)" → "Phone"); '' when no words are left. */
  function markless(text) {
    let question = cleanText(String(text || '').replace(/[*✱]/g, ' ').replace(new RegExp(String.raw`[(\[]\s*(?:${REQUIRED_WORDS})\s*[)\]]`, 'gi'), ' '));
    if (!ASKS_ABOUT_REQUIRED.test(question)) question = cleanText(question.replace(new RegExp(String.raw`(^|\s)[-–—·|,]?\s*(?:${REQUIRED_WORDS})\s*[:：]?\s*$`, 'i'), ' '));
    question = question.replace(/[\s:：]+$/, '');
    return /\p{L}{2}/u.test(question) ? question : '';
  }
  // "* indicates a required field" is a note, not a question.
  // (And in other languages, 2026-11-29: "* Pflichtfelder", "Champs obligatoires", "Câmpurile marcate cu *
  // sunt obligatorii". Only the plural, or a lone "* Pflichtfeld" line: "Geburtsdatum (Pflichtfeld)" is a
  // question with its mark.)
  const REQUIRED_NOTE = new RegExp([
    String.raw`indicates? (a )?required|required fields?|fields? (marked|with)|are (required|mandatory)|mandatory fields?`,
    String.raw`pflichtfelder|champs obligatoires|campos obligatorios|campi obbligatori|c[âa]mpuri(le)? obligatorii|pola (wymagane|obowi[ąa]zkowe)|verplichte velden|marcate cu \*|mit \* (gekennzeichnet|markiert)|(gekennzeichnete|markierte) felder`,
    String.raw`^\s*[*✱]\s*[=:-]?\s*(pflichtfeld|champ obligatoire|campo obligatorio|campo obbligatorio|c[âa]mp obligatoriu|pole wymagane|verplicht( veld)?)\s*[.!]?\s*$`,
  ].join('|'), 'i');
  // The page's own non-questions around a form (2026-11-29, the safety net): FAQ, help-centre and blog
  // parts, and a folded <summary> line.
  const NOT_QUESTION_AREA = '[class*="faq" i], [id*="faq" i], [class*="help-center" i], [class*="helpcenter" i], [class*="blog" i], summary';
  // Buttons that are a page's actions, never a question's choices.
  const NOT_CHOICE = /^(next|continue|back|previous|submit|apply|save|cancel|close|ok|done|sign ?in|log ?in|register|create( an)? account|upload|attach|browse|add( another| more)?|remove|delete|edit|search|show (more|less)|read more|learn more|more|less)\b/i;
  /** The page's own choice buttons in a question's block ("Yes" / "No" drawn as buttons), 2026-11-29. */
  function choiceButtons(block) {
    return deepQuery(block, 'button, [role="button"], [role="option"]').filter((node) => {
      if (!isShown(node) || insideQtsUi(node) || node.closest('a') || node.matches('[type="submit"]')) return false;
      const words = cleanText(textOf(node) || node.getAttribute('aria-label') || '');
      return Boolean(words) && words.length <= 40 && hasWords(words) && !NOT_CHOICE.test(words);
    });
  }
  // (Also sliders, number spinners and role="button" dropdowns, 2026-11-29: a question answered with one
  // had no block, so the audit never saw it.)
  const INTERACTIVE = 'input:not([type="hidden"]), textarea, select, button, [role="radio"], [role="checkbox"], '
    + '[role="combobox"], [role="listbox"], [role="switch"], [contenteditable="true"], [role="slider"], [role="spinbutton"], [role="button"][aria-haspopup]';
  const QTS_UI = ['data-qts-apply-review', 'data-qts-page-launcher', 'data-qts-page-toast', 'data-qts-get-jd-ui'];
  const UPLOAD_QUESTION = /resume|résumé|\bcv\b|cover letter|upload|attach|\bfiles?\b|\bdocuments?\b/i;

  /** QTS's own panels on the page (in their own shadow roots) are not the form. */
  function insideQtsUi(element) {
    for (let node = element; node; node = node.parentNode || node.host) {
      if (node.nodeType === 1 && (node.id === 'qts-generation-steps' || QTS_UI.some((name) => node.hasAttribute(name)))) return true;
    }
    return false;
  }

  // The elements a question's words are written in (2026-11-29: also a table's cells and terms, and
  // bold text, as older and design-system forms write them).
  const QUESTION_TAGS = new Set(['LABEL', 'LEGEND', 'SPAN', 'DIV', 'P', 'H2', 'H3', 'H4', 'H5', 'H6', 'DT', 'TH', 'TD', 'STRONG', 'B']);

  function requiredHeadingText(element, text = null) {
    if (!QUESTION_TAGS.has(element.tagName)) return '';
    const words = text ?? textOf(element);
    if (!words || words.length > 300 || REQUIRED_NOTE.test(words)) return '';
    const styledRequired = ['LABEL', 'LEGEND'].includes(element.tagName) && /required/i.test(String(element.className));
    if (!requiredMarked(words) && !styledRequired) return '';
    // A question has words besides its mark.
    return markless(words);
  }

  /**
   * A shown text that asks something without a required mark (2026-11-29, the coverage audit of
   * optional questions): a label, legend, term or table head, or a text ending with "?" or styled as a
   * question or label. '' otherwise.
   */
  function questionHeadingText(element, text = null) {
    if (!QUESTION_TAGS.has(element.tagName)) return '';
    const words = text ?? textOf(element);
    if (!words || words.length > 300 || REQUIRED_NOTE.test(words) || !hasWords(words)) return '';
    const styled = `${typeof element.className === 'string' ? element.className : ''} ${element.getAttribute('data-automation-id') || ''}`;
    const asks = ['LABEL', 'LEGEND', 'DT', 'TH'].includes(element.tagName) || /\?\s*[*✱]?\s*$/.test(words) || /question|label|prompt/i.test(styled);
    return asks ? markless(words) : '';
  }

  // Page components that are controls (<spl-button>, <x-input>…): their real control is in a shadow root.
  const CONTROL_COMPONENT = /-(button|input|select|checkbox|radio|textarea|dropdown|combobox|autocomplete|upload)$/i;
  const isControl = (element) => element.matches(INTERACTIVE) || CONTROL_COMPONENT.test(element.tagName);

  /** The question's own block: the heading itself around its control, else the nearest parent holding one. */
  function questionBlock(heading) {
    if ([...heading.querySelectorAll('*')].some(isControl)) return heading;
    for (let node = heading.parentElement, depth = 0; node && depth < 4; node = node.parentElement, depth += 1) {
      if ([...node.querySelectorAll('*')].some((control) => isControl(control) && !heading.contains(control))) return node;
    }
    return null;
  }

  /**
   * Whether a block shows more than its question and buttons: entries a section already lists
   * ("Experience" with jobs added), which count as answered.
   */
  // A question's help and hint texts (2026-11-29): no answer, and no entries a section lists.
  const HELP_NODES = 'p, small, [class*="help" i], [class*="hint" i], [class*="description" i], [class*="instruction" i], [class*="subtext" i], [class*="caption" i], [id*="help" i], [id*="hint" i], [id*="description" i]';

  /**
   * Whether a block shows more than its question and buttons: entries a section already lists
   * ("Experience" with jobs added), which count as answered.
   * (Never the site's error or the question's help, 2026-11-29: a help paragraph, or Workday's "Error:
   * The field … is required and must have a value.", made an unanswered question look answered.)
   */
  function blockHasContent(block, question) {
    let rest = textOf(block);
    const described = new Set([...block.querySelectorAll('[aria-describedby]')].flatMap((node) => String(node.getAttribute('aria-describedby')).split(/\s+/)).filter(Boolean));
    for (const element of block.querySelectorAll('*')) {
      if (isControl(element) || siteErrorNode(element) || element.matches(HELP_NODES) || (element.id && described.has(element.id))) rest = rest.replace(textOf(element), ' ');
    }
    rest = cleanText(rest.replace(question, ' ').replace(/[*✱+]/g, ' '));
    return rest.length > 30;
  }

  // Controls a person answers with, for the coverage audit (2026-11-29): boxes, lists, choices, switches,
  // sliders, pressable choices and dropdown buttons. Never a password, a page's own button or an upload
  // (uploads have their own check).
  const AUDIT_CONTROLS = 'input:not([type="hidden"]):not([type="password"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="image"]):not([type="file"]), textarea, select, '
    + '[role="radio"], [role="checkbox"], [role="switch"], [role="combobox"], [role="listbox"], [role="radiogroup"], [role="slider"], [role="spinbutton"], '
    + 'button[aria-haspopup], [role="button"][aria-haspopup], button[aria-pressed], [contenteditable="true"]';

  /** Whether a control QTS did not read shows an answer, as a person sees it (2026-11-29). */
  function controlShowsAnswer(control) {
    const role = control.getAttribute('role');
    const type = (control.getAttribute('type') || '').toLowerCase();
    if (control.tagName === 'INPUT' && ['checkbox', 'radio'].includes(type)) return control.checked;
    if (control.tagName === 'SELECT') return !selectShowsPlaceholder(control);
    if (control.tagName === 'INPUT' || control.tagName === 'TEXTAREA') {
      const value = String(control.value || '').trim();
      return Boolean(value) && !onlyDialCode(control) && !/^[\s_\-–/().:]+$/.test(value);
    }
    if (['radio', 'checkbox', 'switch', 'option'].includes(role)) return control.getAttribute('aria-checked') === 'true' || control.getAttribute('aria-selected') === 'true';
    if (['radiogroup', 'listbox'].includes(role)) return Boolean(control.querySelector('[aria-checked="true"], [aria-selected="true"]'));
    if (control.hasAttribute('aria-pressed')) return control.getAttribute('aria-pressed') === 'true';
    if (control.isContentEditable) return Boolean(textOf(control));
    // A slider's start value is no answer.
    if (['slider', 'spinbutton'].includes(role)) return false;
    // A dropdown button or a list box: its own signs, else its words unless they are a placeholder.
    const structural = placeholderShownBy(control);
    if (structural !== null) return !structural;
    const shown = textOf(control);
    return hasWords(shown) && !placeholderLike(shown);
  }

  /**
   * An upload's own parts in a block (2026-11-29): its file's name once uploaded (Greenhouse swaps the
   * input for it), a control that removes the file, or its Attach / Upload / Dropbox / Enter manually
   * buttons. A question that only mentions a document is no upload.
   */
  function uploadParts(block) {
    if (SHOWN_FILE_NAME.test(textOf(block)) || removeControls(block).length) return true;
    return deepQuery(block, 'button, a, [role="button"]').some((node) => isShown(node) && !node.hasAttribute('aria-haspopup')
      && /^(or )?(attach|upload|browse|choose (a )?file|select (a )?file|add (a )?file|drop|drag)\b|dropbox|google drive|one ?drive|enter manually|paste/i.test(textOf(node) || node.getAttribute('aria-label') || ''));
  }

  // A site's error mark on any site (2026-11-29): role="alert", an error class, and the marks CSS-in-JS
  // sites use instead (Workday's data-automation-id="errorMessage", an "…error…" id, a short text
  // starting "Error:"). Never a list's item, a button, a box, or a success notice.
  const ERROR_NODES = '[role="alert"], [class*="error" i], [class*="invalid" i], [data-automation-id*="error" i], [id*="error" i]';
  // (Also the site's short "required" message on its own: "This field is required", "Required".)
  const ERROR_START = /^(error|fehler|erreur|eroare|b[łl][aą]d|errore)\s*[:!]|^(this field is required|this is a required field|this field is mandatory|field is required|required|please (fill (in|out) this field|select an option|make a selection|answer this question))[.!]?$/i;
  function siteErrorNode(node) {
    if (!node?.getAttribute || node.matches?.('button, [role="button"], a, input, select, textarea, option, label') || node.closest?.('[role="listbox"], [role="option"], select')) return false;
    const marked = errorMarked(node) || /error/i.test(node.getAttribute('data-automation-id') || '') || /(^|[-_])error|error([-_]|msg|message|text|$)/i.test(node.id || '');
    if (!marked && (node.children?.length || !ERROR_START.test(textOf(node)))) return false;
    // (2026-12-04, Teamtailor) A bare "Required" that is part of the question's own label or legend, or text for
    // screen readers only ("Address* Required" with an sr-only "Required"), is the question's mark, not an error.
    if (!marked && (node.closest?.('label, legend') || /(^|\s)(sr-only|visually-hidden|screen-reader-text|visuallyhidden)(\s|$)/.test(String(node.className?.baseVal ?? node.className ?? '')))) return false;
    const text = textOf(node);
    return Boolean(text) && text.length < 300 && isShown(node)
      && !/\b(autofill|auto-fill|import|upload)\w* (completed|complete|succeeded|successful|done)\b|\bsuccessfully\b/i.test(text);
  }

  /** The site's own error shown in a block, or '' (2026-11-29). */
  function blockError(block) {
    const node = deepQuery(block, ERROR_NODES).find(siteErrorNode)
      || [...block.querySelectorAll('p, span, div, small')].find((leaf) => !leaf.children.length && ERROR_START.test(textOf(leaf)) && siteErrorNode(leaf));
    return node ? textOf(node).slice(0, 200) : '';
  }

  /**
   * The coverage audit behind the scanner (2026-11-29, the Manager's rule: no question is ever missed,
   * required or optional): every shown question text whose block holds no field QTS read, required or
   * optional ("unread"; an optional one only when its block holds a control a person answers with),
   * or a question shown as required whose fields QTS read but did not know were required and are still
   * empty ("empty"). Help text and the site's own error never make a question look answered; the
   * site's error makes it required. No cap. answered: the unread ones the page shows answered (the
   * Manager picked in a dropdown QTS cannot read), so the checklist can stop asking for them. Nothing
   * is filled from here; the Manager is asked to check. scanned: this look's scanForm, when the
   * caller already has it.
   */
  const QUESTION_RAW_HINT = new RegExp(String.raw`[?*✱]|${REQUIRED_WORDS}`, 'i');
  const QUESTION_RAW_LIMIT = 20000;
  function questionHint(heading) {
    const raw = heading.textContent || '';
    if (!raw.trim() || raw.length > QUESTION_RAW_LIMIT) return false;
    if (['LABEL', 'LEGEND', 'DT', 'TH'].includes(heading.tagName)) return true;
    if (/question|label|prompt|required/i.test(`${typeof heading.className === 'string' ? heading.className : ''} ${heading.getAttribute('data-automation-id') || ''}`)) return true;
    return QUESTION_RAW_HINT.test(raw);
  }
  let auditKept = null;
  function questionAudit(scanned = null) {
    const version = pageChanges.current();
    // (Every caller passes the page's whole read or none, so a result from the same unchanged page is the same.)
    if (auditKept && auditKept.version === version && auditKept.href === location.href && Date.now() - auditKept.at < READ_REUSE_MS) {
      return { unread: auditKept.result.unread.map((entry) => ({ ...entry })), answered: auditKept.result.answered.map((entry) => ({ ...entry })) };
    }
    const result = questionAuditNow(scanned || scanForm());
    auditKept = { result, version: pageChanges.current(), href: location.href, at: Date.now() };
    return { unread: result.unread.map((entry) => ({ ...entry })), answered: result.answered.map((entry) => ({ ...entry })) };
  }
  function questionAuditNow(scanned) {
    const fields = new Map(scanned.map((field) => [field.id, field]));
    // The other options of each group QTS read: only a group's first radio or tick box carries its mark,
    // so an option's own label ("No") is that group's, never a question of its own.
    const memberOf = new Map();
    for (const field of scanned) {
      if (!['radio', 'checkbox-group', 'checkbox'].includes(field.kind)) continue;
      const element = findField(field.id);
      if (element?.tagName === 'INPUT') for (const control of controlsOfGroup(element)) memberOf.set(control, field);
    }
    const unread = [];
    const answered = [];
    const blocks = new Set();
    const candidate = (element) => QUESTION_TAGS.has(element.tagName) && isShown(element) && (requiredHeadingText(element) || questionHeadingText(element));
    for (const heading of allElements()) {
      if (!QUESTION_TAGS.has(heading.tagName) || !questionHint(heading) || !isShown(heading) || insideQtsUi(heading)) continue;
      const text = textOf(heading);
      if (!text || text.length > 300) continue;
      const requiredQuestion = requiredHeadingText(heading, text);
      const question = requiredQuestion || questionHeadingText(heading, text);
      if (!question) continue;
      // The innermost element saying it: a wrapper around the same question is skipped (a required one
      // only for a required one inside it, so "Question? *" over a "Question?" label keeps its mark).
      if ([...heading.children].some((child) => QUESTION_TAGS.has(child.tagName) && isShown(child)
        && (requiredQuestion ? requiredHeadingText(child) : candidate(child)))) continue;
      // A control's own words (a button's, a list's) and the page's own parts are no question.
      // (A real <label> inside a role="button" box is still a question: Vuetify draws its select so.)
      if (heading.closest('button, a, select, option, [role="option"], [role="listbox"], [role="menu"], [role="menuitem"], [role="tab"]')
        || (!['LABEL', 'LEGEND'].includes(heading.tagName) && heading.closest('[role="button"]'))
        || closestAcross(heading, PAGE_PARTS) || cookieBanner(heading)
        // (Nor the page's FAQ, help-centre or blog parts, 2026-11-29.)
        || closestAcross(heading, NOT_QUESTION_AREA)) continue;
      const block = questionBlock(heading);
      if (!block || blocks.has(block)) continue;
      blocks.add(block);
      // Uploads have their own check (a failed upload is marked for the Manager): a block with a file
      // input or a drop box is left to it. A password is the Manager's to type (the panel's password row).
      if (deepQuery(block, `input[type="file"], input[type="password"], [${DROP_ATTRIBUTE}]`).length) continue;
      // Workday's Skills, skipped by the Manager's rule (2026-12-06): never listed as a question QTS could not read.
      // (Only when the block asks nothing else: its every control is inside the Skills box.)
      const skillsBox = heading.closest('[data-automation-id="formField-skills"]')
        || (block.matches?.('[data-automation-id="formField-skills"]') ? block : block.querySelector?.('[data-automation-id="formField-skills"]'));
      if (skillsBox && !deepQuery(block, AUDIT_CONTROLS).some((control) => !skillsBox.contains(control) && isShown(control))) continue;
      // An employment entry's "To Date" while its "I currently work here" is ticked (Dropbox): not needed.
      const entryEnd = block.querySelector('[name^="work_enddate_"]');
      if (entryEnd && document.querySelector(`[name="work_current_${/_(\d+)$/.exec(entryEnd.name)?.[1]}"]`)?.checked) continue;
      // Inside page components too: SmartRecruiters keeps its phone input in a shadow root.
      // (Also the field the block sits in, a styled group's option label, and a group's other options.)
      const holder = block.parentElement?.closest(`[${FIELD_ATTRIBUTE}]`);
      const marked = [block, ...(holder ? [holder] : []), ...deepQuery(block, `[${FIELD_ATTRIBUTE}]`)];
      // A field the page hid once answered (a picked dropdown, an uploaded file) still counts; a
      // hidden one with no answer (a box behind buttons Apply did not read) does not, nor a locked
      // box left empty (a list drawn over a read-only box, Element UI and Vuetify, QTS cannot fill).
      // (Also a box named by an element in this block, aria-labelledby, though it sits outside it: Billennium's
      // consent tick box beside its naming button, 2026-12-04.)
      const root = block.getRootNode();
      const namedFrom = [block, ...deepQuery(block, '[id]')].filter((node) => node.id).slice(0, 20)
        .flatMap((node) => [...(root.querySelectorAll?.(`[aria-labelledby~="${CSS.escape(node.id)}"]`) || [])])
        // (And the box a <label for> names: Billennium's Country button beside its label's block.)
        .concat(heading.tagName === 'LABEL' && heading.htmlFor ? [root.getElementById?.(heading.htmlFor)].filter(Boolean) : []);
      const known = [...marked.map((element) => fields.get(element.getAttribute(FIELD_ATTRIBUTE))),
        ...deepQuery(block, 'input[type="radio"], input[type="checkbox"]').map((control) => memberOf.get(control)),
        ...namedFrom.map((control) => fields.get(control.getAttribute(FIELD_ATTRIBUTE)) || memberOf.get(control))]
        .filter((field, index, all) => field && all.indexOf(field) === index && (!field.hidden || !isUnanswered(field)) && (!field.disabled || !isUnanswered(field)));
      // A question of a form that is not the application's (OpsFleet's footer newsletter "Enter your email*",
      // 2026-12-04): never the Manager's to answer.
      if (known.length && known.every((field) => { const element = findField(field.id); return element && unrelatedBox(element); })) continue;
      const controls = deepQuery(block, AUDIT_CONTROLS).filter((control) => isShown(control) && !insideQtsUi(control));
      // A block whose boxes are all hidden and that is itself squashed to a sliver (GRiT's "County" and "District",
      // 2026-12-08: hidden for a country without them, their row left ~6 px tall with its words): nothing to answer.
      if (!known.length && !controls.length && block.getBoundingClientRect().height < 16
        && deepQuery(block, AUDIT_CONTROLS).some((control) => !insideQtsUi(control)) && !blockError(block)) continue;
      // A question asking for a document whose block shows only an upload's parts (or nothing to answer
      // with) is left to the uploads' check; one with a real control ("Is all the information in your
      // resume accurate? *" and its dropdown) is a question like any other.
      if (!known.length && UPLOAD_QUESTION.test(question) && (!controls.length || uploadParts(block))) continue;
      const shownError = blockError(block);
      // A bare "Required" (a badge, or the site's own message) only says the question is required; any
      // other message says its answer is missing or wrong.
      const error = /^(this field is required|this is a required field|this field is mandatory|field is required|required)[.!]?$/i.test(shownError) ? '' : shownError;
      const required = Boolean(requiredQuestion) || Boolean(shownError)
        || controls.some((control) => control.required || control.getAttribute('aria-required') === 'true');
      if (!known.length) {
        const entry = { id: fieldId(heading), label: question.slice(0, 200), kind: 'unread', required, ...(error ? { issue: error } : {}) };
        if (!error && controls.some(controlShowsAnswer)) {
          answered.push(entry);
          continue;
        }
        const askable = controls.filter((control) => !control.disabled && control.getAttribute('aria-disabled') !== 'true');
        // An optional text is a question only when its block holds a control a person answers with.
        // (Or, 2026-11-29, the safety net: a text asking "…?" answered with the page's own choice buttons,
        // "Yes" / "No" drawn as plain buttons. Never a page's heading: "Why join us?" over its buttons.)
        const choices = !askable.length && /\?\s*$/.test(question) && !/^H[1-3]$/.test(heading.tagName) && heading.getAttribute('role') !== 'heading' ? choiceButtons(block) : [];
        const asksWithButtons = choices.length >= 2;
        if (!required && !askable.length && !asksWithButtons) continue;
        // One of those buttons shown as chosen: answered (the Manager pressed it).
        if (!error && choices.some((node) => ['aria-pressed', 'aria-selected', 'aria-checked'].some((name) => node.getAttribute(name) === 'true')
          || /(^|[\s_-])(selected|active|checked|chosen)($|[\s_-])/i.test(typeof node.className === 'string' ? node.className : ''))) {
          answered.push(entry);
          continue;
        }
        // Entries a section lists may sit next to its heading's box: the section counts when it holds
        // no other question.
        const section = block.parentElement;
        // (Nor another question's control, 2026-11-29: the other questions' words read as this one's entries.)
        const ownSection = section && !deepQuery(section, `[${FIELD_ATTRIBUTE}]`).some((element) => fields.has(element.getAttribute(FIELD_ATTRIBUTE)))
          && !deepQuery(section, AUDIT_CONTROLS).some((control) => !block.contains(control) && isShown(control))
          && ![...section.querySelectorAll('label, legend, h2, h3, h4, h5, h6')].some((element) => !block.contains(element) && requiredHeadingText(element));
        if (!error && (blockHasContent(block, question) || (ownSection && blockHasContent(section, question)))) continue;
        unread.push(entry);
      } else if (requiredQuestion) {
        const open = known.filter((field) => !field.disabled);
        // A field required only on screen (emptyRequired covers the ones known to be required).
        if (open.length && !open.some((field) => field.required || field.kind === 'file') && open.every(isUnanswered)) {
          unread.push({ id: open[0].id, label: question.slice(0, 200), kind: 'empty', required: true });
        }
      }
    }
    return { unread, answered };
  }

  /** The audit's open questions (the safety net's list, as before; no longer only required ones nor 10). */
  function unreadRequired(scanned) {
    return questionAudit(scanned).unread;
  }

  /**
   * Whether a picked choice shows in its question: in the field's own box, or as a chip ("Model
   * explainability ✕") that a list taking several choices adds beside it. Never an open list's option.
   */
  /**
   * Whether Enter made a tag / skills box take the typed text itself (2026-11-29): the box emptied and a
   * chip with exactly that text is shown in its question (never a choice still listed under it). The
   * typed text sitting in the box is no answer.
   */
  function enterTook(id, text) {
    const element = findField(id);
    const squash = (value) => String(value).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    const wanted = squash(text);
    if (!element || !wanted || squash(element.value || '')) return false;
    const pills = workdayPills(element);
    // (A skill Workday picked itself as its only result, "Python (Programming Language)" for "Python".)
    // (Or Workday's own pick of its only result holding every word, "Computer and Information Science".)
    if (pills) return pills.some((pill) => squash(pill) === wanted || (wanted.length >= 6 && oneEditApart(squash(pill), wanted)))
      || (workdaySkillsBox(element) && closeSkillIndex(pills, text) >= 0)
      || (pills.length === 1 && allWordsIndex(pills, text) === 0);
    const { block } = blockQuestion(element.getRootNode()?.host || element);
    return deepQuery(block, '*').some((node) => node !== element && isShown(node) && squash(itemText(node)) === wanted
      && !node.closest('[role="listbox"], [role="option"], [role="menu"], [role="menuitem"], [data-automation-id="promptOption"]'));
  }

  function choiceShown(id, text) {
    const element = findField(id);
    const squash = (value) => unaccent(value).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    const wanted = squash(text);
    if (!element || !wanted) return false;
    // A radio or tick-box group shows a choice only by having it ticked (2026-11-29: its first option's
    // own label read as the choice shown, so an unanswered "Please confirm" held "Yes").
    if (element.hasAttribute(RADIO_GROUP_ATTRIBUTE) || (element.tagName === 'INPUT' && ['radio', 'checkbox'].includes(element.type))) return optionChecked(id, text);
    // The box's own value, never its placeholder; a short answer only as a whole word (2026-11-29:
    // "Select an option" held "No", "Select One" held "One").
    const shown = shownValue(id);
    // (A Workday pill in the site's own spelling of the answer, "Linkedln" for "LinkedIn", 2026-12-06.)
    if (wanted.length >= 6 && (workdayPills(element) || []).some((pill) => oneEditApart(squash(pill), wanted))) return true;
    // (Or the site's own wording holding every word of it, "Computer and Information Science", 2026-12-06.)
    const pillsHere = workdayPills(element) || [];
    if (pillsHere.length === 1 && allWordsIndex(pillsHere, text) === 0) return true;
    // A Workday box holds only its chips: text left in its search box is no answer (2026-12-06, Genesys: "Computer
    // Science" still typed there read as chosen while the chip said "African-American Studies").
    const words = (value) => ` ${String(value).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
    if (workdayPills(element)) {
      return pillsHere.some((pill) => (wanted.length >= 5 ? squash(pill).includes(wanted) : words(pill).includes(words(text))))
        || (workdaySkillsBox(element) && closeSkillIndex(pillsHere, text) >= 0);
    }
    if (!placeholderLike(shown) && (wanted.length >= 5 ? squash(shown).includes(wanted) : words(shown).includes(words(text)))) return true;
    const { block } = blockQuestion(element.getRootNode()?.host || element);
    // (Never a radio's or tick box's own option, 2026-11-29: an unanswered "Please confirm" group shows
    // "Yes" as its option, and read as holding "Yes" it was never filled.)
    const optionLabel = (node) => {
      const label = node.closest('label');
      if (label && (label.querySelector('input[type="radio"], input[type="checkbox"]') || /^(radio|checkbox)$/i.test(label.control?.type || ''))) return true;
      return Boolean(node.closest('[role="radio"], [role="checkbox"], [role="switch"]'));
    };
    return deepQuery(block, '*').some((node) => isShown(node) && squash(itemText(node)) === wanted
      && !node.closest('[role="listbox"], [role="option"], [role="menu"], [role="menuitem"]') && !optionLabel(node));
  }

  // What a box draws that is no value (2026-11-29): its placeholder, text only screen readers get, an
  // error, a hint or a live message. Read as the value, "Select an option" held "No" and "This field is
  // required" was an answer.
  const NOT_VALUE = '[class*="placeholder" i], [class*="sr-only" i], [class*="visually-hidden" i], [class*="visuallyhidden" i], [class*="screen-reader" i], '
    + '[role="alert"], [role="status"], [role="log"], [aria-live], [class*="error" i], [class*="invalid-feedback" i], [class*="hint" i], [class*="helper" i], [data-automation-id*="error" i], '
    // (An icon's own words, 2026-12-01: Workable's error icon holds "SVGs not supported by this browser." in
    // its <desc>, read as Currency's value.)
    + 'svg';
  // A list box's own toggle or clear button's words: arrows, "Toggle menu", "Clear all", "Open".
  const TOGGLE_WORDS = /^[\s▾▼⌄⌵↓×✕✖]*((open|close|toggle|show|hide|clear)( (the )?(menu|list|options|suggestions|all|selection|dropdown))?)?[\s▾▼⌄⌵↓×✕✖]*$/i;

  /** What a field shows now: a button's text, or an input's value with the text of its box. */
  function shownValue(id) {
    const element = findField(id);
    if (!element) return '';
    if (datePartOf(element)) return dateText(element);
    // A Selectize list: its chosen items only, never its search text or the choices kept in its box.
    const selectize = element.tagName === 'INPUT' && element.closest('.selectize-control');
    if (selectize) return cleanText([...selectize.querySelectorAll('.selectize-input > .item')].map((item) => textOf(item)).join(', '));
    const pills = element.tagName === 'INPUT' ? workdayPills(element) : null;
    // (Its chips only: the text in its search box is no value, 2026-12-06.)
    if (pills) return cleanText(pills.join(', '));
    if (!['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName)) {
      let text = textOf(element);
      for (const node of element.querySelectorAll(NOT_VALUE)) {
        const words = textOf(node);
        if (words) text = text.split(words).join(' ');
      }
      return cleanText(text);
    }
    // React Select shows the choice in its control box, not in the input's own small container.
    // Only a box around this field alone: a wrapper of several questions holds their answers too.
    const container = element.closest('[class*="container" i]');
    const box = ownBox(element) || (container && holdsOnly(container, element) ? container : null) || element.parentElement;
    // The box's own words only: never the question's label, nor a list of choices open in it
    // (which would make every choice look chosen).
    let text = textOf(box);
    const notValue = deepQuery(box, `label, legend, [role="listbox"], [role="menu"], [role="option"], ${NOT_VALUE}`).filter((node) => !node.contains(element));
    // (Nor the box's own toggle or clear button, "Toggle menu ▾", 2026-11-29.)
    notValue.push(...deepQuery(box, 'button, [role="button"]').filter((node) => !node.contains(element) && TOGGLE_WORDS.test(textOf(node))));
    if (element.id) notValue.push(element.getRootNode().querySelector?.(`label[for="${CSS.escape(element.id)}"]`));
    for (const node of notValue) {
      const words = textOf(node);
      if (words) text = text.split(words).join(' ');
    }
    return cleanText(`${element.value || ''} ${text}`);
  }

  /** Field error messages shown on the page (after filling, before Submit). */
  /** Whether this box is marked invalid by the site now (aria-invalid on it). */
  function fieldError(id) {
    const element = findField(id);
    return Boolean(element && element.getAttribute('aria-invalid') === 'true');
  }

  function fieldErrors() {
    const errors = [];
    for (const element of allElements()) {
      if (!isShown(element)) continue;
      if (element.getAttribute('aria-invalid') === 'true') {
        errors.push(`${labelFor(element) || 'A field'} is marked invalid`);
      } else if (element.getAttribute('role') === 'alert' || /(^|\s|-)error(-message)?($|\s|-)/i.test(element.className || '')
        // (And the marks CSS-in-JS sites use, 2026-11-29: Workday's data-automation-id="errorMessage".)
        || /error/i.test(element.getAttribute('data-automation-id') || '')) {
        const text = textOf(element);
        // A success notice in an alert box ("Autofill completed! Please review…", Workable) is no error.
        if (/\b(autofill|auto-fill|import|upload)\w* (completed|complete|succeeded|successful|done)\b|\bsuccessfully (uploaded|imported|parsed)\b/i.test(text || '')) continue;
        // Nor a status a screen reader is told (Oracle's "Saved", "The form Address form loaded", 2026-12-01).
        if (/^(saved|saving\.*|loading\.*|loaded|done|success|updated|the form .{0,60} loaded|.{0,60} form loaded)\.?$/i.test(text || '')) continue;
        // Nor a welcome after the site read the résumé ("You're all set, Andrei!", Oracle, 2026-12-04).
        if (/^(you('|’)re|you are) all set\b|^all set\b|^(thanks|thank you)\b.{0,40}[!.]?$/i.test(String(text || '').trim())) continue;
        // Nor a page change read out to screen readers (Next.js's route announcer: the page title, Rippling 2026-12-04).
        if (element.id === '__next-route-announcer__' || element.closest('next-route-announcer') || (text && cleanText(document.title) === text)) continue;
        if (text && text.length < 300) errors.push(text);
      }
    }
    return [...new Set(errors)].slice(0, 10);
  }

  /** What stops an automatic application: a CAPTCHA to solve, or a login or account wall. */
  function detectBlockers() {
    const blockers = [];
    // Only a challenge the person must answer counts: invisible reCAPTCHA or hCaptcha that runs on
    // its own (a badge, an empty container) does not stop the application.
    const challenge = allElements().find((element) => element.tagName === 'IFRAME' && isShown(element) && (
      (/recaptcha\/(api2|enterprise)\/bframe|hcaptcha\.com\/.*(challenge|frame=challenge)|challenges\.cloudflare\.com/i.test(element.src || '')
        && element.getBoundingClientRect().height > 100)
      || (/recaptcha\/(api2|enterprise)\/anchor|hcaptcha\.com\/.*frame=checkbox|challenges\.cloudflare\.com/i.test(element.src || '')
        && element.getBoundingClientRect().height > 40 && !/size=invisible/i.test(element.src || ''))
      // DataDome's "verify you are human" (SmartRecruiters and others).
      || (/captcha-delivery\.com/i.test(element.src || '') && element.getBoundingClientRect().height > 40)
    ));
    // An image of letters to type ("Type below image text", Zoho), the old kind of CAPTCHA.
    const imageCode = allElements().some((element) => element.tagName === 'INPUT' && isShown(element)
      && IMAGE_CAPTCHA.test(labelFor(element)));
    // Cloudflare's "Just a moment..." page checks the browser before showing the site.
    if (challenge || imageCode || /^just a moment/i.test(document.title)) blockers.push('captcha');
    const password = allElements().find((element) => element.tagName === 'INPUT' && element.type === 'password' && isShown(element));
    // A sign-in page without a password field yet (an email-first or magic-link login).
    const signInPage = /\/(auth\/)?(sign-?in|log-?in|register|sign-?up|create-account)(\/|$)/i.test(location.pathname);
    if (password || signInPage) blockers.push('login');
    return blockers;
  }

  // A page that is itself a human check (DataDome's "Verification Required" slider, Cloudflare,
  // hCaptcha), or says it is one; and a sign-in wall in front of the application.
  const BOT_CHECK_HOST = /(^|\.)(captcha-delivery\.com|hcaptcha\.com|challenges\.cloudflare\.com)$/i;
  const BOT_CHECK_TEXT = /verification required|verify (that )?you('re| are) (a )?human|are you a (human|robot)|press (and|&) hold|slide (right )?to (verify|secure|continue)|slide right to secure|unusual (activity|traffic) from your/i;
  const SIGN_IN_WALL = /\b(sign|log) ?in to (apply|continue)\b|\b(create|register) an account to apply\b|\byou (need|must) (to )?(sign|log) ?in\b/i;

  /**
   * Auto Apply: the page scrolled down and back (and any scrolling box that holds the form), so
   * sections a site draws only when reached are on the page before it is read. Returns the place
   * scrolled back to.
   */
  async function revealLazySections() {
    const wait = pause;
    const page = document.scrollingElement || document.documentElement;
    const start = page.scrollTop;
    const heightBefore = page.scrollHeight;
    // A closed section holding questions (kake.co's "Optional but beneficial: tell us more", 2026-12-01):
    // opened, as a person opens it, so its questions are found too. Never one in QTS's own panel.
    for (const section of deepQuery(document, 'details:not([open])')) {
      if (section.closest('[id^="qts"], [class*="qts-" i]')) continue;
      if (section.querySelector('input:not([type="hidden"]), textarea, select, [role="combobox"], [role="radio"], [role="checkbox"]')) section.open = true;
    }
    // Short pauses while the page does not grow; the full moment only for a page that drew more.
    for (let step = 0, last = -1; step < 25 && page.scrollTop !== last; step += 1) {
      last = page.scrollTop;
      page.scrollBy({ top: Math.max(400, window.innerHeight * 0.9), behavior: 'instant' });
      await wait(page.scrollHeight > heightBefore ? 200 : 80);
    }
    // A site draws a section a moment after it is reached: the end of the page is given that moment
    // (shorter when nothing was drawn on the way).
    await wait(page.scrollHeight > heightBefore ? 600 : 200);
    const boxes = allElements().filter((element) => element.scrollHeight > element.clientHeight + 200 && /auto|scroll/.test(getComputedStyle(element).overflowY) && isShown(element)).slice(0, 3);
    for (const box of boxes) {
      const before = box.scrollTop;
      box.scrollTop = box.scrollHeight;
      await wait(300);
      box.scrollTop = before;
    }
    page.scrollTo({ top: start, behavior: 'instant' });
    return start;
  }

  /** What stands in front of the application on this page: { kind: 'bot_check' | 'login', text }, or null. */
  function pageGate() {
    const text = cleanText(String(document.body?.innerText || '').slice(0, 5000));
    // (2026-11-29) The application's own questions only, counted when a check or a wall is named: the
    // site's search, newsletter and sign-in boxes are none of them.
    let counted = null;
    const questions = () => (counted ??= scanForm().filter((field) => !field.hidden && field.kind !== 'file'
      && !unrelatedBox(findField(field.id) || document.body)).length);
    // A human check says so in its title or heading, or is a short page of its own (DataDome's
    // "Verification Required"); a job ad's "Background verification required" is no check.
    const heads = cleanText([document.title, ...[...document.querySelectorAll('h1, h2')].filter(isShown).slice(0, 8).map(textOf)].join(' · '));
    const challengeFrame = [...document.querySelectorAll('iframe')].some((frame) => isShown(frame)
      && /captcha-delivery\.com|hcaptcha\.com|challenges\.cloudflare\.com|recaptcha\/(api2|enterprise)\/bframe/i.test(frame.src || ''));
    // (A short page that shows an Apply is a short job ad, not a check.)
    const shortCheck = () => text.length < 600 && !allElements().some((element) => clickable(element) && isStartText(startText(element)));
    const bodyBot = text.match(BOT_CHECK_TEXT)?.[0];
    const botText = heads.match(BOT_CHECK_TEXT)?.[0] || (bodyBot && (challengeFrame || shortCheck()) ? bodyBot : undefined);
    if (BOT_CHECK_HOST.test(location.hostname) || (botText && questions() < 2) || /^just a moment/i.test(document.title)) {
      return { kind: 'bot_check', text: botText || document.title || location.hostname };
    }
    const password = allElements().some((element) => element.tagName === 'INPUT' && element.type === 'password' && isShown(element));
    const wall = text.match(SIGN_IN_WALL)?.[0];
    // (Not an application that also creates the account, its own questions beside the password: SuccessFactors'
    // 24-question form with "Create a password", 2026-12-01.)
    if ((password && /\b(sign|log) ?in\b|create (an )?account|password/i.test(text) && questions() < 8) || (wall && questions() < 2)) {
      return { kind: 'login', text: wall || 'a sign-in form' };
    }
    return null;
  }

  function buttonText(element) {
    const own = cleanText(element.innerText || element.value || element.getAttribute('aria-label') || '');
    if (own) return own;
    // A button inside a page component (<spl-button>Next</spl-button>) shows the component's own
    // words through a slot: read them there, or from the component when it is just that button.
    const slotted = cleanText([...(element.querySelectorAll?.('slot') || [])]
      .flatMap((slot) => slot.assignedNodes({ flatten: true })).map((node) => node.textContent || '').join(' '));
    if (slotted) return slotted;
    const host = element.getRootNode?.()?.host;
    const hostText = host ? cleanText(host.innerText || host.getAttribute?.('aria-label') || '') : '';
    return hostText.length <= 40 ? hostText : '';
  }

  function findButton(kind) {
    const pattern = kind === 'submit' ? SUBMIT_TEXT : NEXT_TEXT;
    const candidates = allElements().filter((element) => (
      (element.tagName === 'BUTTON' || (element.tagName === 'INPUT' && ['submit', 'button'].includes(element.type))
        || element.getAttribute('role') === 'button')
      && isShown(element) && !element.disabled && pattern.test(startText(element))
    ));
    if (candidates.length === 1) return candidates[0];
    // A page can show "Apply Now" at the top and "Submit application" under the form: the one that
    // says submit, then the one inside the form with the fields, wins. Otherwise refuse, not guess.
    if (kind === 'submit') {
      const submits = candidates.filter((element) => /submit/i.test(buttonText(element)));
      if (submits.length === 1) return submits[0];
      const inForm = (submits.length ? submits : candidates)
        .filter((element) => element.closest('form')?.querySelector(`[${FIELD_ATTRIBUTE}]`));
      if (inForm.length === 1) return inForm[0];
    }
    return null;
  }

  function buttons() {
    // A Submit that stays disabled usually means a requirement question was not met.
    const submitDisabled = allElements().some((element) => (
      (element.tagName === 'BUTTON' || (element.tagName === 'INPUT' && element.type === 'submit'))
      && isShown(element) && (element.disabled || element.getAttribute('aria-disabled') === 'true')
      && SUBMIT_TEXT.test(startText(element))
    ));
    return { submit: Boolean(findButton('submit')), next: Boolean(findButton('next')), submitDisabled };
  }

  /** The words saying the job takes no more applications ("This job has expired"), or ''. */
  function jobClosed() {
    const text = cleanText(document.body?.innerText || '');
    // (Also a job the site took down, 2026-11-30: Workday's "The page you are looking for doesn't exist.",
    // "Job not found", "We couldn't find this job". And "This opening is no longer available", Verda 2026-12-08.)
    // (Never a bare "not accepting applications", 2026-12-01: a description's "we are not accepting
    // applications from agencies" ended open jobs as closed. Only the job or posting itself saying so.)
    return text.match(/this (job|position|vacancy|role) (has )?(expired|closed|been filled)|(job|position|vacancy|posting|role|opening) (is )?no longer (available|open|active|accepting applications)|no longer (available for application|accepting applications)|(applications|vacancy) (are |is )?(now )?closed|(job|position|vacancy|posting|role) is (currently |now )?not accepting applications|not accepting (any )?(new )?applications (at this time|anymore|any more)|the page you('re|’re| are) looking for (doesn't|doesn’t|does not|no longer) exists?|(job|position|posting|vacancy) (was )?not found|(this|the) (job|position|posting) (no longer exists|could not be found|was removed|has been removed)|we (couldn't|couldn’t|could not|can't|can’t|cannot) find (this|that|the) (job|position|posting)|^sorry, but we (can't|can’t|cannot) find that page|no longer accepting (candidates|applicants)|(this )?(vacancy|position|job|posting) (was|has been) (closed|removed)( or (closed|removed))?|\b(position|vacancy) closed\b|\bclosed vacancy\b|\bthis (role|job|position|vacancy|posting|opening) is (no longer |currently )?unavailable\b|\bwe (can't|can’t|cannot|couldn't|couldn’t) find the page (you('re|’re| are| were) )?looking for/i)?.[0]
      // (A site that sends a closed job to its own "closed" page, hirebridge's ClosedJob.aspx, 2026-12-04.)
      // (Or "not found" page: Paylocity's /Recruiting/Jobs/JobNotFound, 2026-12-08.)
      || (/\/closed-?job(\.aspx)?\b|[?&/]job-?closed\b|\/expired-?job\b|\/job-?not-?found\b/i.test(location.pathname + location.search) ? 'closed job page' : '')
      // (A dead link, "404: Not found" on Timeleft's careers page, 2026-12-01: the page's title or main heading.)
      || (/\b404\b.{0,20}not found|page not found/i.test(`${document.title} ${cleanText(deepQuery(document, 'h1, h2').find(isShown)?.textContent || '')} ${text.slice(0, 400)}`) ? '404: page not found' : '');
  }

  /** Closes a cookie banner the way a person would, declining what is optional; true when clicked. */
  // A cookie or consent banner (Cookiebot, OneTrust, Usercentrics, Didomi, CookieYes…): its tick boxes
  // (Necessary, Statistics, Marketing) are never application questions.
  // (2026-11-29: also Osano, TrustArc, Termly, iubenda, Axeptio, Quantcast's "qc-cmp2", consentmanager's
  // "cmpbox", Sourcepoint, CookieHub, Klaro and Ketch, whose toggles made a job page look like a form.)
  const COOKIE_BANNER = /cookie|CybotCookiebot|onetrust|usercentrics|didomi|cookieyes|\bcky-|\bcmp[-_]|consent[-_]?(banner|manager|dialog|modal)|gdpr[-_]?(banner|cookie)|osano|\btruste[-_]|trustarc|termly|iubenda|axeptio|qc-cmp|cmpbox|cmpwrapper|\bsp_message|klaro|\bketch[-_]/i;
  // A layer that floats over the page (fixed or sticky) or is a dialog, and speaks of cookies or tracking.
  const COOKIE_WORDS = /\bcookies?\b|\btracking\b|\btraceurs\b/i;
  const COOKIE_REAL_BOX = 'textarea, select, input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]):not([type="button"]):not([type="submit"])';
  function cookieBanner(element) {
    // Only a tick box, a switch or a button is judged by the words of the layer around it.
    const toggle = (element.tagName === 'INPUT' && ['checkbox', 'radio'].includes(element.type))
      || ['checkbox', 'switch', 'button'].includes(element.getAttribute?.('role') || '') || element.tagName === 'BUTTON';
    for (let node = element, depth = 0; node && depth < 15; node = node.parentElement || node.getRootNode?.()?.host || null, depth += 1) {
      // Never the page itself ("cookies-accepted" on <body>), and only a block holding tick boxes and
      // buttons, as banners do: one with text, email, upload or list fields is a real form.
      if (['BODY', 'HTML'].includes(node.tagName)) return false;
      if (COOKIE_BANNER.test(`${node.id || ''} ${typeof node.className === 'string' ? node.className : ''}`)) return !node.querySelector?.(COOKIE_REAL_BOX);
      // (2026-11-29) A consent tool QTS does not know by name: a floating layer or dialog about cookies or
      // tracking, with tick boxes only (never an application dialog's "I consent to the processing…").
      if (toggle && node !== element && (node.getAttribute?.('role') === 'dialog' || node.tagName === 'DIALOG' || node.getAttribute?.('aria-modal') === 'true'
        || ['fixed', 'sticky'].includes(getComputedStyle(node).position))) {
        return COOKIE_WORDS.test(cleanText(String(node.textContent || '').slice(0, 3000))) && !node.querySelector?.(COOKIE_REAL_BOX);
      }
    }
    return false;
  }

  /**
   * A pop-up that hides the job page (2026-12-01, justjoin.it: "We see you're back! Did you manage to complete
   * your application?", an open Log in menu): the page library marks everything else aria-hidden, so the job's
   * own Apply is not seen. Closed as a person closes it (its ×, Close, Skip, Not now…; else Escape), but never a
   * pop-up holding application questions (an Easy Apply form). Whether one was closed.
   */
  function closeBlockingPopup() {
    const pageHidden = [...(document.body?.children || [])].some((element) => element.getAttribute('aria-hidden') === 'true' || element.hasAttribute('inert'));
    if (!pageHidden) return false;
    const popups = deepQuery(document, '[role="dialog"], [aria-modal="true"], [role="presentation"], [role="menu"]')
      .filter((element) => isShown(element) && !QTS_UI_HOSTS.some((name) => element.closest?.(`[${name}]`)));
    const popup = popups.at(-1);
    if (!popup) return false;
    // An application form in the pop-up is the way on: never closed.
    const questions = deepQuery(popup, 'input:not([type="hidden"]):not([type="search"]), textarea, select')
      .filter((element) => isShown(element) && !/search|newsletter|subscribe/i.test(`${element.name} ${element.id} ${element.placeholder || ''}`));
    if (questions.length) return false;
    const words = (element) => cleanText(element.innerText || element.textContent || element.getAttribute('aria-label') || '');
    const close = deepQuery(popup.parentElement || popup, 'button, [role="button"], a')
      .find((element) => isShown(element) && (/^(close|×|✕|✖|x|skip|not now|maybe later|no,? thanks|dismiss|cancel)$/i.test(words(element))
        || /\b(close|dismiss)\b/i.test(element.getAttribute('aria-label') || '')));
    if (close) {
      press(close);
      return true;
    }
    for (const target of [popup, document]) target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
    return true;
  }

  /**
   * A product tour's guide drawn over the page (Pendo on ADP's sign-in, 2026-12-08: its backdrop covered the
   * "Email or Mobile Number" box, which QTS then took for hidden): closed with its own ×, as a person closes it.
   * Whether one was closed.
   */
  function closeProductTour() {
    const close = deepQuery(document, '[id^="pendo-close-guide"], ._pendo-close-guide')
      .find((element) => element.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }));
    if (!close) return false;
    close.click();
    return true;
  }

  /**
   * A privacy notice over the page that must be agreed to first (ADP's "Privacy Policy … Consent & Continue" over its
   * sign-in, 2026-12-08: the email box under it read as hidden). Agreed as an account page's other agreements are
   * (decision 2026-11-06). Never a cookie banner (declined), never a window with boxes to fill. The button's words, or ''.
   */
  const CONSENT_BUTTON = /^(i )?(consent|agree|accept)( (&|and) (continue|proceed))?$/i;
  function acceptPrivacyNotice() {
    const layers = deepQuery(document, '[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog, [data-sdf-modal]')
      .filter((layer) => isShown(layer) && !insideQtsUi(layer) && !cookieBanner(layer));
    for (const layer of layers.reverse()) {
      const text = cleanText(layer.innerText || layer.textContent || '').slice(0, 1500);
      if (!/\b(privacy|personal (information|data)|data protection)\b/i.test(text) || COOKIE_WORDS.test(text)) continue;
      if (deepQuery(layer, 'input, textarea, select').some((box) => isShown(box) && !['checkbox', 'radio', 'hidden'].includes(box.type))) continue;
      const button = deepQuery(layer, 'button, [role="button"], sdf-button')
        .find((element) => element.checkVisibility?.() && !element.disabled && CONSENT_BUTTON.test(cleanText(element.innerText || element.textContent || element.getAttribute('aria-label') || '')));
      if (!button) continue;
      press(button);
      return cleanText(button.innerText || button.textContent || '').slice(0, 40);
    }
    return '';
  }

  function declineCookies() {
    closeProductTour();
    const button = allElements().find((element) => clickable(element)
      && (/^(decline|reject|refuse)( all)?( non-?necessary| non-?essential| optional| additional)?( cookies)?$|^(use |allow |accept )?(only )?(necessary|essential|required)( cookies)?( only)?$/i.test(startText(element))
        // "Deny" (Cookiebot) declines only inside a cookie banner; elsewhere it may mean something else.
        || (/^deny( all)?$/i.test(startText(element)) && cookieBanner(element))));
    if (!button) return false;
    button.click();
    return true;
  }

  function clickable(element) {
    return (element.tagName === 'A' || element.tagName === 'BUTTON' || element.getAttribute('role') === 'button'
      || (element.tagName === 'INPUT' && ['submit', 'button'].includes(element.type)))
      && isShown(element) && !element.disabled && element.getAttribute('aria-disabled') !== 'true';
  }

  /**
   * A start control that is no link or button (2026-11-29): a role="link", "menuitem" or "tab" in the
   * keyboard order, or a picture button (<input type="image" alt="Apply">). Never found before, so the
   * page's Sign in was clicked instead.
   */
  function startClickable(element) {
    if (clickable(element)) return true;
    if (element.disabled || element.getAttribute('aria-disabled') === 'true') return false;
    const role = element.getAttribute('role') || '';
    // (A tab not selected has tabindex -1 in a tab bar, as is usual: HiBob's "Application" tab, 2026-12-05.)
    if (['link', 'menuitem', 'tab'].includes(role) && (element.tabIndex >= 0 || (role === 'tab' && element.getAttribute('aria-selected') === 'false'))) return isShown(element);
    return element.tagName === 'INPUT' && element.type === 'image' && isShown(element);
  }

  /**
   * Auto Apply with APIs: a start control a page draws without a real button (a <div> with a click
   * handler or a pointer cursor) whose own words are a start word. The innermost such element, so a
   * click reaches whichever element holds the handler.
   */
  function plainStartControl(element) {
    // (2026-11-29: also a <label>, a bold or small word inside a clickable block, and a page component of
    // its own, <apply-button>, whose click handler a script added.)
    if (!['DIV', 'SPAN', 'LI', 'TD', 'P', 'LABEL', 'STRONG', 'B', 'EM', 'SMALL'].includes(element.tagName) && !element.tagName.includes('-')) return false;
    const quick = cleanText(element.textContent || '');
    if (!quick || quick.length > 80) return false;
    const text = startText(element);
    if (!(startWords(text, true) || NEXT_TEXT.test(text) || MANUAL_TEXT.test(text)) || !isShown(element) || element.getAttribute('aria-disabled') === 'true') return false;
    if (element.closest('a, button, [role="button"]')) return false;
    // Something says it takes a click: a handler, a pointer cursor, or a place in the keyboard order.
    if (!element.hasAttribute('onclick') && !(element.hasAttribute('tabindex') && element.tabIndex >= 0) && getComputedStyle(element).cursor !== 'pointer') return false;
    return ![...element.children].some(plainStartControl);
  }

  /** On a job board: whether this control leads out to the employer, not into the board's own application. */
  function leadsToEmployer(element) {
    if (EMPLOYER_WORDS.test(`${startText(element)} ${element.getAttribute('aria-label') || ''}`)) return true;
    if (element.tagName !== 'A' || !element.href) return false;
    try {
      return !HOSTED_BOARD.test(new URL(element.href).hostname);
    } catch {
      return false;
    }
  }

  /** A visible frame from another site that looks like an application form (a size no widget has). */
  function likelyFormFrame(frame) {
    const box = frame.getBoundingClientRect();
    return box.width >= 300 && box.height >= 200 && !frameDocument(frame)?.documentElement
      && /appl(y|ication)|candidate|career|recruit|\bjobs?\b/i.test(frame.src)
      && !NOT_FORM_FRAME.test(frame.src) && !/indeed|linkedin|glassdoor|ziprecruiter/i.test(frame.src);
  }

  // Words a person does not see on a control (2026-11-29): text kept for screen readers ("(opens in a new
  // tab)") and an icon font's ligature ("arrow_forward"). They kept "Apply now" from reading as a start.
  const UNSEEN_WORDS = '[class*="sr-only" i], [class*="visually-hidden" i], [class*="visuallyhidden" i], [class*="screen-reader" i], [class*="screenreader" i], [class*="assistive" i], [class*="a11y-hidden" i], [class*="material-icons" i], [class*="material-symbols" i]';
  /** A control's words as a person sees them on it. */
  function shownWords(element) {
    const own = buttonText(element);
    if (!element.firstElementChild) return own;
    const unseen = element.querySelector?.(UNSEEN_WORDS);
    // (Words in boxes side by side with no space between them, "<span>Apply</span><span>now</span>", are read apart.)
    if (!unseen && (/\s/.test(own) || element.childElementCount < 2)) return own;
    const skip = unseen ? [...element.querySelectorAll(UNSEEN_WORDS)] : [];
    const parts = [];
    const walker = (element.ownerDocument || document).createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (skip.some((hidden) => hidden.contains(node)) || node.parentElement?.checkVisibility?.() === false) continue;
      parts.push(node.nodeValue);
    }
    return cleanText(parts.join(' ')) || own;
  }

  // Arrows and pointers drawn as letters beside a start word ("Apply ->", "Apply now ⟶", "Next ❯").
  const ARROWS = /[→›»↗➔>⟶➜➝➞➟➠➡⇒⇨❯❱▸▶►‣⟩〉⮕↘]+/g;
  /**
   * A control's words without what is no word (2026-11-29): emoji, arrows, an icon's name, "(opens in a
   * new tab)", a duration ("Apply (2 min)"), a "+" or "•" in front; its end punctuation kept. A control
   * showing only a symbol ("×") is named by its own label ("Close"); one showing no words, by its
   * picture's alt text (an image link, <input type="image" alt="Apply">).
   */
  function controlText(element) {
    let text = shownWords(element);
    if (text && !/[\p{L}\p{N}]/u.test(text)) text = cleanText(element.getAttribute('aria-label') || element.getAttribute('title') || '') || text;
    if (!text) text = cleanText(element.getAttribute('alt') || element.getAttribute('title') || element.querySelector?.('img[alt]')?.getAttribute('alt') || '');
    return text
      .replace(/​/g, ' ')
      .replace(/[‌‍⁠︎️]/g, '')
      .replace(/\p{Extended_Pictographic}/gu, ' ')
      .replace(/\b[a-z]+(?:_[a-z]+)+\b/g, ' ')
      .replace(ARROWS, ' ')
      .replace(/[\s,–—-]*[([]?\s*opens? (in )?(a )?new (browser )?(tab|window)\s*[)\]]?\s*$/i, '')
      .replace(/\s*\(\s*\d+\s*(min(ute)?s?|sec(ond)?s?|clicks?)\.?\s*\)\s*$/i, '')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^[\s+\-–—•·*|]+|[\s+\-–—•·*|]+$/gu, '')
      .trim();
  }

  function startText(element) {
    return controlText(element)
      .replace(/[!?.,:;…]+$/u, '')
      .trim();
  }

  /**
   * The sign-in or sign-up window open over the page (2026-12-06, Workday's Tealium: a "Sign In" window over its
   * Create Account page, both with Email and Password boxes): the account step happens in it, the page behind is
   * not reachable. The innermost shown dialog holding a shown password or email box; null when none.
   */
  function accountWindow() {
    const layers = allElements().filter((element) => !insideQtsUi(element)
      && (['dialog', 'alertdialog'].includes(element.getAttribute('role') || '') || element.tagName === 'DIALOG' || element.getAttribute('aria-modal') === 'true')
      && isShown(element));
    return layers.reverse().find((layer) => deepQuery(layer, 'input').some((box) => isShown(box) && !box.disabled
      && (box.type === 'password' || box.type === 'email' || /e-?mail/i.test(`${box.getAttribute('data-automation-id') || ''} ${box.name || ''} ${box.id || ''} ${box.autocomplete || ''}`)))) || null;
  }

  function accountControls(pageType) {
    // (Only the open account window's boxes, when one is open.)
    const inWindow = accountWindow();
    const visible = allElements().filter((element) => {
      if (!['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName) || !isShown(element) || element.disabled) return false;
      if (inWindow && !inWindow.contains(element)) return false;
      const type = (element.getAttribute('type') || '').toLowerCase();
      // (Never a trap box for robots, Workday's "beecatcher": it stays empty and is no question, 2026-12-07.)
      if (/beecatcher|honeypot/i.test(`${element.getAttribute('data-automation-id') || ''} ${element.name || ''}`)) return false;
      return !['hidden', 'submit', 'button', 'image', 'reset'].includes(type) && !unrelatedBox(element);
    });
    const emailLike = (element) => element.type === 'email' || /e-?mail|user ?name|username|login/i.test(
      `${labelFor(element)} ${element.getAttribute('aria-label') || ''} ${element.placeholder || ''} ${element.name || ''} ${element.id || ''} ${element.getAttribute('data-automation-id') || ''} ${element.autocomplete || ''}`,
    );
    const anchor = visible.find((element) => element.type === 'password') || visible.find(emailLike);
    if (!anchor) return [];
    const form = formOf(anchor);
    const controls = visible.filter((element) => (form ? formOf(element) === form : !element.closest(PAGE_FRAME)));
    if (!controls.some(emailLike)) {
      const emails = visible.filter((element) => element.type !== 'password' && emailLike(element) && !element.closest(PAGE_FRAME));
      if (emails.length === 1) controls.unshift(emails[0]);
    }
    return controls;
  }

  // An account page's agreements ("I Agree", the terms, the privacy notice) are ticked as an
  // application's are (decision 2026-11-06); marketing and future-contact opt-ins never; other boxes
  // ("Remember me", "Show password") are left as they are.
  const ACCOUNT_AGREEMENT = /\b(i agree|agree|accept|consent|acknowledge|terms|privacy|i have read|data processing|gdpr)\b/i;
  const ACCOUNT_LEAVE = /\b(marketing|newsletters?|(future|other|new) (jobs?|roles?|opportunit\w*|vacanc\w*|positions?|openings?)|talent (pool|community|network)|sms|text messages?|updates|offers|promotional|job alerts?|contact me|remember me|keep me (signed|logged) in|stay (signed|logged) in|show password)\b/i;
  const tickBox = (element) => element.tagName === 'INPUT' ? element : null;
  const boxTicked = (element) => (tickBox(element) ? element.checked : element.getAttribute('aria-checked') === 'true');
  /** The account page's agreement boxes still unticked (in the account form, else on the page): [{ element, label }]. */
  function accountAgreements(form) {
    // (Only the open account window's, when one is open: never the page's behind it, 2026-12-06.)
    const inWindow = accountWindow();
    return allElements().filter((element) => ((element.tagName === 'INPUT' && element.type === 'checkbox') || element.getAttribute('role') === 'checkbox')
      && !element.disabled && !insideQtsUi(element) && (!inWindow || inWindow.contains(element))
      && (form ? formOf(element) === form || !formOf(element) : !element.closest(PAGE_FRAME)))
      .map((element) => {
        const label = element.closest('label') || (element.id && element.getRootNode().querySelector?.(`label[for="${CSS.escape(element.id)}"]`)) || null;
        const text = cleanText([labelFor(element), element.getAttribute('aria-label'), label ? textOf(label) : '', textOf(element.parentElement || element)].filter(Boolean).join(' ')).slice(0, 400);
        return { element, label, text };
      })
      .filter((entry) => (isShown(entry.element) || (entry.label && isShown(entry.label)))
        && ACCOUNT_AGREEMENT.test(entry.text) && !ACCOUNT_LEAVE.test(entry.text));
  }
  /** Ticks them; { ticked: [labels], left: [{ label, x, y }] } (left: for the worker's real click). */
  function tickAccountAgreements(form = null) {
    const ticked = [];
    const left = [];
    for (const entry of accountAgreements(form)) {
      const name = cleanText(labelFor(entry.element) || entry.text).slice(0, 80);
      if (!boxTicked(entry.element)) (entry.label && !entry.label.contains(entry.element) ? entry.label : entry.element).click();
      if (!boxTicked(entry.element) && entry.label && entry.label.contains(entry.element)) entry.label.click();
      if (boxTicked(entry.element)) { ticked.push(name); continue; }
      const centre = centreOf(isShown(entry.element) ? entry.element : entry.label);
      left.push({ label: name, ...(centre || {}) });
    }
    return { ticked, left };
  }

  /** Fill only identified account fields from Manager-approved candidate data; never returns values. */
  function fillAccountForm(values = {}) {
    const pageType = classifyPage().type;
    if (!['email_first_application', 'authentication_required', 'registration_required'].includes(pageType)) {
      return { ok: false, reason: 'The current page is not a supported email or account step.' };
    }
    const controls = accountControls(pageType);
    const assignments = new Map();
    const textOfControl = (element) => cleanText([
      labelFor(element), element.getAttribute('aria-label'), element.placeholder,
      element.name, element.id, element.autocomplete, element.getAttribute('data-automation-id'),
    ].filter(Boolean).join(' ')).toLowerCase();
    const passwords = controls.filter((element) => element.tagName === 'INPUT' && element.type === 'password');
    const registration = pageType === 'registration_required';
    const email = String(values.email || '').trim();
    const password = String(values.password || '');
    const firstName = String(values.firstName || '').trim();
    const lastName = String(values.lastName || '').trim();
    const fullName = [firstName, lastName].filter(Boolean).join(' ');

    for (const control of controls) {
      // Tick boxes are not account details: agreements are ticked below, the rest left as they are.
      if (control.type === 'checkbox' || control.type === 'radio') continue;
      const label = textOfControl(control);
      if (control.type === 'password') {
        if (!password) return { ok: false, reason: 'No employer-site password is saved. Enter the account details manually.' };
        if (passwords.length > (registration ? 2 : 1)) {
          return { ok: false, reason: 'The account page requests additional password details. Review it manually.' };
        }
        assignments.set(control, password);
        continue;
      }
      if (control.type === 'email' || /\b(e-?mail|username|user name|login)\b/.test(label)) {
        if (!email) return { ok: false, reason: 'The candidate has no saved email address for this account step.' };
        assignments.set(control, email);
        continue;
      }
      if (registration && /\b(first|given) ?name\b/.test(label)) {
        if (!firstName) return { ok: false, reason: 'The candidate has no saved first name for registration.' };
        assignments.set(control, firstName);
        continue;
      }
      if (registration && /\b(last|family|sur) ?name\b/.test(label)) {
        if (!lastName) return { ok: false, reason: 'The candidate has no saved last name for registration.' };
        assignments.set(control, lastName);
        continue;
      }
      if (registration && /\b(full name|your name)\b/.test(label)) {
        if (!fullName) return { ok: false, reason: 'The candidate has no saved name for registration.' };
        assignments.set(control, fullName);
      }
    }
    if (!email || !controls.some((element) => assignments.has(element) && element.type !== 'password')) {
      return { ok: false, reason: 'The account page has no recognized email or username field. Review it manually.' };
    }
    // A sign-in that asks for the email first (iCIMS, 2026-12-08: "Email", a privacy tick and "Next"; the password
    // or the sign-up comes on the page after): the email typed and its agreements ticked, its Next clicked as the
    // Sign in. Was a stop: "no recognized password field".
    const emailFirst = pageType === 'authentication_required' && !passwords.length;
    if (pageType !== 'email_first_application' && !passwords.length && !emailFirst) {
      return { ok: false, reason: 'The account page has no recognized password field. Review it manually.' };
    }
    const unrecognized = controls.filter((element) => !assignments.has(element) && element.type !== 'checkbox' && element.type !== 'radio');
    // A registration that also wants a CV or a typed security code (natek.eu, 2026-12-01): every detail QTS
    // knows is filled and its agreements ticked; the CV and the code are the Manager's.
    const managerOnly = (element) => element.type === 'file' || /captcha|security code|verification code|code from the image/i.test(textOfControl(element));
    if (registration && unrecognized.length && unrecognized.every(managerOnly)) {
      for (const [control, value] of assignments) if (!control.value) setNativeValue(control, value);
      tickAccountAgreements(controls.map(formOf).find(Boolean) || null);
      const asks = [unrecognized.some((element) => element.type === 'file') ? 'attach the résumé' : '',
        unrecognized.some((element) => element.type !== 'file') ? 'type the security code (CAPTCHA)' : ''].filter(Boolean).join(' and ');
      return { ok: false, reason: `QTS filled the account details here; ${asks} yourself, then click the site's register button.` };
    }
    if (unrecognized.length) {
      return { ok: false, reason: 'The account page asks for additional information. Review it manually.' };
    }
    // (A box that empties itself again, ADP's "Email or Mobile Number" 2026-12-08: named back, so the runner types it with
    // Chrome's own keyboard and fills again.)
    const refused = [];
    for (const [control, value] of assignments) {
      if (control.value === value) continue;
      // (A different value, Chrome's saved sign-in or an earlier typing, is replaced by this candidate's own, 2026-12-07:
      // was a stop for the Manager. The account is always this candidate's.)
      if (control.value) setNativeValue(control, '');
      setNativeValue(control, value);
      if (control.value !== value) {
        refused.push({ id: fieldId(control), detail: control.type === 'password' ? 'password' : value === email ? 'email'
          : value === firstName ? 'firstName' : value === lastName ? 'lastName' : 'fullName' });
      }
    }
    if (refused.length) return { ok: false, reason: 'The site did not accept the account details. Review the page manually.', typeReal: refused };
    const agreements = tickAccountAgreements(controls.map(formOf).find(Boolean) || null);
    return { ok: true, pageType, fieldsFilled: assignments.size, agreed: agreements.ticked, agreeLeft: agreements.left, ...(emailFirst ? { emailFirst: true } : {}) };
  }

  /**
   * Auto Apply: the sign-in page's email option ("Sign in with email", "Continue with email", "Use
   * email") beside Apple, Google, LinkedIn and the like. It is the only sign-in way QTS opens itself:
   * a social sign-in is never clicked.
   */
  const EMAIL_SIGN_IN = /^((sign ?in|log ?in|sign ?up|register|continue|apply|create (an )?account)\s+(with|using|via|by)\s+(your\s+|an?\s+)?e-?mail(\s+address)?|(use|with)\s+(your\s+)?e-?mail(\s+address)?(\s+instead)?|e-?mail)$/i;
  // Words of a sign-in chooser around a bare "Email" option.
  const SIGN_IN_AROUND = /\b(sign ?in|log ?in|sign ?up|register|create (an )?account|password|continue with|account)\b/i;
  function emailSignInControl(skip = []) {
    const tried = new Set(skip);
    // (2026-11-29) Never a mail link ("Apply via email", mailto:) or a share bar's "Email" icon: those sent
    // a job page into the account steps, which clicked them round after round. A bare "Email" counts
    // only in a sign-in chooser: a dialog, tabs or a form that speak of signing in (or hold a password),
    // beside a social sign-in, or on a page showing a password box.
    const passwordShown = () => [...document.querySelectorAll('input[type="password"]')].some(isShown);
    const chooser = (element) => {
      const around = closestAcross(element, '[role="dialog"], dialog, [aria-modal="true"], [role="tablist"], form');
      if (around && (SIGN_IN_AROUND.test(textOf(around).slice(0, 1500)) || around.querySelector('input[type="password"]'))) return true;
      for (let node = element.parentElement, depth = 0; node && depth < 3; node = node.parentElement, depth += 1) {
        if ([...node.querySelectorAll('a, button, [role="button"]')].some((other) => other !== element && SOCIAL_SIGN_IN.test(startText(other)))) return true;
      }
      return passwordShown();
    };
    return allElements().find((element) => isShown(element) && clickable(element)
      && (element.tagName === 'A' || element.tagName === 'BUTTON' || element.getAttribute('role') === 'button'
        || (element.tagName === 'INPUT' && ['button', 'submit'].includes(element.type)))
      && !insideQtsUi(element)
      && !/^mailto:/i.test(element.getAttribute('href') || '')
      && !element.closest('[class*="share" i], [id*="share" i], [aria-label*="share" i], .a2a_kit, .addthis_toolbox')
      && EMAIL_SIGN_IN.test(startText(element)) && !tried.has(startText(element))
      && (!/^e-?mail$/i.test(startText(element)) || chooser(element))) || null;
  }
  function hasEmailSignIn() {
    return Boolean(emailSignInControl());
  }
  function clickEmailSignIn(skip = []) {
    const control = emailSignInControl(skip);
    if (!control) return { ok: false };
    control.scrollIntoView({ block: 'center' });
    control.click();
    return { ok: true, text: startText(control) };
  }

  /**
   * Auto Apply: a way to apply without an account, which always comes before signing up or signing
   * in: a button or link ("Continue as guest", "Apply without an account", "No account? Apply as
   * guest", "Skip sign in", "Not now" on a sign-in pop-up), or a guest choice ("( ) Sign in  (•) Apply
   * as guest") followed by the page's Continue. Never a social sign-in, never QTS's own panel.
   */
  // (2026-11-29) The control's WHOLE words, never a guest phrase inside a longer text: an FAQ link "Can I
  // apply without an account?", "Join us as a guest at our Open Day" or "Webinar ohne Anmeldung" are no
  // way to apply. A question may come first ("No account? Continue as guest"): the way on is what follows it.
  const GUEST_WAY = /^((apply|continue|proceed|check ?out|go on|start)( now)? as (a )?guest( user)?|as a guest|guest (application|apply|checkout|user|access|login|sign[- ]?in)|(apply|continue|proceed|start)( now)? without (an? |creating (an? )?|having (an? )?)?(account|registering|registration|signing (in|up)|sign[- ]?(in|up)|log(ging)? ?in|profile)|no (account|sign[- ]?up|registration|login) (needed|required|necessary)|skip (sign[- ]?in|log ?in|registration|account( creation)?|creating an account)|continue without (an? )?(account|signing in|logging in|registering))( now| here| instead)?$/i;
  const NO_ACCOUNT_ASKED = /^(no account|(you )?don['’]?t have an? (account|profile)|not registered( yet)?|new (here|user|candidate)|first time( here)?|no (login|profile))$/i;
  const AFTER_NO_ACCOUNT = /^(apply|apply (here|now|directly)|continue|start( (your |the )?application)?)$/i;
  const GUEST_NOT = /(^|[^\p{L}])(webinars?|events?|faq|help|hilfe|veranstaltung\w*|messe|aide|(é|e)v(é|è|e)nements?|ayuda|ajuda|aiuto|eventos?|wydarzeni\w*|eveniment\w*|evenementen)(?![\p{L}])/iu;
  function guestWords(raw) {
    const text = cleanText(raw);
    if (!text || text.length > 80 || GUEST_NOT.test(text)) return false;
    const asked = text.lastIndexOf('?');
    const question = asked >= 0 ? cleanText(text.slice(0, asked)).replace(/^[¿¡]/, '') : '';
    const rest = cleanText(asked >= 0 ? text.slice(asked + 1) : text).replace(/[!.,:;…]+$/u, '').trim();
    if (!rest || question.split(' ').length > 6) return false;
    if (GUEST_WAY.test(rest)) return true;
    if (question && NO_ACCOUNT_ASKED.test(question) && AFTER_NO_ACCOUNT.test(rest)) return true;
    // Other languages: the guest words with at most a verb or two around them ("Als Gast bewerben",
    // "Weiter ohne Anmeldung", "Kein Konto? Als Gast fortfahren").
    return GUEST_WAY_INTL.test(rest) && rest.split(' ').length <= 6;
  }
  /** A guest way shown as a control: its whole words, never a help, FAQ or event link, or a link inside a paragraph. */
  function guestControl(element) {
    if (!guestWords(controlText(element))) return false;
    try {
      const href = element.getAttribute('href');
      if (href && /faq|help|support|blog|event|webinar|news|article|press/i.test(new URL(href, location.href).pathname)) return false;
    } catch { /* not an address */ }
    const paragraph = element.closest('p, li');
    return !paragraph || textOf(paragraph).length <= 120;
  }
  // The same in the other languages of MSK's job sites (2026-11-29): German, French, Spanish, Portuguese,
  // Italian, Dutch, Polish, Romanian ("Als Gast bewerben", "Postuler sans compte", "Continuar como
  // invitado", "Aplikuj bez logowania", "Aplică fără cont"…). Letters outside a–z need \p{L} edges.
  const GUEST_WAY_INTL = /(^|[^\p{L}])(als gast|ohne (konto|benutzerkonto|registrierung|anmeldung|login|einloggen)|(en tant qu['’]|comme )invit[ée]|sans (compte|inscription|connexion|vous connecter|cr[ée]er de compte)|como (invitado|convidado)|sin (cuenta|registro|registrarse|iniciar sesi[oó]n)|sem (conta|cadastro|registo|registro|login|iniciar sess[aã]o)|come ospite|senza (account|registrazione|accesso|login)|als gast|zonder (account|registratie|registreren|in te loggen|inloggen)|jako go[śs][ćc]|bez (logowania|rejestracji|konta|zak[łl]adania konta|zalogowania)|ca (invitat|vizitator)|f[ăa]r[ăa] (cont|[îi]nregistrare|autentificare|logare))(?![\p{L}])/iu;
  // "Not now", "Close", "Cancel" on a sign-in pop-up, in the languages of MSK's job sites.
  const NOT_NOW = /^(not now|maybe later|no,? thanks|no thank you|skip( for now)?|later|close|dismiss|cancel|no,? continue|nicht jetzt|sp(ä|ae)ter|schlie(ß|ss)en|abbrechen|pas maintenant|plus tard|fermer|annuler|ahora no|m(á|a)s tarde|cerrar|cancelar|agora n(ã|a)o|mais tarde|fechar|non ora|pi(ù|u) tardi|chiudi|annulla|niet nu|sluiten|annuleren|nie teraz|p(ó|o)(ź|z)niej|zamknij|anuluj|nu acum|mai t(â|a)rziu|(î|i)nchide|anuleaz(ă|a))$/iu;
  const CLOSE_NAME = /^(close|dismiss|schlie(ß|ss)en|fermer|cerrar|fechar|chiudi|sluiten|zamknij|(î|i)nchide)\b/iu;
  // A pop-up asking to sign in: a short dialog or floating layer that says so, holding a sign-in form
  // (its password) or no box at all ("Sign in to save jobs", Sign in, Create account, ×).
  const SIGN_IN_PROMPT = /\b(sign ?in|log ?in|create (an )?account|sign ?up|register)\b|(^|[^\p{L}])(anmelden|einloggen|registrieren|connexion|se connecter|s['’]inscrire|iniciar sesi(ó|o)n|reg(í|i)strate|registrarse|entrar|accedi|registrati|inloggen|registreren|zaloguj|zarejestruj|autentific\w*|conecteaz(ă|a)|(î|i)nregistr\w*)(?![\p{L}])/iu;
  const APPLICATION_HEADING = /^(apply|application|your application|bewerb|postul|candidat|sollicit|aplic|aplik)/i;
  const LAYER_NAME = /modal|pop-?up|dialog|overlay|lightbox|interstitial/i;
  function signInPrompt(layer) {
    const words = textOf(layer);
    if (!words || words.length > 800 || !SIGN_IN_PROMPT.test(words)) return false;
    // An application's own dialog ("Apply for Engineer" with its email box) keeps its Close.
    const heading = textOf(layer.querySelector('h1, h2, h3, [role="heading"]'));
    if (heading && APPLICATION_HEADING.test(heading) && !SIGN_IN_PROMPT.test(heading)) return false;
    const boxes = [...layer.querySelectorAll('input, select, textarea')].filter((box) => isShown(box)
      && !['hidden', 'submit', 'button', 'image', 'reset', 'checkbox', 'radio'].includes((box.type || 'text').toLowerCase()));
    return !boxes.length || boxes.some((box) => box.type === 'password');
  }
  // keepAccountWindows: on an account step a sign-in window holding its own password box is the account form,
  // never closed as a "Not now" (2026-12-06, Tealium: QTS closed Workday's Sign In window, then could not sign in).
  function guestWayControl(skip = [], { keepAccountWindows = false } = {}) {
    // (A guest way already taken once and still shown is not taken again: no loop on a page that does not change.)
    const tried = new Set(skip);
    // (A control's words are read only once it is a shown button or link: reading every element's text was slow.)
    const button = allElements().find((element) => clickable(element) && !insideQtsUi(element)
      && (element.tagName === 'A' || element.tagName === 'BUTTON' || element.getAttribute('role') === 'button' || element.getAttribute('role') === 'link'
        || (element.tagName === 'INPUT' && ['button', 'submit'].includes(element.type)))
      && !SOCIAL_SIGN_IN.test(startText(element)) && !tried.has(startText(element)) && guestControl(element));
    if (button) return { kind: 'button', element: button };
    // A guest choice: a radio (or a role="radio" option) whose label says it (each of its texts on its own).
    const choice = allElements().find((element) => ((element.tagName === 'INPUT' && element.type === 'radio') || element.getAttribute('role') === 'radio')
      && !insideQtsUi(element) && [labelFor(element), element.getAttribute('aria-label'), textOf(element.closest('label') || element)].some((text) => guestWords(text || '')));
    if (choice) return { kind: 'choice', element: choice };
    // "Not now" on a sign-in pop-up: closes it, the page behind goes on. (2026-11-29: also its "×" named
    // Close, a pop-up drawn as a floating layer, and one that hides the page behind it with aria-hidden:
    // once it is closed, the page's own Apply shows again. Never on an application's own dialog.)
    const layers = allElements().filter((element) => isShown(element) && !insideQtsUi(element)
      && (element.getAttribute('role') === 'dialog' || element.tagName === 'DIALOG' || element.getAttribute('aria-modal') === 'true'
        || (LAYER_NAME.test(`${element.id || ''} ${typeof element.className === 'string' ? element.className : ''}`) && getComputedStyle(element).position === 'fixed')));
    for (const layer of layers) {
      if (!signInPrompt(layer)) continue;
      if (keepAccountWindows && deepQuery(layer, 'input[type="password"]').some(isShown)) continue;
      const notNow = deepQuery(layer, 'button, a, [role="button"]').find((element) => isShown(element) && !tried.has(startText(element))
        && (NOT_NOW.test(startText(element)) || /^[×✕✖✗]$/.test(startText(element))
          || (/^[xX]$/.test(startText(element)) && CLOSE_NAME.test(cleanText(element.getAttribute('aria-label') || element.getAttribute('title') || '')))));
      if (notNow) return { kind: 'button', element: notNow, closes: true };
    }
    return null;
  }
  function hasGuestWay(skip = [], options = {}) {
    return Boolean(guestWayControl(skip, options));
  }
  /** Takes the guest way: clicks it, or picks the guest choice and then the page's Continue / Next. { ok, text }. */
  function clickGuestWay(skip = [], options = {}) {
    const found = guestWayControl(skip, options);
    if (!found) return { ok: false };
    const text = startText(found.element) || cleanText(labelFor(found.element));
    if (found.kind === 'button') {
      found.element.scrollIntoView({ block: 'center' });
      found.element.click();
      // (closed: a sign-in pop-up was closed; no page or tab comes of it, 2026-11-29.)
      return { ok: true, text, ...(found.closes ? { closed: true } : {}) };
    }
    (found.element.closest('label') || found.element).click();
    const scope = formOf(found.element) || document;
    const next = [...scope.querySelectorAll('button, input[type="submit"], input[type="button"], a, [role="button"]')]
      .find((element) => isShown(element) && /^(continue|next|proceed|start|apply|go)\b/i.test(startText(element)));
    if (next) next.click();
    return { ok: true, text, ...(next ? { then: startText(next) } : {}) };
  }

  /**
   * Auto Apply: the page's way to the other account step. "Sign up", "Register" and "Create account"
   * are one ('create'); "Sign in", "Log in" and "Login" are one ('sign_in'). Social sign-ins never.
   */
  // (2026-11-29: 'create' is the control's whole words: "Join our Talent Community", "Sign up for job
  // alerts", "Register your interest" and the careers menu's "Join us" are no account.)
  const ACCOUNT_SWITCH = {
    create: /^((create|open) (an |your |a new |new )?(candidate )?account( (now|here|to apply))?|sign ?up( (now|here|to apply))?|register( (now|here|to apply))?|join( now)?|new (user|account|candidate)(\?? ?(register|sign ?up|create (an )?account)( here| now)?)?|i'?m new( here)?|(new here|no account|don['’]?t have an account)\?? ?(create (an |your |one )?account|create one|sign ?up|register)( here| now)?|not registered( yet)?\??( (register|sign ?up|create (an )?account)( here| now)?)?)$/i,
    sign_in: /^(sign ?in|log ?in|login)\b/i,
  };
  const NOT_ACCOUNT_SWITCH = /\b(alerts?|news ?letters?|talent|interest|community|network|pool|team|events?|webinars?)\b/i;
  const SOCIAL_SIGN_IN = /\b(with|using|via)\s+(google|apple|linkedin|microsoft|facebook|github|indeed|twitter|x|seek|xing)\b/i;
  function accountSwitchControl(kind) {
    const pattern = ACCOUNT_SWITCH[kind];
    if (!pattern) return null;
    const found = allElements().filter((element) => isShown(element) && clickable(element) && !insideQtsUi(element)
      && (element.tagName === 'A' || element.tagName === 'BUTTON' || element.getAttribute('role') === 'button' || element.getAttribute('role') === 'link'
        || (element.tagName === 'INPUT' && ['button', 'submit'].includes(element.type)))
      && pattern.test(startText(element)) && !SOCIAL_SIGN_IN.test(startText(element))
      && !(kind === 'create' && NOT_ACCOUNT_SWITCH.test(startText(element))));
    // (Several "Sign In" too, 2026-12-07: Workday's page header has one beside the sign-up form's "Already have an
    // account? Sign In": the one by the form, as below; was the first on the page, the header's.)
    if (found.length < 2) {
      // A bare "Join" leads to an account only when its address says so (or it sits by the sign-in form, below).
      const lone = found[0];
      if (!lone || kind !== 'create' || !/^join( now)?$/i.test(startText(lone))) return lone || null;
    }
    // Several (or a bare "Join"): the one by the page's sign-in or account form first, then one outside the
    // header and menus, then any. A bare "Join" only with an address that says registration.
    const anchor = [...document.querySelectorAll('input[type="password"]')].find(isShown) || [...document.querySelectorAll('input[type="email"]')].find(isShown) || null;
    const byForm = (element) => Boolean(anchor && (sameBlock(anchor, element) || closestAcross(anchor, 'section, aside, [role="dialog"], dialog, main, article')?.contains(element)));
    const registers = (element) => /register|sign-?up|create-?account|registration|account\/(new|create)|new-?account/i.test(element.getAttribute('href') || '');
    const usable = found.filter((element) => !/^join( now)?$/i.test(startText(element)) || registers(element) || byForm(element));
    return usable.find(byForm) || usable.find((element) => !closestAcross(element, PAGE_FRAME)) || usable[0] || null;
  }
  function hasAccountSwitch(kind) {
    return Boolean(accountSwitchControl(kind));
  }
  function clickAccountSwitch(kind) {
    const control = accountSwitchControl(kind);
    if (!control) return { ok: false };
    control.scrollIntoView({ block: 'center' });
    control.click();
    return { ok: true, text: startText(control) };
  }
  /**
   * Auto Apply: the page's "send the verification email again" (2026-12-06, Workday's sign-in with an account
   * not verified yet: "Resend Account Verification"), so a fresh link comes to the mailbox. Never Submit.
   */
  const RESEND_VERIFICATION = /^((re-?send|send( me)?( (a|an|the))?( new)?|request( (a|an|the))?( new)?)( (account|e-?mail|verification|activation))+( (e-?mail|link|code))?|re-?send( it)?|send (it )?again)\b/i;
  function clickResendVerification({ dryRun = false } = {}) {
    const control = allElements().find((element) => isShown(element) && clickable(element) && !insideQtsUi(element)
      && (['A', 'BUTTON'].includes(element.tagName) || /^(button|link)$/i.test(element.getAttribute('role') || ''))
      && RESEND_VERIFICATION.test(startText(element)) && !/submit|apply/i.test(startText(element)));
    if (!control) return { ok: false };
    if (dryRun) return { ok: true, text: startText(control) };
    control.scrollIntoView({ block: 'center' });
    control.click();
    return { ok: true, text: startText(control) };
  }
  /** What the page says now (its alerts and errors first, then its text), for the account step's outcome. */
  function accountMessage() {
    const alerts = allElements().filter((element) => isShown(element) && !insideQtsUi(element)
      && (/^(alert|status)$/i.test(element.getAttribute('role') || '') || /(^|[\s_-])(error|alert|invalid|warning|notice|message)([\s_-]|$)/i.test(element.className || '')))
      .map((element) => cleanText(textOf(element))).filter((text) => text && text.length < 400);
    return { alerts: [...new Set(alerts)].slice(0, 10), text: cleanText(document.body?.innerText || '').slice(0, 4000), url: location.href };
  }

  /**
   * Auto Apply: one look at the page instead of several asks: its questions shown, its kind, a human
   * check, a start / continue button (looked for, never clicked), and a "Sign in with email" option.
   */
  function pageLook() {
    const fields = scanForm().filter((field) => !field.hidden && !field.disabled).length;
    const page = classifyPage();
    const start = clickStart([], { assistant: true, probe: true });
    // (2026-11-29) A guest way, or a sign-in pop-up's "Not now" / "×" over the job page, is a way on too:
    // the finder takes it, then the Apply behind it (a pop-up hiding the page left no start to see).
    const guest = start?.ok ? null : guestWayControl([]);
    return { fields, page, gate: pageGate(), start: guest ? { ok: true, action: 'guest', text: startText(guest.element) || cleanText(labelFor(guest.element)) } : start, emailSignIn: hasEmailSignIn() };
  }
  /** Auto Apply: an account page's kind and what it says now, in one look. */
  function accountLook() {
    return { type: classifyPage()?.type || '', ...accountMessage() };
  }

  /** Click only the account step's own Continue, Sign in, or Create account action. */
  // Workday keeps its real button hidden from screen readers (aria-hidden) and lays a see-through
  // "click_filter" with role="button" exactly over it: a person's click lands on that layer (2026-11-30,
  // NVIDIA's Sign In). The layer over this button, or null.
  function clickCover(button) {
    const cover = button?.parentElement?.querySelector(':scope > [data-automation-id="click_filter"]');
    if (!cover || !isShown(cover)) return null;
    const [a, b] = [button.getBoundingClientRect(), cover.getBoundingClientRect()];
    return a.width > 0 && Math.abs(a.left - b.left) < 4 && Math.abs(a.top - b.top) < 4 && Math.abs(a.width - b.width) < 8 ? cover : null;
  }

  /**
   * Which account box a Workday page shows, by its own submit button (in the open account window when there is
   * one): 'create' (createAccountSubmitButton), 'sign_in' (signInSubmitButton), or '' (not Workday's).
   */
  function workdayAccountKind(inWindow = accountWindow()) {
    const shown = (id) => deepQuery(inWindow || document.documentElement, `[data-automation-id="${id}"]`)
      .some((button) => button.checkVisibility?.({ checkVisibilityCSS: true }) || Boolean(clickCover(button)));
    if (shown('createAccountSubmitButton')) return 'create';
    if (shown('signInSubmitButton')) return 'sign_in';
    return '';
  }

  function clickAccountAction(pageType, { dryRun = false } = {}) {
    const patterns = {
      // (Also "Sign in and apply" under one email box, Talent Hawk 2026-12-08: "found no single Sign in button".)
      email_first_application: /^(continue|next|next step|proceed|(sign ?in|log ?in) (and|to) apply|continue with e-?mail)$/i,
      // "Sign in", "Log in" and "Login" are one; "Sign up", "Register" and "Create account" are one.
      authentication_required: /^(sign ?in|log ?in|login|continue|next|(sign ?in|log ?in) (and|to) apply|continue with e-?mail)$/i,
      registration_required: /^((create|open) (an |your |a new |new )?account|register|sign ?up|continue|next)$/i,
    };
    const pattern = patterns[pageType];
    if (!pattern) return { ok: false, error: 'This account step cannot be continued automatically.' };
    // (The open account window's own button only: never the page header's "Sign In" behind it.)
    const inWindow = accountWindow();
    // Workday's own Create Account / Sign In submit button, by its name (2026-12-07): never the "Create Account" link
    // of its sign-in box, nor a second button with the same words ("found no single button" stopped it).
    const workdayId = { registration_required: 'createAccountSubmitButton', authentication_required: 'signInSubmitButton' }[pageType];
    const workdayButton = workdayId ? deepQuery(inWindow || document.documentElement, `[data-automation-id="${workdayId}"]`)
      .find((button) => !button.disabled && (button.checkVisibility?.({ checkVisibilityCSS: true }) || Boolean(clickCover(button)))) : null;
    if (workdayButton) {
      if (dryRun) return { ok: true, dryRun: true, text: startText(workdayButton), button: workdayId };
      const target = clickCover(workdayButton) || workdayButton;
      target.scrollIntoView({ block: 'center' });
      target.click();
      return { ok: true, text: startText(workdayButton), ...(target !== workdayButton ? { cover: true } : {}) };
    }
    const controls = accountControls(pageType);
    const form = controls.map(formOf).find(Boolean) || null;
    let buttons = allElements().filter((element) => (clickable(element) || (!element.disabled && Boolean(clickCover(element))))
      && (element.tagName === 'A' || element.tagName === 'BUTTON' || element.tagName === 'INPUT' || element.getAttribute('role') === 'button')
      && pattern.test(startText(element))
      && (!inWindow || inWindow.contains(element))
      && (form ? formOf(element) === form : !element.closest(PAGE_FRAME)));
    // Several with the same words and no <form> around the boxes (2026-11-30, Workday: the page header's
    // "Sign In" and the sign-in box's own): the one nearest the typed boxes, then the box's submit button.
    if (buttons.length > 1 && controls.length) {
      const stepsUp = (button) => {
        let depth = 0;
        for (let node = button; node; node = node.parentElement || node.getRootNode?.()?.host || null, depth += 1) {
          if (controls.some((control) => node.contains(control))) return depth;
        }
        return Infinity;
      };
      const nearest = Math.min(...buttons.map(stepsUp));
      buttons = buttons.filter((button) => stepsUp(button) === nearest);
    }
    if (buttons.length > 1) {
      const submits = buttons.filter((button) => (button.getAttribute('type') || '').toLowerCase() === 'submit');
      if (submits.length === 1) buttons = submits;
    }
    // (What competed, for the log: "BUTTON signInSubmitButton: Sign In", 2026-12-06.)
    const named = (button) => `${button.tagName} ${button.getAttribute('data-automation-id') || button.id || ''}: ${startText(button).slice(0, 24)}`.trim();
    // (None, but the box's own button is there greyed out: the site keeps it off, Talent Hawk's "Sign in and apply"
    // 2026-12-08, also with a valid email typed; said as it is.)
    const greyed = !buttons.length && form ? [...form.querySelectorAll('button, input[type="submit"]')]
      .find((element) => element.disabled && isShown(element) && pattern.test(startText(element))) : null;
    if (buttons.length !== 1) return { ok: false, error: 'No single safe account Continue, Sign in, or Create account button was found.', candidates: buttons.slice(0, 6).map(named), controls: controls.length, ...(greyed ? { greyed: startText(greyed) } : {}) };
    const button = buttons[0];
    if (dryRun) return { ok: true, dryRun: true, text: startText(button), button: named(button) };
    // (Workday's click layer over the button takes the click: in its sign-in window the button under it ignores
    // a click of its own, Centific 2026-12-06, so nothing happened for 21 s.)
    const target = clickCover(button) || button;
    target.scrollIntoView({ block: 'center' });
    target.click();
    return { ok: true, text: startText(button), ...(target !== button ? { cover: true } : {}) };
  }

  // A control's words starting an application in some language ("Apply …", "Bewerben …", "Postuler …"):
  // while one is on the page, its Sign in is not clicked in its place (2026-11-29).
  const APPLY_LIKE = /^(apply(?![\p{L}])|bewerben|bewirb|zur bewerbung|bewerbung starten|postul|sollicit|aplic(ă|a|ar)(?![\p{L}])|aplikuj|zaaplikuj|candidat(e-se|ar|eaz|er)|candidati(?![\p{L}])|reageer|inscr(i|í)b|solicitar)/iu;
  // Blocks of other jobs on a job page: their Apply is another job's (2026-11-29, Phenom's similar-job cards).
  const OTHER_JOBS = /\b(similar|related|recommended|suggested|other|more|recently viewed) (jobs?|roles?|positions?|openings?|vacancies|opportunities)\b|\b(jobs?|roles?|positions?) you (may|might) (also )?(like|be interested in)\b|\byou (may|might) also like\b|\bpeople also viewed\b|(ä|ae)hnliche (jobs|stellen(angebote)?)|weitere (jobs|stellen(angebote)?)|(offres|emplois) similaires|autres offres|(ofertas|empleos) similares|otras ofertas|vagas (semelhantes|similares)|outras vagas|(offerte|annunci|lavori) simili|altre offerte|(vergelijkbare|soortgelijke|andere) vacatures|(podobne|inne) oferty|(joburi|locuri de munc(ă|a)|anun(ț|ţ|t)uri) similare/iu;
  const OTHER_JOBS_NAME = /\b(similar|related|recommended|suggested|more|other) ?(jobs?|roles?|positions?)\b|\bjob ?(carousel|recommendations?|suggestions?)\b|\brecently ?viewed\b/i;
  /** Whether a control sits in a block of other jobs ("Similar jobs", "You may also like"), not the job's own. */
  function inOtherJobs(control) {
    for (let node = control.parentElement, depth = 0; node && depth < 10 && !['BODY', 'HTML', 'MAIN'].includes(node.tagName); node = node.parentElement, depth += 1) {
      // The block holding the page's own title is the job's.
      if (node.querySelector('h1')) return false;
      const named = `${node.id || ''} ${typeof node.className === 'string' ? node.className : ''} ${node.getAttribute('aria-label') || ''}`
        .replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_]+/g, ' ');
      if (OTHER_JOBS_NAME.test(named) || OTHER_JOBS.test(named)) return true;
      const heading = node.querySelector(':scope > h2, :scope > h3, :scope > h4, :scope > [role="heading"], :scope > header h2, :scope > header h3, :scope > div > h2, :scope > div > h3');
      if (heading && OTHER_JOBS.test(textOf(heading).slice(0, 120))) return true;
    }
    return false;
  }
  /** The job's own number in the page's address (its longest run of 5 or more digits) or its id, lower case; '' when none. */
  function pageJobId() {
    const address = `${location.pathname}${location.search}`;
    const uuid = address.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0];
    if (uuid) return uuid.toLowerCase();
    return (address.match(/\d{5,}/g) || []).sort((a, b) => b.length - a.length)[0] || '';
  }
  // A question that only an application asks: a required one, a long text, a name or a phone, or an email
  // or upload inside a form (a stray "Your email" or CV drop zone on a job page is none of them).
  const NAME_OR_PHONE = /\b((first|last|full|given|family|sur|middle) ?name|your name|name|phone|mobile|telephone)\b/i;
  function strongBox(field, element) {
    if (field.required || field.kind === 'textarea' || NAME_OR_PHONE.test(String(field.label || ''))) return true;
    const emailOrFile = field.kind === 'file' || field.kind === 'email' || /e-?mail/i.test(String(field.label || ''));
    return emailOrFile && Boolean(ownForm(element) || element?.closest?.('[data-automation-id^="formField-"], fieldset'));
  }

  /**
   * On a job page without a form: clicks what starts the application ("Apply for this job"; on a
   * second screen "Apply manually"), or a plain Next/Continue on a page without application fields.
   * Only when no application action exists does it use a visible sign-in/register link. An embedded
   * form takes priority over that fallback.
   * { ok, text } | { ok, frameUrl } | { email } | { ok: false }.
   */
  /**
   * A sign-in or create-account form around a control: one with a password box, or one asking only for
   * an email. Its Continue / Next is signing in, never a start or continue signal (Normal Apply).
   */
  function insideAccountForm(element) {
    const form = element.closest('form');
    if (!form) return false;
    const boxes = [...form.querySelectorAll('input, select, textarea')].filter((box) => isShown(box)
      && !['hidden', 'submit', 'button', 'image', 'reset', 'checkbox', 'radio'].includes((box.type || '').toLowerCase()));
    // (2026-11-29) One form around the whole page (ASP.NET, Sitecore) holding a header or side login:
    // only a control in the login's own small block is the login's, never the job's "Apply now".
    if (pageWideForm(form)) return boxes.some((box) => box.type === 'password' && smallShared(box, element, { boxes: 6, chars: 1000 }));
    if (boxes.some((box) => box.type === 'password')) return true;
    return boxes.length === 1 && (boxes[0].type === 'email' || /e-?mail/i.test(labelFor(boxes[0])));
  }

  /**
   * The page's way into the application form, clicked (or, probe, only named). Normal Apply (assistant)
   * takes a start / continue / guest signal even beside a sign-in or register form, never one inside
   * it, and never Sign in / Register / Create account itself; with several Continue buttons, the main one.
   */
  /**
   * The middle of the start button clickStart last clicked, on screen, for a real mouse click: { x, y },
   * or null when it is gone, hidden, or covered there by something else (a banner, a pop-up).
   */
  function startBox() {
    const marked = document.querySelector('[data-qts-start]');
    if (!marked?.isConnected) return null;
    const boxOfButton = (button) => {
      if (!isShown(button)) return null;
      button.scrollIntoView({ block: 'center', behavior: 'instant' });
      const box = button.getBoundingClientRect();
      if (box.width < 4 || box.height < 4) return null;
      const x = Math.round(box.left + box.width / 2);
      const y = Math.round(box.top + box.height / 2);
      if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return null;
      const there = document.elementFromPoint(x, y);
      return there && (there === button || button.contains(there)) ? { x, y } : null;
    };
    // (Covered there, justjoin.it's floating Apply card over its big Apply: the same start elsewhere.)
    const text = startText(marked);
    const same = allElements().filter((element) => element !== marked && element.tagName === marked.tagName && startText(element) === text);
    for (const button of [marked, ...same]) {
      const box = boxOfButton(button);
      if (box) return box;
    }
    return null;
  }

  function clickStart(alreadyClicked = [], { assistant = false, probe = false, apiFlow = false, realStart = false, prefer = '' } = {}) {
    const tried = new Set(alreadyClicked);
    // (2026-11-29: also a role="link", "menuitem" or "tab" control and a picture button, startClickable.)
    const candidates = allElements().filter((element) => (startClickable(element) || (apiFlow && plainStartControl(element))) && !tried.has(startText(element))
      && !(assistant && insideAccountForm(element)));
    const manual = candidates.find((element) => MANUAL_TEXT.test(startText(element)) && !/linkedin|indeed/i.test(startText(element)));
    const area = (element) => element.getBoundingClientRect().width * element.getBoundingClientRect().height;
    // The job's own start, as a person picks it (2026-11-29): an Apply word before the API flow's other
    // words ("Get started" on a recommendations pop-up); never one in another job's card ("Similar jobs",
    // "You may also like"); a link holding this job's own number before a bigger one; then the biggest.
    const jobId = pageJobId();
    // (2026-12-04, Veralto: the chatbot's "I'm interested" was bigger than the page's "Apply Now"): an Apply word
    // before the other start words, and never a control in a chat window.
    // An Apply that opened a list of the job's own links (Mozilla's "Apply Now" folding out one Greenhouse link per
    // country, 2026-12-04): the link carrying this job's number, or the list's only link.
    // (Read whether it is open or not: the list's links are in the page either way, and a second click folds it.)
    const opened = allElements().find((element) => element.getAttribute?.('aria-expanded') && element.getAttribute('aria-controls')
      && isStartText(startText(element)) && isShown(element));
    if (opened) {
      const list = opened.getRootNode().getElementById?.(opened.getAttribute('aria-controls'));
      const links = list ? [...list.querySelectorAll('a[href]')].filter((link) => /^https?:/i.test(link.href)) : [];
      const own = (jobId && links.find((link) => link.href.toLowerCase().includes(jobId))) || (links.length === 1 ? links[0] : null);
      if (own) {
        if (probe) return { ok: true, action: 'application', text: startText(own) || textOf(own) };
        return { ok: true, action: 'application', text: startText(own) || textOf(own), href: own.href };
      }
    }
    const tier = (element) => (!isStartText(startText(element)) ? 2 : APPLY_LIKE.test(startText(element).trim()) ? 0 : 1);
    const inChat = (element) => {
      // (Never the page's own <body>: Phenom marks it "ph-chatbot-parent-body".)
      for (let node = element, depth = 0; node && depth < 12 && !['BODY', 'HTML'].includes(node.tagName); node = node.parentElement, depth += 1) {
        if (/chat ?bot|chatbot|chat-?widget|live-?chat|intercom|drift-|botui|conversation-?(window|panel)/i.test(`${node.id || ''} ${typeof node.className === 'string' ? node.className : ''} ${node.getAttribute?.('aria-label') || ''}`)) return true;
      }
      return false;
    };
    const ownJob = (element) => (jobId && String(element.closest?.('a[href]')?.href || '').toLowerCase().includes(jobId) ? 0 : 1);
    const starts = candidates
      .filter((element) => startWords(startText(element), apiFlow) && (!apiFlow || !HOSTED_BOARD.test(location.hostname) || leadsToEmployer(element))
        && !inOtherJobs(element) && !inChat(element)
        // (A product's "Get Started" in the site's header is no start of the job: MongoDB's led to its Atlas
        // sign-up, 2026-12-04. Only real Apply words count there.)
        // (A tab of the job's own tab bar is no page header, though its bar may be named one: HiBob's
        // "mat-mdc-tab-header" around its "Application" tab, 2026-12-05.)
        && !(!isStartText(startText(element)) && closestAcross(element, PAGE_PARTS) && !(element.getAttribute('role') === 'tab' && element.closest('[role="tablist"]'))))
      .sort((a, b) => tier(a) - tier(b) || ownJob(a) - ownJob(b) || area(b) - area(a));
    // The application's own boxes, by the one shared filter (never the site's search, alert, newsletter,
    // chat, save, share, cookie or sign-in boxes). (2026-11-29) A box holds back only the start controls of
    // its own form or block: one stray box elsewhere on the job page (a job search, a language list, a CV
    // drop zone "to get matched") held back every Apply, and Sign in was clicked instead. A form the page
    // shows (3 boxes, a required one, or 2 with an email, upload, long text, name or phone) holds back
    // every start, as before.
    const boxes = scanForAssist().filter((field) => !field.hidden && !field.disabled && !field.unrelated && !field.account)
      .map((field) => ({ field, element: findField(field.id) })).filter((entry) => entry.element);
    const formHere = boxes.length >= 3 || boxes.some(({ field }) => field.required)
      || (boxes.length >= 2 && boxes.some(({ field, element }) => strongBox(field, element)));
    const heldBack = (control) => formHere || boxes.some(({ element }) => sameBlock(element, control));
    const hasApplicationFields = boxes.length > 0;
    // Auto Apply no longer uses a site's résumé import (2026-11-26): where a site offers "Apply Manually"
    // beside "Autofill with Resume" (Workday's choice), the manual way comes first, so QTS fills the site's
    // own pages. Normal Apply keeps "Autofill with Resume" first (the Manager's choice of 2026-11-22).
    // Never LinkedIn or Indeed.
    const withResume = candidates.find((element) => RESUME_START.test(startText(element)));
    const offersBoth = Boolean(withResume && manual);
    // ("Skip …" goes past a question: never while the page shows one.)
    const manualOpen = manual && !heldBack(manual) && !(hasApplicationFields && /^skip\b/i.test(startText(manual))) ? manual : null;
    const resumeOpen = withResume && !heldBack(withResume) ? withResume : null;
    const openStarts = starts.filter((element) => !heldBack(element));
    // (2026-12-04, the Manager: "click directly quickly") The button this site's saved route says leads to its
    // form, when it is one of the open starts shown here: chosen first. Every other rule stays (never a
    // held-back one, another job's, a sign-in or a mail link).
    const preferred = prefer ? openStarts.find((element) => startText(element) === prefer && isShown(element)
      && !/^mailto:/i.test(element.getAttribute('href') || '')) : null;
    const button = preferred || (apiFlow && offersBoth ? manualOpen : resumeOpen)
      || openStarts.find((element) => !/^mailto:/i.test(element.getAttribute('href') || '')) || manualOpen || null;
    if (button) {
      if (probe) return { ok: true, action: 'application', text: startText(button), ...(preferred ? { preferred: true } : {}) };
      // A link's own address, for when the page catches the click instead (an aggregator's sign-up box).
      const away = (element) => element?.tagName === 'A' && /^https?:/i.test(element.href || '')
        && element.href.split('#')[0] !== location.href.split('#')[0];
      // Auto Apply: a start control that is a plain link is read, not clicked (2026-11-25): its address is
      // opened in this same tab (navigate), so no new tab opens and nothing waits to see what the click
      // did. Never a LinkedIn / Indeed / Google apply link, a mail link, or one leading back to this page.
      const direct = apiFlow ? [button, button.closest('a[href]')].find(away) : null;
      if (direct && !/(^|\.)(linkedin|indeed|google)\.[a-z.]+$/i.test((() => { try { return new URL(direct.href).hostname; } catch { return ''; } })())) {
        return { ok: true, action: 'application', text: startText(button), href: direct.href, navigate: true };
      }
      button.scrollIntoView({ block: 'center' });
      // (Only the clicked control's own address, 2026-11-29: another start's was another job's.)
      const href = [button, button.closest('a[href]')].find(away)?.href || null;
      // Marked, so the runner can give this same button a real mouse click when the simulated one did
      // nothing (2026-12-01, justjoin.it: window.open is stopped by Chrome's pop-up blocker without one).
      for (const marked of document.querySelectorAll('[data-qts-start]')) marked.removeAttribute('data-qts-start');
      button.setAttribute('data-qts-start', '1');
      // A site learned to need it: left for the runner's real click at once.
      const box = realStart && !href ? startBox() : null;
      if (box) return { ok: true, action: 'application', text: startText(button), real: true, box };
      // (As a real click, 2026-12-01: Recruitee's "Apply" is a Radix tab that opens the form on mouse-down;
      // a bare click() left the form hidden.)
      press(button);
      return { ok: true, action: 'application', text: startText(button), ...(href ? { href } : {}) };
    }
    // Every start left open is a mail link: the job takes applications by email.
    if (openStarts.length) return { ok: false, email: true };
    // No start at all, and the ad asks for the CV by email ("Send your resume … to jobs@baserow.io", 2026-12-01):
    // an email application, never the site's own product "Sign up".
    if (!formHere && !starts.length && /\b(send|e-?mail|mail|forward|submit)\b[^.@]{0,80}\b(r[eé]sum[eé]|cv|application|cover letter)\b[^@]{0,120}\b[\w.+-]+@[\w-]+(\.[\w-]+)+/i.test(cleanText(document.body?.innerText || '').slice(0, 20000))) {
      return { ok: false, email: true };
    }
    // "To apply for this job please visit the following URL: https://airtable.com/… →" (a job board
    // that shows the employer's form as a written address after its Apply): that link, before any
    // Log In or account button of the board itself. (2026-11-29: held back, as a start is, only by a form
    // the page shows or a box in its own block.)
    if (!formHere) {
      const written = (text) => /^(https?:\/\/|www\.)\S{6,}/i.test(String(text).trim());
      const near = (element) => {
        for (let node = element.parentElement, depth = 0; node && depth < 3; node = node.parentElement, depth += 1) {
          const words = textOf(node);
          if (words.length > 600) break;
          if (/\bto apply\b|\bapply (here|at|via|on|through|using)\b|\bapplication (form|link)\b|\bvisit the following\b|\bapply for this (job|role|position)\b/i.test(words)) return true;
        }
        return false;
      };
      const link = candidates.find((element) => element.tagName === 'A' && /^https?:/i.test(element.href || '')
        && (() => { try { return new URL(element.href).hostname.replace(/^www\./, '') !== location.hostname.replace(/^www\./, ''); } catch { return false; } })()
        && written(startText(element) || element.textContent || '') && near(element) && isShown(element) && !heldBack(element));
      if (link) {
        if (probe) return { ok: true, action: 'application', text: startText(link) };
        link.scrollIntoView({ block: 'center' });
        link.click();
        return { ok: true, action: 'application', text: startText(link), href: link.href };
      }
    }
    if (!hasApplicationFields) {
      const continuations = candidates.filter((element) => NEXT_TEXT.test(startText(element)));
      // Several Continue buttons: Normal Apply takes the main (largest) one; otherwise only a single one.
      if (continuations.length === 1 || (assistant && continuations.length > 1)) {
        const continuation = [...continuations].sort((a, b) => area(b) - area(a))[0];
        if (probe) return { ok: true, action: 'application', text: startText(continuation) };
        continuation.scrollIntoView({ block: 'center' });
        continuation.click();
        return { ok: true, action: 'application', text: startText(continuation) };
      }
    }
    const frame = allElements().find((element) => element.tagName === 'IFRAME' && isShown(element)
      && /^https?:/i.test(element.src || '') && (FORM_FRAME.test(element.src) || (apiFlow && likelyFormFrame(element))));
    if (frame) return { ok: true, action: 'application', frameUrl: frame.src };
    // (2026-11-29, the Manager: "sign in / register only when nothing else leads on".) A start the page
    // shows, held back by boxes beside it (or a Continue held back by a question on the page), is no
    // reason to sign in: nothing is clicked, and the runner looks once more or says what it saw.
    const held = starts[0] || (manual && !manualOpen ? manual : null) || (withResume && !resumeOpen ? withResume : null)
      || (hasApplicationFields ? candidates.find((element) => NEXT_TEXT.test(startText(element))) : null);
    if (held) return { ok: false, blockedBy: 'fields', text: startText(held) };
    // Nor is a control that says Apply in words QTS does not know as a start ("Apply via our careers
    // portal", "Apply here, it takes 2 minutes"): the Manager is told instead.
    const applyLike = assistant ? null : candidates.find((element) => startText(element).length <= 60 && APPLY_LIKE.test(startText(element))
      && !notStart(startText(element)) && !ACCOUNT_ACTION_TEXT.test(startText(element)));
    if (applyLike) return { ok: false, blockedBy: 'start', text: startText(applyLike) };
    // Normal Apply never clicks Sign in / Register / Create account: those are the Manager's.
    // (Never a header or footer "Log in" to another site: the company's product login, Cribl's login.cribl.cloud
    // from cribl.io, 2026-12-08.)
    const siteOf = (host) => {
      const parts = String(host || '').toLowerCase().replace(/^www\./, '').split('.');
      return parts.slice(parts.length > 2 && /^(co|com|org|net|ac|gov|edu)$/.test(parts[parts.length - 2]) ? -3 : -2).join('.');
    };
    // (Nor one whose address says nothing of jobs: Verda's header "Log in" to console.verda.com, its product's console,
    // 2026-12-08.)
    const CAREER_ADDRESS = /job|career|candidate|appl(y|ica)|talent|recruit|hiring|vacanc|position|workday|icims|taleo|greenhouse|lever|smartrecruiters|successfactors|personio|teamtailor|recruitee|bamboohr|workable|\bats\b|hcm|pinpoint|rippling|avature|oraclecloud|join\.com|jobvite|breezy|eightfold/i;
    const productLogin = (element) => {
      const link = element.closest?.('a[href]');
      if (!link || !closestAcross(element, PAGE_PARTS)) return false;
      try {
        const target = new URL(link.href);
        return siteOf(target.hostname) !== siteOf(location.hostname) || !CAREER_ADDRESS.test(`${target.hostname}${target.pathname}`);
      } catch { return false; }
    };
    const account = assistant ? null : candidates.find((element) => ACCOUNT_ACTION_TEXT.test(startText(element)) && !productLogin(element));
    if (account) {
      account.scrollIntoView({ block: 'center' });
      account.click();
      const href = account.tagName === 'A' && /^https?:/i.test(account.href || '')
        && account.href.split('#')[0] !== location.href.split('#')[0] ? account.href : null;
      return { ok: true, action: 'account', text: startText(account), ...(href ? { href } : {}) };
    }
    return { ok: false };
  }

  function clickButton(kind) {
    const button = findButton(kind);
    if (!button) return { ok: false, error: `No single ${kind} button was found.` };
    button.scrollIntoView({ block: 'center' });
    button.click();
    return { ok: true, text: buttonText(button) };
  }

  /** After Submit: did the page confirm the application, show an error, or neither (yet)? */
  function pageOutcome() {
    const text = cleanText(document.body?.innerText || '');
    if (CONFIRMED_TEXT.test(text) || /\/(confirmation|thank-?you|thanks|applied|success)(\/|$|\?)/i.test(location.pathname)) {
      return { result: 'confirmed', evidence: (text.match(CONFIRMED_TEXT)?.[0] || location.pathname).slice(0, 200) };
    }
    const errors = fieldErrors();
    if (errors.length) return { result: 'error', evidence: errors.join(' · ').slice(0, 500) };
    return { result: 'unclear', evidence: text.slice(0, 300) };
  }

  // Auto Apply: the site's own "application submitted" page after the Manager's Submit, read strictly,
  // because finding one saves the bid on its own. Greenhouse ends its address in /confirmation ("Thank
  // you for applying. Your application has been received."), Workday says "You have submitted", others
  // write their own message. "Thank you for your interest" alone is not enough (job pages say it before
  // anyone applies), and "already applied/submitted" is not a new application.
  const SUBMITTED_SIGN = /thank(s| you) for (applying|your application|submitting( your application)?)|(your )?application (has been |was )?(successfully )?(received|submitted|sent)|we['’]?ve received your application|we have received your application|successfully (applied|submitted)|you have (successfully )?(submitted|applied)|your application (is|was|has been) (complete|submitted|received)|application (submitted|complete)\b/i;
  const ALREADY_APPLIED = /already (applied|submitted)|application has already been submitted/i;
  const SUBMITTED_PATH = /\/(confirmation|thank-?you|thanks|application-?submitted|submitted|success)(\/|$|\?)/i;
  // A job page telling a signed-in candidate they applied before (Workday: "You applied for this job on December 4,
  // 2026.", 2026-12-06). Never "Already applied? Log in to see your status", which job pages show to anyone.
  const APPLIED_BEFORE = /\byou (have )?(already )?applied (for|to) this (job|position|role|vacancy)(,? on [a-z0-9 ,./-]{4,30}\d)?|\byou have already applied\b(?! \?)|\byou['’]ve already applied\b/i;
  /** The words of a page saying this candidate already applied for the job, or ''. Read only. */
  function appliedBefore() {
    const text = cleanText(document.body?.innerText || '').slice(0, 20000);
    const match = text.match(APPLIED_BEFORE);
    return match ? match[0].trim() : '';
  }

  /**
   * Whether this page is the site's confirmation of a submitted application: its address or a strong
   * message says so, and the form is gone (no Submit button, no unanswered required question).
   * { confirmed, evidence } or { confirmed: false, already? }.
   */
  // A site that sends the candidate to their "My Applications" list instead of a thank-you page
  // (Akamai's career site: "Platform Engineer II … Status: Under Consideration … Applied on 11/19/2026").
  const LISTED_STATUS = /\b(applied on|date applied|submitted on|status\s*:|under consideration|in review|application received|new application)\b/i;
  /** Whether the page lists this job (its title) with an applied status, dated today when it shows a date. */
  function listedAsApplied(text, jobTitle) {
    const title = cleanText(jobTitle || '').toLowerCase();
    if (title.length < 6) return false;
    const lower = text.toLowerCase();
    const today = new Date();
    const [y, m, d] = [today.getFullYear(), today.getMonth() + 1, today.getDate()];
    for (let at = lower.indexOf(title); at >= 0; at = lower.indexOf(title, at + 1)) {
      const near = text.slice(at, at + title.length + 300);
      if (!LISTED_STATUS.test(near)) continue;
      // A date beside it must be today's (month/day or day/month, or year-month-day): an old application is not this one.
      const dates = [...near.matchAll(/\b(\d{1,4})[./-](\d{1,2})[./-](\d{1,4})\b/g)];
      if (!dates.length) return true;
      if (dates.some(([, a, b, c]) => {
        const [p, q, r] = [Number(a), Number(b), Number(c)];
        return (p === y && q === m && r === d) || (r === y && ((p === m && q === d) || (p === d && q === m)));
      })) return true;
    }
    return false;
  }

  function submittedPage(jobTitle = '') {
    const text = cleanText(document.body?.innerText || '').slice(0, 20000);
    if (ALREADY_APPLIED.test(text)) return { confirmed: false, already: true };
    const byPath = SUBMITTED_PATH.test(location.pathname);
    const byText = SUBMITTED_SIGN.test(text);
    const byList = !byPath && !byText && listedAsApplied(text, jobTitle);
    if (!byPath && !byText && !byList) return { confirmed: false };
    if (byList && !emptyRequired().length && !findButton('submit')) return { confirmed: true, evidence: `listed as applied: "${cleanText(jobTitle).slice(0, 100)}"` };
    // Any Submit still shown (one, or several findButton would refuse to choose from) means the form is still there.
    const submitShown = Boolean(findButton('submit')) || allElements().some((element) => (
      (element.tagName === 'BUTTON' || (element.tagName === 'INPUT' && ['submit', 'button'].includes(element.type)) || element.getAttribute('role') === 'button')
      && !element.disabled && /\b(submit|send application|absenden|envoyer|enviar|wyślij|invia)\b/i.test(startText(element)) && isShown(element)));
    if (submitShown || emptyRequired().length) return { confirmed: false };
    return { confirmed: true, evidence: (text.match(SUBMITTED_SIGN)?.[0] || location.pathname).slice(0, 200) };
  }

  // ---- Apply as the Manager's assistant: which boxes belong to the application ----

  // Forms that are not the application: a site search, a newsletter, job alerts.
  // (And a sales or contact form beside the job, Codat's "What's prompting you to get in touch today?" in
  // #get-in-touch, 2026-12-04: it was filled in place of the application.)
  const UNRELATED_FORM = /\b(news ?letters?|subscri(be|ption)|job ?alerts?|get (job )?notified|notify me|mailing list|talent (community|network|pool)|stay (in touch|updated)|search|get in touch|contact (us|sales|our (sales )?team)|talk to (sales|an expert|us)|(request|book|schedule) (a )?demo)\b/i;
  /**
   * The page's application form when it has several: the one with a résumé/CV upload, else the one
   * with clearly the most boxes (at least 3). Null with one form or none, or when it is not clear.
   */
  function applicationForm() {
    const forms = [...document.querySelectorAll('form')].filter((form) => isShown(form));
    if (forms.length < 2) return null;
    const boxesIn = (form) => [...form.querySelectorAll('input, select, textarea')]
      .filter((element) => !['hidden', 'submit', 'button', 'image', 'reset'].includes((element.type || '').toLowerCase())).length;
    // (2026-11-29: never a talent-community or job-alert form with its own CV upload: "Join our Talent Community".)
    const withCv = forms.filter((form) => form.querySelector('input[type="file"]') && !UNRELATED_HEADING.test(formHeading(form)));
    if (withCv.length === 1) return withCv[0];
    const ranked = forms.map((form) => ({ form, boxes: boxesIn(form) })).sort((a, b) => b.boxes - a.boxes);
    return ranked[0].boxes >= 3 && ranked[0].boxes >= 2 * (ranked[1]?.boxes || 0) ? ranked[0].form : null;
  }

  // A careers page's box for its own employees (sign-in, referrals).
  const EMPLOYEE_BOX = /\balready (working|employed|work) (at|for|with)\b|\brecruit together\b|\brefer a (friend|colleague)\b|\bemployee (login|sign[- ]?in|referral|portal)\b/i;
  const PAGE_FRAME = 'header, nav, footer, [role="banner"], [role="navigation"], [role="contentinfo"]';

  /** The <form> a control sits in, out of page components too; null outside any form. */
  function formOf(control) {
    for (let node = control; node; node = node.parentElement || node.getRootNode?.()?.host || null) {
      if (node.tagName === 'FORM') return node;
    }
    return null;
  }

  /** The element a node hangs from, out of page components too. */
  const parentAcross = (node) => node?.parentElement || node?.getRootNode?.()?.host || null;
  // (closestAcross, the nearest element matching a selector out of page components too, is defined once
  // near labelFor; the same walk as parentAcross.)
  /** Whether outer holds inner, also through page components. */
  function deepContains(outer, inner) {
    if (!outer || !inner) return false;
    if (outer.contains(inner)) return true;
    for (let at = inner; at; at = parentAcross(at)) if (at === outer) return true;
    return false;
  }
  // (2026-11-29) A form around the whole page (ASP.NET WebForms, Sitecore, DNN): it holds the page's
  // title, main part, menus or footer, or many links. Its boxes are judged by their own blocks, as on a
  // page without forms: a header login or newsletter inside it made the whole job page a sign-in or a form.
  const pageWideSeen = new WeakMap();
  function pageWideForm(form) {
    if (!form?.querySelector) return false;
    const seen = pageWideSeen.get(form);
    if (seen && Date.now() - seen.at < 2000) return seen.wide;
    const wide = Boolean(form.querySelector('h1, main, nav, footer, [role="main"], [role="navigation"], [role="contentinfo"]'))
      || form.querySelectorAll('a[href]').length > 20;
    pageWideSeen.set(form, { at: Date.now(), wide });
    return wide;
  }
  /** formOf, except a form around the whole page, which is no form of the box's own. */
  function ownForm(control) {
    const form = formOf(control);
    return form && !pageWideForm(form) ? form : null;
  }
  const BOX_SELECTOR = 'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="image"]):not([type="reset"]), select, textarea';
  /**
   * Whether two elements sit in one small block: the smallest element holding both holds few boxes and
   * little text (a question and its own button, a sign-in box and its Sign in), never the page's main part.
   */
  function smallShared(a, b, { boxes = 8, chars = 1500 } = {}) {
    for (let node = parentAcross(a), depth = 0; node && depth < 14; node = parentAcross(node), depth += 1) {
      if (['BODY', 'HTML', 'MAIN'].includes(node.tagName) || node.getAttribute?.('role') === 'main') return false;
      if (!deepContains(node, b)) continue;
      if (node.tagName === 'FORM' && pageWideForm(node)) return false;
      return (node.querySelectorAll?.(BOX_SELECTOR).length || 0) <= boxes && String(node.textContent || '').length <= chars;
    }
    return false;
  }
  /**
   * Whether a box and a control belong together (2026-11-29): the same form of their own, the same dialog,
   * or (with no form) one small block. A box elsewhere on the page has nothing to do with that control.
   */
  function sameBlock(box, control) {
    const [boxForm, controlForm] = [ownForm(box), ownForm(control)];
    if (boxForm || controlForm) return boxForm === controlForm;
    const dialog = '[role="dialog"], dialog, [aria-modal="true"]';
    const [boxDialog, controlDialog] = [closestAcross(box, dialog), closestAcross(control, dialog)];
    if (boxDialog || controlDialog) return boxDialog === controlDialog;
    return smallShared(box, control);
  }

  // ---- The one filter of the application's boxes (2026-11-29), for classifyPage, pageLook and clickStart ----
  // The site's widgets in more words and in the other languages of MSK's job sites: job alerts and jobs by
  // email, similar jobs, a status check for those who applied, saving or sharing the job, sorting or
  // searching a job list, a talent community. Read in a small form's words, the heading just above it, and
  // the small block around a box that has no form.
  const UNRELATED_WORDS = new RegExp([
    String.raw`\b(news ?letters?|subscri(be|ption)|job ?alerts?|jobs? by e-?mail|e-?mail me (similar |new |matching )?jobs|similar jobs|new jobs (like|by)|job updates|get (job )?notified|notify me|mailing list|talent (community|network|pool|club)|join our (talent|community|network)|keep in touch|stay (in touch|updated|informed)|already applied\? ?(log|sign|check|track|view|see)|check (your )?(application )?status|track (your )?application|save (this )?job|share (this )?job|send (this )?job to a friend|was this .{0,40}helpful|sort by|search (jobs|for jobs|positions|roles|vacancies|openings)|find (a |your next |the right )?jobs?|refine (your )?search)\b`,
    String.raw`(^|[^\p{L}])(jobalarm|job-?abo|jobagent|stellenalarm|newsletter abonnieren|benachrichtig\w*|(ä|ae)hnliche (jobs|stellen)|job (merken|teilen)|stelle (merken|teilen)|alertes? (e-?mail|emploi)|offres par e-?mail|offres similaires|alertas? de (empleo|trabajo|vagas)|ofertas similares|vagas semelhantes|avvisi di lavoro|offerte simili|vacature ?alert|vergelijkbare vacatures|powiadomieni\w*|podobne oferty|alert(ă|a) (de )?(job|locuri)|joburi similare)(?![\p{L}])`,
  ].join('|'), 'iu');
  // A bigger form is the application unless its own heading says it is one of these ("Join our Talent Community").
  const UNRELATED_HEADING = /\b(talent (community|network|pool|club)|join our (talent|community|network)|job ?alerts?|jobs? by e-?mail|news ?letters?|subscribe|similar jobs|search (jobs|for jobs)|find (a |your next )?jobs?|keep in touch|stay (in touch|updated|informed)|get (job )?notified)\b|(^|[^\p{L}])(talentpool|talent-?pool|jobalarm|stellenalarm|vivier de talents|bolsa de talento|comunidad de talento|banco de talentos)(?![\p{L}])/iu;
  // A box's own names saying it is a widget (camelCase split): "searchForm", "notifiedEmail",
  // "PhenomChatbotFooterInput", "saveJob-…". Its classes only with the clearest words (a class such as
  // Tailwind's "filter" says nothing).
  const WIDGET_NAME = /\b(site ?search|search ?(bar|box|form|query|term|field|jobs?|keywords?)|job ?search|keywords?|subscri\w*|newsletters?|job ?alerts?|notif(y|ied|ication|ications)|talent ?(community|network|pool)|chat ?bot|chatbot|chat ?(input|message|widget|box|window)|live ?chat|save ?jobs?|saved ?jobs?|bookmark\w*|favou?rites?|share ?(job|this|bar|buttons?|links?|e ?mail|widget|by|via)|social ?share|sharing|sort ?(by|order)|sorting|filters?|radius|goog ?te|language ?(switch\w*|select\w*|picker|chooser|menu)|lang ?(switch\w*|select\w*|picker))\b/i;
  const WIDGET_CLASS = /\b(site ?search|search ?(bar|box|form|field|jobs?)|job ?search|subscri\w*|newsletters?|job ?alerts?|talent ?(community|network|pool)|chat ?bot|chatbot|live ?chat|save ?jobs?|bookmark\w*|share ?(job|bar|buttons?|links?|widget)|social ?share|goog ?te ?combo|language ?(switch\w*|select\w*|picker))\b/i;
  // What a site's search box says in it ("Search jobs", "Job title, keywords", "Stichwort", "Mots-clés").
  const SEARCH_WORDS = /^(search|suche|suchen|rechercher|recherche|buscar|pesquisar|cerca|ricerca|zoeken|zoek|szukaj|wyszukaj|caut(ă|a)|c(ă|a)utare)(?![\p{L}])|\b(search (jobs|for jobs|by keyword|positions|roles|vacancies|openings)|job title,? (or )?keywords?|keywords?|find (a |your next )?jobs?)\b|(^|[^\p{L}])(stichw(o|ö)rt\w*|schlagw(o|ö)rt\w*|suchbegriff\w*|mots?[- ]cl(é|e)s?|palabras? clave|palavras?[- ]chave|parole chiave|trefwoord(en)?|zoekterm\w*|s(ł|l)owa? kluczowe|cuvinte cheie)(?![\p{L}])/iu;
  const splitNames = (text) => String(text || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_.:[\]()/?=&]+/g, ' ');
  /** A page's language list: language codes as its choices ("EN", "DE", "en-US"), or Google's translate list. */
  function languagePicker(select) {
    if (select.matches?.('.goog-te-combo')) return true;
    const options = [...(select.options || [])].map((option) => cleanText(option.textContent || option.value || '')).filter(Boolean);
    const label = labelFor(select);
    if (options.length < 3 || (label && !/lang|sprache|langue|idioma|lingua|taal|j(ę|e)zyk|limb/i.test(label))) return false;
    return options.filter((text) => /^[a-z]{2}([-_][a-z]{2})?$/i.test(text)).length >= options.length * 0.6;
  }
  /** Whether a box's own names, words or choices say it is the site's widget (search, alerts, chat, save, share, language). */
  function widgetBox(control) {
    const parent = control.parentElement;
    const names = splitNames([control.id, control.getAttribute('name'), control.getAttribute('aria-label'), control.getAttribute('data-automation-id'),
      control.getAttribute('data-testid'), parent?.id].filter(Boolean).join(' '));
    const classes = splitNames([typeof control.className === 'string' ? control.className : '', typeof parent?.className === 'string' ? parent.className : ''].join(' '));
    if (WIDGET_NAME.test(names) || WIDGET_CLASS.test(classes)) return true;
    if (/^(q|s|query|keywords?|kw|search|searchterm|search_term)$/i.test(String(control.getAttribute('name') || '').trim())) return true;
    // (Never by "Search…" alone in a list that searches its own choices: an application's school or city list says so too.)
    const typedList = control.getAttribute('role') === 'combobox' || control.hasAttribute('aria-autocomplete') || control.hasAttribute('list');
    const words = cleanText(`${control.getAttribute('placeholder') || ''} ${control.getAttribute('aria-label') || ''} ${control.getAttribute('title') || ''}`);
    if (words && !typedList && SEARCH_WORDS.test(words)) return true;
    return control.tagName === 'SELECT' && languagePicker(control);
  }
  /** A form's own heading, or the heading just above it (its title often sits outside it: "Get notified for similar jobs"). */
  function formHeading(form) {
    const own = form.querySelector('h1, h2, h3, h4, legend, [role="heading"]');
    if (own && textOf(own)) return textOf(own).slice(0, 160);
    for (let node = form, depth = 0; node && depth < 3; node = node.parentElement, depth += 1) {
      for (let sibling = node.previousElementSibling, steps = 0; sibling && steps < 3; sibling = sibling.previousElementSibling, steps += 1) {
        const heading = sibling.matches('h1, h2, h3, h4, h5, [role="heading"]') ? sibling : sibling.querySelector('h2, h3, h4, h5, [role="heading"]');
        if (heading && textOf(heading)) return textOf(heading).slice(0, 160);
        // Text in between: a heading further up is not this form's.
        if (cleanText(sibling.textContent || '').length > 300) return '';
      }
    }
    return '';
  }
  // A block named as the page's footer (not a dialog's or a card's own footer).
  const FOOTER_NAME = /(^|[\s_-])(site|page|global|main)?[-_]?footer([\s_-]|$)/i;
  const NOT_PAGE_FOOTER = /modal|dialog|card|form|panel|step|wizard|drawer|sheet|popup|actions|button/i;
  /**
   * A box with no form of its own (or in a form around the whole page) that is not the application's: in
   * the page's header, menus or footer, named or worded as a widget, in a small block that speaks of
   * alerts, newsletters, similar jobs or saving the job. A question block of the application itself
   * (Workday's formField-…, Oracle's apply-flow blocks) is never judged by those words.
   */
  function looseUnrelated(control) {
    if (closestAcross(control, PAGE_FRAME)) return true;
    if (control.closest?.('[data-automation-id^="formField-"], .apply-flow-block')) return false;
    if (widgetBox(control)) return true;
    for (let node = parentAcross(control), depth = 0; node && depth < 4; node = parentAcross(node), depth += 1) {
      const words = String(node.textContent || '');
      if (words.length > 400) break;
      if (UNRELATED_WORDS.test(cleanText(words))) return true;
    }
    if (closestAcross(control, '[role="dialog"], dialog, [aria-modal="true"]')) return false;
    for (let node = parentAcross(control), depth = 0; node && depth < 14; node = parentAcross(node), depth += 1) {
      const name = `${node.id || ''} ${typeof node.className === 'string' ? node.className : ''}`;
      if (FOOTER_NAME.test(name) && !NOT_PAGE_FOOTER.test(name)) return true;
    }
    return false;
  }

  /**
   * A box that is not the application's: in a search (role="search"), in a newsletter, job-alert or
   * search form (its name, or the words of a small form), or in a small form in the page's header
   * or footer. The candidate's facts are never typed there.
   */
  const MATCH_WIDGET = /how well you match|match(es)? (with )?this (job|role)|find (your )?(best )?matching (jobs|roles)|get matched to (jobs|roles)|jobs? that match your (r[eé]sum[eé]|cv|profile)/i;
  // The page's words, read at most once a second (the widget check runs for every box).
  let matchWidgetRead = { at: 0, text: '' };
  function matchWidgetPage() {
    if (Date.now() - matchWidgetRead.at > 1000) matchWidgetRead = { at: Date.now(), text: String(document.body?.textContent || '').slice(0, 200000) };
    return matchWidgetRead.text;
  }

  function unrelatedBox(control) {
    for (let node = control; node; node = node.parentElement || node.getRootNode?.()?.host || null) {
      if (node.tagName === 'SEARCH' || node.getAttribute?.('role') === 'search') return true;
    }
    if (cookieBanner(control)) return true;
    // A job page's own Share / Save / Print menu (Ericsson's "Share position" button, 2026-12-01): no question.
    if (/^(share|save|bookmark|follow|print|copy link)\b/i.test(cleanText(control.getAttribute?.('aria-label') || control.textContent || ''))
      && (control.tagName === 'BUTTON' || control.getAttribute?.('role') === 'button')) return true;
    // A tick box saving the job (Phenom's "Save Manager Agentic AI to job cart", Veralto 2026-12-04): beside
    // Apply, it held the Apply button back as if it were the application's.
    if (control.tagName === 'INPUT' && control.type === 'checkbox'
      && /^(save|bookmark|favou?rite|add) .{0,100}\b(job ?cart|saved jobs|favou?rites|shortlist|wish ?list|bookmarks)\b|^(save|bookmark) (this )?(job|position|role)$/i
        .test(cleanText(control.getAttribute('aria-label') || control.closest('label')?.textContent || ''))) return true;
    // A job page's "match my résumé" widget (Eightfold's "Use AI to find out how well you match with this
    // job", 2026-12-01): not the application; its upload and job list are never filled.
    // (textContent only, and only on a page that names such a widget: innerText on every box was slow.)
    if (MATCH_WIDGET.test(matchWidgetPage())) {
      for (let node = control.parentElement, depth = 0; node && depth < 6; node = node.parentElement, depth += 1) {
        const all = node.textContent || '';
        if (all.length > 1500) break;
        if (MATCH_WIDGET.test(cleanText(all))) return true;
      }
    }
    // An employees' own sign-in or referral box on the careers page (Teamtailor's "Already working at
    // Avenga? Let's recruit together… Log in", section "auto-join"): not the application.
    if (control.closest?.('[id*="auto-join"], [class*="auto-join"]')) return true;
    const section = control.closest?.('section, aside');
    if (section && EMPLOYEE_BOX.test(cleanText(section.innerText || '').slice(0, 300))) return true;
    const form = formOf(control);
    // (2026-11-29) A box with no form, or in a form around the whole page, is judged by its own names,
    // words and block (it used to count unless it sat in a header, menu or footer).
    if (!form || pageWideForm(form)) return looseUnrelated(control);
    // Only the application form is filled (the Manager's rule of 2026-11-22): on a page with several
    // forms, a box in any form other than the application's is not touched.
    const main = applicationForm();
    // (A second form right beside it, its questions (HiBob: details form + questions form), is part of
    // the application: they share a close parent that is not the whole page.)
    const besideMain = (() => {
      const clean = () => !form.querySelector('input[type="password"]') && !UNRELATED_FORM.test(cleanText(form.innerText || '').slice(0, 300));
      let near = main?.parentElement;
      for (let depth = 0; near && depth < 14 && near !== document.body; depth += 1, near = near.parentElement) {
        // Close by, or inside one block named for the application (<careers-ui-job-ad-application-form>).
        const named = /applica|apply/i.test(`${near.tagName} ${near.id || ''} ${typeof near.className === 'string' ? near.className : ''}`);
        if ((depth < 4 || named) && near.contains(form)) return clean();
      }
      return false;
    })();
    if (main && form !== main && !main.contains(form) && !form.contains(main) && !besideMain) return true;
    const named = `${form.id} ${typeof form.className === 'string' ? form.className : ''} ${form.getAttribute('name') || ''} ${form.getAttribute('action') || ''} ${form.getAttribute('aria-label') || ''}`;
    // (2026-11-29: camelCase split too, "searchForm", "jobAlertForm".)
    if (UNRELATED_FORM.test(named.replace(/[-_/.?=&]+/g, ' ')) || UNRELATED_FORM.test(splitNames(named))) return true;
    const boxes = [...form.querySelectorAll('input, select, textarea')]
      .filter((element) => !['hidden', 'submit', 'button', 'image', 'reset'].includes((element.type || '').toLowerCase()) && isShown(element)).length;
    // A bigger form is the application's, unless its own heading says otherwise ("Join our Talent
    // Community" with a CV upload, "Get job alerts"), 2026-11-29. One of 3 to 5 boxes without an upload,
    // a long text or an email (a job search: keyword, location, category) is judged by its words too.
    if (boxes > 2) {
      if (UNRELATED_HEADING.test(formHeading(form))) return true;
      // A sales or contact form (Codat's "What's prompting you to get in touch today?" in #get-in-touch, 2026-12-04):
      // its own first words or the names of the blocks around it.
      const SALES = /\b(get in touch|contact (us|sales|our (sales )?team)|talk to (sales|an expert)|(request|book|schedule) (a )?demo)\b/i;
      if (SALES.test(cleanText(form.innerText || '').slice(0, 300))) return true;
      for (let node = form.parentElement, depth = 0; node && depth < 5 && node !== document.body; node = node.parentElement, depth += 1) {
        if (SALES.test(`${node.id || ''} ${typeof node.className === 'string' ? node.className : ''}`.replace(/[-_]+/g, ' '))) return true;
      }
      if (boxes > 5 || form.querySelector('input[type="file"], textarea, input[type="email"]')) return false;
    }
    if (UNRELATED_FORM.test(cleanText(form.innerText || '').slice(0, 300)) || Boolean(closestAcross(form, PAGE_FRAME))) return true;
    // (2026-11-29) A small form's other attributes, camelCase split (Phenom's submit.delegate="subscribe()"),
    // its names written as one word ("jobsearch", "mc4wp-form"; never the address it sends to), its
    // words and the heading just above it in more words and languages ("Get new jobs by email",
    // "Already applied? Log in to see your status", "Jobalarm"), and the box's own names.
    const attributes = [...form.attributes].filter((attribute) => !['style', 'action'].includes(attribute.name) && attribute.value.length <= 200).map((attribute) => attribute.value).join(' ');
    const ownNames = `${form.id} ${typeof form.className === 'string' ? form.className : ''} ${form.getAttribute('name') || ''} ${form.getAttribute('aria-label') || ''}`;
    if (UNRELATED_FORM.test(splitNames(attributes)) || /(?<!re)search|newsletter|subscri|job-?alert|mc4wp|mailchimp|talent-?(community|network|pool)/i.test(ownNames)) return true;
    return UNRELATED_WORDS.test(`${cleanText(form.innerText || '').slice(0, 300)} ${formHeading(form)}`) || widgetBox(control);
  }

  /**
   * A box of a sign-in or create-account form (one with a password box; on a page without forms, a
   * page showing one): the Manager types those, with the password copied from the panel.
   */
  function accountBox(control) {
    const form = formOf(control);
    const live = (box) => isShown(box) && box.autocomplete !== 'one-time-code';
    if (form && !pageWideForm(form)) return [...form.querySelectorAll('input[type="password"]')].some(live) || emailSignInForm(form);
    // (2026-11-29) No form of its own (or one around the whole page): a password's own block holds it, so
    // a sign-in box in the header or a side box leaves the job page's other boxes alone; or the page
    // itself is the sign-in (its password outside the header, menus, footer, side boxes and pop-ups, on a
    // page without forms), as before.
    const passwords = [...(form || document).querySelectorAll('input[type="password"]')].filter(live);
    return passwords.some((box) => {
      const block = passwordBlock(box, form);
      if (block && deepContains(block, control)) return true;
      if (smallShared(box, control)) return true;
      return !form && !closestAcross(box, SIDE_FRAME);
    });
  }
  const SIDE_FRAME = 'header, nav, footer, aside, [role="banner"], [role="navigation"], [role="contentinfo"], [role="complementary"], [role="dialog"], dialog, [aria-modal="true"]';
  const ACCOUNT_BLOCK = 'form, fieldset, section, aside, header, nav, footer, dialog, [role="dialog"], [aria-modal="true"], [role="form"], [role="region"], [role="complementary"], [role="banner"]';
  /** The block a password box belongs to (its form, section, side box or dialog), below a form around the whole page. */
  function passwordBlock(box, wide) {
    for (let node = parentAcross(box); node && node !== wide && !['BODY', 'HTML', 'MAIN'].includes(node.tagName); node = parentAcross(node)) {
      if (!node.matches?.(ACCOUNT_BLOCK)) continue;
      return node.tagName === 'FORM' && pageWideForm(node) ? null : node;
    }
    return null;
  }
  // A form asking only for an email to sign in or to see one's applications ("Already applied? Log in to
  // see your status"): a sign-in, never the application's question (2026-11-29).
  const EMAIL_SIGN_IN_WORDS = /\b(sign ?in|log ?in|my applications?|application status|already applied|check (your )?(application )?status|track (your )?application)\b/i;
  function emailSignInForm(form) {
    // (A bigger form is never one: counted before anything is measured, as every box of a form asks this.)
    const all = form.querySelectorAll(BOX_SELECTOR);
    if (!all.length || all.length > 4) return false;
    const boxes = [...all].filter((box) => isShown(box) && !['checkbox', 'radio'].includes((box.type || '').toLowerCase()));
    if (boxes.length !== 1 || !(boxes[0].type === 'email' || /e-?mail/i.test(`${labelFor(boxes[0])} ${boxes[0].placeholder || ''}`))) return false;
    return EMAIL_SIGN_IN_WORDS.test(`${cleanText(form.innerText || '').slice(0, 300)} ${formHeading(form)}`);
  }

  /**
   * scanForm for the assistant: each question that is not the application's is marked unrelated
   * (search, newsletter, job alerts), and each of a sign-in or create-account form marked account.
   */
  // ---- Normal Apply: a form starts empty (decision 2026-11-08) ----

  // Set by the panel on a box the Manager typed in or picked (reviewing, or after Pause).
  const MANAGER_ATTRIBUTE = 'data-qts-manager-changed';
  // Boxes that say where the application came from, not who applies: the site's value stays.
  const TRACKING_BOX = /referr|\bsource\b|\butm\b|\btoken\b|\b(promo|invite|invitation|tracking|campaign|job|requisition|reference)[ -]?(code|id|number)\b/i;
  // Auto Apply with APIs: "referr" must start a word, so "Preferred location" is a question like any other.
  const STRICT_TRACKING_BOX = new RegExp(TRACKING_BOX.source.replace('referr', '\\breferr'), 'i');

  function managerChanged(element, field) {
    const marked = (node) => Boolean(node.hasAttribute?.(MANAGER_ATTRIBUTE) || node.querySelector?.(`[${MANAGER_ATTRIBUTE}]`));
    if (marked(element)) return true;
    return element.tagName === 'INPUT' && ['radio', 'checkbox-group'].includes(field.kind) && controlsOfGroup(element).some(marked);
  }

  // A fill pass captures one revision. Later edits win even if the new value is empty.
  function managerEditRevision() {
    return Math.max(global.__qtsManagerEditRevision || 0, ...deepQuery(document, '[' + MANAGER_ATTRIBUTE + ']')
      .map(node => Number(node.getAttribute(MANAGER_ATTRIBUTE)) || 0));
  }

  function managerEditedSince(field) {
    if (!Number.isFinite(field?.managerEditBaseline)) return false;
    const element = findField(field.id);
    if (!element) return false;
    const nodes = [element, ...deepQuery(element, '[' + MANAGER_ATTRIBUTE + ']')];
    if (element.tagName === 'INPUT' && ['radio', 'checkbox-group'].includes(field.kind)) nodes.push(...controlsOfGroup(element));
    return nodes.some(node => (Number(node.getAttribute?.(MANAGER_ATTRIBUTE)) || 0) > field.managerEditBaseline);
  }

  /** Empties one box the way its kind needs. Whether it worked is read afterwards. */
  async function emptyBox(element, field) {
    if (isEditorHost(element)) {
      const owner = element.ownerDocument;
      element.focus();
      owner.getSelection()?.selectAllChildren(element);
      if (!owner.execCommand('delete')) {
        element.textContent = '';
        element.dispatchEvent(new Event('input', { bubbles: true }));
      }
      const partner = editorPartner(element);
      if (partner) setNativeValue(partner, '');
      element.blur();
      return;
    }
    if (element.hasAttribute(RADIO_GROUP_ATTRIBUTE)) {
      for (const item of groupItems(element).filter(isChosen)) press(item);
      return;
    }
    // (A switch too, 2026-11-29: read like a tick box.)
    if (element.tagName !== 'INPUT' && ['checkbox', 'switch'].includes(element.getAttribute('role'))) {
      element.click();
      return;
    }
    if (field.kind === 'menu' || field.kind === 'combobox') {
      if (element.value) {
        setNativeValue(element, '');
        element.dispatchEvent(new Event('blur', { bubbles: true }));
      }
      // The clear (×) or remove-choice controls in this box alone.
      const box = ownBox(element);
      const controls = box ? [...box.querySelectorAll('button, [role="button"], [aria-label], [class*="clear" i], [class*="remove" i]')]
        .filter((node) => node !== element && !node.contains(element)
          && /clear|remove|delete/i.test(`${node.getAttribute('aria-label') || ''} ${node.getAttribute('title') || ''} ${node.getAttribute('class') || ''}`)) : [];
      for (const control of controls) {
        if (!control.isConnected) continue;
        press(control);
        await sleep(60);
      }
      return;
    }
    const type = (element.getAttribute('type') || '').toLowerCase();
    if (type === 'radio') {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked').set;
      for (const control of controlsOfGroup(element).filter((entry) => entry.checked)) {
        setter.call(control, false);
        control.dispatchEvent(new Event('input', { bubbles: true }));
        control.dispatchEvent(new Event('change', { bubbles: true }));
      }
      return;
    }
    if (type === 'checkbox') {
      for (const control of field.kind === 'checkbox-group' ? controlsOfGroup(element) : [element]) if (control.checked) control.click();
      return;
    }
    if (element.tagName === 'SELECT') {
      if (element.multiple) {
        for (const option of element.options) option.selected = false;
        element.dispatchEvent(new Event('input', { bubbles: true }));
        element.dispatchEvent(new Event('change', { bubbles: true }));
        return;
      }
      const blank = [...element.options].find((option) => !option.value || PLACEHOLDER.test(optionText(option)));
      if (blank) setNativeValue(element, blank.value);
      return;
    }
    setNativeValue(element, '');
    element.dispatchEvent(new Event('blur', { bubbles: true }));
  }

  /**
   * What a form already holds when a page is filled for the first time is old (the site's memory, the
   * browser's, another candidate's): it is emptied first. A page counts as new when most of its boxes
   * have not been met in this application (known: earlier results' keys), so going Back, boxes a fill
   * revealed, and redraws empty nothing. Kept: what the Manager changed, tracking boxes, the job's own
   * title or company, uploads and sliders. seedOnly only records the boxes (a restarted extension's
   * open pages, a form the site filled from the résumé). uploads (Auto Apply with APIs): files already
   * attached are removed as well.
   * { keys, newPage, emptied: [label], stuck: [{ id, label }] }
   */
  // values: false (Auto Apply, 2026-11-17): typed and chosen values stay; only another person's
  // uploaded files go (never the candidate's own), so the right résumé can be attached.
  async function emptyOldAnswers({ known = [], seedOnly = false, keepValues = [], uploads = false, keepFiles = [], values = true, stepKey = null } = {}) {
    const seen = new Set(known);
    // A box's key holds the step too (2026-12-01): on a site whose steps keep one address (Workday's
    // "Apply Manually"), a later step's question worded like an earlier step's was taken as already met
    // and never filled. The site's own step name goes with it when it shows one.
    const stepPart = stepKey == null ? '' : `|step ${stepKey}${stepNameNow() ? `:${stepNameNow()}` : ''}`;
    const page = `${location.origin}${location.pathname}${location.hash}${stepPart}`;
    const count = new Map();
    const boxes = scanForAssist().filter((field) => !field.hidden && !field.disabled && !field.unrelated && !field.account).map((field) => {
      const name = `${field.kind}|${cleanText(field.label).toLowerCase()}`;
      count.set(name, (count.get(name) || 0) + 1);
      return { field, key: `${page}|${name}|${count.get(name)}` };
    });
    const keys = boxes.map((box) => box.key);
    const newPage = boxes.length > 0 && boxes.filter((box) => seen.has(box.key)).length / boxes.length < 0.5;
    const emptied = [];
    const stuck = [];
    const boxKeys = boxes.map((box) => [box.field.id, box.key]);
    if (!newPage || seedOnly) return { keys, boxKeys, newPage, emptied, stuck };
    const job = keepValues.map((value) => cleanText(value).toLowerCase()).filter(Boolean);
    const squashName = (text) => String(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    const ownFiles = keepFiles.map(squashName).filter(Boolean);
    // This candidate's own résumé or cover letter already attached (the site shows its name, in any
    // case: Lever writes it in capitals): kept. Only another person's file is taken off.
    const holdsOwnFile = (element) => {
      const shown = squashName(`${[...(element.files || [])].map((file) => file.name).join(' ')} ${textOf(uploadScope(element))}`);
      return ownFiles.some((own) => shown.includes(own));
    };
    const touched = [];
    const attached = [];
    for (const { field, key } of boxes) {
      const element = seen.has(key) ? null : findField(field.id);
      if (uploads && element && field.kind === 'file' && !managerChanged(element, field) && uploadHolds(field.id) && !holdsOwnFile(element)) {
        await removeUpload(element, field.id).catch(() => {});
        attached.push(field);
        continue;
      }
      if (!values) continue;
      // (A date in parts is never emptied: it takes only key presses, and its fill types over it.)
      if (!element || ['file', 'range'].includes(field.kind) || isUnanswered(field) || managerChanged(element, field) || datePartOf(element)
        || (uploads ? STRICT_TRACKING_BOX : TRACKING_BOX).test(field.label) || job.includes(cleanText(element.value || '').toLowerCase())) continue;
      await emptyBox(element, field).catch(() => {});
      touched.push(field);
      await sleep(60);
    }
    if (touched.length) await sleep(250);
    for (const field of touched) {
      if (!findField(field.id) || isUnanswered(field)) emptied.push(field.label);
      // A custom list with nothing to clear it with is not reported: its fill replaces the choice.
      else if (!['menu', 'combobox'].includes(field.kind) && !(uploads && showsOwnStart(findField(field.id)))) stuck.push({ id: field.id, label: field.label, kind: field.kind });
    }
    for (const field of attached) {
      if (uploadHolds(field.id)) stuck.push({ id: field.id, label: field.label, upload: true });
      else emptied.push(field.label);
    }
    if (uploads) {
      for (const row of attachmentRows().filter((entry) => !ownFiles.some((own) => squashName(entry.name).includes(own)))) {
        const name = row.name;
        press(row.control);
        await sleep(300);
        pressRemovalConfirmation();
        if (row.node.isConnected && isShown(row.node)) stuck.push({ id: null, label: name, upload: true });
        else emptied.push(name);
      }
    }
    return { keys, boxKeys, newPage, emptied, stuck };
  }

  /** A dropdown with no empty choice that still shows where the page starts it: nothing old is in it. */
  function showsOwnStart(element) {
    if (element?.tagName !== 'SELECT' || element.multiple) return false;
    const options = [...element.options];
    if (options.some((option) => !option.value || PLACEHOLDER.test(optionText(option)))) return false;
    const start = options.find((option) => option.defaultSelected) || options[0];
    return Boolean(start) && element.selectedOptions[0] === start;
  }

  // A control that takes an attached file away, in the languages forms use.
  const REMOVE_FILE = /\b(remove|delete|clear|discard|usu[nń]|entfernen|l[oö]schen|supprimer|eliminar|rimuovi|excluir|remover)\b|^[×✕✖xX]$/i;
  const CONFIRM_REMOVAL = /^(yes|ok|okay|confirm|remove|delete|tak|ja|oui|s[ií]|usu[nń]|entfernen|l[oö]schen|supprimer|eliminar)\b/i;

  const removeWords = (node) => cleanText(`${textOf(node)} ${node.getAttribute?.('aria-label') || ''} ${node.getAttribute?.('title') || ''}`);

  /** The controls in a box that remove an attachment (never the file input itself). */
  function removeControls(box, input = null) {
    return [...new Set([box, ...deepQuery(box, 'button, a, [role="button"], [aria-label], [title]')])]
      .filter((node) => node?.matches?.('button, a, [role="button"], [aria-label], [title]') && node !== input && !(input && node.contains(input)) && isShown(node)
        && !node.matches('input') && textOf(node).length < 40 && REMOVE_FILE.test(removeWords(node)));
  }

  /** "Are you sure?" after removing a file: the dialog's own Yes, when one appeared. */
  function pressRemovalConfirmation() {
    const dialog = allElements().find((node) => node.matches?.('[role="dialog"], [role="alertdialog"]') && isShown(node));
    if (!dialog) return false;
    const yes = deepQuery(dialog, 'button, [role="button"]').find((node) => isShown(node) && CONFIRM_REMOVAL.test(cleanText(textOf(node))));
    if (!yes) return false;
    press(yes);
    return true;
  }

  /** Takes an attached file off an upload: the browser's own selection, then the site's Remove. */
  async function removeUpload(element, id) {
    const input = element.matches('input[type="file"]') ? element : deepQuery(element, 'input[type="file"]')[0] || null;
    if (input?.files?.length) {
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(150);
    }
    for (const control of removeControls(uploadScope(element), input)) {
      if (!uploadHolds(id)) return;
      if (!control.isConnected) continue;
      press(control);
      await sleep(300);
      pressRemovalConfirmation();
      await sleep(150);
    }
  }

  /**
   * Files shown as attached with their own Remove control but no upload box left to read (a site that
   * swaps the box for a file row). Only a row of its own: a name beside a Remove, no other question in it.
   */
  function attachmentRows() {
    const rows = [];
    const known = new Set();
    for (const node of allElements()) {
      if (node.children.length || !isShown(node)) continue;
      const text = textOf(node);
      if (!text || text.length > 120 || !SHOWN_FILE_NAME.test(text) || known.has(text)) continue;
      if (!node.closest('form, [role="form"], fieldset, main') || node.closest('a[href]')) continue;
      for (let box = node.parentElement, depth = 0; box && depth < 4; box = box.parentElement, depth += 1) {
        if (deepQuery(box, 'input:not([type="hidden"]):not([type="file"]), select, textarea').some(isShown)) break;
        const control = removeControls(box)[0];
        if (!control) continue;
        known.add(text);
        rows.push({ node, control, name: text });
        break;
      }
    }
    return rows;
  }

  /**
   * Every question as it stands now, with what the Manager changed marked: for the last check against
   * the candidate's profile. Read only.
   */
  function answersForCheck() {
    const values = new Map(currentAnswers().map((entry) => [entry.id, entry.value]));
    const fields = scanForAssist()
      .filter((field) => !field.hidden && !field.disabled && !field.unrelated && !field.account && field.kind !== 'file');
    // A past job's or school's own boxes (its "Location": where that job was) are no personal fact of the
    // candidate's (2026-12-06: Workday's work entry "Location: London, UK" was flagged against the profile).
    const inEntry = new Set();
    for (const kind of ['experience', 'education']) {
      try {
        for (const block of entryBlocks(kind, fields)) {
          for (const field of fields) if (block.node.contains(findField(field.id))) inEntry.add(field.id);
        }
      } catch { /* entries unread: none marked */ }
    }
    return fields.map((field) => {
      const value = ['combobox', 'menu'].includes(field.kind) ? shownValue(field.id).replace(/[×✕]/g, '').trim() || values.get(field.id) : values.get(field.id);
      return { ...field, value: Array.isArray(value) ? value.join(', ') : value ?? '', answered: !isUnanswered(field), ...(inEntry.has(field.id) ? { inEntry: true } : {}) };
    });
  }

  /** Uploads holding a file that is not one of these names: { id, label, name }. Read only. */
  function foreignUploads(allowed = []) {
    const squash = (text) => String(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    const own = allowed.map(squash).filter(Boolean);
    const wholeName = new RegExp(`^(?:${SHOWN_FILE_NAME.source})$`, 'iu');
    const found = [];
    for (const field of scanForm().filter((entry) => entry.kind === 'file' && !entry.disabled)) {
      const element = findField(field.id);
      if (!element) continue;
      const shown = element.files?.length ? [...element.files].map((file) => file.name)
        : deepQuery(uploadScope(element), '*').filter((node) => !node.children.length && isShown(node)).map(textOf).filter((text) => wholeName.test(text));
      for (const name of new Set(shown)) {
        if (!own.some((entry) => squash(name).includes(entry) || entry.includes(squash(name)))) found.push({ id: field.id, label: field.label, name: cleanText(name) });
      }
    }
    return found;
  }

  const SIGN_OUT_WORDS = /^(?:sign ?out|log ?out|logout|signout|abmelden|ausloggen|se d[ée]connecter|d[ée]connexion|cerrar sesi[oó]n|salir|wyloguj(?: si[eę])?|sair|esci|disconnetti|uitloggen|afmelden)$/i;
  const SIGN_OUT_ADDRESS = /(?:^|[/?#&=_-])(?:sign|log)[-_]?(?:out|off)(?:$|[/?#&=_.-])/i;
  const ACCOUNT_WORDS = /^(?:my (?:account|profile|applications?|dashboard)|account(?: settings)?|candidate (?:home|profile|dashboard))$/i;
  const SIGN_IN_WORDS = /^(?:sign ?in|log ?in|login|register|sign ?up|create (?:an )?account)\b/i;
  const SIGNED_IN_AS = /\b(?:signed|logged) in as\b.{0,120}/i;
  const ACCOUNT_AREA = 'header, nav, [role="banner"], [role="navigation"], [class*="account" i], [id*="account" i], [class*="profile" i], [class*="usermenu" i], [class*="user-menu" i], [data-automation-id*="account" i], [data-automation-id*="utility" i]';
  const SHOWN_EMAIL = /[\w.+'-]+@[\w-]+(?:\.[\w-]+)+/g;

  /**
   * What this page shows about an account signed in to the site: { signedIn, emails, text, formEmail }.
   * A Sign out control (also one hidden in a closed menu), "Signed in as", or an account menu with no
   * Sign in beside it. Read only.
   */
  function siteAccount() {
    const controls = allElements().filter((element) => ['A', 'BUTTON'].includes(element.tagName) || /^(button|menuitem|link)$/i.test(element.getAttribute('role') || ''));
    const words = (element) => cleanText(element.textContent || element.getAttribute('aria-label') || element.getAttribute('title') || '');
    const signOut = controls.find((element) => SIGN_OUT_WORDS.test(words(element)) || (element.tagName === 'A' && SIGN_OUT_ADDRESS.test(element.getAttribute('href') || '')));
    const shownControls = controls.filter(isShown);
    const signInOffered = shownControls.some((element) => SIGN_IN_WORDS.test(words(element)));
    const accountMenu = shownControls.some((element) => ACCOUNT_WORDS.test(words(element)));
    const said = cleanText(document.body?.innerText || '').slice(0, 20000).match(SIGNED_IN_AS)?.[0] || '';
    if (!signOut && !said && (!accountMenu || signInOffered)) return { signedIn: false, emails: [], text: '', formEmail: '' };
    // A hidden Log out beside a shown Log in (key.work's menu, 2026-12-04): nobody is signed in.
    if (!said && signOut && !isShown(signOut) && signInOffered && !accountMenu) return { signedIn: false, emails: [], text: '', formEmail: '' };
    const parts = [said];
    for (const area of allElements().filter((element) => element.matches?.(ACCOUNT_AREA)).slice(0, 80)) {
      const text = cleanText(area.textContent || '');
      if (text && text.length <= 400) parts.push(text);
    }
    for (let box = signOut?.parentElement, depth = 0; box && depth < 4; box = box.parentElement, depth += 1) {
      const text = cleanText(box.textContent || '');
      if (text.length <= 400) parts.push(text);
    }
    const text = parts.filter(Boolean).join(' ').slice(0, 4000);
    // A hidden account menu that names nobody (careers-page.com's "Current account No name - Sign out", on
    // every guest's page, 2026-12-04): no one is signed in.
    if (!said && signOut && !isShown(signOut) && !accountMenu
      && /\bcurrent account:? (no name|guest|anonymous)\b|\b(no name|guest|anonymous) ?[-–]? ?sign ?out\b/i.test(text)) {
      return { signedIn: false, emails: [], text: '', formEmail: '' };
    }
    const emailBox = scanForm().find((field) => !field.hidden && (field.kind === 'email' || /e-?mail/i.test(field.label)) && findField(field.id)?.value);
    return { signedIn: true, emails: [...new Set(text.match(SHOWN_EMAIL) || [])], text, formEmail: emailBox ? String(findField(emailBox.id).value).trim() : '' };
  }

  /**
   * Waits until the page has stopped changing for quietMs (at most maxMs): no fixed pause. true when it
   * went quiet. (Looked at every 0.1 s at most, with pause, so a hidden tab is not slowed, 2026-11-30.)
   */
  async function settled({ quietMs = 300, maxMs = 2000 } = {}) {
    const started = Date.now();
    let lastChange = started;
    const observer = new MutationObserver(() => { lastChange = Date.now(); });
    observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
    try {
      for (;;) {
        const now = Date.now();
        if (now - lastChange >= quietMs) return true;
        if (now - started >= maxMs) return false;
        await pause(Math.max(10, Math.min(quietMs - (now - lastChange), maxMs - (now - started), 100)));
      }
    } finally {
      observer.disconnect();
    }
  }

  /** Whether the page has finished drawing: loaded, showing text, unchanged for quietMs. Read only. */
  async function pageSettledWithText(quietMs = 1200) {
    if (document.readyState !== 'complete' || cleanText(document.body?.innerText || '').length < 200) return false;
    return settled({ quietMs, maxMs: quietMs + 400 });
  }

  /** What the page says it is, to tell whether it is the intended job. Read only. */
  function pageIdentity() {
    return { url: location.href, title: document.title || '', text: cleanText(document.body?.innerText || '').slice(0, 20000) };
  }

  /** The page's application-like controls in words, for a failure report. Read only. */
  function applyControlsSeen() {
    const seen = new Set();
    for (const element of allElements()) {
      if (seen.size >= 8) break;
      if (!isShown(element) || !(clickable(element) || element.hasAttribute('onclick'))) continue;
      const text = startText(element);
      if (text && text.length <= 60 && /appl|start|continue|next|interest|candidat/i.test(text)) seen.add(text);
    }
    return [...seen];
  }

  // The section heading above each question (2026-11-29, the step record): part of the question's
  // signature, so two "Phone" questions under "Contact" and "References" never merge, and a box the site
  // drew anew is found again by its place. One list of headings per read, not one page look per box.
  const RECORD_SECTION_HEADINGS = 'h1, h2, h3, h4, [role="heading"], [class*="section-header" i], [class*="section-title" i]';
  function withSectionHeadings(fields, elements = null) {
    const headings = [...document.querySelectorAll(RECORD_SECTION_HEADINGS)]
      .filter((node) => !insideQtsUi(node) && isShown(node) && textOf(node) && textOf(node).length <= 80);
    if (!headings.length) return fields;
    return fields.map((field) => {
      let anchor = elements?.get(field.id) || findField(field.id);
      if (!anchor) return field;
      while (anchor.getRootNode() !== document && anchor.getRootNode().host) anchor = anchor.getRootNode().host;
      let found = '';
      // (In page order: the last heading before the box, its own words left out.)
      for (const heading of headings) {
        if (heading.contains(anchor)) continue;
        if (!(heading.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING)) break;
        found = textOf(heading);
      }
      return found ? { ...field, sectionHeading: cleanText(found).slice(0, 80) } : field;
    });
  }

  // fullNotes: Auto Apply with APIs reads a question's whole help text; every other flow keeps its limit.
  function scanForAssist({ fullNotes = false } = {}) {
    return reusedRead(fullNotes ? 'assist-full' : 'assist', () => scanForAssistNow(fullNotes));
  }

  function scanForAssistNow(fullNotes) {
    const fields = scanForm();
    const elements = new Map(allElements().filter((element) => element.hasAttribute(FIELD_ATTRIBUTE))
      .map((element) => [element.getAttribute(FIELD_ATTRIBUTE), element]));
    return withSectionHeadings(fields, elements).map((field) => {
      const element = elements.get(field.id);
      if (!element) return field;
      // Only visible inline policy text can be compared. Linked terms need fresh review:
      // a stable URL does not establish an unchanged document/version.
      const { block } = blockQuestion(element);
      const policyText = cleanText(block?.innerText || '');
      const policyQuestion = /agree|consent|acknowledg|privacy|terms|policy|certif|attest|confirm|accuracy|marketing|newsletter|job alerts|data processing/i.test(field.label);
      const isolated = !block?.querySelector('input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]), textarea');
      const policyContext = policyQuestion && isolated && !block?.querySelector('a[href]') && policyText && policyText !== cleanText(field.label) && policyText.length <= 6000
        ? JSON.stringify([location.origin, location.pathname, field.label, policyText]) : null;
      const phone = /phone|telephone|mobile|contact number/i.test(field.label) ? dialPicker(element) : null;
      field = { ...field, policyContext,
        ...(['number', 'range'].includes(field.kind) ? { unit: unitOf(element, field.label, true) } : {}),
        ...(phone ? { phoneCallingCode: `+${phone.code}` } : {}),
        ...(element.pattern ? { pattern: element.pattern } : {}),
        // What keyboard the box asks for ("numeric": digits), for the answer check (2026-11-29).
        ...(element.inputMode ? { inputMode: String(element.inputMode).toLowerCase() } : {}),
        ...(['number', 'range'].includes(field.kind) ? { step: element.step === 'any' ? null : Number(element.step || 1) } : {}),
        ...(field.kind === 'range' ? { min: field.min ?? 0, max: field.max ?? 100 } : {}),
        ...(field.kind === 'date' ? { minDate: element.min || null, maxDate: element.max || null, dateStep: element.step === 'any' ? null : Number(element.step || 1) } : {}),
      };
      // A referral or tracking code the site put there says where the application came from: it stays.
      if (STRICT_TRACKING_BOX.test(field.label) && !isUnanswered(field)) field = { ...field, trackingValue: true };
      if (fullNotes && field.note) field = { ...field, note: fullHelpText(element) || field.note };
      if (managerChanged(element, field)) field = { ...field, managerChanged: true };
      // A box of a Skills / Experience / Education entry form (Oracle): filled only by the entry step.
      if (inRepeatedEntry(element)) field = { ...field, cardForm: true };
      if (element.closest?.('.apply-flow-block__region[aria-label]') && Object.values(SECTION_KINDS).some((kind) => kind.test(cleanText(element.closest('.apply-flow-block__region[aria-label]').getAttribute('aria-label'))))) field = { ...field, cardForm: true };
      // A box for a code sent to the candidate, or one character of it (2026-12-07): the Manager's, never the AI's.
      if (element.tagName === 'INPUT' && (codeInput(element) || splitCodeBox(element))) field = { ...field, verificationCode: true };
      if (unrelatedBox(element)) return { ...field, unrelated: true };
      return accountBox(element) ? { ...field, account: true } : field;
    });
  }

  // ---- Repeated entries (Dropbox's careers site: "Employment *" and "Education *", each with "Add") ----
  // Employment entry: Job Title (work_title_N), Company (a search list over work_company_N), "I currently
  // work here" (work_current_N), From and To months (work_startdate_N / work_enddate_N).
  // Education entry: School (a search list over education_schoolnameid_N), Qualification
  // (education_degreeid_N), Field of study (education_disciplineid_N), From and To months.
  const ENTRY_KINDS = {
    employment: { heading: /^employment\s*\*?$/i, key: '[name^="work_title_"]', prefix: 'work' },
    education: { heading: /^education\s*\*?$/i, key: '[name^="education_schoolnameid_"]', prefix: 'education' },
  };
  const entryKeys = (kind) => [...document.querySelectorAll(ENTRY_KINDS[kind].key)];
  const entryNumber = (element) => /_(\d+)$/.exec(element?.getAttribute('name') || '')?.[1] || null;
  /** A kind's section and its own "Add" button: { scope, add }, or null when the page has no such section. */
  function entrySection(kind) {
    const spec = ENTRY_KINDS[kind];
    const heading = [...document.querySelectorAll('legend, h2, h3, h4, label, p, div, span')]
      .find((node) => node.children.length <= 2 && spec.heading.test(cleanText(node.textContent || '')) && isShown(node));
    const first = entryKeys(kind)[0];
    if (!heading && !first) return null;
    // The smallest box around the heading that holds an "Add" button.
    let scope = heading || first;
    const addIn = (box) => [...box.querySelectorAll('button, a, [role="button"]')].find((button) => isShown(button) && /^\+?\s*add$/i.test(cleanText(button.innerText || button.getAttribute('aria-label') || '')));
    while (scope && scope !== document.body && !addIn(scope)) scope = scope.parentElement;
    return scope ? { scope, add: addIn(scope) || null } : null;
  }
  /** How many entries of a kind the page shows; -1 when it has no such section. */
  function entryCount(kind) {
    if (!entrySection(kind)) return -1;
    return entryKeys(kind).length;
  }
  /** Adds one entry with the section's own "Add"; the new count (the same when nothing appeared). */
  async function addEntry(kind) {
    const before = entryKeys(kind).length;
    const add = entrySection(kind)?.add;
    if (!add) return before;
    press(add);
    for (let waited = 0; waited < 3000 && entryKeys(kind).length === before; waited += 150) await sleep(150);
    return entryKeys(kind).length;
  }
  /** The search box a site draws over a hidden list (in the same block as the list). */
  function searchBoxOf(select) {
    let block = select?.parentElement;
    for (let up = 0; up < 4 && block && !block.querySelector('input[role="combobox"]'); up += 1) block = block.parentElement;
    return block?.querySelector('input[role="combobox"]') || null;
  }
  /** Entry n of a kind: its boxes as QTS fields (ids set) and each list's real choice and choices. */
  function entryFields(kind, index) {
    const key = entryKeys(kind)[index];
    const number = entryNumber(key);
    if (!number) return null;
    const prefix = ENTRY_KINDS[kind].prefix;
    const byName = (name) => document.querySelector(`[name="${prefix}_${name}_${number}"]`);
    const as = (element, label, kind) => (element ? { id: fieldId(element), label, kind, required: true } : null);
    const list = (select, label) => (select ? {
      box: as(searchBoxOf(select), label, 'combobox'),
      list: as(select, label, 'select'),
      chosen: select.value ? cleanText(select.options[select.selectedIndex]?.text || '') : '',
      options: [...select.options].map((option) => cleanText(option.text)).filter((text) => text && !/^please select$/i.test(text)),
    } : null);
    if (kind === 'employment') {
      return {
        title: as(byName('title'), 'Job Title', 'text'),
        company: list(byName('company'), 'Company'),
        current: as(byName('current'), 'I currently work here', 'checkbox'),
        start: as(byName('startdate'), 'From Date', 'month'),
        end: as(byName('enddate'), 'To Date', 'month'),
      };
    }
    return {
      school: list(byName('schoolnameid'), 'School name'),
      degree: list(byName('degreeid'), 'Qualification'),
      field: list(byName('disciplineid'), 'Field of study'),
      start: as(byName('startdate'), 'From Date', 'month'),
      end: as(byName('enddate'), 'To Date', 'month'),
    };
  }
  /** Whether a box belongs to a repeated entry (filled by the entry step, not as a question). */
  function inRepeatedEntry(element) {
    const entryName = (node) => /^(work|education)_[a-z]+_\d+$/.test(node?.getAttribute?.('name') || '');
    if (entryName(element)) return true;
    // Workday's work and education entries ("workExperience-196--location", 2026-12-06: the questions filled
    // the first job's Location with the candidate's own city after Workday drew that entry anew).
    if (/^(workExperience|education)-\d+--/.test(element.id || '')) return true;
    if (element.getAttribute?.('role') !== 'combobox') return false;
    // The search box over an entry's list: the nearest block holding a list is that entry's.
    let block = element.parentElement;
    for (let up = 0; up < 4 && block; up += 1, block = block.parentElement) {
      const select = block.querySelector('select');
      if (select) return entryName(select);
    }
    return false;
  }

  // ---- Dates typed in parts (Workday's "MM/YYYY", 2026-11-26) ----
  // One date drawn as small boxes side by side, one per part (Workday: inputs named "Month", "Day",
  // "Year" in its dateInputWrapper, data-automation-id "dateSectionMonth-input"…). A part takes only
  // key presses: a value set from a script is not kept ("MM/2016", "Error: Invalid Date"). The date is
  // ONE question at its first part; the worker clicks each part, types its digits with real key
  // presses and reads each part back from what the page shows.

  /**
   * A file input kept in a hidden box inside a visible upload area ("Drop your file or upload",
   * Teamtailor on careers.<company>.com, 2026-11-26): the area a person sees, a few levels up,
   * holding this upload alone.
   */
  function uploadAreaShown(control) {
    for (let node = control.parentElement, up = 0; node && node !== document.body && up < 6; node = node.parentElement, up += 1) {
      if (node.querySelectorAll('input[type="file"]').length > 1) return false;
      if (isShown(node) && /\b(drop|upload|attach|browse|choose (a )?file|cv|r[eé]sum[eé])\b/i.test(textOf(node))) return true;
    }
    return false;
  }

  /** Which part of a date a box is ('month' / 'day' / 'year'), or null for any other box. */
  function datePartOf(element) {
    if (!element || element.nodeType !== 1) return null;
    const spin = element.getAttribute('role') === 'spinbutton';
    if (element.tagName !== 'INPUT' && !spin) return null;
    const marker = /dateSection(Month|Day|Year)/i.exec(`${element.getAttribute('data-automation-id') || ''} ${element.id || ''}`)?.[1];
    if (marker) return marker.toLowerCase();
    // Named only "Month" / "Year": a part only inside a date's own box, or as a spin box.
    if (!spin && !element.closest(DATE_WRAPPER)) return null;
    const named = cleanText(element.getAttribute('aria-label') || '').replace(/[\s,.:*✱]+$/, '');
    for (const [part, words] of Object.entries(DATE_PART_WORDS)) if (words.test(named)) return part;
    const empty = cleanText(element.getAttribute('aria-valuetext') || '');
    return /^m{2}$/i.test(empty) ? 'month' : /^d{2}$/i.test(empty) ? 'day' : /^y{2,4}$/i.test(empty) ? 'year' : null;
  }

  /** A date's parts in page order, from any one of them (the parts sharing its box); null when none. */
  function datePartsAround(element) {
    if (!datePartOf(element)) return null;
    const up = (node) => node.parentElement || node.parentNode?.host || null;
    let parts = [element];
    for (let node = up(element), depth = 0; node && node !== document.body && depth < 5; node = up(node), depth += 1) {
      const boxes = deepQuery(node, 'input:not([type="hidden"]), textarea, select, [role="spinbutton"], [role="combobox"], [contenteditable="true"]')
        .filter((box) => datePartOf(box) || !box.closest('[aria-hidden="true"]'));
      const inside = boxes.filter((box) => datePartOf(box));
      // Past the date: this box holds another question's field too.
      if (inside.length !== boxes.length) break;
      parts = inside;
      if (node.matches(`${DATE_WRAPPER}, [role="group"]`)) break;
    }
    return [...new Set(parts)];
  }

  /** The box a person sees for a part (Workday draws the digits in a "…-display" beside its input). */
  function datePartFace(element) {
    const own = element.getAttribute('data-automation-id') || '';
    if (!/-input$/.test(own)) return null;
    const holder = element.closest(DATE_WRAPPER) || element.parentElement?.parentElement || element.parentElement;
    const face = holder?.querySelector(`[data-automation-id="${CSS.escape(own.replace(/-input$/, '-display'))}"]`);
    return face && face !== element ? face : null;
  }

  const MONTH_WORDS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  /** The number a part shows (null: still empty, "MM"). */
  function datePartNumber(element) {
    const face = datePartFace(element);
    const sources = [face ? textOf(face) : '', element.value, element.getAttribute('aria-valuenow'), element.getAttribute('aria-valuetext'),
      element.isContentEditable ? element.textContent : ''];
    for (const source of sources) {
      const text = cleanText(source).toLowerCase();
      if (/^\d{1,4}$/.test(text)) return Number(text);
      const month = datePartOf(element) === 'month' && /^[a-z]{3,}/.test(text) ? MONTH_WORDS.indexOf(text.slice(0, 3)) : -1;
      if (month >= 0) return month + 1;
    }
    return null;
  }

  /** A date in parts as its boxes show it ("09/2016"; an empty part as "MM": "MM/2016"); '' when all are empty. */
  function dateText(element) {
    const parts = datePartsAround(element) || [];
    const numbers = parts.map(datePartNumber);
    if (numbers.every((number) => number === null)) return '';
    return parts.map((part, index) => {
      const kind = datePartOf(part);
      return numbers[index] === null ? DATE_PART_SHOWN[kind] : String(numbers[index]).padStart(kind === 'year' ? 4 : 2, '0');
    }).join('/');
  }

  /** Whether every part of a date shows a number. */
  function dateComplete(element) {
    const parts = datePartsAround(element) || [];
    return parts.length > 0 && parts.every((part) => datePartNumber(part) !== null);
  }

  /** How a date in parts is written: "MM/YYYY", "MM/DD/YYYY", "YYYY". */
  const dateFormatOf = (parts) => parts.map((part) => DATE_PART_SHOWN[datePartOf(part)]).join('/');

  /** The date's own question ("From", "To (Actual or Expected)"), never a part's name ("Month"). */
  function dateQuestion(parts) {
    const first = parts[0];
    const partName = (text) => Object.values(DATE_PART_WORDS).some((words) => words.test(cleanText(text).replace(/[\s,.:*✱]+$/, '')));
    const own = labelFor(first);
    if (own && !partName(own)) return own;
    const holder = first.closest('[data-automation-id^="formField-"]');
    const label = holder && [...holder.querySelectorAll('label, legend')].find((node) => textOf(node) && !partName(textOf(node)));
    if (label) return textOf(label);
    const group = first.closest('[role="group"]');
    const named = group ? cleanText(group.getAttribute('aria-label') || '') : '';
    if (named && !partName(named)) return named;
    const around = blockQuestion(group || first.parentElement || first).text;
    return around && !partName(around) ? around : own;
  }

  /** The worker's view of a date in parts: each part's kind and id, in typing order. */
  function datePartsOf(id) {
    const element = findField(id);
    const parts = element ? datePartsAround(element) : null;
    return parts ? parts.map((part) => ({ part: datePartOf(part), id: fieldId(part) })) : null;
  }

  /** What one part shows now (null: empty). */
  function datePartValue(id) {
    const element = findField(id);
    return element ? datePartNumber(element) : null;
  }

  /** Where to click a part: its own box, else the digits drawn for it. */
  function datePartPoint(id) {
    const element = findField(id);
    if (!element) return null;
    return centreOf(element) || (datePartFace(element) && centreOf(datePartFace(element))) || null;
  }

  /** The whole date as it shows now ("09/2016", "MM/2016", ''). */
  function dateShown(id) {
    const element = findField(id);
    return element ? dateText(element) : '';
  }

  // ---- Experience and Education entries on any site (2026-11-26) ----
  // An entry is the smallest block of the form that holds one job's title and its company (or one
  // school and its degree / field of study) together with a date, a "currently" tick or a description.
  // Each box's part in it comes from its label. The section's own Add button (and an entry form's own
  // Save) is found next to it, for the worker to click with real input. Skills are never read here.
  const ENTRY_ROLES = {
    experience: {
      anchor: /\b(job|position|role)\s*title\b|^\s*(job\s*)?(title|position|role|designation)\s*$/i,
      partner: /\b(company|employer|organi[sz]ation)(\s*name)?\b/i,
      location: /\b(location|city|town)\b/i,
      description: /\b(description|responsibilit\w*|achievements?|duties|summary|what did you do)\b/i,
    },
    education: {
      anchor: /\b(school|university|institution|college|academy)(\s*name)?\b/i,
      partner: /\b(degree|qualification|diploma|level of (study|education))\b/i,
      field: /\b(field of study|major|discipline|subject|course|speciali[sz]ation|area of study|programme|program)\b/i,
    },
  };
  const ENTRY_START = /\b(from|start(ing)?( date)?|date (started|from)|began|commencement)\b/i;
  const ENTRY_END = /(^|\b)(to|end( date)?|until|date (left|to)|finish(ed)?|graduat\w*( date)?|completion( date)?)\b/i;
  const ENTRY_CURRENT = /\b(current(ly)?( (work|employ\w*|stud\w*|attend\w*|role|position|job|employer))?|i (still )?(work|study) here|present|ongoing|still (working|employed|studying))\b/i;
  const ENTRY_OTHER_KIND = /skill|certif|licen[cs]e|language|award|honou?r|reference|link|website|project|publication|volunteer|patent|hobb/i;

  function commonAncestor(nodes) {
    if (!nodes.length) return null;
    let common = nodes[0];
    while (common && !nodes.every((node) => common.contains(node))) common = common.parentElement;
    return common;
  }

  /** The entries of one kind: [{ node, fields: { role: field | { month, year } } }] in page order. */
  function entryBlocks(kind, fields) {
    const roles = ENTRY_ROLES[kind];
    // (Each entry's boxes by the page's own words: a repeated box's number, "Title (2)", is left out
    // here, 2026-11-29; entries are told apart by where they sit.)
    fields = fields.map((field) => (field.repeatOf ? { ...field, label: field.repeatOf } : field));
    const elementOf = new Map(fields.map((field) => [field, findField(field.id)]).filter(([, element]) => element));
    const listed = [...elementOf.keys()];
    const anchors = listed.filter((field) => roles.anchor.test(field.label)
      && !(kind === 'experience' && ENTRY_ROLES.education.anchor.test(field.label)) && field.kind !== 'file' && field.kind !== 'checkbox');
    const blocks = [];
    for (const anchor of anchors) {
      let block = null;
      for (let node = elementOf.get(anchor).parentElement, depth = 0; node && node !== document.body && depth < 6; node = node.parentElement, depth += 1) {
        const inside = listed.filter((field) => node.contains(elementOf.get(field)));
        if (inside.filter((field) => anchors.includes(field)).length > 1) break;
        // Never the whole form: a block that also holds the person's own boxes (name, email, phone,
        // CV), or more than an entry's boxes, is past the entry ("Current job title" and "Current
        // company" asked as plain questions beside "Available start date" are not an entry).
        if (inside.length > 14 || inside.some((field) => /\b(e-?mail|phone|mobile|first name|last name|surname|full name|r[eé]sum[eé]|\bcv\b|cover letter)\b/i.test(field.label || ''))) break;
        const partner = inside.some((field) => field !== anchor && (roles.partner.test(field.label) || (roles.field && roles.field.test(field.label))));
        const more = inside.some((field) => field !== anchor && (ENTRY_START.test(field.label) || ENTRY_END.test(field.label)
          || ['date', 'month'].includes(field.kind) || field.nativeType === 'month' || field.dateParts || /\b(month|year)\b/i.test(field.label)
          || (field.kind === 'checkbox' && ENTRY_CURRENT.test(field.label)) || (roles.description && roles.description.test(field.label))));
        if (partner && more) { block = { node, inside }; break; }
      }
      if (!block || blocks.some((known) => known.node === block.node)) continue;
      blocks.push({ node: block.node, fields: entryRoles(kind, anchor, block.inside) });
    }
    return blocks.sort((a, b) => (a.node.compareDocumentPosition(b.node) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  }

  /** Each box's part in one entry, by its label (dates: one box, or a month and a year box). */
  function entryRoles(kind, anchor, inside) {
    const roles = ENTRY_ROLES[kind];
    const taken = new Set([anchor]);
    const take = (test) => {
      const found = inside.find((field) => !taken.has(field) && test(field));
      if (found) taken.add(found);
      return found || null;
    };
    const parts = { [kind === 'experience' ? 'title' : 'school']: anchor };
    if (kind === 'experience') {
      parts.company = take((field) => roles.partner.test(field.label));
      parts.current = take((field) => field.kind === 'checkbox' && ENTRY_CURRENT.test(field.label));
      parts.location = take((field) => field.kind !== 'checkbox' && roles.location.test(field.label));
      parts.description = take((field) => ['textarea', 'text'].includes(field.kind) && roles.description.test(field.label));
    } else {
      parts.degree = take((field) => roles.partner.test(field.label));
      parts.field = take((field) => roles.field.test(field.label));
      parts.current = take((field) => field.kind === 'checkbox' && ENTRY_CURRENT.test(field.label));
    }
    // Dates in page order: a box says from / to, or a month box then its year box; unnamed ones go
    // start first, end second.
    const dated = inside.filter((field) => !taken.has(field) && field.kind !== 'checkbox' && field.kind !== 'textarea'
      && (field.dateParts || ENTRY_START.test(field.label) || ENTRY_END.test(field.label) || ['date', 'month'].includes(field.kind) || field.nativeType === 'month'
        || /\b(month|year)\b/i.test(field.label) || (field.options || []).some((option) => /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(String(option)))));
    const dates = [];
    for (const field of dated) {
      // A date in parts (Workday's "MM/YYYY") is one whole date, whatever its label says.
      const half = field.dateParts ? 'whole'
        : /\bmonth\b/i.test(field.label) || (field.options || []).filter((option) => /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(String(option))).length >= 6 ? 'month'
        : /\byear\b/i.test(field.label) || ((field.options || []).length >= 5 && (field.options || []).filter((option) => /^(19|20)\d{2}$/.test(String(option).trim())).length >= 5) ? 'year' : 'whole';
      const side = ENTRY_END.test(field.label) && !ENTRY_START.test(field.label) ? 'end' : ENTRY_START.test(field.label) ? 'start' : '';
      const open = dates.at(-1);
      // A year box right after its month box (same side or unnamed) completes that date.
      if (half === 'year' && open && open.month && !open.year && (!side || !open.side || side === open.side)) { open.year = field; continue; }
      dates.push({ side, ...(half === 'whole' ? { whole: field } : { [half]: field }) });
    }
    const start = dates.find((date) => date.side === 'start') || dates.find((date) => !date.side);
    const end = dates.find((date) => date !== start && date.side === 'end') || dates.find((date) => date !== start && !date.side);
    parts.start = start || null;
    parts.end = end || null;
    return parts;
  }

  /** What a box shows now (a tick: true / false). */
  function entryValue(field) {
    if (!field) return null;
    const element = findField(field.id);
    if (!element) return '';
    if (field.kind === 'checkbox') return Boolean(element.checked);
    // A date in parts: what its parts show together ("09/2016", "MM/2016").
    if (datePartOf(element)) return dateText(element);
    // The box's own value only (never the text around it: an entry's boxes often share one block).
    if (element.tagName === 'SELECT') return element.value ? cleanText(element.selectedOptions?.[0]?.textContent || '') : '';
    if (['INPUT', 'TEXTAREA'].includes(element.tagName)) return cleanText(element.value || '');
    if (element.isContentEditable) return cleanText(element.textContent || '');
    // A dropdown button (Workday's Degree): the choice it shows; "Select One" is none.
    if (element.tagName === 'BUTTON' || element.hasAttribute(MENU_ATTRIBUTE)) {
      const shown = cleanText(shownValue(field.id).replace(/[×✕]/g, ''));
      return PLACEHOLDER.test(shown) ? '' : shown;
    }
    // A list drawn as a box (role="combobox" on a div): the choice it shows.
    return cleanText(boxValue(field.id) || '');
  }

  /** The section's own Add button for a kind (never another section's), or null. */
  function entryAddButton(kind, blocks) {
    const words = kind === 'experience' ? /experience|employment|job|position|work|role|career/i : /education|school|degree|qualification|academic|study|studies/i;
    const addText = (button) => cleanText(`${button.innerText || ''} ${button.getAttribute('aria-label') || ''} ${button.getAttribute('title') || ''}`);
    const isAdd = (button) => /^\s*\+?\s*add\b|^\s*\+\s*$|\badd (another|more|new)\b/i.test(addText(button)) && !ENTRY_OTHER_KIND.test(addText(button));
    // The other kind's section heading ("Education" when looking for Experience).
    const otherWords = kind === 'experience' ? /^(education|academic|qualifications?|schools?|degrees?)\b/i : /^(work |professional |employment )?(experience|employment|work history)\b/i;
    const otherSectionIn = (box) => deepQuery(box, 'h1, h2, h3, h4, h5, legend, [role="heading"], label, p, span, div')
      .some((node) => isShown(node) && node.children.length <= 2 && cleanText(node.textContent).length <= 40 && otherWords.test(cleanText(node.textContent)));
    const around = (scope, fromHeading = false) => {
      for (let box = scope, up = 0; box && box !== document.documentElement && up < 4; box = box.parentElement, up += 1) {
        const buttons = deepQuery(box, 'button, a, [role="button"]').filter((button) => isShown(button) && !button.disabled && isAdd(button));
        const named = buttons.find((button) => words.test(addText(button)));
        const generic = buttons.filter((button) => !/\b(experience|employment|job|position|education|school|degree|qualification)\b/i.test(addText(button)));
        // (From a heading, a plain "Add another" is the other section's when that section is in the
        // same box: YLD's Greenhouse page has an "Experience" heading in the job text and only an
        // Education section, whose "Add another" was clicked for four jobs, 2026-11-27.)
        const found = named || (generic.length === 1 && !(fromHeading && otherSectionIn(box)) ? generic[0] : null);
        if (found) return found;
      }
      return null;
    };
    // Where the section is: around its entries, else (an entry read deep inside its panel, or none
    // yet) around the heading that names it.
    const fromEntries = blocks.length ? around(commonAncestor(blocks.map((block) => block.node))) : null;
    if (fromEntries) return fromEntries;
    const heading = deepQuery(document, 'h1, h2, h3, h4, h5, legend, [role="heading"], label, p, span, div')
      .find((node) => isShown(node) && node.children.length <= 2 && cleanText(node.textContent).length <= 60 && words.test(cleanText(node.textContent))
        && !ENTRY_OTHER_KIND.test(cleanText(node.textContent)) && /^(work |professional |employment )?(experience|history|education|employment|work history|academic|qualifications?)\b/i.test(cleanText(node.textContent)));
    return heading?.parentElement ? around(heading.parentElement, true) : null;
  }

  /**
   * Whether the page requires a kind's section (2026-12-07): its heading marked ("Work Experience*", "Education
   * (required)"), or the site's message in it ("At least one work experience is required"). An entry box marked
   * required is the worker's own check.
   */
  function entrySectionRequired(kind, blocks, add) {
    const name = kind === 'experience'
      ? /^(work |professional |employment )?(experience|employment( history)?|work history)$/i
      : /^(education( history)?|academic (background|history)|qualifications?)$/i;
    const bare = (text) => text.replace(/\*|\((required|mandatory)\)|\b(required|mandatory)\b/gi, '').replace(/[\s:]+$/, '').trim();
    const headings = deepQuery(document, 'h1, h2, h3, h4, h5, h6, legend, [role="heading"]')
      .filter((node) => isShown(node) && name.test(bare(cleanText(node.textContent))));
    if (headings.some((node) => bare(cleanText(node.textContent)) !== cleanText(node.textContent).replace(/[\s:]+$/, '').trim()
      || node.getAttribute('aria-required') === 'true')) return true;
    const scope = (blocks.length ? commonAncestor(blocks.map((block) => block.node)) : null)
      || add?.parentElement?.parentElement || headings[0]?.parentElement?.parentElement || null;
    if (!scope || scope === document.body) return false;
    const NEED = /\b(at least one|is required|are required|please (add|enter|provide)|must (add|enter|provide))\b/i;
    return deepQuery(scope, '[role="alert"], [aria-live="assertive"], [class*="error" i], [data-automation-id*="error" i]')
      .some((node) => isShown(node) && NEED.test(cleanText(node.textContent).slice(0, 200)));
  }

  /**
   * The page's Experience and Education entries for the worker: per kind, whether the section is there,
   * its entries (each box's id, kind, label, required, choices, and what it shows now) and whether it has
   * an Add button. { experience, education }; a kind the page lacks is { found: false }.
   */
  function profileEntries() {
    const fields = scanForAssist().filter((field) => !field.hidden && !field.disabled);
    const shape = (field) => (field ? { id: field.id, kind: field.kind, label: field.label, required: Boolean(field.required),
      ...(field.options?.length ? { options: field.options } : {}), ...(field.placeholder ? { placeholder: field.placeholder } : {}),
      ...(field.nativeType ? { nativeType: field.nativeType } : {}), ...(field.maxLength ? { maxLength: field.maxLength } : {}),
      ...(field.dateParts ? { dateParts: field.dateParts } : {}),
      value: entryValue(field) } : null);
    const result = {};
    for (const kind of ['experience', 'education']) {
      const blocks = entryBlocks(kind, fields);
      const add = entryAddButton(kind, blocks);
      if (!blocks.length && !add) { result[kind] = { found: false }; continue; }
      result[kind] = {
        found: true,
        add: Boolean(add),
        required: entrySectionRequired(kind, blocks, add),
        entries: blocks.map((block) => {
          const out = {};
          for (const [role, part] of Object.entries(block.fields)) {
            if (!part) continue;
            if (part.id) out[role] = shape(part);
            else out[role] = { ...(part.whole ? { whole: shape(part.whole) } : {}), ...(part.month ? { month: shape(part.month) } : {}), ...(part.year ? { year: shape(part.year) } : {}) };
          }
          return out;
        }),
      };
    }
    return result;
  }

  /**
   * Whether the page already shows a name as text (an entry shown as a card: "Kubernetes Engineer ·
   * Postis · Aug 2021 – Mar 2024" with its Edit), shadow parts included; never QTS's own panel. Used
   * before adding a job or school, so a card the site imported is never added twice.
   */
  function pageMentions(text) {
    const wanted = cleanText(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    if (wanted.length < 3) return false;
    const parts = [document.body?.innerText || ''];
    for (const element of allElements()) {
      const shadow = shadowRootOf(element);
      if (shadow) parts.push(shadow.textContent || '');
    }
    return parts.join(' ').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '').includes(wanted);
  }

  /** Where to click a kind's Add button (scrolled into view), or null. */
  function entryAddPoint(kind) {
    const fields = scanForAssist().filter((field) => !field.hidden && !field.disabled);
    const button = entryAddButton(kind, entryBlocks(kind, fields));
    if (!button) return null;
    // Scrolled at once (centreOf): measured during a smooth scroll, the click would land beside it.
    const centre = centreOf(button);
    return centre ? { ...centre, text: cleanText(button.innerText || button.getAttribute('aria-label') || '').slice(0, 40) } : null;
  }

  /** An entry form's own Save / Done (a box of the entry given by one of its boxes), as a click point. */
  function entrySavePoint(fieldIdInEntry) {
    const element = findField(fieldIdInEntry);
    if (!element) return null;
    const popup = element.closest('dialog, [role="dialog"], [aria-modal="true"]');
    for (let box = element.parentElement, up = 0; box && box !== document.body && up < 8; box = box.parentElement, up += 1) {
      const button = deepQuery(box, 'button, [role="button"], input[type="submit"], input[type="button"]').find((node) => {
        if (!isShown(node) || node.disabled) return false;
        const words = cleanText(node.innerText || node.value || node.getAttribute('aria-label') || '');
        // "Add" saves an entry only inside the entry's own pop-up: on the page it is the Add of a
        // section (Workday's Education "Add" beside its Work Experience), never clicked from here.
        if (/^add$/i.test(words)) return Boolean(popup && popup.contains(node));
        return /^(save|done|ok|confirm|update|apply)$/i.test(words);
      });
      if (button) {
        const centre = centreOf(button);
        return centre ? { ...centre, text: cleanText(button.innerText || button.value || '').slice(0, 20) } : null;
      }
      // Never past the form's own box into the whole page.
      if (box.matches?.('form, dialog, [role="dialog"], section')) break;
    }
    return null;
  }

  // ---- Card sections (Oracle Candidate Experience: Skills, Experience, Education) ----
  // A region (aria-label "Skills Required", "Experience ", "Education ") holding cards, each with Edit
  // and Delete, and an "ADD …" button that opens a small form saved by its own "ADD …" button.
  const SECTION_KINDS = { skills: /^skills\b/i, experience: /^(work )?experience\b/i, education: /^education\b/i };
  const ADD_WORDS = { skills: /^add (more )?skills?$/i, experience: /^add experience$/i, education: /^add education$/i };
  const sectionRegion = (kind) => [...document.querySelectorAll('.apply-flow-block__region[aria-label]')]
    .find((region) => isShown(region) && SECTION_KINDS[kind]?.test(cleanText(region.getAttribute('aria-label'))));
  const regionButtons = (region, pattern) => [...region.querySelectorAll('button')]
    .filter((button) => isShown(button) && pattern.test(cleanText(button.innerText || button.getAttribute('aria-label') || '')));

  /**
   * A section's remove buttons: each card's Delete, and the ✕ on each skill chip ("Additional skills
   * you've shared": a small button "x" / "×" / "Remove …"). Never a box's own "Remove value for …"
   * clear button, nor anything inside an open ADD form.
   */
  const removeButtons = (region) => [...region.querySelectorAll('button, [role="button"]')].filter((button) => {
    if (!isShown(button) || button.closest('.app-dialog, [role="dialog"]')) return false;
    const words = cleanText([button.getAttribute('aria-label'), button.getAttribute('title'), button.innerText].filter(Boolean).join(' '));
    if (/remove value for|clear|close|open the drop/i.test(words)) return false;
    return /^(delete|remove)\b/i.test(words) || /^[x×✕✖]$/i.test(cleanText(button.innerText || ''));
  });

  /** The card sections on the page: [{ kind, cards, flagged }] (flagged: cards marked "Fields to fix"). */
  function cardSections() {
    return Object.keys(SECTION_KINDS).map((kind) => {
      const region = sectionRegion(kind);
      if (!region) return null;
      return { kind, cards: removeButtons(region).length, flagged: (cleanText(region.innerText).match(/fields to fix/gi) || []).length };
    }).filter(Boolean);
  }

  /** Removes every card or chip of a section with its own ✕ / Delete (no confirmation on Oracle). How many are left. */
  async function deleteSectionCards(kind) {
    for (let round = 0; round < 80; round += 1) {
      const region = sectionRegion(kind);
      const next = region && removeButtons(region)[0];
      if (!next) break;
      press(next);
      await sleep(200);
    }
    await sleep(300);
    const region = sectionRegion(kind);
    return region ? removeButtons(region).length : 0;
  }

  /** Opens a section's "ADD …" form; its boxes as fields (ids set), or null when it did not open. */
  async function openSectionForm(kind) {
    const region = sectionRegion(kind);
    const add = region && regionButtons(region, ADD_WORDS[kind])[0];
    if (!add) return null;
    press(add);
    for (let waited = 0; waited < 4000; waited += 250) {
      await sleep(250);
      const now = sectionRegion(kind);
      const fields = scanForAssist().filter((field) => {
        const element = findField(field.id);
        return element && now?.contains(element) && !field.hidden && !field.disabled;
      });
      if (fields.length) return fields;
    }
    return null;
  }

  /**
   * Opens the first card marked "Fields to fix" with its own Edit (✎). { text, fields } (the card's
   * words, the edit form's boxes with ids set), or null when no such card or the form did not open.
   */
  async function openFlaggedCard(kind) {
    const region = sectionRegion(kind);
    if (!region) return null;
    // Each entry is its own tile (Oracle: <article class="apply-flow-profile-item-tile">); else the
    // smallest box around the Edit that holds one Edit only.
    const cardOf = (button) => {
      const tile = button.closest('article, .apply-flow-profile-item-tile, [data-profile-item-tile]');
      if (tile && region.contains(tile)) return tile.closest('article') || tile;
      let card = button.parentElement;
      while (card && card !== region && card.parentElement && card.parentElement !== region
        && [...card.parentElement.querySelectorAll('button')].filter((item) => /^edit$/i.test(cleanText(item.innerText || item.getAttribute('aria-label') || ''))).length === 1) card = card.parentElement;
      return card;
    };
    // Shown or not: Oracle shows a tile's Edit only while the pointer is over it.
    const edits = [...region.querySelectorAll('button')].filter((button) => /^edit$/i.test(cleanText(button.innerText || button.getAttribute('aria-label') || '')) && !button.closest('.app-dialog, [role="dialog"]'));
    const edit = edits.find((button) => /fields to fix/i.test(cardOf(button)?.innerText || ''));
    if (!edit) return null;
    const text = cleanText(cardOf(edit)?.innerText || '');
    press(edit);
    for (let waited = 0; waited < 4000; waited += 250) {
      await sleep(250);
      const now = sectionRegion(kind);
      const fields = scanForAssist().filter((field) => {
        const element = findField(field.id);
        return element && now?.contains(element) && !field.hidden && !field.disabled;
      });
      if (fields.length) return { text, fields };
    }
    return null;
  }

  /**
   * The site's "Import resume from ▾" menu (Workable's Autofill application): opened, and the résumé
   * put in its "My computer" box, so the site fills the form from it before QTS fills the rest
   * (the Manager, 2026-11-27). { found: false } when the page has no such menu.
   */
  /** A résumé "Select ▾" menu named by its attachment label or heading (Jobvite: "Add Resume*" → [Select] → File). */
  function resumeMenuButton(element) {
    const ids = String(element.getAttribute?.('aria-labelledby') || '').split(/\s+/).filter(Boolean);
    const heading = ids.map((id) => textOf(document.getElementById(id) || document.createElement('i'))).join(' ');
    const NAMED = /^\s*(add |attach |upload )?(your )?(resume|résumé|cv)\b/i;
    return NAMED.test(`${element.getAttribute?.('attachment-label') || ''}`) || NAMED.test(heading);
  }

  async function importResume(file) {
    const IMPORT = /^(import|upload|autofill|auto-fill|fill)\b.{0,30}\b(resume|résumé|cv)\b|\b(resume|résumé|cv)\b.{0,10}\b(import|autofill)\b/i;
    const button = allElements().find((element) => element.matches?.('button, [role="button"]') && isShown(element)
      && element.getAttribute('aria-haspopup') && (IMPORT.test(textOf(element).trim()) || resumeMenuButton(element)));
    if (!button || !file?.base64) return { found: false };
    const before = new Set(allElements().filter((element) => element.matches?.('input[type="file"]')));
    if (button.getAttribute('aria-expanded') !== 'true') button.click();
    let input = null;
    for (let waited = 0; waited < 3000 && !input; waited += 200) {
      await sleep(200);
      // A menu that says it is open and shows nothing (closed by a key earlier, its aria-expanded left "true": Jobvite's
      // "Add Resume", 2026-12-08, the résumé never went up): clicked open again, and once more if that click closed it.
      if (waited === 800 || waited === 1600) button.click();
      const menu = button.getAttribute('aria-controls') && document.getElementById(button.getAttribute('aria-controls'));
      const inMenu = menu ? [...menu.querySelectorAll('input[type="file"]')] : [];
      const fresh = allElements().filter((element) => element.matches?.('input[type="file"]') && !before.has(element));
      // A file box already on the page whose "File" choice the menu just showed (Jobvite).
      const revealed = [...before].filter((box) => box.id && [...box.getRootNode().querySelectorAll(`label[for="${CSS.escape(box.id)}"]`)].some((label) => isShown(label)));
      const candidates = [...inMenu, ...fresh, ...revealed];
      input = candidates.find((box) => /computer|device|local|upload/i.test(`${box.getAttribute('data-ui') || ''} ${box.id} ${textOf(box.closest('li, [role="option"], label') || box)}`)) || candidates[0] || null;
    }
    if (!input) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      return { found: true, ok: false, error: 'The "Import resume" menu has no upload from this computer.' };
    }
    const transfer = new DataTransfer();
    transfer.items.add(base64ToFile(file.base64, file.filename, file.mimeType));
    input.files = transfer.files;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    // (The menu's own question, when it is one: answered by this upload.)
    return { found: true, ok: true, ...(resumeMenuButton(button) && button.getAttribute(FIELD_ATTRIBUTE) ? { menuId: button.getAttribute(FIELD_ATTRIBUTE) } : {}) };
  }

  /** Saves (or cancels) a section's open form with its own button. Whether a button was pressed. */
  async function closeSectionForm(kind, save) {
    const region = sectionRegion(kind);
    if (!region) return false;
    // An entry opened with Edit saves with SAVE; a new one with the last "ADD …" in the section (the
    // one that opened it is hidden or first).
    const buttons = save ? (regionButtons(region, /^save$/i).length ? regionButtons(region, /^save$/i) : regionButtons(region, ADD_WORDS[kind])) : regionButtons(region, /^cancel$/i);
    const button = buttons.at(-1);
    if (!button) return false;
    press(button);
    await sleep(900);
    return true;
  }

  /** Whether a section's form is still open (a save the site refused leaves it open). */
  function sectionFormOpen(kind) {
    const region = sectionRegion(kind);
    return Boolean(region && regionButtons(region, /^cancel$/i).length);
  }

  global.__qtsApplyForm = {
    // (2026-11-29: the read-back after filling asks for it; missing, every box read back as "gone" and an
    // answer the site dropped was never filled again.)
    findField,
    cardSections,
    deleteSectionCards,
    openFlaggedCard,
    entryCount,
    addEntry,
    entryFields,
    profileEntries,
    pageMentions,
    entryAddPoint,
    entrySavePoint,
    datePartsOf,
    popupSearchFocused,
    importResume,
    datePartValue,
    datePartPoint,
    dateShown,
    pageUploadBusy,
    openSectionForm,
    closeSectionForm,
    sectionFormOpen,
    scanForm,
    scanForAssist,
    emptyOldAnswers,
    answersForCheck,
    foreignUploads,
    siteAccount,
    settled,
    pageSettledWithText,
    appliedBefore,
    pageIdentity,
    applyControlsSeen,
    embeddedApplicationUrl,
    // The page's input boxes, in its own frames of the same site too (iCIMS's sign-in, 2026-12-08).
    pageInputs: () => allElements().filter((element) => element.tagName === 'INPUT'),
    readComboboxOptions,
    discoverComboboxChoices,
    currentChoices,
    formSchema,
    checkFormSchema,
    classifyPage,
    formActions,
    uploadHolds,
    setUploadContext,
    managerEditRevision,
    managerEditedSince,
    verifyUploads,
    emptyRequiredUploads,
    unreadableFrames,
    searchComboboxChoices,
    fieldStateOf,
    restoreFieldState,
    searchComboboxOptions,
    readMenuOptions,
    fillField,
    clearField,
    fieldIssue,
    touchField,
    refreshRequiredMarks,
    fillAndInspect,
    fillAndInspectMany,
    markAnswerTargets,
    answerOptionBox,
    freshChoiceCount,
    watchForm,
    formChanges,
    boxOf,
    cursorInField,
    suggestionBox,
    enterHint,
    enterTook,
    guardImplicitSubmit,
    suggestionTexts,
    listOpen,
    boxValue,
    listSaysNothing,
    listLoading,
    findFieldChecked,
    suggestionChoiceBox,
    workdayPromptTitle,
    workdayPromptRead,
    workdayPromptPoint,
    markShownChoices,
    shownChoiceTexts,
    choiceBox,
    pressOffscreenChoice,
    pickListInPage,
    suggestInPage,
    shownValue,
    pillsOf: (id) => { const element = findField(id); return element?.tagName === 'INPUT' ? workdayPills(element) : null; },
    noteOwnChips,
    strangeChipDelete,
    choiceShown,
    optionBox,
    optionChecked,
    emptyRequired,
    isUnanswered,
    unreadRequired,
    fieldErrors,
    fieldError,
    detectBlockers,
    pageGate,
    auditForm,
    stepShape,
    // The step's own name (its progress bar), for the step record (2026-11-29).
    stepNameNow,
    stepReady,
    pageLoading,
    stepGlance,
    revealLazySections,
    uploadAccepted,
    uploadRefused,
    buttons,
    clickButton,
    clickStart,
    startBox,
    fillAccountForm,
    clickAccountAction,
    hasEmailSignIn,
    clickEmailSignIn,
    tickAccountAgreements,
    hasAccountSwitch,
    clickAccountSwitch,
    clickResendVerification,
    accountMessage,
    pageLook,
    accountLook,
    hasGuestWay,
    clickGuestWay,
    declineCookies,
    closeBlockingPopup,
    closeProductTour,
    acceptPrivacyNotice,
    jobClosed,
    pageOutcome,
    submittedPage,
    pageText: () => cleanText(document.body?.innerText || '').slice(0, 20000),
    currentAnswers,
    panelQuestions,
    focusField,
    markProblemFields,
    isSubmitControl,
    enterManually,
  };

  /**
   * What every visible question shows now, for the record of what was submitted (the Manager's
   * edits included): [{ id, label, value }]. Uploads are left out; tick boxes read Ticked/Not ticked.
   */
  /** What a field holds now, as a person reads it: the choice, the text, Ticked, a file's name. */
  function valueOf(field, element = findField(field.id)) {
    if (!element) return '';
    let value = '';
    if (element.hasAttribute(RADIO_GROUP_ATTRIBUTE)) {
      // (A choice with no words of its own, Radix's, by its label: itemText, 2026-11-29.)
      const chosen = groupItems(element).find(isChosen);
      value = chosen ? itemText(chosen) : '';
    } else if (field.kind === 'radio' || field.kind === 'checkbox-group') {
      value = controlsOfGroup(element).filter((control) => control.checked)
        .map((control) => labelFor(control) || control.value).filter(Boolean).join(' | ');
    } else if (field.kind === 'checkbox') {
      const ticked = element.tagName === 'INPUT' ? element.checked : element.getAttribute('aria-checked') === 'true';
      value = ticked ? 'Ticked' : 'Not ticked';
    } else if (field.kind === 'select') {
      // A placeholder is no value (2026-11-29): "Select One" was stored as the Manager's answer.
      value = element.multiple ? [...element.selectedOptions].map(optionText).join(' | ')
        : element.tagName === 'SELECT' && !selectShowsPlaceholder(element) ? optionText(element.selectedOptions?.[0] || {}) : '';
    } else if (field.kind === 'menu' || field.kind === 'combobox') {
      value = isUnanswered(field) ? '' : shownValue(field.id).replace(/[×✕]/g, '').trim();
    } else if (field.kind === 'file') {
      value = element.files?.[0]?.name || '';
    } else if (datePartOf(element)) {
      // A date in parts: the whole date once every part shows a number ("09/2016"), else none.
      value = dateComplete(element) ? dateText(element) : '';
    } else {
      // (A Workday prompt box: its pills, 2026-12-06.)
      const pills = element.tagName === 'INPUT' ? workdayPills(element) : null;
      value = pills ? pills.join(', ') : isEditorHost(element) ? textOf(element) : String(element.value || '');
    }
    return cleanText(value).slice(0, 2000);
  }

  /**
   * Every application question on the page with its current value, for the panel's "Questions on this
   * page" list (read only; nothing is changed). Files show their name; passwords are never read.
   */
  function panelQuestions() {
    const shown = (value) => {
      if (Array.isArray(value)) return value.map(String).join(', ').slice(0, 120);
      if (typeof value === 'boolean') return value;
      return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
    };
    const isShown = (node) => Boolean(node.offsetWidth || node.offsetHeight || node.getClientRects().length);
    const clean = (text) => String(text || '').replace(/\s+/g, ' ').replace(/\s*\*\s*$/, '').trim();
    /**
     * Separate tick boxes under one question (Ashby: "Which tools have you used?" with Notion, Loom…):
     * the nearest block holding two or more visible tick boxes and no other kind of question. Its
     * question is the block's first line of text that is not one of the options.
     */
    const groupOf = (element) => {
      for (let node = element.parentElement, depth = 0; node && depth < 6; node = node.parentElement, depth += 1) {
        const boxes = [...node.querySelectorAll('input[type="checkbox"]')].filter(isShown);
        if (boxes.length < 2) continue;
        if ([...node.querySelectorAll('input:not([type="checkbox"]):not([type="hidden"]), select, textarea')].some(isShown)) return null;
        const options = boxes.map((box) => clean(choiceText(box)));
        const raw = String(node.innerText || '').split('\n').find((line) => clean(line).length > 3 && !options.includes(clean(line)));
        return raw ? { node, boxes, options, question: clean(raw), required: /\*\s*$/.test(raw.trim()) } : null;
      }
      return null;
    };
    const groups = new Map();
    const rows = [];
    for (const field of scanForAssist()) {
      if (field.hidden || field.disabled || field.unrelated || field.account || field.kind === 'password') continue;
      const element = findField(field.id);
      if (!element || element.type === 'password') continue;
      // A human check (reCAPTCHA, hCaptcha) is never a question.
      if (/captcha/i.test(`${element.getAttribute('name') || ''} ${element.id || ''} ${element.className || ''}`)) continue;
      if (field.kind === 'checkbox' && element.type === 'checkbox') {
        const group = groupOf(element);
        if (group) {
          const key = group.node;
          if (!groups.has(key)) {
            const row = { id: field.id, memberIds: [], label: group.question.slice(0, 160), kind: 'checkbox-group', options: group.options,
              required: group.required || Boolean(field.required), value: [] };
            groups.set(key, row);
            rows.push(row);
          }
          const row = groups.get(key);
          row.memberIds.push(field.id);
          if (element.checked) row.value.push(clean(choiceText(element)));
          continue;
        }
        rows.push({ id: field.id, label: String(field.label || 'Question').slice(0, 160), kind: 'checkbox', required: Boolean(field.required), value: element.checked });
        continue;
      }
      // A site may redraw its upload box after accepting a file and show the name beside it (Manatal).
      const shownFile = String(field.label || '').match(/[^\s/\\]+\.(?:pdf|docx?|rtf|txt)\b/i)?.[0];
      // A list still showing its placeholder ("Select...", "Choose") has no answer yet.
      // An upload the site took and shows as a file name with Replace (Ashby, Greenhouse) is attached.
      const value = field.kind === 'file'
        ? (element.files?.[0]?.name || shownFile || (field.filled || uploadAccepted(field.id) ? 'Attached' : ''))
        : ['select', 'menu', 'combobox'].includes(field.kind) && isUnanswered(field) ? ''
          : shown(valueOf(field, element));
      rows.push({ id: field.id, label: String(field.label || 'Question').slice(0, 160), kind: field.kind, required: Boolean(field.required), value,
        ...(field.otherLink ? { otherLink: true } : {}),
        ...(Array.isArray(field.options) && field.options.length ? { options: field.options.map(String).slice(0, 60) } : {}),
        // The box's hint ("annual, local currency") and unit, so the panel works out the same answer as the fill.
        ...(field.note ? { note: String(field.note).slice(0, 200) } : {}), ...(field.unit ? { unit: field.unit } : {}) });
    }
    return rows;
  }

  // answered (2026-11-29): whether the box shows an answer at all, so a placeholder or an unticked box is
  // never taken for the Manager's answer. fields: a scan the caller already has (an array).
  function currentAnswers(fields = null) {
    return (Array.isArray(fields) ? fields : scanForm())
      .filter((field) => !field.hidden && field.kind !== 'file')
      .map((field) => {
        const element = findField(field.id);
        return element && field.kind !== 'password' && element.type !== 'password'
          ? { id: field.id, label: field.label, value: valueOf(field, element), kind: field.kind, options: field.options || [], answered: !isUnanswered(field) } : null;
      })
      .filter(Boolean);
  }

  // ---- The structured form: one record per question, what the page offers, what it is ----
  // A projection of scanForm's field records (the single source the runner fills from), as data
  // that can be checked, logged, and compared between steps. Locators stay in the page: each
  // field's id is its data-qts-apply-field mark.

  const FORM_SCHEMA_VERSION = '1.0';
  const CHOICE_FIELD_KINDS = ['select', 'menu', 'combobox', 'radio', 'checkbox-group'];

  /** What the page element is: input, select, textarea, button group, editable box... */
  function elementTypeOf(field, element) {
    if (!element) return field.kind;
    if (field.drop) return 'drop_area';
    if (isEditorHost(element)) return 'contenteditable';
    if (element.hasAttribute(RADIO_GROUP_ATTRIBUTE)) return 'button_group';
    if (element.hasAttribute(MENU_ATTRIBUTE)) return element.tagName === 'INPUT' ? 'input' : 'button';
    return element.tagName.toLowerCase();
  }

  /** How the control expects to be answered: typed, picked from a list, ticked, uploaded... */
  function inputTypeOf(field) {
    if (field.richEditor) return 'rich_text';
    if (field.drop) return 'drop_area';
    if (field.kind === 'file') return 'file_upload';
    if (field.kind === 'combobox') return field.multiple ? 'multi_select' : 'searchable_select';
    if (field.kind === 'select' || field.kind === 'menu') return field.multiple ? 'multi_select' : 'single_select';
    if (field.kind === 'radio') return 'radio_group';
    if (field.kind === 'checkbox-group') return 'checkbox_group';
    if (field.kind === 'checkbox') return 'checkbox';
    if (field.kind === 'textarea') return 'long_text';
    if (field.kind === 'date' || (field.readOnlyPicker && DATE_FORMAT.test(cleanText(field.placeholder)))) return 'date_picker';
    if (field.kind === 'tel') return 'phone';
    return field.kind === 'text' ? 'text' : field.kind;
  }

  /** The shape the answer must have: a string, a number, yes/no, a date, one choice, several, a file. */
  function valueTypeOf(field, element) {
    if (field.kind === 'file') return 'file';
    if (field.kind === 'checkbox') return 'boolean';
    if (field.multiple || field.kind === 'checkbox-group') return 'array';
    if (CHOICE_FIELD_KINDS.includes(field.kind)) return 'enum';
    if (field.kind === 'number' || field.kind === 'range') {
      const step = element?.getAttribute?.('step');
      return !step || /^\d+$/.test(step) ? 'integer' : 'decimal';
    }
    if (field.kind === 'date' || inputTypeOf(field) === 'date_picker') return 'date';
    if (['time', 'datetime-local'].includes((element?.getAttribute?.('type') || '').toLowerCase())) return 'time';
    return 'string';
  }

  /**
   * How much of a field's list is known: complete, partial, unknown, waiting for another answer
   * (pending_dependency: "Select a country first", or disabled until then), or not applicable.
   */
  function optionsStatus(field) {
    // A text box with suggestions (a datalist) takes other answers too: its list is partial.
    if (!CHOICE_FIELD_KINDS.includes(field.kind)) return field.options?.length ? 'partial' : 'not_applicable';
    const element = findField(field.id);
    const waits = /\b(select|choose|pick)\b.{0,30}\bfirst\b/i;
    if ((field.disabled && !field.options?.length) || (element?.tagName === 'SELECT' && [...element.options].some((option) => waits.test(optionText(option))))) {
      return 'pending_dependency';
    }
    if (!field.options?.length) return 'unknown';
    return field.optionsPartial ? 'partial' : 'complete';
  }

  /** Where a field's choices came from: the page as it was, a click, sample searches, or none yet. */
  function discoveryMethodOf(field) {
    if (!CHOICE_FIELD_KINDS.includes(field.kind) && !field.options?.length) return null;
    if (field.optionsSource) return field.optionsSource;
    return field.options?.length ? 'dom' : null;
  }

  /** How sure the question text is: from the page's label (high), only a placeholder (low), or none (unresolved). */
  function labelConfidence(field) {
    if (field.labelUnresolved || !hasWords(field.label)) return 'unresolved';
    return field.labelConfidence || 'high';
  }

  /**
   * A list's choices as the page holds them, with what can be seen of each: the shown words, the
   * value it sends, disabled, selected, its group. Nothing is opened to read them.
   */
  function optionDetails(field, element) {
    if (!element) return [];
    if (element.tagName === 'SELECT') {
      return [...element.options].filter((option) => answerable(optionText(option)) && option.value !== '').slice(0, 300).map((option) => ({
        label: optionText(option),
        value: option.value,
        disabled: option.disabled,
        selected: option.selected,
        ...(option.parentElement?.tagName === 'OPTGROUP' ? { group: cleanText(option.parentElement.label) } : {}),
      }));
    }
    const listId = element.getAttribute?.('aria-controls') || element.getAttribute?.('aria-owns');
    const list = listId ? (element.getRootNode().getElementById?.(listId) || null) : null;
    const items = list ? deepQuery(list, '[role="option"]') : [];
    if (items.length) {
      return items.filter((item) => answerable(itemText(item))).slice(0, 300).map((item) => ({
        label: itemText(item),
        ...(item.getAttribute('data-value') || item.getAttribute('value') ? { value: item.getAttribute('data-value') || item.getAttribute('value') } : {}),
        disabled: item.getAttribute('aria-disabled') === 'true',
        selected: item.getAttribute('aria-selected') === 'true',
        ...(item.id ? { optionId: item.id } : {}),
      }));
    }
    return (field.options || []).map((label) => ({ label }));
  }

  // Headings that name a part of a form ("Personal information", "Experience").
  const SECTION_HEADINGS = 'h1, h2, h3, h4, legend, [role="heading"]';

  /** The form's sections: its headings in page order, each with an id. */
  function formSections() {
    return allElements()
      .filter((element) => element.matches(SECTION_HEADINGS) && isShown(element) && hasWords(textOf(element)) && textOf(element).length <= 120 && !insideQtsUi(element))
      .map((element, index) => ({ id: `section_${index + 1}`, title: textOf(element), element }));
  }

  /** The section a field sits in: the last heading before it on the page. */
  function sectionOf(element, sections) {
    let found = null;
    for (const section of sections) {
      if (section.element.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING) found = section;
      else break;
    }
    return found?.id || null;
  }

  // The job sites a page is on, by its address (for diagnostics and the schema; no behaviour depends on it).
  const PLATFORMS = [
    ['greenhouse', /greenhouse\.io/], ['lever', /lever\.co/], ['ashby', /ashbyhq\.com/], ['workable', /workable\.com/],
    ['smartrecruiters', /smartrecruiters\.com/], ['bamboohr', /bamboohr\.com/], ['zoho_recruit', /zohorecruit/], ['peopleforce', /peopleforce\.io/],
    ['softgarden', /softgarden\.io/], ['teamtailor', /teamtailor\.com/], ['recruitee', /recruitee\.com/], ['personio', /personio\.(de|com)/],
    ['workday', /myworkday(jobs|site)\.com/], ['talentlyft', /talentlyft\.com/], ['jobvite', /jobvite\.com/], ['breezy', /breezy\.hr/],
  ];

  /**
   * The page's own actions a person could take, each with what it is and whether Apply may take it:
   * Next/Continue (a navigation candidate, its effect unverified), Submit (final, the Manager's), a
   * start button, sign-in or account creation (never Apply's), back.
   */
  const ACTION_KINDS = [
    ['submit', SUBMIT_TEXT, 'final_submit'],
    ['next', NEXT_TEXT, 'unverified'],
    // (2026-11-29: also the start words of the other languages, START_TEXT_INTL.)
    ['start', { test: (text) => isStartText(text) }, 'start_application'],
    ['sign_in', /^(sign ?in|log ?in|create (an )?account|register|sign ?up|continue with (google|linkedin|apple|microsoft|facebook))\b/i, 'never_automatic'],
    ['back', /^(back|previous|zurück|wstecz|retour|atrás|anterior)$/i, 'navigation'],
  ];
  /** The page's action controls with their kind, as elements: { element, text, type } (classifyPage's "in the same block" tests). */
  function actionElements() {
    return allElements()
      .filter((element) => (element.tagName === 'BUTTON' || element.tagName === 'A' || (element.tagName === 'INPUT' && ['submit', 'button'].includes(element.type))
        || element.getAttribute('role') === 'button') && isShown(element) && !insideQtsUi(element))
      .map((element) => {
        const text = startText(element).slice(0, 60);
        const kind = ACTION_KINDS.find(([, pattern]) => pattern.test(text));
        return kind ? { element, text, type: kind[0] } : null;
      })
      .filter(Boolean);
  }
  function formActions() {
    const kinds = ACTION_KINDS;
    const seen = new Set();
    let count = 0;
    return allElements()
      .filter((element) => (element.tagName === 'BUTTON' || element.tagName === 'A' || (element.tagName === 'INPUT' && ['submit', 'button'].includes(element.type))
        || element.getAttribute('role') === 'button') && isShown(element) && !insideQtsUi(element))
      .map((element) => {
        const text = startText(element).slice(0, 60);
        const kind = kinds.find(([, pattern]) => pattern.test(text));
        if (!kind || seen.has(`${kind[0]}:${text}`)) return null;
        seen.add(`${kind[0]}:${text}`);
        count += 1;
        return {
          id: `${kind[0]}_${count}`,
          text,
          type: kind[0],
          safetyStatus: kind[2],
          disabled: Boolean(element.disabled || element.getAttribute('aria-disabled') === 'true'),
        };
      })
      .filter(Boolean)
      .slice(0, 12);
  }

  // A one-time code or verification step ("Enter the 6-digit code we sent you").
  // (2026-11-29: "check your email" only with a code, a link or a verification in the same sentence; "Please
  // check your email address carefully" on an application form is no code step.)
  const VERIFICATION_TEXT = /\b(verification code|one[- ]time (code|password)|enter the (\d-digit )?code|we (have )?sent (you )?(a|an|the) (code|link|email)|check your (e-?mail|inbox)[^.]{0,80}\b(code|link|verif\w*)|magic link)\b/i;
  const REGISTRATION_TEXT = /\b(create (an |your )?account|register|sign ?up|confirm (your )?password)\b/i;
  // A box for a code sent to the candidate (2026-11-29): a one-time-code box, or one named for a
  // verification, security or sign-in code ("Enter the code", "OTP"); never a Postal, Zip, Country,
  // Referral or promo code, nor a "Code of Conduct" tick.
  const CODE_LABEL = /\b(verification|verify|security|confirmation|one[- ]time|access|sms|login|sign[- ]?in|2fa|two[- ]factor|authentication|e-?mail)\b.{0,20}\bcode\b|^\s*(enter |type )?(the |your )?(\d[- ]digit )?(code|otp|pin|passcode|pin code)\s*\*?\s*$|\b(otp|passcode)\b/i;
  const NOT_CODE = /\b(zip|postal|post|postcode|country|area|dial(ling)?|phone|promo|promotion|referral|reference|ref|job|discount|voucher|coupon|tax|bank|sort|swift|bic|iban|conduct|ethics|currency|language|course|class)\b/i;
  function codeInput(element) {
    const label = labelFor(element);
    // (Only with no label, or one about a code: Eightfold marks Phone Number, City and LinkedIn "one-time-code" to keep
    // the browser's autofill off, Twilio 2026-12-08, and they were left for the Manager as code boxes.)
    if (element.autocomplete === 'one-time-code' && (!cleanText(label) || (/\b(code|otp|pin|passcode|token)\b/i.test(label) && !NOT_CODE.test(label)))) return true;
    if (!['text', 'number', 'tel', 'password', ''].includes((element.getAttribute('type') || '').toLowerCase())) return false;
    return CODE_LABEL.test(label) && !NOT_CODE.test(label) && !unrelatedBox(element);
  }
  // One character of a code split over a row of boxes (Greenhouse's 8 "Security code" boxes after Submit,
  // 2026-12-07): a one-character box among 4 to 10 such boxes side by side.
  function splitCodeBox(element) {
    if (element.maxLength !== 1) return false;
    for (let box = element.parentElement, depth = 0; box && depth < 3; box = box.parentElement, depth += 1) {
      const row = [...box.querySelectorAll('input')].filter(isShown);
      if (row.length >= 4) return row.length <= 10 && row.every((input) => input.maxLength === 1);
    }
    return false;
  }
  /** A scanForm field as scanForAssist marks it (unrelated, account), for a caller that passed scanForm's own fields. */
  function judgedField(field) {
    if (!field || 'policyContext' in field || field.unrelated || field.account) return field;
    const element = findField(field.id);
    if (!element) return field;
    if (unrelatedBox(element)) return { ...field, unrelated: true };
    return accountBox(element) ? { ...field, account: true } : field;
  }
  // A side box a sign-in sits in beside the job page: the header, menus, footer, a side bar or a pop-up.
  const LOGIN_ASIDE = `${SIDE_FRAME}, [class*="sidebar" i], [id*="sidebar" i], [class*="login-widget" i], [class*="user-menu" i], [class*="topbar" i], [class*="navbar" i]`;

  /**
   * What kind of page this is, for deciding what Apply may do. { type, reason }. One of:
   * application_form, partial_application_form, email_first_application, application_navigation,
   * authentication_required, registration_required, verification_required, captcha_required,
   * application_closed, application_submitted, unsupported_page, unknown.
   */
  function classifyPage(given) {
    // (2026-11-29) Boxes a caller read with scanForm alone are judged here as scanForAssist judges them,
    // so the site's search, newsletter, alert and sign-in boxes never decide what the page is.
    const fields = given ? given.map(judgedField) : scanForAssist();
    const shown = fields.filter((field) => !field.hidden && !field.disabled && !field.unrelated);
    // The application's own questions: no box of a sign-in or create-account form.
    const asked = shown.filter((field) => !field.account);
    const blockers = detectBlockers();
    const text = cleanText(document.body?.innerText || '').slice(0, 20000);
    const isEmail = (field) => field.kind === 'email' || /e-?mail/i.test(field.label);
    const actions = actionElements();
    // An account window open over the page (Workday's Sign In over its Create Account page, 2026-12-06): its
    // own boxes and words decide sign-in or sign-up, never the page's behind it (three passwords read as a sign-up).
    const inWindow = accountWindow();
    const passwords = allElements().filter((element) => element.tagName === 'INPUT' && element.type === 'password' && isShown(element)
      && (!inWindow || inWindow.contains(element)));
    const accountText = inWindow ? textOf(inWindow) : text;
    const accountActions = inWindow ? actions.filter((action) => inWindow.contains(action.element)) : actions;
    const codeBox = allElements().some((element) => element.tagName === 'INPUT' && isShown(element) && codeInput(element));
    // A start the page shows for the job: never in the header or menus, nor inside a sign-in form.
    const isStartAction = (action) => (action.type === 'start' || isStartText(action.text)) && !notStart(action.text);
    let starts = null;
    const mainStarts = () => (starts ??= actions.filter((action) => isStartAction(action) && !closestAcross(action.element, PAGE_FRAME) && !insideAccountForm(action.element)));
    // (Also over a sign-in's own boxes alone, iCIMS 2026-12-08: its hCaptcha challenge after "Next" over the email and
    // privacy tick, read as a 4-question form, so QTS filled the login page and called the tick "not taken".)
    if (blockers.includes('captcha') && (shown.length < 3
      || shown.every((field) => isEmail(field) || field.kind === 'password' || field.kind === 'checkbox'))) return { type: 'captcha_required', reason: 'A security check (CAPTCHA) is on the page.' };
    // A job system's form drawn in a big frame (Codat's Ashby frame, 2026-12-04) beside a small form of the page's
    // own (its newsletter: Email, Country, Industry): the frame is the application; opened, not the small form filled.
    const systemFrame = allElements().some((element) => element.tagName === 'IFRAME' && isShown(element) && FORM_FRAME.test(element.src || '')
      && element.getBoundingClientRect().width >= 300 && element.getBoundingClientRect().height >= 300);
    if (systemFrame && asked.length < 6 && !asked.some((field) => field.kind === 'file')) {
      return { type: 'application_navigation', reason: 'The application is in a job system\'s frame on the page.' };
    }
    if (codeBox && VERIFICATION_TEXT.test(text) && asked.filter((field) => !CODE_LABEL.test(String(field.label || ''))).length < 3) {
      return { type: 'verification_required', reason: 'The page asks for a code sent by email or text.' };
    }
    // (2026-11-29) A sign-in box elsewhere on the page does not make the page a sign-in: not beside the
    // application's own questions (3, or 2 with an email, upload, long text or phone), nor while the
    // sign-in sits in the header, a menu, a side box or a pop-up and the job's own Apply is outside it.
    const applicationShown = asked.length >= 3 || (asked.length >= 2 && asked.some((field) => isEmail(field) || ['file', 'textarea', 'tel'].includes(field.kind)));
    const loginAside = passwords.length > 0 && passwords.every((box) => closestAcross(box, LOGIN_ASIDE));
    const besideApplication = passwords.length > 0 && (applicationShown || (loginAside && mainStarts().length > 0));
    // A Workday account box says which it is by its own button (2026-12-07): its Sign In box also says "Don't have an
    // account yet? Create Account" and hides its real Sign In button (aria-hidden, under a click layer), so its words
    // read it as a sign-up: QTS "created" the account by opening the sign-up form, then signed in with none.
    const workdayAccount = besideApplication ? '' : workdayAccountKind(inWindow);
    if (workdayAccount === 'create') return { type: 'registration_required', reason: 'The page asks to create an account.' };
    if (workdayAccount === 'sign_in') return { type: 'authentication_required', reason: 'The page asks to sign in.' };
    if (!besideApplication && (passwords.length >= 2 || (passwords.length && REGISTRATION_TEXT.test(accountText) && !/\bsign ?in\b|\blog ?in\b/i.test(accountActions.map((action) => action.text).join(' '))))) {
      return { type: 'registration_required', reason: 'The page asks to create an account.' };
    }
    if (!besideApplication && passwords.length) return { type: 'authentication_required', reason: 'The page asks to sign in.' };
    // A sign-in that shows only its ways in, no boxes yet (2026-11-30, NVIDIA's Workday: a pop-up with "Sign in
    // with Google", "Sign in with LinkedIn" and "Sign in with email", the progress bar on "Create Account/Sign
    // In"): a sign-in page, whose email way the account steps open (never a social one). Was taken for an
    // empty first step of the form.
    if (!passwords.length && !applicationShown && asked.length < 2
      && (/\b(create account|sign ?in|log ?in)\b/i.test(stepNameNow()) || actions.some((action) => EMAIL_SIGN_IN.test(action.text)))) {
      return { type: 'authentication_required', reason: 'The page asks to sign in (its email way first).' };
    }
    // A sign-in by email alone, no password (2026-12-05, Talent Hawk: one "Email address" box and "Sign in and apply",
    // the code or link sent by email): a sign-in step, never "no application questions".
    // (Never a newsletter's box, Verda 2026-12-08: "Sign up to our newsletter" beside the header's "Log in" was taken for
    // an email sign-in on a closed job's page, and its header "Sign up" opened the product's console.)
    const emailOnly = deepQuery(document, 'input[type="email"], input[name*="email" i], input[id*="email" i], input[autocomplete="email"]').filter((box) => isShown(box) && !unrelatedBox(box));
    if (!passwords.length && !applicationShown && asked.length < 2 && emailOnly.length === 1
      && actions.some((action) => /^(sign ?in|log ?in|continue with e-?mail|sign ?in (and|to) apply|log ?in (and|to) apply)\b/i.test(String(action.text || '').trim()))) {
      return { type: 'authentication_required', reason: 'The page asks to sign in with the email (a code or link is sent).' };
    }
    // A sign-in page named by its heading or its address's query (ADP, 2026-12-01: "Sign In" over one "Email or
    // Mobile Number" box, "?selectedMenuKey=SignIn"): never a one-question application form.
    const mainHeading = cleanText(deepQuery(document, 'h1, [role="heading"][aria-level="1"]').find(isShown)?.textContent || '');
    const signInQuery = /[?&][^=&]*=(sign-?in|log-?in|login)(&|$)/i.test(location.search);
    if (!passwords.length && shown.length <= 1 && (/^(sign ?in|log ?in|login)\b/i.test(mainHeading) || signInQuery)
      && shown.every((field) => isEmail(field) || /\b(mobile|phone|user ?name|login)\b/i.test(String(field.label || '')))) {
      return { type: 'authentication_required', reason: 'The page asks to sign in.' };
    }
    // A sign-in address alone ("/careers/Register?jobId=1") decides only on a page with little else on it.
    const signInPath = /\/(auth\/)?(sign-?in|log-?in|register|sign-?up|create-account)(\/|$)/i.test(location.pathname);
    if (!passwords.length && signInPath && asked.length < 3 && !mainStarts().length) return { type: 'authentication_required', reason: 'The page asks to sign in.' };
    // (2026-11-29: SUBMITTED_SIGN, not "Thank you for your interest", which job pages say before anyone applies.)
    if (shown.length <= 1 && SUBMITTED_SIGN.test(text)) return { type: 'application_submitted', reason: 'The page confirms an application was sent.' };
    const closed = jobClosed();
    if (closed && shown.length < 2) return { type: 'application_closed', reason: `The page says "${closed}".` };
    if (asked.some(isEmail) && asked.length >= 3) return { type: 'application_form', reason: `${asked.length} questions, including an email.` };
    // Only an email (and maybe a name) with a Continue: the next page may be a sign-in or a code sent by email.
    // Not when the page already holds the application's later steps (hidden questions other than a
    // password or email a sign-in would reveal): that is step 1 of a multi-step form, which the
    // Manager moves on, not an account gate QTS continues by itself.
    // A hidden bot trap ("honeypot", Oracle's email page) is no later step. (2026-11-29: only the email's
    // own form's hidden questions; a hidden form elsewhere, a pop-up's, is no later step of an alert box.)
    const emailBoxes = shown.filter(isEmail).map((field) => findField(field.id)).filter(Boolean);
    const emailForms = new Set(emailBoxes.map(ownForm));
    const laterSteps = fields.filter((field) => field.hidden && !field.disabled && !field.unrelated
      && field.kind !== 'password' && !isEmail(field) && !/honey ?pot/i.test(String(field.label || ''))
      && (!emailBoxes.length || emailForms.has(ownForm(findField(field.id)))));
    // An email gate goes on with Continue / Next / Start; a page whose button is a real submit word
    // ("Submit application", "Send application") is a short application form, filled and reviewed.
    const realSubmit = (action) => action.type === 'submit' && /^(submit|send)\b|bewerbung|wyślij|envoyer|enviar/i.test(action.text);
    // (2026-11-29) The job's own Apply outside the email's form or block (beside a job-alert, newsletter or
    // "Already applied? Check your status" box): the job page, never an email gate.
    const startBesideEmail = () => mainStarts().some((action) => !emailBoxes.some((box) => sameBlock(box, action.element)));
    if (shown.some(isEmail) && shown.length <= 2 && laterSteps.length < 2
      && actions.some((action) => action.type === 'next' || action.type === 'start' || (action.type === 'submit' && !realSubmit(action)))
      && !actions.some(realSubmit) && !startBesideEmail()) {
      // A short guest first step (Email + CV, or Name + Email) is the application's first page, unless its
      // form speaks of signing in or a code: the account steps would refuse its CV or name box.
      const others = shown.filter((field) => !isEmail(field));
      const block = ownForm(emailBoxes[0]) || closestAcross(emailBoxes[0], '[role="dialog"], dialog, [aria-modal="true"]') || document.body;
      if (others.length && others.every((field) => field.kind === 'file' || NAME_OR_PHONE.test(String(field.label || '')))
        && !/\b(sign ?in|log ?in|account|verif\w*|code|password)\b/i.test(cleanText(block?.innerText || '').slice(0, 2000))) {
        return { type: 'partial_application_form', multiStep: true, reason: `${shown.length} questions on a short first step.` };
      }
      return { type: 'email_first_application', reason: 'The page asks only for an email before going on.' };
    }
    if (shown.some(isEmail) && laterSteps.length >= 2) {
      return { type: 'partial_application_form', multiStep: true, reason: `${shown.length} questions on the first step of a multi-step form.` };
    }
    // (2026-11-29) One or two loose boxes (none required; two only when neither asks what an application
    // asks) beside the job's own Apply outside their blocks: the job page itself, as a person sees it.
    const loose = asked.length > 0 && asked.length <= 2 && !asked.some((field) => field.required)
      && (asked.length === 1 || !asked.some((field) => strongBox(field, findField(field.id))));
    if (loose && mainStarts().some((action) => !asked.some((field) => { const box = findField(field.id); return box && sameBlock(box, action.element); }))) {
      return { type: 'application_navigation', reason: 'A button starts the application; the boxes beside it are not the application\'s.' };
    }
    if (asked.length >= 2) return { type: 'partial_application_form', reason: `${asked.length} questions, no email.` };
    // No questions: an "Apply" button (also a Submit word) can only start the application.
    if (!asked.length && actions.some(isStartAction)) {
      return { type: 'application_navigation', reason: 'A button starts the application.' };
    }
    if (!asked.length) return { type: 'unsupported_page', reason: 'No application questions were found.' };
    // One required question on the job's own apply page (Jobvite's "Location of Residence and Language", whose
    // answer shows the rest of the form, 2026-12-04): the form's start.
    if (asked[0].required && /\/(apply|application)(\/|$)/i.test(location.pathname)) {
      return { type: 'partial_application_form', reason: 'One required question on the apply page.' };
    }
    return { type: 'unknown', reason: 'One question and nothing that says what the page is.' };
  }

  /**
   * The form as structured data, version FORM_SCHEMA_VERSION: the page (address, type, title,
   * language, platform, step, revision), its sections, one record per question (what it asks, the
   * element, how it is answered and with what kind of value, its state, constraints, current value,
   * choices and how they were found, label confidence, lifecycle), the page's actions, and the
   * questions it could not name. revision grows whenever the questions or their choices change.
   */
  function formSchema(step = 1) {
    const fields = scanForm();
    const shown = fields.filter((field) => !field.hidden);
    const sections = formSections();
    const records = shown.map((field) => {
      const element = findField(field.id);
      const status = optionsStatus(field);
      const issue = element ? fieldIssue(field.id) : '';
      const value = valueOf(field, element);
      const confidence = labelConfidence(field);
      return {
        id: field.id,
        sectionId: element ? sectionOf(element, sections) : null,
        question: field.label,
        label: field.label,
        helpText: field.note || null,
        placeholder: field.placeholder || null,
        elementType: elementTypeOf(field, element),
        inputType: inputTypeOf(field),
        valueType: valueTypeOf(field, element),
        required: Boolean(field.required),
        locatorId: field.id,
        labelConfidence: confidence,
        constraints: {
          ...(field.maxLength ? { maxLength: field.maxLength } : {}),
          ...(Number.isFinite(field.min) ? { min: field.min } : {}),
          ...(Number.isFinite(field.max) ? { max: field.max } : {}),
          ...(field.unit ? { unit: field.unit } : {}),
          ...(field.accept ? { accept: field.accept } : {}),
          ...(element?.getAttribute?.('pattern') ? { pattern: element.getAttribute('pattern').slice(0, 120) } : {}),
          ...(DATE_FORMAT.test(cleanText(field.placeholder)) ? { format: field.placeholder } : {}),
        },
        multiple: Boolean(field.multiple || field.kind === 'checkbox-group'),
        options: optionDetails(field, element),
        optionsDiscovery: { method: discoveryMethodOf(field), status },
        currentValue: value || null,
        state: { visible: true, enabled: !field.disabled, readOnly: Boolean(field.readOnlyPicker || element?.readOnly) },
        ...(issue ? { validationError: issue } : {}),
        dependsOn: [],
        lifecycle: confidence === 'unresolved' ? 'unresolved'
          : status === 'pending_dependency' ? 'waiting_dependency'
            : CHOICE_FIELD_KINDS.includes(field.kind) && status !== 'unknown' ? 'options_ready' : 'discovered',
      };
    });
    // The revision grows when the questions or their choices change (kept on the page between calls).
    const signature = records.map((record) => `${record.id}|${record.question}|${record.options.map((option) => option.label).join(',')}`).join(';');
    const root = document.documentElement;
    if (root.dataset.qtsFormSignature !== signature) {
      root.dataset.qtsFormSignature = signature;
      root.dataset.qtsFormRevision = String(Number(root.dataset.qtsFormRevision || 0) + 1);
    }
    const page = classifyPage(scanForAssist());
    const required = records.filter((record) => record.required);
    return {
      schemaVersion: FORM_SCHEMA_VERSION,
      page: {
        url: location.href.split('#')[0].slice(0, 300),
        origin: location.origin,
        type: page.type,
        reason: page.reason,
        step,
        title: cleanText(document.title).slice(0, 160),
        language: (document.documentElement.lang || '').slice(0, 12) || null,
        platform: PLATFORMS.find(([, pattern]) => pattern.test(location.hostname))?.[0] || null,
        forms: document.querySelectorAll('form').length,
        revision: Number(root.dataset.qtsFormRevision),
      },
      sections: sections.map(({ id, title }) => ({ id, title })),
      fields: records,
      actions: formActions(),
      unresolvedFields: records.filter((record) => record.labelConfidence === 'unresolved').map((record) => record.id),
      discoveryStatus: required.some((record) => ['unknown', 'pending_dependency'].includes(record.optionsDiscovery.status)) ? 'partial' : 'complete_for_current_state',
    };
  }

  /**
   * Whether a form record is well formed, before anything downstream uses it: [] when it is, else
   * what is wrong.
   */
  function checkFormSchema(schema) {
    const problems = [];
    if (schema?.schemaVersion !== FORM_SCHEMA_VERSION) problems.push('schemaVersion');
    if (!schema?.page || typeof schema.page.type !== 'string') problems.push('page.type');
    if (!Array.isArray(schema?.fields)) return [...problems, 'fields'];
    const ids = new Set();
    schema.fields.forEach((record, index) => {
      if (!record.id || ids.has(record.id)) problems.push(`fields[${index}].id`);
      ids.add(record.id);
      for (const key of ['question', 'elementType', 'inputType', 'valueType', 'labelConfidence']) {
        if (typeof record[key] !== 'string') problems.push(`fields[${index}].${key}`);
      }
      if (typeof record.required !== 'boolean') problems.push(`fields[${index}].required`);
      if (!Array.isArray(record.options)) problems.push(`fields[${index}].options`);
      if (!['complete', 'partial', 'unknown', 'pending_dependency', 'not_applicable'].includes(record.optionsDiscovery?.status)) problems.push(`fields[${index}].optionsDiscovery.status`);
    });
    if (!Array.isArray(schema.actions)) problems.push('actions');
    return problems;
  }

  /**
   * The element holding a question's own words (its label), found the way labelFor reads them:
   * aria-labelledby, <label for>, a wrapping <label>, the fieldset's <legend>, then the nearest
   * worded heading before the box with no other field between. null when none is found.
   */
  function labelNodeFor(control) {
    const root = control.getRootNode();
    for (const id of (control.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)) {
      const node = root.getElementById?.(id);
      if (node && node !== control && hasWords(textOf(node))) return node;
    }
    if (control.id) {
      const node = root.querySelector?.(`label[for="${CSS.escape(control.id)}"]`);
      if (node && hasWords(textOf(node))) return node;
    }
    const wrapping = control.closest('label');
    if (wrapping && hasWords(textOf(wrapping))) return wrapping;
    const legend = control.closest('fieldset')?.querySelector('legend');
    if (legend && hasWords(textOf(legend)) && ownLegendText(control)) return legend;
    const before = (element, later) => Boolean(element.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING);
    for (let node = control.parentElement, depth = 0; node && depth < 5; node = node.parentElement, depth += 1) {
      const fieldsHere = [...node.querySelectorAll(FIELD_CONTROLS)].filter((other) => other !== control && other.type !== 'hidden' && isShown(other));
      const headings = [...node.querySelectorAll('label, legend, [class*="label" i], [class*="question" i], h3, h4')]
        .filter((element) => !element.contains(control) && before(element, control) && hasWords(textOf(element))
          && !element.querySelector(FIELD_CONTROLS)
          && !fieldsHere.some((other) => before(element, other) && before(other, control)));
      if (headings.length) return headings[headings.length - 1];
      if (fieldsHere.some((other) => before(other, control))) break;
    }
    return null;
  }

  // The question last pointed at from the panel, and how to put it back as it was.
  let pointed = null;
  function clearPointed() {
    if (!pointed) return;
    clearTimeout(pointed.timer);
    pointed.restore();
    pointed = null;
  }

  /**
   * Scrolls a question into view and marks only its words (its label) with a red background for a
   * few seconds, for "click a question" in the review panel. A box with no label of its own gets a
   * thin red line around the box itself instead.
   */
  function focusField(id) {
    const element = findField(id);
    if (!element) return false;
    clearPointed();
    element.scrollIntoView({ block: 'center', behavior: 'instant' });
    const label = labelNodeFor(element);
    const target = label || element;
    const keep = ['backgroundColor', 'borderRadius', 'boxDecorationBreak', 'outline', 'outlineOffset']
      .map((name) => [name, target.style[name]]);
    if (label) {
      label.style.backgroundColor = 'rgb(254 202 202)';
      label.style.borderRadius = '4px';
      label.style.boxDecorationBreak = 'clone';
    } else {
      element.style.outline = '2px solid #e11d48';
      element.style.outlineOffset = '1px';
    }
    pointed = {
      restore: () => { for (const [name, value] of keep) target.style[name] = value; },
      timer: setTimeout(clearPointed, 4000),
    };
    return true;
  }

  /** Outlines the questions the Manager must fill by hand (a rejected value, an empty answer, an upload). */
  function markProblemFields(ids) {
    for (const element of allElements()) {
      if (element.hasAttribute('data-qts-apply-problem')) {
        element.removeAttribute('data-qts-apply-problem');
        element.style.outline = '';
      }
    }
    for (const id of ids || []) {
      const element = findField(id);
      if (!element) continue;
      const box = element.closest('label, fieldset, [class*="field" i], [class*="question" i]') || element;
      box.setAttribute('data-qts-apply-problem', '');
      box.style.outline = '3px solid #e11d48';
      box.style.outlineOffset = '2px';
    }
  }

  /** Whether a click target is the form's Submit button (the Manager's own click, in review). */
  function isSubmitControl(target) {
    const control = target?.closest?.('button, input[type="submit"], input[type="button"], [role="button"], a');
    if (!control || control.closest('[data-qts-apply-review]')) return false;
    if (control.tagName === 'INPUT' && control.type === 'submit') return true;
    return SUBMIT_TEXT.test(startText(control));
  }

  /**
   * Clicks "Enter manually" next to a document field (Greenhouse's cover letter: Attach / Dropbox /
   * Google Drive / Enter manually), so a text box takes the letter instead. True when clicked.
   */
  function enterManually(id) {
    let container = findField(id);
    for (let depth = 0; container && depth < 5; depth += 1) {
      const button = [...container.querySelectorAll('button, a, [role="button"]')]
        .find((element) => isShown(element) && /^(enter|type|paste) (it )?manually$|^paste( text)?$/i.test(buttonText(element)));
      if (button) {
        button.click();
        return true;
      }
      container = container.parentElement;
    }
    return false;
  }
})(globalThis);
