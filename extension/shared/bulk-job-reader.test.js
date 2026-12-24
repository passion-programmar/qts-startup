const assert = require('node:assert/strict');
const test = require('node:test');
const { cleanLinks, readJobLink, companyFromSlug, verifyJob, cleanLocation, MAX_LINKS } = require('./bulk-job-reader.js');

const LONG = 'You will build and run our cloud platform. Requirements: 5+ years of experience with AWS, Kubernetes and Terraform. '.repeat(5);
// A fake network: url → response. Anything else is a 404.
const net = (routes) => ({
  calls: [],
  async fetchJson(url) { this.calls.push(url); const r = routes[url]; return r ? { status: r.status ?? 200, data: r.data ?? r } : { status: 404, data: null }; },
  async fetchText(url) { this.calls.push(url); const r = routes[url]; return r ? { status: r.status ?? 200, text: r.text ?? '' } : { status: 404, text: '' }; },
});

test('pasted text becomes unique links: tracking tags dropped, duplicates and junk counted, at most 50', () => {
  const text = `see https://jobs.lever.co/acme/abc-123?utm_source=x&lever-source=LinkedIn,
  https://jobs.lever.co/acme/abc-123/  and https://jobs.ashbyhq.com/acme/0f1e/application
  https://jobs.ashbyhq.com/acme/0f1e#apply  javascript:alert(1)  https://user:pw@evil.test/x`;
  const r = cleanLinks(text);
  assert.deepEqual(r.urls, ['https://jobs.lever.co/acme/abc-123', 'https://jobs.ashbyhq.com/acme/0f1e']);
  assert.equal(r.duplicates.length, 2);
  assert.equal(r.invalid.length, 1);
  const many = cleanLinks(Array.from({ length: 60 }, (_, i) => `https://example.test/jobs/${i}`).join('\n'));
  assert.equal(many.urls.length, MAX_LINKS);
  assert.equal(many.tooMany, 10);
});

test('Ashby: one board call serves every job of that company; a missing job is closed', async () => {
  const n = net({ 'https://api.ashbyhq.com/posting-api/job-board/acme?includeCompensation=true': { jobs: [{ id: 'j1', title: 'Senior DevOps Engineer', location: 'Remote', descriptionPlain: LONG, workplaceType: 'Remote', employmentType: 'FullTime' }] } });
  const boards = new Map();
  const a = await readJobLink('https://jobs.ashbyhq.com/acme/j1', { ...n, fetchJson: n.fetchJson.bind(n), fetchText: n.fetchText.bind(n), ashbyBoards: boards });
  assert.equal(a.status, 'ok');
  assert.deepEqual({ title: a.job.title, company: a.job.company, location: a.job.location }, { title: 'Senior DevOps Engineer', company: 'Acme', location: 'Remote' });
  const b = await readJobLink('https://jobs.ashbyhq.com/acme/gone', { fetchJson: n.fetchJson.bind(n), fetchText: n.fetchText.bind(n), ashbyBoards: boards });
  assert.equal(b.status, 'closed');
  assert.equal(n.calls.filter((u) => u.includes('posting-api')).length, 1);
});

test('Greenhouse, Lever and Workable read title, company, location and the full description', async () => {
  const n = net({
    'https://boards-api.greenhouse.io/v1/boards/samsara/jobs/123': { title: 'Software Engineer II', company_name: 'Samsara', location: { name: 'Remote - US' }, content: `&lt;p&gt;${LONG}&lt;/p&gt;` },
    'https://api.lever.co/v0/postings/brillio-2/abc': { text: 'Full Stack Engineer', categories: { location: 'Boston', commitment: 'Full-time' }, descriptionPlain: LONG, lists: [{ text: 'Requirements', content: '<li>React</li>' }] },
    'https://apply.workable.com/api/v2/accounts/pavago/jobs/AB12': { title: 'Senior Backend Engineer', location: { city: '', country: 'Pakistan' }, description: `<p>${LONG}</p>`, requirements: '<p>Python</p>', benefits: '' },
    'https://apply.workable.com/api/v1/accounts/pavago': { name: 'Pavago' },
  });
  const opts = { fetchJson: n.fetchJson.bind(n), fetchText: n.fetchText.bind(n) };
  const gh = await readJobLink('https://job-boards.greenhouse.io/samsara/jobs/123', opts);
  assert.deepEqual([gh.status, gh.job.company, gh.job.location], ['ok', 'Samsara', 'Remote - US']);
  assert.ok(!gh.job.description.includes('<p>'), 'HTML is turned into plain text');
  const lever = await readJobLink('https://jobs.lever.co/brillio-2/abc', opts);
  assert.deepEqual([lever.status, lever.job.company, lever.job.employmentType], ['ok', 'Brillio', 'Full-time']);
  assert.match(lever.job.description, /Requirements\nReact/);
  const workable = await readJobLink('https://apply.workable.com/pavago/j/AB12/', opts);
  assert.deepEqual([workable.status, workable.job.company, workable.job.location], ['ok', 'Pavago', 'Pakistan']);
  const closed = await readJobLink('https://job-boards.greenhouse.io/samsara/jobs/999', opts);
  assert.equal(closed.status, 'closed');
});

test('other sites: JobPosting data first, else page text; login and browser-only sites need a tab', async () => {
  const ld = { '@type': 'JobPosting', title: 'Data Engineer', description: `<p>${LONG}</p>`, hiringOrganization: { name: 'Beta Corp' }, jobLocation: { address: { addressLocality: 'Berlin', addressCountry: 'DE' } } };
  const n = net({
    'https://careers.beta.test/jobs/7': { text: `<html><head><title>Data Engineer</title><script type="application/ld+json">${JSON.stringify(ld)}</script></head><body>x</body></html>` },
    'https://careers.gamma.test/role': { text: `<html><title>Platform Engineer - Gamma</title><body><h2>Responsibilities</h2><p>${LONG}</p><p>${LONG}</p></body></html>` },
    'https://careers.delta.test/app': { text: '<html><body><div id="root"></div></body></html>' },
  });
  const opts = { fetchJson: n.fetchJson.bind(n), fetchText: n.fetchText.bind(n) };
  const a = await readJobLink('https://careers.beta.test/jobs/7', opts);
  assert.deepEqual([a.status, a.source, a.job.title, a.job.company, a.job.location], ['ok', 'page-jobposting', 'Data Engineer', 'Beta Corp', 'Berlin, DE']);
  const b = await readJobLink('https://careers.gamma.test/role', opts);
  assert.deepEqual([b.status, b.source, b.job.title], ['ok', 'page-text', 'Platform Engineer - Gamma']);
  assert.equal((await readJobLink('https://careers.delta.test/app', opts)).status, 'needs_tab');
  assert.equal((await readJobLink('https://careers.delta.test/missing', opts)).status, 'closed');
  for (const url of ['https://www.linkedin.com/jobs/view/1', 'https://djinni.co/jobs/2-x/', 'https://acme.wd5.myworkdayjobs.com/en-US/careers/job/x']) {
    assert.equal((await readJobLink(url, opts)).status, 'needs_tab', url);
  }
  assert.equal(n.calls.some((u) => /linkedin|djinni|workday/.test(u)), false, 'never fetched');
});

test('a request with no answer is not a crash: a closed Greenhouse job stays "closed"', async () => {
  const fetchJson = async (url) => { if (url.includes('.eu.')) throw new Error('fetch failed'); return { status: 404, data: null }; };
  const r = await readJobLink('https://job-boards.greenhouse.io/webflow/jobs/8148362', { fetchJson, fetchText: async () => { throw new Error('fetch failed'); } });
  assert.equal(r.status, 'closed');
  const page = await readJobLink('https://careers.down.test/job/1', { fetchJson, fetchText: async () => { throw new Error('fetch failed'); } });
  assert.equal(page.status, 'needs_tab');
});

test('Ashby and Lever: the company name comes from the job page (read once per board), else the board name', async () => {
  const ld = (name) => `<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', title: 'x', description: 'y', hiringOrganization: { name } })}</script>`;
  const n = net({
    'https://api.ashbyhq.com/posting-api/job-board/newlantern?includeCompensation=true': { jobs: [{ id: 'a1', title: 'Platform Engineer', jobUrl: 'https://jobs.ashbyhq.com/newlantern/a1', descriptionPlain: LONG }, { id: 'a2', title: 'SRE', jobUrl: 'https://jobs.ashbyhq.com/newlantern/a2', descriptionPlain: LONG }] },
    'https://jobs.ashbyhq.com/newlantern/a1': { text: ld('New Lantern') },
    'https://api.lever.co/v0/postings/acronaviation/l1': { text: 'Cloud Engineer', hostedUrl: 'https://jobs.lever.co/acronaviation/l1', descriptionPlain: LONG, salaryDescriptionPlain: 'Salary: 100k-120k' },
    'https://jobs.lever.co/acronaviation/l1': { text: ld('Acron Aviation') },
  });
  const opts = { fetchJson: n.fetchJson.bind(n), fetchText: n.fetchText.bind(n), ashbyBoards: new Map(), companyNames: new Map() };
  assert.equal((await readJobLink('https://jobs.ashbyhq.com/newlantern/a1', opts)).job.company, 'New Lantern');
  assert.equal((await readJobLink('https://jobs.ashbyhq.com/newlantern/a2', opts)).job.company, 'New Lantern');
  assert.equal(n.calls.filter((u) => u.startsWith('https://jobs.ashbyhq.com/')).length, 1, 'one page read per board');
  const lever = await readJobLink('https://jobs.lever.co/acronaviation/l1', opts);
  assert.equal(lever.job.company, 'Acron Aviation');
  assert.match(lever.job.description, /Salary: 100k-120k/);
});

test('company from a board name', () => {
  assert.equal(companyFromSlug('acme-labs-2'), 'Acme Labs');
  assert.equal(companyFromSlug('Tools%20for%20Humanity'), 'Tools For Humanity');
});

test('BambooHR, Oracle, Dover and Comeet are read from their job data', async () => {
  const comeetPage = `<script>window.POSITION_DATA = ${JSON.stringify({ name: 'Senior Backend Engineer', company_name: 'Acclaim', location: { name: 'Remote' }, custom_fields: { details: [{ name: 'Description', value: `<p>${LONG}</p>` }, { name: 'Requirements', value: '<p>Go, Kafka</p>' }] } })};\n</script>`;
  const n = net({
    'https://acme.bamboohr.com/careers/99/detail': { result: { jobOpening: { jobOpeningName: 'Technical AI Developer', jobOpeningStatus: 'Open', description: `<p>${LONG}</p>`, location: { city: 'Riga', addressCountry: 'Latvia' }, employmentStatusLabel: 'Full-Time' } } },
    'https://acme.bamboohr.com/careers/company-info': { result: { name: 'Verve' } },
    'https://fa-x.fa.ocs.oraclecloud.com/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails?expand=all&onlyData=true&finder=ById;siteNumber=CX_1,Id=%22155216%22': { items: [{ Title: 'DevOps Engineer', PrimaryLocation: 'Poland', ExternalDescriptionStr: `<p>${LONG}</p>`, ExternalQualificationsStr: '<p>.</p>', CorporateDescriptionStr: 'At Zensar, we build things.' }] },
    'https://app.dover.com/api/v1/inbound/application-portal-job/6c0d04bb-ed23-4341-bb6a-d0d5fb475d97': { title: 'Full Stack Engineer', client_name: '3HRsome', active: true, user_provided_description: `<p>${LONG}</p>`, locations: [{ name: 'Europe' }], workplace_type: 'REMOTE' },
    'https://www.comeet.com/jobs/acclaim/CA.00B/senior-backend-engineer/73.071': { text: comeetPage },
  });
  const opts = { fetchJson: n.fetchJson.bind(n), fetchText: n.fetchText.bind(n) };
  const bamboo = await readJobLink('https://acme.bamboohr.com/careers/99?src=LinkedIn', opts);
  assert.deepEqual([bamboo.source, bamboo.job.title, bamboo.job.company, bamboo.job.location], ['bamboohr', 'Technical AI Developer', 'Verve', 'Riga, Latvia']);
  const oracle = await readJobLink('https://fa-x.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/155216', opts);
  assert.deepEqual([oracle.source, oracle.job.title, oracle.job.company, oracle.job.needsCheck], ['oracle', 'DevOps Engineer', 'Zensar', true]);
  assert.ok(!/^\.$/m.test(oracle.job.description), 'placeholder sections are left out');
  const dover = await readJobLink('https://jobs.dover.com/3hrsome/6c0d04bb-ed23-4341-bb6a-d0d5fb475d97', opts);
  assert.deepEqual([dover.source, dover.job.title, dover.job.company, dover.job.location], ['dover', 'Full Stack Engineer', '3HRsome', 'Europe']);
  const comeet = await readJobLink('https://www.comeet.com/jobs/acclaim/CA.00B/senior-backend-engineer/73.071', opts);
  assert.deepEqual([comeet.source, comeet.job.title, comeet.job.company], ['comeet', 'Senior Backend Engineer', 'Acclaim']);
  assert.match(comeet.job.description, /Requirements\nGo, Kafka/);
});

test('plain pages: the job title from share data or the main heading, the company from the site or address; checked against the job text', async () => {
  const body = `<h2>Responsibilities</h2><p>${LONG}</p><p>${LONG}</p>`;
  const n = net({
    'https://acme.teamtailor.com/jobs/1-devops': { text: `<title>Careers Homepage | Acme</title><meta property="og:title" content="Senior DevOps Engineer | Acme"><body><h1>Senior DevOps Engineer</h1>${body}</body>` },
    'https://careers.evotym.com/jobs/2': { text: `<title>ELEKS Vacancies: Lviv, Kyiv</title><meta property="og:site_name" content="Evotym"><body><h1>Site Reliability Engineer (Azure)</h1>${body}</body>` },
  });
  const opts = { fetchJson: n.fetchJson.bind(n), fetchText: n.fetchText.bind(n) };
  const a = await readJobLink('https://acme.teamtailor.com/jobs/1-devops', opts);
  assert.deepEqual([a.source, a.job.title, a.job.company, a.job.needsCheck], ['page-text', 'Senior DevOps Engineer', 'Acme', false]);
  const b = await readJobLink('https://careers.evotym.com/jobs/2', opts);
  assert.deepEqual([b.job.title, b.job.company], ['Site Reliability Engineer (Azure)', 'Evotym']);
});

test('a slogan heading is never the title: the role named in the tab and the job text wins; the menu before the job is dropped', async () => {
  const page = `<html><head><title>Software Engineer – Linux Systems & Cloud Platform - Allot Careers</title></head><body>
    <nav>Contact Us</nav><p>Allot Careers // open Position</p><h1>It’s good to be here</h1><p>Spain - Remote</p>
    <h2>Software Engineer – Linux Systems & Cloud Platform</h2><p>Position: Software Engineer – Linux Systems & Cloud Platform</p>
    <p>Who we are: Allot is a leader.</p><p>${LONG}</p><p>${LONG}</p></body></html>`;
  const n = net({ 'https://www.allot.com/careers/vacancy/E1.778': { text: page } });
  const r = await readJobLink('https://www.allot.com/careers/vacancy/E1.778', { fetchJson: n.fetchJson.bind(n), fetchText: n.fetchText.bind(n) });
  assert.deepEqual([r.job.title, r.job.company, r.job.needsCheck], ['Software Engineer – Linux Systems & Cloud Platform', 'Allot', false]);
  assert.match(r.job.description, /^Software Engineer – Linux Systems & Cloud Platform\n/);
  assert.doesNotMatch(r.job.description, /good to be here/);
});

test('checked jobs: no role-like title or a company only guessed from the link is marked; locations are cleaned', () => {
  const text = `About the team\n${LONG}`;
  const slogan = verifyJob({ title: 'Join us and grow', company: '', description: text }, { url: 'https://jobs.example.com/1', titles: [] });
  assert.equal(slogan.needsCheck, true);
  const linkOnly = verifyJob({ title: 'Cloud Engineer', company: '', description: `Cloud Engineer\n${LONG}` }, { url: 'https://buckhill.careers.hibob.com/jobs/8bc6' });
  assert.deepEqual([linkOnly.title, linkOnly.company, linkOnly.needsCheck], ['Cloud Engineer', 'Buckhill', true]);
  const named = verifyJob({ title: 'https://buckhill.careers.hibob.com/jobs/8bc6', company: '', description: `Cloud Engineer\nBuckhill builds apps.\n${LONG}` },
    { url: 'https://buckhill.careers.hibob.com/jobs/8bc6', titles: [{ value: 'Careers' }, { value: 'Cloud Engineer' }] });
  assert.deepEqual([named.title, named.company, named.needsCheck], ['Cloud Engineer', 'Buckhill', false]);
  // Workday: a local legal entity the address does not name is marked; the company's own name is not.
  const entity = verifyJob({ title: 'Site Reliability Engineer', company: 'Venafi EOOD', description: `Site Reliability Engineer\nVenafi EOOD\n${LONG}` }, { url: 'https://paloaltonetworks.wd5.myworkdayjobs.com/x/job/Sofia/SRE_1' });
  assert.deepEqual([entity.company, entity.needsCheck], ['Venafi EOOD', true]);
  const own = verifyJob({ title: 'SRE Engineer', company: 'Regnology Poland P.S.A', description: `SRE Engineer\n${LONG}` }, { url: 'https://regnology.wd103.myworkdayjobs.com/regnology/job/1' });
  assert.deepEqual([own.company, own.needsCheck], ['Regnology Poland P.S.A', false]);
  // Job sites are never the company: jobs.gem.com/<company>, DEV.BG (company unknown → check).
  const gem = verifyJob({ title: 'Staff Software Engineer', company: 'Gem', description: `Staff Software Engineer\nMotion is hiring.\n${LONG}` }, { url: 'https://jobs.gem.com/motion/am9i' });
  assert.deepEqual([gem.company, gem.needsCheck], ['Motion', false]);
  const devbg = verifyJob({ title: 'GenAI Engineer', company: 'DEV.BG', description: `GenAI Engineer\n${LONG}` }, { url: 'https://dev.bg/company/jobads/ict-strypes-genai-engineer-1' });
  assert.deepEqual([devbg.company, devbg.needsCheck], ['', true]);
  assert.equal(cleanLocation('Remote Job | Posted on 12/30/2024'), 'Remote');
  // (Seen on the Bulk add page, 2026-12-22) a form label is never the company; "&amp;" is decoded; a job
  // text that starts with its title gives the title when the page's own names do not.
  const label = verifyJob({ title: '', company: 'Company', location: 'UK Remote &amp; Travel', description: `Senior Software Developer (AI focused)\nRemote · Worldwide\nOverview\n${LONG}` },
    { url: 'https://apply.example.com/jobs/42', titles: [{ value: 'Careers' }] });
  assert.deepEqual([label.title, label.company, label.location], ['Senior Software Developer (AI focused)', 'Example', 'UK Remote & Travel']);
  assert.equal(label.needsCheck, true, 'the company is only the link\'s guess');
  assert.equal(cleanLocation('Berlin, DE'), 'Berlin, DE');
});

test('Greenhouse third-party boards: the company comes from the board, marked to check', async () => {
  const n = net({ 'https://boards-api.greenhouse.io/v1/boards/cloudbedsthirdpartyboard/jobs/5': { title: 'DevOps Engineer', company_name: 'Third-Party Job Posts', content: `<p>${LONG}</p>` } });
  const r = await readJobLink('https://job-boards.greenhouse.io/cloudbedsthirdpartyboard/jobs/5', { fetchJson: n.fetchJson.bind(n), fetchText: n.fetchText.bind(n) });
  assert.deepEqual([r.job.company, r.job.needsCheck], ['Cloudbeds', true]);
});

test('careers sites Manatal, careerpage.co, Loxo and eRecruiter: never their own brand as the company', async () => {
  const page = (site) => `<meta property="og:site_name" content="${site}"><h1>Cloud Engineer</h1><h2>Requirements</h2><p>${LONG}</p><p>${LONG}</p>`;
  const n = net({
    'https://customertimes.careers-page.com/jobs/b0': { text: page('Manatal') },
    'https://www.careers-page.com/humanit/job/3W': { text: page('Manatal') },
    'https://careerpage.co/gururo-private-limited/cloud-engineer-gu279': { text: page('Careerpage') },
    'https://archer-1.app.loxo.co/job/Mzg4': { text: page('Loxo') },
    'https://form.erecruiter.pl/form/8b8b': { text: page('eRecruiter') },
  });
  const opts = { fetchJson: n.fetchJson.bind(n), fetchText: n.fetchText.bind(n) };
  const company = async (url) => (await readJobLink(url, opts)).job.company;
  assert.equal(await company('https://customertimes.careers-page.com/jobs/b0'), 'Customertimes');
  assert.equal(await company('https://www.careers-page.com/humanit/job/3W'), 'Humanit');
  assert.equal(await company('https://careerpage.co/gururo-private-limited/cloud-engineer-gu279'), 'Gururo Private Limited');
  assert.equal(await company('https://archer-1.app.loxo.co/job/Mzg4'), 'Archer');
  const e = await readJobLink('https://form.erecruiter.pl/form/8b8b', opts);
  assert.deepEqual([e.job.company, e.job.needsCheck], ['', true]);
});

test('a company page with ?gh_jid= finds its real Greenhouse board; LinkedIn is always left to the Manager', async () => {
  const n = net({
    'https://boards.greenhouse.io/embed/job_app?token=4762430005': { text: '<a href="https://job-boards.greenhouse.io/embed/job_app?for=preciselyinternationaljobs&token=4762430005">x</a>' },
    'https://boards-api.greenhouse.io/v1/boards/preciselyinternationaljobs/jobs/4762430005': { title: 'Data Scientist', company_name: 'Precisely', content: `<p>${LONG}</p>` },
  });
  const opts = { fetchJson: n.fetchJson.bind(n), fetchText: n.fetchText.bind(n) };
  const r = await readJobLink('https://www.precisely.com/careers-and-culture/international-jobs/job?gh_jid=4762430005', opts);
  assert.deepEqual([r.status, r.job.title, r.job.company], ['ok', 'Data Scientist', 'Precisely']);
  const li = await readJobLink('https://www.linkedin.com/jobs/view/123', opts);
  assert.deepEqual([li.status, li.manualOnly], ['needs_tab', true]);
});

test('apply-form links are read from their job page; the link itself is kept', async () => {
  const { descriptionUrlOf } = require('./bulk-job-reader.js');
  assert.equal(descriptionUrlOf('https://ytec.jobs.personio.com/job/2930309/apply'), 'https://ytec.jobs.personio.com/job/2930309');
  assert.equal(descriptionUrlOf('https://dk.teamtailor.com/jobs/8582510-ai-llm-engineer/applications/new?utm_source=x'), 'https://dk.teamtailor.com/jobs/8582510-ai-llm-engineer?utm_source=x');
  assert.equal(descriptionUrlOf('https://archer-1.app.loxo.co/job/Mzg4/form?source_type=web'), 'https://archer-1.app.loxo.co/job/Mzg4?source_type=web');
  assert.equal(descriptionUrlOf('https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Remote/DevOps_R1/apply/applyManually'), 'https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Remote/DevOps_R1');
  assert.equal(descriptionUrlOf('https://careers.acme.test/jobs/42/apply'), 'https://careers.acme.test/jobs/42');
  assert.equal(descriptionUrlOf('https://jobs.lever.co/acme/123/apply'), '', 'Lever is read by its id');
  assert.equal(descriptionUrlOf('https://careers.acme.test/jobs/42'), '');
  const n = net({ 'https://ytec.jobs.personio.com/job/2930309': { text: `<meta property="og:title" content="Senior DevOps Engineer"><h2>Requirements</h2><p>${LONG}</p><p>${LONG}</p>` } });
  const r = await readJobLink('https://ytec.jobs.personio.com/job/2930309/apply', { fetchJson: n.fetchJson.bind(n), fetchText: n.fetchText.bind(n) });
  assert.deepEqual([r.status, r.job.title, r.readFrom], ['ok', 'Senior DevOps Engineer', 'https://ytec.jobs.personio.com/job/2930309']);
});

test('a company page with its job in an embedded job board (iframe) is read from that board', async () => {
  const n = net({
    'https://acme.example/careers/backend': { text: `<html><head><title>Careers | Acme</title></head><body><h1>Join Acme</h1><p>We are hiring.</p>
      <iframe id="grnhse_iframe" src="https://boards.greenhouse.io/embed/job_app?for=acme&amp;token=4321"></iframe></body></html>` },
    'https://boards-api.greenhouse.io/v1/boards/acme/jobs/4321': { title: 'Backend Engineer (Go)', company_name: 'Acme', location: { name: 'Berlin' }, content: `<p>${LONG}</p>` },
  });
  const r = await readJobLink('https://acme.example/careers/backend', { fetchJson: n.fetchJson.bind(n), fetchText: n.fetchText.bind(n) });
  assert.deepEqual([r.status, r.source, r.job.title, r.job.company, r.job.location, r.readFrom],
    ['ok', 'greenhouse', 'Backend Engineer (Go)', 'Acme', 'Berlin', 'https://boards.greenhouse.io/embed/job_app?for=acme&token=4321']);
});

test('judge test fixes: blocked pages, closed notices, forms, Oracle site name, link names, job sites and legal text', async () => {
  const body = `<p>${LONG}</p><p>${LONG}</p>`;
  const n = net({
    'https://hiringcafe.com/job/x': { text: '<html><title>Attention Required! | Cloudflare</title><body><h1>Sorry, you have been blocked</h1><p>You are unable to access hiringcafe.com. Cloudflare Ray ID: 123</p></body></html>' },
    'https://careers.carla.se/jobs/1-senior-frontend-engineer': { text: `<html><body><h1>Senior Frontend Engineer</h1><p>Jobbannonsen är inte längre aktiv</p>${body}</body></html>` },
    'https://justjoin.it/job-offer/billennium-senior-genai-engineer': { text: `<html><head><title>Senior GenAI Engineer – Python - Billennium</title></head><body><h1>Senior GenAI Engineer – Python</h1><p>Billennium</p>${body}</body></html>` },
    'https://irisai.factorial.com/job_posting/senior-ai-engineer-1': { text: `<html><head><title>Senior AI Engineer</title><meta property="og:site_name" content="Factorial"></head><body><h1>Senior AI Engineer</h1><p>At Iris.ai, we build agents.</p>${body}</body></html>` },
    'https://fa-x.fa.ocs.oraclecloud.com/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails?expand=all&onlyData=true&finder=ById;siteNumber=CX_1,Id=%223721%22': { items: [{ Title: 'DevSecOps Engineer', PrimaryLocation: 'Spain', ExternalDescriptionStr: `<p>${LONG}</p>` }] },
    'https://fa-x.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/': { text: '<html><head><meta property="og:site_name" content="Akamai Career Site"/><title>Akamai Career Site</title></head></html>' },
    'https://api.smartrecruiters.com/v1/companies/jobmobz1/postings/744000168309985': { name: 'Cloud Infrastructure Engineer', company: { name: 'Job Mobz' }, jobAd: { sections: { companyDescription: { text: '<p>About the Role: build platforms.</p>' }, jobDescription: { text: `<p>${LONG}</p>` } } } },
    'https://thecodest.recruitee.com/api/offers/data-engineer-8': { offer: { title: 'Data Engineer', company_name: 'Codest Ltd. Company No. 12590542, VAT number: GB363431020', description: `<p>${LONG}</p>` } },
  });
  const opts = { fetchJson: n.fetchJson.bind(n), fetchText: n.fetchText.bind(n) };
  assert.equal((await readJobLink('https://hiringcafe.com/job/x', opts)).status, 'needs_tab');
  assert.equal((await readJobLink('https://careers.carla.se/jobs/1-senior-frontend-engineer', opts)).status, 'closed');
  const jj = await readJobLink('https://justjoin.it/job-offer/billennium-senior-genai-engineer', opts);
  assert.deepEqual([jj.job.title, jj.job.company, jj.job.needsCheck], ['Senior GenAI Engineer – Python', 'Billennium', false]);
  const fa = await readJobLink('https://irisai.factorial.com/job_posting/senior-ai-engineer-1', opts);
  assert.deepEqual([fa.job.company, fa.job.needsCheck], ['Iris.ai', false]);
  const or = await readJobLink('https://fa-x.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/3721', opts);
  assert.deepEqual([or.job.title, or.job.company, or.job.needsCheck], ['DevSecOps Engineer', 'Akamai', false]);
  const sr = await readJobLink('https://jobs.smartrecruiters.com/jobmobz1/744000168309985-cloud-infrastructure-engineer', opts);
  assert.match(sr.job.description, /^About the Role: build platforms\./);
  const rc = await readJobLink('https://thecodest.recruitee.com/o/data-engineer-8', opts);
  assert.equal(rc.job.company, 'Codest Ltd.');
  // An application form is never a job's text; a blocked page is never a job.
  const { looksLikeJob, looksBlocked } = require('./bulk-job-reader.js');
  assert.equal(looksLikeJob(`Senior Backend Engineer\nThe fields marked with * are mandatory.\nSalutation *\nThis field is required\nUpload your CV\nPlease select\nYears of experience\n${'x '.repeat(400)}`), false);
  assert.equal(looksBlocked('Sorry, you have been blocked. You are unable to access example.com. Cloudflare Ray ID: 1'), true);
});

test('judge test round 2: closed Greenhouse jobs, not-found pages, code as text, tenant company names', async () => {
  const body = `<p>${LONG}</p><p>${LONG}</p>`;
  const n = net({
    // A company page whose Greenhouse job is gone: the board exists, the job does not.
    'https://www.spektrum-group.com/jobs?gh_jid=5059041101': { text: `<html><body><h1>Jobs</h1>${body}</body></html>` },
    'https://boards.greenhouse.io/embed/job_app?token=5059041101': { text: '<a href="https://job-boards.eu.greenhouse.io/embed/job_board?for=spektrum&error=true">list</a>' },
    'https://www.dropbox.jobs/en/jobs/8394046/x': { text: `<html><head><title>Page Not Found | Dropbox Careers</title></head><body><h1>Page Not Found</h1><p>Sorry, the page you requested could not be found</p>${body}</body></html>` },
    'https://www.aplitrak.com/?adid=abc': { text: `<html><body><p>This position is no longer open for applications</p><h1>Senior AI Software Engineer</h1>${body}</body></html>` },
    'https://jobs.ericsson.com/careers/job/1': { text: `<html><body><pre>{"themeOptions": {"customTheme": {${Array.from({ length: 60 }, (_, i) => `"k${i}": "v"`).join(', ')}}}, "requirements": "experience"}</pre></body></html>` },
    'https://nextaillabs.factorial.es/job_posting/senior-platform-engineer-1': { text: `<html><head><title>Senior Platform Engineer</title></head><body><h1>Senior Platform Engineer</h1><p>Nextail is a SaaS company for fashion retailers.</p>${body}</body></html>` },
  });
  const opts = { fetchJson: n.fetchJson.bind(n), fetchText: n.fetchText.bind(n) };
  assert.equal((await readJobLink('https://www.spektrum-group.com/jobs?gh_jid=5059041101', opts)).status, 'closed');
  assert.equal((await readJobLink('https://www.dropbox.jobs/en/jobs/8394046/x', opts)).status, 'closed');
  assert.equal((await readJobLink('https://www.aplitrak.com/?adid=abc', opts)).status, 'closed');
  assert.equal((await readJobLink('https://jobs.ericsson.com/careers/job/1', opts)).status, 'needs_tab');
  const nx = await readJobLink('https://nextaillabs.factorial.es/job_posting/senior-platform-engineer-1', opts);
  assert.deepEqual([nx.job.company, nx.job.needsCheck], ['Nextail', false]);
  // Workday: the company in the address, spelled as the job text has it, beats a local legal entity.
  const pan = verifyJob({ title: 'Senior Site Reliability Engineer', company: 'Venafi EOOD', description: `Senior Site Reliability Engineer\nAt Palo Alto Networks®, we protect our digital way of life.\n${LONG}` },
    { url: 'https://paloaltonetworks.wd5.myworkdayjobs.com/panwexternalcareers/job/Sofia/SRE_JR-1' });
  assert.deepEqual([pan.company, pan.needsCheck], ['Palo Alto Networks', false]);
  // A careers site's banner as its name ("Work at Chess.com!") gives the company inside it.
  const chess = verifyJob({ title: 'Software Engineer, ChessKid', company: '', description: `Software Engineer, ChessKid\nChess.com is the #1 chess site.\n${LONG}` }, { url: 'https://ats.rippling.com/chess/jobs/674e', companies: ['Work at Chess.com!'] });
  assert.deepEqual([chess.company, chess.needsCheck], ['Chess.com', false]);
});

test('fresh-jobs judge test: a company page\'s own sections after a Greenhouse job are kept; language labels leave company names', async () => {
  const lastLine = 'Fastidious approach to CRM hygiene and clear weekly sales forecasting.';
  const n = net({
    'https://boards-api.greenhouse.io/v1/boards/stripe/jobs/7576967': { title: 'Account Executive', company_name: 'Stripe', content: `<p>${LONG}</p><ul><li>${lastLine}</li></ul>` },
    'https://stripe.com/jobs/search?gh_jid=7576967': { text: `<html><body><nav>Products</nav><p>${LONG}</p><ul><li>${lastLine}</li></ul>
      <h2>In-office expectations</h2><p>Office-assigned Stripes spend at least 50% of the time in their local office.</p>
      <h2>Pay and benefits</h2><p>The annual US base salary range for this role is $312,000 - $468,000.</p>
      <a>Apply now</a><footer>Products and pricing</footer></body></html>` },
    'https://boards-api.greenhouse.io/v1/boards/wolt/jobs/1': { title: 'Backend Engineer', company_name: 'Wolt - English', content: `<p>${LONG}</p>` },
  });
  const opts = { fetchJson: n.fetchJson.bind(n), fetchText: n.fetchText.bind(n) };
  const st = await readJobLink('https://stripe.com/jobs/search?gh_jid=7576967', opts);
  assert.match(st.job.description, /In-office expectations[\s\S]*Pay and benefits[\s\S]*\$312,000/);
  assert.doesNotMatch(st.job.description, /Apply now|Products and pricing/);
  const wo = await readJobLink('https://job-boards.greenhouse.io/wolt/jobs/1', opts);
  assert.equal(wo.job.company, 'Wolt');
});

test('fresh-jobs round 2: the Lever HTML description is read (its plain text can drop a paragraph); the Ashby pay range is kept', async () => {
  const n = net({
    'https://api.lever.co/v0/postings/zoox/l1': { text: 'Data Scientist', hostedUrl: 'https://jobs.lever.co/zoox/l1', description: `<p>Intro one.</p><p>You'll develop the algorithms that run our robotaxi fleet.</p><p>${LONG}</p>`, descriptionPlain: `Intro one.\n${LONG}`, lists: [] },
    'https://jobs.lever.co/zoox/l1': { text: '<html></html>' },
    'https://api.ashbyhq.com/posting-api/job-board/openai?includeCompensation=true': { jobs: [{ id: 'o1', title: 'Research Engineer', jobUrl: 'https://jobs.ashbyhq.com/openai/o1', descriptionPlain: LONG, compensation: { compensationTierSummary: '$302K – $385K • Offers Equity' } }] },
  });
  const opts = { fetchJson: n.fetchJson.bind(n), fetchText: n.fetchText.bind(n) };
  assert.match((await readJobLink('https://jobs.lever.co/zoox/l1', opts)).job.description, /robotaxi fleet/);
  assert.match((await readJobLink('https://jobs.ashbyhq.com/openai/o1', opts)).job.description, /Compensation: \$302K – \$385K • Offers Equity$/);
});

test('pasted groups: headings ignored; the same job with tracking tags (origin, coref, applySourceOverride) counts once', () => {
  const c = cleanLinks('AI / ML (2)\nhttps://jobs.deel.com/offsec/job-details/6b7c/application\nhttps://www.allot.com/careers/vacancy/E1.778?coref=1.11.p02\n\nGlobal (3)\nhttps://jobs.deel.com/offsec/job-details/6b7c/application?origin=98ad\nhttps://www.allot.com/careers/vacancy/E1.778\nhttps://careers.wisertech.com/job/Remote-DevOps-(Azure-&-K8s)/1358297357?applySourceOverride=LinkedIn');
  assert.deepEqual(c.urls, ['https://jobs.deel.com/offsec/job-details/6b7c/application', 'https://www.allot.com/careers/vacancy/E1.778', 'https://careers.wisertech.com/job/Remote-DevOps-(Azure-&-K8s)/1358297357']);
  assert.equal(c.duplicates.length, 2);
});
