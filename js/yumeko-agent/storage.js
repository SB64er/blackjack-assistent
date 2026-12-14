// Yumeko › Speicher-Backends (Phase 1).
// Eigene IndexedDB-Datenbank "bjassist-yumeko", getrennt von der App-Datenbank "bjassist"
// (Spielarchiv, Simulationen, Echtgeld-Protokoll und das Gedächtnis der früheren KI bleiben
// dort unberührt). Ohne IndexedDB (z. B. privates Fenster) wird auf localStorage ausgewichen.
// Alle Backends haben dieselbe Schnittstelle, damit Memory, Task Manager, Activity Log und
// Strategy Storage nicht wissen müssen, wo gespeichert wird.
import { load, save } from '../core/store.js';

export const YUMEKO_DB_NAME = 'bjassist-yumeko';

// Struktur-Version der Datenbank (Bereiche und Indizes). Bei neuen Bereichen erhöhen und
// unten in DB_STRUCTURE eintragen. Bereiche werden nie entfernt, damit kein Wissen verloren geht.
export const YUMEKO_DB_VERSION = 2;
export const DB_STRUCTURE = [
  {
    version: 1,
    note: 'Phase 1: Agent Core (Gedächtnis, Erfahrungen, Lernquellen, Strategieprofile, Aufgaben, Aktivitäten)',
    stores: {
      meta: [],
      knowledge: ['category', 'updatedAt'],
      experiences: ['category', 'createdAt'],
      sources: ['category', 'updatedAt'],
      strategies: ['category', 'updatedAt'],
      tasks: ['status', 'createdAt'],
      activity: ['at']
    }
  },
  {
    version: 2,
    note: 'Phase 4–9: Wissensverbindungen, Wissensverlauf, Lernstatistik (AI Table), Quarantäne beschädigter Einträge',
    stores: {
      links: ['from', 'to'],
      journal: ['at', 'recordId'],
      stats: ['kind'],
      quarantine: ['at']
    }
  }
];
export const YUMEKO_STORES = [...new Set(DB_STRUCTURE.flatMap((s) => Object.keys(s.stores)))];

const reqP = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

function txDone(tx, result) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Speichern abgebrochen.'));
  });
}

class IdbBackend {
  constructor(db) {
    this.db = db;
    this.kind = 'indexeddb';
  }

  _os(store, mode = 'readonly') { return this.db.transaction(store, mode).objectStore(store); }
  all(store) { return reqP(this._os(store).getAll()); }
  get(store, id) { return reqP(this._os(store).get(id)).then((x) => x ?? null); }
  count(store) { return reqP(this._os(store).count()); }
  byIndex(store, index, value) { return reqP(this._os(store).index(index).getAll(value)); }
  countIndex(store, index, value) { return reqP(this._os(store).index(index).count(value)); }

  put(store, value) {
    const tx = this.db.transaction(store, 'readwrite');
    tx.objectStore(store).put(value);
    return txDone(tx, value);
  }

  putMany(store, values) {
    const tx = this.db.transaction(store, 'readwrite');
    const os = tx.objectStore(store);
    for (const v of values) os.put(v);
    return txDone(tx, values.length);
  }

  delete(store, id) {
    const tx = this.db.transaction(store, 'readwrite');
    tx.objectStore(store).delete(id);
    return txDone(tx);
  }

  deleteMany(store, ids) {
    const tx = this.db.transaction(store, 'readwrite');
    const os = tx.objectStore(store);
    for (const id of ids) os.delete(id);
    return txDone(tx, ids.length);
  }

  /** Nur die Schlüssel lesen (schnell, ohne Inhalte – z. B. zum Kürzen des Erfahrungsspeichers). */
  keys(store, index = null, value = undefined) {
    const os = this._os(store);
    const src = index ? os.index(index) : os;
    return reqP(index ? src.getAllKeys(value) : src.getAllKeys());
  }

  close() { try { this.db.close(); } catch { /* egal */ } }
}

/** Gleiche Schnittstelle im Arbeitsspeicher (Tests) oder mit localStorage (Ausweichlösung). */
export class MemoryBackend {
  constructor({ persist = null, prefix = 'yumeko.db.' } = {}) {
    this.kind = persist ? 'local' : 'memory';
    this.persist = persist; // { load(key, fallback), save(key, value) }
    this.prefix = prefix;
    this.data = new Map(YUMEKO_STORES.map((s) => [s, new Map()]));
    if (persist) {
      for (const s of YUMEKO_STORES) {
        const list = persist.load(prefix + s, []);
        if (Array.isArray(list)) for (const v of list) if (v && v.id != null) this.data.get(s).set(v.id, v);
      }
    }
  }

  _map(store) {
    const m = this.data.get(store);
    if (!m) throw new Error(`Unbekannter Speicherbereich: ${store}`);
    return m;
  }

  _save(store) {
    if (!this.persist) return;
    if (!this.persist.save(this.prefix + store, [...this._map(store).values()])) {
      const err = new Error('Speicher voll: Yumekos Gedächtnis konnte nicht gespeichert werden.');
      err.code = 'quota';
      throw err;
    }
  }

  async all(store) { return [...this._map(store).values()].map(clone); }
  async get(store, id) { const v = this._map(store).get(id); return v ? clone(v) : null; }
  async count(store) { return this._map(store).size; }
  async byIndex(store, index, value) { return (await this.all(store)).filter((v) => v[index] === value); }
  async countIndex(store, index, value) { return (await this.byIndex(store, index, value)).length; }
  async keys(store, index = null, value = undefined) {
    const list = [...this._map(store).values()];
    return (index ? list.filter((v) => v[index] === value) : list).map((v) => v.id);
  }
  async put(store, value) { this._map(store).set(value.id, clone(value)); this._save(store); return value; }
  async putMany(store, values) { for (const v of values) this._map(store).set(v.id, clone(v)); this._save(store); return values.length; }
  async delete(store, id) { this._map(store).delete(id); this._save(store); }
  async deleteMany(store, ids) { for (const id of ids) this._map(store).delete(id); this._save(store); return ids.length; }
  close() {}
}

export function clone(v) {
  return typeof structuredClone === 'function' ? structuredClone(v) : JSON.parse(JSON.stringify(v));
}

/** Yumekos Datenbank öffnen. Ohne IndexedDB: localStorage-Ausweichlösung. */
export async function openYumekoBackend({ indexedDB = globalThis.indexedDB, name = YUMEKO_DB_NAME } = {}) {
  if (!indexedDB) return new MemoryBackend({ persist: { load, save } });
  const open = (version) => new Promise((resolve, reject) => {
    const req = version ? indexedDB.open(name, version) : indexedDB.open(name);
    req.onupgradeneeded = () => {
      const d = req.result;
      const tx = req.transaction;
      // Nur Fehlendes anlegen – vorhandene Bereiche und Daten bleiben bei Updates erhalten.
      for (const step of DB_STRUCTURE) {
        for (const [store, indexes] of Object.entries(step.stores)) {
          const os = d.objectStoreNames.contains(store) ? tx.objectStore(store) : d.createObjectStore(store, { keyPath: 'id' });
          for (const ix of indexes) if (!os.indexNames.contains(ix)) os.createIndex(ix, ix, { unique: false });
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('Yumekos Datenbank ist in einem anderen Fenster geöffnet.'));
  });
  try {
    let db;
    try {
      db = await open(YUMEKO_DB_VERSION);
    } catch (err) {
      // Datenbank stammt von einer neueren App-Version: so öffnen, wie sie ist (nichts verändern).
      if (!err || err.name !== 'VersionError') throw err;
      db = await open(null);
    }
    // Öffnet eine neuere App-Version die Datenbank, gibt diese hier frei statt zu blockieren.
    db.onversionchange = () => db.close();
    return new IdbBackend(db);
  } catch (err) {
    console.warn('[yumeko] IndexedDB nicht verfügbar – Ausweichlösung localStorage', err);
    return new MemoryBackend({ persist: { load, save } });
  }
}
