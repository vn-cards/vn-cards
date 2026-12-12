// db.js: storage on this device (IndexedDB). Nothing here is sent anywhere.

import { APP } from './config.js';

/**
 * Every store the app keeps, and its key: a field name, or null for keys kept outside the record (kv).
 * Backups hold every store listed here (dump / load below), and js/io.js needs a check for each one before a
 * backup can be restored; a test fails if one is missing. Adding a store = add it here, raise DB_VERSION,
 * add its check in io.js.
 */
export const STORES = { kv: null, cards: 'id', states: 'id', log: 'id' };
export const DB_VERSION = 1;

const req2p = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });

/** A database by name: the app uses makeDb() (its own name); the tests use throwaway ones. */
export function makeDb(name = APP) {
  let dbp = null;

  function open() {
    if (dbp) return dbp;
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(name, DB_VERSION);
      req.onupgradeneeded = () => {
        const d = req.result;
        for (const [store, key] of Object.entries(STORES)) {
          if (!d.objectStoreNames.contains(store)) d.createObjectStore(store, key ? { keyPath: key } : undefined);
        }
      };
      req.onsuccess = () => {
        const d = req.result;
        d.onversionchange = () => { d.close(); dbp = null; }; // a newer version of the app needs to upgrade storage: let it
        resolve(d);
      };
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('Storage is blocked by another open copy of the app'));
    });
    return dbp;
  }

  /** Run fn(stores) in one transaction over the named stores; resolves after the transaction commits. */
  function tx(names, mode, fn) {
    const list = Array.isArray(names) ? names : [names];
    return open().then((d) => new Promise((resolve, reject) => {
      const t = d.transaction(list, mode);
      const stores = Object.fromEntries(list.map((s) => [s, t.objectStore(s)]));
      const p = Promise.resolve(fn(Array.isArray(names) ? stores : stores[names]));
      p.catch(() => {}); // errors surface through the transaction handlers below
      t.oncomplete = () => resolve(p);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('Storage transaction aborted'));
    }));
  }

  return {
    name,
    put: (store, rec) => tx(store, 'readwrite', (s) => req2p(s.put(rec))),
    get: (store, key) => tx(store, 'readonly', (s) => req2p(s.get(key))),
    all: (store) => tx(store, 'readonly', (s) => req2p(s.getAll())).then((l) => l || []),
    del: (store, key) => tx(store, 'readwrite', (s) => req2p(s.delete(key))),
    /** Several writes that belong together, in one transaction: [{ store, put: record } or { store, del: key }]. */
    batch(ops) {
      const names = [...new Set(ops.map((o) => o.store))];
      if (!names.length) return Promise.resolve();
      return tx(names, 'readwrite', (s) => Promise.all(ops.map((o) => req2p('del' in o ? s[o.store].delete(o.del) : s[o.store].put(o.put)))));
    },
    async getKv(key, fallback = null) {
      const v = await tx('kv', 'readonly', (s) => req2p(s.get(key)));
      return v === undefined ? fallback : v;
    },
    setKv: (key, value) => tx('kv', 'readwrite', (s) => req2p(s.put(value, key))),

    /** Everything, for a backup: { store: [records] }, with kv as [key, value] pairs. */
    dump() {
      const names = Object.keys(STORES);
      return tx(names, 'readonly', async (s) => {
        const out = {};
        for (const n of names) {
          if (STORES[n]) out[n] = await req2p(s[n].getAll());
          else {
            const [keys, values] = await Promise.all([req2p(s[n].getAllKeys()), req2p(s[n].getAll())]);
            out[n] = keys.map((k, i) => [k, values[i]]);
          }
        }
        return out;
      });
    },

    /** Put checked records back (from io.readBackup), all in one transaction: all of it lands or none. Same keys are replaced. */
    load(stores) {
      const names = Object.keys(STORES);
      return tx(names, 'readwrite', (s) => Promise.all(names.flatMap((n) => (stores[n] || []).map((r) => req2p(STORES[n] ? s[n].put(r) : s[n].put(r[1], r[0]))))));
    },

    /** Close and delete the whole database (the tests' throwaway ones). */
    async destroy() {
      if (dbp) { try { (await dbp).close(); } catch { /* never opened */ } dbp = null; }
      await req2p(indexedDB.deleteDatabase(name));
    },
  };
}

export const db = makeDb();
