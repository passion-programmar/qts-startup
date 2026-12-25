// The visible job reader (2026-12-24): what a person sees of a job, as plain text. A hidden dialog's
// heading is not the title, a company shown only as its logo is read by name, "Show more" is opened,
// and a title outside the page's main region is kept. Synthetic page; nothing is read from the web.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const CHROME = [process.env.QTS_CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome'].find((p) => p && fs.existsSync(p));

const PAGE = `<html><head><title>Careers</title><meta property="og:site_name" content="Acme Careers"></head><body>
<header class="site-header"><a href="/" class="logo"><img src="/acme_logo_white.png" alt="Acme_Robotics_Logo_weiß"></a><a href="tel:1"><img alt="Call" src="/phone.svg"></a><nav><a href="/">Home</a><a href="/jobs">Jobs</a></nav></header>
<div role="dialog" style="display:none"><h1>Are You Still With Us?</h1><p>Your session will end.</p></div>
<section class="job-hero"><h1>Senior Platform Engineer<span style="display:none"> @ Acme</span></h1><p>Remote, Poland · Full time</p></section>
<main><div class="desc"><p>${'We build robots that help warehouses run safely and quickly. '.repeat(6)}</p>
<div id="more" style="display:none"><p>Requirements: five years with Kubernetes, Go and AWS. ${'Strong ownership and clear writing. '.repeat(4)}</p></div>
<button onclick="document.getElementById('more').style.display='block';this.remove()">Show more</button>
<a href="/jobs">See all jobs</a></div></main>
<footer>© 2011–2026. All rights reserved.</footer></body></html>`;

test('the visible job: shown text only, logo by name, Show more opened, title outside main kept', { skip: !CHROME, timeout: 60000 }, async () => {
  const browser = await require('puppeteer-core').launch({ executablePath: CHROME, headless: true, pipe: true });
  try {
    const page = await browser.newPage();
    await page.setContent(PAGE);
    await page.addScriptTag({ path: path.resolve('extension/shared/job-page-text.js') });
    const job = await page.evaluate(() => globalThis.__qtsReadVisibleJob());
    assert.equal(job.title, 'Senior Platform Engineer', 'the shown heading, not the hidden dialog or the hidden "@ Acme"');
    assert.deepEqual(job.logos, ['Acme Robotics'], 'the logo by its name; the phone icon is not a logo');
    assert.equal(job.text.split('\n')[0], 'Acme Robotics', 'the logo name leads the text');
    assert.match(job.text, /Requirements: five years with Kubernetes/, 'Show more was opened');
    assert.doesNotMatch(job.text, /Are You Still With Us/, 'hidden text is not read');
    assert.match(job.text, /Remote, Poland/, 'the job header outside <main> is kept');
    assert.ok(job.companies.includes('Acme Robotics') && job.companies.includes('Acme'), 'logo and site name ("Acme Careers" → "Acme") are candidates');
    assert.ok(!job.companies.some((c) => /rights|2011/.test(c)), 'no copyright noise');
  } finally {
    await browser.close();
  }
});
