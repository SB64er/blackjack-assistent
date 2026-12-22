// Tests für Version 0.17.0: Yumeko Phase 11 – freie Rundenzahl und Einsätze, Survival, Mission.
//
// Erwartete Werte sind unabhängig festgelegt (von Hand gelegte Kartenfolgen, Zufallsversuche),
// nicht aus der Engine übernommen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { YumekoAgent, MemoryBackend, installYumekoSystem, TASK_STATUS } from '../js/yumeko-agent/index.js';
import { tableRules, playRound, runRounds, compactRound, Rng } from '../js/yumeko-agent/table/blackjack-sim.js';
import { checkRound } from '../js/yumeko-agent/table/round-check.js';
import { MODES, AUTO_BET_MODES } from '../js/yumeko-agent/table/ai-table.js';
import { decideBet, passageProb, targetBeforeRuin, knowledgeEdge, betLadder, AUTO_MIN_BET } from '../js/yumeko-agent/table/bet-policy.js';
import { moneyTone, sessionReport, wilson } from '../js/yumeko-agent/table/session-report.js';
import { tableState } from '../js/lernzentrum/bereiche.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
function persistentStore() {
  const data = new Map();
  return { data, load: (k, fb) => (data.has(k) ? JSON.parse(data.get(k)) : fb), save: (k, v) => { data.set(k, JSON.stringify(v)); return true; } };
}
async function system({ persist = null, speeds = null, settings = {} } = {}) {
  const a = new YumekoAgent({ openBackend: async () => new MemoryBackend(persist ? { persist } : {}), WorkerClass: null });
  installYumekoSystem(a, { doc: null, strategy: { testRounds: 4000, chunk: 2000, compareRounds: 2000 } });
  await a.init();
  await a.aiTable.load();
  await a.brain.load();
  a.aiTable.speeds = speeds || { Max: { batch: 500, delay: 0 }, '5×': { batch: 1, delay: 0 } };
  await a.aiTable.setSetting('speed', 'Max');
  for (const [k, v] of Object.entries(settings)) assert.equal(await a.aiTable.setSetting(k, v), true, `${k}=${v}`);
  return a;
}
async function settle(a) {
  for (let i = 0; i < 20000; i++) {
    await a.tasks.idle();
    await new Promise((r) => setTimeout(r, 2));
    if (!(await a.tasks.open()).some((t) => t.status !== TASK_STATUS.PAUSED)) break;
  }
}
const until = async (fn) => { for (let i = 0; i < 2000 && !fn(); i++) await new Promise((r) => setTimeout(r, 3)); assert.ok(fn(), 'Zustand nicht erreicht'); };
const slow = { Max: { batch: 50, delay: 8 }, '5×': { batch: 1, delay: 0 } };

// Kartenschuh von Hand: Spieler 1, Dealer offen, Spieler 2, Dealer verdeckt, danach Zugkarten.
const RANK = { A: 0, 2: 1, 3: 2, 4: 3, 5: 4, 6: 5, 7: 6, 8: 7, 9: 8, 10: 9 };
const stacked = (...r) => ({ cards: [...r.map((x) => RANK[x]), ...Array(60).fill(8)], pos: 0, cut: 40 });
const play = (cards, act, { bet, credit = 1e6, das = true, payout = '3:2' }) => playRound({
  shoe: stacked(...cards), rng: new Rng(1), rules: { decks: 1, soft17: 's17', payout, das, peek: true, maxSplits: 1 }, bet, credit, policy: (o) => ({ action: act(o) })
});

// ======================= 11.1 / 11.2 Einstellungen =======================

test('Rundenanzahl frei einstellbar, unbegrenzt möglich, ungültige Werte abgelehnt', async () => {
  const t = (await system()).aiTable;
  for (const ok of [1, 37, 123456, 1000000000, null]) assert.equal(await t.setSetting('rounds', ok), true, String(ok));
  for (const bad of [0, -5, 1.5, NaN, Infinity, 1000000001, '100', undefined]) assert.equal(await t.setSetting('rounds', bad), false, String(bad));
  assert.equal(t.meta.settings.rounds, null);
});

test('Einsatz: ungültige Werte abgelehnt, nie höher als das Startkapital', async () => {
  const t = (await system({ settings: { capital: 5000 } })).aiTable;
  for (const bad of [0, -10, 2.5, NaN, 5001]) assert.equal(await t.setSetting('bet', bad), false, String(bad));
  assert.equal(await t.setSetting('bet', 5000), true);
  assert.equal(await t.setSetting('capital', 1000), true);
  assert.equal(t.meta.settings.bet, 1000, 'Einsatz folgt einem kleineren Startkapital');
  assert.equal(await t.setSetting('capital', 9), false);
  assert.equal(await t.setSetting('target', 1000), false, 'Ziel muss über dem Startkapital liegen');
  assert.equal(await t.setSetting('capital', 300000), true);
  assert.ok(t.meta.settings.target > 300000);
});

test('Eingestellte Rundenzahl endet exakt; gespielte und verbleibende Runden stimmen', async () => {
  const a = await system({ settings: { rounds: 737, bet: 25, capital: 50000 } });
  await a.aiTable.start(); await settle(a);
  const s = a.aiTable.meta.session;
  assert.equal(s.rounds, 737); assert.equal(s.endReason, 'limit');
  const r = sessionReport(s);
  assert.deepEqual([r.played, r.remaining, r.limit, r.avgBet], [737, 0, 737, 25]);
  assert.equal(s.credit, 50000 + s.stats.net, 'Guthaben = Startkapital + Ergebnis');
  assert.equal(a.aiTable.meta.totals.checkFailed, 0);
});

test('Unbegrenzt: läuft weiter bis Stop; Pause und Fortsetzen verlieren keine Runde', async () => {
  const a = await system({ speeds: slow, settings: { rounds: null } });
  const t = a.aiTable;
  await t.start(); await until(() => t.meta.session && t.meta.session.rounds >= 150);
  await t.pause();
  const n = t.meta.session.rounds;
  assert.equal((await t.openTask()).status, TASK_STATUS.PAUSED);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(t.meta.session.rounds, n);
  await t.resume(); await until(() => t.meta.session.rounds > n + 50);
  await t.stop();
  const s = t.meta.session;
  assert.equal(s.endReason, 'stopped');
  assert.equal(await t.openTask(), null);
  assert.equal(t.meta.totals.rounds, s.rounds, 'keine Runde doppelt oder verloren');
  assert.equal(tableState(a).report.unlimited, true);
  assert.ok(await a.memory.get('experience', s.id), 'Ergebnis trotz Stop gespeichert');
});

test('Pause während der Auswertung zählt keine Runde doppelt', async () => {
  const a = await system({ settings: { rounds: 6000 } });
  const t = a.aiTable, le = a.learningEngine;
  const orig = le.analyze.bind(le);
  let hit = false;
  le.analyze = async (...x) => { if (!hit) { hit = true; t.pause(); await new Promise((r) => setTimeout(r, 5)); } return orig(...x); };
  await t.start(); await until(() => hit); await settle(a);
  assert.equal((await t.openTask()).status, TASK_STATUS.PAUSED);
  await t.resume(); await settle(a);
  assert.equal(t.meta.session.rounds, 6000);
  assert.equal(t.meta.totals.rounds, 6000);
});

// ======================= Abrechnung =======================

test('Abrechnung von Hand: Gewinn, Verlust, Blackjack, Double, Split, Split mit Double', () => {
  const stand = () => 'stand';
  assert.equal(play(['10', '7', '10', '10'], stand, { bet: 250 }).net, 250);            // 20 gegen 17
  assert.equal(play(['10', '10', '8', '9'], stand, { bet: 250 }).net, -250);            // 18 gegen 19
  assert.equal(play(['A', '7', '10', '10'], stand, { bet: 250 }).net, 375);             // Blackjack 3:2
  assert.equal(play(['A', '7', '10', '10'], stand, { bet: 250, payout: '6:5' }).net, 300);
  const dbl = play(['6', '6', '5', '10', '10', '10'], () => 'double', { bet: 250 });    // 21, Dealer 26
  assert.equal(dbl.net, 500); assert.equal(dbl.hands[0].bet, 500);
  // 8/8 gegen 6: teilen, Hand 1 = 8+10, Hand 2 = 8+3 verdoppelt +10 = 21; Dealer 6+10+2 = 18
  const sp = play(['8', '6', '8', '10', '10', '3', '10', '2'], (o) => (o.legal.includes('split') ? 'split' : o.total === 11 ? 'double' : 'stand'), { bet: 250 });
  assert.deepEqual(sp.hands.map((h) => [h.bet, h.net]), [[250, 0], [500, 500]]);
  assert.equal(sp.net, 500);
});

test('Double und Split nur, wenn das Guthaben reicht', () => {
  let legal = null;
  const see = (o) => { legal = legal || [...o.legal]; return 'stand'; };
  play(['8', '6', '8', '10', '10', '10'], see, { bet: 100, credit: 199 });
  assert.deepEqual(legal, ['stand', 'hit']);
  legal = null;
  play(['8', '6', '8', '10', '10', '10'], see, { bet: 100, credit: 200 });
  assert.deepEqual(legal, ['stand', 'hit', 'double', 'split']);
  // nach dem Teilen reichen 250 nicht mehr für ein Double (2 × 100 bereits gesetzt)
  const after = [];
  play(['8', '6', '8', '10', '3', '10', '10', '10'], (o) => { if (o.fromSplit) after.push(...o.legal); return o.legal.includes('split') ? 'split' : 'stand'; }, { bet: 100, credit: 250 });
  assert.ok(after.length && !after.includes('double'));
});

test('Jede Runde: Einsatz abgezogen, ausgezahlt, Guthaben nie negativ (alle Regeln, knappes Guthaben)', () => {
  let doubles = 0, splits = 0;
  for (const preset of ['s17-32-das', 'h17-65-das', 'h17-32-nodas']) for (let seed = 1; seed <= 40; seed++) {
    const rules = tableRules({ decks: 2, preset });
    const r = runRounds({ rules, rngState: seed, policySpec: { kind: 'learn', cells: {}, beliefs: {} }, rounds: 400, bet: 35, credit: 700 });
    let c = 700;
    for (const x of r.rounds) {
      assert.deepEqual(checkRound(x, rules).errors, []);
      const stake = x.hands.reduce((s, h) => s + h.bet, 0);
      assert.ok(stake <= c + 1e-9);
      c = Math.round((c - stake + x.payout) * 100) / 100;
      assert.equal(x.credit, c);
      assert.ok(c >= 0);
    }
    assert.equal(r.credit, c);
    doubles += r.stats.doubles; splits += r.stats.splits;
  }
  assert.ok(doubles > 100 && splits > 100);
});

test('Nachprüfung erkennt falsche Einsätze und Kontostände', () => {
  const rules = tableRules();
  const [r] = runRounds({ rules, rngState: 3, policySpec: { kind: 'greedy' }, rounds: 1, bet: 20, credit: 1000 }).rounds;
  assert.equal(checkRound(r, rules).ok, true);
  for (const bad of [{ bet: 10 }, { wagered: r.wagered + 20 }, { payout: r.payout + 1 }, { credit: r.credit + 5 }, { creditBefore: 5 }]) assert.equal(checkRound({ ...r, ...bad }, rules).ok, false, JSON.stringify(bad));
  void compactRound;
});

// ======================= 11.3 Farben =======================

test('Farbton: unter Start rot, darüber grün, gleich neutral', () => {
  assert.deepEqual([moneyTone(999.5, 1000), moneyTone(1000.5, 1000), moneyTone(1000, 1000), moneyTone(0.1 + 0.2, 0.3)], ['down', 'up', 'flat', 'flat']);
});

// ======================= Einsatzentscheidung =======================

test('Schätzformeln stimmen mit Zufallsversuchen überein', () => {
  const rng = new Rng(77);
  const mu = -0.02, v = 1 - mu * mu, up = (1 + mu) / 2;
  let hit = 0, win = 0; const N = 4000;
  for (let k = 0; k < N; k++) {
    let x = 0; for (let i = 0; i < 400 && x < 20; i++) x += rng.next() < up ? 1 : -1; if (x >= 20) hit += 1;
    x = 0; while (x < 10 && x > -15) x += rng.next() < up ? 1 : -1; if (x >= 10) win += 1;
  }
  assert.ok(Math.abs(hit / N - passageProb(20, mu, v, 400)) < 0.035, `${hit / N} / ${passageProb(20, mu, v, 400)}`);
  assert.ok(Math.abs(win / N - targetBeforeRuin(15, 10, mu, v)) < 0.03, `${win / N} / ${targetBeforeRuin(15, 10, mu, v)}`);
  for (const m of [-0.3, 0, 0.3]) for (const d of [1, 50, 5000]) for (const n of [1, 1000, 1e9, Infinity]) { const p = passageProb(d, m, 1.3, n); assert.ok(p >= 0 && p <= 1, `${m} ${d} ${n} ${p}`); }
});

test('Einsätze sind immer gültig: ganze Zahl, ≥ Mindesteinsatz, ≤ Guthaben', () => {
  for (const ev of [-0.3, -0.01, 0.02]) for (const credit of [10, 12.5, 19, 40, 999.5, 10000, 1e6, 1e12]) for (const kind of AUTO_BET_MODES) for (const left of [1, 100, Infinity]) {
    const d = decideBet({ kind, target: kind === 'mission' ? credit * 2 : null, edge: { ev, se: 0, variance: 1.3 } }, credit, left);
    assert.ok(Number.isInteger(d.bet) && d.bet >= AUTO_MIN_BET && d.bet <= credit, `${kind} ${credit} ${left} ${d.bet}`);
  }
  assert.ok(betLadder(10, 1e12).length < 200);
  const e = { edge: { ev: -0.01, se: 0, variance: 1.3 } };
  assert.equal(decideBet({ kind: 'survival', ...e }, 5).stop, 'min-bet');
  assert.equal(decideBet({ kind: 'survival', ...e }, 0).stop, 'broke');
  assert.equal(decideBet({ kind: 'mission', target: 100, ...e }, 100).stop, 'target');
  // mehr Guthaben -> höherer Einsatz; weniger Wissen -> vorsichtiger
  const s = (c, ev) => decideBet({ kind: 'survival', edge: { ev, se: 0, variance: 1.3 } }, c).bet;
  assert.ok(s(100000, -0.01) > s(5000, -0.01) && s(100000, -0.01) > s(100000, -0.3));
  // knappes Rundenlimit -> mutiger
  const m = (n) => decideBet({ kind: 'mission', target: 20000, ...e }, 10000, n).bet;
  assert.ok(m(20) > m(100000));
});

test('Eigenes Wissen: ohne Erfahrung vorsichtig, mit bekannten Erträgen gleich deren Mittelwert', () => {
  const rules = tableRules();
  const none = knowledgeEdge({ rules });
  assert.ok(none.known < 0.06 && none.ev < -0.2);
  // Jede Entscheidung bringt genau 0 -> übrig bleiben Blackjack-Auszahlung und Dealer-Blackjack
  const cells = {}, beliefs = {};
  for (const s of ['H', 'S', 'P']) for (let t = 2; t <= 21; t++) for (const u of ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'A']) for (const k of [`${s}${t}`, 'PA']) { cells[`${k}:${u}`] = { stand: [100, 0, 100] }; beliefs[`${k}:${u}`] = { a: 'stand', a2: 'stand' }; }
  const zero = knowledgeEdge({ rules, cells, beliefs });
  const bj = 2 * (24 / 312) * (96 / 311);                       // P(Blackjack) mit 6 Decks
  const both = bj * (2 * (23 / 310) * (95 / 309));
  assert.ok(Math.abs(zero.ev - ((bj - both) * 1.5 - (bj - both))) < 1e-9, String(zero.ev));
  assert.ok(Math.abs(zero.known - 1) < 1e-9);
});

// ======================= 11.4 Survival =======================

test('Survival: spielt bis kein Mindesteinsatz mehr möglich ist, Auswertung vollständig, im Brain gekennzeichnet', async () => {
  const a = await system({ settings: { mode: 'survival', capital: 3000, rounds: 100 } });
  const t = a.aiTable;
  await t.start(); await settle(a);
  const s = t.meta.session, r = tableState(a).report;
  assert.ok(['broke', 'min-bet'].includes(s.endReason), s.endReason);
  assert.ok(s.credit >= 0 && s.credit < AUTO_MIN_BET);
  assert.ok(s.rounds > 100, 'Rundeneinstellung begrenzt Survival nicht');
  assert.equal(s.credit, Math.round((3000 + s.stats.net) * 100) / 100);
  assert.ok(r.high >= 3000 && r.low === r.credit && r.avgBet >= AUTO_MIN_BET && r.series.length > 5 && r.reason);
  assert.ok(r.series.length <= 242 && r.series[0] === 3000);
  assert.equal(t.meta.totals.checkFailed, 0);
  const ses = await a.memory.get('experience', s.id);
  assert.equal(ses.content.purpose, 'survival'); assert.equal(ses.content.nature, 'random-outcome');
  assert.notEqual(ses.verification, 'verified', 'Einzelsimulation ist kein Nachweis');
  const hands = (await a.memory.list('experience')).filter((x) => x.content.kind === 'hand');
  assert.ok(hands.length && hands.every((h) => h.content.purpose === 'survival' && h.content.mode === 'Survival' && h.content.bet >= AUTO_MIN_BET && h.content.betReason));
  const q = await a.learningEngine.state(t.rulesKey);
  assert.equal(q.rounds, s.rounds); assert.equal(q.byMode.survival.rounds, s.rounds);
  assert.equal(t.meta.byMode.survival.rounds, s.rounds);
});

test('Survival: Pause, Neustart der App, Fortsetzen, Stop', async () => {
  const persist = persistentStore();
  const a = await system({ persist, speeds: slow, settings: { mode: 'survival', capital: 100000 } });
  await a.aiTable.start(); await until(() => a.aiTable.meta.session && a.aiTable.meta.session.rounds >= 100);
  await a.aiTable.pause();
  const before = JSON.parse(JSON.stringify(a.aiTable.meta.session));
  const b = await system({ persist, speeds: slow });
  assert.equal((await b.aiTable.openTask()).status, TASK_STATUS.PAUSED);
  await b.aiTable.resume(); await until(() => b.aiTable.meta.session.rounds > before.rounds);
  assert.equal(b.aiTable.meta.session.id, before.id);
  await b.aiTable.pause();
  await b.aiTable.stop(); // Stop aus der Pause
  const s = b.aiTable.meta.session;
  assert.equal(s.endReason, 'stopped');
  assert.equal(s.credit, Math.round((100000 + s.stats.net) * 100) / 100);
  assert.equal((await b.memory.get('experience', s.id)).content.endReason, 'stopped');
});

// ======================= 11.5 Mission =======================

test('Mission: Erfolg, Rundenlimit, aufgebrauchtes Guthaben – alles dokumentiert, Quote getrennt vom Zufall', async () => {
  const a = await system({ settings: { mode: 'mission', capital: 1000, target: 1500, rounds: 60 } });
  const t = a.aiTable;
  const seen = { target: 0, limit: 0, zero: 0 };
  const id = `tl-mode-mission-${t.rulesKey}`;
  for (let i = 0; i < 32; i++) {
    await t.start(); await settle(a);
    const s = t.meta.session, r = sessionReport(s);
    if (s.endReason === 'target') { seen.target += 1; assert.ok(s.credit >= 1500 && r.outcome === 'success' && r.goalProgress === 100); }
    else if (s.endReason === 'limit') { seen.limit += 1; assert.ok(s.rounds === 60 && s.credit < 1500 && r.outcome === 'failed'); }
    else { seen.zero += 1; assert.ok(s.credit < AUTO_MIN_BET && r.outcome === 'failed'); }
    assert.ok(s.rounds <= 60);
    if (i === 0) assert.equal((await a.memory.get('insight', id)).verification, 'new');
  }
  assert.ok(seen.target > 0 && seen.limit + seen.zero > 0, JSON.stringify(seen));
  const ins = await a.memory.get('insight', id);
  const g = ins.content.groups['1000|1500|60'];
  assert.equal(g.runs, 32); assert.equal(g.success, seen.target);
  assert.notEqual(ins.verification, 'verified');
  assert.match(ins.content.text, /kein Nachweis/);
  assert.equal((await a.memory.list('experience')).filter((x) => x.content.kind === 'session' && x.content.purpose === 'mission').length, 32);
});

test('Mission: Start mit ungültigem Ziel wird verhindert; Stop gilt als abgebrochen', async () => {
  const a = await system({ speeds: slow, settings: { mode: 'mission', capital: 1000000, target: 900000000, rounds: null } });
  a.aiTable.meta.settings.target = 5;
  await assert.rejects(() => a.aiTable.start(), /Zielkapital/);
  a.aiTable.meta.settings.target = 900000000;
  await a.aiTable.start(); await until(() => a.aiTable.meta.session && a.aiTable.meta.session.rounds > 0);
  await a.aiTable.stop();
  assert.equal(sessionReport(a.aiTable.meta.session).outcome, 'aborted');
});

test('Wilson-Bereich (Kontrollwert 5 von 10: 23,7–76,3 %)', () => {
  const [lo, hi] = wilson(5, 10);
  assert.ok(Math.abs(lo - 0.2366) < 0.001 && Math.abs(hi - 0.7634) < 0.001);
});

// ======================= Bestand =======================

test('Daten aus 0.16.0 bleiben erhalten; laufende alte Einheit wird fertig gespielt', async () => {
  const persist = persistentStore();
  const a = await system({ persist, speeds: slow, settings: { rounds: 1000 } });
  await a.aiTable.start(); await until(() => a.aiTable.meta.session && a.aiTable.meta.session.rounds >= 200);
  await a.aiTable.pause();
  // Zustand auf das alte Format zurückführen (ohne die neuen Felder)
  const NEW = ['taskId', 'goal', 'high', 'low', 'betSum', 'lastBet', 'stride'];
  const meta = await a.backend.get('meta', 'table');
  for (const k of NEW) delete meta.session[k];
  delete meta.settings.bet; delete meta.settings.target;
  await a.backend.put('meta', meta);
  const task = (await a.backend.all('tasks')).find((x) => x.type === 'table.training');
  for (const k of NEW) delete task.checkpoint.session[k];
  delete task.input.goal;
  await a.backend.put('tasks', task);
  const q0 = await a.learningEngine.state(a.aiTable.rulesKey);
  const b = await system({ persist });
  assert.equal(b.aiTable.meta.settings.bet, 10);
  assert.equal(tableState(b).report.high, null);
  assert.deepEqual((await b.learningEngine.state(b.aiTable.rulesKey)).cells, q0.cells);
  await b.aiTable.resume(); await settle(b);
  const s = b.aiTable.meta.session;
  assert.equal(s.rounds, 1000); assert.equal(b.aiTable.meta.totals.rounds, 1000);
  assert.equal(sessionReport(s).avgBet, 10);
});

test('Alle bisherigen Modi vorhanden; neue Module ohne Echtgeld, ohne API, offline verfügbar', () => {
  for (const m of ['learning', 'auto', 'targeted', 'validation', 'conflict', 'error', 'free', 'scenario', 'test', 'survival', 'mission']) assert.ok(MODES[m], m);
  for (const f of ['bet-policy.js', 'session-report.js']) {
    const src = read(`js/yumeko-agent/table/${f}`);
    assert.doesNotMatch(src, /fetch\(|https?:|\/risk\/|bankroll-|import .*risk/);
    assert.ok(read('sw.js').includes(`'./js/yumeko-agent/table/${f}'`));
  }
});
