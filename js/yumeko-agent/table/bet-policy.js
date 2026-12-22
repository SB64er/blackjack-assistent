// Yumeko › AI Table › Einsatzentscheidung für Survival und Mission (Phase 11).
//
// Nur Sim-Geld: Dieses Modul kennt weder das Echtgeld-Protokoll noch die Live-Empfehlung der App
// und wird ausschliesslich von der Simulation (blackjack-sim.js) benutzt.
//
// Yumeko legt vor jeder Hand ihren Einsatz fest – mit dem, was sie zu diesem Zeitpunkt wissen darf:
// Guthaben, Ziel, verbleibende Runden und ihre eigene Erfahrung (Erwartungswert und Streuung je
// Einsatz aus der Lernstatistik). Sie sieht weder Karten noch Kartenschuh der kommenden Runde.
//
//   Survival: der höchste Einsatz, bei dem ihr Guthaben die nächsten SURVIVAL_HORIZON Runden nach
//             ihrem Wissen mit mindestens 99 % Sicherheit übersteht. Je weniger sie weiss und je
//             kleiner das Guthaben, desto kleiner der Einsatz – bis hinunter zum Mindesteinsatz.
//   Mission:  der kleinste Einsatz, der fast die beste geschätzte Chance auf das Ziel innerhalb der
//             verbleibenden Runden bietet (so viel Risiko wie nötig, so wenig wie möglich).
//
// Die Schätzungen sind Näherungen (Zufallsbewegung mit Drift). Sie sind Entscheidungshilfe, kein
// Nachweis einer Strategie. Reine Logik ohne DOM -> läuft im Web Worker und in den Tests.

export const AUTO_MIN_BET = 10;          // Mindesteinsatz am Tisch, wenn Yumeko selbst setzt
export const SURVIVAL_HORIZON = 1000;    // so viele Runden soll das Guthaben sicher reichen
export const SURVIVAL_RISK = 0.01;
export const MISSION_TOLERANCE = 0.95;   // Anteil der besten geschätzten Chance, der genügt
export const RESERVE = 4;                // Teilen + zweimal Verdoppeln kostet höchstens vier Einsätze
const UNKNOWN_EV = -0.3;                 // vorsichtige Annahme für Situationen ohne eigene Erfahrung
const UNKNOWN_M2 = 1.3;
const MIN_CASES = 10;

// ---------- Eigenes Wissen -> Erwartungswert und Streuung je Einsatz ----------

const softTotal = (a, b) => { const t = a + b; return (a === 1 || b === 1) ? { t: t + 10, soft: true } : { t, soft: false }; };

/**
 * Erwartungswert je Einsatz aus Yumekos Erfahrung: jede Startsituation, gewichtet mit ihrer
 * Häufigkeit im frischen Kartenschuh. known = Anteil der Situationen mit eigener Erfahrung.
 * @param {{ rules, cells, two?, beliefs?, decisions? }} p  decisions = Tabelle eines Strategieprofils
 */
export function knowledgeEdge({ rules, cells = {}, two = {}, beliefs = {}, decisions = null }) {
  const n = rules.decks * 52;
  const cnt = (v) => (v === 10 ? 16 : 4) * rules.decks;
  const pay = rules.payout === '6:5' ? 1.2 : 1.5;
  let ev = 0, m2 = 0, known = 0, mass = 0;
  const unsure = {}; // Unsicherheit je Zelle: [Häufigkeit, Varianz des Mittelwerts]
  for (let a = 1; a <= 10; a++) for (let b = 1; b <= 10; b++) for (let u = 1; u <= 10; u++) {
    const left = (v) => cnt(v) - (a === v) - (b === v) - (u === v);
    const p = (cnt(a) / n) * ((cnt(b) - (a === b)) / (n - 1)) * ((cnt(u) - (a === u) - (b === u)) / (n - 2));
    if (p <= 0) continue;
    const dealerBJ = u === 1 ? left(10) / (n - 3) : u === 10 ? left(1) / (n - 3) : 0;
    const h = softTotal(a, b);
    if (h.t === 21) { const q = p * (1 - dealerBJ); ev += q * pay; m2 += q * pay * pay; known += q; mass += q; continue; }
    ev -= p * dealerBJ; m2 += p * dealerBJ;
    const cell = `${a === b ? `P${a === 1 ? 'A' : a}` : `${h.soft ? 'S' : 'H'}${h.t}`}:${u === 1 ? 'A' : u}`;
    const choice = (decisions && decisions[cell]) || beliefs[cell];
    const act = choice && choice.a;
    const pick = (src) => (src && src[cell] && act ? src[cell][act] : null);
    const sep = pick(two);
    const st = sep && sep[0] >= MIN_CASES ? sep : pick(cells);
    const q = p * (1 - dealerBJ);
    mass += q;
    if (st && st[0] >= MIN_CASES) {
      const m = st[1] / st[0], s2 = st[2] / st[0];
      ev += q * m; m2 += q * s2; known += q;
      const un = unsure[cell] || (unsure[cell] = [0, Math.max(0, s2 - m * m) / st[0]]);
      un[0] += q;
    } else { ev += q * UNKNOWN_EV; m2 += q * UNKNOWN_M2; }
  }
  return { ev, se: Math.sqrt(Object.values(unsure).reduce((x, [q, v]) => x + q * q * v, 0)), variance: Math.max(0.5, m2 - ev * ev), known: mass ? known / mass : 0 };
}

// ---------- Wahrscheinlichkeiten (Näherung) ----------

/** e^k · Φ(x), auch für sehr kleine Φ genau genug (Chebyshev-Näherung der Fehlerfunktion). */
function expPhi(x, k = 0) {
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.5 * z);
  const poly = -z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277))))))));
  const tail = 0.5 * t * Math.exp(poly + k);
  return x <= 0 ? tail : Math.exp(k) - tail;
}
const clamp01 = (x) => (Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : 0);

/** Chance, innerhalb von n Runden mindestens d Einsätze in Richtung der Drift mu zu erreichen. */
export function passageProb(d, mu, variance, n) {
  if (d <= 0) return 1;
  if (!Number.isFinite(n)) return mu >= 0 ? 1 : Math.exp((2 * mu * d) / variance);
  if (n <= 0) return 0;
  const s = Math.sqrt(variance * n);
  return clamp01(expPhi((mu * n - d) / s) + expPhi((-d - mu * n) / s, (2 * mu * d) / variance));
}

/** Chance, d Einsätze zu gewinnen, bevor c Einsätze verloren sind (ohne Rundenlimit). */
export function targetBeforeRuin(c, d, mu, variance) {
  if (d <= 0) return 1;
  if (c <= 0) return 0;
  const k = (2 * mu) / variance;
  if (Math.abs(k) * (c + d) < 1e-9) return c / (c + d);
  if (k > 0) return clamp01((1 - Math.exp(-k * c)) / (1 - Math.exp(-k * (c + d))));
  return clamp01(Math.exp(k * d) * (1 - Math.exp(k * c)) / (1 - Math.exp(k * (c + d))));
}

/** Geschätzte Chance einer Mission bei gleichbleibendem Einsatz. */
export function missionChance({ credit, target, bet, roundsLeft, mu, variance }) {
  const c = credit / bet, d = (target - credit) / bet;
  return Math.min(targetBeforeRuin(c, d, mu, variance), passageProb(d, mu, variance, roundsLeft));
}

// ---------- Entscheidung ----------

const STEPS = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8];
/** Übliche Einsatzstufen von min bis max (aufsteigend). */
export function betLadder(min, max) {
  const out = [min];
  for (let base = 10; base <= max; base *= 10) for (const s of STEPS) { const b = base * s; if (b > min && b <= max) out.push(b); }
  return out;
}

const pct = (x) => `${(x * 100).toFixed(x < 0.1 ? 1 : 0).replace('.', ',')} %`;

/** Muss die Simulation enden? Rückgabe: 'target' | 'broke' | 'min-bet' | null */
export function autoStop({ min = AUTO_MIN_BET, target = null }, credit) {
  if (target != null && credit >= target) return 'target';
  if (credit <= 0) return 'broke';
  return credit < min ? 'min-bet' : null;
}

/**
 * Einsatz für die nächste Hand.
 * @param {{ kind:'survival'|'mission', min?:number, target?:number|null, edge:{ev,se,variance,known} }} spec
 * @param {number} credit      verfügbares Sim-Geld
 * @param {number} roundsLeft  verbleibende Runden (Infinity = unbegrenzt)
 * @returns {{ stop:string }|{ bet:number, chance:number|null, reason:string }}
 */
export function decideBet(spec, credit, roundsLeft = Infinity) {
  const min = spec.min || AUTO_MIN_BET;
  const stop = autoStop(spec, credit);
  if (stop) return { stop };
  const { ev, se = 0, variance } = spec.edge;
  const mu = ev - se; // vorsichtig: Unsicherheit der eigenen Erfahrung abziehen
  const cap = Math.max(min, Math.floor(credit / RESERVE));
  if (spec.kind === 'survival') {
    const ladder = betLadder(min, cap);
    for (let i = ladder.length - 1; i > 0; i--) {
      if (passageProb(credit / ladder[i], -mu, variance, SURVIVAL_HORIZON) <= SURVIVAL_RISK) {
        return { bet: ladder[i], chance: null, reason: `Höchster Einsatz, mit dem das Guthaben nach eigener Erfahrung die nächsten ${SURVIVAL_HORIZON} Runden zu mindestens 99 % reicht.` };
      }
    }
    return { bet: min, chance: null, reason: 'Mindesteinsatz, um möglichst lange im Spiel zu bleiben.' };
  }
  const need = Math.max(min, Math.ceil(spec.target - credit));
  const list = betLadder(min, Math.min(cap, need));
  if (need <= cap && !list.includes(need)) list.push(need);
  const chances = list.map((bet) => missionChance({ credit, target: spec.target, bet, roundsLeft, mu, variance }));
  const best = Math.max(...chances);
  const i = chances.findIndex((p) => p >= best * MISSION_TOLERANCE);
  return { bet: list[i], chance: chances[i], reason: `Kleinster Einsatz mit nahezu bester geschätzter Chance auf das Ziel (${pct(chances[i])}, Schätzung aus eigener Erfahrung).` };
}
