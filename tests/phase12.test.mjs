// Tests für Version 0.12.0: Yumeko AI Agent Core (Phase 1).
// Prüft das technische Fundament: Identität, Initialisierung, gemeinsame Instanz, Gedächtnis,
// Speicherung und Wiederherstellung, Zustände, Aufgaben, Lern-Schnittstelle, Strategiespeicher,
// Fehlerbehandlung und die Anbindung des Lernzentrums. Keine Lernalgorithmen, keine Strategien.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import {
  YumekoAgent, getYumeko, emptySnapshot, resultsFrom, IDENTITY, AGENT_VERSION,
  YumekoMemory, CATEGORIES, VERIFICATION, MEMORY_SCHEMA_VERSION, MEMORY_MIGRATIONS, validateRecord,
  StateManager, STATES, restoreState, canTransition, TASK_STATUS, LearningInterface, LEARNING_AREAS,
  StrategyStorage, validateProfileContent, isActivatable, WorkerBridge, MemoryBackend, YUMEKO_STORES, LOG_TYPES
} from '../js/yumeko-agent/index.js';
import { kartenProgress, tableState, studyState, studyStats, brainState, brainStats, areaReady, BRAIN_MAP, BRAIN_AREAS } from '../js/lernzentrum/bereiche.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const AGENT_DIR = 'js/yumeko-agent';
const AGENT_FILES = readdirSync(new URL(`../${AGENT_DIR}`, import.meta.url)).filter((f) => f.endsWith('.js'));

/** Speicher, der einen Neustart der App überlebt (wie localStorage). */
function persistentStore() {
  const data = new Map();
  return {
    data,
    load: (k, fb) => (data.has(k) ? JSON.parse(data.get(k)) : fb),
    save: (k, v) => { data.set(k, JSON.stringify(v)); return true; }
  };
}
const agentOn = (persist) => new YumekoAgent({ openBackend: async () => new MemoryBackend({ persist }), WorkerClass: null });
const freshAgent = () => new YumekoAgent({ openBackend: async () => new MemoryBackend(), WorkerClass: null });
const origin = { type: 'system', note: 'Test' };

// ---------- Identität und Initialisierung ----------

test('Identität: Yumeko, AI Agent, Version 1.0.0 (ab Phase 4–9), Blackjack, keine API, 0 CHF', () => {
  assert.equal(IDENTITY.name, 'Yumeko');
  assert.equal(IDENTITY.type, 'AI Agent');
  assert.equal(IDENTITY.version, '1.0.0');
  assert.equal(AGENT_VERSION, '1.0.0');
  assert.equal(IDENTITY.specialization, 'Blackjack');
  assert.equal(IDENTITY.externalApi, null);
  assert.equal(IDENTITY.apiCostsChf, 0);
  assert.ok(Object.isFrozen(IDENTITY));
});

test('Initialisierung: Idle, alles 0, kein Wissen, keine Strategie, Profil nicht aktiviert', async () => {
  const a = freshAgent();
  const s = await a.init();
  assert.equal(s.ready, true);
  assert.equal(s.error, null);
  assert.equal(s.state.state, STATES.IDLE);
  assert.equal(s.state.label, 'Idle');
  assert.deepEqual(s.counts, { knowledge: 0, cards: 0, situations: 0, experiences: 0, sources: 0, sourcesProcessed: 0, insights: 0, strategyProfiles: 0 });
  assert.deepEqual(s.results, { hands: 0, win: 0, loss: 0, bust: 0, push: 0 });
  assert.equal(s.progress, 0);
  assert.equal(s.activeStrategy, null);
  assert.equal(s.profileActive, false);
  assert.equal(s.canActivate, false);
  assert.deepEqual(s.availability, { karten: false, table: false, study: false, brain: false });
  assert.ok(Object.values(s.byCategory).every((n) => n === 0));
});

test('Anfangsanzeige vor dem Start ist ebenfalls leer und Idle', () => {
  const s = emptySnapshot();
  assert.equal(s.ready, false);
  assert.equal(s.state.state, STATES.IDLE);
  assert.equal(s.counts.knowledge, 0);
  assert.equal(s.activeStrategy, null);
});

test('init() mehrfach: nur eine Initialisierung, eine Erstellung im Protokoll', async () => {
  let opened = 0;
  const a = new YumekoAgent({ openBackend: async () => { opened += 1; return new MemoryBackend(); }, WorkerClass: null });
  const [x, y] = await Promise.all([a.init(), a.init()]);
  await a.init();
  assert.equal(opened, 1);
  assert.equal(x, y);
  const log = await a.log.recent();
  assert.equal(log.filter((e) => e.type === LOG_TYPES.CREATED).length, 1);
});

test('Gemeinsamer Agent: getYumeko() liefert immer dieselbe Instanz', async () => {
  const a = getYumeko({ openBackend: async () => new MemoryBackend(), WorkerClass: null });
  const b = getYumeko();
  assert.equal(a, b);
  assert.equal(a.instanceId, b.instanceId);
  await a.init();
  assert.equal(b.ready, true);
});

test('App: Agent wird genau einmal erzeugt und allen Ansichten über ctx übergeben', () => {
  const app = read('js/app.js');
  assert.equal((app.match(/getYumeko\(/g) || []).length, 1);
  assert.ok(!/new YumekoAgent/.test(app));
  assert.match(app, /legacyAi, yumeko \}/);
  for (const f of ['lz-karten-view.js', 'lz-table-view.js', 'lz-study-view.js', 'lz-brain-view.js', 'lernzentrum-view.js']) {
    const src = read(`js/views/${f}`);
    assert.ok(!/getYumeko|new YumekoAgent/.test(src), `${f} erzeugt keinen eigenen Agent`);
    assert.match(src, /ctx\.yumeko|followYumeko/, `${f} nutzt den gemeinsamen Agent`);
  }
});

// ---------- Gedächtnis ----------

test('Gedächtnis: alle vorgesehenen Kategorien und Bereiche, anfangs leer', async () => {
  for (const c of ['card', 'card-combination', 'player-hand', 'dealer-hand', 'situation', 'rule', 'experience', 'source', 'learned', 'insight', 'correction', 'strategy', 'strategy-profile']) {
    assert.ok(CATEGORIES[c], `Kategorie ${c}`);
    assert.ok(YUMEKO_STORES.includes(CATEGORIES[c].store));
  }
  const a = freshAgent();
  await a.init();
  for (const s of ['knowledge', 'experiences', 'sources', 'strategies']) assert.equal(await a.backend.count(s), 0, `${s} leer`);
  assert.equal(await a.backend.count('tasks'), 0);
});

test('Gedächtnis: Eintrag mit ID, Kategorie, Inhalt, Herkunft, Datum, Prüfstatus, Versionsstand', async () => {
  const m = new YumekoMemory({ backend: new MemoryBackend() });
  await m.open();
  const r = await m.add('rule', { content: { text: 'Test' }, origin });
  assert.ok(r.id);
  assert.equal(r.category, 'rule');
  assert.deepEqual(r.content, { text: 'Test' });
  assert.deepEqual(r.origin, origin);
  assert.ok(r.createdAt && r.updatedAt);
  assert.equal(r.verification, VERIFICATION.UNVERIFIED);
  assert.equal(r.revision, 1);
  assert.equal(r.schema, MEMORY_SCHEMA_VERSION);
  assert.deepEqual(validateRecord(r), []);
  const u = await m.update('rule', r.id, { content: { text: 'Neu' }, verification: VERIFICATION.VERIFIED });
  assert.equal(u.revision, 2);
  assert.equal(u.history.length, 1);
  assert.deepEqual(u.history[0].content, { text: 'Test' });
  assert.equal(u.createdAt, r.createdAt);
});

test('Gedächtnis: Wissen ohne Herkunft, unbekannte Kategorie oder doppelte ID wird abgelehnt', async () => {
  const m = new YumekoMemory({ backend: new MemoryBackend() });
  await m.open();
  await assert.rejects(m.add('rule', { content: 'x' }), /Herkunft/);
  await assert.rejects(m.add('rule', { content: 'x', origin: { type: 'erfunden' } }), /Herkunft/);
  await assert.rejects(m.add('unbekannt', { content: 'x', origin }), /Kategorie/);
  await m.add('rule', { content: 'x', origin, id: 'r1' });
  await assert.rejects(m.add('rule', { content: 'y', origin, id: 'r1' }), /bereits vergeben/);
  await assert.rejects(m.update('rule', 'fehlt', { content: 1 }), /nicht gefunden/);
});

test('Persistenz: Wissen, Zustand und Protokoll überstehen einen Neustart', async () => {
  const persist = persistentStore();
  const a = agentOn(persist);
  await a.init();
  const r = await a.memory.add('rule', { content: { text: 'bleibt' }, origin });
  const created = a.snapshot.identity.createdAt;
  // Neustart: neue Instanz auf demselben Speicher
  const b = agentOn(persist);
  const s = await b.init();
  assert.equal(s.counts.knowledge, 1);
  assert.deepEqual((await b.memory.get('rule', r.id)).content, { text: 'bleibt' });
  assert.equal(s.identity.createdAt, created, 'Startdatum bleibt');
  assert.equal(b.agentMeta.starts, 2);
  const log = await b.log.recent();
  assert.equal(log.filter((e) => e.type === LOG_TYPES.CREATED).length, 1, 'nur einmal erstellt');
});

test('Datenmigration: neueres Gedächtnis wird nur gelesen, Lücke ohne Migration meldet Fehler', async () => {
  const be = new MemoryBackend();
  await be.put('meta', { id: 'memory', schema: MEMORY_SCHEMA_VERSION + 1, createdAt: 'x' });
  const m = new YumekoMemory({ backend: be });
  const res = await m.open();
  assert.equal(res.newer, true);
  assert.equal(m.readOnly, true);
  await assert.rejects(m.add('rule', { content: 'x', origin }), /schreibgeschützt/);

  const be2 = new MemoryBackend();
  await be2.put('meta', { id: 'memory', schema: 0, createdAt: 'x' });
  await assert.rejects(new YumekoMemory({ backend: be2 }).open(), /Keine Migration/);
  assert.ok(Array.isArray(MEMORY_MIGRATIONS));
});

test('Datenmigration: Einträge werden mit einer Migration umgeschrieben (simuliert)', async () => {
  const be = new MemoryBackend();
  await be.put('meta', { id: 'memory', schema: 0, createdAt: 'x' });
  await be.put('knowledge', { id: 'k1', category: 'rule', content: 'alt', origin, createdAt: 'a', updatedAt: 'a', verification: 'unverified', revision: 1, schema: 0 });
  MEMORY_MIGRATIONS.push({ from: 0, to: 1, note: 'Test', migrate: (r) => ({ ...r, content: `${r.content} (migriert)` }) });
  try {
    const m = new YumekoMemory({ backend: be });
    const res = await m.open();
    assert.deepEqual(res.migrated.map((x) => [x.from, x.to]), [[0, 1]]);
    const k = await be.get('knowledge', 'k1');
    assert.equal(k.content, 'alt (migriert)');
    assert.equal(k.schema, 1);
    assert.equal((await be.get('meta', 'memory')).schema, 1);
  } finally {
    MEMORY_MIGRATIONS.pop();
  }
});

// ---------- Zustände ----------

test('Zustände: alle acht vorhanden, Standard Idle', () => {
  assert.deepEqual(Object.values(STATES).sort(), ['analyzing', 'error', 'idle', 'learning', 'paused', 'playing', 'reviewing', 'saving']);
  assert.equal(new StateManager({}).state, STATES.IDLE);
});

test('Zustände: Arbeitszustand nur mit laufender Aufgabe, ungültige Wechsel abgelehnt', async () => {
  const st = new StateManager({ backend: new MemoryBackend() });
  await assert.rejects(st.set(STATES.LEARNING), /laufenden Aufgabe/);
  await assert.rejects(st.set('fliegen'), /Unbekannter Zustand/);
  await st.set(STATES.LEARNING, { taskId: 't1' });
  assert.equal(st.state, STATES.LEARNING);
  await st.set(STATES.ERROR, { error: new Error('kaputt') });
  assert.equal(st.lastError.message, 'kaputt');
  await assert.rejects(st.set(STATES.PLAYING, { taskId: 't2' }), /nicht erlaubt/);
  assert.equal(canTransition(STATES.ERROR, STATES.IDLE), true);
});

test('Wiederherstellung: nach Neustart gültiger Zustand (kein vorgetäuschtes Lernen)', () => {
  for (const s of ['learning', 'playing', 'analyzing', 'reviewing', 'saving', 'error', 'paused']) assert.equal(restoreState({ state: s }), STATES.IDLE, s);
  assert.equal(restoreState(null), STATES.IDLE);
  assert.equal(restoreState({ state: 'unsinn' }), STATES.IDLE);
  assert.equal(restoreState({ state: 'learning' }, { hasPausedTask: true }), STATES.PAUSED);
});

test('Wiederherstellung: gespeicherter Zustand "Learning" wird beim Neustart Idle', async () => {
  const persist = persistentStore();
  const a = agentOn(persist);
  await a.init();
  await a.backend.put('meta', { id: 'state', state: 'learning', taskId: 'weg' });
  const b = agentOn(persist);
  const s = await b.init();
  assert.equal(s.state.state, STATES.IDLE);
  assert.equal(b.state.restoredFrom, 'learning');
});

// ---------- Aufgaben und Lern-Schnittstelle ----------

test('Lern-Schnittstelle: in Phase 1 kein Lernmodul, alle Bereiche nicht verfügbar', async () => {
  const a = freshAgent();
  await a.init();
  assert.deepEqual(a.learning.list(), []);
  assert.deepEqual(Object.keys(LEARNING_AREAS), ['karten', 'table', 'study', 'brain']);
  for (const area of Object.keys(LEARNING_AREAS)) assert.equal(areaReady(a, area), false);
  await assert.rejects(a.tasks.create({ type: 'karten.lernen' }), /noch keine Lernfunktion/);
  assert.equal(await a.backend.count('tasks'), 0, 'keine vorgetäuschte Aufgabe');
});

test('Lern-Schnittstelle: ungültige Module werden abgelehnt', () => {
  const li = new LearningInterface();
  assert.throws(() => li.register({ id: 'x' }), /ungültig/);
  assert.throws(() => li.register({ id: 'x', area: 'mond', taskTypes: ['a'], workState: 'learning', run() {} }), /Lernbereich/);
  assert.throws(() => li.register({ id: 'x', area: 'karten', taskTypes: ['a'], workState: 'idle', run() {} }), /Arbeitszustand/);
});

test('Aufgaben (Schnittstellen-Test mit Testmodul): Zustand Learning nur während der Ausführung', async () => {
  const a = freshAgent();
  await a.init();
  const seen = [];
  const off = a.learning.register({
    id: 'test-modul', area: 'karten', taskTypes: ['test.lernen'], workState: STATES.LEARNING,
    async run(task, api) { seen.push(a.state.state); await api.progress(50); return { ok: true }; }
  });
  assert.equal(areaReady(a, 'karten'), true);
  const t = await a.tasks.create({ type: 'test.lernen', title: 'Test' });
  await new Promise((r) => setTimeout(r, 0));
  await a.tasks.idle();
  assert.deepEqual(seen, [STATES.LEARNING]);
  assert.equal(a.state.state, STATES.IDLE);
  const done = await a.backend.get('tasks', t.id);
  assert.equal(done.status, TASK_STATUS.DONE);
  assert.equal(done.progress, 100);
  const log = (await a.log.recent()).map((e) => e.message);
  assert.ok(log.some((m) => /Aufgabe abgeschlossen: Test/.test(m)));
  assert.ok(log.some((m) => /Idle → Learning/.test(m)));
  off();
  assert.equal(areaReady(a, 'karten'), false);
});

test('Fehlerbehandlung: fehlgeschlagene Aufgabe -> Error, quittieren -> Idle', async () => {
  const a = freshAgent();
  await a.init();
  a.learning.register({ id: 'kaputt', area: 'study', taskTypes: ['test.fehler'], workState: STATES.ANALYZING, async run() { throw new Error('Absichtlicher Testfehler'); } });
  const t = await a.tasks.create({ type: 'test.fehler' });
  await new Promise((r) => setTimeout(r, 0));
  await a.tasks.idle();
  assert.equal(a.state.state, STATES.ERROR);
  assert.equal((await a.backend.get('tasks', t.id)).status, TASK_STATUS.FAILED);
  await a.refresh();
  assert.equal(a.snapshot.state.lastError.message, 'Absichtlicher Testfehler');
  assert.equal(await a.clearError(), true);
  assert.equal(a.state.state, STATES.IDLE);
});

test('Aufgaben: Pausieren und unterbrochene Aufgabe nach Neustart = Paused', async () => {
  const persist = persistentStore();
  const a = agentOn(persist);
  await a.init();
  const mod = {
    id: 'lang', area: 'table', taskTypes: ['test.lang'], workState: STATES.PLAYING,
    run: (task, api) => new Promise((resolve, reject) => {
      api.signal.addEventListener('abort', () => reject(new Error('abgebrochen')));
    })
  };
  a.learning.register(mod);
  const t = await a.tasks.create({ type: 'test.lang' });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(a.state.state, STATES.PLAYING);
  await a.tasks.pause(t.id);
  assert.equal(a.state.state, STATES.PAUSED);
  assert.equal((await a.backend.get('tasks', t.id)).status, TASK_STATUS.PAUSED);
  // Laufende Aufgabe simulieren und neu starten
  await a.backend.put('tasks', { ...(await a.backend.get('tasks', t.id)), status: TASK_STATUS.RUNNING });
  const b = agentOn(persist);
  const s = await b.init();
  assert.equal(s.state.state, STATES.PAUSED);
  assert.equal((await b.backend.get('tasks', t.id)).status, TASK_STATUS.PAUSED);
  assert.equal(s.tasks.open, 1);
});

test('Start-Fehler: Agent meldet Error statt abzustürzen', async () => {
  const a = new YumekoAgent({ openBackend: async () => { throw new Error('Speicher gesperrt'); }, WorkerClass: null });
  const s = await a.init();
  assert.equal(s.ready, false);
  assert.equal(s.state.state, STATES.ERROR);
  assert.match(s.error, /Speicher gesperrt/);
  assert.equal(areaReady(a, 'karten'), false);
});

test('Activity Log: nur echte Ereignisse, Obergrenze wird eingehalten', async () => {
  const a = freshAgent();
  await a.init();
  const log = await a.log.recent();
  assert.deepEqual(log.map((e) => e.type), [LOG_TYPES.CREATED]);
  a.log.limit = 3;
  for (let i = 0; i < 5; i++) await a.log.add(LOG_TYPES.TASK, `Eintrag ${i}`);
  assert.equal(await a.log.count(), 3);
});

// ---------- Strategieprofile ----------

test('Strategiespeicher: leer, nichts aktivierbar, unvollständige Profile abgelehnt', async () => {
  const a = freshAgent();
  await a.init();
  assert.equal(await a.strategies.count(), 0);
  assert.equal(await a.strategies.hasActivatable(), false);
  assert.equal(await a.strategies.active(), null);
  await assert.rejects(a.strategies.save({ name: 'X' }, origin), /ungültig/);
  assert.ok(validateProfileContent({}).length >= 6);
});

test('Strategiespeicher: nur überprüfte, gültige Profile sind aktivierbar (Schnittstellen-Test)', async () => {
  const m = new YumekoMemory({ backend: new MemoryBackend() });
  await m.open();
  const ss = new StrategyStorage({ memory: m });
  const content = { name: 'Test', strategyVersion: '0.1', knowledgeIds: ['k1'], rules: { s17: true }, decks: [6], decisions: { a: 'b' }, simulations: [] };
  const p = await ss.save(content, origin);
  assert.equal(isActivatable(p), false, 'nicht überprüft');
  await assert.rejects(ss.activate(p.id), /überprüftes/);
  await m.update('strategy-profile', p.id, { verification: VERIFICATION.VERIFIED });
  assert.equal(await ss.hasActivatable(), true);
  const act = await ss.activate(p.id);
  assert.equal(act.content.active, true);
  assert.equal((await ss.active()).id, p.id);
});

test('Keine vorgegebenen Strategien oder Lernerfahrungen im Agent-Code', () => {
  for (const f of AGENT_FILES) {
    const src = read(`${AGENT_DIR}/${f}`);
    assert.ok(!/import .*strategy\/(standard|engine|exact|decision)/.test(src), `${f}: keine App-Strategie importiert`);
    assert.ok(!/\b(memory|this\.memory)\.add\(/.test(src.replace(/\/\/.*$/gm, '')) || f === 'strategy-storage.js', `${f}: legt kein Wissen an`);
  }
});

// ---------- Technik ----------

test('Keine externe API, keine Schlüssel, nur relative Importe, im Offline-Speicher', () => {
  const sw = read('sw.js');
  for (const f of AGENT_FILES) {
    const src = read(`${AGENT_DIR}/${f}`);
    assert.ok(!/fetch\(|XMLHttpRequest|WebSocket|https?:\/\//.test(src), `${f}: kein Netzwerk`);
    assert.ok(!/(api[_-]?key|secret|token)\s*[:=]\s*['"][A-Za-z0-9]/i.test(src), `${f}: kein Schlüssel`);
    assert.ok(!/from '\//.test(src), `${f}: relative Importe`);
    assert.ok(sw.includes(`'./${AGENT_DIR}/${f}'`), `${f} im Service Worker`);
  }
  assert.ok(!/"dependencies"/.test(read('package.json')), 'keine neuen Abhängigkeiten');
});

test('Worker-Bridge: ohne Worker-Unterstützung läuft die Rechenaufgabe im Hauptthread', async () => {
  const w = new WorkerBridge({ WorkerClass: null });
  assert.equal(w.mode, 'main');
  assert.deepEqual(await w.run('ping', 7), { pong: true, echo: 7 });
  await assert.rejects(w.run('unbekannt'), /Unbekannte Rechenaufgabe/);
  const a = freshAgent();
  const chk = await a.selfCheck();
  assert.equal(chk.memory, true);
  assert.equal(chk.worker, 'main');
});

// ---------- Anbindung Lernzentrum ----------

test('Lernzentrum-Daten aus dem Agent: alle Bereiche leer und 0', async () => {
  const a = freshAgent();
  await a.init();
  const k = kartenProgress(a);
  assert.equal(k.total, 0);
  assert.deepEqual(k.cards, {});
  const t = tableState(a);
  assert.deepEqual(t.stats, { hands: 0, win: 0, loss: 0, bust: 0, push: 0 });
  assert.equal(t.running, 'stopped');
  const st = studyState(a);
  const { sources, done, open, insights, inBrain } = studyStats(st);
  assert.deepEqual({ sources, done, open, insights, inBrain }, { sources: 0, done: 0, open: 0, insights: 0, inBrain: 0 });
  const b = brainState(a);
  assert.ok(BRAIN_AREAS.every((x) => b.entries[x.id].length === 0));
  assert.deepEqual(brainStats(b, a), { knowledge: 0, experience: 0, strategies: 0, sources: 0 });
});

test('Lernzentrum-Daten folgen dem Gedächtnis (Schnittstellen-Test, danach wieder leer)', async () => {
  const a = freshAgent();
  await a.init();
  const r = await a.memory.add('insight', { content: { text: 'Test-Erkenntnis' }, origin });
  await a.memory.add('experience', { content: { outcome: 'bust' }, origin: { type: 'table' } });
  await a.refresh();
  assert.equal(a.snapshot.counts.insights, 1);
  assert.equal(a.snapshot.counts.knowledge, 2);
  assert.deepEqual(a.snapshot.results, { hands: 1, win: 0, loss: 0, bust: 1, push: 0 });
  assert.equal(brainState(a).entries.errors[0].title, 'Test-Erkenntnis');
  // ab 0.14.0 zeigt Study nur Erkenntnisse aus Lernmaterial (nicht die anderer Bereiche)
  assert.equal(studyState(a).insights.length, 0);
  assert.equal(tableState(a).stats.bust, 1);
  await a.memory.remove('insight', r.id);
  await a.refresh();
  assert.equal(a.snapshot.counts.insights, 0);
  assert.ok(Object.values(BRAIN_MAP).flat().every((c) => CATEGORIES[c]));
  assert.deepEqual(resultsFrom([{ content: { outcome: 'win' } }, { content: {} }]), { hands: 1, win: 1, loss: 0, bust: 0, push: 0 });
});

test('Lernzentrum: "Yumeko Profil aktivieren" ohne überprüftes Profil gesperrt, Ausschalten bleibt möglich', async () => {
  const { canToggle, combineStats } = await import('../js/views/lernzentrum-view.js').catch(() => ({}));
  // Die Ansicht braucht ein DOM; ohne DOM wird die Logik direkt aus dem Quelltext geprüft.
  const src = read('js/views/lernzentrum-view.js');
  assert.match(src, /export function canToggle/);
  assert.match(src, /if \(profiles\.yumekoActive\) return !profiles\.readOnly;/);
  assert.match(src, /yumeko\.snapshot\.canActivate/);
  if (canToggle) {
    const a = freshAgent();
    await a.init();
    assert.equal(canToggle({ profiles: { readOnly: false, yumekoActive: false }, yumeko: a }), false);
    assert.equal(canToggle({ profiles: { readOnly: false, yumekoActive: true }, yumeko: a }), true);
    assert.deepEqual(combineStats({ hands: 1, win: 1, loss: 0, bust: 0, push: 0 }, { hands: 0, win: 0, loss: 0, bust: 0, push: 0 }), { hands: 1, win: 1, loss: 0, bust: 0, push: 0 });
  }
});

test('Version überall gleich (ab 0.15.0)', () => {
  assert.match(read('sw.js'), /bj-assistent-v0\.15\.0/);
  assert.match(read('js/core/version.js'), /APP_VERSION = '0\.15\.0/);
  assert.match(read('package.json'), /"version": "0\.15\.0"/);
});
