// Yumeko › Rechenaufgaben für den Web Worker (Phase 1: nur technische Prüfung).
// Spätere Phasen tragen hier rechenintensive Aufgaben ein (z. B. Simulationen).
// Die gleichen Funktionen laufen ohne Worker-Unterstützung im Hauptthread (Ausweichlösung).
// Keine Lernlogik, keine Strategien.

export const JOBS = {
  /** Technische Verbindungsprüfung. */
  ping: (payload) => ({ pong: true, echo: payload ?? null })
};

export async function runJob(name, payload) {
  const job = JOBS[name];
  if (!job) throw new Error(`Unbekannte Rechenaufgabe: ${name}`);
  return job(payload);
}
