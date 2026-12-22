// Yumeko › AI Table › Blackjack-Simulation (Phase 5).
//
// Eigenständige, reine Spiellogik für Yumekos virtuellen Trainingstisch (Sim-Geld, kein Echtgeld).
// Bewusst unabhängig von der Strategie-Engine der App (js/strategy/): Yumeko übernimmt KEINE
// vorgefertigte Strategie. Hier gibt es nur Regeln (Kartenwerte, Dealer-Regeln, Auszahlungen) –
// welche Aktion gewählt wird, entscheidet allein die übergebene Entscheidungsfunktion (policy).
//
// Informationsschutz: Die Entscheidungsfunktion erhält ausschliesslich sichtbare Informationen
// (eigene Karten, offene Dealerkarte, erlaubte Aktionen, Tischregeln). Die verdeckte Dealerkarte
// und der Kartenschuh werden ihr nie übergeben (siehe observation()).
//
// Ablauf einer Runde: Spieler, Dealer offen, Spieler, Dealer verdeckt. Bei offenem Ass oder
// Zehnwert prüft der Dealer auf Blackjack (Peek). Teilen einmal pro Runde (gleicher Kartenwert,
// also z. B. auch König + Dame); geteilte Asse erhalten je genau eine Karte. Verdoppeln nur mit
// den ersten zwei Karten (nach dem Teilen nur mit Regel DAS). Keine Versicherung, kein Aufgeben
// (beides gibt es in der App seit 0.6.0 nicht mehr). Neu gemischt wird nach 75 % des Schuhs.
// Reine Logik ohne DOM -> läuft im Web Worker, im Hauptthread und in den Tests.

import { decideBet } from './bet-policy.js';

export const RANKS = Object.freeze(['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K']);
export const SUITS = Object.freeze(['♠', '♥', '♦', '♣']);
export const UPS = Object.freeze(['2', '3', '4', '5', '6', '7', '8', '9', '10', 'A']);
export const ACTIONS = Object.freeze(['stand', 'hit', 'double', 'split']);
export const ACTION_LABEL = Object.freeze({ stand: 'Stand', hit: 'Hit', double: 'Double', split: 'Split' });
export const ACTION_DE = Object.freeze({ stand: 'Stehen', hit: 'Ziehen', double: 'Verdoppeln', split: 'Teilen' });
export const PENETRATION = 0.75;
export const MIN_DECKS = 1;
export const MAX_DECKS = 8;

/** Ergebnis-Kategorien je Spielerhand (Bust getrennt von Lose, keine Doppelzählung). */
export const OUTCOMES = Object.freeze(['win', 'loss', 'bust', 'push']);

// ---------- Regeln ----------

/** Wählbare Tischregeln (AI Table). Deckanzahl wird separat gewählt (1–8). */
export const RULE_PRESETS = Object.freeze([
  { id: 's17-32-das', label: 'S17 · 3:2 · DAS', soft17: 's17', payout: '3:2', das: true },
  { id: 'h17-32-das', label: 'H17 · 3:2 · DAS', soft17: 'h17', payout: '3:2', das: true },
  { id: 's17-32-nodas', label: 'S17 · 3:2 · ohne DAS', soft17: 's17', payout: '3:2', das: false },
  { id: 'h17-32-nodas', label: 'H17 · 3:2 · ohne DAS', soft17: 'h17', payout: '3:2', das: false },
  { id: 's17-65-das', label: 'S17 · 6:5 · DAS', soft17: 's17', payout: '6:5', das: true },
  { id: 'h17-65-das', label: 'H17 · 6:5 · DAS', soft17: 'h17', payout: '6:5', das: true }
]);

/** Vollständige, geprüfte Tischregeln. */
export function tableRules({ decks = 6, preset = 's17-32-das' } = {}) {
  const p = RULE_PRESETS.find((x) => x.id === preset) || RULE_PRESETS[0];
  const d = Math.round(Number(decks));
  if (!Number.isInteger(d) || d < MIN_DECKS || d > MAX_DECKS) throw new Error(`Deckanzahl ${decks} ist nicht erlaubt (1–8).`);
  return { decks: d, preset: p.id, soft17: p.soft17, payout: p.payout, das: p.das, peek: true, maxSplits: 1, label: `${d} ${d === 1 ? 'Deck' : 'Decks'} · ${p.label}` };
}

/** Eindeutiger Schlüssel einer Regelkombination (Lernstatistik und Profile hängen daran). */
export function rulesKey(r) {
  return `${r.decks}d-${r.soft17}-${r.payout === '6:5' ? '65' : '32'}-${r.das ? 'das' : 'nodas'}`;
}

export function rulesFromKey(key) {
  const m = /^([1-8])d-(s17|h17)-(32|65)-(das|nodas)$/.exec(String(key));
  if (!m) return null;
  const preset = `${m[2]}-${m[3]}-${m[4]}`;
  return RULE_PRESETS.some((p) => p.id === preset) ? tableRules({ decks: Number(m[1]), preset }) : null;
}

// ---------- Zufall (reproduzierbar, Zustand speicherbar) ----------

/** mulberry32 mit lesbarem Zustand (für Wiederaufnahme nach Unterbrechung). */
export class Rng {
  constructor(seed = 1) { this.state = seed >>> 0; }
  next() {
    this.state = (this.state + 0x6D2B79F5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int(n) { return Math.floor(this.next() * n); }
}

/** Startwert aus Text (z. B. getrennte Startwerte für Training und Test). */
export function seedFrom(text) {
  let h = 2166136261;
  for (const ch of String(text)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

// ---------- Karten ----------

export const rankOf = (c) => RANKS[c % 13];
export const suitOf = (c) => SUITS[Math.floor(c / 13) % 4];
/** Kartenwert: Ass = 1 (zählt als 11, wenn es die Hand nicht überkauft), Bildkarten = 10. */
export const valueOf = (c) => { const r = c % 13; return r === 0 ? 1 : r >= 9 ? 10 : r + 1; };
export const cardText = (c) => `${rankOf(c)}${suitOf(c)}`;
export const upLabel = (c) => { const v = valueOf(c); return v === 1 ? 'A' : String(v); };

/** Handwert aus Karten (Zahlen 0..51 oder Kartenwerte 1..10 mit values=true). */
export function handTotal(cards, values = false) {
  let t = 0, ace = false;
  for (const c of cards) { const v = values ? c : valueOf(c); t += v; if (v === 1) ace = true; }
  const soft = ace && t + 10 <= 21;
  return { total: soft ? t + 10 : t, soft, bust: t > 21 };
}

export const isBlackjack = (cards) => cards.length === 2 && handTotal(cards).total === 21;

// ---------- Kartenschuh ----------

export function newShoe(decks, rng) {
  const cards = [];
  for (let d = 0; d < decks; d++) for (let i = 0; i < 52; i++) cards.push(i);
  for (let i = cards.length - 1; i > 0; i--) {
    const j = rng.int(i + 1);
    const x = cards[i]; cards[i] = cards[j]; cards[j] = x;
  }
  return { cards, pos: 0, cut: Math.floor(cards.length * PENETRATION), shuffles: 1 };
}

function draw(shoe) {
  if (shoe.pos >= shoe.cards.length) throw new Error('Kartenschuh leer.');
  return shoe.cards[shoe.pos++];
}

/** Karte mit bestimmtem Wert aus dem Rest des Schuhs nach vorne holen (Szenario-Training). */
function drawValue(shoe, value) {
  for (let i = shoe.pos; i < shoe.cards.length; i++) {
    if (valueOf(shoe.cards[i]) === value) {
      const x = shoe.cards[i]; shoe.cards[i] = shoe.cards[shoe.pos]; shoe.cards[shoe.pos] = x;
      return draw(shoe);
    }
  }
  return null;
}

// ---------- Spielsituationen ----------

/** Situation (Zeile der Lerntabelle) einer Hand: H5–H21, S13–S21, P2–P10, PA. */
export function stateOf(cards, pairPossible) {
  if (pairPossible && cards.length === 2 && valueOf(cards[0]) === valueOf(cards[1])) {
    const v = valueOf(cards[0]);
    return `P${v === 1 ? 'A' : v}`;
  }
  const h = handTotal(cards);
  return `${h.soft ? 'S' : 'H'}${h.total}`;
}

export const cellKey = (state, up) => `${state}:${up}`;

/** Alle Situationen, in denen Yumeko entscheidet (370 Zellen = 37 Zeilen × 10 Dealerkarten).
 *  Hart 4 entsteht nur nach dem Teilen von Zweien (kein erneutes Teilen). */
export const STATE_ROWS = Object.freeze([
  ...Array.from({ length: 18 }, (_, i) => `H${i + 4}`),
  ...Array.from({ length: 9 }, (_, i) => `S${i + 13}`),
  ...['P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8', 'P9', 'P10', 'PA']
]);
export const ALL_CELLS = Object.freeze(STATE_ROWS.flatMap((s) => UPS.map((u) => cellKey(s, u))));
/** Zellen, die eine vollständige Strategie abdecken muss (ohne Hart 4, das nur nach dem Teilen von Zweien vorkommt). */
export const REQUIRED_CELLS = Object.freeze(ALL_CELLS.filter((c) => !c.startsWith('H4:')));

export function stateLabel(state) {
  const m = /^([HSP])(\w+)$/.exec(state);
  if (!m) return state;
  if (m[1] === 'P') return `Paar ${m[2] === 'A' ? 'Asse' : m[2]}`;
  return `${m[1] === 'H' ? 'Hart' : 'Soft'} ${m[2]}`;
}
export const cellLabel = (cell) => { const [s, u] = cell.split(':'); return `${stateLabel(s)} gegen ${u === 'A' ? 'Ass' : u}`; };

/** Kann diese Situation mit genau zwei Karten entstehen? (Nur dann ist Verdoppeln möglich.) */
export function twoCardPossible(state) {
  const m = /^([HSP])(\w+)$/.exec(state);
  if (!m) return false;
  if (m[1] === 'P') return true;
  const t = Number(m[2]);
  return m[1] === 'H' ? t >= 4 && t <= 19 : t >= 13 && t <= 20;
}

/** Aktionen, die in einer Zelle grundsätzlich möglich sind (mit den ersten zwei Karten). */
export function cellActions(cell) {
  const s = cell.split(':')[0];
  const out = ['stand', 'hit'];
  if (twoCardPossible(s)) out.push('double');
  if (s[0] === 'P') out.push('split');
  return out;
}

/** Zufällige Startkarten (Kartenwerte) für eine Situation – für Szenario-Training und Prüfungen. */
export function compositionsFor(state) {
  const m = /^([HSP])(\w+)$/.exec(state);
  if (!m) return [];
  if (m[1] === 'P') { const v = m[2] === 'A' ? 1 : Number(m[2]); return [[v, v]]; }
  const t = Number(m[2]);
  const out = [];
  if (m[1] === 'S') {
    const rest = t - 11;
    if (rest >= 2 && rest <= 9) out.push([1, rest]);
    else if (rest === 10) out.push([1, 2, 8], [1, 3, 7], [1, 4, 6], [1, 5, 5]); // Soft 21 nur mit drei Karten (Ass + 10 wäre Blackjack)
    return out;
  }
  if (t === 4) return []; // Hart 4 entsteht nur nach dem Teilen von Zweien – nicht direkt erzeugbar
  for (let a = 2; a <= 10; a++) for (let b = a + 1; b <= 10; b++) if (a + b === t) out.push([a, b]);
  if (!out.length) {
    // Hart 21 (und andere nur mit drei Karten erreichbare Summen)
    for (let a = 2; a <= 10; a++) for (let b = a; b <= 10; b++) for (let c = b; c <= 10; c++) if (a + b + c === t && !(a === b && b === c)) out.push([a, b, c]);
  }
  return out;
}

/**
 * Startkarten mit genau drei Karten (Kartenwerte) für eine Situation (Phase 10). Damit lässt sich
 * prüfen, was Yumeko "ab drei Karten" tut (Einschätzung a2), und Situationen, die nie mit zwei
 * Karten entstehen (Hart 20/21, Soft 21), lassen sich gezielt als Start erzeugen.
 */
export function compositions3For(state) {
  const m = /^([HSP])(\w+)$/.exec(state);
  if (!m || m[1] === 'P') return [];
  const out = [];
  for (let a = 1; a <= 10; a++) for (let b = a; b <= 10; b++) for (let c = b; c <= 10; c++) {
    const h = handTotal([a, b, c], true);
    if (h.bust) continue;
    if (`${h.soft ? 'S' : 'H'}${h.total}` === state) out.push([a, b, c]);
  }
  return out;
}

/** Situationen, die in normalem Spiel nie die erste Entscheidung einer Hand sind (nur nach Ziehen). */
export function afterHitOnly(state) {
  return !twoCardPossible(state) && !/^P/.test(state);
}

// ---------- Beobachtung: nur sichtbare Informationen ----------

/**
 * Was Yumeko bei einer Entscheidung sieht. Enthält NIE die verdeckte Dealerkarte und nie den
 * Kartenschuh. Eingefroren, damit die Entscheidungsfunktion nichts verändern kann.
 */
export function observation({ hand, upCard, legal, rules, handIndex, handCount }) {
  const up = upLabel(upCard);
  const h = handTotal(hand.cards);
  const state = stateOf(hand.cards, !hand.fromSplit && handCount === 1);
  return Object.freeze({
    cards: Object.freeze(hand.cards.map(cardText)),
    values: Object.freeze(hand.cards.map(valueOf)),
    total: h.total,
    soft: h.soft,
    up,
    state,
    cell: cellKey(state, up),
    twoCards: hand.cards.length === 2,
    // Erste Entscheidung einer (nicht geteilten) Hand: nur hier darf Yumeko bewusst erkunden.
    first: hand.decisions.length === 0 && !hand.fromSplit,
    legal: Object.freeze([...legal]),
    fromSplit: !!hand.fromSplit,
    handIndex,
    handCount,
    rules: Object.freeze({ decks: rules.decks, soft17: rules.soft17, payout: rules.payout, das: rules.das })
  });
}

// ---------- Eine Runde ----------

function dealerDraws(cards, rules) {
  const h = handTotal(cards);
  if (h.total < 17) return true;
  return h.total === 17 && h.soft && rules.soft17 === 'h17';
}

/**
 * Eine Runde spielen.
 * @param {object} p
 * @param {{cards:number[],pos:number,cut:number}} p.shoe
 * @param {Rng} p.rng
 * @param {object} p.rules       tableRules()
 * @param {(obs) => {action:string, reason?:string, explore?:boolean, source?:string}} p.policy
 * @param {number} [p.bet]       Grundeinsatz (Sim-Geld)
 * @param {number} [p.credit]    verfügbares Sim-Geld (für Verdoppeln/Teilen)
 * @param {{player:number[], up:number}|null} [p.forced]  Startkartenwerte (Szenario)
 * @param {(cell:string)=>string|null} [p.firstAction]    erzwungene erste Aktion (Prüfung)
 */
export function playRound({ shoe, rng, rules, policy, bet = 1, credit = Infinity, forced = null, firstAction = null }) {
  if (shoe.pos >= shoe.cut) Object.assign(shoe, newShoe(rules.decks, rng), { shuffles: (shoe.shuffles || 0) + 1 });
  let p1, up, p2, hole, p3 = null;
  if (forced) {
    if (shoe.cards.length - shoe.pos < 30) Object.assign(shoe, newShoe(rules.decks, rng), { shuffles: (shoe.shuffles || 0) + 1 });
    p1 = drawValue(shoe, forced.player[0]);
    up = drawValue(shoe, forced.up);
    p2 = drawValue(shoe, forced.player[1]);
    if (forced.player[2] != null) p3 = drawValue(shoe, forced.player[2]);
    hole = draw(shoe);
    if (p1 == null || up == null || p2 == null || (forced.player[2] != null && p3 == null)) return null;
  } else {
    p1 = draw(shoe); up = draw(shoe); p2 = draw(shoe); hole = draw(shoe);
  }
  const dealer = [up, hole];
  const hands = [{ cards: p3 == null ? [p1, p2] : [p1, p2, p3], bet, doubled: false, fromSplit: false, done: false, decisions: [] }];
  const upV = valueOf(up);
  const payout = rules.payout === '6:5' ? 1.2 : 1.5;
  const round = { dealer, hands, dealerBlackjack: false, playerBlackjack: false, peeked: false, forced: !!forced };

  const dealerBJ = isBlackjack(dealer);
  const playerBJ = !p3 && isBlackjack(hands[0].cards);
  // Peek: Dealer prüft bei offenem Ass oder Zehnwert auf Blackjack.
  if (rules.peek && (upV === 1 || upV === 10)) {
    round.peeked = true;
    if (dealerBJ) {
      round.dealerBlackjack = true;
      const h = hands[0];
      h.done = true;
      h.outcome = playerBJ ? 'push' : 'loss';
      h.net = playerBJ ? 0 : -h.bet;
      round.playerBlackjack = playerBJ;
      return finish(round);
    }
  }
  if (playerBJ) {
    const h = hands[0];
    round.playerBlackjack = true;
    h.done = true;
    if (dealerBJ) { round.dealerBlackjack = true; h.outcome = 'push'; h.net = 0; } else { h.outcome = 'win'; h.net = h.bet * payout; h.blackjack = true; }
    return finish(round);
  }

  let committed = bet;
  let first = true;
  for (let i = 0; i < hands.length; i++) {
    const hand = hands[i];
    while (!hand.done) {
      const t = handTotal(hand.cards);
      if (t.bust) { hand.done = true; break; }
      const legal = ['stand', 'hit'];
      const two = hand.cards.length === 2;
      const canPay = credit - committed >= bet - 1e-9;
      if (two && canPay && (!hand.fromSplit || rules.das)) legal.push('double');
      if (two && hands.length === 1 && !hand.fromSplit && valueOf(hand.cards[0]) === valueOf(hand.cards[1]) && canPay) legal.push('split');
      const obs = observation({ hand, upCard: up, legal, rules, handIndex: i, handCount: hands.length });
      let choice;
      const forcedFirst = first && firstAction ? firstAction(obs.cell) : null;
      if (forcedFirst && legal.includes(forcedFirst)) choice = { action: forcedFirst, reason: 'Vorgegebene Prüfaktion', explore: false, source: 'check' };
      else choice = policy(obs) || {};
      first = false;
      const action = legal.includes(choice.action) ? choice.action : null;
      if (!action) throw new Error(`Ungültige Aktion „${choice.action}“ in ${obs.cell} (erlaubt: ${legal.join(', ')}).`);
      hand.decisions.push({ cell: obs.cell, state: obs.state, up: obs.up, cards: obs.cards, total: obs.total, soft: obs.soft, two, legal, action, reason: choice.reason || '', explore: !!choice.explore, source: choice.source || '' });
      if (action === 'stand') hand.done = true;
      else if (action === 'hit') hand.cards.push(draw(shoe));
      else if (action === 'double') { hand.bet += bet; committed += bet; hand.doubled = true; hand.cards.push(draw(shoe)); hand.done = true; }
      else if (action === 'split') {
        committed += bet;
        const aces = valueOf(hand.cards[0]) === 1;
        const second = { cards: [hand.cards[1]], bet, doubled: false, fromSplit: true, done: false, decisions: [] };
        hand.cards = [hand.cards[0]];
        hand.fromSplit = true;
        hand.splitRoot = true;
        hand.cards.push(draw(shoe));
        second.cards.push(draw(shoe));
        hands.push(second);
        if (aces) { hand.done = true; second.done = true; hand.splitAces = true; second.splitAces = true; }
      }
    }
  }
  // Dealer spielt, wenn mindestens eine Hand nicht überkauft ist.
  if (hands.some((h) => !handTotal(h.cards).bust)) {
    while (dealerDraws(dealer, rules)) dealer.push(draw(shoe));
  }
  const d = handTotal(dealer);
  for (const h of hands) {
    const p = handTotal(h.cards);
    if (p.bust) { h.outcome = 'bust'; h.net = -h.bet; }
    else if (d.bust || p.total > d.total) { h.outcome = 'win'; h.net = h.bet; }
    else if (p.total < d.total) { h.outcome = 'loss'; h.net = -h.bet; }
    else { h.outcome = 'push'; h.net = 0; }
  }
  return finish(round);
}

function finish(round) {
  const d = handTotal(round.dealer);
  round.dealerTotal = d.total;
  round.dealerBust = d.bust;
  round.net = round.hands.reduce((s, h) => s + h.net, 0);
  return round;
}

/**
 * Erträge je Entscheidung (Grundeinsatz = 1) – Grundlage der Lernstatistik.
 * Jede Entscheidung erhält das Ergebnis der Hand, zu der sie gehört; "Teilen" erhält das
 * Ergebnis beider entstandenen Hände. (Erkundet wird nur bei der ersten Entscheidung einer Hand –
 * "Exploring Starts" –, alle späteren Entscheidungen folgen Yumekos aktueller Einschätzung.
 * Dadurch beschreibt jedes Ergebnis den Wert der Entscheidung unter ihrer aktuellen Spielweise.)
 */
export function decisionReturns(round, bet = 1) {
  const out = [];
  const total = round.hands.reduce((s, h) => s + h.net, 0) / bet;
  for (const h of round.hands) for (const d of h.decisions) out.push({ ...d, ret: d.action === 'split' ? total : h.net / bet });
  return out;
}

// ---------- Entscheidungsfunktionen (aus speicherbaren Daten) ----------

/** Statistik einer Aktion: [Anzahl, Summe, Quadratsumme]. */
export const N = (a) => (a ? a[0] : 0);
export const mean = (a) => (a && a[0] ? a[1] / a[0] : 0);
export function sd(a) {
  if (!a || a[0] < 2) return 1.2; // vorsichtige Annahme, solange kaum Daten vorliegen
  const m = a[1] / a[0];
  return Math.sqrt(Math.max(0, (a[2] - a[0] * m * m) / (a[0] - 1)));
}
export const se = (a) => (a && a[0] ? sd(a) / Math.sqrt(a[0]) : Infinity);

export const MIN_TRY = 30;        // so oft wird jede erlaubte Aktion einer Situation mindestens erkundet
export const EPSILON = 0.12;      // Anteil gezielter Erkundung unter plausibel besten Aktionen
export const OPTIMISM = 0.08;     // Spielraum: frühe (noch verzerrte) Schätzungen werden weiter überprüft

/**
 * Entscheidungsfunktion aus speicherbaren Daten (läuft gleich im Worker und im Hauptthread).
 * spec.kind:
 *   'learn'  – Lernen: unbekannte Aktionen erkunden, sonst eigene Einschätzung (mit Erkundung)
 *   'greedy' – Free Play: eigene Einschätzung ohne gezielte Erkundung
 *   'table'  – Strategie (Profil/Kandidat): feste Entscheidungstabelle
 * spec.cells:   { [cell]: { stand:[n,s,q], hit:[…], double:[…], split:[…] } }
 * spec.beliefs: { [cell]: { a, a2 } }  aktuelle Überzeugung (a = mit zwei Karten, a2 = ohne Verdoppeln)
 * spec.decisions: { [cell]: { a, a2 } } (nur 'table')
 */
export function makePolicy(spec, rng) {
  const cells = spec.cells || {};
  const beliefs = spec.beliefs || {};
  const minTry = spec.minTry || MIN_TRY;
  const eps = spec.epsilon != null ? spec.epsilon : EPSILON;
  const fmt = (x) => (x >= 0 ? '+' : '') + x.toFixed(2).replace('.', ',');

  const leastTried = (obs, st, why) => {
    let best = null;
    for (const a of obs.legal) {
      const n = N(st[a]);
      if (!best || n < best.n || (n === best.n && rng.next() < 0.5)) best = { a, n };
    }
    return { action: best.a, explore: true, source: 'explore', reason: `${why}: ${ACTION_DE[best.a]} erst ${best.n}× ausprobiert.` };
  };

  const own = (obs, st) => {
    const b = beliefs[obs.cell];
    let a = b ? (obs.twoCards && obs.legal.includes(b.a) ? b.a : b.a2) : null;
    if (!a || !obs.legal.includes(a)) {
      a = null;
      let bm = -Infinity;
      for (const x of obs.legal) { if (N(st[x]) && mean(st[x]) > bm) { bm = mean(st[x]); a = x; } }
    }
    if (!a) return null;
    const alts = obs.legal.filter((x) => x !== a && N(st[x])).map((x) => `${ACTION_DE[x]} ${fmt(mean(st[x]))}`);
    return { action: a, explore: false, source: b ? 'belief' : 'estimate', reason: `Eigene Erfahrung: ${ACTION_DE[a]} ${fmt(mean(st[a]))} je Einsatz (n=${N(st[a])})${alts.length ? ` · ${alts.join(' · ')}` : ''}.` };
  };

  // Ohne jede Erfahrung in einer Situation: zufällige Wahl (Teil der aktuellen Spielweise, kein Regelwerk).
  const unknown = (obs) => {
    const a = obs.legal[rng.int(obs.legal.length)];
    return { action: a, explore: false, source: 'random', reason: `Noch keine Erfahrung in dieser Situation – zufällige Wahl: ${ACTION_DE[a]}.` };
  };

  if (spec.kind === 'table') {
    const dec = spec.decisions || {};
    return (obs) => {
      const d = dec[obs.cell];
      let a = d ? (obs.twoCards && obs.legal.includes(d.a) ? d.a : d.a2) : null;
      if (a && obs.legal.includes(a)) return { action: a, explore: false, source: 'profile', reason: `Strategie${spec.name ? ` „${spec.name}“` : ''}: ${ACTION_DE[a]}.` };
      const st = cells[obs.cell] || {};
      const o = own(obs, st);
      if (o) return { ...o, source: 'gap', reason: `Situation nicht in der Strategie – eigene Erfahrung: ${o.reason}` };
      return unknown(obs);
    };
  }

  return (obs) => {
    const st = cells[obs.cell] || {};
    if (spec.kind === 'learn' && obs.first) {
      if (obs.legal.some((a) => N(st[a]) < minTry)) return leastTried(obs, st, 'Unbekannte Situation erkunden');
      if (rng.next() < eps) {
        // gezielte Erkundung: nur Aktionen, die nach bisheriger Erfahrung noch die beste sein könnten
        let best = -Infinity;
        for (const a of obs.legal) best = Math.max(best, mean(st[a]));
        const plausible = obs.legal.filter((a) => mean(st[a]) + 2 * se(st[a]) + OPTIMISM >= best);
        if (plausible.length > 1) {
          const pick = plausible.reduce((x, y) => (N(st[y]) < N(st[x]) ? y : x));
          return { action: pick, explore: true, source: 'explore', reason: `Gezielte Erkundung: ${ACTION_DE[pick]} könnte noch die bessere Wahl sein (n=${N(st[pick])}).` };
        }
      }
    }
    return own(obs, st) || unknown(obs);
  };
}

// ---------- Viele Runden (Trainingseinheit / Test) ----------

/**
 * Runden spielen und zusammenfassen.
 * betting (Phase 11): Yumeko legt den Einsatz jeder Hand selbst fest (bet-policy.js), sonst gilt bet. Ergebnis ist speicherbar (für Worker und Fortsetzen).
 * @returns {{ rounds:Array, shoe, rngState, credit, stats, cells, ended:string|null }}
 */
export function runRounds({ rules, shoe = null, rngState = 1, policySpec, rounds = 1, bet = 10, credit = Infinity, scenarios = null, starts = null, startShare = 0, firstAction = null, keepRounds = true, cellStats = true, betting = null }) {
  const rng = new Rng(rngState);
  const sh = shoe && shoe.cards && shoe.cards.length === rules.decks * 52 ? { ...shoe, cards: shoe.cards.slice() } : newShoe(rules.decks, rng);
  const policy = makePolicy(policySpec, rng);
  const stats = { rounds: 0, hands: 0, win: 0, loss: 0, bust: 0, push: 0, blackjack: 0, doubles: 0, splits: 0, net: 0, wagered: 0, baseBets: 0, sum: 0, sumSq: 0, explore: 0, decisions: 0, forced: 0 };
  const cells = {};
  // Phase 10: dieselben Erträge zusätzlich getrennt nach "mit zwei Karten" und "ab drei Karten".
  // Die Einschätzung a (zwei Karten) und a2 (ab drei Karten) beruhen so auf genau den Händen,
  // für die sie gelten (vorher vermischt -> dauerhafte Widersprüche bei der Prüfung).
  const two = {};
  const multi = {};
  let skipped = 0;
  const list = [];
  let ended = null;
  let fa = firstAction ? (cell) => firstAction[cell] || null : null;
  for (let i = 0; i < rounds; i++) {
    let stakeReason = null;
    if (betting) {
      const left = betting.roundsLeft == null ? Infinity : betting.roundsLeft - stats.rounds;
      const d = decideBet(betting, credit, left);
      if (d.stop) { ended = d.stop; break; }
      bet = d.bet;
      stakeReason = d.reason;
    }
    if (credit < bet - 1e-9) { ended = 'credit'; break; }
    let forced = null;
    let sc = null;
    if (scenarios && scenarios.length) sc = scenarios[i % scenarios.length];
    else if (starts && starts.length && rng.next() < startShare) sc = starts[rng.int(starts.length)];
    if (sc) {
      const comps = sc.comps || compositionsFor(sc.state);
      if (!comps.length) { skipped += 1; continue; }
      const comp = comps[rng.int(comps.length)];
      forced = { player: comp, up: sc.up === 'A' ? 1 : Number(sc.up) };
    }
    const r = playRound({ shoe: sh, rng, rules, policy, bet, credit, forced, firstAction: fa });
    if (!r) { skipped += 1; continue; }
    if (forced) stats.forced += 1;
    stats.rounds += 1;
    const units = r.net / bet;
    stats.sum += units; stats.sumSq += units * units;
    stats.net += r.net;
    stats.baseBets += bet;
    // Abrechnung: alle Einsätze der Runde (inkl. Verdoppeln/Teilen) abziehen, danach auszahlen.
    const before = credit;
    const wagered = r.hands.reduce((s, h) => s + h.bet, 0);
    const payout = r.hands.reduce((s, h) => s + h.bet + h.net, 0);
    credit = Math.round((credit - wagered + payout) * 100) / 100;
    if (r.playerBlackjack && r.hands[0].outcome === 'win') stats.blackjack += 1;
    for (const h of r.hands) {
      stats.hands += 1;
      stats[h.outcome] += 1;
      stats.wagered += h.bet;
      if (h.doubled) stats.doubles += 1;
    }
    if (r.hands.length > 1) stats.splits += 1;
    const rets = decisionReturns(r, bet);
    for (const d of rets) {
      stats.decisions += 1;
      if (d.explore) stats.explore += 1;
      if (!cellStats) continue;
      const c = cells[d.cell] || (cells[d.cell] = {});
      const a = c[d.action] || (c[d.action] = [0, 0, 0]);
      // Verdoppeln nur mit zwei Karten; Ziehen/Stehen zählen unabhängig von der Kartenzahl.
      a[0] += 1; a[1] += d.ret; a[2] += d.ret * d.ret;
      const sep = d.two ? two : multi;
      const c2 = sep[d.cell] || (sep[d.cell] = {});
      const b = c2[d.action] || (c2[d.action] = [0, 0, 0]);
      b[0] += 1; b[1] += d.ret; b[2] += d.ret * d.ret;
    }
    if (keepRounds) list.push({ ...compactRound(r, bet, credit, rets), bet, wagered, payout, creditBefore: before, ...(stakeReason ? { stakeReason } : {}) });
  }
  return { rounds: list, shoe: sh, rngState: rng.state, credit, stats, cells, two, multi, skipped, ended };
}

/** Speicherbare Kurzform einer Runde (für Erfahrungen und Anzeige). */
export function compactRound(r, bet, creditAfter, rets = decisionReturns(r, bet)) {
  return {
    dealer: r.dealer.map(cardText),
    dealerTotal: r.dealerTotal,
    dealerBust: r.dealerBust,
    dealerBlackjack: r.dealerBlackjack,
    upCard: upLabel(r.dealer[0]),
    hands: r.hands.map((h) => ({ cards: h.cards.map(cardText), total: handTotal(h.cards).total, outcome: h.outcome, net: h.net, bet: h.bet, doubled: h.doubled, fromSplit: !!h.fromSplit, blackjack: !!h.blackjack })),
    decisions: rets.map((d) => ({ cell: d.cell, cards: d.cards, total: d.total, soft: d.soft, two: d.two, legal: d.legal, action: d.action, reason: d.reason, explore: d.explore, source: d.source, ret: d.ret })),
    net: r.net,
    credit: creditAfter,
    forced: r.forced
  };
}
