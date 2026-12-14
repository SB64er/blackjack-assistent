// Yumeko › Learning Interface (Phase 1): Schnittstellen für zukünftige Lernfunktionen.
//
// Spätere Phasen registrieren hier ihre Lernmodule (z. B. Karten lernen, AI Table, Study).
// In Phase 1 ist KEIN Modul registriert: Alle Lernbereiche melden "nicht verfügbar", und die
// zugehörigen Bedienelemente im Lernzentrum bleiben deaktiviert.
//
// Vertrag eines Lernmoduls:
//   {
//     id: 'karten-basis',            // eindeutig
//     area: 'karten',                // einer von LEARNING_AREAS
//     version: '1.0.0',
//     title: 'Karten kennenlernen',
//     taskTypes: ['karten.lernen'],  // Aufgaben, die das Modul ausführen kann
//     workState: 'learning',         // Zustand während der Ausführung (STATES)
//     worker: false,                 // true = rechenintensiv, läuft über den Worker-Bridge
//     async run(task, api) { … }     // api: { signal, memory, log, checkpoint(), progress(), setState() }
//     progress() { return 0..100 }    // optional: messbarer Lernstand des Moduls (ab Phase 2)
//   }
import { WORK_STATES } from './state-manager.js';

/** Die Lernbereiche des Lernzentrums und wofür sie später zuständig sind. */
export const LEARNING_AREAS = Object.freeze({
  karten: { title: 'Karten', purpose: 'Spielkarten, Kartenwerte sowie Spieler- und Dealer-Hände mit einem oder mehreren Decks systematisch kennenlernen.' },
  table: { title: 'AI Table', purpose: 'Mit Sim-Geld gegen einen KI-Dealer spielen, Erfahrungen sammeln und Wissen überprüfen.' },
  study: { title: 'Study', purpose: 'Wissen aus YouTube-Links, Videos, Dokumenten und Texten aufnehmen und analysieren.' },
  brain: { title: 'Brain', purpose: 'Gespeichertes Wissen überprüfen, verknüpfen und daraus Strategieprofile entwickeln.' }
});

export function validateModule(m) {
  const errors = [];
  if (!m || typeof m !== 'object') return ['Kein Modul.'];
  if (!m.id || typeof m.id !== 'string') errors.push('id fehlt.');
  if (!LEARNING_AREAS[m.area]) errors.push(`Unbekannter Lernbereich: ${m.area}`);
  if (!Array.isArray(m.taskTypes) || !m.taskTypes.length) errors.push('taskTypes fehlt.');
  if (!WORK_STATES.has(m.workState)) errors.push('workState muss ein Arbeitszustand sein.');
  if (typeof m.run !== 'function') errors.push('run() fehlt.');
  return errors;
}

export class LearningInterface {
  constructor() {
    this.modules = new Map();     // id -> Modul
    this.byType = new Map();      // taskType -> Modul
    this._listeners = new Set();
  }

  onChange(fn) { this._listeners.add(fn); return () => this._listeners.delete(fn); }

  /** Lernmodul anmelden (spätere Phasen). Gibt eine Abmeldefunktion zurück. */
  register(mod) {
    const errors = validateModule(mod);
    if (errors.length) throw new Error(`Lernmodul ungültig: ${errors.join(' ')}`);
    if (this.modules.has(mod.id)) throw new Error(`Lernmodul ${mod.id} ist bereits angemeldet.`);
    for (const t of mod.taskTypes) if (this.byType.has(t)) throw new Error(`Aufgabentyp ${t} gehört schon zu ${this.byType.get(t).id}.`);
    const m = Object.freeze({ worker: false, version: '0.0.0', title: mod.id, ...mod });
    this.modules.set(m.id, m);
    for (const t of m.taskTypes) this.byType.set(t, m);
    this._emit();
    return () => this.unregister(m.id);
  }

  unregister(id) {
    const m = this.modules.get(id);
    if (!m) return false;
    this.modules.delete(id);
    for (const t of m.taskTypes) this.byType.delete(t);
    this._emit();
    return true;
  }

  moduleFor(taskType) { return this.byType.get(taskType) || null; }

  /** Gibt es für diesen Lernbereich mindestens ein Lernmodul? (Phase 1: immer nein) */
  isAvailable(area) {
    for (const m of this.modules.values()) if (m.area === area) return true;
    return false;
  }

  availability() {
    return Object.fromEntries(Object.keys(LEARNING_AREAS).map((a) => [a, this.isAvailable(a)]));
  }

  list() { return [...this.modules.values()].map(({ run, progress, ...info }) => info); }

  /**
   * Gesamter Lernfortschritt (0–100) aus den Modulen, die einen eigenen, messbaren Lernumfang
   * haben (Funktion progress()). Ohne solches Modul: 0.
   */
  progress() {
    const values = [];
    for (const m of this.modules.values()) {
      if (typeof m.progress !== 'function') continue;
      try { const p = Number(m.progress()); if (Number.isFinite(p)) values.push(Math.max(0, Math.min(100, p))); } catch { /* Modul noch nicht bereit */ }
    }
    return values.length ? Math.floor(values.reduce((a, b) => a + b, 0) / values.length) : 0;
  }

  _emit() { for (const fn of [...this._listeners]) { try { fn(); } catch (e) { console.error(e); } } }
}

