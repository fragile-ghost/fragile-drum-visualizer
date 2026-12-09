// Keeps files across a page refresh: the last chart and each chart's song audio, in IndexedDB.
// Every call resolves (null / false on failure), so the app keeps working when storage is off or full.
(function () {
  'use strict';
  const DB = 'pocket', STORE = 'files';
  let dbp = null;

  function open() {
    if (dbp) return dbp;
    dbp = new Promise((res) => {
      try {
        const req = window.indexedDB.open(DB, 1);
        req.onupgradeneeded = () => { req.result.createObjectStore(STORE); };
        req.onsuccess = () => res(req.result);
        req.onerror = () => res(null);
        req.onblocked = () => res(null);
      } catch (e) { res(null); }
    });
    return dbp;
  }

  function run(mode, fn) {
    return open().then((db) => new Promise((res) => {
      if (!db) return res(mode === 'readonly' ? null : false);
      try {
        const tx = db.transaction(STORE, mode);
        const req = fn(tx.objectStore(STORE));
        let out = null;
        if (req) req.onsuccess = () => { out = req.result; };
        tx.oncomplete = () => res(mode === 'readonly' ? (out === undefined ? null : out) : true);
        tx.onerror = tx.onabort = () => res(mode === 'readonly' ? null : false);
      } catch (e) { res(mode === 'readonly' ? null : false); }
    }));
  }

  const get = (key) => run('readonly', (s) => s.get(key));
  const put = (key, value) => run('readwrite', (s) => s.put(value, key));
  const del = (key) => run('readwrite', (s) => s.delete(key));

  window.PocketStore = { get, put, del };
})();
