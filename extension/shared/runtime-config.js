(function initRuntimeConfig(global) {
  if (global.__qtsRuntimeConfig) return;

  const DEFAULT_SERVER_URL = 'https://qts-job-system.vercel.app';
  const LOCAL_SERVER_URL = 'http://127.0.0.1:1027';
  const SERVER_URL_STORAGE_KEY = 'qtsServerUrl';
  const features = Object.freeze({
    getJd: true,
    geminiEvaluation: true,
    scanner: false,
    applicationAutomation: false,
    answerSafetyV1: false,
    answerSemanticV1: true,
    answerRepresentationsV1: true,
    answerIdentityV1: true,
    // The AI fills everything (2026-12-06): with Auto Apply's AI on, every box of the form goes to the AI and QTS
    // itself only uploads the PDFs. false: the code's rules, the profile and saved answers fill as before.
    aiFillsAll: true,
    textHighlights: true,
    pageExclusions: true,
    jobDetectionUrlRules: true,
  });

  function normalizeServerUrl(value) {
    let normalized = String(value || '').trim().replace(/\/+$/, '');
    if (!normalized) return DEFAULT_SERVER_URL;
    normalized = normalized.replace(/\/api\/health\/?$/i, '');
    normalized = normalized.replace(/\/api\/?$/i, '');
    normalized = normalized.replace(/\/+$/, '');
    try {
      const url = new URL(normalized);
      // Credentials and tokens may travel unencrypted only to this machine during local development.
      const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
      if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
        return DEFAULT_SERVER_URL;
      }
      url.username = '';
      url.password = '';
      return url.href.replace(/\/+$/, '');
    } catch {
      return DEFAULT_SERVER_URL;
    }
  }

  async function getServerUrl() {
    if (typeof chrome === 'undefined' || !chrome.storage?.local) {
      return DEFAULT_SERVER_URL;
    }
    const stored = await chrome.storage.local.get([SERVER_URL_STORAGE_KEY]);
    return normalizeServerUrl(stored[SERVER_URL_STORAGE_KEY]);
  }

  function getServerUrlForEnvironment(environment) {
    if (environment === 'hosting') return DEFAULT_SERVER_URL;
    if (environment === 'local') return LOCAL_SERVER_URL;
    throw new Error('Choose Hosting or Local before signing in.');
  }

  function getEnvironmentForServerUrl(value) {
    const url = new URL(normalizeServerUrl(value));
    return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ? 'local' : 'hosting';
  }

  async function getServerEnvironment() {
    return getEnvironmentForServerUrl(await getServerUrl());
  }

  function isFeatureEnabled(feature) {
    return features[feature] === true;
  }

  global.__qtsRuntimeConfig = Object.freeze({
    DEFAULT_SERVER_URL,
    LOCAL_SERVER_URL,
    SERVER_URL_STORAGE_KEY,
    features,
    normalizeServerUrl,
    getServerUrl,
    getServerUrlForEnvironment,
    getEnvironmentForServerUrl,
    getServerEnvironment,
    isFeatureEnabled,
  });
})(typeof self !== 'undefined' ? self : globalThis);
