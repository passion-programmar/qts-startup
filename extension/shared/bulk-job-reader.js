// Bulk add (2026-12-22): reads a job link without opening a tab. Public job-board data first (Ashby,
// Greenhouse, Lever, Workable, SmartRecruiters, Recruitee), else the page's JobPosting data, else the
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
  // A board's address name as a company name: "acme-labs-2" → "Acme Labs".
  const companyFromSlug = (slug) => decodeURIComponent(String(slug || '')).replace(/[-_.]+\d*$/, '').replace(/[-_.]+/g, ' ').trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());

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
  async function readJobLink(rawUrl, { fetchJson: getJson, fetchText: getText, ashbyBoards = new Map(), companyNames = new Map() }) {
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
        title: String(job.title || '').replace(/\s+/g, ' ').trim().slice(0, 500),
        company: String(job.company || '').replace(/\s+/g, ' ').trim().slice(0, 500),
        location: String(job.location || '').trim().slice(0, 500),
        description: description.slice(0, MAX_DESCRIPTION),
        workplaceType: String(job.workplaceType || '').slice(0, 200),
        employmentType: String(job.employmentType || '').slice(0, 200),
      } };
    };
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
          if (r.status === 200 && r.data?.content) return ok('greenhouse', { title: r.data.title, company: r.data.company_name || companyFromSlug(board), location: r.data.location?.name, description: richToText(r.data.content) });
        }
        if (/greenhouse\.io$/.test(host)) return { status: 'closed', source: 'greenhouse', message: 'This job is no longer open.' };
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
    const ld = jobPostingFromLd(r.text);
    if (ld.text.length >= 400) return ok('page-jobposting', { ...ld, description: ld.text, title: ld.title || pageTitle(r.text), company: ld.company || companyFromSlug(host.split('.').slice(-2)[0]) });
    const text = htmlToText(r.text);
    if (text.length < 1500 && CLOSED_WORDS.test(text)) return { status: 'closed', source: 'page', message: 'This job is no longer open.' };
    if (text.length >= 800 && /(experience|requirements|responsibilities|qualifications|you will|what you|skills)/i.test(text)) {
      return ok('page-text', { title: pageTitle(r.text), company: companyFromSlug(host.split('.').slice(-2)[0]), description: text });
    }
    return { status: 'needs_tab', source: 'page', message: 'This page shows its job only in a browser: open it in a tab and use Get JD.' };
  }

  const api = { cleanLinks, readJobLink, htmlToText, companyFromSlug, MAX_LINKS };
  root.__qtsBulkJobReader = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
