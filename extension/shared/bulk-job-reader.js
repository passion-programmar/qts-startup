// Bulk add (2026-12-22): reads a job link without opening a tab. Public job-board data first (Ashby,
// Greenhouse, Lever, Workable, SmartRecruiters, Recruitee, BambooHR, Oracle, Dover, Comeet), else the page's JobPosting data, else the
// page's text when it reads like a job description. Sites that need a real browser page or a login
// (LinkedIn, Djinni, Workday, …) come back as "needs_tab". Tried read-only on 1,287 links (2026-12-21).
// Loaded by the service worker (fetch is the extension's own, with its host permission) and its tests.
(function initBulkJobReader(root) {
  const MAX_LINKS = 50;
  const MAX_DESCRIPTION = 100_000;
  const NEEDS_TAB_HOSTS = /(^|\.)(linkedin\.com|djinni\.co|myworkdayjobs\.com|indeed\.com|glassdoor\.com|wellfound\.com|angel\.co)$/i;
  // Tags that only say where a click came from (2026-12-23: also Deel's origin, Comeet's coref, LinkedIn's applySourceOverride).
  const TRACKING_PARAMS = /^(utm_\w+|gh_src|source|src|ref|referrer|lever-source|lever-origin|trk|trackingid|refid|mc_\w+|fbclid|gclid|origin|coref|applysourceoverride)$/i;
  // (2026-12-22, judge test) A security wall instead of the page ("Sorry, you have been blocked"): never a job.
  const BLOCK_WORDS = /you have been blocked|attention required|just a moment\.\.\.|verify (that )?you are (a )?human|checking (if the site connection is secure|your browser)|enable javascript and cookies to continue|cloudflare ray id|performance & security by cloudflare|access denied|request blocked|are you a robot|press (and|&) hold/i;
  // A page that says its job is closed, near its top, in the languages seen on job links.
  const CLOSED_NOTICE = /page not found|the page you (requested|are looking for|were looking for) (could not be|cannot be|was not) found|(no longer|not) open for applications|offer expired|this (job|position|vacancy|role|posting|opening|job ad|job offer)( ad)? (is|has been) (no longer|not) (available|active|open|accepting)|this (job|position|vacancy|posting|job offer) has (expired|been filled|been closed|closed)|no longer accepting applications|applications (are )?(now )?closed|job ad is no longer active|inte längre aktiv|annonsen har gått ut|nicht mehr (verfügbar|aktiv|online)|bereits besetzt|stellenanzeige ist abgelaufen|oferta (wygasła|nieaktualna|archiwalna)|ogłoszenie (wygasło|nieaktualne)|ya no está disponible|n['’]est plus disponible|offre (expirée|pourvue)|niet meer beschikbaar|vacature is gesloten|não está mais disponível|vaga encerrada|non è più disponibile/i;
  // An application form (labels and required-field notes, no duties or requirements): never the job's text.
  const FORM_WORDS = /fields marked with \*|this field is required|are mandatory|please select|salutation|upload (your )?(cv|resume|r[ée]sum[ée]|file)|drag (and|&) drop|choose file|i agree to the (privacy|terms|processing)|captcha/gi;
  const CLOSED_WORDS = /no longer (available|accepting|open)|position (has been|is) (filled|closed)|job (is )?(not found|expired|closed)|this job (posting )?(has )?(expired|closed)|page (you are looking for )?(could not be|cannot be|was not) found|job you are looking for/i;

  const decode = (s) => String(s || '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
  const htmlToText = (html) => decode(String(html || '')
    .replace(/<(script|style|noscript|svg|head|nav|footer)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|li|div|h[1-6]|tr|ul|ol|section|title)>/gi, '\n')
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
  const ATS_HOSTS = /(^|\.)(teamtailor\.com|peopleforce\.io|personio\.(de|com)|breezy\.hr|talentlyft\.com|recruitee\.com|zohorecruit\.(com|eu|in)|bamboohr\.com|workable\.com|freshteam\.com|homerun\.co|jobs\.personio\.de|careers\.hibob\.com|pinpointhq\.com|applytojob\.com|jazzhr\.com|factorial(hr)?\.[a-z]{2,3}|join\.com|myworkdayjobs\.com|myworkdaysite\.com)$/i;
  // (2026-12-22, from the bid links) Careers sites whose company is in the address's path, or nowhere.
  const PATH_COMPANY_HOSTS = /(^|\.)(careers-page\.com|careerpage\.co)$/i;
  const NO_COMPANY_HOSTS = /(^|\.)(erecruiter\.pl|dev\.bg|justjoin\.it|hiringcafe\.com|aplitrak\.com)$/i;
  // Job sites whose address holds the company after a fixed part: jobs.gem.com/<company>, cord.com/u/<company>.
  const PATH_AFTER = [[/(^|\.)jobs\.gem\.com$/i, 0], [/(^|\.)cord\.(com|co)$/i, 1],
    // (2026-12-24) The company's board name in the path: jobs.dover.com/acme, comeet.com/jobs/acme, join.com/companies/acme.
    [/(^|\.)jobs\.dover\.com$/i, 0], [/(^|\.)comeet\.(com|co)$/i, 1], [/(^|\.)jobs\.(eu\.)?lever\.co$/i, 0], [/(^|\.)jobs\.ashbyhq\.com$/i, 0],
    [/(^|\.)(job-)?boards(\.eu)?\.greenhouse\.io$/i, 0], [/(^|\.)jobs\.smartrecruiters\.com$/i, 0], [/(^|\.)apply\.workable\.com$/i, 0], [/(^|\.)join\.com$/i, 1]];
  // Sites where a company's jobs live under its own name in the address (acme.wd5.myworkdayjobs.com):
  // a company name the address does not confirm (a local legal entity, a recruiter) is marked to check.
  const TENANT_HOSTS = /(^|\.)(myworkdayjobs\.com|myworkdaysite\.com|icims\.com|bamboohr\.com|teamtailor\.com|personio\.(de|com)|recruitee\.com|careers\.hibob\.com|breezy\.hr|factorial(hr)?\.[a-z]{2,3})$/i;
  // Careers sites' own brand names, which they publish as the page's "site name": never the company.
  const ATS_NAMES = /^(manatal|loxo|careerpage|careers ?page|e-?recruiter|teamtailor|peopleforce|personio|breezy( hr)?|recruitee|workable|bamboo ?hr|talentlyft|zoho ?recruit|jazzhr|pinpoint|homerun|join|freshteam|hibob|gem|cord|dev\.?bg|viterbit|factorial( ?hr)?|just ?join( ?it)?|hiring ?cafe|greenhouse|lever|ashby|smart ?recruiters|workday|icims|jobvite|rippling|dover|comeet|spark ?hire( recruit)?( jobs)?|otta|aplitrak|broadbean|careers?|jobs|career ?site|home)$/i;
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
  // Form labels and empty values a page shows where a name would be: never a title or a company.
  const PLACEHOLDER = /^(company( name)?|employer|organi[sz]ation|job title|title|position|role|job|untitled|n\/?a|none|null|undefined|unknown|not specified|tbd|-+|.*\{\{[^}]*\}\}.*)$/i; // (2026-12-24: also an unfilled page template, "{{company.name}}")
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
        if (!key || value.length > 160 || /^https?:\/\//i.test(value) || SITE_TITLE.test(value) || ATS_NAMES.test(value) || PLACEHOLDER.test(value) || key === looseText(company)) continue;
        const role = ROLE_WORDS.test(value);
        const onItsOwnLine = lineSet.has(key);
        const inText = onItsOwnLine || whole.includes(` ${key} `);
        let score = (role ? 4 : 0) + (onItsOwnLine ? 3 : inText ? 1 : 0) + (c.structured ? 1 : 0);
        if (value.split(/\s+/).length > 14) score -= 3;
        if (c.fromText) score -= 3; // a line of the job text: only when the page names nothing better
        const sure = role && (inText || c.structured === true) && !c.fromText;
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
    const clean = (c) => cleanCompany(c);
    const usable = (c) => c && c.length <= 120 && !ATS_NAMES.test(c) && !PLACEHOLDER.test(c) && !/^https?:\/\//i.test(c);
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
    // On a company's own tenant (paloaltonetworks.wd5.myworkdayjobs.com), the company in the address, as the
    // job text spells it ("Palo Alto Networks"), beats a name the address does not confirm ("Venafi EOOD").
    const tenantSpelled = TENANT_HOSTS.test(host) && fromLink ? spelledInText(clean(fromLink), text) : '';
    if (tenantSpelled) return { company: tenantSpelled, sure: true, fromLink: true };
    if (named.length) return { company: named[0], sure: false };
    const link = clean(fromLink);
    if (!usable(link)) return { company: '', sure: false };
    // The link's name as the job text spells it ("Irisai" → "Iris.ai") is the company, and sure.
    const spelled = spelledInText(link, text);
    return spelled ? { company: spelled, sure: true, fromLink: true } : { company: link, sure: whole.includes(` ${looseText(link)} `), fromLink: true };
  }
  /** "Codest Ltd. Company No. 12590542, VAT number: GB…" → "Codest Ltd". */
  // ("Work at Chess.com!", a careers site's banner → "Chess.com")
  const cleanCompany = (value) => decode(decode(value)).replace(/\s+/g, ' ').trim().replace(/^(work|working|careers?|jobs?|join( us)?|life|opportunities) (at|with|@)\s+/i, '').replace(/!+$/, '')
    .replace(/\s*(?:[-–|]\s*|\()(english|deutsch|german|español|spanish|français|french|polski|polish|italiano|português|nederlands|svenska|suomi|dansk|norsk)\)?\s*$/i, '').replace(/\s*\((via|through|posted by|on) [^)]{2,40}\)\s*$/i, '')
    .replace(/[\s,;–-]*\b(company|registration|registered|reg\.?)\s+(no\b\.?|number\b)[\s\S]*$|[\s,;–-]*\b(vat|nip|krs|regon|ust-?id(nr)?)(\s+(no\b|number\b)|:|\s*\d)[\s\S]*$/i, '')
    .replace(/[\s,;:–-]+$/, '').trim();
  // "Data Scientist (Python) - BRAVER IT / ITeamly" (the page's own title): the company after the job's title.
  function companyAfterTitle(titles, title) {
    const key = looseText(title);
    if (!key) return '';
    for (const t of titles) {
      const value = decode(decode(t)).replace(/\s+/g, ' ').trim();
      // Every place the title could end ("A – B - Company": the title may hold a dash itself).
      const m = [...value.matchAll(/\s+(?:[-|–—@]|at)\s+/gi)].map((sep) => [value.slice(0, sep.index), value.slice(sep.index + sep[0].length)])
        .find(([left]) => looseText(left) === key);
      if (!m) continue;
      const rest = m[1].split(/\s+[|–—]\s+|\s+-\s+(?=[^-]*\b(careers?|jobs?|hiring)\b)/i)[0].replace(/\s*(careers?|jobs?)$/i, '').trim();
      // (Not a careers site's label: "Jobs (ua)", "Careers Portal".)
      const bare = rest.replace(/^(?:jobs?|careers?|work(?:ing)?)\s+(?:at|@|with)\s+/i, '').replace(/\s*\([^)]*\)\s*$/, '');
      if (rest && rest.length <= 80 && bare && !ATS_NAMES.test(bare) && !/^(careers?|jobs?|vacancies)\b/i.test(bare) && !PLACEHOLDER.test(rest) && !ROLE_WORDS.test(rest)) return rest;
    }
    return '';
  }
  // "irisai" (from irisai.factorial.com) → "Iris.ai", as the job text spells it.
  function spelledInText(name, text) {
    const full = looseText(name).replace(/\s+/g, '');
    const short = full.replace(/(labs|lab|hq|group|inc|io|tech|careers|career|jobs|app|global|team|official)$/, '');
    const wants = [...new Set([full, short.length >= 5 ? short : ''].filter((w) => w.length >= 3))];
    if (!wants.length) return '';
    const words = String(text || '').slice(0, 8000).match(/[\p{L}\p{N}][\p{L}\p{N}.&'’+-]*/gu) || [];
    for (let i = 0; i < words.length; i += 1) {
      for (let n = 1; n <= 3 && i + n <= words.length; n += 1) {
        const phrase = words.slice(i, i + n).join(' ').replace(/[.'’-]+$/, '');
        if (wants.includes(looseText(phrase).replace(/\s+/g, ''))) return phrase;
      }
    }
    return '';
  }
  /** "Remote Job | Posted on 12/30/2024" → "Remote". */
  const cleanLocation = (value) => decode(decode(value)).split(/\s*[|•·]\s*/)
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
    // Workday's internal entity code before the name ("PL01 Nvidia Poland sp. z o.o.", "025 Fortra …"): Workday only.
    const pageCompany = /(^|\.)myworkday(jobs|site)\.com$/i.test(host) ? String(job.company || '').replace(/^[A-Z]{0,4}\d{2,4}\s+(?=\S+\s)/, '') : job.company;
    const company = pickCompany({ trusted: trustedCompany, candidates: [pageCompany, ...companies], fromLink: host ? companyFromHost(host, parts) : '' }, text, host);
    // The job text's first lines are candidates too (last, so the page's own names win a tie): many
    // pages start the job with its title ("Senior Software Developer (AI focused)").
    const firstLines = text.split('\n').map((l) => l.trim()).filter((l) => l.split(/\s+/).length >= 2 && l.length <= 120).slice(0, 6)
      .map((value) => ({ value, structured: false, fromText: true }));
    const title = pickTitle([{ value: decode(job.title), structured: job.titleStructured === true }, ...titles.map((t) => ({ ...t, value: decode(t.value) })), ...firstLines], text, company.company);
    // A company the page's own title names after the job's title beats a guess from the link.
    let picked = company;
    const afterTitle = !trustedCompany && (company.fromLink || !company.sure) ? companyAfterTitle(titles.map((t) => t.value), title.title) : '';
    // (Not when it is the same name, shorter: "Gururo" in the title, "Gururo Private Limited" in the link.)
    const sameName = (x, y) => { const a = looseText(x); const b = looseText(y); return !!a && !!b && (a.includes(b) || b.includes(a)); };
    if (afterTitle && !sameName(afterTitle, company.company)) {
      const again = pickCompany({ candidates: [afterTitle] }, text, host);
      if (again.company && (again.sure || !company.sure)) picked = again;
    }
    return {
      ...job,
      title: title.title,
      company: picked.company,
      location: cleanLocation(job.location),
      description: trimToJob(text, title.title),
      needsCheck: job.needsCheck === true || !title.sure || !picked.sure,
      titleStructured: undefined,
    };
  }

  /**
   * (2026-12-24, the Manager) A tab's visible job (__qtsReadVisibleJob on its page and on any embedded job
   * board): one text, as Get JD sends it to Gemini, and the title and company checked against it.
   * page/boards: { text, title, titleStructured, company, location, titles, companies }.
   */
  function visibleJobOf(page, boards = [], url = '') {
    const compact = (value) => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
    const pageText = String(page?.text || '');
    const inner = (Array.isArray(boards) ? boards : []).filter((b) => String(b?.text || '').length >= 300
      && !compact(pageText).includes(compact(b.text).slice(0, 200)));
    const text = inner.length ? `${pageText}\n\nJob from the embedded job board:\n${inner.map((b) => b.text).join('\n\n')}` : pageText;
    // The job inside an embedded board, when there is one; the page around it is the company's site (its logo counts).
    const board = inner.find((b) => looksLikeJob(b.text));
    const main = board || page || {};
    const list = (value) => (Array.isArray(value) ? value.map(String) : []);
    // A page title that wraps the job's ("Job Application for X at Acme", "Job opportunity: X at Acme"): the job's own.
    const unwrap = (value) => {
      const m = /^(?:job application for|application for|apply for|job opportunity:|job:|vacancy:|we(?:'|’)re hiring:?|join us as(?: an?)?)\s+(.+?)(?:\s+(?:at|@)\s+[^|–—]{2,60}(?:\s*[|–—].*)?)?$/i.exec(String(value || '').trim());
      return m ? m[1].trim() : String(value || '').trim();
    };
    const job = verifyJob({
      title: String(main.title || ''), titleStructured: main.titleStructured === true,
      company: String(main.company || ''), location: String(main.location || ''), description: board ? String(board.text) : pageText,
    }, { url, titles: [...new Set([...[...list(board?.titles), ...list(page?.titles)].map(unwrap), ...list(board?.titles), ...list(page?.titles)])].map((value) => ({ value })), companies: [...list(board?.companies), ...list(page?.companies)] });
    return { text, title: job.title, company: job.company, location: job.location, needsCheck: job.needsCheck };
  }

  /**
   * (2026-12-24, the Manager) The job's text with its checked company and title as the first lines when
   * the text does not name them (a company shown only in the tab's name, the address or an unlabeled
   * logo), so Gemini reads them too. An empty text stays empty.
   */
  function withJobHeader(text, title, company) {
    const body = String(text || '');
    if (!body.trim()) return body;
    const whole = ` ${looseText(body)} `;
    const missing = [company, title].map((value) => String(value || '').trim()).filter((value) => looseText(value) && !whole.includes(` ${looseText(value)} `));
    return missing.length ? `${missing.join('\n')}\n${body}` : body;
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
  // Job boards that companies embed in their own careers pages (the same list the Get JD tab reader uses).
  const JOB_BOARD_FRAME_HOST = /(?:^|\.)(?:greenhouse\.io|lever\.co|ashbyhq\.com|myworkdayjobs\.com|myworkdaysite\.com|icims\.com|jobvite\.com|smartrecruiters\.com|workable\.com|recruitee\.com|teamtailor\.com|bamboohr\.com|breezy\.hr|applytojob\.com|personio\.(?:de|com)|rippling\.com|comeet\.(?:com|co)|pinpointhq\.com|dover\.com)$/i;
  // A job read from a frame counts only from a job board's own job data (a frame can also show a list of jobs).
  const FRAME_SOURCES = new Set(['greenhouse', 'lever', 'ashby', 'workable', 'smartrecruiters', 'recruitee', 'bamboohr', 'comeet', 'dover', 'oracle']);
  /** The addresses of a page's embedded job-board frames, in page order. */
  function jobBoardFramesOf(html, base) {
    const found = [];
    for (const m of String(html || '').matchAll(/<iframe\b[^>]*?\s(?:data-)?src=["']([^"']+)["']/gi)) {
      try {
        const url = new URL(decode(m[1]), base);
        if (/^https?:$/.test(url.protocol) && JOB_BOARD_FRAME_HOST.test(url.hostname) && !found.includes(url.href)) found.push(url.href);
      } catch { /* not an address */ }
    }
    return found;
  }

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
    const { fetchJson: getJson, fetchText: getText, ashbyBoards = new Map(), companyNames = new Map(), fromApplyForm = false, fromFrame = false } = options;
    // A request that gets no answer (network error, timeout) counts as status 0, never as a crash.
    const fetchJson = (url) => getJson(url).catch(() => ({ status: 0, data: null }));
    const fetchText = (url) => getText(url).catch(() => ({ status: 0, text: '' }));
    // A pay range the job text does not already state is added at its end.
    const withPay = (text, pay) => (pay && !String(text).includes(String(pay).split(/[•–-]/)[0].trim()) ? `${text}\nCompensation: ${pay}` : text);
    // (2026-12-23, judge test) A company page that shows a job board's job may add its own sections after it
    // (Stripe: "In-office expectations", "Pay and benefits"): those are part of the job too.
    const withPageSections = async (description, pageUrl) => {
      const lines = String(description).split('\n').map((l) => l.trim()).filter((l) => l.length >= 30);
      const last = lines[lines.length - 1];
      if (!last) return description;
      const page = await fetchText(pageUrl);
      if (!(page.status >= 200 && page.status < 300)) return description;
      const text = htmlToText(page.text);
      const at = text.indexOf(last.slice(0, 80));
      if (at < 0) return description;
      const lineEnd = text.indexOf('\n', at);
      let extra = lineEnd < 0 ? '' : text.slice(lineEnd + 1);
      const stop = extra.search(/(^|\n)\s*(apply( now| for this (role|job|position))?|submit (your )?application|please find our|share this (job|role|position)|similar jobs|other (open )?(jobs|roles|positions)|products and pricing|privacy policy|cookie)/i);
      extra = (stop >= 0 ? extra.slice(0, stop) : '').trim();
      return extra.length >= 80 && extra.length <= 8000 && /salary|pay\b|benefits?|compensation|in-office|hybrid|equity|bonus/i.test(extra) ? `${description}\n${extra}` : description;
    };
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
      if (looksBlocked(description)) return { status: 'needs_tab', source, message: 'This site blocked the reading: open it in a tab and use Get JD.' };
      return { status: 'ok', source, job: {
        // True when the title or company is QTS's best guess: the review asks the Manager to check them.
        needsCheck: job.needsCheck === true || !String(job.company || '').trim() || !String(job.title || '').trim(),
        title: decode(decode(job.title)).replace(/\s+/g, ' ').trim().slice(0, 500),
        company: cleanCompany(job.company).slice(0, 500),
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
        // (2026-12-23) With the pay range, which Ashby pages show but the plain description leaves out.
        const r = await fetchJson(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(org)}?includeCompensation=true`);
        ashbyBoards.set(org, r.status === 200 && Array.isArray(r.data?.jobs) ? r.data.jobs : null);
      }
      const jobs = ashbyBoards.get(org);
      if (jobs) {
        const job = jobs.find((j) => j.id === id || String(j.jobUrl || '').includes(id));
        if (!job) return { status: 'closed', source: 'ashby', message: 'This job is no longer open.' };
        return ok('ashby', { title: job.title, company: await companyOf('ashby', org, job.jobUrl || rawUrl), location: job.location, description: withPay(job.descriptionPlain || richToText(job.descriptionHtml), job.compensation?.compensationTierSummary), workplaceType: job.workplaceType || (job.isRemote ? 'Remote' : ''), employmentType: job.employmentType });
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
          if (r.status === 200 && r.data?.content) {
            const description = /greenhouse\.io$/.test(host) ? richToText(r.data.content) : await withPageSections(richToText(r.data.content), rawUrl);
            return ok('greenhouse', { title: r.data.title, company: (!thirdParty && r.data.company_name) || companyFromSlug(board.replace(/third-?party(board)?|board$/gi, '')), location: r.data.location?.name, description, needsCheck: thirdParty });
          }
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
          if (r.status === 200 && r.data?.content) return ok('greenhouse', { title: r.data.title, company: r.data.company_name || companyFromHost(host), location: r.data.location?.name, description: await withPageSections(richToText(r.data.content), rawUrl) });
          // (2026-12-23) The board exists but not this job: it is closed (its page then shows the whole job list).
          if (r.status === 404) return { status: 'closed', source: 'greenhouse', message: 'This job is no longer open.' };
        }
        if (/[?&]error=true/.test(String(embed.url || ''))) return { status: 'closed', source: 'greenhouse', message: 'This job is no longer open.' };
      }
    }
    // Lever: the public postings API. (The HTML description is used: Lever's plain text can drop a paragraph.)
    if (/lever\.co$/.test(host) && parts.length >= 2) {
      const api = host.startsWith('jobs.eu.') ? 'api.eu.lever.co' : 'api.lever.co';
      const r = await fetchJson(`https://${api}/v0/postings/${encodeURIComponent(parts[0])}/${encodeURIComponent(parts[1])}`);
      if (r.status === 200 && r.data) {
        const d = r.data;
        const lists = (d.lists || []).map((l) => `${l.text}\n${richToText(l.content)}`).join('\n');
        return ok('lever', { title: d.text, company: await companyOf('lever', parts[0], d.hostedUrl || rawUrl), location: d.categories?.location, description: [d.openingPlain && !String(d.descriptionPlain || '').includes(d.openingPlain.slice(0, 80)) ? d.openingPlain : '', richToText(d.description) || d.descriptionPlain || '', lists, richToText(d.additional) || d.additionalPlain || '', d.salaryDescriptionPlain || richToText(d.salaryDescription)].join('\n'), workplaceType: d.workplaceType, employmentType: d.categories?.commitment });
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
          return ok('smartrecruiters', { title: r.data.name, company: r.data.company?.name || companyFromSlug(parts[0]), location: [r.data.location?.city, r.data.location?.country].filter(Boolean).join(', '), description: ['companyDescription', 'jobDescription', 'qualifications', 'additionalInformation'].map((k) => richToText(s[k]?.text)).filter(Boolean).join('\n') });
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
        // The careers site's own name ("Akamai Career Site" → "Akamai"), read once per site.
        const siteKey = `oracle:${u.hostname}:${oracle[1]}`;
        if (!companyNames.has(siteKey)) {
          const site = await fetchText(`https://${u.hostname}/hcmUI/CandidateExperience/en/sites/${encodeURIComponent(oracle[1])}/`);
          const name = (metaContent(site.text || '', 'og:site_name') || pageTitle(site.text || '')).replace(/\s*(career(s)? (site|portal|page)|careers?|jobs?|job (site|board))\s*$/i, '').trim();
          companyNames.set(siteKey, name && !PLACEHOLDER.test(name) && name.length <= 80 ? name : '');
        }
        const fromSite = companyNames.get(siteKey);
        const company = fromSite || (corporate.match(/^(?:at|about)\s+([A-Z][\w&.'\- ]{1,40}?)[,.:]/i) || [])[1] || '';
        return ok('oracle', { title: job.Title, company, location: job.PrimaryLocation, description: [job.ExternalDescriptionStr, job.ExternalResponsibilitiesStr, job.ExternalQualificationsStr].map(richToText).filter((t) => t.length > 3).concat(corporate).join('\n'), workplaceType: job.WorkplaceType, needsCheck: !fromSite });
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
    const plainText = htmlToText(r.text);
    if (looksBlocked(plainText)) return { status: 'needs_tab', source: 'page', message: 'This site blocked the reading: open it in a tab and use Get JD.' };
    if (CLOSED_NOTICE.test(plainText.slice(0, 2500))) return { status: 'closed', source: 'page', message: 'This job is no longer open.' };
    // (2026-12-22) A company page that shows its job in an embedded job board (an iframe of Greenhouse,
    // Lever, Workable, …): the job is read from that board's own job data. Only a job found there counts.
    if (!fromFrame) {
      for (const frameUrl of jobBoardFramesOf(r.text, r.url || rawUrl).slice(0, 2)) {
        const inFrame = await readJobLink(frameUrl, { ...options, ashbyBoards, companyNames, fromFrame: true }).catch(() => null);
        if (inFrame?.status === 'ok' && FRAME_SOURCES.has(inFrame.source)) return { ...inFrame, readFrom: frameUrl };
      }
    }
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
    if (text.length >= 800 && looksLikeJob(text)) {
      return ok('page-text', verifyJob({ title: '', description: text }, { url: rawUrl, titles, companies: [usableSite] }));
    }
    return { status: 'needs_tab', source: 'page', message: 'This page shows its job only in a browser: open it in a tab and use Get JD.' };
  }

  // For a page read in a browser tab (Bulk add's hidden tab), and plain pages: closed, blocked, a form, or a job?
  const looksClosed = (text) => (String(text).length < 1500 && CLOSED_WORDS.test(String(text))) || CLOSED_NOTICE.test(String(text).slice(0, 2500));
  const looksBlocked = (text) => String(text).length < 4000 && BLOCK_WORDS.test(String(text));
  const looksLikeForm = (text) => (String(text).match(FORM_WORDS) || []).length >= 3 && !/responsibilit|requirements|qualifications|what you['’]ll do|about the role|your profile|your tasks|we offer/i.test(String(text));
  // Page code or settings (a page's JSON) instead of words: never a job's text.
  const looksLikeCode = (text) => { const t = String(text).slice(0, 20000); return /^\s*[[{]/.test(t) || (t.match(/"[\w$-]+"\s*:/g) || []).length > 40; };
  const looksLikeJob = (text) => String(text).length >= 600 && !looksBlocked(text) && !looksLikeForm(text) && !looksLikeCode(text) && /(experience|requirements|responsibilities|qualifications|you will|what you|skills)/i.test(String(text));

  const api = { FRAME_SOURCES, cleanLinks, readJobLink, descriptionUrlOf, htmlToText, companyFromSlug, looksClosed, looksBlocked, looksLikeJob, verifyJob, visibleJobOf, withJobHeader, cleanLocation, jobBoardFramesOf, JOB_BOARD_FRAME_HOST, MAX_LINKS };
  root.__qtsBulkJobReader = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
