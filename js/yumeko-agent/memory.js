// Yumeko › Memory (Phase 1): dauerhaftes Gedächtnis.
//
// - Startet vollständig LEER. Es werden keine Strategien, kein Blackjack-Wissen und keine
//   künstlichen Erfahrungen hinterlegt.
// - Jeder Eintrag braucht eine Herkunft (origin). Wissen ohne Herkunft wird abgelehnt.
// - Einheitliches, versioniertes Eintragsformat (RECORD_SCHEMA) + Datenmigrationen
//   (MEMORY_MIGRATIONS), damit Yumeko bei App-Updates kein Wissen verliert.
// - Stammt das Gedächtnis von einer NEUEREN App-Version, wird es nur gelesen (readOnly),
//   damit eine ältere App nichts überschreibt.
import { clone } from './storage.js';

// Datenformat der Einträge. Bei Formatänderungen erhöhen und eine Migration eintragen.
export const MEMORY_SCHEMA_VERSION = 1;

/**
 * Migrationen des Eintragsformats: { from, to, note, migrate(record, store) -> record }.
 * Phase 1 hat noch keine (Format 1 ist das erste). Beispiel für später:
 *   { from: 1, to: 2, note: '…', migrate: (r) => ({ ...r, tags: r.tags || [] }) }
 */
export const MEMORY_MIGRATIONS = [];

/** Kategorien des Gedächtnisses und der Bereich (Store), in dem sie liegen. */
export const CATEGORIES = Object.freeze({
  card: { store: 'knowledge', label: 'Spielkarte und Kartenwert' },
  'card-combination': { store: 'knowledge', label: 'Kartenkombination' },
  'player-hand': { store: 'knowledge', label: 'Spielerhand' },
  'dealer-hand': { store: 'knowledge', label: 'Dealer-Hand' },
  situation: { store: 'knowledge', label: 'Spielsituation' },
  rule: { store: 'knowledge', label: 'Spielregel' },
  learned: { store: 'knowledge', label: 'Erlerntes Wissen' },
  insight: { store: 'knowledge', label: 'Erkenntnis' },
  correction: { store: 'knowledge', label: 'Fehler und Korrektur' },
  strategy: { store: 'knowledge', label: 'Strategie' },
  experience: { store: 'experiences', label: 'Spielerfahrung' },
  source: { store: 'sources', label: 'Lernquelle' },
  'strategy-profile': { store: 'strategies', label: 'Strategieprofil' }
});
export const KNOWLEDGE_STORES = ['knowledge', 'experiences', 'sources', 'strategies'];

/** Überprüfungsstatus eines Eintrags. */
export const VERIFICATION = Object.freeze({
  NEW: 'new',               // ab Phase 3: neu aufgenommen, Prüfung steht noch aus
  UNVERIFIED: 'unverified', // neu, noch nicht überprüft
  CONFLICT: 'conflict',     // ab Phase 3: widerspricht anderem Wissen (zur späteren Prüfung)
  VERIFIED: 'verified',     // überprüft und bestätigt
  REJECTED: 'rejected',     // überprüft und als falsch erkannt
  OUTDATED: 'outdated'      // durch neueres Wissen ersetzt
});
const VERIFICATION_VALUES = new Set(Object.values(VERIFICATION));

/** Herkunftsarten (woher Yumeko etwas weiss). */
export const ORIGIN_TYPES = Object.freeze(['karten', 'table', 'study', 'brain', 'review', 'user', 'system']);

/** Einheitliches Format eines Gedächtnis-Eintrags (zur Dokumentation und Prüfung). */
export const RECORD_SCHEMA = Object.freeze({
  id: 'Wissens-ID (eindeutig)',
  category: 'Kategorie (siehe CATEGORIES)',
  content: 'Inhalt (beliebige JSON-Daten)',
  origin: 'Herkunft { type, ref?, note? }',
  createdAt: 'Erstellungsdatum (ISO)',
  updatedAt: 'Letzte Aktualisierung (ISO)',
  verification: 'Überprüfungsstatus (siehe VERIFICATION)',
  revision: 'Versionsstand des Eintrags (1, 2, …)',
  schema: 'Datenformat-Version (MEMORY_SCHEMA_VERSION)',
  history: 'frühere Stände [{ revision, updatedAt, content, verification }]'
});

const nowIso = () => new Date().toISOString();
let seq = 0;
export function newId(prefix = 'y') {
  seq = (seq + 1) % 1e6;
  const rnd = globalThis.crypto && crypto.randomUUID ? crypto.randomUUID().slice(0, 8) : Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now().toString(36)}-${seq.toString(36)}-${rnd}`;
}

export class MemoryError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'MemoryError';
    this.code = code;
  }
}

/** Prüft einen Eintrag; liefert eine Fehlerliste (leer = gültig). */
export function validateRecord(r) {
  const errors = [];
  if (!r || typeof r !== 'object') return ['Kein Eintrag.'];
  if (!r.id || typeof r.id !== 'string') errors.push('Wissens-ID fehlt.');
  if (!CATEGORIES[r.category]) errors.push(`Unbekannte Kategorie: ${r.category}`);
  if (r.content === undefined) errors.push('Inhalt fehlt.');
  if (!r.origin || typeof r.origin !== 'object' || !ORIGIN_TYPES.includes(r.origin.type)) errors.push('Herkunft fehlt oder ist ungültig.');
  if (!r.createdAt || !r.updatedAt) errors.push('Datum fehlt.');
  if (!VERIFICATION_VALUES.has(r.verification)) errors.push('Überprüfungsstatus ungültig.');
  if (!Number.isInteger(r.revision) || r.revision < 1) errors.push('Versionsstand ungültig.');
  return errors;
}

export class YumekoMemory {
  /** @param {{ backend: object, now?: () => string }} opts */
  constructor({ backend, now = nowIso } = {}) {
    if (!backend) throw new Error('Yumeko Memory braucht einen Speicher.');
    this.backend = backend;
    this.now = now;
    this.readOnly = false;
    this.schemaVersion = MEMORY_SCHEMA_VERSION;
    this.createdAt = null;
    this.migrated = [];
    this._listeners = new Set();
  }

  get kind() { return this.backend.kind; }

  onChange(fn) { this._listeners.add(fn); return () => this._listeners.delete(fn); }
  _changed(detail) { for (const fn of [...this._listeners]) { try { fn(detail); } catch (e) { console.error('[yumeko] Listener', e); } } }

  /** Öffnet das Gedächtnis: Format prüfen, ggf. migrieren, Startdatum anlegen. */
  async open() {
    const meta = await this.backend.get('meta', 'memory');
    if (!meta) {
      this.createdAt = this.now();
      await this.backend.put('meta', { id: 'memory', schema: MEMORY_SCHEMA_VERSION, createdAt: this.createdAt, updatedAt: this.createdAt });
      return { created: true, migrated: [] };
    }
    this.createdAt = meta.createdAt || null;
    const stored = Number.isInteger(meta.schema) ? meta.schema : 1;
    if (stored > MEMORY_SCHEMA_VERSION) {
      // Neuere Daten: nichts verändern.
      this.readOnly = true;
      this.schemaVersion = stored;
      return { created: false, migrated: [], newer: true };
    }
    if (stored < MEMORY_SCHEMA_VERSION) await this._migrate(stored, meta);
    return { created: false, migrated: this.migrated };
  }

  async _migrate(from, meta) {
    let v = from;
    while (v < MEMORY_SCHEMA_VERSION) {
      const step = MEMORY_MIGRATIONS.find((m) => m.from === v);
      if (!step) throw new MemoryError(`Keine Migration von Format ${v} vorhanden.`, 'migration');
      for (const store of KNOWLEDGE_STORES) {
        const list = await this.backend.all(store);
        if (list.length) await this.backend.putMany(store, list.map((r) => ({ ...step.migrate(clone(r), store), schema: step.to })));
      }
      this.migrated.push({ from: step.from, to: step.to, note: step.note });
      v = step.to;
      await this.backend.put('meta', { ...meta, schema: v, updatedAt: this.now() });
    }
  }

  _guard() {
    if (this.readOnly) throw new MemoryError('Yumekos Gedächtnis stammt von einer neueren App-Version und ist schreibgeschützt.', 'readonly');
  }

  /**
   * Neues Wissen speichern. Wird erst von späteren Lernfunktionen aufgerufen.
   * @param {string} category  siehe CATEGORIES
   * @param {{ content: any, origin: {type:string, ref?:string, note?:string}, verification?: string, id?: string }} data
   */
  async add(category, { content, origin, verification = VERIFICATION.UNVERIFIED, id } = {}) {
    this._guard();
    const at = this.now();
    const record = {
      id: id || newId(category.slice(0, 3)),
      category,
      content: clone(content),
      origin: origin ? { ...origin } : null,
      createdAt: at,
      updatedAt: at,
      verification,
      revision: 1,
      schema: MEMORY_SCHEMA_VERSION,
      history: []
    };
    const errors = validateRecord(record);
    if (errors.length) throw new MemoryError(`Wissen nicht gespeichert: ${errors.join(' ')}`, 'invalid');
    const store = CATEGORIES[category].store;
    if (await this.backend.get(store, record.id)) throw new MemoryError(`Wissens-ID ${record.id} ist bereits vergeben.`, 'duplicate');
    await this.backend.put(store, record);
    this._changed({ type: 'add', category, id: record.id });
    return clone(record);
  }

  /** Eintrag aktualisieren: Versionsstand +1, früherer Stand kommt in die Historie. */
  async update(category, id, { content, verification, origin } = {}) {
    this._guard();
    const store = this._store(category);
    const old = await this.backend.get(store, id);
    if (!old) throw new MemoryError(`Eintrag ${id} nicht gefunden.`, 'missing');
    const next = {
      ...old,
      content: content === undefined ? old.content : clone(content),
      verification: verification || old.verification,
      origin: origin ? { ...origin } : old.origin,
      updatedAt: this.now(),
      revision: old.revision + 1,
      history: [...(old.history || []), { revision: old.revision, updatedAt: old.updatedAt, content: old.content, verification: old.verification }]
    };
    const errors = validateRecord(next);
    if (errors.length) throw new MemoryError(`Wissen nicht aktualisiert: ${errors.join(' ')}`, 'invalid');
    await this.backend.put(store, next);
    this._changed({ type: 'update', category, id });
    return clone(next);
  }

  /** Entfernen ist nur für spätere Korrekturen gedacht; es protokolliert der Aufrufer. */
  async remove(category, id) {
    this._guard();
    await this.backend.delete(this._store(category), id);
    this._changed({ type: 'remove', category, id });
  }

  async get(category, id) { return this.backend.get(this._store(category), id); }

  /** Einträge einer Kategorie (neueste zuerst). */
  async list(category, { limit = Infinity } = {}) {
    const list = await this.backend.byIndex(this._store(category), 'category', category);
    list.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    return Number.isFinite(limit) ? list.slice(0, limit) : list;
  }

  async count(category) { return this.backend.countIndex(this._store(category), 'category', category); }

  /** Anzahl Einträge je Kategorie und gesamt. */
  async stats() {
    const byCategory = {};
    let total = 0;
    for (const c of Object.keys(CATEGORIES)) {
      byCategory[c] = await this.count(c);
      total += byCategory[c];
    }
    return { total, byCategory };
  }

  _store(category) {
    const c = CATEGORIES[category];
    if (!c) throw new MemoryError(`Unbekannte Kategorie: ${category}`, 'category');
    return c.store;
  }

  /** Gesamtes Gedächtnis als JSON (für spätere Sicherung/Export). */
  async exportAll() {
    const out = { format: 'yumeko-memory', schema: this.schemaVersion, exportedAt: this.now(), stores: {} };
    for (const s of KNOWLEDGE_STORES) out.stores[s] = await this.backend.all(s);
    return out;
  }
}
