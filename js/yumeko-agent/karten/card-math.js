// Yumeko › Card Learning Engine › Kartenmathematik (Phase 2, Rechenweg A).
//
// Reine, nachvollziehbare Mathematik ohne DOM und ohne Zufall: Kartenwerte, Handwerte,
// Handtypen, Kartenschuh-Zusammensetzung, Gültigkeit von Kombinationen bei 1–8 Decks und die
// exakte Verteilung der Dealer-Endhände. KEINE Strategie, keine Spielentscheidungen.
//
// Jede Erkenntnis, die Yumeko speichert, wird zusätzlich mit dem unabhängigen Rechenweg B
// (card-reference.js) überprüft. Die beiden Dateien teilen absichtlich keinen Code.

export const RANKS = Object.freeze(['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K']);
export const SUITS = Object.freeze([
  { id: 'S', name: 'Pik', symbol: '♠', color: 'schwarz' },
  { id: 'H', name: 'Herz', symbol: '♥', color: 'rot' },
  { id: 'D', name: 'Karo', symbol: '♦', color: 'rot' },
  { id: 'C', name: 'Kreuz', symbol: '♣', color: 'schwarz' }
]);
export const RANK_NAMES = Object.freeze({ A: 'Ass', J: 'Bube', Q: 'Dame', K: 'König' });
export const MIN_DECKS = 1;
export const MAX_DECKS = 8;
export const DECKS = Object.freeze([1, 2, 3, 4, 5, 6, 7, 8]);

/** Kartenwerte als Wertklassen 1..10 (1 = Ass, 10 = Zehnerwert). */
export const VALUES = Object.freeze([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
export const VALUE_LABEL = (v) => (v === 1 ? 'A' : v === 10 ? 'T' : String(v));
export const DEALER_RULES = Object.freeze(['s17', 'h17']);
const ZERO = Object.freeze({ 17: 0, 18: 0, 19: 0, 20: 0, 21: 0, bust: 0, blackjack: 0 });

/** Basiswert eines Rangs (Ass = 1; ob es 11 zählt, entscheidet die Hand). */
export function rankValue(rank) {
  if (rank === 'A') return 1;
  if (rank === '10' || rank === 'J' || rank === 'Q' || rank === 'K') return 10;
  const n = Number(rank);
  if (Number.isInteger(n) && n >= 2 && n <= 9) return n;
  throw new Error(`Unbekannter Kartenrang: ${rank}`);
}

export function rankKind(rank) {
  if (rank === 'A') return 'ass';
  if (rank === 'J' || rank === 'Q' || rank === 'K') return 'bild';
  return 'zahl';
}

/** Ränge, die eine Wertklasse bilden (10 -> 10, J, Q, K). */
export function ranksOfValue(v) {
  return RANKS.filter((r) => rankValue(r) === v);
}

/**
 * Handwert aus Kartenwerten (1..10). Rechenweg A: harte Summe (Ass = 1); genau ein Ass darf
 * zusätzlich 10 zählen, wenn die Summe dadurch nicht über 21 steigt.
 */
export function handValue(values) {
  let hard = 0, aces = 0;
  for (const v of values) { hard += v; if (v === 1) aces += 1; }
  const soft = aces > 0 && hard + 10 <= 21;
  const total = soft ? hard + 10 : hard;
  const n = values.length;
  return {
    n, hard, aces, total, soft,
    bust: total > 21,
    blackjack: n === 2 && total === 21,
    pair: n === 2 && values[0] === values[1]
  };
}

/** Hauptklasse einer Hand: blackjack | bust | soft | hard (Paar ist ein Zusatzmerkmal). */
export function handType(hv) {
  if (hv.blackjack) return 'blackjack';
  if (hv.bust) return 'bust';
  return hv.soft ? 'soft' : 'hard';
}

export const TYPE_LABEL = Object.freeze({ hard: 'Hart', soft: 'Soft', pair: 'Paar', blackjack: 'Blackjack', bust: 'Bust' });

export function handLabel(hv) {
  if (hv.blackjack) return 'Blackjack';
  if (hv.bust) return `Bust (${hv.total})`;
  return `${hv.soft ? 'Soft' : 'Hart'} ${hv.total}`;
}

/** Zusammensetzung des Kartenschuhs nach Wertklasse (Index 1..10). */
export function shoeByValue(decks) {
  checkDecks(decks);
  const c = new Array(11).fill(0);
  for (let v = 1; v <= 9; v++) c[v] = 4 * decks;
  c[10] = 16 * decks;
  return c;
}

export function checkDecks(decks) {
  if (!Number.isInteger(decks) || decks < MIN_DECKS || decks > MAX_DECKS) throw new Error(`Deckanzahl muss 1 bis 8 sein (erhalten: ${decks}).`);
  return decks;
}

/** Binomialkoeffizient (exakt genug für die hier vorkommenden Grössen). */
export function choose(n, k) {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return Math.round(r);
}

/**
 * Wie viele physische Kartenkombinationen (ohne Reihenfolge) ergeben diese Wertklassen?
 * counts: Index 1..10 -> Anzahl Karten dieser Wertklasse in der Hand.
 */
export function physicalCombinations(counts, decks) {
  const shoe = shoeByValue(decks);
  let total = 1;
  for (let v = 1; v <= 10; v++) total *= choose(shoe[v], counts[v] || 0);
  return total;
}

/** Mindestanzahl Decks, damit k Karten der Wertklasse v gleichzeitig vorkommen können. */
export function minDecksFor(v, k) {
  const perDeck = v === 10 ? 16 : 4;
  return Math.max(1, Math.ceil(k / perDeck));
}

/**
 * Gültigkeit einer konkreten Kartenkombination. cards: [{ rank, suit? }] oder Rang-Strings.
 * Ungültig, wenn ein Rang häufiger vorkommt als 4 × Decks oder eine bestimmte Karte
 * (Rang + Farbe) häufiger als einmal pro Deck.
 */
export function validateCards(cards, decks) {
  checkDecks(decks);
  const errors = [];
  const byRank = new Map(), byCard = new Map();
  for (const c of cards) {
    const rank = typeof c === 'string' ? c : c && c.rank;
    const suit = typeof c === 'string' ? null : c && c.suit;
    if (!RANKS.includes(rank)) { errors.push(`Unbekannter Rang: ${rank}`); continue; }
    if (suit != null && !SUITS.some((s) => s.id === suit)) { errors.push(`Unbekannte Farbe: ${suit}`); continue; }
    byRank.set(rank, (byRank.get(rank) || 0) + 1);
    if (suit != null) byCard.set(rank + suit, (byCard.get(rank + suit) || 0) + 1);
  }
  for (const [r, n] of byRank) if (n > 4 * decks) errors.push(`${n}× ${r}, aber nur ${4 * decks} im Schuh`);
  for (const [k, n] of byCard) if (n > decks) errors.push(`${n}× ${k}, aber nur ${decks} im Schuh`);
  return { valid: errors.length === 0, errors };
}

/** Alle Wertklassen-Multimengen mit n Karten (aufsteigend sortiert). */
export function multisets(n, min = 1) {
  if (n === 0) return [[]];
  const out = [];
  for (let v = min; v <= 10; v++) for (const rest of multisets(n - 1, v)) out.push([v, ...rest]);
  return out;
}

/**
 * Lebende Handzustände (harte Summe, Ass ja/nein) mit mindestens `minCards` Karten, die
 * nicht über 21 liegen. Liefert je Zustand die Anzahl Wertklassen-Kombinationen pro Kartenzahl.
 */
export function aliveStates(minCards = 3) {
  const states = new Map();
  const walk = (cards, hard, ace, min) => {
    if (cards.length >= minCards) {
      const key = `${ace ? 'a' : 'h'}${hard}`;
      const s = states.get(key) || { key, hard, ace, byCards: {} };
      s.byCards[cards.length] = (s.byCards[cards.length] || 0) + 1;
      states.set(key, s);
    }
    for (let v = min; v <= 10; v++) if (hard + v <= 21) walk([...cards, v], hard + v, ace || v === 1, v);
  };
  walk([], 0, false, 1);
  return [...states.values()].sort((a, b) => (a.ace - b.ace) || (a.hard - b.hard));
}

/** Zustand nach einer weiteren Karte (Veränderung des Handwertes). */
export function addCard(hard, ace, v) {
  const nh = hard + v, na = ace || v === 1;
  const soft = na && nh + 10 <= 21;
  const total = soft ? nh + 10 : nh;
  return { hard: nh, ace: na, total, soft, bust: total > 21 };
}

/** Muss der Dealer bei diesem Stand ziehen? rule: 's17' (steht auf Soft 17) | 'h17' (zieht auf Soft 17). */
export function dealerDraws(total, soft, rule) {
  if (total < 17) return true;
  if (total === 17 && soft && rule === 'h17') return true;
  return false;
}

/**
 * Exakte Verteilung der Dealer-Endhände bei offener Karte `up` (1..10) und unbekannter
 * verdeckter Karte. decks = null -> unendlicher Kartenschuh; sonst wird die offene Karte aus
 * dem Schuh entfernt und jede weitere Karte ohne Zurücklegen gezogen.
 * Rechenweg A: Rekursion über (harte Summe, Ass, Kartenzahl, Restschuh) mit Zwischenspeicher.
 * Ergebnis: Wahrscheinlichkeiten für 17, 18, 19, 20, 21 (inkl. Blackjack), bust, blackjack
 * sowie die grösste mögliche Kartenzahl der Dealer-Hand.
 */
export function dealerDistribution(up, decks, rule) {
  const finite = decks != null;
  const shoe = finite ? shoeByValue(decks) : null;
  if (finite) shoe[up] -= 1;
  const memo = new Map();
  const prob = (comp, v) => {
    if (!finite) return v === 10 ? 4 / 13 : 1 / 13;
    let sum = 0;
    for (let i = 1; i <= 10; i++) sum += comp[i];
    return comp[v] / sum;
  };
  // Liefert { res, extra }: Verteilung ab diesem Stand und die grösste Zahl weiterer Karten.
  const go = (hard, ace, n, comp) => {
    const soft = ace && hard + 10 <= 21;
    const total = soft ? hard + 10 : hard;
    if (n >= 2) {
      if (total > 21) return { res: { ...ZERO, bust: 1 }, extra: 0 };
      if (!dealerDraws(total, soft, rule)) {
        const res = { ...ZERO };
        res[total] = 1;
        if (n === 2 && total === 21) res.blackjack = 1;
        return { res, extra: 0 };
      }
    }
    const key = `${hard}|${ace ? 1 : 0}|${Math.min(n, 3)}|${finite ? comp.join(',') : ''}`;
    const hit = memo.get(key);
    if (hit) return hit;
    const res = { ...ZERO };
    let extra = 0;
    for (let v = 1; v <= 10; v++) {
      const p = prob(comp, v);
      if (!p) continue;
      let next = comp;
      if (finite) { next = comp.slice(); next[v] -= 1; }
      const sub = go(hard + v, ace || v === 1, n + 1, next);
      for (const k in res) res[k] += p * sub.res[k];
      if (sub.extra + 1 > extra) extra = sub.extra + 1;
    }
    const out = { res, extra };
    memo.set(key, out);
    return out;
  };
  const top = go(up, up === 1, 1, shoe);
  const dist = top.res;
  const maxCards = 1 + top.extra;
  return { up, decks: finite ? decks : null, rule, dist, maxCards };
}

/** Grösste mögliche Kartenzahl einer Dealer-Hand bei dieser Deckanzahl und Regel (alle Startkarten). */
export function dealerMaxCards(decks, rule) {
  let m = 0;
  for (const v of VALUES) m = Math.max(m, dealerDistribution(v, decks, rule).maxCards);
  return m;
}

/** Ergebnis eines Vergleichs Spieler-Endstand gegen Dealer-Endhand (ohne Entscheidung). */
export function compareFinal(player, dealer) {
  // player: { total, blackjack, bust }, dealer: { total, blackjack, bust }
  if (player.bust) return 'verliert';
  if (player.blackjack && dealer.blackjack) return 'unentschieden';
  if (player.blackjack) return 'gewinnt';
  if (dealer.blackjack) return 'verliert';
  if (dealer.bust) return 'gewinnt';
  if (player.total > dealer.total) return 'gewinnt';
  if (player.total < dealer.total) return 'verliert';
  return 'unentschieden';
}
