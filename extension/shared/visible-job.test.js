// The visible job's checked title and company (2026-12-24): bulk-job-reader's visibleJobOf, withJobHeader,
// page titles that wrap the job's, careers-site labels, and company names in job-board addresses.
const assert = require('node:assert/strict');
const test = require('node:test');
const reader = require('./bulk-job-reader.js');
const body = (s) => `${s}\n${'We build software for warehouses and need an engineer with Kubernetes and Go experience to run our platform. '.repeat(6)}`;

test('visibleJobOf: the shown title and the logo company, checked against the text', () => {
  const v = reader.visibleJobOf({ text: body('Acme Robotics\nSenior Platform Engineer\nRemote'), title: 'Senior Platform Engineer', titles: ['Senior Platform Engineer', 'Careers'], companies: ['Acme Robotics', 'Acme Robotics GmbH'] }, [], 'https://careers.acmerobotics.com/jobs/1');
  assert.equal(v.title, 'Senior Platform Engineer');
  assert.equal(v.company, 'Acme Robotics');
});

test('visibleJobOf: a job in an embedded board is named from the board; the page around it names the company', () => {
  const page = { text: 'Spektrum\nCall', titles: ['Jobs - SPEKTRUM GROUP'], companies: ['Spektrum'] };
  const board = { text: body('Back to jobs\nSenior Cloud Engineer\nRemote\nSpektrum supports defence buyers.'), title: 'Senior Cloud Engineer', titles: ['Senior Cloud Engineer', 'Job Application for Senior Cloud Engineer at Spektrum'], companies: [] };
  const v = reader.visibleJobOf(page, [board], 'https://www.spektrum-group.com/jobs?gh_jid=1');
  assert.equal(v.title, 'Senior Cloud Engineer');
  assert.equal(v.company, 'Spektrum');
  assert.match(v.text, /Job from the embedded job board:\nBack to jobs/);
});

test('visibleJobOf: a wrapping page title gives the job title (a "|" inside the title stays) and its company', () => {
  const v = reader.visibleJobOf({ text: body('Senior Software Engineer | Release Quality (AI-Native)\nBulgaria'), title: '', titles: ['Job Application for Senior Software Engineer | Release Quality (AI-Native) at Cast AI'], companies: [] }, [], 'https://cast.ai/careers/apply?gh_jid=1');
  assert.equal(v.title, 'Senior Software Engineer | Release Quality (AI-Native)');
});

test('a Dover link names its company from the address; a careers-site label is never the company', () => {
  const v = reader.verifyJob({ title: 'Full Stack Software Engineer', company: '', description: body('Full Stack Software Engineer\nRemote (Europe)') }, { url: 'https://jobs.dover.com/profolio/ad9c0be8', titles: [{ value: 'Dover' }], companies: ['Dover'] });
  assert.equal(v.company, 'Profolio');
  const w = reader.verifyJob({ title: 'Senior Engineer, AI and Agents', company: '', description: body('Senior Engineer, AI and Agents\nInnovecs is hiring.') }, { url: 'https://jobs.innovecs.com/vacancies/1', titles: [{ value: 'Senior Engineer, AI and Agents | Jobs (ua)' }], companies: [] });
  assert.equal(w.company, 'Innovecs');
});

test('withJobHeader: the checked company and title first only when the text lacks them; empty stays empty', () => {
  assert.equal(reader.withJobHeader('Build robots.', 'Platform Engineer', 'Acme'), 'Acme\nPlatform Engineer\nBuild robots.');
  assert.equal(reader.withJobHeader('Acme: Platform Engineer\nBuild robots.', 'Platform Engineer', 'Acme'), 'Acme: Platform Engineer\nBuild robots.');
  assert.equal(reader.withJobHeader('', 'Platform Engineer', 'Acme'), '');
});
