// Yumeko › Strategy Engine › Tests und Vergleiche (Phase 7). Reine Logik (Worker/Tests).
//
// - Strategien werden in UNABHÄNGIGEN Simulationen getestet: eigene Startwerte ("test|…"),
//   getrennt von allen Trainingsdaten; Testergebnisse fliessen nie ins Lernen ein.
// - Bewertet wird nicht nur die Gewinnrate: Erwartungswert je Runde mit Standardabweichung,
//   Standardfehler und 95-%-Intervall, Verteilung der Ergebnisse, grösster Rückgang.
// - Gepaarter Vergleich zweier Strategien mit identischen Karten (gemeinsame Zufallszahlen):
//   Jede Runde wird mit beiden Strategien aus demselben Schuhzustand gespielt.
import { runRounds, playRound, newShoe, Rng, makePolicy } from '../table/blackjack-sim.js';

export function summarize(stats) {
  const n = stats.rounds;
  const ev = n ? stats.sum / n : 0;
  const v = n > 1 ? Math.max(0, (stats.sumSq - n * ev * ev) / (n - 1)) : 0;
  const sd = Math.sqrt(v);
  const se = n ? sd / Math.sqrt(n) : null;
  const hands = stats.hands || 0;
  const pct = (x) => (hands ? x / hands : 0);
  return {
    rounds: n, hands, ev, sd, se, ci: se != null ? [ev - 1.96 * se, ev + 1.96 * se] : null,
    winRate: pct(stats.win), lossRate: pct(stats.loss), bustRate: pct(stats.bust), pushRate: pct(stats.push),
    blackjacks: stats.blackjack || 0, doubles: stats.doubles || 0, splits: stats.splits || 0,
    maxDrawdown: stats.maxDrawdown != null ? stats.maxDrawdown : null
  };
}

/** Unabhängiger Test einer Entscheidungstabelle. */
export function testStrategy({ rules, decisions, rounds, seed, name = '' }) {
  const r = runRounds({ rules, rngState: seed, policySpec: { kind: 'table', decisions, name }, rounds, bet: 1, keepRounds: false, cellStats: true });
  // Lücken (Situationen ohne Entscheidung) zählen
  return { stats: r.stats, cells: r.cells };
}

/** Gepaarter Vergleich: gleiche Karten für beide Strategien. Liefert Differenz A − B je Runde. */
export function pairedCompare({ rules, decisionsA, decisionsB, rounds, seed }) {
  const rng = new Rng(seed);
  let shoe = newShoe(rules.decks, rng);
  const ra = new Rng(seed ^ 0x5bd1e995);
  const pa = makePolicy({ kind: 'table', decisions: decisionsA }, ra);
  const pb = makePolicy({ kind: 'table', decisions: decisionsB }, ra);
  let n = 0, sum = 0, sumSq = 0, sumA = 0, sumB = 0, differ = 0;
  for (let i = 0; i < rounds; i++) {
    if (shoe.pos >= shoe.cut) shoe = newShoe(rules.decks, rng);
    const snapshot = { cards: shoe.cards, pos: shoe.pos, cut: shoe.cut };
    const sa = { ...snapshot, cards: shoe.cards.slice() };
    const sb = { ...snapshot, cards: shoe.cards.slice() };
    const stA = rng.state;
    const a = playRound({ shoe: sa, rng: new Rng(stA), rules, policy: pa, bet: 1 });
    const b = playRound({ shoe: sb, rng: new Rng(stA), rules, policy: pb, bet: 1 });
    rng.next();
    // Weiter mit dem längeren Verbrauch, damit beide Strategien dieselbe Folge von Runden sehen
    shoe.pos = Math.max(sa.pos, sb.pos);
    const d = a.net - b.net;
    n += 1; sum += d; sumSq += d * d; sumA += a.net; sumB += b.net;
    if (d !== 0) differ += 1;
  }
  const mean = n ? sum / n : 0;
  const sd = n > 1 ? Math.sqrt(Math.max(0, (sumSq - n * mean * mean) / (n - 1))) : 0;
  const se = n ? sd / Math.sqrt(n) : 0;
  return { rounds: n, diff: mean, se, z: se ? mean / se : 0, ci: [mean - 1.96 * se, mean + 1.96 * se], evA: sumA / n, evB: sumB / n, differ };
}
