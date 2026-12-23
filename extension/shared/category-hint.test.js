const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createCategoryHint, TICK_RATIO, BEST_FIT_COUNT } = require('./category-hint.js');

// Lists in the shape the skills route sends: the project's real lists file, split like the database stores it.
const file = JSON.parse(fs.readFileSync(path.join(__dirname, '../../scripts/data/category-technologies.json'), 'utf8'));
const lists = {
  version: 'test',
  // Name order (as the database returns them): the hint must not depend on it.
  categories: file.categories
    .map((c) => ({ name: c.category, skills: { subareas: c.subareas, workPhrases: c.workPhrases, titleWords: c.titleWords } }))
    .sort((a, b) => a.name.localeCompare(b.name)),
  shared: { shared: file.shared, aiAssistants: file.aiAssistants, everyday: file.everyday, ignore: file.ignore },
};
const hint = createCategoryHint(lists);
const person = (id, categoryName, ...titles) => ({ id, categoryName, titles: titles.map((title) => ({ title, years: 2 })) });
const pool = [
  person('cloud', 'DevOps / Cloud', 'Senior Cloud DevOps Engineer', 'DevOps Engineer', 'Cloud Engineer'),
  person('sre', 'DevOps / Cloud', 'Site Reliability Engineer', 'Systems Engineer'),
  person('k8s', 'DevOps / Cloud', 'Kubernetes Engineer', 'Automation Engineer'),
  person('ds', 'AI / ML', 'Data Scientist', 'Data Analyst'),
  person('cv', 'AI / ML', 'Computer Vision Engineer', 'Image Processing Engineer'),
  person('llm', 'AI / ML', 'Senior LLM Engineer', 'GenAI Engineer'),
  person('be', 'Backend', 'AI Solutions Architect', 'Software Engineer', 'Software Engineer'),
  person('fs', 'Full Stack', 'Senior Full-Stack Engineer', 'Full-Stack Software Engineer'),
  person('any', 'Global', 'Senior Software Engineer', 'Software Developer'),
];
const run = (title, description = '') => hint.hintForJob({ title, description }, pool);

test('the job title decides the category and sub-area', () => {
  const r = run('Senior AWS DevOps Engineer');
  assert.equal(r.category, 'DevOps / Cloud');
  assert.equal(r.subarea, 'Cloud Infrastructure & Architecture');
  assert.equal(r.ranked[0].id, 'cloud');
  assert.equal(run('Senior Data Scientist').subarea, 'Data Science');
  assert.equal(run('Senior Data Scientist').ranked[0].id, 'ds');
  assert.equal(run('Senior ML Research Engineer, Computer Vision').ranked[0].id, 'cv');
});

test('a vague title falls back to the JD technologies', () => {
  const jd = 'Requirements\nKubernetes, Helm, Terraform, Argo CD, Prometheus, Grafana, AWS EKS, Docker, GitOps and CI/CD pipelines.';
  assert.equal(run('Engineer III', jd).category, 'DevOps / Cloud');
  assert.equal(run('Engineer III', 'We sell shoes. Join our friendly team.'), null);
});

test('a Backend person with plain software titles beats other categories for a Backend job', () => {
  const r = run('Senior Backend Engineer');
  assert.equal(r.category, 'Backend');
  assert.equal(r.ranked[0].id, 'be');
  // Full Stack people are close neighbours of Backend jobs, so they are in the ranking.
  assert.ok(r.ranked.some((x) => x.id === 'fs'));
  assert.ok(!r.ranked.some((x) => x.id === 'cv'));
});

test('Global candidates fit any job', () => {
  assert.ok(run('Senior DevOps Engineer').ranked.some((x) => x.id === 'any'));
});

test('ticks: the 3 best fits always, plus anyone else within 10% of #1, with no limit', () => {
  assert.equal(TICK_RATIO, 0.9);
  assert.equal(BEST_FIT_COUNT, 3);
  for (const title of ['Senior AWS DevOps Engineer', 'Senior Backend Engineer', 'AI Agent Engineer', 'Cloud Engineer']) {
    const r = run(title);
    const top = r.ranked[0].score;
    assert.deepEqual(r.tickedIds.slice(0, 3), r.ranked.slice(0, 3).map((x) => x.id), title);
    assert.deepEqual(r.tickedIds, r.ranked.filter((x, i) => i < 3 || x.score >= top * 0.9).map((x) => x.id), title);
  }
  const ties = createCategoryHint(lists).hintForJob({ title: 'DevOps Engineer' }, ['a', 'b', 'c', 'd', 'e'].map((id) => person(id, 'DevOps / Cloud', 'DevOps Engineer')));
  assert.equal(ties.tickedIds.length, 5);
});

test('only the newest 4 titles count', () => {
  const old = person('old', 'AI / ML', 'Teacher', 'Teacher', 'Teacher', 'Teacher', 'Data Scientist');
  const r = createCategoryHint(lists).hintForJob({ title: 'Data Scientist' }, [old, person('ds', 'AI / ML', 'Data Scientist')]);
  assert.equal(r.ranked[0].id, 'ds');
});

test('no lists or no candidates means no hint', () => {
  assert.equal(createCategoryHint(null), null);
  assert.equal(createCategoryHint({ categories: [] }), null);
  assert.equal(hint.hintForJob({ title: 'DevOps Engineer' }, []), null);
});

test('the service worker loads the hint and the api worker allows the skills route', () => {
  const worker = fs.readFileSync(path.join(__dirname, '../background/service-worker.js'), 'utf8');
  assert.match(worker, /'\.\.\/shared\/category-hint\.js'/);
  assert.match(worker, /hinted\.tickedIds/);
  const api = fs.readFileSync(path.join(__dirname, 'api-worker.js'), 'utf8');
  assert.match(api, /get-jd\\\/skills/);
});

test('estimated skills: the job\'s technologies, one by one, move up the candidate whose titles show them', () => {
  // A plain "DevOps Engineer" job: the SRE and the Kubernetes engineer have the same title score; the job text
  // asks for Kubernetes tools, so the one whose titles show Kubernetes work comes first.
  const k8sJob = hint.hintForJob({ title: 'DevOps Engineer', description: 'Requirements: Kubernetes, Helm, ArgoCD and Kustomize in production. You will run our Kubernetes clusters with Helm and ArgoCD.' }, [
    person('sre', 'DevOps / Cloud', 'Site Reliability Engineer', 'DevOps Engineer'),
    person('k8s', 'DevOps / Cloud', 'Kubernetes Engineer', 'DevOps Engineer'),
  ]);
  assert.deepEqual(k8sJob.ranked.map((r) => r.id), ['k8s', 'sre']);
  const sreJob = hint.hintForJob({ title: 'DevOps Engineer', description: 'Requirements: Prometheus, Grafana, PagerDuty and incident response. You will own SLOs, alerting and on-call with Prometheus and Grafana.' }, [
    person('sre', 'DevOps / Cloud', 'Site Reliability Engineer', 'DevOps Engineer'),
    person('k8s', 'DevOps / Cloud', 'Kubernetes Engineer', 'DevOps Engineer'),
  ]);
  assert.deepEqual(sreJob.ranked.map((r) => r.id), ['sre', 'k8s']);
});
