// Tests für Version 0.13.0: Yumeko Phase 2 – Card Learning System.
//
// Die erwarteten Werte in diesem Test stammen NICHT aus der Card Learning Engine, sondern sind
// unabhängig festgelegt (Blackjack-Regeln, Abzählen, veröffentlichte Dealer-Tabelle). So kann
// die Engine ihre eigenen Rechenfehler nicht als richtig bestätigen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import {
  YumekoAgent, MemoryBackend, CardLearning, STATES, VERIFICATION, TASK_STATUS,
  curriculum, compute, verify, learnUnit, analyzeCards, ENGINE_NAME, ENGINE_ID, TABS
} from '../js/yumeko-agent/index.js';
import {
  RANKS, SUITS, rankValue, handValue, handType, validateCards, shoeByValue, dealerDistribution, physicalCombinations, minDecksFor
} from '../js/yumeko-agent/karten/card-math.js';
import { refHand, refDealerDistribution } from '../js/yumeko-agent/karten/card-reference.js';
import { kartenProgress, kartenControl, brainState, formatLearnTime } from '../js/lernzentrum/bereiche.js';
import { DECK_OPTIONS } from '../js/lernzentrum/karten-wissen.js';
import { LearningInterface } from '../js/yumeko-agent/learning-interface.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const V = (r) => ({ A: 1, T: 10, J: 10, Q: 10, K: 10 })[r] ?? Number(r);
const hand = (s) => handValue(s.split(',').map(V));

function persistentStore() {
  const data = new Map();
  return { data, load: (k, fb) => (data.has(k) ? JSON.parse(data.get(k)) : fb), save: (k, v) => { data.set(k, JSON.stringify(v)); return true; } };
}
/** Agent + Kartenlernen wie in der App (ohne Wartezeiten). */
async function setup({ persist = null, speeds = { langsam: 0, normal: 0, schnell: 0 }, workers = null } = {}) {
  const a = new YumekoAgent({ openBackend: async () => new MemoryBackend(persist ? { persist } : {}), WorkerClass: null });
  if (workers) a.workers = workers;
  const cl = new CardLearning(a, { speeds });
  a.cardLearning = cl;
  for (const m of cl.modules()) a.learning.register(m);
  cl.on('change', () => a.requestRefresh());
  await a.init();
  await cl.load();
  return { a, cl };
}
const settle = async (a) => { for (let i = 0; i < 5; i++) { await a.tasks.idle(); await new Promise((r) => setTimeout(r, 5)); } };
const learnAll = async ({ a, cl }) => { await cl.start(); await settle(a); };

// ---------- 2.1 Einzelkarten und Kartenwerte (bekannte Werte) ----------

test('Alle 52 Spielkarten: 13 Ränge × 4 Farben, richtige Werte, Farben und Typen', () => {
  const want = { A: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9, 10: 10, J: 10, Q: 10, K: 10 };
  assert.equal(RANKS.length * SUITS.length, 52);
  assert.deepEqual(SUITS.map((s) => [s.id, s.color]), [['S', 'schwarz'], ['H', 'rot'], ['D', 'rot'], ['C', 'schwarz']]);
  for (const r of RANKS) assert.equal(rankValue(r), want[r], r);
  let n = 0;
  for (const s of SUITS) for (const r of RANKS) {
    const c = compute(`card:${r}${s.id}`);
    assert.equal(c.data.value, want[r]);
    assert.equal(c.data.color, s.color);
    assert.equal(c.data.kind, r === 'A' ? 'ass' : ['J', 'Q', 'K'].includes(r) ? 'bild' : 'zahl');
    assert.deepEqual(c.data.values, r === 'A' ? [1, 11] : [want[r]]);
    n += 1;
  }
  assert.equal(n, 52);
  assert.deepEqual(compute('value:10').data.ranks, ['10', 'J', 'Q', 'K']);
  assert.equal(compute('value:10').data.perDeck, 16);
  assert.throws(() => rankValue('1'), /Unbekannter/);
});

test('Handwerte mit einem oder mehreren Assen (bekannte Ergebnisse)', () => {
  const cases = [
    ['A,6', 17, true], ['A,6,10', 17, false], ['A,A', 12, true], ['A,A,A', 13, true], ['A,A,10', 12, false],
    ['A,6,A,A', 19, true], ['A,A,A,A,A,A,A,A,A,A,A', 21, true], ['A,10', 21, true], ['A,5,5', 21, true],
    ['A,9,A', 21, true], ['A,9,A,A', 12, false], ['10,6', 16, false], ['10,6,9', 25, false], ['2,2', 4, false]
  ];
  for (const [cards, total, soft] of cases) {
    const h = hand(cards);
    assert.equal(h.total, total, cards);
    assert.equal(h.soft, soft, `${cards} soft`);
  }
  const many = handValue(new Array(21).fill(1));
  assert.equal(many.total, 21);
  assert.equal(many.soft, false);
});

test('Hard/Soft, Paare, Blackjack und Bust', () => {
  assert.equal(handType(hand('10,7')), 'hard');
  assert.equal(handType(hand('A,7')), 'soft');
  assert.equal(handType(hand('A,10')), 'blackjack');
  assert.equal(handType(hand('A,5,5')), 'soft');      // 21 mit 3 Karten ist kein Blackjack
  assert.equal(hand('A,5,5').blackjack, false);
  assert.equal(handType(hand('10,6,9')), 'bust');
  assert.equal(hand('8,8').pair, true);
  assert.equal(hand('A,A').pair, true);
  assert.equal(hand('K,Q').pair, true);                // gleicher Wert
  assert.equal(hand('8,8,8').pair, false);
  // Kein Bust mit zwei Karten, frühestens mit drei
  assert.equal(compute('type:bust').data.maxTwoCardTotal, 21);
  assert.equal(compute('type:bust').data.minCards, 3);
  // 55 Startkombinationen nach Wert: 45 hart(ohne BJ, inkl. Paare 2–10), 9 soft (A,A bis A,9), 1 Blackjack
  assert.equal(compute('type:hard').data.twoCardClasses, 45);
  assert.equal(compute('type:soft').data.twoCardClasses, 9);
  assert.equal(compute('type:blackjack').data.twoCardClasses, 1);
  assert.equal(compute('type:pair').data.valuePairs, 10);
});

test('Blackjack-Wahrscheinlichkeit: bekannte Werte 4,83 % (1 Deck) und 4,75 % (6 Decks)', () => {
  const p = compute('type:blackjack').data.probability;
  assert.ok(Math.abs(p[1] - (2 * 4 / 52) * (16 / 51)) < 1e-8);
  assert.ok(Math.abs(p[1] - 0.048265) < 1e-6);
  assert.ok(Math.abs(p[6] - 0.047489) < 1e-6);
});

// ---------- 2.2 / 2.3 Spieler- und Dealer-Hände, Multi-Deck ----------

test('Kartenanzahl je Deckanzahl 1–8 (Tabelle aus dem Auftrag)', () => {
  const want = { 1: 52, 2: 104, 3: 156, 4: 208, 5: 260, 6: 312, 7: 364, 8: 416 };
  for (const [d, n] of Object.entries(want)) {
    const c = compute(`deck:${d}`);
    assert.equal(c.data.total, n);
    assert.equal(c.data.perCard, Number(d));            // gleiche Karte mehrfach
    assert.equal(shoeByValue(Number(d)).slice(1).reduce((a, b) => a + b, 0), n);
  }
  assert.deepEqual(DECK_OPTIONS, [1, 2, 3, 4, 5, 6, 7, 8]);
});

test('Gültige und ungültige Kartenkombinationen bei 1–8 Decks', () => {
  assert.equal(validateCards(['A', 'A', 'A', 'A'], 1).valid, true);
  assert.equal(validateCards(['A', 'A', 'A', 'A', 'A'], 1).valid, false);
  assert.equal(validateCards(['A', 'A', 'A', 'A', 'A'], 2).valid, true);
  assert.equal(validateCards([{ rank: 'A', suit: 'H' }, { rank: 'A', suit: 'H' }], 1).valid, false);
  assert.equal(validateCards([{ rank: 'A', suit: 'H' }, { rank: 'A', suit: 'H' }], 2).valid, true);
  assert.equal(validateCards(new Array(9).fill('2'), 2).valid, false);
  assert.equal(validateCards(new Array(9).fill('2'), 3).valid, true);
  assert.equal(minDecksFor(1, 21), 6);                  // 21 Asse brauchen 6 Decks
  assert.throws(() => validateCards(['A'], 9), /1 bis 8/);
  const c = compute('combo:1x5');
  assert.deepEqual(c.data.validBy, { 1: false, 2: true, 3: true, 4: true, 5: true, 6: true, 7: true, 8: true });
  // Physische Kombinationen (abgezählt): A+K bei 1 Deck = 4 × 16 = 64; 8,8 = C(4,2) = 6
  const counts = (vals) => { const x = new Array(11).fill(0); for (const v of vals) x[v] += 1; return x; };
  assert.equal(physicalCombinations(counts([1, 10]), 1), 64);
  assert.equal(physicalCombinations(counts([8, 8]), 1), 6);
  assert.equal(physicalCombinations(counts([8, 8]), 2), 28);
});

test('Dealer-Endhände: veröffentlichte Tabelle (unendlicher Schuh, steht auf Soft 17)', () => {
  // Quelle: CMU-Tabelle "Dealer stands at 17 or more" (Wahrscheinlichkeit inkl. Blackjack in 21).
  const table = {
    2: [0.139809, 0.134907, 0.129655, 0.124027, 0.117994, 0.353608],
    6: [0.165438, 0.106267, 0.106267, 0.101715, 0.097163, 0.423151],
    7: [0.368566, 0.137797, 0.078625, 0.078625, 0.074074, 0.262312],
    10: [0.111424, 0.111424, 0.111424, 0.342194, 0.111424, 0.212109],
    1: [0.130789, 0.130789, 0.130789, 0.130789, 0.361558, 0.115286]
  };
  for (const [up, want] of Object.entries(table)) {
    const { dist } = dealerDistribution(Number(up), null, 's17');
    ['17', '18', '19', '20', '21', 'bust'].forEach((k, i) => assert.ok(Math.abs(dist[k] - want[i]) < 2e-6, `Dealer ${up}: ${k} ${dist[k]} vs ${want[i]}`));
  }
});

test('Dealer-Endhände bei 1–8 Decks: Rechenweg A = Rechenweg B, Summe 100 %, Blackjack exakt', () => {
  for (const d of [1, 2, 3, 4, 5, 6, 7, 8]) for (const rule of ['s17', 'h17']) for (let up = 1; up <= 10; up++) {
    const a = dealerDistribution(up, d, rule);
    const b = refDealerDistribution(up, d, rule);
    for (const k of Object.keys(a.dist)) assert.ok(Math.abs(a.dist[k] - b.dist[k]) < 1e-12, `${up}/${d}/${rule}/${k}`);
    const sum = ['17', '18', '19', '20', '21', 'bust'].reduce((s, k) => s + a.dist[k], 0);
    assert.ok(Math.abs(sum - 1) < 1e-12);
    assert.equal(a.maxCards, b.maxCards);
  }
  // Offenes Ass, 1 Deck: Blackjack, wenn die verdeckte Karte ein Zehnerwert ist = 16/51.
  assert.ok(Math.abs(dealerDistribution(1, 1, 's17').dist.blackjack - 16 / 51) < 1e-12);
  // Offene 6 kann keinen Blackjack haben.
  assert.equal(dealerDistribution(6, 6, 's17').dist.blackjack, 0);
  // Zieht auf Soft 17: weniger 17er als bei "steht auf Soft 17" (offene 6)
  assert.ok(dealerDistribution(6, 6, 'h17').dist[17] < dealerDistribution(6, 6, 's17').dist[17]);
});

test('Sichtbare und unbekannte Karten: die verdeckte Dealer-Karte gilt nie als bekannt', () => {
  for (const c of ['2', '6', '10', 'A']) {
    const u = compute(`up:${c}`);
    assert.equal(u.data.hiddenKnown, false);
    assert.equal(u.dealerHand.hiddenKnown, false);
    assert.equal(u.data.possibleStarts.length, 10);
    assert.equal(u.data.blackjackPossible, c === 'A' || c === '10');
  }
  const s = compute('sit:h16:10');
  assert.equal(s.dealerHand.hiddenKnown, false);
  assert.equal(s.data.outcomes[16].bust, 'gewinnt');
  assert.equal(s.data.outcomes[16]['17'], 'verliert');
  assert.equal(s.data.outcomes[16].blackjack, 'verliert');
  assert.equal(compute('sit:h17:6').data.outcomes[17]['17'], 'unentschieden');
});

test('Veränderung durch zusätzliche Karten (Soft wird Hart, Bust)', () => {
  const t = compute('tr:a7');                     // Soft 17 (A,6): harte Summe 7 mit Ass
  assert.equal(t.data.total, 17);
  assert.equal(t.data.soft, true);
  const by = Object.fromEntries(t.data.next.map((n) => [n.card, n]));
  assert.equal(by['4'].total, 21); assert.equal(by['4'].soft, true);
  assert.equal(by['9'].total, 16); assert.equal(by['9'].soft, false); assert.equal(by['9'].change, 'soft→hart');
  assert.equal(t.data.next.filter((n) => n.bust).length, 0);
  const h = compute('tr:h16');
  assert.equal(h.data.next.filter((n) => n.bust).length, 5); // 6,7,8,9,10 überkaufen
});

test('Gleichwertige Kombinationen werden zusammengefasst, ohne Typ-Informationen zu verlieren', () => {
  // 3+ Karten mit Hart 12 (ohne Ass): unabhängig gezählt
  const pn = compute('pn:h12');
  assert.equal(pn.data.byCards[3], 7);                // 2+2+8, 2+3+7, 2+4+6, 2+5+5, 3+3+6, 3+4+5, 4+4+4
  // Soft 18 mit 2 Karten (A,7) und Hart 18 bleiben getrennte Klassen
  assert.notEqual(compute('p2:1-7').handType, compute('p2:8-10').handType);
  // Paar 9,9 (18) und 8,10 (18) gleicher Wert, aber getrennt (Paar-Information)
  assert.equal(compute('p2:9-9').data.pair, true);
  assert.equal(compute('p2:8-10').data.pair, false);
  // Nicht gespeicherte Kombinationen werden auf Abruf korrekt analysiert
  const x = analyzeCards(['A', 'A', '9', 'K'], 6);
  assert.equal(x.total, 21); assert.equal(x.soft, false); assert.equal(x.classKey, 'pn:a21');
  const y = analyzeCards(['A', 'A', 'A', 'A', 'A'], 1);
  assert.equal(y.valid, false);
});

// ---------- Lernumfang und unabhängige Überprüfung ----------

test('Lernumfang: 618 Wissenseinheiten + 6 Überprüfungen, eindeutig, Reihenfolge 2.1 → 2.4', () => {
  const c = curriculum();
  assert.equal(c.length, 624);
  assert.equal(new Set(c.map((u) => u.key)).size, 624);
  const order = c.map((u) => u.stage);
  assert.deepEqual([...new Set(order)], ['2.1', '2.2', '2.3', '2.4']);
  for (let i = 1; i < order.length; i++) assert.ok(order[i] >= order[i - 1]);
  const per = Object.fromEntries(TABS.map((t) => [t, c.filter((u) => u.tab === t && u.kind !== 'review').length]));
  assert.deepEqual(per, { cards: 82, player: 100, dealer: 208, matrix: 150, types: 43, decks: 35 });
  assert.equal(c.filter((u) => u.kind === 'card').length, 52);
});

test('Jede Lerneinheit wird berechnet UND unabhängig bestätigt (schnell, begrenzter Speicher)', () => {
  const t0 = Date.now();
  let bytes = 0;
  for (const u of curriculum()) {
    if (u.kind === 'review') continue;
    const r = learnUnit(u.key);
    assert.equal(r.check.ok, true, `${u.key}: ${r.check.errors.join('; ')}`);
    assert.equal(r.content.source, ENGINE_NAME);
    bytes += JSON.stringify(r.content).length;
  }
  assert.ok(Date.now() - t0 < 15000, 'Berechnung dauert zu lange');
  assert.ok(bytes < 700000, `Speicherbedarf ${bytes} Bytes`);
});

test('Unabhängige Prüfung erkennt falsche Erkenntnisse (keine Selbstbestätigung)', () => {
  const tamper = (key, fn) => { const c = compute(key); fn(c); return verify(key, c); };
  assert.equal(tamper('p2:1-7', (c) => { c.data.total = 8; }).ok, false);
  assert.equal(tamper('card:KH', (c) => { c.data.value = 13; }).ok, false);
  assert.equal(tamper('card:KH', (c) => { c.data.color = 'schwarz'; }).ok, false);
  assert.equal(tamper('dd:6:6:s17', (c) => { c.data.dist.bust += 0.01; }).ok, false);
  assert.equal(tamper('up:A', (c) => { c.data.hiddenKnown = true; }).ok, false);
  assert.equal(tamper('combo:1x5', (c) => { c.data.validBy[1] = true; }).ok, false);
  assert.equal(tamper('tr:a7', (c) => { c.data.next[8].soft = true; }).ok, false);
  assert.equal(tamper('pn:h12', (c) => { c.data.byCards[3] = 8; }).ok, false);
  // Referenzhand B unabhängig: Ausprobieren der Ass-Belegungen
  assert.deepEqual([refHand([1, 1, 9]).total, refHand([1, 1, 9]).soft], [21, true]);
});

// ---------- Automatischer Lernprozess, Brain, Statistik ----------

test('Automatisches Lernen: vollständiger Lernkreislauf bis 100 %, alles im Brain, Zustand ehrlich', async () => {
  const env = await setup();
  const { a, cl } = env;
  assert.equal(kartenProgress(a).total, 0);
  assert.equal(kartenControl(a).mode, 'idle');
  const seen = new Set();
  a.state.onChange(({ to }) => seen.add(to));
  await learnAll(env);
  await a.refresh();
  const s = cl.status();
  assert.equal(s.total, 100);
  assert.ok(Object.values(s.tabs).every((p) => p === 100));
  assert.equal(s.stats.verified, 618);
  assert.equal(s.stats.cards, 52);
  assert.equal(s.stats.errors, 0);
  assert.ok(seen.has(STATES.LEARNING) && seen.has(STATES.REVIEWING));
  assert.equal(a.state.state, STATES.IDLE);           // nichts läuft mehr -> Idle
  assert.equal(a.snapshot.progress, 100);
  assert.equal(a.snapshot.counts.knowledge, 624);     // 618 Wissen + 6 Überprüfungen
  assert.equal(a.snapshot.counts.cards, 52);
  assert.equal(a.snapshot.counts.situations, 150);
  assert.equal(kartenControl(a).mode, 'done');
  // Eintragsformat
  const r = await a.memory.get('player-hand', 'kl-p2:1-10');
  assert.equal(r.verification, VERIFICATION.VERIFIED);
  assert.deepEqual(r.origin, { type: 'karten', ref: ENGINE_ID, note: ENGINE_NAME });
  for (const f of ['unit', 'kind', 'stage', 'title', 'text', 'cards', 'playerHand', 'dealerHand', 'handValue', 'handType', 'decks', 'valid', 'source', 'engineVersion']) assert.ok(f in r.content, f);
  assert.equal(r.content.handType, 'blackjack');
  for (const f of ['id', 'category', 'createdAt', 'updatedAt', 'revision', 'schema']) assert.ok(r[f] != null, f);
  // Brain-Anzeige zeigt echte Einträge mit Quelle
  const b = brainState(a);
  assert.ok(b.entries.knowledge.length > 0);
  assert.equal(b.entries.knowledge[0].source, ENGINE_NAME);
  assert.equal(b.entries.errors.length, 6);           // 6 Überprüfungsergebnisse (Erkenntnisse)
  // Lernzentrum-Werte
  const k = kartenProgress(a, { decks: 6, rule: 's17' });
  assert.equal(k.cards.A, 3);
  assert.equal(k.hands.S18, 3);
  assert.equal(k.matrix['h16:10'], 3);
  assert.ok(Math.abs(k.dealer['6'].bust - 42.3) < 0.2);
  assert.ok(k.typeCounts.blackjack === 1 && k.typeCounts.pair === 10);
});

test('Keine doppelten Wissenseinträge: erneutes Lernen erkennt vorhandenes Wissen', async () => {
  const env = await setup();
  await learnAll(env);
  const before = await env.a.memory.stats();
  const p2 = await env.a.memory.get('player-hand', 'kl-p2:2-3');
  // Neue Lernrunde nach Stopp/Abschluss: nichts doppelt, keine neuen Revisionen
  await env.cl.review();
  await settle(env.a);
  const job = await env.a.tasks.create({ type: 'karten.lernen' });
  void job;
  await settle(env.a);
  const after = await env.a.memory.stats();
  assert.equal(after.total, before.total);
  assert.equal((await env.a.memory.get('player-hand', 'kl-p2:2-3')).revision, p2.revision);
  const ids = (await env.a.backend.all('knowledge')).map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('Start, Pause, Fortsetzen, Stopp – und Wiederaufnahme nach Neustart der App', async () => {
  const persist = persistentStore();
  let env = await setup({ persist, speeds: { langsam: 5, normal: 5, schnell: 5 } });
  await env.cl.start();
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(kartenControl(env.a).mode, 'running');
  assert.equal(env.a.state.state, STATES.LEARNING);
  await env.cl.pause();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(env.a.state.state, STATES.PAUSED);
  assert.equal(kartenControl(env.a).mode, 'paused');
  const learnedAtPause = env.cl.status().stats.verified;
  assert.ok(learnedAtPause > 0 && learnedAtPause < 618);
  const task = (await env.a.tasks.all())[0];
  assert.equal(task.status, TASK_STATUS.PAUSED);
  assert.ok(task.checkpoint.cursor > 0);
  // Pausiert: keine Hintergrundaktivität
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(env.cl.status().stats.verified, learnedAtPause);

  // "App schliessen und neu öffnen"
  env = await setup({ persist, speeds: { langsam: 0, normal: 0, schnell: 0 } });
  assert.equal(env.a.state.state, STATES.PAUSED);
  assert.equal(env.cl.status().stats.verified, learnedAtPause); // Stand aus dem Brain wiederhergestellt
  assert.equal(kartenControl(env.a).mode, 'paused');
  await env.cl.resume();
  await new Promise((r) => setTimeout(r, 30));
  await env.cl.stop();
  await settle(env.a);
  assert.equal(env.a.state.state, STATES.IDLE);
  const afterStop = env.cl.status().stats.verified;
  assert.ok(afterStop >= learnedAtPause);              // Stopp löscht kein Wissen
  assert.equal(kartenControl(env.a).mode, 'idle');
  await env.cl.start();                               // neuer Start setzt beim Stand fort
  await settle(env.a);
  assert.equal(env.cl.status().total, 100);
  assert.ok(env.cl.status().stats.learnMs >= 0);
});

test('Wiederholung erkennt beschädigtes Wissen, Lernen korrigiert es (Fehler werden gezählt)', async () => {
  const env = await setup();
  await learnAll(env);
  const rec = await env.a.backend.get('knowledge', 'kl-p2:1-7');
  rec.content.data.total = 99;                       // Speicherfehler simulieren
  await env.a.backend.put('knowledge', rec);
  await env.cl.review();
  await settle(env.a);
  let s = env.cl.status();
  assert.equal(s.stats.errors, 1);
  assert.ok(s.total < 100);
  assert.equal((await env.a.memory.get('player-hand', 'kl-p2:1-7')).verification, VERIFICATION.REJECTED);
  assert.equal((await env.a.memory.get('correction', 'kl-err:p2:1-7')).verification, VERIFICATION.UNVERIFIED);
  await env.cl.start();
  await settle(env.a);
  s = env.cl.status();
  assert.equal(s.total, 100);
  assert.equal(s.stats.errors, 0);
  assert.equal(s.stats.errorsFound, 1);
  const fixed = await env.a.memory.get('player-hand', 'kl-p2:1-7');
  assert.equal(fixed.content.data.total, 18);
  assert.ok(fixed.revision >= 2 && fixed.history.length >= 1);
  assert.equal((await env.a.memory.get('correction', 'kl-err:p2:1-7')).verification, VERIFICATION.OUTDATED);
});

test('Widersprechen sich Berechnung und Prüfung, wird NICHTS als Wissen gespeichert', async () => {
  const workers = {
    run: async (job, payload) => {
      if (job === 'karten.unit' && payload.key === 'rank:7') { const r = learnUnit('rank:7'); return { ...r, check: { ok: false, errors: ['Testfehler'] } }; }
      const { runJob } = await import('../js/yumeko-agent/worker-jobs.js');
      return runJob(job, payload);
    }
  };
  const env = await setup({ workers });
  await learnAll(env);
  assert.equal(await env.a.memory.get('learned', 'kl-rank:7'), null);
  assert.equal(env.cl.status().stats.errors, 1);
  assert.ok(env.cl.status().total < 100);
  assert.equal(env.cl.status().tabs.cards, 98);
  assert.equal(env.a.state.state, STATES.IDLE);
});

test('App-Update: bestehendes Wissen und anderes Gedächtnis bleiben erhalten', async () => {
  const persist = persistentStore();
  let env = await setup({ persist });
  await env.a.memory.add('rule', { content: { text: 'Fremder Eintrag' }, origin: { type: 'system' }, id: 'fremd' });
  await learnAll(env);
  env = await setup({ persist });
  assert.equal(env.cl.status().total, 100);
  assert.equal((await env.a.memory.get('rule', 'fremd')).content.text, 'Fremder Eintrag');
  assert.equal(env.a.snapshot.counts.knowledge, 625);
});

test('Learning Interface: Karten verfügbar, andere Bereiche weiterhin gesperrt', async () => {
  const { a } = await setup();
  assert.deepEqual(a.snapshot.availability, { karten: true, table: false, study: false, brain: false });
  const li = new LearningInterface();
  assert.equal(li.progress(), 0);
});

test('Lernzeit-Anzeige', () => {
  assert.equal(formatLearnTime(0), '0 s');
  assert.equal(formatLearnTime(65000), '1 min 5 s');
  assert.equal(formatLearnTime(3720000), '1 h 2 min');
});

// ---------- Technik und Abgrenzung ----------

const KDIR = 'js/yumeko-agent/karten';
const KFILES = readdirSync(new URL(`../${KDIR}`, import.meta.url)).filter((f) => f.endsWith('.js'));

test('Card Learning Engine: keine API, keine Strategie, im Offline-Speicher, Worker-Aufgaben', () => {
  const sw = read('sw.js');
  assert.deepEqual(KFILES.sort(), ['card-learning.js', 'card-math.js', 'card-reference.js', 'curriculum.js']);
  for (const f of KFILES) {
    const src = read(`${KDIR}/${f}`);
    assert.ok(!/fetch\(|XMLHttpRequest|WebSocket|https?:\/\//.test(src), `${f}: kein Netzwerk`);
    assert.ok(!/strategy\/|recommend|Empfehlung/i.test(src.replace(/\/\/.*$/gm, '')), `${f}: keine Strategie`);
    assert.ok(sw.includes(`'./${KDIR}/${f}'`), `${f} im Service Worker`);
  }
  // Rechenweg B teilt keinen Code mit Rechenweg A
  assert.ok(!/from '\.\/card-math\.js'/.test(read(`${KDIR}/card-reference.js`)));
  const jobs = read('js/yumeko-agent/worker-jobs.js');
  assert.match(jobs, /'karten\.unit'/);
  assert.match(jobs, /'karten\.review'/);
  // ab 0.15.0 meldet system.js alle Lernmodule am selben Agent an (app.js ruft installYumekoSystem auf)
  assert.match(read('js/app.js'), /installYumekoSystem\(yumeko\)/);
  assert.match(read('js/yumeko-agent/system.js'), /installCardLearning\(agent[,)]/);
});

test('Version überall gleich (ab 0.15.0)', () => {
  assert.match(read('sw.js'), /bj-assistent-v0\.15\.1/);
  assert.match(read('js/core/version.js'), /APP_VERSION = '0\.15\.1/);
  assert.match(read('package.json'), /"version": "0\.15\.1"/);
});
