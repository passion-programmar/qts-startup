const assert = require('node:assert/strict');
const test = require('node:test');
const { cleanLinks, readJobLink, companyFromSlug, MAX_LINKS } = require('./bulk-job-reader.js');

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
  const n = net({ 'https://api.ashbyhq.com/posting-api/job-board/acme': { jobs: [{ id: 'j1', title: 'Senior DevOps Engineer', location: 'Remote', descriptionPlain: LONG, workplaceType: 'Remote', employmentType: 'FullTime' }] } });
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
    'https://api.ashbyhq.com/posting-api/job-board/newlantern': { jobs: [{ id: 'a1', title: 'Platform Engineer', jobUrl: 'https://jobs.ashbyhq.com/newlantern/a1', descriptionPlain: LONG }, { id: 'a2', title: 'SRE', jobUrl: 'https://jobs.ashbyhq.com/newlantern/a2', descriptionPlain: LONG }] },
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
