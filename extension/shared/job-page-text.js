// Reads a job page as plain text for Get JD: the page's content whether shown or not (collapsed
// sections, "Read more", tabs), without the site's header, footer, navigation menus, or cookie and
// consent banners, and without HTML. A JobPosting description from the page's structured data is
// added when the page text does not already contain it.
(function initQtsJobPageText(global) {
  const MAX_LENGTH = 100_000;
  const SKIPPED_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'CANVAS', 'IFRAME', 'OBJECT', 'EMBED', 'IMG', 'PICTURE',
    'VIDEO', 'AUDIO', 'MAP', 'BUTTON', 'SELECT', 'OPTION', 'INPUT', 'TEXTAREA', 'DIALOG',
  ]);
  const BLOCK_TAGS = new Set([
    'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DETAILS', 'DIV', 'DL', 'DT', 'FIELDSET', 'FIGCAPTION',
    'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HR', 'LI', 'MAIN', 'OL', 'P',
    'PRE', 'SECTION', 'SUMMARY', 'TABLE', 'TBODY', 'TD', 'TFOOT', 'TH', 'THEAD', 'TR', 'UL',
  ]);
  const CHROME_ROLES = /^(?:banner|navigation|contentinfo|search|menu|menubar|alertdialog|listbox|option|combobox|tooltip)$/i;
  const CONSENT = /cookie|consent|gdpr|onetrust|didomi|usercentrics|truste|cookiebot|cc-(?:banner|window|revoke)|qc-cmp|osano|iubenda|cmplz|(?:^|\s)cky-/i;
  const COOKIE_NOTICE_START = /^(?:we|this (?:web)?site|our (?:web)?site|[\w.-]+ and our (?:selected )?partners) (?:uses?|may use) cookies\b/i;
  // Other postings listed beside this one, and list paging.
  const OTHER_JOBS = /(?:similar|related|recommended|other|more)[-_ ]?(?:jobs?|positions?|openings?|roles?|vacanc)|pagination/i;
  const OTHER_JOBS_HEADING = /^(?:similar|related|recommended|other|more|recent|latest|open)\b.{0,30}\b(?:jobs?|positions?|openings?|roles?|vacanc(?:y|ies)|opportunit(?:y|ies))\b|^(?:you may also like|people also viewed|jobs you might like)/i;
  // Screen-reader-only labels ("opens in a new tab", "page is loaded").
  const SCREEN_READER_ONLY = /(?:^|\s)(?:sr-only|visually-hidden|visuallyhidden|screen-reader-text|screenreader|a11y-hidden|assistive-text)(?:$|\s)/i;
  // A footer block, even inside the content, when it holds the copyright or the site's policies.
  const FOOTER_NAME = /footer/i;
  const SITE_FINE_PRINT = /©|copyright|all rights? reserved|privacy (?:policy|notice|statement)|terms (?:of|and) (?:use|service|conditions)/i;
  // Share buttons and social links, and application forms built without a <form>.
  const SHARE_NAMES = /(?:^|[\s_-])(?:share|sharing|social)(?:$|[\s_-])/i;
  const APPLICATION_FORM_NAMES = /application[-_]?form|apply[-_]?form/i;
  // Copyright lines, and lines of nothing but policy links, wherever they sit.
  const POLICY_LINK = '(?:privacy(?: policy| notice)?|cookie (?:policy|settings|preferences)|terms(?: of (?:use|service)| and conditions)?|imprint|impressum|legal(?: notice)?|accessibility|sitemap)';
  const FINE_PRINT_LINE = new RegExp(`^(?:copyright\\s*)?©|^copyright \\d{4}|all rights? reserved\\.?$|^${POLICY_LINK}(?:\\s*[•|·/,]?\\s*${POLICY_LINK})*$`, 'i');
  // A block of links with little else (footer columns, site maps, menus without markup). A job's own
  // skill tags can be links too, and rarely number 20.
  const LINK_FARM_MIN_LINKS = 20;
  const LINK_FARM_RATIO = 0.8;
  // Page data and styles left as text in hidden elements: JSON objects and CSS rules.
  const CODE_LINE = /^[{[]\s*["{[]|^@(?:keyframes|media|font-face|import|supports)\b|^[\w.#:\s>,*-]{1,80}\{[^}]*:[^}]*;/;
  // Site-wide bars named by class or id; "job-header" and similar stay, since they hold the job.
  const CHROME_NAMES = /(?:^|[\s_-])(?:site|global|page|top|main)[-_]?(?:header|footer|nav|navbar|navigation|menu)(?:$|[\s_-])|(?:^|\s)(?:header|footer|navbar|nav-bar|topbar|top-bar|masthead|mega-?menu|skip-?link|breadcrumbs?)(?:$|\s)/i;

  const inContent = (element) => Boolean(element.parentElement?.closest('main, article, [role="main"]'));
  const names = (element) => [
    element.id, typeof element.className === 'string' ? element.className : '', element.getAttribute('aria-label'),
    element.getAttribute('data-automation-id'), element.getAttribute('data-testid'),
  ].filter(Boolean).join(' ');
  const textLength = (element) => (element.textContent || '').length;
  const HEADINGS = 'h1, h2, h3, h4, h5, h6, [role="heading"]';
  const headingLevel = (element) => (/^H[1-6]$/.test(element.tagName) ? Number(element.tagName[1])
    : element.getAttribute?.('role') === 'heading' ? Number(element.getAttribute('aria-level')) || 2 : 0);
  const isOtherJobsHeading = (element) => OTHER_JOBS_HEADING.test((element.textContent || '').trim().slice(0, 80));
  // A block titled "Similar jobs" (or the like) whose only h1, if any, is that title.
  function isOtherJobsBlock(element) {
    const headings = element.querySelectorAll(HEADINGS);
    if (!headings.length || !isOtherJobsHeading(headings[0])) return false;
    return ![...element.querySelectorAll('h1')].some((h1) => h1 !== headings[0]);
  }

  function isLinkFarm(element) {
    const links = element.getElementsByTagName('a');
    if (links.length < LINK_FARM_MIN_LINKS) return false;
    const total = (element.textContent || '').replace(/\s+/g, '').length;
    if (!total) return false;
    let linked = 0;
    for (const link of links) linked += (link.textContent || '').replace(/\s+/g, '').length;
    return linked / total >= LINK_FARM_RATIO;
  }

  // Header, footer, navigation, cookie or consent banners, other postings, and application forms:
  // never part of the job text. Lenient mode keeps all but the first four, for pages these rules
  // would leave nearly empty.
  function isPageChrome(element, lenient) {
    const tag = element.tagName;
    const role = element.getAttribute('role') || '';
    if (tag === 'NAV' || CHROME_ROLES.test(role)) return true;
    const label = names(element);
    if (CONSENT.test(label) && textLength(element) < 8000) return true;
    // A cookie notice in a dialog or notice bar that its class or id does not name.
    if ((role === 'dialog' || element.getAttribute('aria-modal') === 'true' || /modal|popup|banner|notice/i.test(label))
      && textLength(element) < 8000 && /\bcookies?\b/i.test(element.textContent || '')) return true;
    // A cookie notice with no names at all, known by how it starts.
    if (textLength(element) < 2000 && COOKIE_NOTICE_START.test((element.textContent || '').trim())) return true;
    // A header or footer inside the content belongs to it (an article's header holds the job title).
    if ((tag === 'HEADER' || tag === 'FOOTER') && !inContent(element) && !element.querySelector('h1')) return true;
    if (CHROME_NAMES.test(label) && !inContent(element) && !element.querySelector('h1')) return true;
    const idAndClass = `${element.id || ''} ${typeof element.className === 'string' ? element.className : ''}`;
    if ((tag === 'FOOTER' || FOOTER_NAME.test(idAndClass)) && textLength(element) < 5000 && !element.querySelector('h1')
      && SITE_FINE_PRINT.test(element.textContent || '')) return true;
    if (SHARE_NAMES.test(label) && textLength(element) < 600) return true;
    if (tag === 'A' && /^#/.test(element.getAttribute('href') || '') && /^skip to\b/i.test((element.textContent || '').trim())) return true;
    if (SCREEN_READER_ONLY.test(label) && textLength(element) < 200) return true;
    if ((role === 'alert' || role === 'status') && textLength(element) < 200) return true;
    if (lenient) return false;
    if (isOtherJobsBlock(element)) return true;
    if (element.querySelector('h1')) return false;
    if (OTHER_JOBS.test(label) || APPLICATION_FORM_NAMES.test(label)) return true;
    if (isLinkFarm(element)) return true;
    // The application form; a form around the whole page holds the job's h1 and stays.
    return tag === 'FORM' && element.querySelectorAll('input:not([type="hidden"]), select, textarea').length >= 2;
  }

  function collectText(root, lenient = false, preserve = false, visible = false) {
    const parts = [];
    const newline = () => parts.push('\n');
    const visit = (node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const text = node.nodeValue.replace(/\s+/g, ' ');
        if (text.trim()) parts.push(text);
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
      if (node.nodeType === Node.ELEMENT_NODE) {
        // (2026-12-24) Visible only: what is hidden (a closed dialog, a collapsed copy) is not read,
        // and a company shown as its logo is read as its name.
        if (visible && !isShown(node)) return;
        if (visible && LOGO_TAGS.has(node.tagName)) {
          const name = logoName(node);
          if (name) { newline(); parts.push(name); newline(); }
          return;
        }
        if (SKIPPED_TAGS.has(node.tagName) || isPageChrome(node, lenient)) return;
        if (node.tagName === 'BR') return newline();
      }
      const block = node.nodeType === Node.ELEMENT_NODE && BLOCK_TAGS.has(node.tagName);
      if (block) newline();
      if (node.tagName === 'LI') parts.push('• ');
      if (node.shadowRoot) visit(node.shadowRoot);
      // A "Related jobs" heading drops itself and what follows it, up to the next heading at its
      // level or above.
      let skipBelow = 0;
      for (const child of node.childNodes) {
        const level = child.nodeType === Node.ELEMENT_NODE ? headingLevel(child) : 0;
        if (level && skipBelow && level <= skipBelow) skipBelow = 0;
        if (!lenient && level && !skipBelow && isOtherJobsHeading(child)) skipBelow = level;
        if (!skipBelow) visit(child);
      }
      if (block) newline();
    };
    visit(root);
    // One line per block; a line repeated in hidden copies of the same content (mobile and desktop
    // versions, for example) is kept once.
    const seen = new Set();
    const lines = [];
    for (const raw of parts.join('').split('\n')) {
      const line = raw.replace(/\s+/g, ' ').trim();
      if (!line || line === '•' || (!preserve && (FINE_PRINT_LINE.test(line) || CODE_LINE.test(line)))) {
        if (lines.length && lines[lines.length - 1] !== '') lines.push('');
        continue;
      }
      const key = line.toLowerCase();
      if (!preserve && line.length >= 30 && seen.has(key)) continue;
      seen.add(key);
      lines.push(line);
    }
    return lines.join('\n').trim();
  }

  function htmlToText(html, preserve = false) {
    // Inert parsing: page-supplied markup cannot load resources or run handlers.
    const parser = new DOMParser();
    const decoded = parser.parseFromString(`<textarea>${String(html)}</textarea>`, 'text/html').querySelector('textarea')?.value || String(html);
    return collectText(parser.parseFromString(decoded, 'text/html').body, false, preserve);
  }

  function jobPostings(doc) {
    const found = [];
    const add = (value) => {
      if (Array.isArray(value)) return value.forEach(add);
      if (!value || typeof value !== 'object') return;
      if ([].concat(value['@type'] || []).some((type) => /JobPosting$/i.test(String(type)))) found.push(value);
      if (value['@graph']) add(value['@graph']);
    };
    for (const script of doc.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        add(JSON.parse(script.textContent || ''));
      } catch {
        // Not valid JSON; skip it.
      }
    }
    return found;
  }

  function postingText(posting) {
    const place = (location) => {
      const address = location?.address || location;
      return typeof address === 'string'
        ? address
        : [address?.addressLocality, address?.addressRegion, address?.addressCountry?.name || address?.addressCountry]
          .filter((part) => typeof part === 'string' && part.trim()).join(', ');
    };
    const salary = posting.baseSalary?.value
      ? [posting.baseSalary.value.minValue, posting.baseSalary.value.maxValue].filter(Boolean).join(' – ')
        + ` ${posting.baseSalary.currency || ''} ${posting.baseSalary.value.unitText || ''}`.trimEnd()
      : '';
    return [
      posting.title && `Job title: ${posting.title}`,
      posting.hiringOrganization?.name && `Company: ${posting.hiringOrganization.name}`,
      [].concat(posting.jobLocation || []).map(place).filter(Boolean).join(' | ') && `Location: ${[].concat(posting.jobLocation || []).map(place).filter(Boolean).join(' | ')}`,
      posting.jobLocationType && `Workplace: ${posting.jobLocationType}`,
      posting.employmentType && `Employment type: ${[].concat(posting.employmentType).join(', ')}`,
      salary && `Salary: ${salary}`,
      posting.description && `Description:\n${htmlToText(posting.description)}`,
    ].filter(Boolean).join('\n');
  }

  function readJobPageText(doc = document) {
    // The page's main region when it has the content; the site's bars sit outside it.
    const main = [...doc.querySelectorAll('main, [role="main"], #mainContent, #main-content, #main')]
      .find((element) => (element.textContent || '').trim().length >= 500);
    const root = main || doc.body;
    if (!root) return '';
    let text = collectText(root);
    if (text.length < 300) text = collectText(doc.body, true);
    const compact = (value) => value.toLowerCase().replace(/[^a-z0-9]+/g, '');
    const pageCompact = compact(text);
    for (const posting of jobPostings(doc)) {
      const description = posting.description ? htmlToText(posting.description) : '';
      // Added only when the page text lacks it, so the description is not sent twice.
      if (description && pageCompact.includes(compact(description).slice(0, 300))) continue;
      text += `\n\nJob posting details from the page's structured data:\n${postingText(posting)}`;
    }
    return text.slice(0, MAX_LENGTH);
  }

  // Reads another page of the same site (an apply form's description page) without opening it.
  // The fetched markup is parsed inertly, so its scripts do not run; pages that build the job with
  // scripts come back short, and the caller keeps the current page's text then.
  function readOriginalJobDescription(doc = document) {
    // (2026-12-09) The first of these that holds text: an empty <main> or <article> (a site's shell,
    // with the job drawn beside it) is passed over instead of giving an empty JD.
    const root = ['.jobs-description__content', '.jobsearch-jobDescriptionText', '#jobDescriptionText', '[data-testid="job-description"]', '[itemprop="description"]', 'main', '[role="main"]', 'article']
      .flatMap((selector) => [...doc.querySelectorAll(selector)])
      .find((element) => (element.textContent || '').replace(/\s+/g, ' ').trim().length >= 200) || doc.body;
    let text = root ? collectText(root, false, true) : '';
    // Nothing left after the page's bars were taken out: read the whole page leniently.
    if (!text.trim() && root !== doc.body && doc.body) text = collectText(doc.body, true, true);
    const title = String(doc.querySelector('h1')?.textContent || '').trim().toLowerCase();
    const postings = jobPostings(doc);
    const posting = postings.find((item) => String(item.title || '').trim().toLowerCase() === title)
      || (postings.length === 1 ? postings[0] : null);
    if (posting?.description) {
      const structured = htmlToText(posting.description, true);
      if (structured.length > text.length) text = structured;
    }
    const descriptionContainer = root?.matches?.('.jobs-description__content, .jobsearch-jobDescriptionText, #jobDescriptionText, [data-testid="job-description"], [itemprop="description"]');
    const prose = text.split('\n').filter((line) => line.trim() && line.trim().toLowerCase() !== title
      && !/^(apply( now)?|remote|full.time|part.time|loading[.…]*)$/i.test(line.trim()));
    if (!descriptionContainer && !posting?.description && !root?.querySelector('p, li') && prose.length === 0) {
      throw new Error('The job description has not loaded. Refresh the job description page and retry; nothing was saved.');
    }
    if (!text.trim()) throw new Error('The original job description could not be extracted. Refresh the job page and retry.');
    if (text.length > MAX_LENGTH) throw new Error('The original job description exceeds the 100,000-character limit. Nothing was truncated or saved.');
    return text;
  }

  // ---- (2026-12-24, the Manager) The visible job: what a person sees of the job, as plain text ----
  // The job's own part of the page (its heading, company, location and the whole description, with
  // "Show more" opened), never hidden text or the page's code; a company shown as a logo counts by its
  // name. With it: the page's candidate titles and company names, for the built-in check (verifyJob).
  const LOGO_TAGS = new Set(['IMG', 'SVG', 'PICTURE']);
  const LOGO_MARK = /logo|brand/i;
  const NOT_A_LOGO_NAME = /^(?:home|homepage|back|menu|icon|image|img|photo|picture|avatar|profile|banner|header|footer|close|search|logo|careers?|jobs?|job board|apply|share|linkedin|facebook|twitter|x|instagram|youtube|tiktok|glassdoor|call|call us|phone|telephone|e-?mail|mail|contact(?: us)?|chat|whatsapp|telegram|location|map|language|flag|cart|login|log in|sign in|user)$/i;
  // Words of a logo file's name, not of the company ("Spryker Logo weiß png-2", "Spektrum - colour-1").
  const LOGO_FILE_WORDS = /(?<![\p{L}\p{N}])(?:colou?r(?:ed)?|white|black|weiß|weiss|schwarz|dark|light|negative|positive|inverse|inverted|mono(?:chrome)?|rgb|cmyk|transparent|horizontal|vertical|retina|small|large|png|jpe?g|svg|webp|gif|v\d+|\d+x)(?![\p{L}\p{N}])/giu;
  // Names that are a careers site's label, not the employer ("Akamai Career Site" → "Akamai"; "Jobs" → none).
  const COMPANY_SITE_WORDS = /\s*[-–|:]?\s*\b(?:careers?|jobs?|job board|vacancies)(?:\s+(?:site|page|portal|center|centre|hub))?\s*(?:\([^)]*\))?$/i;
  const NOT_A_COMPANY_NAME = /^(?:careers?|jobs?|home|apply|spark ?hire(?: recruit)?(?: jobs)?|greenhouse|lever|ashby|workable|smartrecruiters|workday|teamtailor|personio|recruitee|dover|comeet|join|bamboohr|breezy(?: hr)?|jazzhr|pinpoint|manatal|peopleforce)$/i;
  const SHOW_MORE = /^\+?\s*(?:show|read|see|view)\s+(?:more|full|all|the full|entire)(?:\s+(?:details?|description|text|info(?:rmation)?|job description))?\s*[+…›>▾▼⌄]?$|^(?:…|\.\.\.)?\s*more$|^expand(?: all)?$/i;
  const NOT_SHOW_MORE = /\b(?:jobs?|positions?|openings?|roles?|vacanc\w*|careers?|results?|locations?|offices?|reviews?)\b/i;
  const COMPANY_SELECTORS = '[data-testid="company-name"], [data-company-name], .company-name, [itemprop="hiringOrganization"] [itemprop="name"], [data-automation-id="company"], [data-ui="company-name"]';
  const GENERIC_HEADING = /^(?:apply(?: now)?|job details?|job description|overview|we(?:'|’)re hiring!?|join (?:us|our team)!?|careers?|open positions?|about (?:us|the role|the job|the company)|background to our organi[sz]ation)$/i;

  /** Shown on screen: not display:none, visibility:hidden or fully transparent (a display:contents box counts as shown). */
  function isShown(element) {
    if (typeof element.checkVisibility !== 'function') return true;
    if (element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return true;
    const view = element.ownerDocument?.defaultView;
    return Boolean(view && view.getComputedStyle(element).display === 'contents');
  }

  const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim();
  const shownText = (element) => clean(element?.innerText ?? element?.textContent);
  const loose = (value) => clean(value).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

  /** A logo's company name ("Acme logo" → "Acme"); '' when the image is not a logo or names nothing. */
  function logoName(element) {
    const link = element.closest('a');
    const raw = clean(element.getAttribute('alt') || element.getAttribute('aria-label') || element.getAttribute('title')
      || element.querySelector?.('title')?.textContent || link?.getAttribute('aria-label') || link?.getAttribute('title') || '');
    if (!raw) return '';
    const marks = [raw, element.getAttribute('class'), element.id, element.getAttribute('src'), link?.getAttribute('class'), element.parentElement?.getAttribute('class')].join(' ');
    if (!LOGO_MARK.test(marks) && !element.closest('header, [role="banner"]')) return '';
    const name = raw.replace(/[_]+/g, ' ').replace(/\b(?:company|corporate|brand|main|site|header|footer|primary|secondary|white|dark|light|colou?r|full|small)?\s*logo(?:type|s)?\b/gi, ' ').replace(LOGO_FILE_WORDS, ' ').replace(/[-_\s]+\d+$/, '')
      .replace(/^\s*(?:of|for)\b|\b(?:of|for|image|icon)\s*$/gi, ' ').replace(/[_|:]+/g, ' ').replace(/\s+-\s*$|^\s*-\s+/g, ' ').replace(/\s+/g, ' ').trim();
    if (name.length < 2 || name.length > 60 || NOT_A_LOGO_NAME.test(name) || /^(?:back|go|return) to\b|^https?:/i.test(name)) return '';
    return name;
  }

  /** The site's own logos (its header, the top of the page): the company a careers site belongs to. */
  function siteLogos(doc) {
    const names = [];
    for (const element of doc.querySelectorAll('header img, [role="banner"] img, header svg, [role="banner"] svg, img[class*="logo" i], img[alt*="logo" i], img[id*="logo" i], a[class*="logo" i] img, a[class*="logo" i] svg, [class*="logo" i] > img, [class*="logo" i] > svg')) {
      if (names.length >= 3) break;
      if (!isShown(element)) continue;
      const box = element.getBoundingClientRect();
      if (box.top > 600 || box.width < 8) continue;
      const name = logoName(element);
      if (name && !names.some((n) => loose(n) === loose(name))) names.push(name);
    }
    return names;
  }

  /** Opens the job's "Show more" / "Read more" and its closed sections; how many were opened. */
  function openShowMore(scope) {
    let opened = 0;
    for (const details of scope.querySelectorAll('details:not([open])')) {
      if (opened >= 12) break;
      if (isShown(details) && !details.closest('nav, footer, form')) { details.open = true; opened += 1; }
    }
    for (const element of scope.querySelectorAll('button, [role="button"], a:not([href]), a[href="#"], a[href^="javascript:"]')) {
      if (opened >= 12) break;
      if (element.disabled || element.getAttribute('aria-expanded') === 'true' || element.closest('form, nav, footer, [role="navigation"]')) continue;
      const text = clean(element.innerText || element.getAttribute('aria-label') || '');
      if (!text || text.length > 40 || !SHOW_MORE.test(text) || NOT_SHOW_MORE.test(text) || !isShown(element)) continue;
      try { element.click(); opened += 1; } catch { /* a button that will not open: read what shows */ }
    }
    return opened;
  }

  /** The job's title heading as shown: the one the page's job data names, else the first shown h1 that is not a slogan. */
  function titleHeading(doc, postings) {
    const shown = [...doc.querySelectorAll('h1, [role="heading"][aria-level="1"]')].filter((h) => isShown(h) && shownText(h).length >= 3);
    const named = postings.map((p) => loose(p.title)).filter(Boolean);
    return shown.find((h) => named.includes(loose(shownText(h)))) || shown.find((h) => !GENERIC_HEADING.test(shownText(h))) || null;
  }

  /** The company a page names in its own words: "About Acme", "© 2025 Acme Inc." */
  function namedCompanies(doc) {
    const found = [];
    for (const heading of doc.querySelectorAll('h2, h3, h4, strong, b')) {
      if (found.length >= 2) break;
      const m = /^about\s+(?!us\b|the\b|this\b|you\b|our\b|your\b|me\b|it\b|role\b|job\b|position\b|team\b|company\b)(.{2,60}?)[\s:!.?]*$/i.exec(clean(heading.textContent));
      if (m && isShown(heading)) found.push(m[1]);
    }
    const fine = clean([...doc.querySelectorAll('footer, [role="contentinfo"]')].map((f) => f.innerText || '').join(' ')).slice(-3000);
    const copyright = /©\s*(?:(?:19|20)\d{2}(?:\s*[-–]\s*(?:19|20)\d{2})?[.,]?\s*)?(?!(?:19|20)\d{2})(\p{L}[^©|,.\n]{1,60}?)(?=\.?\s*(?:all rights|\||,|$|\.\s))/u.exec(fine);
    if (copyright && !/^all rights\b/i.test(copyright[1])) found.push(copyright[1].trim());
    return found;
  }

  async function readVisibleJob(doc = document) {
    const postings = jobPostings(doc);
    const mainOf = () => [...doc.querySelectorAll('main, [role="main"], #mainContent, #main-content, #main')]
      .find((element) => isShown(element) && clean(element.innerText || '').length >= 300) || doc.body;
    if (!doc.body) return null;
    if (openShowMore(mainOf()) > 0) await new Promise((resolve) => setTimeout(resolve, 450));
    const heading = titleHeading(doc, postings);
    let root = mainOf();
    // The job's heading outside the page's main region (a header bar holds the title): the whole page.
    if (heading && root !== doc.body && !root.contains(heading)) root = doc.body;
    // Kept as written (repeated lines too): hidden copies of the same content are not read at all.
    let text = collectText(root, false, true, true);
    if (text.length < 300 && root !== doc.body) text = collectText(doc.body, false, true, true);
    if (text.length < 300) text = collectText(doc.body, true, true, true);
    // The site's logo names first, when the job's text does not already start with them.
    const logos = siteLogos(doc);
    const lead = logos.filter((name) => !loose(text.slice(0, 2000)).includes(loose(name)));
    if (lead.length) text = `${lead.join('\n')}\n${text}`;
    const headingText = shownText(heading);
    const posting = postings.find((p) => loose(p.title) && loose(p.title) === loose(headingText)) || (postings.length === 1 ? postings[0] : null);
    const meta = (name) => clean(doc.querySelector(`meta[property="${name}"],meta[name="${name}"]`)?.content);
    const companyElement = [...doc.querySelectorAll(COMPANY_SELECTORS)].find((element) => isShown(element) && shownText(element).length >= 2);
    const place = (location) => {
      const address = location?.address || location;
      return typeof address === 'string' ? address : [address?.addressLocality, address?.addressRegion, address?.addressCountry?.name || address?.addressCountry].filter((part) => typeof part === 'string' && part.trim()).join(', ');
    };
    const unique = (values) => [...new Set(values.map(clean).filter((value) => value && value.length <= 200))];
    const companyName = (value) => { const name = clean(value).replace(COMPANY_SITE_WORDS, '').trim(); return /\p{L}{2}/u.test(name) && !NOT_A_COMPANY_NAME.test(name) ? name : ''; };
    const shownHeadings = [...doc.querySelectorAll('h1, h2')].filter(isShown).slice(0, 6).map(shownText);
    return {
      // Never cut: a job over the limit is refused by its reader ("exceeds the 100,000-character limit"), not trimmed.
      text,
      title: headingText || clean(posting?.title),
      titleStructured: Boolean(posting && loose(posting.title) === loose(headingText)),
      company: companyName(posting?.hiringOrganization?.name || shownText(companyElement)),
      location: posting ? [].concat(posting.jobLocation || []).map(place).filter(Boolean).join(' | ') : '',
      titles: unique([posting?.title, headingText, ...shownHeadings, meta('og:title'), doc.title]),
      companies: unique([posting?.hiringOrganization?.name, shownText(companyElement), ...logos, meta('og:site_name'), meta('application-name'), ...namedCompanies(doc)].map(companyName)),
      logos,
    };
  }

  async function readJobPageTextFrom(url, original = false) {
    const response = await fetch(url, { credentials: 'same-origin', redirect: 'follow' });
    if (!response.ok) return '';
    const html = await response.text();
    const doc = new DOMParser().parseFromString(html, 'text/html');
    return original ? readOriginalJobDescription(doc) : readJobPageText(doc);
  }

  global.__qtsReadJobPageText = () => readJobPageText();
  global.__qtsReadOriginalJobDescription = () => readOriginalJobDescription();
  global.__qtsReadJobPageTextFrom = readJobPageTextFrom;
  global.__qtsReadVisibleJob = () => readVisibleJob();
})(typeof globalThis !== 'undefined' ? globalThis : self);
