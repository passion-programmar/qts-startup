// Saving ChatGPT's answer (saveGenerationAnswer in service-worker.js): a save with no reply in time
// is sent once more, so Generation never waits forever at "5/6 · Checking the answer".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'service-worker.js'), 'utf8').replace(/\r\n/g, '\n');
const start = source.indexOf('  async function saveGenerationAnswer(');
const end = source.indexOf('  // How long each part of one Generation job took', start);

function load(replies) {
  const calls = [];
  const context = vm.createContext({
    GENERATION_SAVE_TIMEOUT_MS: 30000,
    console: { warn() {} },
    workerApiRequest: async (method, apiPath, body, options) => {
      calls.push({ method, apiPath, body, options });
      return replies.shift();
    },
  });
  vm.runInContext(source.slice(start, end), context);
  return { save: context.saveGenerationAnswer, calls };
}

test('the answer is saved once, with a time limit, when QTS answers', async () => {
  const { save, calls } = load([{ success: true, status: 'completed' }]);
  const saved = await save('gen-1', 'text', { resume: {}, coverLetter: {} });
  assert.equal(saved.success, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].apiPath, '/api/extension/generation/complete');
  assert.equal(JSON.stringify(calls[0].body), JSON.stringify({ generationId: 'gen-1', responseText: 'text', responseJson: { resume: {}, coverLetter: {} } }));
  assert.equal(calls[0].options.timeoutMs, 30000);
});

test('a save with no reply in time is sent once more', async () => {
  const { save, calls } = load([
    { success: false, message: 'The QTS server did not answer in time.', _timedOut: true },
    { success: true, status: 'completed' },
  ]);
  assert.equal((await save('gen-1', 'text', {})).success, true);
  assert.equal(calls.length, 2);
});

test('a second save that finds the run already completed counts as saved', async () => {
  const { save } = load([
    { success: false, message: 'The QTS server did not answer in time.', _timedOut: true },
    { success: false, message: 'This Generation run was not found or was already completed.', _httpStatus: 404 },
  ]);
  const saved = await save('gen-1', 'text', {});
  assert.equal(saved.success, true);
  assert.equal(saved.savedEarlier, true);
});

test('a refused answer is not sent again (it goes to the correction follow-up)', async () => {
  const refused = { success: false, unusable: true, correctionRequired: true, _httpStatus: 422, message: 'bad JSON' };
  const { save, calls } = load([refused]);
  assert.equal(await save('gen-1', 'text', {}), refused);
  assert.equal(calls.length, 1);
});

test('two saves with no reply fail the job instead of waiting forever', async () => {
  const { save, calls } = load([
    { success: false, message: 'The QTS server did not answer in time.', _timedOut: true },
    { success: false, message: 'The QTS server did not answer in time.', _timedOut: true },
  ]);
  const saved = await save('gen-1', 'text', {});
  assert.equal(saved.success, false);
  assert.match(saved.message, /did not answer in time/);
  assert.equal(calls.length, 2);
});
