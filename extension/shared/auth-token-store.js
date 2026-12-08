// Keeps the Manager bearer token in the extension origin's IndexedDB. Unlike
// chrome.storage.local, content scripts running on web pages cannot read it.

(function initAuthTokenStore(global) {
  if (global.__qtsAuthTokenStore) return;

  const DB_NAME = 'qts-auth';
  const STORE_NAME = 'secrets';
  const TOKEN_KEY = 'authToken';
  const USER_KEY = 'sessionUser';

  function openDatabase() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Could not open extension token storage.'));
    });
  }

  async function runRequest(mode, createRequest) {
    const database = await openDatabase();
    try {
      return await new Promise((resolve, reject) => {
        const transaction = database.transaction(STORE_NAME, mode);
        const request = createRequest(transaction.objectStore(STORE_NAME));
        transaction.oncomplete = () => resolve(request.result);
        transaction.onerror = () => reject(transaction.error || new Error('Extension token storage failed.'));
        transaction.onabort = () => reject(transaction.error || new Error('Extension token storage was aborted.'));
      });
    } finally {
      database.close();
    }
  }

  global.__qtsAuthTokenStore = {
    async read() {
      const token = await runRequest('readonly', (store) => store.get(TOKEN_KEY));
      return typeof token === 'string' ? token : '';
    },
    async write(token) {
      await runRequest('readwrite', (store) => store.put(String(token || ''), TOKEN_KEY));
    },
    async clear() {
      await runRequest('readwrite', (store) => {
        store.delete(USER_KEY);
        return store.delete(TOKEN_KEY);
      });
    },
    // (2026-12-09) A copy of who signed in, next to the pass, so a lost "signed in" mark in
    // chrome.storage.local can be put back while the pass is still valid.
    async readUser() {
      const user = await runRequest('readonly', (store) => store.get(USER_KEY));
      return user && typeof user === 'object' ? user : null;
    },
    async writeUser(user) {
      await runRequest('readwrite', (store) => store.put(user ? { ...user } : null, USER_KEY));
    },
  };
})(typeof self !== 'undefined' ? self : globalThis);
