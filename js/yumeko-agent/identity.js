// Yumeko › Identity (Phase 1, ab App 0.12.0): Identität und Version des AI Agents.
// Fest im Code, nicht im Gedächtnis: Die Identität ist kein erlerntes Wissen.
// AGENT_VERSION wird bei jeder Weiterentwicklung von Yumeko erhöht (unabhängig von der App-Version).

export const AGENT_VERSION = '1.2.0'; // 0.0.1 = Phase 1 (Agent Core), 0.2.0 = Phase 2 (Kartenlernen), 0.3.0 = Phase 3 (Study-Lernen), 1.0.0 = Phasen 4–9 (Brain, AI Table, Learning/Strategy Engine, Profile), 1.1.0 = Phase 10 (Adaptive Learning), 1.2.0 = Phase 11 (Survival, Mission)

export const IDENTITY = Object.freeze({
  name: 'Yumeko',
  type: 'AI Agent',
  version: AGENT_VERSION,
  specialization: 'Blackjack',
  externalApi: null,          // keine externe KI-API
  apiCostsChf: 0,             // keine laufenden Kosten
  runsLocally: true           // alles im Browser, auf dem Gerät
});

/** Identität mit Startdatum (aus dem Gedächtnis) als einfache Kopie. */
export function describeIdentity(createdAt = null) {
  return { ...IDENTITY, createdAt };
}
