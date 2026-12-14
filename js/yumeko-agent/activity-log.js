// Yumeko › Activity Log (Phase 1): Protokoll ihrer TATSÄCHLICHEN Aktivitäten.
// Es werden nur Ereignisse eingetragen, die wirklich passiert sind (z. B. Erstellung,
// Gedächtnis-Migration, Zustandswechsel, Aufgaben, Fehler). Keine erfundenen Lernschritte.
import { newId } from './memory.js';

export const LOG_LIMIT = 2000; // älteste Einträge werden darüber hinaus entfernt

export const LOG_TYPES = Object.freeze({
  CREATED: 'agent.created',
  STARTED: 'agent.started',
  MIGRATED: 'memory.migrated',
  STATE: 'state.changed',
  TASK: 'task',
  KNOWLEDGE: 'knowledge',
  STRATEGY: 'strategy',
  ERROR: 'error'
});

export class ActivityLog {
  constructor({ backend, now = () => new Date().toISOString(), limit = LOG_LIMIT } = {}) {
    this.backend = backend;
    this.now = now;
    this.limit = limit;
    this._listeners = new Set();
  }

  onChange(fn) { this._listeners.add(fn); return () => this._listeners.delete(fn); }

  /** Aktivität eintragen. Fehler beim Protokollieren stoppen den Agent nicht. */
  async add(type, message, data = null) {
    const entry = { id: newId('log'), at: this.now(), type, message: String(message), data };
    try {
      await this.backend.put('activity', entry);
      await this._prune();
    } catch (err) {
      console.warn('[yumeko] Aktivität nicht protokolliert', err);
      return null;
    }
    for (const fn of [...this._listeners]) { try { fn(entry); } catch (e) { console.error(e); } }
    return entry;
  }

  /** Neueste Einträge zuerst. */
  async recent(limit = 50) {
    const all = await this.backend.all('activity');
    all.sort((a, b) => String(b.at).localeCompare(String(a.at)) || String(b.id).localeCompare(String(a.id)));
    return all.slice(0, limit);
  }

  count() { return this.backend.count('activity'); }

  async _prune() {
    const n = await this.backend.count('activity');
    if (n <= this.limit) return;
    const all = await this.backend.all('activity');
    all.sort((a, b) => String(a.at).localeCompare(String(b.at)));
    for (const e of all.slice(0, n - this.limit)) await this.backend.delete('activity', e.id);
  }
}
