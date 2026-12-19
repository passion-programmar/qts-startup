const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function loadApiWorker(fetchImpl, { applicationAutomation = false } = {}) {
  const runtime = {
    __qtsRuntimeConfig: {
      features: {
        scanner: false,
        applicationAutomation,
      },
      getServerUrl: async () => 'https://qts.example.test',
    },
    __qtsAccountAuth: {
      getWorkerAuthToken: async () => 'worker-token',
    },
  };
  const context = vm.createContext({
    ...runtime,
    fetch: fetchImpl,
    chrome: {
      runtime: { sendMessage: async () => ({}) },
      storage: { local: { get: async () => ({}) } },
    },
    URL,
    URLSearchParams,
    AbortSignal,
    Uint8Array,
    Blob,
    btoa: (value) => Buffer.from(value, 'binary').toString('base64'),
  });
  context.self = context;
  const source = fs.readFileSync(path.join(__dirname, 'api-worker.js'), 'utf8');
  vm.runInContext(source, context, { filename: 'api-worker.js' });
  return context.__qtsApiWorker;
}

test('worker permits the supported Get JD save endpoint', async () => {
  const requests = [];
  const worker = loadApiWorker(async (url, options) => {
    requests.push({ url, options });
    return {
      ok: true,
      status: 200,
      json: async () => ({ success: true, savedCount: 1 }),
    };
  });

  const result = await worker.workerApiRequest(
    'POST',
    '/api/extension/get-jd/save',
    { profileIds: ['candidate-id'] },
  );

  assert.equal(result.success, true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://qts.example.test/api/extension/get-jd/save');
  assert.equal(requests[0].options.headers.Authorization, 'Bearer worker-token');
});

test('worker permits the authenticated Get JD duplicate check', async () => {
  const requests = [];
  const worker = loadApiWorker(async (url, options) => {
    requests.push({ url, options });
    return {
      ok: true,
      status: 200,
      json: async () => ({ success: true, exists: false }),
    };
  });

  const result = await worker.workerApiRequest(
    'POST',
    '/api/extension/get-jd/check',
    { job: { jobUrl: 'https://example.test/job', jobTitle: 'Engineer', company: 'Example' } },
  );

  assert.equal(result.success, true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://qts.example.test/api/extension/get-jd/check');
  assert.equal(requests[0].options.headers.Authorization, 'Bearer worker-token');
});

test('worker cancels a timed request when its workflow is stopped', async () => {
  let observedSignal;
  let markFetchStarted;
  const fetchStarted = new Promise((resolve) => { markFetchStarted = resolve; });
  const worker = loadApiWorker((_url, options) => {
    observedSignal = options.signal;
    markFetchStarted();
    return new Promise((resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
    });
  }, { applicationAutomation: true });
  const controller = new AbortController();
  const request = worker.workerApiRequest(
    'POST',
    '/api/extension/apply/answers',
    { attemptId: 'attempt-id', turns: [] },
    { timeoutMs: 5000, signal: controller.signal },
  );

  await fetchStarted;
  assert.ok(observedSignal);
  controller.abort();

  const result = await request;
  assert.equal(result.success, false);
  assert.equal(result.message, 'Cannot connect to the server.');
  assert.equal(observedSignal.aborted, true);
});

test('worker permits loading the signed-in manager candidate accounts', async () => {
  const requests = [];
  const worker = loadApiWorker(async (url, options) => {
    requests.push({ url, options });
    return {
      ok: true,
      status: 200,
      json: async () => ({ success: true, profiles: [] }),
    };
  });

  const result = await worker.workerApiRequest('GET', '/api/extension/get-jd/profiles');

  assert.equal(result.success, true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://qts.example.test/api/extension/get-jd/profiles');
  assert.ok(requests[0].options.headers.Authorization);
});

test('worker permits authenticated account/job listing with query parameters', async () => {
  const requests = [];
  const worker = loadApiWorker(async (url, options) => {
    requests.push({ url, options });
    return { ok: true, status: 200, json: async () => ({ success: true, accounts: [] }) };
  });
  const endpoint = '/api/extension/work-items?mode=generation&candidateId=11111111-1111-4111-8111-111111111111';
  assert.equal((await worker.workerApiRequest('GET', endpoint)).success, true);
  assert.equal(requests[0].url, 'https://qts.example.test' + endpoint);
  assert.equal(requests[0].options.headers.Authorization, 'Bearer worker-token');
});

test('worker permits manager extension feature and shared highlight requests', async () => {
  const requests = [];
  const worker = loadApiWorker(async (url, options) => {
    requests.push({ url, options });
    return {
      ok: true,
      status: 200,
      json: async () => ({ success: true, features: { canManageTextHighlights: true }, rules: [] }),
    };
  });

  const features = await worker.workerApiRequest('GET', '/api/extension/features/me');
  const rules = await worker.workerApiRequest('GET', '/api/extension/highlights');
  const updated = await worker.workerApiRequest(
    'PUT',
    '/api/extension/highlights/123e4567-e89b-42d3-a456-426614174000',
    { text: 'remote', textColor: '#111111', backgroundColor: '#ffff00' },
  );
  const exclusions = await worker.workerApiRequest('GET', '/api/extension/page-exclusions');
  const addedExclusion = await worker.workerApiRequest(
    'POST',
    '/api/extension/page-exclusions',
    { url: 'example.test/careers' },
  );
  const deletedExclusion = await worker.workerApiRequest(
    'DELETE',
    '/api/extension/page-exclusions/123e4567-e89b-42d3-a456-426614174000',
  );
  const jobDetectionRules = await worker.workerApiRequest('GET', '/api/extension/job-detection-url-rules');
  const addedJobDetectionRule = await worker.workerApiRequest(
    'POST',
    '/api/extension/job-detection-url-rules',
    { url: 'jobs.example.test/openings' },
  );
  const updatedJobDetectionRule = await worker.workerApiRequest(
    'PUT',
    '/api/extension/job-detection-url-rules/123e4567-e89b-42d3-a456-426614174000',
    { url: 'jobs.example.test/careers' },
  );
  const deletedJobDetectionRule = await worker.workerApiRequest(
    'DELETE',
    '/api/extension/job-detection-url-rules/123e4567-e89b-42d3-a456-426614174000',
  );
  const updatedExclusion = await worker.workerApiRequest(
    'PUT',
    '/api/extension/page-exclusions/123e4567-e89b-42d3-a456-426614174000',
    { url: 'example.test/careers' },
  );

  assert.equal(features.features.canManageTextHighlights, true);
  assert.deepEqual(rules.rules, []);
  assert.equal(updated.success, true);
  assert.equal(exclusions.success, true);
  assert.equal(addedExclusion.success, true);
  assert.equal(deletedExclusion.success, true);
  assert.equal(jobDetectionRules.success, true);
  assert.equal(addedJobDetectionRule.success, true);
  assert.equal(updatedJobDetectionRule.success, true);
  assert.equal(deletedJobDetectionRule.success, true);
  assert.equal(updatedExclusion.success, true);
  assert.equal(requests.length, 11);
  assert.equal(requests[0].url, 'https://qts.example.test/api/extension/features/me');
  assert.equal(requests[1].url, 'https://qts.example.test/api/extension/highlights');
  assert.equal(
    requests[2].url,
    'https://qts.example.test/api/extension/highlights/123e4567-e89b-42d3-a456-426614174000',
  );
  assert.equal(requests[3].url, 'https://qts.example.test/api/extension/page-exclusions');
  assert.equal(requests[4].url, 'https://qts.example.test/api/extension/page-exclusions');
  assert.equal(
    requests[5].url,
    'https://qts.example.test/api/extension/page-exclusions/123e4567-e89b-42d3-a456-426614174000',
  );
  assert.equal(requests[6].url, 'https://qts.example.test/api/extension/job-detection-url-rules');
  assert.equal(requests[7].url, 'https://qts.example.test/api/extension/job-detection-url-rules');
  assert.equal(
    requests[8].url,
    'https://qts.example.test/api/extension/job-detection-url-rules/123e4567-e89b-42d3-a456-426614174000',
  );
  assert.equal(
    requests[9].url,
    'https://qts.example.test/api/extension/job-detection-url-rules/123e4567-e89b-42d3-a456-426614174000',
  );
  assert.equal(
    requests[10].url,
    'https://qts.example.test/api/extension/page-exclusions/123e4567-e89b-42d3-a456-426614174000',
  );
  assert.ok(requests.every(({ options }) => options.headers.Authorization === 'Bearer worker-token'));
});

test('worker permits authenticated Generation endpoints', async () => {
  const requests = [];
  const worker = loadApiWorker(async (url, options) => {
    requests.push({ url, options });
    return {
      ok: true,
      status: 200,
      json: async () => ({ success: true, generationId: 'generation-id' }),
    };
  });

  const result = await worker.workerApiRequest(
    'POST',
    '/api/extension/generation/start',
    { job: { jobDescription: 'JD' } },
  );

  assert.equal(result.success, true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://qts.example.test/api/extension/generation/start');
  assert.equal(requests[0].options.headers.Authorization, 'Bearer worker-token');
});

test('a Generation request always has a time limit; other requests only when asked', async () => {
  const signals = [];
  const worker = loadApiWorker(async (_url, options) => {
    signals.push(options.signal);
    return { ok: true, status: 200, json: async () => ({ success: true }) };
  });
  await worker.workerApiRequest('POST', '/api/extension/generation/complete', { generationId: 'g' });
  await worker.workerApiRequest('GET', '/api/extension/get-jd/profiles');
  assert.ok(signals[0], 'the Generation request has an abort signal');
  assert.equal(signals[1], undefined);
});

test('a Generation request that is never answered gives up as timed out', async () => {
  const worker = loadApiWorker((_url, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
  }));
  const result = await worker.workerApiRequest('POST', '/api/extension/generation/complete', {}, { timeoutMs: 20 });
  assert.equal(result.success, false);
  assert.equal(result._timedOut, true);
  assert.equal(result.message, 'The QTS server did not answer in time.');
});

test('worker blocks unfinished API paths before making a request', async () => {
  const requests = [];
  const worker = loadApiWorker(async (...args) => {
    requests.push(args);
  });

  const result = await worker.workerApiRequest('GET', '/api/jobs/by-url');

  assert.equal(result.success, false);
  assert.equal(result.disabled, true);
  assert.equal(requests.length, 0);
});

test('worker explains when the deployed Get JD endpoint is missing', async () => {
  const worker = loadApiWorker(async () => ({
    ok: false,
    status: 404,
    json: async () => { throw new SyntaxError('HTML response'); },
  }));

  const result = await worker.workerApiRequest('POST', '/api/extension/get-jd/check', {
    job: { jobUrl: 'https://example.com/job', jobTitle: 'Engineer', company: 'Example' },
  });

  assert.equal(result.success, false);
  assert.equal(result._httpStatus, 404);
  assert.match(result.message, /does not have the Get JD check endpoint/i);
});

test('missing account/job listing and other endpoints do not report a Get JD error', async () => {
  const worker = loadApiWorker(async () => ({ ok: false, status: 404, json: async () => { throw new SyntaxError('HTML'); } }));
  const listing = await worker.workerApiRequest('GET', '/api/extension/work-items?mode=generation');
  assert.equal(listing._httpStatus, 404);
  assert.match(listing.message, /Account and job selection/);
  assert.doesNotMatch(listing.message, /Get JD/);
  const generation = await worker.workerApiRequest('POST', '/api/extension/generation/claim', {});
  assert.match(generation.message, /generation\/claim/);
  assert.doesNotMatch(generation.message, /Get JD/);
});

test('worker permits Custom, Custom URLs and applied clean-up endpoints', async () => {
  const urls = [];
  const worker = loadApiWorker(async (url) => {
    urls.push(url);
    return { ok: true, status: 200, json: async () => ({ success: true }) };
  });
  for (const path of [
    '/api/extension/custom',
    '/api/extension/get-jd/applied-cleanup',
    '/api/extension/auto-apply-custom-urls',
    '/api/extension/auto-apply-custom-urls/0b6f1c2e-1d2a-4c8e-9f00-123456789abc',
  ]) {
    const result = await worker.workerApiRequest('POST', path, {});
    assert.equal(result.disabled, undefined, path);
  }
  assert.equal(urls.length, 4);
});
