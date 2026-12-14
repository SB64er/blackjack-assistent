// Yumeko › Rechenaufgaben für den Web Worker.
// Phase 1: technische Prüfung (ping). Phase 2: Card Learning Engine (Berechnen + unabhängig
// Prüfen einer Lerneinheit, Wiederholung gespeicherter Einträge).
// Die gleichen Funktionen laufen ohne Worker-Unterstützung im Hauptthread (Ausweichlösung).
// Keine Strategien.
import { learnUnit, compute, verify } from './karten/curriculum.js';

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
  })
};

export async function runJob(name, payload) {
  const job = JOBS[name];
  if (!job) throw new Error(`Unbekannte Rechenaufgabe: ${name}`);
  return job(payload);
}
