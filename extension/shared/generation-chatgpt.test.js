const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function loadHelper() {
  const context = { globalThis: {} };
  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, 'generation-chatgpt.js'), 'utf8'),
    context,
  );
  return context.globalThis.__qtsGenerationChatGpt;
}

test('extracts the resume and cover letter JSON package', () => {
  const helper = loadHelper();
  const result = helper.extractJsonObject('```json\n{"resume":{"name":"A"},"coverLetter":{"body":"B"}}\n```');
  assert.equal(result.resume.name, 'A');
  assert.equal(result.coverLetter.body, 'B');
});

test('rejects JSON without both document objects', () => {
  const helper = loadHelper();
  assert.equal(helper.extractJsonObject('{"resume":{}}'), null);
  assert.equal(helper.extractJsonObject('ChatGPT wrote no JSON at all.'), null);
});

test('finds the package after commentary that itself contains braces', () => {
  const helper = loadHelper();
  const result = helper.extractJsonObject(
    'Here is the document package:\n```json\n{"resume":{"name":"A"},"coverLetter":{"body":"B"}}\n```\nUse {"resume":{}} only as a key list.',
  );
  assert.equal(result.resume.name, 'A');
  assert.equal(result.coverLetter.body, 'B');
});

test('reads a package split into two code blocks', () => {
  const helper = loadHelper();
  const result = helper.extractJsonObject(
    '```json\n{"resume":{"name":"A"}}\n```\n\n```json\n{"coverLetter":{"body":"B"}}\n```',
  );
  assert.equal(result.resume.name, 'A');
  assert.equal(result.coverLetter.body, 'B');
});

test('repairs raw line breaks inside JSON strings', () => {
  const helper = loadHelper();
  const result = helper.extractJsonObject(
    '{"resume":{"name":"A","summary":"first line\nsecond line"},"coverLetter":{"body":"B"}}',
  );
  assert.equal(result.resume.summary, 'first line\nsecond line');
});
test('repairs any raw control character inside a JSON string', () => {
  const helper = loadHelper();
  const result = helper.extractJsonObject(
    '{"resume":{"name":"A","summary":"one\u000Btwo"},"coverLetter":{"body":"B"}}',
  );
  assert.equal(result.resume.summary, 'one\u000Btwo');
});



test('ignores a copy-code label and invisible characters around the package', () => {
  const helper = loadHelper();
  const result = helper.extractJsonObject(
    '\u200B\nCopy code\n{"resume":{"name":"A"},"coverLetter":{"body":"B"}}\nCopy code',
  );
  assert.equal(result.resume.name, 'A');
});

test('the final package sort prefers clean V2 over a longer mixed package', () => {
  const helper = loadHelper();
  const clean = '{"resume":{"targetCompany":"A","applyJobTitle":"Engineer","name":"A","title":"T","contact":{"location":"C","email":"a@example.com","linkedin":"","phone":""},"summary":"Short","skills":[{"category":"C","items":"Python"}],"experience":[{"company":"X","location":"C","role":"Engineer","dates":"2020","bullets":["Built."]}],"education":[{"institution":"U","location":"C","degree":"BSc","field":"CS","dates":"2015"}]},"coverLetter":{"body":"B"}}';
  const mixed = '{"resume":{"targetCompany":"A","applyJobTitle":"Engineer","name":"A","title":"T","contact":{"location":"C","email":"a@example.com","linkedin":"","phone":""},"summary":"' + 'A much longer echoed summary. '.repeat(20) + '","skills":[{"category":"C","items":"Python"}],"experience":[],"education":[],"sections":[{"title":"Professional Summary","content":"Old echo"}]},"coverLetter":{"body":"B"}}';
  const result = helper.extractJsonObject(mixed + '\n' + clean);
  assert.equal('sections' in result.resume, false);
  assert.equal(result.resume.summary, 'Short');
  assert.ok(Array.isArray(result.resume.experience));
});

test('rejects a mixed V1/V2 resume echo when a complete V2 resume exists', () => {
  const helper = loadHelper();
  const result = helper.extractJsonObject(
    '```json\n{"resume":{"targetCompany":"A","applyJobTitle":"Engineer","name":"A","title":"T","contact":{},"summary":"S","skills":[{"category":"C","items":"Python"}],"experience":[],"education":[],"sections":[{"title":"Professional Summary","content":"S"}]},"coverLetter":{"body":"B"}}\n```\n'
    + '```json\n{"resume":{"targetCompany":"A","applyJobTitle":"Engineer","name":"A","title":"T","contact":{"location":"C","email":"a@example.com","linkedin":"","phone":""},"summary":"S","skills":[{"category":"C","items":"Python"}],"experience":[{"company":"X","location":"C","role":"Engineer","dates":"2020","bullets":["Built."]}],"education":[{"institution":"U","location":"C","degree":"BSc","field":"CS","dates":"2015"}]},"coverLetter":{"body":"B"}}\n```',
  );
  assert.ok(result.resume);
  assert.equal('sections' in result.resume, false);
  assert.ok(Array.isArray(result.resume.experience));
});

test('takes the complete package when ChatGPT repeats a partial object', () => {
  const helper = loadHelper();
  const result = helper.extractJsonObject(
    '{"resume":{"name":"A"},"coverLetter":{"body":"B"}}\nAnd again, briefly: {"resume":{"name":"A"}}',
  );
  assert.equal(result.coverLetter.body, 'B');
});

test('an empty output shape echoed before the answer does not win over the documents', () => {
  const helper = loadHelper();
  const shape = '{"resume":{"targetCompany":"","applyJobTitle":"","name":"","title":'
    + '"contact":{"location":"","email":"","linkedin":"","phone":""},"summary":"",'
    + '"skills":[{"category":"","items":""}],'
    + '"experience":[{"company":"","location":"","role":"","dates":"","bullets":[""]}],'
    + '"education":[{"institution":"","location":"","degree":"","field":"","dates":""}]},'
    + '"coverLetter":{"candidate":{"fullName":"","email":"","phone":"","location":"","linkedinUrl":""},'
    + '"targetRole":"","targetCompany":"","recipient":{"name":"","title":"","company":"","address":[]},'
    + '"subject":"","salutation":"","bodyParagraphs":[""],"closing":"","signatureName":""}}';
  const result = helper.extractJsonObject(
    `Here is the shape:\n\`\`\`json\n${shape}\n\`\`\`\nThe documents:\n`
    + '```json\n{"resume":{"name":"Real"},"coverLetter":{"body":"B"}}\n```',
  );
  assert.equal(result.resume.name, 'Real');
  assert.equal(result.coverLetter.body, 'B');
});

test('a brief résumé echoed before the answer does not replace the full one', () => {
  const helper = loadHelper();
  const result = helper.extractJsonObject(
    '```json\n{"resume":{"name":"Brief"}}\n```\n'
    + '```json\n{"resume":{"name":"Real","summary":"Full details here"}}\n```\n'
    + '```json\n{"coverLetter":{"body":"B"}}\n```',
  );
  assert.equal(result.resume.name, 'Real');
  assert.equal(result.resume.summary, 'Full details here');
  assert.equal(result.coverLetter.body, 'B');
});

test('repairs Markdown punctuation escapes copied from ChatGPT JSON', () => {
  const helper = loadHelper();
  const result = helper.extractJsonObject(
    '{"resume":{"name":"Matthew Rusu","summary":"Production \\*\\*LLM\\*\\* and \\*\\*RAG\\*\\* experience","contact":{"email":"matthew\\.rusu40\\@gmail.com"}},"coverLetter":{"body":"B"}}',
  );
  assert.equal(result.resume.name, 'Matthew Rusu');
  assert.equal(result.resume.summary, 'Production **LLM** and **RAG** experience');
  assert.equal(result.resume.contact.email, 'matthew.rusu40@gmail.com');
  assert.equal(result.coverLetter.body, 'B');
});
test("repairs single and double HTML-encoded ampersands", () => {
  const helper = loadHelper();
  for (const target of [
    "Senior Consultant Data &amp; Analytics",
    "Senior Consultant Data &amp;amp; Analytics",
  ]) {
    const result = helper.extractJsonObject(
      `{"resume":{"targetCompany":"A","applyJobTitle":"${target}","name":"Cristian Perdutu","title":"T","contact":{"location":"Iasi","email":"cristian@example.com","linkedin":"","phone":""},"summary":"S","skills":[{"category":"C","items":"Python"}],"experience":[{"company":"X","location":"C","role":"R","dates":"2020","bullets":["B"]}],"education":[{"institution":"U","location":"C","degree":"BSc","field":"CS","dates":"2015"}]},"coverLetter":{"candidate":{"fullName":"Cristian Perdutu","email":"cristian@example.com","phone":"","location":"Iasi","linkedinUrl":""},"targetRole":"${target}","targetCompany":"A","recipient":{"name":"Hiring Manager","title":"Hiring Manager","company":"A","address":[]},"subject":"S","salutation":"Dear","bodyParagraphs":["P"],"closing":"Kind regards","signatureName":"Cristian Perdutu"}}`,
    );
    assert.equal(result.resume.applyJobTitle, "Senior Consultant Data & Analytics");
    assert.equal(result.coverLetter.targetRole, "Senior Consultant Data & Analytics");
  }
});
test('repairs HTML entities in pasted document JSON', () => {
  const helper = loadHelper();
  const result = helper.extractJsonObject(
    '{"resume":{"name":"Cristian Perdutu","title":"Data &amp; Analytics","contact":{"email":"cristian\\.perdutu17\\@gmail.com"}},"coverLetter":{"body":"Senior Consultant Data &amp; Analytics","targetRole":"Senior Consultant Data &amp; Analytics"}}',
  );
  assert.equal(result.resume.title, 'Data & Analytics');
  assert.equal(result.resume.contact.email, 'cristian.perdutu17@gmail.com');
  assert.equal(result.coverLetter.body, 'Senior Consultant Data & Analytics');
  assert.equal(result.coverLetter.targetRole, 'Senior Consultant Data & Analytics');
});

test('repairs typographic quotes around keys and non-breaking spaces between tokens', () => {
  const helper = loadHelper();
  const typographic = helper.extractJsonObject(
    '{\u201Cresume\u201D:{\u201Cname\u201D:\u201CA\u201D},\u201CcoverLetter\u201D:{\u201Cbody\u201D:\u201CB\u201D}}',
  );
  assert.equal(typographic.resume.name, 'A');
  assert.equal(typographic.coverLetter.body, 'B');
  // Ordinary JSON keeps the typographic quotes that are its content.
  const content = helper.extractJsonObject(
    '{"resume":{"name":"A","summary":"He said \u201Chi\u201D"},"coverLetter":{"body":"B"}}',
  );
  assert.equal(content.resume.summary, 'He said \u201Chi\u201D');
  const spaced = helper.extractJsonObject(
    '{"resume":\u00A0{"name":"A"},\u00A0"coverLetter":{"body":"B"}}',
  );
  assert.equal(spaced.resume.name, 'A');
});

test('refuses a legacy server contract before a Generation prompt is sent', () => {
  const helper = loadHelper();
  for (const result of [null, {}, { resumeJsonVersion: 1 }, { resumeJsonVersion: '2' }]) {
    assert.match(helper.generationContractIssue(result), /outdated Generation contract/);
  }
  assert.equal(helper.generationContractIssue({ resumeJsonVersion: 2 }), '');
});

test('the real worker preparation stops on a legacy server and preserves a current server prompt', async () => {
  const helper = loadHelper();
  const source = fs.readFileSync(path.join(__dirname, '../background/service-worker.js'), 'utf8');
  const start = source.indexOf('      const started = await workerApiRequest(', source.indexOf('  async function runGenerationForTab('));
  const end = source.indexOf('      ensureGenerationIsActive(cancellationKey, cancellationToken);', start);
  assert.ok(start > 0 && end > start);
  const prepare = source.slice(start, end);
  for (const version of [undefined, 1, 2]) {
    const prompt = 'Manager instructions and protected V2 contract';
    const result = { success: true, generationId: '807bc8f8-64c3-4072-936a-598ffe85af8b', prompt, resumeJsonVersion: version };
    const context = vm.createContext({ self: { __qtsGenerationChatGpt: helper }, queuedJob: { id: 'job' }, workerApiRequest: async () => result, generationId: '' });
    const pending = vm.runInContext(`(async () => { ${prepare}; return generationPrompt; })()`, context);
    if (version === 2) assert.ok((await pending).endsWith(prompt));
    else await assert.rejects(pending, { name: 'GenerationSetupError' });
  }
});

test('Generation clears a composer only after confirmed generation', () => {
  const source = fs.readFileSync(path.join(__dirname, '../shared/chatgpt-composer-handoff.js'), 'utf8');
  assert.match(source, /clearComposerAfterConfirmedGeneration/);
  assert.match(source, /if \(!isGenerating\(\)\) return false/);
  assert.match(source, /sentCount < minimumSent/);
  assert.match(source, /return clearComposer\(editor\)/);
});

test('Generation send fallback stops after the task marker is sent', () => {
  const source = fs.readFileSync(path.join(__dirname, '../background/service-worker.js'), 'utf8');
  assert.match(source, /requiredCount > 0 && sentCount\(\) >= requiredCount/);
  assert.match(source, /countTaskMessages\?\.\(taskId\)/);
  assert.match(source, /method: 'already_sent'/);
  assert.match(source, /minimumSent: sentBefore \+ 1/);
  assert.match(source, /previous_generation_active/);
});

test('builds a task-specific prompt without asking ChatGPT to return transport metadata', () => {
  const helper = loadHelper();
  const id = '807bc8f8-64c3-4072-936a-598ffe85af8b';
  const prompt = helper.buildTaskPrompt('Return the document package.', id);
  assert.match(prompt, /^QTS_GENERATION_ID: 807bc8f8/);
  assert.match(prompt, /Do not include it in the output JSON/);
  assert.match(prompt, /new, independent job in the same conversation/);
  assert.match(prompt, /Ignore all earlier job-specific prompts and answers/);
  assert.match(prompt, /Return the document package\.$/);
});

test('Generation keeps the existing ChatGPT conversation for jobs within the tab limit', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../background/service-worker.js'), 'utf8');
  const start = source.indexOf('          const tabStillOpen = chatTab &&');
  const end = source.indexOf('          // Still in front while ChatGPT writes', start);
  assert.ok(start >= 0 && end > start);
  const queueStep = source.slice(start, end);
  const calls = [];
  const context = vm.createContext({
    chatTab: { id: 8, jobs: 1, url: 'https://chatgpt.com/g/manager-project' },
    queuedJob: { id: 'job-2' },
    // The tab shown before ChatGPT (renamed for Concurrent Generation).
    generationTabBefore: null,
    GENERATION_JOBS_PER_CHATGPT_TAB: 10,
    chrome: { tabs: { get: async id => ({ id }) } },
    showGenerationChatGptTab: async id => { calls.push(['show', id]); return 4; },
    // Showing a tab takes the lanes' turn (it never hides a tab that has just been sent).
    inGenerationSendTurn: (work) => work(),
    updateGenerationBrowserState: async state => calls.push(['state', state]),
    ensureChatGptReady: async id => calls.push(['ready', id]),
    acquireGenerationChatGptTab: async () => { throw new Error('must not open another tab'); },
    // Concurrent Generation: the step runs for one lane and records its timings.
    lane: 0,
    generationTimings: new Map([[0, {}]]),
    markGeneration: () => {},
  });
  await vm.runInContext(`(async () => { ${queueStep} })()`, context);
  assert.equal(context.chatTab.id, 8);
  assert.equal(context.chatTab.jobs, 1, 'a tab is counted only after the job is delivered');
  assert.deepEqual(calls.map(([type]) => type), ['show', 'state', 'ready']);
});

function loadCompleteReply(source, helper, snapshots) {
  const start = source.indexOf('      const completeGenerationReply = async');
  const end = source.indexOf('      // An answer QTS cannot use gets one follow-up', start);
  if (start < 0 || end <= start) throw new Error('completeGenerationReply not found in service-worker.js');
  const reads = { count: 0 };
  const context = vm.createContext({
    self: { __qtsGenerationChatGpt: helper },
    chatTab: { id: 7 },
    generationId: '807bc8f8-64c3-4072-936a-598ffe85af8b',
    cancellationKey: 'job',
    cancellationToken: 1,
    sleep: async () => {},
    ensureGenerationIsActive: () => {},
    scannerChatGptSnapshot: async () => {
      const text = snapshots[Math.min(reads.count, snapshots.length - 1)];
      reads.count += 1;
      return { text };
    },
  });
  const complete = vm.runInContext(
    `(async () => { ${source.slice(start, end)} return completeGenerationReply; })()`,
    context,
  );
  return { complete, reads };
}

test('a reply that is still arriving is read again before it is called unusable', async () => {
  const helper = loadHelper();
  const source = fs.readFileSync(path.join(__dirname, '../background/service-worker.js'), 'utf8');
  const { complete, reads } = loadCompleteReply(source, helper, [
    '{"resume":{"name":"A"},"coverLetter":{"body":"B"}}',
  ]);
  const settled = await (await complete)('{"resume":{"name":"A"');
  assert.equal(JSON.parse(settled).coverLetter.body, 'B');
  assert.equal(reads.count, 1);
});

test('a reply that already holds the package is used without another read', async () => {
  const helper = loadHelper();
  const source = fs.readFileSync(path.join(__dirname, '../background/service-worker.js'), 'utf8');
  const reply = '{"resume":{"name":"A"},"coverLetter":{"body":"B"}}';
  const { complete, reads } = loadCompleteReply(source, helper, ['']);
  assert.equal(await (await complete)(reply), reply);
  assert.equal(reads.count, 0);
});

test('a complete shorter answer replaces a longer broken one on the re-read', async () => {
  const helper = loadHelper();
  const source = fs.readFileSync(path.join(__dirname, '../background/service-worker.js'), 'utf8');
  const broken = '{"resume":{"name":"A","summary":"' + 'x'.repeat(400) + '"';
  const fixed = '{"resume":{"name":"A"},"coverLetter":{"body":"B"}}';
  const { complete, reads } = loadCompleteReply(source, helper, [fixed]);
  const settled = await (await complete)(broken);
  assert.equal(JSON.parse(settled).coverLetter.body, 'B');
  assert.equal(reads.count, 1);
});


test('keeps the root jobId the answer names, for the check when it is saved', () => {
  const helper = loadHelper();
  const id = '22222222-2222-4222-8222-222222222222';
  const result = helper.extractJsonObject(`{"jobId":"${id}","resume":{"name":"A"},"coverLetter":{"body":"B"}}`);
  assert.equal(result.jobId, id);
  assert.equal(result.resume.name, 'A');
  assert.equal(result.coverLetter.body, 'B');
  const without = helper.extractJsonObject('{"resume":{"name":"A"},"coverLetter":{"body":"B"}}');
  assert.equal('jobId' in without, false, 'an answer without jobId sends none (the server then says it is missing)');
});
