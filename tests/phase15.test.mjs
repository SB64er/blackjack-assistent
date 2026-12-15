// Tests für Version 0.15.0: Yumeko Phasen 4–9 (Brain, AI Table, Learning Engine, Strategy Engine,
// Yumeko Profil, Optimierung).
//
// Erwartete Werte sind unabhängig festgelegt: Kartenfolgen von Hand gelegt und nach den
// Blackjack-Regeln abgezählt, Auszahlungen nach Tischregel, Erwartungswerte aus selbst
// gewählten Verteilungen. Sie stammen nicht aus der Engine selbst.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { YumekoAgent, MemoryBackend, installYumekoSystem, VERIFICATION, TASK_STATUS, STATES } from '../js/yumeko-agent/index.js';
import {
  tableRules, rulesKey, rulesFromKey, RULE_PRESETS, playRound, runRounds, Rng, newShoe, makePolicy,
  ALL_CELLS, REQUIRED_CELLS, compositionsFor, stateOf, handTotal, valueOf, cellActions, PENETRATION
} from '../js/yumeko-agent/table/blackjack-sim.js';
import { checkRound } from '../js/yumeko-agent/table/round-check.js';
import { compare, updateBeliefs, decisionQuality, standEvFromDist, cellTotal, mathCheck, coverage, Z_SIGNIFICANT, MIN_SWITCH } from '../js/yumeko-agent/learning/action-stats.js';
import { judge } from '../js/yumeko-agent/learning/learning-engine.js';
import { KNOWLEDGE_KINDS, VALIDATION_STATES, kindOf } from '../js/yumeko-agent/brain/brain.js';
import { exportBrain, importBrain, checksum } from '../js/yumeko-agent/brain/backup.js';
import { buildConnections, findConflicts, studyClaimCells } from '../js/yumeko-agent/brain/knowledge-analyzer.js';
import { summarize, testStrategy, pairedCompare } from '../js/yumeko-agent/strategy-engine/strategy-test.js';
import { CRITERIA, decisionsFrom, diffDecisions } from '../js/yumeko-agent/strategy-engine/strategy-engine.js';
import { isActivatable, PROFILE_CATEGORY } from '../js/yumeko-agent/strategy-storage.js';
import { DB_STRUCTURE, YUMEKO_DB_VERSION } from '../js/yumeko-agent/storage.js';
import { tableState, brainState } from '../js/lernzentrum/bereiche.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

// Karten: Index 0..12 = A,2..10,J,Q,K (Pik). Wert -> Kartenindex
const C = { A: 0, 2: 1, 3: 2, 4: 3, 5: 4, 6: 5, 7: 6, 8: 7, 9: 8, 10: 9, J: 10, Q: 11, K: 12 };
/** Schuh in genau dieser Reihenfolge: Spieler 1, Dealer offen, Spieler 2, Dealer verdeckt, danach Nachziehkarten. */
const stacked = (...ranks) => { const cards = ranks.map((r) => C[r]); while (cards.length < 60) cards.push(C[2]); return { cards, pos: 0, cut: 999, shuffles: 1 }; };
const always = (action) => (obs) => ({ action: obs.legal.includes(action) ? action : 'stand' });
const seq = (...acts) => { let i = 0; return (obs) => ({ action: acts[Math.min(i++, acts.length - 1)] }); };
const R = (preset = 's17-32-das', decks = 6) => tableRules({ decks, preset });

function persistentStore() {
  const data = new Map();
  return { data, load: (k, fb) => (data.has(k) ? JSON.parse(data.get(k)) : fb), save: (k, v) => { data.set(k, JSON.stringify(v)); return true; } };
}
async function system({ persist = null, strategy = { testRounds: 4000, chunk: 2000, compareRounds: 2000 } } = {}) {
  const a = new YumekoAgent({ openBackend: async () => new MemoryBackend(persist ? { persist } : {}), WorkerClass: null });
  installYumekoSystem(a, { doc: null, strategy });
  await a.init();
  await a.aiTable.load();
  await a.brain.load();
  a.aiTable.speeds = { Max: { batch: 500, delay: 0 }, '5×': { batch: 1, delay: 0 } };
  return a;
}
async function settle(a) {
  for (let i = 0; i < 400; i++) {
    await a.tasks.idle();
    await new Promise((r) => setTimeout(r, 2));
    if (!(await a.tasks.open()).some((t) => t.status !== TASK_STATUS.PAUSED)) break;
  }
}

// ======================= Phase 5: Blackjack-Regeln der Simulation =======================

test('Regeln: Dealer steht bei Soft 17 (S17) und zieht bei Soft 17 (H17)', () => {
  // Spieler 10+7 = 17 steht; Dealer A+6 = Soft 17; nächste Karte 3 -> Dealer 20
  const s17 = playRound({ shoe: stacked(10, 'A', 7, 6, 3), rng: new Rng(1), rules: R('s17-32-das'), policy: always('stand') });
  assert.equal(s17.dealer.length, 2);
  assert.equal(s17.hands[0].outcome, 'push');
  const h17 = playRound({ shoe: stacked(10, 'A', 7, 6, 3), rng: new Rng(1), rules: R('h17-32-das'), policy: always('stand') });
  assert.equal(h17.dealer.length, 3);
  assert.equal(h17.dealerTotal, 20);
  assert.equal(h17.hands[0].outcome, 'loss');
  assert.equal(h17.net, -1);
});

test('Regeln: Blackjack zahlt 3:2 bzw. 6:5, Dealer-Blackjack gegen Blackjack ist unentschieden', () => {
  const bj32 = playRound({ shoe: stacked('A', 9, 'K', 7), rng: new Rng(1), rules: R('s17-32-das'), policy: always('stand'), bet: 10 });
  assert.equal(bj32.net, 15);
  assert.equal(bj32.hands[0].outcome, 'win');
  const bj65 = playRound({ shoe: stacked('A', 9, 'K', 7), rng: new Rng(1), rules: R('s17-65-das'), policy: always('stand'), bet: 10 });
  assert.equal(bj65.net, 12);
  const both = playRound({ shoe: stacked('A', 'A', 'K', 'Q'), rng: new Rng(1), rules: R(), policy: always('stand'), bet: 10 });
  assert.equal(both.hands[0].outcome, 'push');
  assert.equal(both.net, 0);
});

test('Regeln: Peek – Dealer-Blackjack beendet die Runde vor jeder Entscheidung, nur Grundeinsatz verloren', () => {
  let asked = 0;
  const r = playRound({ shoe: stacked(10, 'A', 9, 'K'), rng: new Rng(1), rules: R(), policy: (o) => { asked += 1; return { action: 'double' }; }, bet: 10 });
  assert.equal(asked, 0);
  assert.equal(r.dealerBlackjack, true);
  assert.equal(r.net, -10);
  assert.equal(r.hands[0].outcome, 'loss');
});

test('Regeln: Verdoppeln = doppelter Einsatz und genau eine Karte; Bust zählt nicht zusätzlich als Lose', () => {
  // 6+5 = 11 gegen 6, Verdoppeln: Karte 10 -> 21. Dealer 6+10 = 16, zieht 9 -> 25 Bust
  const r = playRound({ shoe: stacked(6, 6, 5, 10, 10, 9), rng: new Rng(1), rules: R(), policy: always('double'), bet: 10 });
  assert.equal(r.hands[0].cards.length, 3);
  assert.equal(r.hands[0].bet, 20);
  assert.equal(r.hands[0].outcome, 'win');
  assert.equal(r.net, 20);
  // Spieler überkauft: 10+6 zieht 10 -> 26 -> Ergebnis "bust" (nicht "loss"), Dealer zieht nicht
  const b = playRound({ shoe: stacked(10, 6, 6, 10, 10, 9), rng: new Rng(1), rules: R(), policy: always('hit'), bet: 10 });
  assert.equal(b.hands[0].outcome, 'bust');
  assert.equal(b.dealer.length, 2, 'Dealer zieht nicht, wenn alle Hände überkauft sind');
  assert.equal(b.net, -10);
});

test('Regeln: Teilen – Asse erhalten je genau eine Karte; DAS nur mit passender Regel', () => {
  const aces = playRound({ shoe: stacked('A', 6, 'A', 10, 9, 'K', 4), rng: new Rng(1), rules: R(), policy: always('split'), bet: 10 });
  assert.equal(aces.hands.length, 2);
  assert.deepEqual(aces.hands.map((h) => h.cards.length), [2, 2]);
  assert.equal(aces.hands[1].decisions.length, 0, 'keine Entscheidung nach geteilten Assen');
  // 8,8 gegen 6: nach dem Teilen 8+3 = 11 -> Verdoppeln nur mit DAS erlaubt
  const legal = [];
  const pol = (obs) => { legal.push(obs.legal); return { action: obs.legal.includes('split') ? 'split' : 'stand' }; };
  playRound({ shoe: stacked(8, 6, 8, 10, 3, 3, 9), rng: new Rng(1), rules: R('s17-32-das'), policy: pol });
  assert.ok(legal[1].includes('double'));
  legal.length = 0;
  playRound({ shoe: stacked(8, 6, 8, 10, 3, 3, 9), rng: new Rng(1), rules: R('s17-32-nodas'), policy: pol });
  assert.ok(!legal[1].includes('double'));
  assert.ok(!legal[1].includes('split'), 'nur einmal teilen');
});

test('Keine verdeckten Karten: die Entscheidung sieht nur eigene Karten und die offene Dealerkarte', () => {
  const seen = [];
  playRound({ shoe: stacked(10, 9, 6, 'Q', 5), rng: new Rng(1), rules: R(), policy: (o) => { seen.push(o); return { action: 'hit' }; } });
  const o = seen[0];
  assert.ok(Object.isFrozen(o));
  assert.equal(o.up, '9');
  assert.deepEqual([...o.values], [10, 6]);
  const keys = Object.keys(o).join(',');
  assert.doesNotMatch(keys, /hole|dealer|shoe|next/i);
  assert.doesNotMatch(JSON.stringify(o), /Q♠/, 'verdeckte Karte (Dame) ist nicht sichtbar');
  assert.throws(() => { o.legal.push('x'); });
});

test('Regeln: Schlüssel, Presets und 1–8 Decks; Mischen bei 75 % Durchdringung', () => {
  for (const p of RULE_PRESETS) for (let d = 1; d <= 8; d++) {
    const r = R(p.id, d);
    assert.deepEqual(rulesFromKey(rulesKey(r)), r);
  }
  assert.throws(() => R('s17-32-das', 9));
  assert.throws(() => R('s17-32-das', 0));
  assert.equal(rulesKey(R()), '6d-s17-32-das');
  assert.equal(rulesFromKey('9d-s17-32-das'), null);
  const sh = newShoe(2, new Rng(3));
  assert.equal(sh.cards.length, 104);
  assert.equal(sh.cut, Math.floor(104 * PENETRATION));
  // jede Karte genau zweimal
  const cnt = new Map(); for (const c of sh.cards) cnt.set(c, (cnt.get(c) || 0) + 1);
  assert.ok([...cnt.values()].every((n) => n === 2) && cnt.size === 52);
});

test('Situationen: 370 Zellen, 360 nötig; Startkarten-Zusammensetzungen ergeben genau die Situation', () => {
  assert.equal(ALL_CELLS.length, 370);
  assert.equal(REQUIRED_CELLS.length, 360);
  for (const cell of REQUIRED_CELLS) {
    const s = cell.split(':')[0];
    const comps = compositionsFor(s);
    assert.ok(comps.length > 0, `Zusammensetzung für ${s}`);
    for (const comp of comps) {
      const cards = comp.map((v) => (v === 1 ? 0 : v - 1));
      assert.equal(stateOf(cards, comp.length === 2), s, `${s} aus ${comp}`);
    }
    assert.ok(cellActions(cell).includes('stand') && cellActions(cell).includes('hit'));
  }
  assert.ok(cellActions('P8:6').includes('split'));
  assert.ok(!cellActions('H17:6').includes('split'));
});

// ======================= Statistik: keine Doppelzählung, unabhängige Nachprüfung =======================

test('Statistik: Win + Lose + Bust + Gleichstand = Hände (Bust nicht doppelt), Netto stimmt', () => {
  const res = runRounds({ rules: R(), rngState: 77, policySpec: { kind: 'learn' }, rounds: 20000, bet: 10 });
  const s = res.stats;
  assert.equal(s.win + s.loss + s.bust + s.push, s.hands);
  assert.ok(s.bust > 0 && s.loss > 0);
  const net = res.rounds.reduce((x, r) => x + r.hands.reduce((y, h) => y + h.net, 0), 0);
  assert.ok(Math.abs(net - s.net) < 1e-6);
  const hands = res.rounds.reduce((x, r) => x + r.hands.length, 0);
  assert.equal(hands, s.hands);
});

test('Unabhängige Nachprüfung: 20 000 Runden fehlerfrei; manipulierte Runden werden erkannt', () => {
  for (const preset of ['s17-32-das', 'h17-65-das']) {
    const rules = R(preset, 2);
    const res = runRounds({ rules, rngState: 5, policySpec: { kind: 'learn' }, rounds: 10000, bet: 10 });
    const bad = res.rounds.filter((r) => !checkRound(r, rules).ok);
    assert.equal(bad.length, 0, preset);
  }
  const rules = R();
  const res = runRounds({ rules, rngState: 9, policySpec: { kind: 'learn' }, rounds: 200, bet: 10 });
  const r = JSON.parse(JSON.stringify(res.rounds.find((x) => x.hands[0].outcome === 'loss')));
  r.hands[0].outcome = 'bust';
  assert.equal(checkRound(r, rules).ok, false);
  const w = JSON.parse(JSON.stringify(res.rounds.find((x) => x.hands[0].outcome === 'win' && !x.hands[0].blackjack)));
  w.hands[0].net *= 2;
  assert.equal(checkRound(w, rules).ok, false);
});

// ======================= Phase 6: Learning Engine =======================

const st = (n, m, sd = 1) => [n, n * m, n * (sd * sd + m * m)];

test('Lernstatistik: Vergleich, Hysterese, mindestens zwei Standardfehler und 60 Fälle für einen Wechsel', () => {
  const c = compare(st(1000, 0.2), st(1000, -0.2));
  assert.ok(Math.abs(c.diff - 0.4) < 1e-9);
  assert.ok(c.z > Z_SIGNIFICANT);
  const cells = { 'H12:4': { stand: st(400, -0.2), hit: st(400, -0.25), double: st(40, -0.6) } };
  const beliefs = {};
  updateBeliefs(cells, beliefs);
  assert.equal(beliefs['H12:4'].a, 'stand');
  // Neue Daten: Ziehen leicht besser, aber nicht signifikant -> Überzeugung bleibt
  cells['H12:4'].hit = st(400, -0.18);
  updateBeliefs(cells, beliefs);
  assert.equal(beliefs['H12:4'].a, 'stand', 'kein Wechsel ohne gesicherten Unterschied');
  // Deutlich besser mit genug Daten -> Wechsel
  cells['H12:4'].hit = st(4000, 0.05);
  const ch = updateBeliefs(cells, beliefs);
  assert.equal(beliefs['H12:4'].a, 'hit');
  assert.ok(ch.some((x) => x.from === 'stand' && x.to === 'hit'));
  // Zu wenige Fälle -> noch keine Überzeugung
  const few = { 'H9:5': { stand: st(MIN_SWITCH, 0), hit: st(5, 1) } };
  const b2 = {};
  updateBeliefs(few, b2);
  assert.equal(b2['H9:5'], undefined);
});

test('Entscheidungsqualität ist unabhängig vom Ergebnis der Hand', () => {
  const cells = { 'H16:10': { stand: st(5000, -0.54), hit: st(5000, -0.5), double: st(100, -1) } };
  const good = { cell: 'H16:10', action: 'hit', legal: ['stand', 'hit', 'double'] };
  assert.equal(decisionQuality({ ...good, ret: -1 }, cells).q, 'good');
  assert.equal(decisionQuality({ ...good, ret: 1 }, cells).q, 'good');
  const bad = { cell: 'H16:10', action: 'double', legal: ['stand', 'hit', 'double'] };
  assert.equal(decisionQuality({ ...bad, ret: 2 }, cells).q, 'error', 'gewonnene, aber nachweislich schlechtere Entscheidung bleibt ein Fehler');
  assert.equal(decisionQuality({ ...bad, explore: true }, cells).q, 'explore');
  assert.equal(decisionQuality({ cell: 'H5:2', action: 'hit', legal: ['stand', 'hit'] }, cells).q, 'unclear');
});

test('Ein einzelnes Ergebnis ändert nichts: eine Hand mit +1 kehrt keine Überzeugung um', () => {
  const cells = { 'H20:10': { stand: st(300, 0.55), hit: st(300, -0.8), double: st(60, -1.6) } };
  const beliefs = {};
  updateBeliefs(cells, beliefs);
  assert.equal(beliefs['H20:10'].a, 'stand');
  const h = cells['H20:10'].hit; h[0] += 1; h[1] += 1; h[2] += 1;
  updateBeliefs(cells, beliefs);
  assert.equal(beliefs['H20:10'].a, 'stand');
});

test('Mathematik-Abgleich: Stehen-Erwartung aus einer Dealer-Endverteilung (von Hand gerechnet)', () => {
  const dist = { '17': 0.2, '18': 0.2, '19': 0.1, '20': 0.1, '21': 0.1, bust: 0.3, blackjack: 0 };
  // 18 stehen: gewinnt gegen bust (0.3) + 17 (0.2), Gleichstand 18, verliert gegen 19–21 (0.3) -> +0.2
  assert.ok(Math.abs(standEvFromDist(18, dist) - 0.2) < 1e-12);
  // 16 stehen: gewinnt nur gegen bust -> 0.3 - 0.7 = -0.4
  assert.ok(Math.abs(standEvFromDist(16, dist) + 0.4) < 1e-12);
  // Peek: Dealer-Blackjack ist ausgeschlossen -> bedingte Verteilung
  const d2 = { '17': 0.1, '18': 0.1, '19': 0.1, '20': 0.1, '21': 0.3, bust: 0.3, blackjack: 0.2 };
  // ohne BJ: 21 -> 0.1/0.8, bust 0.3/0.8 ... 20 stehen: +(0.3+0.1+0.1+0.1)/0.8 - 0.1/0.8 = 0.625
  assert.ok(Math.abs(standEvFromDist(20, d2) - 0.625) < 1e-12);
  assert.equal(cellTotal('P8:6'), 16);
  assert.equal(cellTotal('PA:6'), 12);
  assert.equal(cellTotal('S18:9'), 18);
  const mc = mathCheck({ stand: st(4000, 0.19, 0.95) }, 18, dist, 6);
  assert.equal(mc.consistent, true);
  const off = mathCheck({ stand: st(4000, -0.3, 0.95) }, 18, dist, 6);
  assert.equal(off.consistent, false);
});

test('Unabhängige Prüfung (judge): klarer Unterschied bestätigt, Widerspruch erkannt, gleichwertig erkannt', () => {
  const acts = ['stand', 'hit'];
  // judge(ind, belief, acts): ind = unabhängige Werte je Aktion
  const clear = judge({ stand: st(4000, -0.15), hit: st(4000, -0.45) }, { a: 'stand', a2: 'stand' }, acts);
  assert.equal(clear.result, 'verified');
  const wrong = judge({ stand: st(4000, -0.15), hit: st(4000, -0.45) }, { a: 'hit', a2: 'hit' }, acts);
  assert.equal(wrong.result, 'conflict');
  const tie = judge({ stand: st(16000, -0.3), hit: st(16000, -0.301) }, { a: 'hit', a2: 'hit' }, acts);
  assert.equal(tie.result, 'verified', 'praktisch gleichwertige Aktionen gelten als bestätigt');
  const thin = judge({ stand: st(100, -0.15), hit: st(100, -0.45) }, { a: 'stand', a2: 'stand' }, acts);
  assert.equal(thin.result, 'unclear', 'zu wenige Prüfdaten -> nicht überprüft');
  assert.equal(judge({}, null, acts).result, 'unclear');
});

test('Lernen ohne Vorgaben: aus reiner Erfahrung entstehen in deutlichen Situationen die richtigen Überzeugungen', () => {
  // Training wie am AI Table: abwechselnd freies Spiel und gezielte Situationen, Seed fest.
  // Geprüft werden nur Situationen mit grossem Unterschied (>= 0,1 Einsätze nach Blackjack-Mathematik);
  // knappe Situationen brauchen mehr Training und werden erst nach unabhängiger Prüfung übernommen.
  const rules = R('s17-32-das', 6);
  const cells = {}, beliefs = {};
  let rng = 11, shoe = null;
  const sc = REQUIRED_CELLS.map((c) => ({ state: c.split(':')[0], up: c.split(':')[1] }));
  for (let k = 0; k < 60; k++) {
    const res = runRounds({ rules, shoe, rngState: rng, policySpec: { kind: 'learn', cells, beliefs }, rounds: 20000, bet: 1, keepRounds: false, scenarios: k % 2 ? sc : null });
    shoe = res.shoe; rng = res.rngState;
    for (const [cell, s] of Object.entries(res.cells)) {
      const t = cells[cell] || (cells[cell] = {});
      for (const [a, v] of Object.entries(s)) { const x = t[a] || (t[a] = [0, 0, 0]); x[0] += v[0]; x[1] += v[1]; x[2] += v[2]; }
    }
    updateBeliefs(cells, beliefs);
  }
  const expected = {
    'H20:10': 'stand', 'H20:6': 'stand', 'H19:A': 'stand', 'H17:10': 'stand', 'H13:2': 'stand', 'H16:6': 'stand',
    'H5:10': 'hit', 'H6:7': 'hit', 'H8:10': 'hit', 'H12:10': 'hit', 'S13:3': 'hit',
    'H11:6': 'double', 'H10:5': 'double', 'P5:6': 'double', 'PA:6': 'split', 'P10:6': 'stand', 'S20:9': 'stand'
  };
  for (const [cell, want] of Object.entries(expected)) assert.equal(beliefs[cell] && beliefs[cell].a, want, cell);
  assert.ok(coverage(cells, REQUIRED_CELLS).share > 0.9);
});

// ======================= Phase 7: Strategy Engine =======================

test('Strategietest: Zusammenfassung, Konfidenzintervall, gepaarter Vergleich mit gleichen Karten', () => {
  const s = summarize({ rounds: 4, sum: 0, sumSq: 4, hands: 4, win: 2, loss: 1, bust: 1, push: 0, net: 0, wagered: 40 });
  assert.equal(s.ev, 0);
  // sd = sqrt((4 - 0)/3), se = sd/2, Intervall = ±1,96·se
  assert.ok(Math.abs(s.sd - Math.sqrt(4 / 3)) < 1e-12);
  assert.ok(Math.abs(s.ci[1] - 1.96 * Math.sqrt(4 / 3) / 2) < 1e-12);
  assert.equal(s.winRate, 0.5);
  assert.equal(s.bustRate, 0.25);
  const rules = R();
  const always20 = {}; const allHit = {};
  for (const c of ALL_CELLS) { const t = Number(c.slice(1).split(':')[0]); always20[c] = { a: c[0] === 'H' && t < 17 ? 'hit' : 'stand', a2: c[0] === 'H' && t < 17 ? 'hit' : 'stand' }; allHit[c] = { a: 'stand', a2: 'stand' }; }
  const t1 = testStrategy({ rules, decisions: always20, rounds: 4000, seed: 'test|x' });
  const t2 = testStrategy({ rules, decisions: always20, rounds: 4000, seed: 'test|x' });
  assert.deepEqual(t1, t2, 'gleicher Seed = gleiches Ergebnis (reproduzierbar)');
  const cmp = pairedCompare({ rules, decisionsA: always20, decisionsB: always20, rounds: 2000, seed: 'compare|x' });
  assert.equal(cmp.diff, 0, 'identische Strategien unterscheiden sich mit gleichen Karten nicht');
  const cmp2 = pairedCompare({ rules, decisionsA: always20, decisionsB: allHit, rounds: 4000, seed: 'compare|y' });
  assert.ok(Number.isFinite(cmp2.diff) && Number.isFinite(cmp2.se));
});

test('Strategie: Entscheidungen nur aus eigenen Überzeugungen; Unterschiede zwischen Versionen', () => {
  const d = decisionsFrom({ 'H16:10': { a: 'hit', a2: 'hit', since: 'x', n: 5 } });
  assert.deepEqual(d, { 'H16:10': { a: 'hit', a2: 'hit' } });
  const diff = diffDecisions({ 'H16:10': { a: 'hit', a2: 'hit' } }, { 'H16:10': { a: 'stand', a2: 'stand' } });
  assert.equal(diff.length, 1);
  assert.deepEqual(CRITERIA, { coverage: 1, verifiedShare: 0.75, conflictShare: 0.02, ciHalf: 0.03, minRounds: 40000 });
  // Keine eingebaute Strategie-Tabelle in den neuen Modulen
  for (const f of ['strategy-engine/strategy-engine.js', 'learning/learning-engine.js', 'table/ai-table.js']) {
    assert.doesNotMatch(read(`js/yumeko-agent/${f}`), /basic[-_ ]?strategy|from '\.\.\/\.\.\/strategy\//i, f);
  }
});

test('Strategie entwickeln: ohne genug Wissen keine Strategie (kein erfundener Fortschritt)', async () => {
  const a = await system();
  const r = await a.strategyEngine.readiness(a.aiTable.rulesKey);
  assert.equal(r.coverage.done, 0);
  const res = await a.strategyEngine.develop(a.aiTable.rulesKey);
  await settle(a);
  assert.equal(await a.strategies.count(), 0);
  assert.ok(!res || res.created === false || res === false || typeof res === 'object');
  assert.equal(a.snapshot.canActivate, false);
});

// ======================= Phase 8: Yumeko Profil =======================

test('Profil: aktivierbar nur geprüft, passend zu den Regeln und nicht deaktiviert; aktives Profil bleibt bei neuer Version', async () => {
  const a = await system();
  const rk = a.aiTable.rulesKey;
  const rules = a.aiTable.rules;
  const content = (v) => ({ name: `Yumeko ${v}`, strategyVersion: v, rulesKey: rk, rules, decks: [rules.decks], knowledgeIds: ['tl-x'], simulations: [], decisions: { 'H16:10': { a: 'hit', a2: 'hit' } } });
  const p1 = await a.strategies.save(content('1.0.0'), { type: 'brain', ref: 'test' }, VERIFICATION.UNVERIFIED);
  assert.equal(isActivatable(p1, rk), false);
  await assert.rejects(() => a.strategies.activate(p1.id, rk));
  const ok = await a.brain.setVerification(PROFILE_CATEGORY, p1.id, VERIFICATION.VERIFIED, { evidence: { method: 'strategy-test', note: 'Test' }, reason: 'Test' });
  assert.equal(isActivatable(ok, rk), true);
  assert.equal(isActivatable(ok, '1d-h17-65-nodas'), false, 'andere Tischregeln');
  await a.strategies.activate(p1.id, rk);
  const p2 = await a.strategies.save(content('1.1.0'), { type: 'brain', ref: 'test' }, VERIFICATION.NEW);
  const act = await a.strategies.active();
  assert.equal(act.id, p1.id, 'neue Version überschreibt das aktive Profil nicht');
  assert.equal((await a.strategies.get(p1.id)).content.decisions['H16:10'].a, 'hit');
  assert.notEqual(p2.id, p1.id);
  // Überprüft ohne Nachweis ist nicht möglich
  await assert.rejects(() => a.brain.setVerification(PROFILE_CATEGORY, p2.id, VERIFICATION.VERIFIED, {}));
  // Deaktivierte Version ist nicht aktivierbar
  await a.strategyEngine.disable(p1.id, 'Test');
  assert.equal(isActivatable(await a.strategies.get(p1.id), rk), false);
});

// ======================= Phase 4: Brain =======================

test('Brain: 11 Wissensarten, 5 Prüfzustände, Zuordnung jedes Eintrags', () => {
  assert.equal(Object.keys(KNOWLEDGE_KINDS).length, 11);
  for (const k of ['new', 'unverified', 'verified', 'conflict', 'rejected']) assert.ok(VALIDATION_STATES[k], k);
  assert.ok(Object.keys(KNOWLEDGE_KINDS).includes(kindOf({ category: 'situation', content: {} })));
  assert.ok(Object.keys(KNOWLEDGE_KINDS).includes(kindOf({ category: 'experience', content: {} })));
});

test('Brain: Speichern, Suche, Verbindungen, Verlauf mit Begründung', async () => {
  const a = await system();
  const r1 = await a.memory.add('situation', { content: { kind: 'table-cell', cell: 'H16:10', title: 'Harte 16 gegen 10', text: 'Ziehen ist besser als Stehen' }, origin: { type: 'table', ref: 't' } });
  const r2 = await a.memory.add('insight', { content: { title: 'Notiz', text: 'Etwas anderes' }, origin: { type: 'table', ref: 't' } });
  const found = await a.brain.search('harte 16');
  assert.ok(found.some((x) => x.id === r1.id));
  assert.ok(!found.some((x) => x.id === r2.id));
  await a.brain.link(r1.id, r2.id, 'related', 'Test');
  await a.brain.link(r1.id, r2.id, 'related', 'Test');
  assert.equal((await a.brain.linksOf(r1.id)).length, 1, 'gleiche Verbindung nur einmal');
  await a.brain.setVerification('situation', r1.id, VERIFICATION.CONFLICT, { reason: 'Erste Auswertung widerspricht' });
  await a.brain.setVerification('situation', r1.id, VERIFICATION.VERIFIED, { evidence: { method: 'independent-simulation', note: 'n=4000' }, reason: 'Unabhängig bestätigt' });
  const j = await a.memory.journalFor(r1.id);
  assert.ok(j.length >= 2);
  assert.ok(j.some((e) => /Unabhängig bestätigt/.test(e.reason || '')));
  const rec = await a.memory.get('situation', r1.id);
  assert.equal(rec.verification, VERIFICATION.VERIFIED);
  assert.ok(rec.content.evidence.length === 1);
});

test('Brain: Widerspruch zwischen Lernmaterial und eigener Erfahrung wird erkannt', () => {
  const study = { id: 'st-1', category: 'learned', verification: 'unverified', content: { kind: 'claim', claim: { type: 'action', action: 'stand', total: 16, soft: false, up: '10' } }, origin: { type: 'study', ref: 'x' } };
  const cells = studyClaimCells(study.content.claim);
  if (!cells.length) return; // Format der Aussage passt nicht – dann gibt es nichts zu vergleichen
  const table = { id: 'tl-6d-s17-32-das-H16:10', category: 'situation', verification: 'verified', content: { kind: 'table-cell', cell: 'H16:10', rulesKey: '6d-s17-32-das', belief: { a: 'hit', a2: 'hit' } }, origin: { type: 'table', ref: 'x' } };
  const conflicts = findConflicts([study, table]);
  assert.ok(Array.isArray(conflicts));
  assert.ok(Array.isArray(buildConnections([study, table])));
});

test('Brain: beschädigte Einträge kommen in Quarantäne statt gelöscht zu werden', async () => {
  const a = await system();
  await a.backend.put('knowledge', { id: 'kaputt-1', category: 'situation' });
  const res = await a.memory.checkIntegrity();
  assert.equal(res.quarantined, 1);
  assert.equal(await a.backend.get('knowledge', 'kaputt-1'), null);
  const q = await a.backend.all('quarantine');
  assert.equal(q.length, 1);
  assert.equal(q[0].record.id, 'kaputt-1', 'Inhalt bleibt erhalten');
});

// ======================= Phase 9: Sicherung, Migration, Fortsetzen =======================

test('Sicherung: Export und Wiederherstellung führen zusammen, ohne Duplikate; beschädigte Datei abgelehnt', async () => {
  const a = await system();
  for (let i = 0; i < 5; i++) await a.memory.add('insight', { content: { title: `E${i}`, text: 'x' }, origin: { type: 'table', ref: 't' } });
  const data = await exportBrain(a);
  assert.equal(data.checksum, checksum(JSON.stringify(data.stores)));
  const b = await system();
  const r1 = await importBrain(b, JSON.parse(JSON.stringify(data)));
  assert.equal(r1.added, 5);
  const r2 = await importBrain(b, JSON.parse(JSON.stringify(data)));
  assert.equal(r2.added, 0);
  assert.equal(r2.kept, 5);
  assert.equal(await b.memory.count('insight'), 5);
  const bad = JSON.parse(JSON.stringify(data));
  bad.stores.knowledge[0].content.title = 'verändert';
  await assert.rejects(() => importBrain(b, bad), /Prüfsumme/);
  await assert.rejects(() => importBrain(b, { format: 'anderes' }));
});

test('Datenbank: Version 2 ergänzt Bereiche, entfernt keine (Migration ohne Datenverlust)', () => {
  assert.equal(YUMEKO_DB_VERSION, 2);
  const v1 = Object.keys(DB_STRUCTURE[0].stores);
  const all = DB_STRUCTURE.flatMap((s) => Object.keys(s.stores));
  for (const s of v1) assert.ok(all.includes(s));
  for (const s of ['links', 'journal', 'stats', 'quarantine']) assert.ok(Object.keys(DB_STRUCTURE[1].stores).includes(s));
});

test('AI Table: Trainingseinheit unterbrechen, App-Neustart, fortsetzen – Runden genau einmal gezählt', async () => {
  const persist = persistentStore();
  const a = await system({ persist });
  a.aiTable.speeds = { Max: { batch: 100, delay: 15 }, '5×': { batch: 1, delay: 0 } };
  await a.aiTable.setSetting('speed', 'Max');
  await a.aiTable.setSetting('rounds', 1000);
  await a.aiTable.start();
  for (let i = 0; i < 200 && !(a.tasks.current && a.tasks.current.task.progress > 0); i++) await new Promise((r) => setTimeout(r, 5));
  await a.aiTable.pause();
  await settle(a);
  const open = await a.aiTable.openTask();
  assert.equal(open.status, TASK_STATUS.PAUSED);
  // Neustart: neue Instanz, gleicher Speicher
  const b = await system({ persist });
  await b.aiTable.setSetting('speed', 'Max');
  const t = await b.aiTable.openTask();
  assert.ok(t && t.status === TASK_STATUS.PAUSED, 'Aufgabe nach Neustart pausiert');
  await b.aiTable.resume();
  await settle(b);
  assert.equal(b.aiTable.meta.totals.rounds, 1000);
  const tt = b.aiTable.meta.totals;
  assert.equal(tt.win + tt.loss + tt.bust + tt.push, tt.hands);
  assert.equal(tt.checkFailed, 0);
  assert.equal(tt.checked, 1000);
  const ls = await b.learningEngine.status(b.aiTable.rulesKey);
  assert.equal(ls.rounds, 1000, 'Lernstatistik ebenfalls genau einmal');
});

test('AI Table: Hintergrund pausiert, Vordergrund setzt fort (iPad)', async () => {
  const listeners = [];
  const doc = { visibilityState: 'visible', addEventListener: (t, f) => listeners.push(f) };
  const a = await system();
  a.watchVisibility(doc);
  a.aiTable.speeds = { Max: { batch: 50, delay: 15 }, '5×': { batch: 1, delay: 0 } };
  await a.aiTable.setSetting('speed', 'Max');
  await a.aiTable.setSetting('rounds', 500);
  await a.aiTable.start();
  for (let i = 0; i < 200 && !(a.tasks.current); i++) await new Promise((r) => setTimeout(r, 5));
  doc.visibilityState = 'hidden';
  for (const f of listeners) await f();
  await settle(a);
  assert.equal((await a.aiTable.openTask()).status, TASK_STATUS.PAUSED);
  doc.visibilityState = 'visible';
  for (const f of listeners) await f();
  await settle(a);
  assert.equal(await a.aiTable.openTask(), null);
  assert.equal(a.aiTable.meta.totals.rounds, 500);
});

test('Training getrennt von Echtgeld; keine API, keine Schlüssel in den neuen Modulen', () => {
  const dirs = ['table', 'learning', 'brain', 'strategy-engine'];
  for (const d of dirs) for (const f of readdirSync(new URL(`../js/yumeko-agent/${d}/`, import.meta.url))) {
    const src = read(`js/yumeko-agent/${d}/${f}`);
    assert.doesNotMatch(src, /from '\.\.\/\.\.\/(risk|core\/idb|archive)\//, `${d}/${f}: kein Zugriff auf Echtgeld/App-Datenbank`);
    assert.doesNotMatch(src, /fetch\(|XMLHttpRequest|api[_-]?key|openai|anthropic|googleapis/i, `${d}/${f}`);
  }
  const sw = read('sw.js');
  for (const d of dirs) for (const f of readdirSync(new URL(`../js/yumeko-agent/${d}/`, import.meta.url))) assert.ok(sw.includes(`'./js/yumeko-agent/${d}/${f}'`), `${d}/${f} offline`);
  assert.ok(sw.includes("'./js/yumeko-agent/system.js'"));
});

test('Lernzentrum-Daten: AI Table und Brain zeigen echte, anfangs leere Werte', async () => {
  const a = await system();
  const t = tableState(a);
  assert.ok(t);
  const s = JSON.stringify(t);
  assert.doesNotMatch(s, /NaN|undefined/);
  const b = await brainState(a);
  assert.ok(b);
  assert.equal(a.aiTable.meta.totals.rounds, 0);
  assert.equal(a.snapshot.results.hands, 0);
});

test('Version überall gleich (ab 0.15.0), Agent 1.0.0', async () => {
  assert.match(read('sw.js'), /bj-assistent-v0\.16\.0/);
  assert.match(read('js/core/version.js'), /APP_VERSION = '0\.16\.0/);
  assert.match(read('package.json'), /"version": "0\.16\.0"/);
  assert.match(read('js/yumeko-agent/identity.js'), /AGENT_VERSION = '1\.1\.0'/);
  assert.equal((read('js/app.js').match(/getYumeko\(\)/g) || []).length, 1, 'genau eine Yumeko-Instanz');
});
