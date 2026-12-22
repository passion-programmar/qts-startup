// Bulk add (2026-12-22): reads a job link without opening a tab. Public job-board data first (Ashby,
// Greenhouse, Lever, Workable, SmartRecruiters, Recruitee, BambooHR, Oracle, Dover, Comeet), else the page's JobPosting data, else the
// page's text when it reads like a job description. Sites that need a real browser page or a login
// (LinkedIn, Djinni, Workday, …) come back as "needs_tab". Tried read-only on 1,287 links (2026-12-21).
// Loaded by the service worker (fetch is the extension's own, with its host permission) and its tests.
(function initBulkJobReader(root) {
  const MAX_LINKS = 50;
  const MAX_DESCRIPTION = 100_000;
  const NEEDS_TAB_HOSTS = /(^|\.)(linkedin\.com|djinni\.co|myworkdayjobs\.com|indeed\.com|glassdoor\.com|wellfound\.com|angel\.co)$/i;
  const TRACKING_PARAMS = /^(utm_\w+|gh_src|source|src|ref|referrer|lever-source|lever-origin|trk|trackingid|refid|mc_\w+|fbclid|gclid)$/i;
  const CLOSED_WORDS = /no longer (available|accepting|open)|position (has been|is) (filled|closed)|job (is )?(not found|expired|closed)|this job (posting )?(has )?(expired|closed)|page (you are looking for )?(could not be|cannot be|was not) found|job you are looking for/i;

  const decode = (s) => String(s || '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
  const htmlToText = (html) => decode(String(html || '')
    .replace(/<(script|style|noscript|svg|head|nav|footer)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|li|div|h[1-6]|tr|ul|ol|section)>/gi, '\n')
    .replace(/<[^>]+>/g, ' '))
    .replace(/[ \t\r\f\v]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
  // Some APIs return HTML that is itself entity-escaped (&lt;p&gt;): decode first, then strip tags.
  const richToText = (s) => htmlToText(/&lt;\w/.test(String(s || '')) ? decode(s) : s);
  const pageTitle = (html) => decode((String(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '').replace(/\s+/g, ' ').trim();
  const metaContent = (html, name) => decode((String(html).match(new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]*content=["']([^"']+)`, 'i'))
    || String(html).match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name)=["']${name}["']`, 'i')) || [])[1] || '').replace(/\s+/g, ' ').trim();
  // The page's first few h1/h2 headings, in page order.
  const headingsOf = (html) => [...String(html).matchAll(/<h[12][^>]*>([\s\S]*?)<\/h[12]>/gi)].slice(0, 8)
    .map((m) => htmlToText(m[1]).replace(/\s+/g, ' ').trim()).filter(Boolean);
  // A careers site's own title is not the job's: "Careers Homepage | Cribl", "ELEKS Vacancies: Lviv…".
  // A heading that ends in "Jobs"/"Careers" names a list of jobs ("Intern and New Graduate Jobs").
  const SITE_TITLE = /(^|\b)(careers? (home ?page|page|site)|vacancies|job detail|open (positions|roles)|jobs at|explore .* careers|join (our|the) team)\b|\b(jobs|careers|openings|opportunities)\s*$/i;
  // "Senior DevOps Engineer | Archer", "Data Engineer - Acme Careers": the job title is the first part.
  // Also drops an application form's prefix ("Formularz aplikacyjny - …") and "… job in Dubai - Acme".
  const cleanTitle = (t) => String(t || '').replace(/^(job opportunity:|(formularz aplikacyjny|application form|apply( now)?( for)?)\s*[-–:|])\s*/i, '').replace(/\s+job in\s+.+$/i, '').split(/\s+[|–—]\s+|\s+-\s+(?=[^-]*\b(careers?|jobs?|hiring)\b)/i)[0].replace(/\s+at\s+[^,]+$/i, '').trim();
  // Careers websites a company's jobs live on: the company is the first part of the address.
  const ATS_HOSTS = /(^|\.)(teamtailor\.com|peopleforce\.io|personio\.(de|com)|breezy\.hr|talentlyft\.com|recruitee\.com|zohorecruit\.(com|eu|in)|bamboohr\.com|workable\.com|freshteam\.com|homerun\.co|jobs\.personio\.de|careers\.hibob\.com|pinpointhq\.com|applytojob\.com|jazzhr\.com|factorialhr\.com|join\.com)$/i;
  // (2026-12-22, from the bid links) Careers sites whose company is in the address's path, or nowhere.
  const PATH_COMPANY_HOSTS = /(^|\.)(careers-page\.com|careerpage\.co)$/i;
  const NO_COMPANY_HOSTS = /(^|\.)(erecruiter\.pl|dev\.bg)$/i;
  // Job sites whose address holds the company after a fixed part: jobs.gem.com/<company>, cord.com/u/<company>.
  const PATH_AFTER = [[/(^|\.)jobs\.gem\.com$/i, 0], [/(^|\.)cord\.(com|co)$/i, 1]];
  // Sites where a company's jobs live under its own name in the address (acme.wd5.myworkdayjobs.com):
  // a company name the address does not confirm (a local legal entity, a recruiter) is marked to check.
  const TENANT_HOSTS = /(^|\.)(myworkdayjobs\.com|myworkdaysite\.com|icims\.com|bamboohr\.com|teamtailor\.com|personio\.(de|com)|recruitee\.com|careers\.hibob\.com|breezy\.hr)$/i;
  // Careers sites' own brand names, which they publish as the page's "site name": never the company.
  const ATS_NAMES = /^(manatal|loxo|careerpage|careers ?page|e-?recruiter|teamtailor|peopleforce|personio|breezy( hr)?|recruitee|workable|bamboo ?hr|talentlyft|zoho ?recruit|jazzhr|pinpoint|homerun|join|freshteam|hibob|gem|cord|dev\.?bg|viterbit|careers?|jobs|career ?site|home)$/i;
  const companyFromHost = (host, pathParts = []) => {
    const labels = host.replace(/^www\./, '').split('.');
    if (NO_COMPANY_HOSTS.test(host)) return '';
    for (const [rule, at] of PATH_AFTER) if (rule.test(host)) return companyFromSlug(pathParts[at]);
    if (PATH_COMPANY_HOSTS.test(host)) return companyFromSlug(labels.length > 2 ? labels[0] : pathParts[0]);
    if ((ATS_HOSTS.test(host) || /(^|\.)loxo\.co$/i.test(host)) && labels.length > 2) return companyFromSlug(labels[0]);
    return companyFromSlug(labels.length > 2 && /^(careers?|jobs|apply|hire|work)$/i.test(labels[0]) ? labels[1] : labels[labels.length - 2]);
  };
  // A board's address name as a company name: "acme-labs-2" → "Acme Labs".
  const companyFromSlug = (slug) => decodeURIComponent(String(slug || '')).replace(/[-_.]+\d*$/, '').replace(/[-_.]+/g, ' ').trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());

  // (2026-12-22) A title or company read from a plain page is checked, not just taken: a careers
  // site's slogan heading ("It's good to be here") was saved as a job title. Every candidate (share
  // title, tab name, headings, "Position:" line) is scored: it should name a role and be in the job text.
  const ROLE_WORDS = /\b(engineer(ing)?|developer|programmer|architect|scientist|analyst|manager|lead|head of|director|specialist|consultant|administrator|admin|designer|devops|devsecops|mlops|sre|qa|sdet|tester|intern(ship)?|officer|technician|expert|owner|coordinator|researcher|associate|recruiter|writer|strategist|executive|vp|cto|principal|trainee|apprentice|advocate|evangelist|operator|support|entwickler(in)?|ingenieur(in)?|desarrollador(a)?|programista|in[żz]ynier|d[ée]veloppeur(se)?|ing[ée]nieur|sviluppatore|ontwikkelaar)s?\b/i;
  const LABELED_TITLE = /^(position|job title|role|title|vacancy|stanowisko|poste)\s*[:–—-]\s*(.{3,140})$/i;
  const looseText = (s) => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/[^\p{L}\p{N}+#]+/gu, ' ').trim();
  // "Data Engineer – Platform - Acme Careers" → also "Data Engineer – Platform" (an en dash can be part of the title).
  const titleVariants = (t, company) => {
    const raw = String(t || '').replace(/\s+/g, ' ').trim();
    if (!raw) return [];
    const noSite = raw.replace(/\s+[-|–—:]\s+[^-|–—]*\b(careers?|jobs?|hiring|vacanc\w*|karriere|praca)\b[^-|–—]*$/i, '').trim();
    const noCompany = company ? noSite.replace(new RegExp(`\\s+([-|–—:@]|at)\\s+${String(company).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}.*$`, 'i'), '').trim() : noSite;
    return [...new Set([noCompany, noSite, cleanTitle(raw), raw].filter(Boolean))];
  };
  /** The best job title among the candidates, and whether QTS is sure of it. */
  function pickTitle(candidates, text, company = '') {
    const lines = String(text || '').split('\n').slice(0, 600);
    const lineSet = new Set(lines.map(looseText));
    const whole = ` ${looseText(text)} `;
    const labeled = lines.slice(0, 80).map((l) => (l.trim().match(LABELED_TITLE) || [])[2]).filter(Boolean)
      .map((value) => ({ value, structured: false }));
    let best = null;
    [...candidates, ...labeled].forEach((c, order) => {
      for (const value of titleVariants(c.value, company)) {
        const key = looseText(value);
        if (!key || value.length > 160 || /^https?:\/\//i.test(value) || SITE_TITLE.test(value) || ATS_NAMES.test(value) || key === looseText(company)) continue;
        const role = ROLE_WORDS.test(value);
        const onItsOwnLine = lineSet.has(key);
        const inText = onItsOwnLine || whole.includes(` ${key} `);
        let score = (role ? 4 : 0) + (onItsOwnLine ? 3 : inText ? 1 : 0) + (c.structured ? 1 : 0);
        if (value.split(/\s+/).length > 14) score -= 3;
        const sure = role && (inText || c.structured === true);
        if (!best || score > best.score || (score === best.score && order === best.order && value.length > best.title.length)) best = { title: value, score, sure, order };
      }
    });
    return best ? { title: best.title, sure: best.sure } : { title: '', sure: false };
  }
  /**
   * The company: the page's own job data first (trusted); else a name the page gives that its job text
   * or address confirms; else the page's first name, unsure; else the link's name for it (sure only
   * when the job text names it too).
   */
  function pickCompany({ trusted = '', candidates = [], fromLink = '' }, text, host) {
    const clean = (c) => String(c || '').replace(/\s+/g, ' ').trim();
    const usable = (c) => c && c.length <= 120 && !ATS_NAMES.test(c) && !/^https?:\/\//i.test(c);
    if (usable(clean(trusted))) return { company: clean(trusted), sure: true };
    const whole = ` ${looseText(text)} `;
    const hostKey = host.toLowerCase().replace(/[^a-z0-9]+/g, '');
    const core = (c) => looseText(c).replace(/\b(inc|llc|ltd|gmbh|corp|corporation|co|sa|ag|plc|bv|limited|group|technologies|software)\b/g, ' ').replace(/\s+/g, ' ').trim();
    const inHost = (c) => !!core(c) && (hostKey.includes(core(c).replace(/\s+/g, '')) || core(c).split(' ').some((w) => w.length >= 4 && hostKey.includes(w)));
    const confirmed = TENANT_HOSTS.test(host) ? inHost
      : (c) => whole.includes(` ${looseText(c)} `) || (core(c) && (whole.includes(` ${core(c)} `) || hostKey.includes(core(c).replace(/\s+/g, ''))));
    const named = [...new Set(candidates.map(clean))].filter(usable);
    const hit = named.find(confirmed);
    if (hit) return { company: hit, sure: true };
    if (named.length) return { company: named[0], sure: false };
    const link = clean(fromLink);
    return usable(link) ? { company: link, sure: whole.includes(` ${looseText(link)} `) } : { company: '', sure: false };
  }
  /** "Remote Job | Posted on 12/30/2024" → "Remote". */
  const cleanLocation = (value) => String(value || '').split(/\s*[|•·]\s*/)
    .filter((part) => part && !/posted|\bago\b|\d{1,2}[/.]\d{1,2}[/.]\d{2,4}|apply|salary|[$€£]/i.test(part))
    .map((part) => part.replace(/\s+jobs?$/i, '').trim()).filter(Boolean).slice(0, 2).join(' · ').slice(0, 300);
  // The page's menu before the job ("Contact Us / Careers // open Position / It's good to be here") is dropped.
  function trimToJob(text, title) {
    const lines = String(text || '').split('\n');
    const key = looseText(title);
    if (!key) return String(text || '');
    const at = lines.slice(0, 60).findIndex((l) => looseText(l) === key);
    if (at <= 0 || lines.slice(0, at).join('\n').length > 2500) return String(text || '');
    const rest = lines.slice(at).join('\n');
    return rest.length >= 400 ? rest : String(text || '');
  }
  /**
   * A job read from a plain page (or a browser tab), checked: the best title and company among the
   * candidates, the job text from its title on, a clean location, and needsCheck when unsure.
   * titles: [{ value, structured }] (structured = the page's own job data); companies: strings, best first.
   */
  function verifyJob(job, { url, titles = [], companies = [], trustedCompany = '' } = {}) {
    let host = ''; let parts = [];
    try { const u = new URL(url); host = u.hostname.replace(/^www\./, ''); parts = u.pathname.split('/').filter(Boolean); } catch { /* no link */ }
    const text = String(job.description || '');
    const company = pickCompany({ trusted: trustedCompany, candidates: [job.company, ...companies], fromLink: host ? companyFromHost(host, parts) : '' }, text, host);
    const title = pickTitle([{ value: job.title, structured: job.titleStructured === true }, ...titles], text, company.company);
    return {
      ...job,
      title: title.title,
      company: company.company,
      location: cleanLocation(job.location),
      description: trimToJob(text, title.title),
      needsCheck: job.needsCheck === true || !title.sure || !company.sure,
      titleStructured: undefined,
    };
  }

  // (2026-12-22) Apply-form links whose job page is at a known address next to the form. The link
  // itself is kept for saving; only the reading uses the job page. Any other link that ends in
  // /apply or /application is tried without that ending first.
  const APPLY_PAGES = [
    [/(^|\.)personio\.(de|com)$/i, /^(\/job\/\d+)\/apply\/?$/i],
    [/(^|\.)teamtailor\.com$/i, /^(\/jobs\/[^/]+)\/applications\/new\/?$/i],
    [/(^|\.)pinpointhq\.com$/i, /^(\/postings\/[^/]+)\/applications\/new\/?$/i],
    [/(^|\.)careers-page\.com$/i, /^(\/jobs\/[^/]+)\/apply\/?$/i],
    [/(^|\.)welcometothejungle\.com$/i, /^(\/board\/[^/]+\/job\/[^/]+)\/apply\/?$/i],
    [/(^|\.)deel\.com$/i, /^(\/[^/]+\/job-details\/[^/]+)\/application\/?$/i],
    [/(^|\.)loxo\.co$/i, /^(\/job\/[^/]+)\/form\/?$/i],
    [/(^|\.)peopleforce\.io$/i, /^(\/careers\/v\/[^/]+)\/a\/new\/?$/i],
    [/(^|\.)catch-talents\.de$/i, /^(\/companies\/[^/]+\/jobs\/[^/]+)\/apply\/?$/i],
    [/(^|\.)myworkdayjobs\.com$/i, /^(.*\/job\/.+?)\/apply(\/.*)?$/i],
  ];
  /** The job page for an apply-form link, or '' when the link is not one. */
  function descriptionUrlOf(value) {
    let url; try { url = new URL(value); } catch { return ''; }
    for (const [hostRule, pathRule] of APPLY_PAGES) {
      const match = hostRule.test(url.hostname) && url.pathname.match(pathRule);
      if (match) return `${url.origin}${match[1]}${url.search}`;
    }
    const generic = url.pathname.match(/^(\/.+?)\/(apply|application)\/?$/i);
    // (Lever, Workable, Ashby and Greenhouse apply links are read by their job's id already.)
    if (generic && !/(lever\.co|workable\.com|ashbyhq\.com|greenhouse\.io|applytojob\.com)$/i.test(url.hostname)) return `${url.origin}${generic[1]}${url.search}`;
    return '';
  }

  /** Pasted text → unique job links (tracking tags dropped), plus what was left out and why. */
  function cleanLinks(text) {
    const found = String(text || '').match(/https?:\/\/[^\s<>"'`,]+/gi) || [];
    const seen = new Map(); const duplicates = []; const invalid = [];
    for (const raw of found) {
      let url;
      try { url = new URL(raw.replace(/[).;\]]+$/, '')); } catch { invalid.push(raw); continue; }
      if (!/^https?:$/.test(url.protocol) || url.username || url.password) { invalid.push(raw); continue; }
      url.hash = '';
      for (const key of [...url.searchParams.keys()]) if (TRACKING_PARAMS.test(key)) url.searchParams.delete(key);
      url.hostname = url.hostname.toLowerCase();
      // Ashby's apply page is the same job as its description page.
      if (/ashbyhq\.com$/.test(url.hostname)) url.pathname = url.pathname.replace(/\/application\/?$/, '');
      url.pathname = url.pathname.replace(/\/+$/, '') || '/';
      const key = url.toString();
      if (seen.has(key)) duplicates.push(raw); else seen.set(key, key);
    }
    const urls = [...seen.values()];
    return { urls: urls.slice(0, MAX_LINKS), tooMany: Math.max(0, urls.length - MAX_LINKS), duplicates, invalid };
  }

  function jobPostingFromLd(html) {
    for (const m of String(html).matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
      try {
        const data = JSON.parse(m[1].trim());
        const items = [].concat(data, data?.['@graph'] || []);
        const job = items.find((x) => x && [].concat(x['@type'] || []).includes('JobPosting'));
        if (job?.description) {
          const place = [].concat(job.jobLocation || [])[0]?.address || {};
          return {
            text: richToText(job.description),
            title: decode(job.title || ''),
            company: decode(job.hiringOrganization?.name || ''),
            location: [place.addressLocality, place.addressRegion, place.addressCountry?.name || place.addressCountry].filter((p) => typeof p === 'string' && p).join(', '),
            workplaceType: job.jobLocationType === 'TELECOMMUTE' ? 'remote' : '',
          };
        }
      } catch { /* not JSON */ }
    }
    return { text: '' };
  }

  /**
   * Reads one link. fetchJson(url) → { status, data }, fetchText(url) → { status, text }.
   * Returns { status: 'ok'|'closed'|'needs_tab'|'unreadable', source, job?: { title, company, location,
   * description, workplaceType, employmentType }, message? }.
   */
  async function readJobLink(rawUrl, options) {
    const { fetchJson: getJson, fetchText: getText, ashbyBoards = new Map(), companyNames = new Map(), fromApplyForm = false } = options;
    // A request that gets no answer (network error, timeout) counts as status 0, never as a crash.
    const fetchJson = (url) => getJson(url).catch(() => ({ status: 0, data: null }));
    const fetchText = (url) => getText(url).catch(() => ({ status: 0, text: '' }));
    // Ashby and Lever give no company name: their job page's own JobPosting data does ("New Lantern",
    // not the board's "newlantern"). Read once per board; the board name is the fallback.
    const companyOf = async (site, board, pageUrl) => {
      const key = `${site}:${board}`;
      if (!companyNames.has(key)) {
        const page = await fetchText(pageUrl);
        const name = jobPostingFromLd(page.status === 200 ? page.text : '').company;
        companyNames.set(key, name || companyFromSlug(board));
      }
      return companyNames.get(key);
    };
    const u = new URL(rawUrl);
    const host = u.hostname.replace(/^www\./, '');
    const parts = u.pathname.split('/').filter(Boolean);
    const ok = (source, job) => {
      const description = String(job.description || '').trim();
      if (description.length < 200) return { status: 'unreadable', source, message: 'The job description is too short to read.' };
      return { status: 'ok', source, job: {
        // True when the title or company is QTS's best guess: the review asks the Manager to check them.
        needsCheck: job.needsCheck === true || !String(job.company || '').trim() || !String(job.title || '').trim(),
        title: String(job.title || '').replace(/\s+/g, ' ').trim().slice(0, 500),
        company: String(job.company || '').replace(/\s+/g, ' ').trim().slice(0, 500),
        location: cleanLocation(job.location),
        description: description.slice(0, MAX_DESCRIPTION),
        workplaceType: String(job.workplaceType || '').slice(0, 200),
        employmentType: String(job.employmentType || '').slice(0, 200),
      } };
    };
    // LinkedIn jobs are left to the Manager (2026-12-22): never opened or read by Bulk add.
    if (/(^|\.)linkedin\.com$/i.test(host)) return { status: 'needs_tab', manualOnly: true, source: 'linkedin', message: 'LinkedIn jobs are left for you: open it in a tab and use Get JD.' };
    // An apply form: its job page is read instead (the form usually has no job text).
    const jobPage = fromApplyForm ? '' : descriptionUrlOf(rawUrl);
    if (jobPage) {
      const fromPage = await readJobLink(jobPage, { ...options, ashbyBoards, companyNames, fromApplyForm: true });
      if (fromPage.status === 'ok' || fromPage.status === 'closed') return { ...fromPage, readFrom: jobPage };
    }
    if (NEEDS_TAB_HOSTS.test(host)) return { status: 'needs_tab', source: host, message: 'This site needs a real page (or a login): open it in a tab and use Get JD.' };

    // Ashby: the org's public job board lists every open job with its description.
    const ashbyJid = u.searchParams.get('ashby_jid');
    if ((/ashbyhq\.com$/.test(host) && parts.length >= 2) || ashbyJid) {
      const org = /ashbyhq\.com$/.test(host) ? decodeURIComponent(parts[0]) : host.split('.').slice(-2)[0];
      const id = /ashbyhq\.com$/.test(host) ? parts[1] : ashbyJid;
      if (!ashbyBoards.has(org)) {
        const r = await fetchJson(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(org)}`);
        ashbyBoards.set(org, r.status === 200 && Array.isArray(r.data?.jobs) ? r.data.jobs : null);
      }
      const jobs = ashbyBoards.get(org);
      if (jobs) {
        const job = jobs.find((j) => j.id === id || String(j.jobUrl || '').includes(id));
        if (!job) return { status: 'closed', source: 'ashby', message: 'This job is no longer open.' };
        return ok('ashby', { title: job.title, company: await companyOf('ashby', org, job.jobUrl || rawUrl), location: job.location, description: job.descriptionPlain || richToText(job.descriptionHtml), workplaceType: job.workplaceType || (job.isRemote ? 'Remote' : ''), employmentType: job.employmentType });
      }
    }
    // Greenhouse (its own board pages, and company pages that carry ?gh_jid=).
    const ghId = u.searchParams.get('gh_jid') || (/greenhouse\.io$/.test(host) ? u.searchParams.get('token') : null);
    if (/greenhouse\.io$/.test(host) || ghId) {
      let board = ''; let id = '';
      const i = parts.indexOf('jobs');
      if (/greenhouse\.io$/.test(host) && i > 0) { board = parts[i - 1]; id = parts[i + 1]; }
      if (!board && u.searchParams.get('for')) { board = u.searchParams.get('for'); id = ghId; }
      if (!board && ghId) { board = host.split('.').slice(-2)[0]; id = ghId; }
      if (board && /^\d+$/.test(String(id))) {
        for (const api of ['boards-api.greenhouse.io', 'boards-api.eu.greenhouse.io']) {
          const r = await fetchJson(`https://${api}/v1/boards/${encodeURIComponent(board)}/jobs/${id}`);
          // A "Third-Party Job Posts" board names itself, not the company: the board's address does.
          const thirdParty = /third[\s-]*party/i.test(r.data?.company_name || '');
          if (r.status === 200 && r.data?.content) return ok('greenhouse', { title: r.data.title, company: (!thirdParty && r.data.company_name) || companyFromSlug(board.replace(/third-?party(board)?|board$/gi, '')), location: r.data.location?.name, description: richToText(r.data.content), needsCheck: thirdParty });
        }
        if (/greenhouse\.io$/.test(host)) return { status: 'closed', source: 'greenhouse', message: 'This job is no longer open.' };
      }
      // A company page with ?gh_jid=: Greenhouse's job-by-number page names the real board
      // ("…?for=preciselyinternationaljobs&token=…"); that board's API then gives the job.
      if (ghId && /^\d+$/.test(ghId) && !/greenhouse\.io$/.test(host)) {
        const embed = await fetchText(`https://boards.greenhouse.io/embed/job_app?token=${ghId}`);
        const realBoard = (String(embed.url || '').match(/[?&]for=([\w-]+)/) || String(embed.text || '').match(/[?&]for=([\w-]+)/) || [])[1];
        if (realBoard && realBoard !== board) {
          const r = await fetchJson(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(realBoard)}/jobs/${ghId}`);
          if (r.status === 200 && r.data?.content) return ok('greenhouse', { title: r.data.title, company: r.data.company_name || companyFromHost(host), location: r.data.location?.name, description: richToText(r.data.content) });
        }
      }
    }
    // Lever: the public postings API.
    if (/lever\.co$/.test(host) && parts.length >= 2) {
      const api = host.startsWith('jobs.eu.') ? 'api.eu.lever.co' : 'api.lever.co';
      const r = await fetchJson(`https://${api}/v0/postings/${encodeURIComponent(parts[0])}/${encodeURIComponent(parts[1])}`);
      if (r.status === 200 && r.data) {
        const d = r.data;
        const lists = (d.lists || []).map((l) => `${l.text}\n${richToText(l.content)}`).join('\n');
        return ok('lever', { title: d.text, company: await companyOf('lever', parts[0], d.hostedUrl || rawUrl), location: d.categories?.location, description: [d.openingPlain && !String(d.descriptionPlain || '').includes(d.openingPlain.slice(0, 80)) ? d.openingPlain : '', d.descriptionPlain || richToText(d.description), lists, d.additionalPlain || '', d.salaryDescriptionPlain || richToText(d.salaryDescription)].join('\n'), workplaceType: d.workplaceType, employmentType: d.categories?.commitment });
      }
      if (r.status === 404) return { status: 'closed', source: 'lever', message: 'This job is no longer open.' };
    }
    // Workable: the public jobs API.
    if (/workable\.com$/.test(host)) {
      const j = parts.indexOf('j');
      if (j > 0 && parts[j + 1]) {
        const r = await fetchJson(`https://apply.workable.com/api/v2/accounts/${encodeURIComponent(parts[j - 1])}/jobs/${encodeURIComponent(parts[j + 1])}`);
        if (r.status === 200 && r.data) {
          const account = await fetchJson(`https://apply.workable.com/api/v1/accounts/${encodeURIComponent(parts[j - 1])}`).catch(() => ({}));
          const place = r.data.location || {};
          return ok('workable', { title: r.data.title, company: account?.data?.name || companyFromSlug(parts[j - 1]), location: [place.city, place.country].filter(Boolean).join(', '), description: [r.data.description, r.data.requirements, r.data.benefits].map(richToText).join('\n'), workplaceType: r.data.workplace || (r.data.remote ? 'remote' : '') });
        }
        if (r.status === 404) return { status: 'closed', source: 'workable', message: 'This job is no longer open.' };
      }
    }
    // SmartRecruiters: the public postings API.
    if (/smartrecruiters\.com$/.test(host) && parts.length >= 2) {
      const id = (parts[1].match(/^\d+/) || [])[0];
      if (id) {
        const r = await fetchJson(`https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(parts[0])}/postings/${id}`);
        if (r.status === 200 && r.data?.jobAd) {
          const s = r.data.jobAd.sections || {};
          return ok('smartrecruiters', { title: r.data.name, company: r.data.company?.name || companyFromSlug(parts[0]), location: [r.data.location?.city, r.data.location?.country].filter(Boolean).join(', '), description: ['jobDescription', 'qualifications', 'additionalInformation'].map((k) => richToText(s[k]?.text)).join('\n') });
        }
        if (r.status === 404) return { status: 'closed', source: 'smartrecruiters', message: 'This job is no longer open.' };
      }
    }
    // BambooHR: the job's own data, and the company's name from its careers info.
    if (/bamboohr\.com$/.test(host) && parts[0] === 'careers' && /^\d+$/.test(parts[1] || '')) {
      const r = await fetchJson(`https://${u.hostname}/careers/${parts[1]}/detail`);
      const job = r.data?.result?.jobOpening;
      if (r.status === 200 && job) {
        if (job.jobOpeningStatus && !/open/i.test(job.jobOpeningStatus)) return { status: 'closed', source: 'bamboohr', message: 'This job is no longer open.' };
        if (!companyNames.has(`bamboohr:${u.hostname}`)) {
          const info = await fetchJson(`https://${u.hostname}/careers/company-info`);
          companyNames.set(`bamboohr:${u.hostname}`, info.data?.result?.name || companyFromHost(u.hostname));
        }
        const place = job.location || {};
        return ok('bamboohr', { title: job.jobOpeningName, company: companyNames.get(`bamboohr:${u.hostname}`), location: [place.city, place.state, place.addressCountry].filter(Boolean).join(', '), description: richToText(job.description), employmentType: job.employmentStatusLabel });
      }
      if (r.status === 404) return { status: 'closed', source: 'bamboohr', message: 'This job is no longer open.' };
    }
    // Oracle Recruiting Cloud: the candidate site's requisition data (no company name: taken from its
    // "At <Company>…" text when there is one, and marked to check).
    const oracle = /oraclecloud\.com$/.test(host) && u.pathname.match(/\/sites\/([^/]+)\/(?:[^/]+\/)*job\/(\d+)/);
    if (oracle) {
      const r = await fetchJson(`https://${u.hostname}/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails?expand=all&onlyData=true&finder=ById;siteNumber=${encodeURIComponent(oracle[1])},Id=%22${oracle[2]}%22`);
      const job = r.data?.items?.[0];
      if (r.status === 200 && job) {
        const corporate = richToText(job.CorporateDescriptionStr);
        const company = (corporate.match(/^(?:at|about)\s+([A-Z][\w&.'\- ]{1,40}?)[,.:]/i) || [])[1] || '';
        return ok('oracle', { title: job.Title, company, location: job.PrimaryLocation, description: [job.ExternalDescriptionStr, job.ExternalResponsibilitiesStr, job.ExternalQualificationsStr].map(richToText).filter((t) => t.length > 3).concat(corporate).join('\n'), workplaceType: job.WorkplaceType, needsCheck: true });
      }
      if (r.status === 200 || r.status === 404) return { status: 'closed', source: 'oracle', message: 'This job is no longer open.' };
    }
    // Dover: the application portal's job data.
    const doverId = /dover\.com$/.test(host) && (u.pathname.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i) || [])[0];
    if (doverId) {
      const r = await fetchJson(`https://app.dover.com/api/v1/inbound/application-portal-job/${doverId}`);
      if (r.status === 200 && r.data?.title) {
        if (r.data.active === false) return { status: 'closed', source: 'dover', message: 'This job is no longer open.' };
        const place = (r.data.locations || []).map((l) => l?.name || l?.display_name || '').filter(Boolean).join('; ');
        return ok('dover', { title: r.data.title, company: r.data.client_name, location: place, description: richToText(r.data.user_provided_description), workplaceType: r.data.workplace_type });
      }
      if (r.status === 404) return { status: 'closed', source: 'dover', message: 'This job is no longer open.' };
    }
    // Comeet: the job's data is in its page (POSITION_DATA).
    if (/comeet\.(com|co)$/.test(host) && parts[0] === 'jobs') {
      const r = await fetchText(rawUrl);
      const data = (String(r.text).match(/POSITION_DATA\s*=\s*(\{[\s\S]*?\});\s*\n/) || [])[1];
      let p = null; try { p = data && JSON.parse(data); } catch { /* not JSON */ }
      if (p?.name) {
        const details = (p.custom_fields?.details || []).map((d) => `${d.name}\n${richToText(d.value)}`).join('\n');
        return ok('comeet', { title: p.name, company: p.company_name, location: p.location?.name, description: details, workplaceType: p.workplace_type, employmentType: p.employment_type });
      }
      if (r.status === 404) return { status: 'closed', source: 'comeet', message: 'This job is no longer open.' };
    }
    // Recruitee (also on company domains): /o/<slug> has a public offer API.
    if (parts[0] === 'o' && parts[1]) {
      const r = await fetchJson(`${u.origin}/api/offers/${encodeURIComponent(parts[1])}`);
      if (r.status === 200 && r.data?.offer) {
        const o = r.data.offer;
        return ok('recruitee', { title: o.title, company: o.company_name || companyFromSlug(host.split('.')[0]), location: o.location, description: [o.description, o.requirements].map(richToText).join('\n') });
      }
    }
    // Any other site: the JobPosting data many job pages carry, else the page's text.
    const r = await fetchText(rawUrl);
    if (r.status === 404 || r.status === 410) return { status: 'closed', source: 'page', message: 'This job is no longer open.' };
    if (!(r.status >= 200 && r.status < 400)) return { status: 'needs_tab', source: 'page', message: 'This page could not be read without a browser: open it in a tab and use Get JD.' };
    // The page's own names for the job and the company are candidates, checked against the job text.
    const siteName = metaContent(r.text, 'og:site_name');
    const usableSite = siteName && !ATS_HOSTS.test(`x.${siteName.toLowerCase().replace(/\s+/g, '')}`) && !ATS_NAMES.test(siteName) ? siteName : '';
    const titles = [metaContent(r.text, 'og:title'), pageTitle(r.text), ...headingsOf(r.text)].map((value) => ({ value, structured: false }));
    const ld = jobPostingFromLd(r.text);
    if (ld.text.length >= 400) {
      const ldCompany = ld.company && !ATS_NAMES.test(ld.company) ? ld.company : '';
      const job = verifyJob({ ...ld, company: '', description: ld.text, titleStructured: !!ld.title, needsCheck: false }, { url: rawUrl, titles, companies: [usableSite], trustedCompany: ldCompany });
      return ok('page-jobposting', job);
    }
    const text = htmlToText(r.text);
    if (text.length < 1500 && CLOSED_WORDS.test(text)) return { status: 'closed', source: 'page', message: 'This job is no longer open.' };
    if (text.length >= 800 && /(experience|requirements|responsibilities|qualifications|you will|what you|skills)/i.test(text)) {
      return ok('page-text', verifyJob({ title: '', description: text }, { url: rawUrl, titles, companies: [usableSite] }));
    }
    return { status: 'needs_tab', source: 'page', message: 'This page shows its job only in a browser: open it in a tab and use Get JD.' };
  }

  // For a page read in a browser tab (Bulk add's hidden tab): is it a job, or a closed one?
  const looksClosed = (text) => String(text).length < 1500 && CLOSED_WORDS.test(String(text));
  const looksLikeJob = (text) => String(text).length >= 600 && /(experience|requirements|responsibilities|qualifications|you will|what you|skills)/i.test(String(text));

  const api = { cleanLinks, readJobLink, descriptionUrlOf, htmlToText, companyFromSlug, looksClosed, looksLikeJob, verifyJob, cleanLocation, MAX_LINKS };
  root.__qtsBulkJobReader = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
