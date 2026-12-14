// Yumeko › Card Learning Engine › Unabhängige Referenz (Phase 2, Rechenweg B).
//
// Diese Datei prüft die Ergebnisse von card-math.js mit ANDEREN Verfahren und teilt mit ihr
// absichtlich keinen Code: Kartenwerte über eine Zeichenkette, Handwerte durch Ausprobieren
// aller Ass-Belegungen (1 oder 11), Dealer-Endhände durch vollständiges Aufzählen jeder
// Ziehfolge (ohne Zwischenspeicher). Stimmen A und B nicht überein, wird die Erkenntnis NICHT
// als Wissen gespeichert, sondern als Fehler gemeldet.

const ORDER = 'A23456789TJQK';

/** Kartenwert über die Position im Rang-String: A=1, 2..9, T/J/Q/K=10. */
export function refRankValue(rank) {
  const r = rank === '10' ? 'T' : rank;
  const i = ORDER.indexOf(r);
  if (i < 0 || r.length !== 1) return null;
  return Math.min(i + 1, 10);
}

/** Rote Farben sind Herz und Karo. */
export function refSuitColor(suit) {
  return ({ H: 'rot', D: 'rot', S: 'schwarz', C: 'schwarz' })[suit] || null;
}

/** Bester Handwert durch Ausprobieren aller Ass-Belegungen. */
export function refHand(values) {
  const aces = values.filter((v) => v === 1).length;
  const base = values.filter((v) => v !== 1).reduce((s, v) => s + v, 0);
  let best = null, lowest = Infinity;
  for (let elevens = 0; elevens <= aces; elevens++) {
    const t = base + elevens * 11 + (aces - elevens);
    if (t < lowest) lowest = t;
    if (t <= 21 && (best === null || t > best.total)) best = { total: t, elevens };
  }
  const total = best ? best.total : lowest;
  return {
    total,
    soft: !!best && best.elevens > 0,
    bust: !best,
    blackjack: values.length === 2 && total === 21,
    pair: values.length === 2 && values[0] === values[1]
  };
}

/** Dealer zieht unter 17; auf Soft 17 nur mit Regel h17. */
function refDealerStands(h, rule) {
  if (h.total > 17) return true;
  if (h.total < 17) return false;
  return !(h.soft && rule === 'h17');
}

/**
 * Dealer-Endhände durch vollständiges Aufzählen aller Ziehfolgen (Stapel statt Rekursion,
 * Hand als Kartenliste, Wert jedes Mal neu durch Ausprobieren berechnet).
 */
export function refDealerDistribution(up, decks, rule) {
  const finite = decks != null;
  const shoe = [0];
  for (let v = 1; v <= 10; v++) shoe.push(finite ? (v === 10 ? 16 : 4) * decks : (v === 10 ? 4 : 1));
  if (finite) shoe[up] -= 1;
  const out = { 17: 0, 18: 0, 19: 0, 20: 0, 21: 0, bust: 0, blackjack: 0 };
  let maxCards = 0;
  const stack = [{ cards: [up], p: 1, shoe }];
  while (stack.length) {
    const { cards, p, shoe: s } = stack.pop();
    if (cards.length >= 2) {
      const h = refHand(cards);
      if (h.bust || refDealerStands(h, rule)) {
        if (cards.length > maxCards) maxCards = cards.length;
        if (h.bust) out.bust += p;
        else { out[h.total] += p; if (h.blackjack) out.blackjack += p; }
        continue;
      }
    }
    const left = s.reduce((a, b) => a + b, 0);
    for (let v = 1; v <= 10; v++) {
      if (!s[v]) continue;
      const ns = finite ? s.slice() : s;
      if (finite) ns[v] -= 1;
      stack.push({ cards: [...cards, v], p: p * (s[v] / left), shoe: ns });
    }
  }
  return { dist: out, maxCards };
}

/** Anzahl Karten eines Rangs bzw. einer bestimmten Karte im Schuh. */
export function refRankCount(decks) { return decks * 4; }
export function refCardCount(decks) { return decks; }

/** Unabhängiges Zählen: Wie viele Wertklassen-Kombinationen mit n Karten bleiben ≤ 21? */
export function refCountAlive(n, hard, ace) {
  // Durch Zählen aller nicht-fallenden Folgen (Multimengen) von 1..10.
  let count = 0;
  const rec = (k, min, sum, hasAce) => {
    if (sum > 21) return;
    if (k === n) { if (sum === hard && hasAce === ace) count += 1; return; }
    for (let v = min; v <= 10; v++) rec(k + 1, v, sum + v, hasAce || v === 1);
  };
  rec(0, 1, 0, false);
  return count;
}

/** Vergleich mit Toleranz für Wahrscheinlichkeiten. */
export function close(a, b, eps = 1e-9) {
  return Math.abs(a - b) <= eps;
}
