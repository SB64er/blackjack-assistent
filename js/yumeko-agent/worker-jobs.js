// Yumeko › Rechenaufgaben für den Web Worker.
// Phase 1: technische Prüfung (ping). Phase 2: Card Learning Engine (Berechnen + unabhängig
// Prüfen einer Lerneinheit, Wiederholung gespeicherter Einträge). Phase 3: Study Learning Engine
// (Textanalyse und Wissensextraktion eines Textabschnitts). Phase 5–7: AI-Table-Simulation,
// unabhängige Prüfungen der Learning Engine, Strategietests und -vergleiche.
// Die gleichen Funktionen laufen ohne Worker-Unterstützung im Hauptthread (Ausweichlösung).
// Keine vorgefertigten Strategien: Entscheidungen kommen nur aus Yumekos eigenen Lerndaten.
import { learnUnit, compute, verify } from './karten/curriculum.js';
import { analyzeSegments } from './study/knowledge-extractor.js';
import { runRounds } from './table/blackjack-sim.js';
import { testStrategy, pairedCompare } from './strategy-engine/strategy-test.js';

export const JOBS = {
  /** Technische Verbindungsprüfung. */
  ping: (payload) => ({ pong: true, echo: payload ?? null }),

  /** Phase 2: Lerneinheit berechnen (Rechenweg A) und unabhängig prüfen (Rechenweg B). */
  'karten.unit': ({ key }) => learnUnit(key),

  /** Phase 2: Gespeicherte Einträge erneut nachrechnen und mit Rechenweg B prüfen. */
  'karten.review': ({ items }) => items.map(({ key, content }) => {
    const fresh = compute(key);
    const check = verify(key, content);
    const sameAsNow = JSON.stringify(fresh) === JSON.stringify(content);
    const errors = [...check.errors];
    if (!sameAsNow) errors.push('Gespeicherter Eintrag weicht von der neuen Berechnung ab.');
    return { key, ok: check.ok && sameAsNow, errors };
  }),

  /** Phase 3: Textabschnitt analysieren, relevantes Wissen erkennen und kategorisieren. */
  'study.analyze': ({ segments }) => analyzeSegments({ segments }),

  /** Phase 5: Runden am AI Table spielen (Entscheidungen nur aus sichtbaren Informationen). */
  'table.run': (p) => runRounds(p),

  /** Phase 6: Situation unabhängig prüfen – je Aktion eigene Startwerte, erste Entscheidung vorgegeben. */
  // Phase 10: comps = vorgegebene Startkarten (z. B. nur Drei-Karten-Hände für "ab drei Karten").
  'learning.verify': ({ rules, cell, actions, beliefs, cells, rounds, seed, comps = null }) => {
    const [state, up] = cell.split(':');
    const out = {};
    actions.forEach((a, i) => {
      const r = runRounds({ rules, rngState: (seed + i * 7919) >>> 0, policySpec: { kind: 'greedy', cells, beliefs }, rounds, bet: 1, scenarios: [{ state, up, comps: comps && comps.length ? comps : null }], firstAction: { [cell]: a }, keepRounds: false, cellStats: true });
      const x = r.cells[cell] && r.cells[cell][a];
      if (x) out[a] = x;
    });
    return out;
  },

  /** Phase 7: unabhängiger Strategietest und gepaarter Vergleich. */
  'strategy.test': (p) => testStrategy(p),
  'strategy.compare': (p) => pairedCompare(p)
};

export async function runJob(name, payload) {
  const job = JOBS[name];
  if (!job) throw new Error(`Unbekannte Rechenaufgabe: ${name}`);
  return job(payload);
}
