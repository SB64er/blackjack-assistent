// Yumeko › Rechenaufgaben für den Web Worker.
// Phase 1: technische Prüfung (ping). Phase 2: Card Learning Engine (Berechnen + unabhängig
// Prüfen einer Lerneinheit, Wiederholung gespeicherter Einträge). Phase 3: Study Learning Engine
// (Textanalyse und Wissensextraktion eines Textabschnitts).
// Die gleichen Funktionen laufen ohne Worker-Unterstützung im Hauptthread (Ausweichlösung).
// Keine Strategien.
import { learnUnit, compute, verify } from './karten/curriculum.js';
import { analyzeSegments } from './study/knowledge-extractor.js';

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
  'study.analyze': ({ segments }) => analyzeSegments({ segments })
};

export async function runJob(name, payload) {
  const job = JOBS[name];
  if (!job) throw new Error(`Unbekannte Rechenaufgabe: ${name}`);
  return job(payload);
}
