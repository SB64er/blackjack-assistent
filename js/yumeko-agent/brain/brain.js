// Yumeko › Brain System (Phase 4): zentrales Wissensmanagement.
//
// Brain ist KEIN zweiter Speicher: Es arbeitet auf Yumekos einem Gedächtnis (YumekoMemory,
// IndexedDB "bjassist-yumeko") und ergänzt es um
//   - Knowledge Manager:   elf Wissenskategorien über alle Gedächtnis-Einträge
//   - Knowledge Validation: Zustände New / Unverified / Verified / Conflict / Rejected – "Verified"
//                           nur mit nachvollziehbarem Prüfnachweis, nie wegen Herkunft/Wiederholung
//   - Knowledge Connections: nachvollziehbare Verbindungen (Store "links", ohne Duplikate)
//   - Conflict Detection:   Widersprüche erkennen, kennzeichnen, Herkunft dokumentieren
//   - Knowledge Retrieval:  gezielte Suche und Abruf für Oberfläche und andere Komponenten
//   - Knowledge History:    Änderungen/Korrekturen im Wissensverlauf (Store "journal")
//   - Knowledge Analyzer:   Aufgabe "brain.analysieren" (Integrität, Verbindungen, Konflikte)
import { Emitter } from '../../core/events.js';
import { VERIFICATION, CATEGORIES, KNOWLEDGE_STORES } from '../memory.js';
import { STATES } from '../state-manager.js';
import { LOG_TYPES } from '../activity-log.js';
import { buildConnections, findConflicts } from './knowledge-analyzer.js';

export const TASK_BRAIN = 'brain.analysieren';
export const BRAIN_META = 'brain';

/** Die elf Wissenskategorien des Knowledge Managers. */
export const KNOWLEDGE_KINDS = Object.freeze({
  karten: 'Kartenwissen',
  situationen: 'Spielsituationen',
  regeln: 'Spielregeln',
  erfahrungen: 'Spielerfahrungen',
  quellen: 'Lernquellen',
  strategien: 'Strategien',
  wahrscheinlichkeiten: 'Wahrscheinlichkeiten',
  erkenntnisse: 'Erkenntnisse',
  fehler: 'Fehler',
  korrekturen: 'Korrekturen',
  profile: 'Strategieprofile'
});

/** Die fünf Überprüfungszustände (Veraltet bleibt für ersetzte Einträge lesbar). */
export const VALIDATION_STATES = Object.freeze({
  new: 'New – neu aufgenommen',
  unverified: 'Unverified – nicht überprüft',
  verified: 'Verified – überprüft',
  conflict: 'Conflict – Widerspruch',
  rejected: 'Rejected – widerlegt',
  outdated: 'Veraltet – ersetzt'
});

/** Zulässige Prüfnachweise für "Verified". */
export const EVIDENCE_METHODS = Object.freeze(['recalculation', 'math', 'independent-simulation', 'strategy-test', 'round-check']);

/** Wissenskategorie eines Gedächtnis-Eintrags. */
export function kindOf(r) {
  const c = (r && r.content) || {};
  switch (r && r.category) {
    case 'strategy-profile': return 'profile';
    case 'source': return 'quellen';
    case 'experience': return 'erfahrungen';
    case 'correction': return c.kind === 'error' || c.kind === 'decision-error' ? 'fehler' : 'korrekturen';
    case 'insight': return c.kind === 'error-pattern' ? 'fehler' : 'erkenntnisse';
    case 'rule': return 'regeln';
    case 'strategy': return 'strategien';
    case 'situation': return 'situationen';
    default: break;
  }
  if (c.study) {
    const m = { regeln: 'regeln', mechanik: 'regeln', wahrscheinlichkeiten: 'wahrscheinlichkeiten', mathematik: 'wahrscheinlichkeiten', strategien: 'strategien', fehler: 'korrekturen', erfahrungen: 'erfahrungen', risiko: 'erkenntnisse', allgemein: 'erkenntnisse', spielerhaende: 'situationen', dealerhaende: 'situationen', karten: 'karten' };
    return m[c.studyCategory] || 'erkenntnisse';
  }
  if (r && r.category === 'dealer-hand' && c.kind === 'dd') return 'wahrscheinlichkeiten';
  return 'karten';
}

const norm = (s) => String(s == null ? '' : s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ß/g, 'ss');
const textOf = (r) => {
  const c = r.content;
  if (c == null) return '';
  if (typeof c === 'string') return c;
  return [c.title, c.name, c.text, c.label, c.unit, c.cell].filter(Boolean).join(' ');
};

export const linkId = (from, type, to) => `${from}>${type}>${to}`;

export class BrainSystem extends Emitter {
  static kindOf(r) { return kindOf(r); }

  constructor(agent) {
    super();
    this.agent = agent;
    this.meta = { id: BRAIN_META, lastAnalysis: null, links: 0, conflicts: 0, integrity: null, kinds: {} };
    this.loaded = false;
    this.live = { running: false, step: null };
    this._ready = null;
  }

  modules() {
    return [{
      id: 'brain-analyse', area: 'brain', version: '1.0.0', title: 'Wissen analysieren',
      taskTypes: [TASK_BRAIN], workState: STATES.ANALYZING, worker: false,
      run: (task, api) => this.run(task, api)
    }];
  }

  load() {
    if (!this._ready) this._ready = this._load();
    return this._ready;
  }

  async _load() {
    await this.agent.init();
    if (!this.agent.backend) return false;
    const m = await this.agent.backend.get('meta', BRAIN_META);
    if (m) this.meta = { ...this.meta, ...m };
    this.loaded = true;
    this.emit('change');
    return true;
  }

  get memory() { return this.agent.memory; }
  get backend() { return this.agent.backend; }

  // ---------- Knowledge Validation ----------

  /**
   * Überprüfungszustand setzen. "verified" nur mit Nachweis { method ∈ EVIDENCE_METHODS, note }.
   * Jede Änderung wird mit Grund im Wissensverlauf dokumentiert.
   */
  async setVerification(category, id, status, { reason, evidence = null, by = 'brain', content = undefined } = {}) {
    if (!VALIDATION_STATES[status]) throw new Error(`Unbekannter Überprüfungszustand: ${status}`);
    if (status === VERIFICATION.VERIFIED && (!evidence || !EVIDENCE_METHODS.includes(evidence.method))) {
      throw new Error('Wissen darf nur mit einem nachvollziehbaren Prüfnachweis als überprüft gelten.');
    }
    const rec = await this.memory.get(category, id);
    if (!rec) return null;
    const nextContent = content !== undefined ? content : rec.content;
    const c = evidence && nextContent && typeof nextContent === 'object' ? { ...nextContent, evidence: [...((nextContent.evidence || []).slice(-9)), { ...evidence, at: this.agent.now() }] } : nextContent;
    if (rec.verification === status && content === undefined && !evidence) return rec;
    return this.memory.update(category, id, { content: c, verification: status, reason: reason || null, by });
  }

  // ---------- Knowledge Connections ----------

  /** Verbindung speichern (gleiche Verbindung nur einmal). type: supports|contradicts|related|derived|uses|corrects */
  async link(from, to, type, reason = '', by = 'brain') {
    if (!from || !to || from === to || this.memory.readOnly) return null;
    const id = linkId(from, type, to);
    const old = await this.backend.get('links', id);
    const at = this.agent.now();
    const rec = { id, from, to, type, reason: String(reason || ''), by, createdAt: old ? old.createdAt : at, updatedAt: at };
    if (old && old.reason === rec.reason) return old;
    await this.backend.put('links', rec);
    return rec;
  }

  async unlink(from, to, type) {
    if (this.memory.readOnly) return;
    await this.backend.delete('links', linkId(from, type, to));
  }

  /** Alle Verbindungen eines Eintrags (beide Richtungen). */
  async linksOf(id) {
    const [a, b] = await Promise.all([this.backend.byIndex('links', 'from', id), this.backend.byIndex('links', 'to', id)]);
    return [...a, ...b].sort((x, y) => String(y.updatedAt).localeCompare(String(x.updatedAt)));
  }

  async linkCount() { try { return await this.backend.count('links'); } catch { return 0; } }

  // ---------- Knowledge Retrieval ----------

  /** Eintrag über seine ID finden (alle Bereiche). */
  async find(id) {
    for (const store of KNOWLEDGE_STORES) {
      const r = await this.backend.get(store, id);
      if (r) return r;
    }
    return null;
  }

  /**
   * Wissen durchsuchen. query: Text (alle Wörter müssen vorkommen); filter: { verification, kind, category, limit }
   */
  async search(query = '', { verification = null, kind = null, category = null, limit = 200 } = {}) {
    const words = norm(query).split(/\s+/).filter(Boolean);
    const out = [];
    const stores = category ? [CATEGORIES[category].store] : KNOWLEDGE_STORES;
    for (const store of stores) {
      for (const r of await this.backend.all(store)) {
        if (category && r.category !== category) continue;
        if (verification && r.verification !== verification) continue;
        if (kind && kindOf(r) !== kind) continue;
        if (words.length) {
          const hay = norm(`${r.id} ${textOf(r)} ${CATEGORIES[r.category] ? CATEGORIES[r.category].label : ''} ${KNOWLEDGE_KINDS[kindOf(r)]}`);
          if (!words.every((w) => hay.includes(w))) continue;
          const t = norm((r.content && (r.content.title || r.content.name)) || '');
          r._score = words.reduce((s, w) => s + (t.includes(w) ? 2 : 1), 0);
        } else r._score = 0;
        out.push(r);
      }
    }
    out.sort((a, b) => b._score - a._score || String(b.updatedAt).localeCompare(String(a.updatedAt)));
    return out.slice(0, limit).map((r) => { delete r._score; return r; });
  }

  /** Verifiziertes Wissen einer Kategorie (für andere Komponenten). */
  async verified(category, predicate = () => true) {
    return (await this.memory.list(category)).filter((r) => r.verification === VERIFICATION.VERIFIED && predicate(r));
  }

  /** Verlauf eines Eintrags: frühere Stände + Journal (Gründe). */
  async history(id) {
    const r = await this.find(id);
    const journal = await this.memory.journalFor(id);
    return { record: r, revisions: r ? (r.history || []) : [], journal, dropped: r ? (r.historyDropped || 0) : 0 };
  }

  /** Zusammenfassung je Wissenskategorie und Überprüfungszustand (genaue Zahlen). */
  async overview() {
    const kinds = Object.fromEntries(Object.keys(KNOWLEDGE_KINDS).map((k) => [k, 0]));
    const states = Object.fromEntries(Object.keys(VALIDATION_STATES).map((k) => [k, 0]));
    for (const store of KNOWLEDGE_STORES) {
      for (const r of await this.backend.all(store)) {
        kinds[kindOf(r)] += 1;
        if (r.verification in states) states[r.verification] += 1;
      }
    }
    return { kinds, states };
  }

  // ---------- Knowledge Analyzer (Aufgabe) ----------

  async analyze() {
    if (await this.openTask()) return false;
    if (this.agent.state.state === STATES.ERROR) await this.agent.clearError();
    await this.agent.tasks.create({ type: TASK_BRAIN, title: 'Wissen analysieren' });
    return true;
  }

  async openTask() {
    if (!this.agent.tasks) return null;
    return (await this.agent.tasks.open()).find((t) => t.type === TASK_BRAIN) || null;
  }

  async run(task, api) {
    await this.load();
    this.live = { running: true, step: 'Integrität prüfen' };
    this.emit('change');
    try {
      // 1. Schutz vor beschädigten Einträgen
      const integrity = await this.memory.checkIntegrity();
      await api.progress(15);
      if (api.signal.aborted) throw abortError();
      // 2. Alle Einträge lesen
      this.live.step = 'Zusammenhänge erkennen';
      this.emit('change');
      const records = [];
      for (const store of KNOWLEDGE_STORES) records.push(...(await this.backend.all(store)));
      const connections = buildConnections(records);
      let made = 0;
      for (let i = 0; i < connections.length; i++) {
        if (api.signal.aborted) throw abortError();
        const l = connections[i];
        if (await this.link(l.from, l.to, l.type, l.reason, 'analyzer')) made += 1;
        if (i % 200 === 199) await api.progress(15 + Math.round((i / connections.length) * 45));
      }
      await api.progress(60);
      // 3. Widersprüche erkennen und kennzeichnen
      this.live.step = 'Widersprüche prüfen';
      this.emit('change');
      const conflicts = findConflicts(records);
      for (const c of conflicts) {
        if (api.signal.aborted) throw abortError();
        await this.link(c.a, c.b, 'contradicts', c.reason, 'analyzer');
        for (const id of [c.a, c.b]) {
          const r = records.find((x) => x.id === id);
          if (r && r.verification !== VERIFICATION.CONFLICT && r.verification !== VERIFICATION.REJECTED && r.verification !== VERIFICATION.VERIFIED && r.verification !== VERIFICATION.OUTDATED) {
            await this.setVerification(r.category, r.id, VERIFICATION.CONFLICT, { reason: `Widerspruch erkannt: ${c.reason}`, by: 'analyzer' });
          }
        }
      }
      await api.progress(85);
      // 4. Zusammenfassung speichern
      await api.setState(STATES.SAVING);
      const ov = await this.overview();
      this.meta = { ...this.meta, lastAnalysis: this.agent.now(), links: await this.linkCount(), conflicts: ov.states.conflict, integrity, kinds: ov.kinds, states: ov.states };
      await this.backend.put('meta', this.meta);
      await api.log.add(LOG_TYPES.KNOWLEDGE, `Brain-Analyse: ${records.length} Einträge, ${connections.length} Zusammenhänge (${made} neu/aktualisiert), ${conflicts.length} Widersprüche, ${integrity.quarantined} beschädigte Einträge in Quarantäne.`, { connections: connections.length, conflicts: conflicts.length, quarantined: integrity.quarantined });
      return { records: records.length, connections: connections.length, conflicts: conflicts.length, quarantined: integrity.quarantined };
    } finally {
      this.live = { running: false, step: null };
      this.emit('change');
    }
  }
}

function abortError() { const e = new Error('Abgebrochen'); e.name = 'AbortError'; return e; }

/** Brain am gemeinsamen Agent anmelden (einmal pro App). */
export function installBrain(agent) {
  if (agent.brain) return agent.brain;
  const b = new BrainSystem(agent);
  agent.brain = b;
  for (const m of b.modules()) agent.learning.register(m);
  b.on('change', () => agent.requestRefresh());
  b.load().catch((err) => console.warn('[yumeko] Brain nicht geladen', err));
  return b;
}
