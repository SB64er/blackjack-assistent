// Tests für Version 0.16.0: Yumeko Phase 10 – Adaptive Learning System.
//
// Erwartete Werte sind unabhängig festgelegt (von Hand abgezählte Kartenfolgen, selbst gewählte
// Datensätze), nicht aus der Engine übernommen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { YumekoAgent, MemoryBackend, installYumekoSystem, VERIFICATION, TASK_STATUS } from '../js/yumeko-agent/index.js';
import { tableRules, runRounds, REQUIRED_CELLS, ALL_CELLS, compositions3For, afterHitOnly, handTotal, twoCardPossible } from '../js/yumeko-agent/table/blackjack-sim.js';
import { reachability, reachabilityAll, feasible, OUT_OF_SCOPE } from '../js/yumeko-agent/table/reachability.js';
import { beliefSource, updateBeliefs, mergeCells, coverage, MIN_SWITCH, decisionQuality } from '../js/yumeko-agent/learning/action-stats.js';
import { judgeParts, VERIFY_CAP } from '../js/yumeko-agent/learning/learning-engine.js';
import { computeProgress, errorStatus } from '../js/yumeko-agent/learning/progress.js';
import { AdaptiveLearning, LEARN_MODES, STALL_LIMIT, PRIORITY, STAGNATION_TYPES } from '../js/yumeko-agent/learning/adaptive-engine.js';
import { MODES, ADAPTIVE_MODES } from '../js/yumeko-agent/table/ai-table.js';
import { tableState } from '../js/lernzentrum/bereiche.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
/** Statistik [n, Summe, Quadratsumme] mit Mittelwert m und Streuung ~1. */
const S = (n, m) => [n, n * m, n * (m * m + 1)];

function persistentStore() {
  const data = new Map();
  return { data, load: (k, fb) => (data.has(k) ? JSON.parse(data.get(k)) : fb), save: (k, v) => { data.set(k, JSON.stringify(v)); return true; } };
}
async function system({ persist = null } = {}) {
  const a = new YumekoAgent({ openBackend: async () => new MemoryBackend(persist ? { persist } : {}), WorkerClass: null });
  installYumekoSystem(a, { doc: null, strategy: { testRounds: 4000, chunk: 2000, compareRounds: 2000 } });
  await a.init();
  await a.aiTable.load();
  await a.brain.load();
  a.aiTable.speeds = { Max: { batch: 500, delay: 0 }, '5×': { batch: 1, delay: 0 } };
  await a.aiTable.setSetting('speed', 'Max');
  await a.aiTable.setSetting('saveToBrain', false);
  return a;
}
async function settle(a) {
  for (let i = 0; i < 20000; i++) {
    await a.tasks.idle();
    await new Promise((r) => setTimeout(r, 2));
    if (!(await a.tasks.open()).some((t) => t.status !== TASK_STATUS.PAUSED)) break;
  }
}

// ======================= Ursache 1: Situationen nur nach dem Ziehen =======================

test('Ursache: Hart 20, Hart 21 und Soft 21 sind nie die erste Entscheidung einer Hand (30 Situationen)', () => {
  const after = REQUIRED_CELLS.filter((c) => afterHitOnly(c.split(':')[0]));
  assert.equal(after.length, 30);
  assert.deepEqual([...new Set(after.map((c) => c.split(':')[0]))].sort(), ['H20', 'H21', 'S21']);
  // 360 - 30 = 330: genau der beobachtete Stillstand bei 330 von 360 erkundeten Situationen.
  assert.equal(REQUIRED_CELLS.length - after.length, 330);
});

test('Ursache bestätigt: reines Random Learning (alt) erkundet diese 30 Situationen nie, mit Exploring Starts schon', () => {
  const rules = tableRules({ decks: 6 });
  const learn = (starts) => {
    const cells = {}; const beliefs = {};
    let shoe = null, rng = 11;
    for (let i = 0; i < 60; i++) {
      const r = runRounds({ rules, shoe, rngState: rng, policySpec: { kind: 'learn', cells, beliefs }, rounds: 2000, bet: 1, keepRounds: false, starts, startShare: starts ? 0.04 : 0 });
      shoe = r.shoe; rng = r.rngState; mergeCells(cells, r.cells); updateBeliefs(cells, beliefs, { only: Object.keys(r.cells) });
    }
    return cells;
  };
  const after = REQUIRED_CELLS.filter((c) => afterHitOnly(c.split(':')[0]));
  const old = learn(null);
  const done = (cells) => after.filter((c) => ['stand', 'hit'].every((a) => (cells[c] && cells[c][a] ? cells[c][a][0] : 0) >= 30)).length;
  assert.ok(done(old) <= 2, `alt: ${done(old)} von 30 erkundet`);
  const fixed = learn(after.map((c) => ({ state: c.split(':')[0], up: c.split(':')[1] })));
  assert.equal(done(fixed), 30, 'mit Exploring Starts alle 30 erkundet');
});

test('Drei-Karten-Startkarten ergeben genau die Situation (von Hand: Hart 20 = 2+8+10, Soft 21 = A+2+8)', () => {
  assert.ok(compositions3For('H20').some((c) => c.join() === '2,8,10'));
  assert.ok(compositions3For('S21').some((c) => c.join() === '1,2,8'));
  assert.deepEqual(compositions3For('H5'), [], 'Hart 5 gibt es mit drei Karten nicht (A+2+2 = Soft 15)');
  for (const st of ['H12', 'H16', 'S18', 'H20', 'H21', 'S21']) for (const c of compositions3For(st)) {
    const h = handTotal(c, true);
    assert.equal(`${h.soft ? 'S' : 'H'}${h.total}`, st);
  }
});

// ======================= Erreichbarkeit =======================

test('Erreichbarkeit: alle 360 Situationen sind mit 1–8 Decks erreichbar – mit Begründung', () => {
  for (let d = 1; d <= 8; d++) {
    const r = reachabilityAll(tableRules({ decks: d }));
    assert.equal(r.reachable.length, 360, `${d} Decks`);
    assert.equal(r.unreachable.length, 0);
    assert.equal(r.afterHit.length, 30);
  }
  const h20 = reachability('H20:6', tableRules({ decks: 1 }));
  assert.equal(h20.how, 'nur nach Ziehen (ab drei Karten)');
  assert.match(h20.reason, /erst nach dem Ziehen/);
  assert.equal(h20.actions.find((x) => x.a === 'hit').reachable, true);
  assert.ok(OUT_OF_SCOPE.cells.every((c) => c.startsWith('H4:')) && OUT_OF_SCOPE.cells.length === 10);
});

test('Erreichbarkeit: Kartenvorrat wird geprüft (1 Deck hat nur 4 Asse)', () => {
  assert.equal(feasible([1, 1, 1], 1, 1), true, 'drei Asse + Ass offen = 4 Asse');
  assert.equal(feasible([1, 1, 1, 1], 1, 1), false, '5 Asse gibt es in einem Deck nicht');
  assert.equal(feasible([10, 10], 10, 1), true);
});

// ======================= Ursache 2: Zwei- und Drei-Karten-Daten vermischt =======================

test('Getrennte Daten: Einschätzung "zwei Karten" aus Zwei-Karten-Händen, "ab drei Karten" aus Drei-Karten-Händen', () => {
  const cell = 'H16:10';
  // Gesamtdaten: Stehen besser (wie bei vielen Drei-Karten-16). Zwei-Karten-Daten: Ziehen besser.
  const pooled = { stand: S(9000, -0.50), hit: S(9000, -0.56), double: S(500, -1.1) };
  const two = { [cell]: { stand: S(3000, -0.56), hit: S(3000, -0.50), double: S(500, -1.1) } };
  const multi = { [cell]: { stand: S(6000, -0.47), hit: S(80, -0.62) } };
  assert.equal(beliefSource(cell, 'a', pooled, two, multi).source, 'two');
  assert.equal(beliefSource(cell, 'a2', pooled, two, multi).source, 'multi');
  assert.equal(beliefSource(cell, 'a2', pooled, two, { [cell]: { stand: S(6000, -0.47), hit: S(10, -0.6) } }).source, 'pooled', 'zu wenig getrennte Daten -> Gesamtdaten');
  const beliefs = {};
  updateBeliefs({ [cell]: pooled }, beliefs, { two, multi });
  assert.equal(beliefs[cell].a, 'hit');
  assert.equal(beliefs[cell].a2, 'stand');
  // Hart 20 entsteht nur nach dem Ziehen -> auch a aus "ab drei Karten"
  assert.equal(beliefSource('H20:9', 'a', { stand: S(60, 0.7), hit: S(60, -0.8) }, {}, { 'H20:9': { stand: S(100, 0.7), hit: S(100, -0.8) } }).source, 'multi');
  assert.equal(twoCardPossible('H20'), false);
});

test('Entscheidungsqualität nutzt die passenden Daten (keine falschen Fehler durch vermischte Daten)', () => {
  const cell = 'H16:10';
  const cells = { [cell]: { stand: S(9000, -0.50), hit: S(9000, -0.56) } };
  const two = { [cell]: { stand: S(3000, -0.56), hit: S(3000, -0.50) } };
  const d = { cell, action: 'hit', legal: ['stand', 'hit'], two: true, explore: false };
  assert.equal(decisionQuality(d, cells).q, 'error', 'alt: mit Gesamtdaten fälschlich ein Fehler');
  assert.equal(decisionQuality(d, cells, { two, multi: {} }).q, 'good', 'neu: mit Zwei-Karten-Daten richtig');
});

test('Prüfung (judgeParts): "ab drei Karten" wird mit Drei-Karten-Daten geprüft; ohne Drei-Karten-Hand nichts zu prüfen', () => {
  const acts = ['stand', 'hit', 'double'];
  const b = { a: 'hit', a2: 'stand' };
  const indA = { stand: S(16000, -0.56), hit: S(16000, -0.50), double: S(16000, -1.0) };
  const indM = { stand: S(16000, -0.47), hit: S(16000, -0.60) };
  assert.equal(judgeParts(indA, indM, b, acts, { threeCards: true }).result, 'verified');
  // Alte Prüfung verglich a2 mit Zwei-Karten-Daten -> dauerhafter Widerspruch
  assert.equal(judgeParts(indA, indA, b, acts, { threeCards: true }).result, 'conflict');
  const h5 = judgeParts({ stand: S(8000, -0.3), hit: S(8000, -0.1), double: S(8000, -0.4) }, null, { a: 'hit', a2: 'hit' }, acts, { threeCards: false });
  assert.equal(h5.result, 'verified');
  assert.match(h5.note, /mit drei Karten nicht möglich/);
  assert.ok(VERIFY_CAP >= 64000);
});

// ======================= Fortschrittsberechnung =======================

const reach360 = { reachable: [...REQUIRED_CELLS], unreachable: [], reasons: {} };
const allBeliefs = Object.fromEntries(REQUIRED_CELLS.map((c) => [c, { a: 'stand', a2: 'stand' }]));
const recs = (status) => new Map(REQUIRED_CELLS.map((c) => [c, status]));

test('Fortschritt: 100 % nur bei vollständig erfülltem Lernauftrag', () => {
  const full = computeProgress({ required: REQUIRED_CELLS, reach: reach360, isExplored: () => true, records: recs(VERIFICATION.VERIFIED), beliefs: allBeliefs });
  assert.equal(full.percent, 100);
  assert.equal(full.complete, true);
  // Eine einzige ungeprüfte Situation -> nicht 100 % (gerundet wären es 99,86 %)
  const r = recs(VERIFICATION.VERIFIED); r.set('H16:10', VERIFICATION.UNVERIFIED);
  const one = computeProgress({ required: REQUIRED_CELLS, reach: reach360, isExplored: () => true, records: r, beliefs: allBeliefs });
  assert.equal(one.percent, 99);
  assert.equal(one.complete, false);
  assert.deepEqual(one.unverified, ['H16:10']);
});

test('Fortschritt: gleiche Gewichtung wie bisher (82 % bei 330 erkundet / 267 überprüft) – kein Sprung', () => {
  const explored = new Set(REQUIRED_CELLS.slice(0, 330));
  const r = new Map(REQUIRED_CELLS.slice(0, 267).map((c) => [c, VERIFICATION.VERIFIED]));
  const p = computeProgress({ required: REQUIRED_CELLS, reach: reach360, isExplored: (c) => explored.has(c), records: r, beliefs: allBeliefs });
  assert.equal(p.percent, 82);
  assert.equal(p.missing.length, 30);
});

test('Fortschritt: offener Fehler, Widerspruch oder Prüfbedarf verhindert 100 %; korrigierte historische Fehler nicht', () => {
  const base = { required: REQUIRED_CELLS, reach: reach360, isExplored: () => true, beliefs: allBeliefs };
  assert.equal(computeProgress({ ...base, records: recs(VERIFICATION.VERIFIED), openErrors: ['P8:10'] }).complete, false);
  const r = recs(VERIFICATION.VERIFIED); r.set('S18:A', VERIFICATION.CONFLICT);
  const c = computeProgress({ ...base, records: r });
  assert.equal(c.complete, false);
  assert.deepEqual(c.conflicts, ['S18:A']);
  assert.equal(computeProgress({ ...base, records: recs(VERIFICATION.VERIFIED), reviews: [{ cell: 'H12:4' }] }).percent, 99);
  assert.equal(computeProgress({ ...base, records: recs(VERIFICATION.VERIFIED), reviews: [{ type: 'no-insights' }] }).complete, false);
  // 327 historische, korrigierte Fehler blockieren nicht
  assert.equal(computeProgress({ ...base, records: recs(VERIFICATION.VERIFIED), openErrors: [] }).percent, 100);
});

test('Fortschritt: unerreichbare Situationen nur mit Begründung ausgenommen und ausgewiesen', () => {
  const reach = { reachable: REQUIRED_CELLS.slice(1), unreachable: [REQUIRED_CELLS[0]], reasons: { [REQUIRED_CELLS[0]]: 'Begründung' } };
  const p = computeProgress({ required: REQUIRED_CELLS, reach, isExplored: () => true, records: recs(VERIFICATION.VERIFIED), beliefs: allBeliefs });
  assert.equal(p.reachable, 359);
  assert.equal(p.unreachable, 1);
  assert.equal(p.unreachableReasons[REQUIRED_CELLS[0]], 'Begründung');
});

test('Fehler: historisch/korrigiert, offen und wiederkehrend werden unterschieden', () => {
  const s = {
    errorCells: { 'H12:4': 5, 'H16:10': 2, 'S18:9': 1 },
    errorAt: { 'H12:4': '2026-01-01T00:00:00Z', 'H16:10': '2026-01-03T00:00:00Z', 'S18:9': '2026-01-05T00:00:00Z' },
    checks: { 'H12:4': { result: 'verified', at: '2026-01-02T00:00:00Z' }, 'S18:9': { result: 'verified', at: '2026-01-04T00:00:00Z' } },
    beliefs: { 'H12:4': { a: 'stand', a2: 'stand' }, 'H16:10': { a: 'stand', a2: 'stand' }, 'S18:9': { a: 'stand', a2: 'stand' } },
    cells: { 'H16:10': { stand: S(5000, -0.60), hit: S(5000, -0.50), double: S(200, -1.1) }, 'S18:9': { stand: S(5000, -0.18), hit: S(5000, -0.10), double: S(500, -0.3) } },
    two: {}, multi: {}
  };
  const records = new Map([['H12:4', VERIFICATION.VERIFIED], ['H16:10', VERIFICATION.UNVERIFIED], ['S18:9', VERIFICATION.VERIFIED]]);
  const e = errorStatus(s, records);
  assert.deepEqual(e.corrected, ['H12:4']);
  assert.deepEqual(e.open.sort(), ['H16:10', 'S18:9']);
  assert.deepEqual(e.recurring, ['S18:9'], 'nach Prüfung erneut aufgetreten');
});

// ======================= Adaptive Learning: Modi und Stillstand =======================

test('Lernmodi: alle sechs vorhanden und im AI Table wählbar', () => {
  assert.deepEqual(Object.keys(LEARN_MODES).sort(), ['auto', 'conflict', 'error', 'random', 'targeted', 'validation']);
  for (const m of ADAPTIVE_MODES) assert.ok(MODES[m], m);
  assert.equal(MODES.learning.label, 'Random Learning');
  assert.deepEqual(PRIORITY, ['targeted', 'conflict', 'error', 'validation']);
  assert.equal(Object.keys(STAGNATION_TYPES).length, 8);
});

test('Auto Learning: Modus nach Lernstand, Wechsel bei Stillstand, nichts erfunden bei vollem Lernstand', () => {
  const al = new AdaptiveLearning({});
  const an = (o = {}) => ({ targets: [], conflicts: [], errors: [], validation: [], complete: false, ...o });
  assert.equal(al.choose(an({ targets: ['H20:6'], validation: ['H12:4'] }), { stalls: {} }).mode, 'targeted');
  assert.equal(al.choose(an({ conflicts: ['S18:A'], validation: ['H12:4'] }), { stalls: {} }).mode, 'conflict');
  assert.equal(al.choose(an({ errors: ['H16:10'], validation: ['H12:4'] }), { stalls: {} }).mode, 'error');
  assert.equal(al.choose(an({ validation: ['H12:4'] }), { stalls: {} }).mode, 'validation');
  const sw = al.choose(an({ targets: ['H20:6'], validation: ['H12:4'] }), { stalls: { targeted: STALL_LIMIT } });
  assert.equal(sw.mode, 'validation');
  assert.match(sw.reason, /Targeted stagniert/);
  assert.equal(al.choose(an({ complete: true }), { stalls: {} }).mode, null);
  assert.equal(al.choose(an({ validation: ['x'] }), { stalls: { validation: 9, random: 9 } }).blocked, true);
});

// ======================= Integration: AI Table, Brain, Schutz der Daten =======================

test('Auto Learning am AI Table: schliesst Lücken, prüft, speichert im Brain, Monitor zeigt echte Werte', async () => {
  const a = await system();
  const t = a.aiTable;
  await t.setSetting('mode', 'auto');
  await t.setSetting('rounds', 250000);
  await t.start();
  await settle(a);
  const rk = t.rulesKey;
  const st = await a.learningEngine.status(rk);
  assert.equal(st.coverage.done, 360, 'alle Situationen erkundet (inkl. Hart 20/21, Soft 21)');
  assert.ok(st.verified > 20, `überprüft: ${st.verified}`);
  assert.ok(st.progress > 50 && st.progress < 100);
  assert.equal(st.complete, false);
  const ad = await a.adaptive.state(rk);
  assert.ok(ad.cycles >= 3);
  assert.ok(ad.history.some((h) => h.mode === 'targeted') && ad.history.some((h) => h.mode === 'validation'));
  assert.ok(ad.done.length > 0, 'abgeschlossene Lernaufgaben');
  // Brain: Lernplan, Wissenslücken, Fehleranalyse
  const plan = await a.memory.get('insight', `tl-plan-${rk}`);
  assert.equal(plan.content.kind, 'learning-plan');
  assert.ok(Array.isArray(plan.content.open.missing));
  assert.ok(await a.memory.get('insight', `tl-gaps-${rk}`));
  assert.ok(await a.memory.get('correction', `tl-errors-${rk}`));
  // Monitor (Lernzentrum-Daten)
  await t.refreshLearnStatus();
  const ts = tableState(a);
  assert.ok(ts.monitor);
  assert.equal(ts.monitor.explored, 360);
  assert.equal(ts.monitor.reachable, 360);
  assert.equal(ts.monitor.verified, st.verified);
  assert.ok(ts.monitor.checkRounds > 0, 'Prüfrunden gezählt');
  assert.equal(t.meta.totals.rounds, st.rounds, 'Trainingsrunden ohne Prüfrunden');
  // Bericht für den späteren Yumeko Chat
  const rep = await a.adaptive.report(rk);
  assert.equal(rep.progress, st.progress);
  assert.ok(rep.next && rep.meaning.includes('keine Gewinngarantie'));
});

test('Nicht abschliessbarer Lernauftrag: offene Probleme werden angezeigt statt 100 %', async () => {
  const a = await system();
  const t = a.aiTable;
  await t.setSetting('mode', 'learning');
  await t.setSetting('rounds', 100000);
  await t.start();
  await settle(a);
  const rk = t.rulesKey;
  const s = await a.learningEngine.state(rk);
  // Alle Situationen künstlich als ausgeschöpft markieren (Prüfung bleibt uneindeutig)
  for (const c of Object.keys(s.beliefs)) s.vchk[c] = { two: {}, multi: {}, attempts: 5, rounds: VERIFY_CAP, exhausted: { a: s.beliefs[c].a, a2: s.beliefs[c].a2, note: 'Test' } };
  await t.setSetting('mode', 'validation');
  await t.setSetting('rounds', 5000);
  await t.start();
  await settle(a);
  const ad = await a.adaptive.state(rk);
  const st = await a.learningEngine.status(rk, { reviews: a.adaptive.openReviews(ad) });
  assert.ok(st.progress < 100);
  assert.equal(st.complete, false);
  const rep = await a.adaptive.report(rk);
  assert.ok(rep.counts.missing + rep.counts.unverified + rep.counts.conflicts > 0, 'offene Punkte gemeldet');
  assert.equal(ad.status === 'complete', false);
});

test('Schutz: bisheriger Lernstand bleibt erhalten, Sicherung vor Umstellung, nichts zurückgesetzt', async () => {
  const persist = persistentStore();
  const a = await system({ persist });
  const rk = a.aiTable.rulesKey;
  // Alter Lernstand (Format 1.0.0) ohne getrennte Daten
  const legacy = { id: `q:${rk}`, kind: 'q', rulesKey: rk, cells: { 'H16:10': { stand: S(900, -0.5), hit: S(900, -0.55), double: S(60, -1.1) } }, beliefs: { 'H16:10': { a: 'stand', a2: 'stand' } }, rounds: 9751263, decisions: 1, explore: 0, errors: 327, good: 0, unclear: 0, errorCells: { 'H16:10': 327 }, records: {}, checks: {}, version: '1.0.0' };
  await a.backend.put('stats', legacy);
  const b = await system({ persist });
  const s = await b.learningEngine.state(rk);
  assert.equal(s.rounds, 9751263);
  assert.equal(s.errors, 327, 'historische Fehler bleiben dokumentiert');
  assert.deepEqual(s.beliefs, legacy.beliefs);
  assert.deepEqual(s.cells, legacy.cells);
  assert.deepEqual(s.two, {});
  const bak = await b.backend.get('stats', `q-backup-1.0.0:${rk}`);
  assert.ok(bak && bak.kind === 'q-backup' && bak.rounds === 9751263, 'Sicherung des alten Lernstands');
  assert.deepEqual(await b.learningEngine.rulesKeys(), [rk], 'Sicherung zählt nicht als eigener Lernstand');
});

test('Unterbrochene adaptive Lernaufgabe wird nach Neustart fortgesetzt', async () => {
  const persist = persistentStore();
  const a = await system({ persist });
  a.aiTable.speeds = { Max: { batch: 200, delay: 5 }, '5×': { batch: 1, delay: 0 } };
  await a.aiTable.setSetting('mode', 'auto');
  await a.aiTable.setSetting('rounds', 5000);
  await a.aiTable.start();
  for (let i = 0; i < 400 && !(a.aiTable.meta.totals.rounds > 0); i++) await new Promise((r) => setTimeout(r, 5));
  await a.aiTable.pause();
  await settle(a);
  const b = await system({ persist });
  const open = await b.aiTable.openTask();
  assert.ok(open && open.status === TASK_STATUS.PAUSED);
  assert.ok(open.checkpoint && open.checkpoint.adaptive, 'Lernkreislauf im Checkpoint');
  await b.aiTable.resume();
  await settle(b);
  assert.equal(await b.aiTable.openTask(), null);
  const sess = b.aiTable.meta.session;
  assert.ok(sess.rounds + sess.checkRounds >= 5000);
});

test('Version 0.16.0, Agent 1.1.0; neue Dateien offline; keine API', () => {
  assert.match(read('sw.js'), /bj-assistent-v0\.16\.0/);
  assert.match(read('js/core/version.js'), /APP_VERSION = '0\.16\.0/);
  assert.match(read('js/yumeko-agent/identity.js'), /AGENT_VERSION = '1\.1\.0'/);
  for (const f of ['learning/adaptive-engine.js', 'learning/progress.js', 'table/reachability.js']) {
    assert.ok(read('sw.js').includes(`'./js/yumeko-agent/${f}'`), f);
    assert.doesNotMatch(read(`js/yumeko-agent/${f}`), /fetch\(|XMLHttpRequest|api[_-]?key/i);
  }
  assert.equal(ALL_CELLS.length, 370);
  assert.equal(coverage({}, REQUIRED_CELLS).total, 360);
  assert.ok(MIN_SWITCH >= 60);
});
