// Yumeko › Card Learning Engine › Lernumfang (Phase 2).
//
// Der Lernumfang ist eine feste, endliche Liste von Lerneinheiten in der Reihenfolge
// 2.1 → 2.2 → 2.3 → 2.4. Jede Einheit hat einen eindeutigen Schlüssel (daraus entsteht die
// Wissens-ID, darum gibt es keine doppelten Einträge).
//
// Speicher-Optimierung: Es werden KEINE einzelnen physischen Kartenkombinationen gespeichert,
// sondern normalisierte Klassen:
//  - StartHände als Wertklassen-Paare (55 statt 1 326 physischer Paare bei 1 Deck),
//  - Hände ab 3 Karten als Zustand (harte Summe, Ass ja/nein): Zwei Hände mit gleichem Zustand
//    verhalten sich bei JEDER weiteren Karte identisch (gleicher Wert, gleicher Typ, gleiche
//    Übergänge) – Paar und Blackjack gibt es nur mit 2 Karten und bleiben darum getrennt.
//  - Die Anzahl physischer Kombinationen je Klasse wird berechnet und mitgespeichert.
// Beliebige andere Kombinationen analysiert analyzeCards() jederzeit auf Abruf.
//
// compute(key) = Rechenweg A, verify(key, content) = unabhängiger Rechenweg B.
import {
  RANKS, SUITS, RANK_NAMES, DECKS, VALUES, VALUE_LABEL, DEALER_RULES, rankValue, rankKind, ranksOfValue,
  handValue, handType, handLabel, shoeByValue, physicalCombinations, minDecksFor, validateCards,
  multisets, aliveStates, addCard, dealerDraws, dealerDistribution, compareFinal, choose, TYPE_LABEL
} from './card-math.js';
import { refRankValue, refSuitColor, refHand, refDealerDistribution, refRankCount, refCardCount, refCountAlive, close } from './card-reference.js';

export const ENGINE_ID = 'card-learning-engine';
export const ENGINE_NAME = 'Card Learning Engine';
export const ENGINE_VERSION = '1.0.0';

export const STAGES = Object.freeze([
  { id: '2.1', title: 'Einzelkarten und Kartenwerte' },
  { id: '2.2', title: 'Spieler- und Dealer-Hände' },
  { id: '2.3', title: 'Spielsituationen und Multi-Deck' },
  { id: '2.4', title: 'Überprüfung und Brain-Integration' }
]);

/** Die Unterbereiche der Seite "Karten" (ids wie in KARTEN_TABS). */
export const TABS = Object.freeze(['cards', 'player', 'dealer', 'matrix', 'types', 'decks']);
export const TAB_TITLES = Object.freeze({ cards: 'Einzelkarten', player: 'Spielerhände', dealer: 'Dealer-Hände', matrix: 'Spieler × Dealer', types: 'Handtypen', decks: 'Kartendecks' });

export const UPCARD_LABELS = Object.freeze(['2', '3', '4', '5', '6', '7', '8', '9', '10', 'A']);
const upValue = (c) => (c === 'A' ? 1 : Number(c));
const upName = (c) => (c === 'A' ? 'Ass' : c);
const upOpen = (c) => (c === 'A' ? 'offenes Ass' : `offene ${c}`);
const upThe = (c) => (c === 'A' ? 'das Ass' : `die ${c}`);

/** Zeilen der Matrix Spieler × Dealer (wie MATRIX_ROWS der Oberfläche). */
export const MATRIX = Object.freeze([
  ['h5-8', 'Hart 5–8', false, [5, 6, 7, 8]], ['h9', 'Hart 9', false, [9]], ['h10', 'Hart 10', false, [10]], ['h11', 'Hart 11', false, [11]],
  ['h12', 'Hart 12', false, [12]], ['h13', 'Hart 13', false, [13]], ['h14', 'Hart 14', false, [14]], ['h15', 'Hart 15', false, [15]],
  ['h16', 'Hart 16', false, [16]], ['h17', 'Hart 17+', false, [17, 18, 19, 20, 21]],
  ['s13-14', 'Soft 13–14', true, [13, 14]], ['s15-16', 'Soft 15–16', true, [15, 16]], ['s17', 'Soft 17', true, [17]],
  ['s18', 'Soft 18', true, [18]], ['s19', 'Soft 19+', true, [19, 20, 21]]
].map(([id, label, soft, totals]) => ({ id, label, soft, totals })));

const CATEGORY_BY_KIND = {
  suit: 'learned', rank: 'learned', card: 'card', value: 'learned', ace: 'rule', type: 'rule',
  p2: 'player-hand', pn: 'player-hand', bust: 'player-hand', dh: 'dealer-hand', up: 'dealer-hand', dd: 'dealer-hand',
  sit: 'situation', tr: 'learned', deck: 'learned', combo: 'card-combination', review: 'insight'
};
const TAB_BY_KIND = {
  suit: 'cards', rank: 'cards', card: 'cards', value: 'cards', ace: 'cards',
  p2: 'player', pn: 'player', bust: 'player', dh: 'dealer', up: 'dealer', dd: 'dealer',
  sit: 'matrix', type: 'types', tr: 'types', deck: 'decks', combo: 'decks'
};
const STAGE_BY_KIND = {
  suit: '2.1', rank: '2.1', card: '2.1', value: '2.1', ace: '2.1',
  type: '2.2', p2: '2.2', pn: '2.2', bust: '2.2', dh: '2.2',
  up: '2.3', dd: '2.3', sit: '2.3', tr: '2.3', deck: '2.3', combo: '2.3', review: '2.4'
};
export const ACE_RULES = Object.freeze(['dual', 'one-eleven', 'soft']);
export const TYPE_UNITS = Object.freeze(['hard', 'soft', 'pair', 'blackjack', 'bust']);

const kindOf = (key) => key.slice(0, key.indexOf(':'));
export const recordId = (key) => `kl-${key}`;
export const categoryOf = (key) => CATEGORY_BY_KIND[kindOf(key)];

/** Zustände (harte Summe, Ass) aller lebenden Hände mit mindestens 2 Karten: 38 Stück. */
export function handStates() {
  const out = [];
  for (let h = 2; h <= 21; h++) out.push({ hard: h, ace: true });
  for (let h = 4; h <= 21; h++) out.push({ hard: h, ace: false });
  return out;
}
const stateKey = (s) => `${s.ace ? 'a' : 'h'}${s.hard}`;
const parseState = (k) => ({ ace: k[0] === 'a', hard: Number(k.slice(1)) });

/** Kombinationen, deren Gültigkeit von der Deckanzahl abhängt (k gleiche Wertklassen, lebend). */
export function comboLimits() {
  const out = [];
  for (const v of VALUES) for (let k = (v === 10 ? 17 : 5); k * v <= 21; k++) out.push({ v, k });
  return out;
}

/** Vollständiger Lernumfang in Lernreihenfolge. */
export function buildCurriculum() {
  const keys = [];
  // 2.1 Einzelkarten und Kartenwerte
  for (const s of SUITS) keys.push(`suit:${s.id}`);
  for (const r of RANKS) keys.push(`rank:${r}`);
  for (const s of SUITS) for (const r of RANKS) keys.push(`card:${r}${s.id}`);
  for (const v of VALUES) keys.push(`value:${v}`);
  for (const a of ACE_RULES) keys.push(`ace:${a}`);
  // 2.2 Spieler- und Dealer-Hände
  for (const t of TYPE_UNITS) keys.push(`type:${t}`);
  for (const [a, b] of multisets(2)) keys.push(`p2:${a}-${b}`);
  for (const s of aliveStates(3)) keys.push(`pn:${s.key}`);
  for (let t = 22; t <= 31; t++) keys.push(`bust:${t}`);
  for (const s of handStates()) keys.push(`dh:${stateKey(s)}`);
  // 2.3 Spielsituationen und Multi-Deck
  for (const c of UPCARD_LABELS) keys.push(`up:${c}`);
  for (const d of DECKS) keys.push(`deck:${d}`);
  for (const { v, k } of comboLimits()) keys.push(`combo:${v}x${k}`);
  for (const s of handStates()) keys.push(`tr:${stateKey(s)}`);
  for (const r of MATRIX) for (const c of UPCARD_LABELS) keys.push(`sit:${r.id}:${c}`);
  for (const rule of DEALER_RULES) for (const d of DECKS) for (const c of UPCARD_LABELS) keys.push(`dd:${c}:${d}:${rule}`);
  // 2.4 Überprüfung (je Unterbereich eine Wiederholung aller gespeicherten Einträge)
  for (const t of TABS) keys.push(`review:${t}`);
  return keys.map((key) => ({ key, kind: kindOf(key), stage: STAGE_BY_KIND[kindOf(key)], tab: kindOf(key) === 'review' ? key.slice(7) : TAB_BY_KIND[kindOf(key)], category: CATEGORY_BY_KIND[kindOf(key)] }));
}

let cached = null;
export function curriculum() {
  if (!cached) cached = Object.freeze(buildCurriculum().map(Object.freeze));
  return cached;
}

// ---------- Hilfen ----------

const pct = (p) => `${(p * 100).toFixed(1).replace('.', ',')} %`;
const r8 = (x) => Math.round(x * 1e8) / 1e8;
const lbl = (vals) => vals.map(VALUE_LABEL);
const decksMap = (fn) => Object.fromEntries(DECKS.map((d) => [d, fn(d)]));

/** Beispielkarten (Wertklassen) für einen Zustand: mindestens 2 Karten. */
export function exampleFor(hard, ace, minCards = 2) {
  const cards = [];
  let r = hard;
  if (ace) { cards.push(1); r -= 1; }
  while (r > 0) {
    let take = Math.min(10, r);
    if (r - take === 1) take -= 1;           // keine 1 übrig lassen (wäre ein Ass)
    if (take === 1) { cards.push(1); r -= 1; continue; } // nur möglich mit Ass-Zustand
    cards.push(take);
    r -= take;
  }
  // auf Mindestzahl aufteilen (grösste Karte >= 4 in zwei Karten >= 2 zerlegen)
  while (cards.length < minCards) {
    let i = cards.findIndex((v) => v >= 4);
    if (i >= 0) { const v = cards[i]; cards.splice(i, 1, v - 2, 2); continue; }
    // Mit Ass-Zustand darf eine 2 oder 3 in (v-1) + Ass zerlegt werden.
    i = ace ? cards.findIndex((v) => v === 2 || v === 3) : -1;
    if (i < 0) break;
    const v = cards[i];
    cards.splice(i, 1, v - 1, 1);
  }
  return cards.sort((a, b) => a - b);
}

function base(key, extra) {
  const kind = kindOf(key);
  return {
    unit: key, kind, stage: STAGE_BY_KIND[kind], tab: TAB_BY_KIND[kind] || null,
    title: '', text: '',
    cards: null, playerHand: null, dealerHand: null, handValue: null, handType: null, decks: null, valid: true,
    data: {},
    // Exakte Rechnung, mit unabhängigem Rechenweg bestätigt -> Sicherheit 100 %.
    confidence: 100,
    source: ENGINE_NAME, engineVersion: ENGINE_VERSION,
    ...extra
  };
}

// ---------- Rechenweg A: Erkenntnisse berechnen ----------

export function compute(key) {
  const kind = kindOf(key);
  const arg = key.slice(kind.length + 1);
  const fn = COMPUTE[kind];
  if (!fn) throw new Error(`Unbekannte Lerneinheit: ${key}`);
  return fn(arg, key);
}

const COMPUTE = {
  suit(id, key) {
    const s = SUITS.find((x) => x.id === id);
    return base(key, {
      title: `Farbe ${s.name} ${s.symbol}`,
      text: `${s.name} (${s.symbol}) ist eine ${s.color}e Farbe mit ${RANKS.length} Karten pro Deck (A bis K). Die Farbe verändert den Kartenwert nicht.`,
      data: { suit: s.id, name: s.name, symbol: s.symbol, color: s.color, perDeck: RANKS.length, affectsValue: false }
    });
  },
  rank(r, key) {
    const v = rankValue(r);
    const kind = rankKind(r);
    const name = RANK_NAMES[r] || r;
    const kindText = { ass: 'das Ass', bild: 'eine Bildkarte', zahl: 'eine Zahlenkarte' }[kind];
    return base(key, {
      title: `Rang ${r} (${name})`,
      text: r === 'A' ? 'Das Ass zählt 1 oder 11. Es gibt 4 Asse pro Deck.' : `${name === r ? `Die ${r}` : name} ist ${kindText} und zählt ${v}. Es gibt 4 Karten dieses Rangs pro Deck.`,
      handValue: v,
      data: { rank: r, name, kind, value: v, values: r === 'A' ? [1, 11] : [v], perDeck: 4 }
    });
  },
  card(arg, key) {
    const suitId = arg.slice(-1), r = arg.slice(0, -1);
    const s = SUITS.find((x) => x.id === suitId);
    const v = rankValue(r);
    const name = RANK_NAMES[r] || r;
    return base(key, {
      title: `${s.name} ${name}`,
      text: `${s.name} ${name} (${r}${s.symbol}) zählt ${r === 'A' ? '1 oder 11' : v}. Diese Karte gibt es einmal pro Deck, bei 8 Decks also 8×.`,
      cards: [{ rank: r, suit: suitId }],
      handValue: v,
      data: { rank: r, suit: suitId, color: s.color, kind: rankKind(r), value: v, values: r === 'A' ? [1, 11] : [v], countByDecks: decksMap((d) => d) }
    });
  },
  value(arg, key) {
    const v = Number(arg);
    const ranks = ranksOfValue(v);
    return base(key, {
      title: `Kartenwert ${v === 1 ? '1/11 (Ass)' : v}`,
      text: `Wert ${v === 1 ? '1 oder 11' : v}: ${ranks.join(', ')} – ${ranks.length * 4} Karten pro Deck (${pct(ranks.length * 4 / 52)} des Schuhs).`,
      handValue: v,
      data: { value: v, ranks, perDeck: ranks.length * 4, share: r8(ranks.length * 4 / 52), countByDecks: decksMap((d) => ranks.length * 4 * d) }
    });
  },
  ace(rule, key) {
    if (rule === 'dual') {
      const a = handValue([1, 5]), b = handValue([1, 5, 10]);
      return base(key, {
        title: 'Ass zählt 1 oder 11',
        text: `Ein Ass zählt 11, solange die Hand dadurch nicht über 21 geht, sonst 1. Beispiel: A+5 = ${handLabel(a)}, mit einer weiteren 10 = ${handLabel(b)}.`,
        data: { examples: [{ cards: ['A', '5'], total: a.total, soft: a.soft }, { cards: ['A', '5', 'T'], total: b.total, soft: b.soft }] }
      });
    }
    if (rule === 'one-eleven') {
      let checked = 0, twoElevenPossible = 0;
      for (let n = 2; n <= 4; n++) for (const m of multisets(n)) {
        const aces = m.filter((v) => v === 1).length;
        if (aces < 2) continue;
        checked += 1;
        const hard = m.reduce((s, v) => s + v, 0);
        if (hard + 20 <= 21) twoElevenPossible += 1;
      }
      return base(key, {
        title: 'Höchstens ein Ass zählt 11',
        text: `Zwei Asse als 11 ergäben schon 22. Geprüft an ${checked} Kartenkombinationen mit mehreren Assen: In keiner können zwei Asse gleichzeitig 11 zählen.`,
        data: { checked, twoElevenPossible }
      });
    }
    // soft: Eine Soft-Hand kann durch eine weitere Karte nicht überkaufen.
    let checked = 0, busts = 0;
    for (const s of handStates()) {
      if (!s.ace || s.hard + 10 > 21) continue;
      for (const v of VALUES) { checked += 1; if (addCard(s.hard, true, v).bust) busts += 1; }
    }
    return base(key, {
      title: 'Soft-Hand kann mit einer Karte nicht überkaufen',
      text: `Bei einer Soft-Hand zählt ein Ass 11. Kommt eine Karte dazu, die 21 überschreiten würde, zählt das Ass wieder 1. Geprüft an ${checked} Fällen: ${busts} Bust.`,
      data: { checked, busts }
    });
  },
  type(t, key) {
    const two = multisets(2).map((m) => ({ m, h: handValue(m) }));
    const count = (pred) => two.filter(({ h }) => pred(h)).length;
    if (t === 'hard') {
      const n = count((h) => !h.soft && !h.blackjack);
      return base(key, { title: 'Handtyp Hart', handType: 'hard', text: `Hart: Die Hand hat kein Ass oder jedes Ass zählt 1. ${n} der 55 Startkombinationen (Wertklassen) sind hart.`, data: { twoCardClasses: n } });
    }
    if (t === 'soft') {
      const n = count((h) => h.soft && !h.blackjack);
      return base(key, { title: 'Handtyp Soft', handType: 'soft', text: `Soft: Ein Ass zählt 11, ohne dass die Hand über 21 geht. ${n} der 55 Startkombinationen sind soft (ohne Blackjack). Durch weitere Karten kann eine Soft-Hand hart werden.`, data: { twoCardClasses: n } });
    }
    if (t === 'pair') {
      const n = count((h) => h.pair);
      return base(key, { title: 'Kartenpaar', handType: 'pair', text: `Paar: zwei Startkarten mit gleichem Wert. ${n} Wertpaare (A,A bis 10,10); nach Rang gibt es 13 gleiche Paare (z. B. K,K). Paare können hart (8,8) oder soft (A,A) sein.`, data: { valuePairs: n, sameRankPairs: RANKS.length } });
    }
    if (t === 'blackjack') {
      const n = count((h) => h.blackjack);
      const prob = decksMap((d) => { const N = 52 * d; return r8(2 * (4 * d / N) * (16 * d / (N - 1))); });
      return base(key, {
        title: 'Natürlicher Blackjack', handType: 'blackjack',
        text: `Blackjack: Ass und Zehnerwert als erste zwei Karten. Nur ${n} der 55 Startkombinationen. Wahrscheinlichkeit: 1 Deck ${pct(prob[1])}, 8 Decks ${pct(prob[8])}. 21 mit drei oder mehr Karten ist kein Blackjack.`,
        data: { twoCardClasses: n, probability: prob }
      });
    }
    // bust
    const maxTwo = Math.max(...two.map(({ h }) => h.total));
    let minCards = null;
    for (let n = 2; n <= 4 && minCards == null; n++) if (multisets(n).some((m) => handValue(m).bust)) minCards = n;
    return base(key, { title: 'Bust (überkauft)', handType: 'bust', text: `Bust: Der Handwert liegt über 21. Mit zwei Karten ist das unmöglich (höchstens ${maxTwo}); frühestens mit ${minCards} Karten.`, data: { maxTwoCardTotal: maxTwo, minCards } });
  },
  p2(arg, key) {
    const [a, b] = arg.split('-').map(Number);
    const h = handValue([a, b]);
    const type = handType(h);
    const combos = decksMap((d) => physicalCombinations(countsOf([a, b]), d));
    return base(key, {
      title: `${lbl([a, b]).join(' + ')} = ${handLabel(h)}${h.pair ? ' (Paar)' : ''}`,
      text: `${lbl([a, b]).join(' + ')} ergibt ${handLabel(h)}${h.pair ? ', ein Paar' : ''}. Physisch ${combos[1]} Kombinationen bei 1 Deck, ${combos[8]} bei 8 Decks.`,
      cards: lbl([a, b]), playerHand: { values: [a, b], cards: 2 }, handValue: h.total, handType: type,
      data: { total: h.total, hard: h.hard, soft: h.soft, pair: h.pair, blackjack: h.blackjack, combos }
    });
  },
  pn(arg, key) {
    const s = parseState(arg);
    const st = aliveStates(3).find((x) => x.key === arg);
    const soft = s.ace && s.hard + 10 <= 21;
    const total = soft ? s.hard + 10 : s.hard;
    const counts = Object.values(st.byCards).reduce((x, y) => x + y, 0);
    const ns = Object.keys(st.byCards).map(Number);
    const ex = exampleFor(s.hard, s.ace, 3);
    return base(key, {
      title: `${soft ? 'Soft' : 'Hart'} ${total} mit 3+ Karten${s.ace ? ' (mit Ass)' : ''}`,
      text: `${counts === 1 ? 'Eine Kartenkombination' : `${counts} verschiedene Kartenkombinationen`} mit ${Math.min(...ns) === Math.max(...ns) ? Math.min(...ns) : `${Math.min(...ns)} bis ${Math.max(...ns)}`} Karten ${counts === 1 ? 'ergibt' : 'ergeben'} ${soft ? 'Soft' : 'Hart'} ${total}${s.ace && !soft ? ' (Ass zählt 1)' : ''}.${counts > 1 ? ' Sie verhalten sich bei jeder weiteren Karte gleich und werden darum als ein Zustand gespeichert.' : ''}`,
      cards: lbl(ex), playerHand: { state: arg, minCards: Math.min(...ns), maxCards: Math.max(...ns) }, handValue: total, handType: soft ? 'soft' : 'hard',
      data: { hard: s.hard, ace: s.ace, total, soft, byCards: st.byCards, classes: counts, example: lbl(ex) }
    });
  },
  bust(arg, key) {
    const t = Number(arg);
    const ways = [];
    for (let v = 10; v >= 1; v--) { const h = t - v; if (h >= 12 && h <= 21) ways.push({ before: h, card: VALUE_LABEL(v) }); }
    return base(key, {
      title: `Bust mit ${t}`,
      text: `${t} ist überkauft. Es entsteht aus einer harten Summe von ${ways[0].before}${ways.length > 1 ? ` bis ${ways[ways.length - 1].before}` : ''} plus einer passenden Karte (${ways.length} Möglichkeiten).`,
      playerHand: { bustTotal: t }, handValue: t, handType: 'bust', valid: true,
      data: { total: t, ways }
    });
  },
  dh(arg, key) {
    const s = parseState(arg);
    const soft = s.ace && s.hard + 10 <= 21;
    const total = soft ? s.hard + 10 : s.hard;
    const act = (rule) => (dealerDraws(total, soft, rule) ? 'zieht' : 'steht');
    const ex = exampleFor(s.hard, s.ace, 2);
    return base(key, {
      title: `Dealer ${soft ? 'Soft' : 'Hart'} ${total}${s.ace && !soft ? ' (Ass = 1)' : ''}`,
      text: `Dealer mit ${soft ? 'Soft' : 'Hart'} ${total}: ${act('s17') === act('h17') ? `${act('s17')} immer` : `steht bei „Steht auf Soft 17“, zieht bei „Zieht auf Soft 17“`}. Der Dealer folgt festen Regeln und entscheidet nichts.`,
      cards: lbl(ex), dealerHand: { state: arg }, handValue: total, handType: soft ? 'soft' : 'hard',
      data: { hard: s.hard, ace: s.ace, total, soft, s17: act('s17'), h17: act('h17') }
    });
  },
  up(c, key) {
    const u = upValue(c);
    const starts = VALUES.map((v) => { const h = handValue([u, v]); return { hole: VALUE_LABEL(v), total: h.total, soft: h.soft, blackjack: h.blackjack }; });
    const bj = starts.some((x) => x.blackjack);
    const totals = starts.map((x) => x.total);
    return base(key, {
      title: `Offene Dealerkarte ${upName(c)}`,
      text: `Sichtbar ist nur ${upThe(c)}; die verdeckte Karte ist unbekannt. Möglich sind Startsummen von ${Math.min(...totals)} bis ${Math.max(...totals)}${bj ? ', auch ein Blackjack' : ', ein Blackjack ist ausgeschlossen'}. Yumeko behandelt die verdeckte Karte nicht als bekannt.`,
      dealerHand: { visible: [c], hidden: 1, hiddenKnown: false }, handValue: null,
      data: { up: c, visibleValue: u, hiddenKnown: false, possibleStarts: starts, blackjackPossible: bj }
    });
  },
  dd(arg, key) {
    const [c, d, rule] = arg.split(':');
    const decks = Number(d);
    const r = dealerDistribution(upValue(c), decks, rule);
    const dist = Object.fromEntries(Object.entries(r.dist).map(([k, v]) => [k, r8(v)]));
    return base(key, {
      title: `Dealer ${upName(c)} · ${decks} ${decks === 1 ? 'Deck' : 'Decks'} · ${rule === 's17' ? 'steht' : 'zieht'} auf Soft 17`,
      text: `Dealer zeigt ${upThe(c)}, verdeckte Karte unbekannt, ${decks} ${decks === 1 ? 'Deck' : 'Decks'}: 17 ${pct(dist[17])}, 18 ${pct(dist[18])}, 19 ${pct(dist[19])}, 20 ${pct(dist[20])}, 21 ${pct(dist[21])} (davon Blackjack ${pct(dist.blackjack)}), Bust ${pct(dist.bust)}. Höchstens ${r.maxCards} Karten.`,
      dealerHand: { visible: [c], hidden: 1, hiddenKnown: false }, decks,
      data: { up: c, rule, dist, maxCards: r.maxCards, exact: true }
    });
  },
  sit(arg, key) {
    const [rowId, c] = arg.split(':');
    const row = MATRIX.find((r) => r.id === rowId);
    const finals = ['17', '18', '19', '20', '21', 'blackjack', 'bust'];
    const upBJ = c === 'A' || c === '10';
    const outcomes = {};
    for (const t of row.totals) {
      outcomes[t] = {};
      for (const f of finals) {
        if (f === 'blackjack' && !upBJ) continue;
        const dealer = f === 'bust' ? { bust: true, total: 22, blackjack: false } : f === 'blackjack' ? { total: 21, blackjack: true, bust: false } : { total: Number(f), blackjack: false, bust: false };
        outcomes[t][f] = compareFinal({ total: t, blackjack: false, bust: false }, dealer);
      }
    }
    const first = outcomes[row.totals[0]];
    const wins = finals.filter((f) => first[f] === 'gewinnt').map((f) => (f === 'bust' ? 'Bust' : f));
    return base(key, {
      title: `${row.label} gegen ${upName(c)}`,
      text: `${row.label} gegen ${upOpen(c)} (verdeckte Karte unbekannt): Als Endstand ${wins.length === 1 ? 'gewinnt die Hand nur, wenn der Dealer überkauft' : `gewinnt die Hand gegen ${wins.join(', ')}`}${upBJ ? '; gegen einen Dealer-Blackjack verliert sie' : '; ein Dealer-Blackjack ist ausgeschlossen'}. Keine Spielentscheidung – nur Vergleich der Endhände.`,
      playerHand: { row: row.id, label: row.label, totals: row.totals, soft: row.soft }, dealerHand: { visible: [c], hidden: 1, hiddenKnown: false },
      handType: row.soft ? 'soft' : 'hard',
      data: { row: row.id, up: c, dealerBlackjackPossible: upBJ, outcomes }
    });
  },
  tr(arg, key) {
    const s = parseState(arg);
    const soft = s.ace && s.hard + 10 <= 21;
    const total = soft ? s.hard + 10 : s.hard;
    const next = VALUES.map((v) => {
      const r = addCard(s.hard, s.ace, v);
      const change = r.bust ? 'bust' : (soft && !r.soft ? 'soft→hart' : (!soft && r.soft ? 'hart→soft' : 'gleich'));
      return { card: VALUE_LABEL(v), total: r.total, soft: r.soft, bust: r.bust, change };
    });
    const busts = next.filter((n) => n.bust).length;
    const toHard = next.filter((n) => n.change === 'soft→hart').length;
    return base(key, {
      title: `${soft ? 'Soft' : 'Hart'} ${total} + eine Karte`,
      text: `Von ${soft ? 'Soft' : 'Hart'} ${total} führen ${busts} der 10 Kartenwerte zu Bust${toHard ? `, ${toHard} machen die Hand hart` : ''}.`,
      handValue: total, handType: soft ? 'soft' : 'hard',
      data: { hard: s.hard, ace: s.ace, total, soft, next }
    });
  },
  deck(arg, key) {
    const d = Number(arg);
    const shoe = shoeByValue(d);
    return base(key, {
      title: `${d} ${d === 1 ? 'Deck' : 'Decks'}: ${52 * d} Karten`,
      text: `${d} ${d === 1 ? 'Deck' : 'Decks'} = ${52 * d} Karten: je Rang ${4 * d}, je bestimmter Karte (z. B. Herz-Ass) ${d}×, ${shoe[10]} Zehnerwerte, ${shoe[1]} Asse.`,
      decks: d,
      data: { total: 52 * d, perRank: 4 * d, perCard: d, byValue: Object.fromEntries(VALUES.map((v) => [VALUE_LABEL(v), shoe[v]])), identicalCopies: d }
    });
  },
  combo(arg, key) {
    const [v, k] = arg.split('x').map(Number);
    const need = minDecksFor(v, k);
    const cards = new Array(k).fill(v === 1 ? 'A' : String(v));
    const validBy = decksMap((d) => validateCards(cards, d).valid);
    const h = handValue(new Array(k).fill(v));
    return base(key, {
      title: `${k}× ${VALUE_LABEL(v)} in einer Hand`,
      text: `${k}× ${v === 1 ? 'Ass' : v} (${handLabel(h)}) ist erst ab ${need} Decks möglich – mit ${need - 1 === 0 ? '' : `1–${need - 1} Decks `}${need > 1 ? 'ungültig' : 'immer gültig'}.`,
      cards: lbl(new Array(k).fill(v)), handValue: h.total, handType: handType(h), valid: need <= 8,
      data: { value: v, count: k, minDecks: need, validBy }
    });
  }
};

function countsOf(values) {
  const c = new Array(11).fill(0);
  for (const v of values) c[v] += 1;
  return c;
}

// ---------- Rechenweg B: Erkenntnisse unabhängig überprüfen ----------

/** Prüft eine berechnete Erkenntnis mit dem unabhängigen Rechenweg. -> { ok, errors } */
export function verify(key, content) {
  const errors = [];
  const expect = (cond, msg) => { if (!cond) errors.push(msg); };
  const kind = kindOf(key);
  const arg = key.slice(kind.length + 1);
  const d = content && content.data;
  if (!content || content.unit !== key || !d) return { ok: false, errors: ['Inhalt fehlt oder gehört zu einer anderen Einheit.'] };
  switch (kind) {
    case 'suit': {
      expect(refSuitColor(arg) === d.color, `Farbe ${arg}: ${d.color} statt ${refSuitColor(arg)}`);
      expect('A23456789TJQK'.length === d.perDeck, 'Karten pro Farbe');
      break;
    }
    case 'rank': {
      expect(refRankValue(arg) === d.value, `Wert ${arg}`);
      expect(refRankCount(1) === d.perDeck, 'Anzahl pro Deck');
      expect((arg === 'A') === (d.values.length === 2 && d.values.includes(11)), 'Ass-Werte');
      break;
    }
    case 'card': {
      const r = arg.slice(0, -1), s = arg.slice(-1);
      expect(refRankValue(r) === d.value, `Wert ${arg}`);
      expect(refSuitColor(s) === d.color, `Farbe ${arg}`);
      for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) expect(refCardCount(n) === d.countByDecks[n], `Anzahl bei ${n} Decks`);
      break;
    }
    case 'value': {
      const v = Number(arg);
      const ranks = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'].filter((r) => refRankValue(r) === v);
      expect(JSON.stringify(ranks) === JSON.stringify(d.ranks), `Ränge mit Wert ${v}`);
      expect(ranks.length * refRankCount(1) === d.perDeck, 'Anzahl pro Deck');
      for (const n of [1, 8]) expect(ranks.length * refRankCount(n) === d.countByDecks[n], `Anzahl bei ${n} Decks`);
      break;
    }
    case 'ace': {
      if (arg === 'dual') {
        const a = refHand([1, 5]), b = refHand([1, 5, 10]);
        expect(a.total === 16 && a.soft && d.examples[0].total === 16 && d.examples[0].soft, 'A+5 = Soft 16');
        expect(b.total === 16 && !b.soft && d.examples[1].total === 16 && !d.examples[1].soft, 'A+5+T = Hart 16');
      } else if (arg === 'one-eleven') {
        // Brute force: alle Hände mit 2–4 Karten und ≥2 Assen; keine darf zwei Elfer haben.
        let checked = 0;
        const rec = (cards, min) => {
          if (cards.length >= 2 && cards.filter((x) => x === 1).length >= 2) {
            checked += 1;
            const base2 = cards.reduce((s, x) => s + x, 0) - 2 + 22; // zwei Asse als 11
            expect(base2 > 21, `Zwei Elfer möglich bei ${cards}`);
          }
          if (cards.length < 4) for (let v = min; v <= 10; v++) rec([...cards, v], v);
        };
        rec([], 1);
        expect(checked === d.checked && d.twoElevenPossible === 0, `geprüfte Fälle ${checked} vs ${d.checked}`);
      } else {
        let checked = 0, busts = 0;
        for (let hard = 2; hard <= 11; hard++) {
          const ex = exampleFor(hard, true, 2);
          if (!refHand(ex).soft) continue;
          for (let v = 1; v <= 10; v++) { checked += 1; if (refHand([...ex, v]).bust) busts += 1; }
        }
        expect(checked === d.checked && busts === d.busts && busts === 0, `Soft-Fälle ${checked}/${busts}`);
      }
      break;
    }
    case 'type': {
      const two = [];
      for (let a = 1; a <= 10; a++) for (let b = a; b <= 10; b++) two.push(refHand([a, b]));
      if (arg === 'hard') expect(two.filter((h) => !h.soft && !h.blackjack).length === d.twoCardClasses, 'harte Startklassen');
      if (arg === 'soft') expect(two.filter((h) => h.soft && !h.blackjack).length === d.twoCardClasses, 'Soft-Startklassen');
      if (arg === 'pair') expect(two.filter((h) => h.pair).length === d.valuePairs && d.sameRankPairs === 13, 'Paare');
      if (arg === 'blackjack') {
        expect(two.filter((h) => h.blackjack).length === d.twoCardClasses, 'Blackjack-Klassen');
        for (const n of [1, 2, 6, 8]) {
          // Geordnete Ziehungen über alle 13×13 Rangpaare zählen.
          const ranks = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
          const per = refRankCount(n), N = 13 * per;
          let hits = 0;
          for (const x of ranks) for (const y of ranks) {
            const ways = per * (x === y ? per - 1 : per);
            const vs = [refRankValue(x), refRankValue(y)].sort((p, q) => p - q);
            if (vs[0] === 1 && vs[1] === 10) hits += ways;
          }
          expect(close(hits / (N * (N - 1)), d.probability[n], 1e-8), `Blackjack-Wahrscheinlichkeit ${n} Decks`);
        }
      }
      if (arg === 'bust') {
        expect(two.every((h) => !h.bust) && Math.max(...two.map((h) => h.total)) === d.maxTwoCardTotal, 'max. 2-Karten-Summe');
        expect(refHand([10, 10, 2]).bust && d.minCards === 3, 'Bust ab 3 Karten');
      }
      break;
    }
    case 'p2': {
      const [a, b] = arg.split('-').map(Number);
      const h = refHand([a, b]);
      expect(h.total === d.total && h.soft === d.soft && h.pair === d.pair && h.blackjack === d.blackjack, `Handwert ${arg}`);
      const want = h.blackjack ? 'blackjack' : h.soft ? 'soft' : 'hard';
      expect(content.handType === want, 'Handtyp');
      for (const n of [1, 2, 8]) {
        const na = (a === 10 ? 4 : 1) * refRankCount(n), nb = (b === 10 ? 4 : 1) * refRankCount(n);
        const pairs = a === b ? (na * (na - 1)) / 2 : na * nb;
        expect(pairs === d.combos[n], `physische Kombinationen ${arg} bei ${n} Decks`);
      }
      break;
    }
    case 'pn': {
      const s = parseState(arg);
      for (const [n, cnt] of Object.entries(d.byCards)) expect(refCountAlive(Number(n), s.hard, s.ace) === cnt, `${cnt} Kombinationen mit ${n} Karten`);
      expect(refCountAlive(Number(Math.max(...Object.keys(d.byCards).map(Number))) + 1, s.hard, s.ace) === 0, 'keine Kombination mit mehr Karten');
      const ex = d.example.map((x) => refRankValue(x === 'T' ? '10' : x));
      const h = refHand(ex);
      expect(ex.length >= 3 && h.total === d.total && h.soft === d.soft, `Beispiel ${d.example}`);
      break;
    }
    case 'bust': {
      const t = Number(arg);
      for (const w of d.ways) {
        const v = refRankValue(w.card === 'T' ? '10' : w.card);
        const ex = [...exampleFor(w.before, false, 2), v];
        const h = refHand(ex);
        expect(h.bust && h.total === t, `${w.before} + ${w.card}`);
      }
      let n = 0;
      for (let v = 1; v <= 10; v++) if (t - v >= 12 && t - v <= 21) n += 1;
      expect(n === d.ways.length && n > 0, 'Anzahl Wege');
      break;
    }
    case 'dh': {
      const s = parseState(arg);
      const h = refHand(exampleFor(s.hard, s.ace, 2));
      expect(h.total === d.total && h.soft === d.soft, `Dealer-Hand ${arg}`);
      const stands = (rule) => (h.total > 17 || (h.total === 17 && !(h.soft && rule === 'h17')));
      expect((stands('s17') ? 'steht' : 'zieht') === d.s17, 'Regel steht auf Soft 17');
      expect((stands('h17') ? 'steht' : 'zieht') === d.h17, 'Regel zieht auf Soft 17');
      break;
    }
    case 'up': {
      const u = refRankValue(arg);
      expect(d.hiddenKnown === false && content.dealerHand.hiddenKnown === false, 'verdeckte Karte darf nicht bekannt sein');
      d.possibleStarts.forEach((x, i) => {
        const h = refHand([u, i + 1]);
        expect(h.total === x.total && h.soft === x.soft && h.blackjack === x.blackjack, `Startsumme mit ${x.hole}`);
      });
      expect(d.blackjackPossible === (u === 1 || u === 10), 'Blackjack möglich');
      break;
    }
    case 'dd': {
      const [c, n, rule] = arg.split(':');
      const r = refDealerDistribution(refRankValue(c), Number(n), rule);
      for (const k of ['17', '18', '19', '20', '21', 'bust', 'blackjack']) expect(close(r.dist[k], d.dist[k], 2e-8), `Wahrscheinlichkeit ${k}`);
      const sum = ['17', '18', '19', '20', '21', 'bust'].reduce((s, k) => s + d.dist[k], 0);
      expect(close(sum, 1, 1e-6), 'Summe = 100 %');
      expect(r.maxCards === d.maxCards, `höchstens ${r.maxCards} Karten`);
      break;
    }
    case 'sit': {
      const [rowId, c] = arg.split(':');
      const row = MATRIX.find((x) => x.id === rowId);
      const upBJ = refRankValue(c) === 1 || refRankValue(c) === 10;
      expect(d.dealerBlackjackPossible === upBJ, 'Dealer-Blackjack möglich');
      for (const t of row.totals) for (const [f, res] of Object.entries(d.outcomes[t])) {
        let want;
        if (f === 'bust') want = 'gewinnt';
        else if (f === 'blackjack') want = 'verliert';
        else want = t > Number(f) ? 'gewinnt' : t < Number(f) ? 'verliert' : 'unentschieden';
        expect(res === want, `${t} gegen ${f}`);
      }
      expect(content.dealerHand.hiddenKnown === false, 'verdeckte Karte unbekannt');
      break;
    }
    case 'tr': {
      const s = parseState(arg);
      const ex = exampleFor(s.hard, s.ace, 2);
      const before = refHand(ex);
      expect(before.total === d.total && before.soft === d.soft, 'Ausgangswert');
      d.next.forEach((n, i) => {
        const h = refHand([...ex, i + 1]);
        expect(h.total === n.total && h.soft === n.soft && h.bust === n.bust, `+${n.card}`);
      });
      break;
    }
    case 'deck': {
      const n = Number(arg);
      // Kartenschuh tatsächlich aufbauen und abzählen.
      const shoe = [];
      for (let k = 0; k < n; k++) for (const s of ['S', 'H', 'D', 'C']) for (const r of 'A23456789TJQK') shoe.push(r + s);
      expect(shoe.length === d.total, 'Gesamtzahl');
      expect(shoe.filter((x) => x[0] === 'A').length === d.perRank, 'je Rang');
      expect(shoe.filter((x) => x === 'AH').length === d.perCard, 'je Karte');
      expect(shoe.filter((x) => 'TJQK'.includes(x[0])).length === d.byValue.T, 'Zehnerwerte');
      break;
    }
    case 'combo': {
      const [v, k] = arg.split('x').map(Number);
      for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) expect((k <= refRankCount(n) * (v === 10 ? 4 : 1)) === d.validBy[n], `Gültigkeit bei ${n} Decks`);
      const h = refHand(new Array(k).fill(v));
      expect(h.total === content.handValue && !h.bust, 'Handwert');
      break;
    }
    default:
      errors.push(`Keine Prüfung für ${kind}.`);
  }
  return { ok: errors.length === 0, errors };
}

/** Berechnen + unabhängig prüfen (läuft im Web Worker). */
export function learnUnit(key) {
  const content = compute(key);
  const check = verify(key, content);
  return { key, category: categoryOf(key), content, check };
}

/**
 * Beliebige Kartenkombination auf Abruf analysieren (nicht gespeichert, aber aus dem gelernten
 * Regelwerk ableitbar). cards: Rang-Strings oder { rank, suit }.
 */
export function analyzeCards(cards, decks = 6) {
  const ranks = cards.map((c) => (typeof c === 'string' ? c : c.rank));
  const values = ranks.map(rankValue);
  const h = handValue(values);
  const validity = validateCards(cards, decks);
  const sorted = [...values].sort((a, b) => a - b);
  const classKey = values.length === 2 ? `p2:${sorted[0]}-${sorted[1]}` : h.bust ? `bust:${Math.min(h.total, 31)}` : `pn:${h.aces ? 'a' : 'h'}${h.hard}`;
  return { cards: ranks, total: h.total, soft: h.soft, bust: h.bust, blackjack: h.blackjack, pair: h.pair, type: handType(h), label: handLabel(h), valid: validity.valid, errors: validity.errors, decks, classKey };
}

export { TYPE_LABEL, choose };
