// Yumeko › AI Table (Phase 5): virtueller Trainingstisch mit Sim-Geld.
//
// Meldet sich als Lernmodul für den Bereich "table" an. Eine Trainingseinheit ist eine echte
// Aufgabe des Task Managers (Zustand Playing): Start, Pause, Stop und Fortsetzen wirken auf
// genau diese Aufgabe. Nach einem Neustart der App ist eine laufende Einheit pausiert und setzt
// mit gespeichertem Kartenschuh, Sim-Geld und Rundenzahl fort (Checkpoint nach jeder Serie).
//
// Trainingsmodi:
//   learning – Yumeko lernt (erkundet unbekannte Situationen, Exploring Starts)
//   free     – Free Play: spielt mit ihrem aktuellen Wissen bzw. dem aktivierten Strategieprofil
//   scenario – Scenario Training: gezielt Wissenslücken und unsichere Situationen
//   survival – Phase 11: Yumeko setzt selbst und spielt, bis kein Mindesteinsatz mehr möglich ist
//   mission  – Phase 11: Yumeko setzt selbst und versucht, ein Zielkapital im Rundenlimit zu erreichen
//   test     – Strategy Test: prüft ein Strategieprofil mit eigenen Startwerten; diese Daten sind
//              Testdaten und fliessen NICHT in das Lernen ein (Trennung Training/Test).
//
// Sim-Geld ist vollständig getrennt vom Echtgeld-Protokoll der App (eigene Datenbank, eigene Zähler).
import { Emitter } from '../../core/events.js';
import { VERIFICATION } from '../memory.js';
import { STATES } from '../state-manager.js';
import { TASK_STATUS } from '../task-manager.js';
import { LOG_TYPES } from '../activity-log.js';
import { tableRules, rulesKey, RULE_PRESETS, seedFrom, cellLabel, ACTION_DE } from './blackjack-sim.js';
import { checkRound } from './round-check.js';
import { AUTO_MIN_BET, autoStop, knowledgeEdge } from './bet-policy.js';
import { END_REASONS, sessionReport, wilson } from './session-report.js';
import { reachabilityAll } from './reachability.js';
import { LEARN_MODES, CYCLE_ROUNDS, START_SHARE, STALL_LIMIT, STAGNATION_TYPES } from '../learning/adaptive-engine.js';

export const TASK_TABLE = 'table.training';
export const META_ID = 'table';
export const MODES = Object.freeze({
  learning: { label: 'Random Learning', text: 'Yumeko lernt durch zufälliges Spielen und erkundet unbekannte Situationen.' },
  // Phase 10: adaptive Lernmodi (Adaptive Learning Engine)
  auto: { label: LEARN_MODES.auto.label, text: LEARN_MODES.auto.text },
  targeted: { label: LEARN_MODES.targeted.label, text: LEARN_MODES.targeted.text },
  validation: { label: LEARN_MODES.validation.label, text: LEARN_MODES.validation.text },
  conflict: { label: LEARN_MODES.conflict.label, text: LEARN_MODES.conflict.text },
  error: { label: LEARN_MODES.error.label, text: LEARN_MODES.error.text },
  free: { label: 'Free Play', text: 'Yumeko spielt mit ihrem Wissen bzw. dem aktivierten Strategieprofil.' },
  scenario: { label: 'Scenario', text: 'Gezieltes Training von Wissenslücken und unsicheren Situationen.' },
  survival: { label: 'Survival', text: 'Yumeko bestimmt ihre Einsätze selbst und spielt, bis ihr Sim-Geld aufgebraucht ist.' },
  mission: { label: 'Mission', text: 'Yumeko bestimmt ihre Einsätze selbst und versucht, das Zielkapital im Rundenlimit zu erreichen.' },
  test: { label: 'Strategy Test', text: 'Unabhängiger Test eines Strategieprofils (fliesst nicht ins Lernen ein).' }
});
export const SPEEDS = Object.freeze({ '1×': { batch: 1, delay: 1100 }, '5×': { batch: 1, delay: 220 }, '20×': { batch: 4, delay: 160 }, Max: { batch: 500, delay: 0 } });
export const ROUND_OPTIONS = Object.freeze([100, 500, 1000, 5000, 10000, 50000, 100000, 250000, 500000, 1000000]);
export const CAPITAL_OPTIONS = Object.freeze([1000, 5000, 10000, 100000, 1000000]);
export const DECK_OPTIONS = Object.freeze([1, 2, 3, 4, 5, 6, 7, 8]);
export const BET_OPTIONS = Object.freeze([10, 25, 50, 100, 500, 1000]);
export const BET = 10;                    // voreingestellter Grundeinsatz in Sim-Geld
export const EXPERIENCE_LIMIT = 2000;     // so viele einzelne Runden bleiben als Erfahrung gespeichert
export const ANALYZE_EVERY = 2000;
export const ADAPTIVE_MODES = Object.freeze(['auto', 'targeted', 'validation', 'conflict', 'error']);        // Runden zwischen zwei Auswertungen (Learning Engine)
export const MAX_ROUNDS_PER_TASK = 1000000000;   // grösste eingebbare Rundenzahl (null = unbegrenzt)
export const MAX_MONEY = 1e12;            // grösster eingebbarer Sim-Geld-Betrag
/** Modi, in denen Yumeko ihren Einsatz selbst bestimmt (Phase 11). */
export const AUTO_BET_MODES = Object.freeze(['survival', 'mission']);
export const MIN_RUNS = 30;               // so viele gleiche Simulationen, bevor eine Quote als Beobachtung gilt
const MAX_TICK_MS = 5000;
const LOG_SIZE = 12;
const BANKROLL_POINTS = 240;

export const ORIGIN = Object.freeze({ type: 'table', ref: 'yumeko-ai-table', note: 'AI Table' });

const isAuto = (mode) => AUTO_BET_MODES.includes(mode);
const limitOf = (sess) => (sess.target == null ? Infinity : sess.target);

const defaultMeta = () => ({
  id: META_ID,
  settings: { rounds: 1000, bet: BET, decks: 6, capital: 100000, target: 200000, preset: RULE_PRESETS[0].id, mode: 'learning', speed: '5×', saveToBrain: true },
  totals: { rounds: 0, hands: 0, win: 0, loss: 0, bust: 0, push: 0, blackjack: 0, net: 0, learnMs: 0, sessions: 0, errors: 0, explore: 0, good: 0, checked: 0, checkFailed: 0, checkRounds: 0 },
  byMode: {},
  session: null,
  last: null,
  log: [],
  seq: 0,
  expSeq: 0
});

function abortError() { const e = new Error('Abgebrochen'); e.name = 'AbortError'; return e; }

export class AiTable extends Emitter {
  constructor(agent, { speeds = SPEEDS, clock = () => (globalThis.performance ? performance.now() : Date.now()) } = {}) {
    super();
    this.agent = agent;
    this.speeds = speeds;
    this.clock = clock;
    this.meta = defaultMeta();
    this.loaded = false;
    this.task = null;
    this.learnStatus = null;
    this.live = { running: false, step: null };
    this._ready = null;
  }

  modules() {
    return [{
      id: 'ai-table', area: 'table', version: '1.0.0', title: 'AI Table Training',
      taskTypes: [TASK_TABLE], workState: STATES.PLAYING, worker: true,
      run: (task, api) => this.run(task, api),
      progress: () => (this.learnStatus ? this.learnStatus.progress : 0)
    }];
  }

  load() {
    if (!this._ready) this._ready = this._load();
    return this._ready;
  }

  async _load() {
    await this.agent.init();
    if (!this.agent.backend) return false;
    const m = await this.agent.backend.get('meta', META_ID);
    const d = defaultMeta();
    this.meta = { ...d, ...(m || {}), settings: { ...d.settings, ...((m && m.settings) || {}) }, totals: { ...d.totals, ...((m && m.totals) || {}) } };
    this.loaded = true;
    await this._syncTask();
    await this.refreshLearnStatus();
    if (this.agent.tasks) this.agent.tasks.onChange(() => { this._syncTask(); });
    this._emit();
    return true;
  }

  get rules() { return tableRules({ decks: this.meta.settings.decks, preset: this.meta.settings.preset }); }
  get rulesKey() { return rulesKey(this.rules); }

  async refreshLearnStatus() {
    const le = this.agent.learningEngine;
    if (!le) return null;
    try {
      const ad = this.agent.adaptive;
      const rk = this.rulesKey;
      const reviews = ad ? ad.openReviews(await ad.state(rk)) : [];
      const st = await le.status(rk, { reviews });
      if (ad) st.monitor = await ad.monitor(rk);
      this.learnStatus = st;
    } catch (err) { console.warn('[yumeko] Lernstand', err); }
    return this.learnStatus;
  }

  async _syncTask() {
    const t = await this.openTask();
    const next = t ? { id: t.id, status: t.status, progress: t.progress, mode: t.input && t.input.mode } : null;
    if (JSON.stringify(next) !== JSON.stringify(this.task || null)) { this.task = next; this._emit(); }
  }

  _emit() { this.emit('change'); }

  async _saveMeta() {
    if (!this.agent.backend || (this.agent.memory && this.agent.memory.readOnly)) return;
    try { await this.agent.backend.put('meta', this.meta); } catch (err) { console.warn('[yumeko] AI Table: Stand nicht gespeichert', err); }
  }

  // ---------- Bedienung ----------

  async openTask() {
    if (!this.agent.tasks) return null;
    return (await this.agent.tasks.open()).find((t) => t.type === TASK_TABLE) || null;
  }

  /** Warum ein Wert nicht gültig ist (null = gültig). rounds: null = unbegrenzt. */
  settingError(key, value) {
    const s = this.meta.settings;
    const int = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
    if (key === 'rounds') return value === null || int(value, 1, MAX_ROUNDS_PER_TASK) ? null : 'Bitte eine ganze Zahl von 1 bis 1 Mrd eingeben oder „Unbegrenzt“ wählen.';
    if (key === 'bet') {
      if (!int(value, 1, MAX_MONEY)) return 'Der Einsatz muss eine ganze Zahl ab 1 sein.';
      return value > s.capital ? 'Der Einsatz darf nicht höher sein als das Startkapital.' : null;
    }
    if (key === 'capital') return int(value, AUTO_MIN_BET, MAX_MONEY) ? null : `Das Startkapital muss eine ganze Zahl von ${AUTO_MIN_BET} bis 1 Bio sein.`;
    if (key === 'target') {
      if (!int(value, 1, 2 * MAX_MONEY)) return 'Das Zielkapital muss eine ganze Zahl sein.';
      return value <= s.capital ? 'Das Zielkapital muss höher sein als das Startkapital.' : null;
    }
    return null;
  }

  /** Einstellungen ändern (nur ohne offene Trainingseinheit; Tempo und Brain-Speicherung jederzeit). */
  async setSetting(key, value) {
    const s = this.meta.settings;
    const always = key === 'speed' || key === 'saveToBrain';
    if (!always && (await this.openTask())) return false;
    if (key === 'speed' && !this.speeds[value]) return false;
    if (key === 'mode' && !MODES[value]) return false;
    if (key === 'decks' && !DECK_OPTIONS.includes(value)) return false;
    if (this.settingError(key, value)) return false;
    if (key === 'preset' && !RULE_PRESETS.some((p) => p.id === value)) return false;
    s[key] = value;
    // Abhängige Werte gültig halten: Einsatz ≤ Startkapital < Zielkapital
    if (key === 'capital') {
      if (s.bet > value) s.bet = value;
      if (s.target <= value) s.target = value * 2;
    }
    await this._saveMeta();
    if (key === 'decks' || key === 'preset') await this.refreshLearnStatus();
    this._emit();
    this.agent.requestRefresh();
    return true;
  }

  /** Nächsten Wert einer Auswahl (Tippen auf eine Einstellung). */
  async cycle(key) {
    const lists = { rounds: ROUND_OPTIONS, capital: CAPITAL_OPTIONS, decks: DECK_OPTIONS, preset: RULE_PRESETS.map((p) => p.id), mode: Object.keys(MODES) };
    const list = lists[key];
    if (!list) return false;
    const i = list.indexOf(this.meta.settings[key]);
    return this.setSetting(key, list[(i + 1) % list.length]);
  }

  async start() {
    await this.load();
    const open = await this.openTask();
    if (open) {
      if (open.status === TASK_STATUS.PAUSED) return this.agent.tasks.resume(open.id);
      return false;
    }
    const s = this.meta.settings;
    const mode = s.mode;
    const input = { mode, rulesKey: this.rulesKey, decks: s.decks, preset: s.preset, rounds: mode === 'survival' ? null : s.rounds, capital: s.capital, bet: isAuto(mode) ? AUTO_MIN_BET : s.bet, goal: mode === 'mission' ? s.target : null, profileId: null };
    for (const k of ['rounds', 'capital', ...(mode === 'mission' ? ['target'] : []), ...(isAuto(mode) ? [] : ['bet'])]) { const e = this.settingError(k, s[k]); if (e) throw new Error(e); }
    if (mode === 'test' || mode === 'free' || isAuto(mode)) {
      const p = await this._profileFor(mode);
      if (mode === 'test' && !p) throw new Error('Für diese Tischregeln gibt es noch kein Strategieprofil zum Testen. Yumeko muss zuerst lernen und eine Strategie entwickeln.');
      input.profileId = p ? p.id : null;
    }
    if (this.agent.state.state === STATES.ERROR) await this.agent.clearError();
    await this.agent.tasks.create({ type: TASK_TABLE, title: `AI Table: ${MODES[mode].label}`, input });
    return true;
  }

  async pause() {
    const cur = this.agent.tasks && this.agent.tasks.current;
    if (!cur || cur.task.type !== TASK_TABLE) return false;
    return this.agent.tasks.pause(cur.task.id);
  }

  async resume() {
    const open = await this.openTask();
    if (!open || open.status !== TASK_STATUS.PAUSED) return false;
    return this.agent.tasks.resume(open.id);
  }

  async stop() {
    const open = await this.openTask();
    if (!open) return false;
    const ok = await this.agent.tasks.cancel(open.id);
    // Unbegrenzte Einheiten, Survival und Mission enden regulär auch mit Stop -> Ergebnis festhalten.
    const sess = this.meta.session;
    const inp = open.input || {};
    if (ok && sess && sess.taskId === open.id && !sess.endedAt && (isAuto(inp.mode) || inp.rounds === null)) {
      await this._record(sess, 'stopped', null, inp.mode !== 'test');
      await this._saveMeta();
      this._emit();
    }
    return ok;
  }

  /** Profil für Free Play (aktives, passendes Profil) bzw. Strategy Test (aktiv, sonst neueste Version). */
  async _profileFor(mode) {
    const st = this.agent.strategies;
    if (!st) return null;
    const rk = this.rulesKey;
    const active = await st.active();
    if (active && active.content.rulesKey === rk) return active;
    if (mode !== 'test') return null;
    const list = (await st.line(rk)).filter((p) => !p.content.disabled);
    return list.find((p) => p.verification === VERIFICATION.VERIFIED) || list[0] || null;
  }

  // ---------- Trainingseinheit ----------

  async run(task, api) {
    await this.load();
    const inp = task.input;
    const rules = tableRules({ decks: inp.decks, preset: inp.preset });
    const rk = rulesKey(rules);
    const le = this.agent.learningEngine;
    const training = inp.mode !== 'test';
    let profile = null;
    if (inp.profileId) {
      profile = await this.agent.strategies.get(inp.profileId);
      if (!profile) throw new Error('Das gewählte Strategieprofil ist nicht mehr vorhanden.');
    }
    const cp = task.checkpoint || {};
    const sess = cp.session || {
      id: `ts-${Date.now().toString(36)}`, mode: inp.mode, rulesKey: rk, rulesLabel: rules.label, profileId: profile ? profile.id : null, profileName: profile ? profile.content.name : null,
      taskId: task.id, startedAt: this.agent.now(), target: inp.rounds, capital: inp.capital, goal: inp.goal ?? null, high: inp.capital, low: inp.capital, betSum: 0, lastBet: null, stride: 1, credit: inp.capital, rounds: 0, checkRounds: 0,
      stats: { hands: 0, win: 0, loss: 0, bust: 0, push: 0, blackjack: 0, net: 0, good: 0, error: 0, explore: 0, unclear: 0 },
      bankroll: [inp.capital], seed: seedFrom(`${training ? 'train' : 'test'}|${rk}|${this.meta.seq}|${task.id}`), learnMs: 0
    };
    if (!cp.session) { this.meta.seq += 1; }
    sess.checkRounds = sess.checkRounds || 0;
    if (sess.stride == null) { // Einheit aus einer Version vor 0.17.0 fortsetzen
      const b = sess.bankroll;
      Object.assign(sess, { taskId: task.id, goal: null, stride: Math.max(1, Math.ceil(sess.rounds / Math.max(1, b.length - 1))), high: Math.max(...b, sess.credit), low: Math.min(...b, sess.credit), betSum: sess.rounds * inp.bet, lastBet: inp.bet });
    }
    const ctx = {
      inp, rules, rk, le, training, profile, sess,
      shoe: cp.shoe || null,
      rngState: cp.rngState != null ? cp.rngState : sess.seed,
      sinceAnalysis: cp.sinceAnalysis || 0,
      scenario: cp.scenario || null,
      adaptive: cp.adaptive || null
    };
    this.meta.session = sess;
    this.live = { running: true, step: 'Spielt' };
    this._emit();
    let last = this.clock();
    ctx.tick = () => { const t = this.clock(); const d = t - last; last = t; if (d > 0 && d < MAX_TICK_MS) { sess.learnMs += d; this.meta.totals.learnMs += d; } };
    let ended = null;
    let reason = 'limit';
    try {
      if (ADAPTIVE_MODES.includes(inp.mode)) return await this._runAdaptive(ctx, api);
      if (inp.mode === 'scenario' && !ctx.scenario) {
        ctx.scenario = await le.scenarioTargets(rk);
        if (ctx.scenario.kind === 'none') { ended = 'Keine Wissenslücken und keine unsicheren Situationen für diese Regeln – nichts zu trainieren.'; return this._end(sess, api, ended, training, 1, 'done'); }
      }
      // Phase 10: Random Learning startet einen kleinen Teil der Runden in Situationen, die sonst nie
      // die erste Entscheidung einer Hand sind (Hart 20/21, Soft 21) – sonst bleiben sie unerkundet.
      const starts = inp.mode === 'learning' ? afterHitStarts(rules) : null;
      for (;;) {
        if (api.signal.aborted) throw abortError();
        // Abbruchbedingungen vor jeder Serie (auch direkt nach dem Fortsetzen): Ziel, Guthaben, Rundenlimit
        const stop = isAuto(inp.mode) ? autoStop({ target: sess.goal }, sess.credit) : (sess.credit < inp.bet ? 'broke' : null);
        if (stop && isAuto(inp.mode)) { reason = stop; ended = `${END_REASONS[stop]}.`; break; }
        if (sess.rounds >= limitOf(sess)) { if (isAuto(inp.mode)) ended = `${END_REASONS.limit}.`; break; }
        if (stop) { reason = stop; ended = 'Sim-Geld aufgebraucht.'; break; }
        await this._batch(ctx, api, { scenarios: ctx.scenario ? ctx.scenario.cells : null, starts, startShare: START_SHARE });
        if (training && ctx.sinceAnalysis >= ANALYZE_EVERY) {
          // Stand vor der Auswertung sichern: Eine Pause während der Auswertung darf keine Runde doppelt zählen.
          await this._store(ctx, api);
          await this._analyze(rk, api);
          ctx.sinceAnalysis = 0;
          if (inp.mode === 'scenario') ctx.scenario = await le.scenarioTargets(rk);
          if (ctx.scenario && ctx.scenario.kind === 'none') { ended = 'Alle Wissenslücken geschlossen.'; reason = 'done'; break; }
        }
        await this._checkpoint(ctx, api);
      }
      return await this._end(sess, api, ended, training, ctx.sinceAnalysis, reason);
    } finally {
      ctx.tick();
      this.live = { running: false, step: null };
      await this._saveMeta();
      this._emit();
    }
  }

  /** Eine Serie Runden spielen (Worker), nachprüfen, lernen, zählen, speichern. */
  async _batch(ctx, api, { scenarios = null, starts = null, startShare = 0, maxRounds = Infinity } = {}) {
    const { inp, rules, rk, le, training, profile, sess } = ctx;
    const sp = this.speeds[this.meta.settings.speed] || this.speeds['5×'];
    const n = Math.max(1, Math.min(sp.batch, limitOf(sess) - sess.rounds, maxRounds));
    const st = await le.state(rk);
    const policySpec = profile
      ? { kind: 'table', decisions: profile.content.decisions, name: profile.content.name, cells: st.cells, beliefs: st.beliefs }
      : { kind: inp.mode === 'free' || isAuto(inp.mode) ? 'greedy' : 'learn', cells: st.cells, beliefs: st.beliefs };
    const betting = isAuto(inp.mode) ? {
      kind: inp.mode, min: AUTO_MIN_BET, target: sess.goal, roundsLeft: sess.target == null ? null : sess.target - sess.rounds,
      edge: knowledgeEdge({ rules, cells: st.cells, two: st.two, beliefs: st.beliefs, decisions: profile ? profile.content.decisions : null })
    } : null;
    const res = await this.agent.workers.run('table.run', {
      rules, shoe: ctx.shoe, rngState: ctx.rngState, policySpec, rounds: n, bet: inp.bet, betting, credit: sess.credit,
      scenarios: scenarios ? scenarios.map((c) => ({ state: c.split(':')[0], up: c.split(':')[1] })) : null,
      starts: starts && starts.length ? starts.map((c) => ({ state: c.split(':')[0], up: c.split(':')[1] })) : null, startShare,
      keepRounds: true
    });
    if (api.signal.aborted) throw abortError();
    ctx.shoe = res.shoe; ctx.rngState = res.rngState;
    // Jede Runde unabhängig nachrechnen (eigener Rechenweg)
    let failed = 0;
    for (const r of res.rounds) { const c = checkRound(r, rules); r.checked = c.ok; if (!c.ok) { failed += 1; r.checkErrors = c.errors; } }
    this.meta.totals.checked += res.rounds.length;
    this.meta.totals.checkFailed += failed;
    if (failed) await api.log.add(LOG_TYPES.ERROR, `AI Table: ${failed} Runde(n) bei der Nachprüfung fehlerhaft – nicht als Erfahrung übernommen.`, { failed });
    // Lernen (nur Training), Entscheidungsqualität bewerten
    let q = { counts: { good: 0, error: 0, explore: 0, unclear: 0 }, changes: 0 };
    if (training && !failed) q = await le.ingest(rk, res, { mode: inp.mode });
    else if (!training) {
      for (const r of res.rounds) for (const d of r.decisions) { d.q = d.source === 'profile' ? 'profile' : 'gap'; }
    }
    // Statistik und Sim-Geld
    sess.rounds += res.stats.rounds;
    sess.credit = res.credit;
    for (const k of ['hands', 'win', 'loss', 'bust', 'push', 'blackjack', 'net']) { sess.stats[k] += res.stats[k]; this.meta.totals[k] += res.stats[k]; }
    for (const k of ['good', 'error', 'explore', 'unclear']) sess.stats[k] += q.counts[k] || 0;
    this.meta.totals.rounds += res.stats.rounds;
    this.meta.totals.errors += q.counts.error || 0;
    this.meta.totals.explore += q.counts.explore || 0;
    this.meta.totals.good += q.counts.good || 0;
    const bm = this.meta.byMode[inp.mode] || (this.meta.byMode[inp.mode] = { rounds: 0, hands: 0, net: 0 });
    bm.rounds += res.stats.rounds; bm.hands += res.stats.hands; bm.net += res.stats.net;
    sess.betSum += res.stats.baseBets;
    res.rounds.forEach((r, i) => {
      if (r.credit > sess.high) sess.high = r.credit;
      if (r.credit < sess.low) sess.low = r.credit;
      if ((sess.rounds - res.rounds.length + i + 1) % sess.stride === 0) sess.bankroll.push(r.credit);
    });
    // Verlauf gleichmässig ausdünnen: jeder zweite Punkt, doppelter Abstand (Zeitachse bleibt korrekt)
    while (sess.bankroll.length > BANKROLL_POINTS) { sess.bankroll = sess.bankroll.filter((_, i) => i % 2 === 0); sess.stride *= 2; }
    const lastRound = res.rounds[res.rounds.length - 1];
    if (lastRound) sess.lastBet = lastRound.bet;
    if (lastRound) this.meta.last = { ...lastRound, no: sess.rounds, mode: inp.mode };
    this._log(res.rounds, sess.rounds - res.rounds.length);
    // Erfahrungen im Brain (nur nachgeprüfte Runden)
    if (this.meta.settings.saveToBrain && res.rounds.length) await this._saveExperiences(res.rounds, sess, rules, rk, inp.mode, sess.rounds - res.rounds.length, training);
    ctx.tick();
    ctx.sinceAnalysis += res.stats.rounds;
    return { res, q, failed, rounds: res.stats.rounds, skipped: res.skipped || 0 };
  }

  _store(ctx, api) {
    return api.checkpoint({ session: ctx.sess, shoe: ctx.shoe, rngState: ctx.rngState, sinceAnalysis: ctx.sinceAnalysis, scenario: ctx.scenario, adaptive: ctx.adaptive });
  }

  async _checkpoint(ctx, api) {
    const { sess } = ctx;
    await this._store(ctx, api);
    await api.progress(Math.min(100, Math.floor((sess.rounds / limitOf(sess)) * 100)));
    await this._saveMeta();
    this._emit();
    const sp = this.speeds[this.meta.settings.speed] || this.speeds['5×'];
    if (sp.delay) await wait(sp.delay, api.signal);
    else await wait(0, api.signal);
    ctx.tick();
  }

  /**
   * Phase 10: Adaptives Lernen (Auto, Targeted, Validation, Conflict, Error). Jeder Zyklus:
   * Wissensstand analysieren -> Modus/Aufgabe wählen -> in der Simulation bearbeiten -> unabhängig
   * prüfen -> im Brain speichern -> Fortschritt aktualisieren -> Stillstand prüfen -> nächste Aufgabe.
   * "Anzahl Runden" begrenzt alle Simulationsrunden der Einheit (Training + Prüfrunden).
   */
  async _runAdaptive(ctx, api) {
    const { inp, rk, le, sess, rules } = ctx;
    const ad = this.agent.adaptive;
    const fixed = inp.mode === 'auto' ? null : inp.mode;
    const ast = await ad.state(rk);
    let ended = null;
    if (!ctx.adaptive) await ad.beginSession(rk);
    ctx.adaptive = ctx.adaptive || { cycle: 0 };
    while (sess.rounds + sess.checkRounds < limitOf(sess)) {
      if (api.signal.aborted) throw abortError();
      // Ohne Sim-Geld kann nicht mehr gespielt werden – Prüfungen (ohne Einsatz) laufen weiter.
      const broke = sess.credit < inp.bet;
      if (broke && (fixed === 'targeted' || fixed === 'random')) { ended = 'Sim-Geld aufgebraucht.'; break; }
      if (broke) { ast.stalls.targeted = STALL_LIMIT; ast.stalls.random = STALL_LIMIT; }
      // 1.–4. Wissensstand analysieren
      this.live.step = 'Analysiert Lernstand';
      this._emit();
      const before = await ad.analyze(rk);
      // 5. Modus wählen
      let pick;
      if (fixed) {
        const list = { targeted: before.targets, conflict: before.conflicts, error: before.errors, validation: before.validation }[fixed];
        pick = list && list.length ? { mode: fixed, reason: LEARN_MODES[fixed].text } : { mode: null, reason: `${LEARN_MODES[fixed].label}: keine offene Aufgabe${before.complete ? ' – Lernauftrag erfüllt' : ''}.` };
        if (pick.mode && (ast.stalls[fixed] || 0) >= STALL_LIMIT * 2) pick = { mode: null, blocked: true, reason: `${LEARN_MODES[fixed].label} stagniert – Auto Learning wählt eine andere Methode.` };
      } else pick = ad.choose(before, ast);
      if (!pick.mode && broke) { ended = 'Sim-Geld aufgebraucht – keine Prüfaufgabe ohne Spielrunden offen.'; break; }
      if (!pick.mode) {
        ast.status = before.complete ? 'complete' : (pick.blocked ? 'blocked' : 'idle');
        ast.reason = pick.reason; ast.mode = null; ast.task = null;
        if (pick.blocked && !before.complete) {
          ast.stagnation = { type: 'no-insights', label: STAGNATION_TYPES['no-insights'], cause: pick.reason, mode: fixed || 'auto', at: this.agent.now(), action: 'Offene Probleme als Prüfbedarf gespeichert.' };
          ad._addReview(ast, { type: 'no-insights', text: `${pick.reason} Offen: ${before.detail.missing.length} fehlende Situationen, ${before.detail.unverified.length} ungeprüft, ${before.detail.conflicts.length} Widersprüche, ${before.detail.openErrors.length} ungelöste Fehler.` });
        }
        await ad.save(rk);
        ended = pick.reason;
        break;
      }
      const mode = pick.mode;
      const task = ad.taskFor(mode, before);
      ast.mode = mode; ast.task = task.title; ast.status = 'learning'; ast.reason = pick.reason;
      await ad.save(rk);
      await this.refreshLearnStatus();
      this._emit();
      // 6.–7. Aufgabe bearbeiten und unabhängig prüfen
      const info = { written: 0, beliefChanges: 0, techErrors: 0, explored: {} };
      if (mode === 'targeted' || mode === 'random') {
        const starts = mode === 'random' ? afterHitStarts(rules) : null;
        let played = 0;
        this.live.step = mode === 'targeted' ? 'Erkundet gezielt' : 'Spielt';
        while (played < CYCLE_ROUNDS && sess.rounds + sess.checkRounds < limitOf(sess)) {
          if (api.signal.aborted) throw abortError();
          if (sess.credit < inp.bet) break;
          const b = await this._batch(ctx, api, { scenarios: mode === 'targeted' ? task.cells : null, starts, startShare: START_SHARE, maxRounds: CYCLE_ROUNDS - played });
          played += b.rounds;
          info.beliefChanges += b.q.changes || 0;
          info.techErrors += b.failed;
          if (mode === 'targeted') for (const c of task.cells) { const x = b.res.cells[c]; if (x) info.explored[c] = (info.explored[c] || 0) + Object.values(x).reduce((s, a) => s + a[0], 0); }
          if (b.rounds === 0) break; // nichts spielbar (z. B. Startkarten nicht verfügbar)
          await this._checkpoint(ctx, api);
        }
        // 8. Erkenntnisse im Brain speichern
        await this._analyze(rk, api);
        ctx.sinceAnalysis = 0;
      } else {
        this.live.step = { validation: 'Überprüft Wissen', conflict: 'Untersucht Widersprüche', error: 'Analysiert Fehler' }[mode];
        this._emit();
        await api.setState(STATES.ANALYZING);
        await api.setState(STATES.REVIEWING);
        try {
          const r = await le.verifyCells(rk, task.cells, { signal: api.signal, onCell: async (cell, res) => {
            sess.checkRounds += res.rounds || 0;
            ast.checkRounds += res.rounds || 0;
            this.meta.totals.checkRounds = (this.meta.totals.checkRounds || 0) + (res.rounds || 0);
            await api.checkpoint({ session: sess, shoe: ctx.shoe, rngState: ctx.rngState, sinceAnalysis: ctx.sinceAnalysis, scenario: null, adaptive: ctx.adaptive });
            this._emit();
          } });
          info.checks = r;
          if (r.cells.length && mode !== 'validation') await le.analyze(rk, { signal: api.signal });
        } finally {
          if (!api.signal.aborted) { try { await api.setState(STATES.ANALYZING); await api.setState(STATES.PLAYING); } catch { /* egal */ } }
        }
        await api.log.add(LOG_TYPES.KNOWLEDGE, `${LEARN_MODES[mode].label} (${rules.label}): ${info.checks.verified} bestätigt, ${info.checks.conflict} Widersprüche, ${info.checks.unclear} noch nicht eindeutig.`, info.checks);
        if (!info.checks.cells.length) ast.stalls[mode] = STALL_LIMIT; // nichts prüfbar -> Methode wechseln
      }
      // 9.–10. Fortschritt aktualisieren, Stillstand erkennen, nächste Aufgabe
      const after = await ad.analyze(rk);
      await ad.finishCycle(rk, { mode, task, before, after, info });
      ctx.adaptive.cycle += 1;
      await this.refreshLearnStatus();
      await this._checkpoint(ctx, api);
      if (after.complete) { ended = 'Lernauftrag vollständig erfüllt.'; ast.status = 'complete'; ast.mode = null; ast.task = null; ast.reason = ended; await ad.save(rk); break; }
    }
    if (!ended) { ast.status = 'idle'; await ad.save(rk); }
    const spent = sess.rounds + sess.checkRounds >= limitOf(sess);
    return await this._end(sess, api, ended, true, 0, ended ? (/^Sim-Geld/.test(ended) ? 'broke' : 'done') : (spent ? 'limit' : 'done'));
  }

  async _analyze(rk, api) {
    try {
      await api.setState(STATES.ANALYZING);
      this.live.step = 'Analysiert Erfahrungen';
      this._emit();
      await this.agent.learningEngine.analyze(rk, { signal: api.signal });
      await api.setState(STATES.SAVING);
      await this.refreshLearnStatus();
    } finally {
      if (!api.signal.aborted) { try { await api.setState(STATES.PLAYING); } catch { /* egal */ } }
      this.live.step = 'Spielt';
    }
  }

  async _end(sess, api, ended, training, sinceAnalysis = 1, reason = 'limit') {
    const rk = sess.rulesKey;
    if (training && sinceAnalysis > 0) await this._analyze(rk, api);
    await this._record(sess, reason, ended, training);
    await this.refreshLearnStatus();
    // Selbstständig weiter: neue Einschätzungen unabhängig prüfen lassen, danach ggf. Strategie entwickeln.
    if (training && this.agent.learningEngine) { try { await this.agent.learningEngine.requestVerify(rk); } catch (err) { console.warn(err); } }
    if (training && this.agent.strategyEngine) { try { await this.agent.strategyEngine.maybeDevelop(rk); } catch (err) { console.warn(err); } }
    return { rounds: sess.rounds, credit: sess.credit, note: sess.note };
  }

  /** Ergebnis einer Einheit festhalten (regulär beendet oder mit Stop). */
  async _record(sess, reason, ended, training) {
    const rk = sess.rulesKey;
    sess.endedAt = this.agent.now();
    sess.endReason = reason;
    sess.note = ended || (reason === 'stopped' ? 'Manuell beendet.' : 'Trainingseinheit abgeschlossen.');
    this.meta.totals.sessions += 1;
    // Zusammenfassung der Trainingseinheit als Erfahrung (bleibt dauerhaft erhalten)
    const auto = isAuto(sess.mode);
    const rep = sessionReport(sess);
    if (this.meta.settings.saveToBrain && sess.rounds > 0 && !(await this.agent.memory.get('experience', sess.id))) {
      const s = sess.stats;
      const winrate = s.hands ? Math.round((s.win / s.hands) * 1000) / 10 : 0;
      await this.agent.memory.add('experience', {
        id: sess.id,
        content: {
          kind: 'session', purpose: sess.mode, mode: MODES[sess.mode].label, rulesKey: rk, rulesLabel: sess.rulesLabel, decks: Number(rk[0]), profileId: sess.profileId,
          title: `Trainingseinheit ${MODES[sess.mode].label} · ${sess.rulesLabel}`,
          text: `${sess.rounds} Runden, ${s.hands} Hände: ${s.win} Wins, ${s.loss} Lose, ${s.bust} Bust, ${s.push} Gleichstand (Gewinnrate ${String(winrate).replace('.', ',')} %). Sim-Geld ${sess.capital} → ${Math.round(sess.credit)}. ${sess.mode === 'test' ? 'Testdaten – nicht ins Lernen übernommen.' : `Entscheidungen: ${s.good} gut, ${s.error} nachweislich schlechter, ${s.explore} bewusste Erkundung.`} ${sess.note}${auto ? ` ${autoText(rep)} Einzelnes, zufälliges Spielergebnis – kein Nachweis einer zuverlässigen Strategie.` : ''}`,
          nature: 'random-outcome', endReason: reason, outcome: rep.outcome, goal: sess.goal, limit: sess.target, high: sess.high, low: sess.low, avgBet: rep.avgBet, goalProgress: rep.goalProgress, bankroll: auto ? rep.series : undefined,
          stats: s, rounds: sess.rounds, capital: sess.capital, credit: sess.credit, startedAt: sess.startedAt, endedAt: sess.endedAt, learnMs: Math.round(sess.learnMs), training
        },
        origin: { ...ORIGIN },
        // Survival/Mission: Die Abrechnung ist nachgerechnet, die Aussagekraft einer einzelnen Simulation aber nicht belegt.
        verification: auto || this.meta.totals.checkFailed ? VERIFICATION.UNVERIFIED : VERIFICATION.VERIFIED
      }).catch((err) => console.warn('[yumeko] Sitzung nicht gespeichert', err));
      if (auto) await this._modeInsight(sess, rep).catch((err) => console.warn('[yumeko] Modus-Auswertung nicht gespeichert', err));
    }
    // Teststatistik am Profil (getrennt vom Training)
    if (!training && sess.profileId && this.agent.strategyEngine) await this.agent.strategyEngine.recordTableTest(sess.profileId, sess);
    await this.agent.log.add(LOG_TYPES.TASK, `AI Table (${MODES[sess.mode].label}, ${sess.rulesLabel}): ${sess.rounds} Runden, Sim-Geld ${sess.capital} → ${Math.round(sess.credit)}. ${sess.note}`);
  }

  /**
   * Phase 11: Ergebnisse gleicher Survival-/Mission-Simulationen gemeinsam auswerten. Zufall und
   * Erkenntnis bleiben getrennt: unter MIN_RUNS Simulationen gilt nichts als Beobachtung, darüber
   * wird die Quote mit 95-%-Bereich genannt. Der Eintrag wird nie automatisch "Verified" und
   * fliesst nicht in die Strategieentwicklung ein.
   */
  async _modeInsight(sess, rep) {
    const memory = this.agent.memory;
    const rk = sess.rulesKey;
    const id = `tl-mode-${sess.mode}-${rk}`;
    const old = await memory.get('insight', id);
    const key = [sess.capital, sess.goal ?? '-', sess.target ?? '-'].join('|');
    const groups = { ...((old && old.content.groups) || {}) };
    const g = { capital: sess.capital, goal: sess.goal, limit: sess.target, runs: 0, success: 0, aborted: 0, rounds: 0, reasons: {}, ...(groups[key] || {}) };
    g.reasons = { ...g.reasons, [sess.endReason]: (g.reasons[sess.endReason] || 0) + 1 };
    if (sess.endReason === 'stopped') g.aborted += 1;
    else { g.runs += 1; g.rounds += sess.rounds; if (rep.outcome === 'success') g.success += 1; }
    delete groups[key];
    groups[key] = g; // zuletzt benutzte Einstellung am Ende
    for (const k of Object.keys(groups).slice(0, -20)) delete groups[k];
    const enough = g.runs >= MIN_RUNS;
    const f = (x) => x.toLocaleString('de-CH');
    const ci = sess.mode === 'mission' && enough ? wilson(g.success, g.runs).map((x) => Math.round(x * 100)) : null;
    const facts = sess.mode === 'mission'
      ? `Ziel ${f(g.goal)} ab ${f(g.capital)} Sim-Geld${g.limit == null ? '' : ` in höchstens ${f(g.limit)} Runden`}: ${g.success} von ${g.runs} Missionen erfolgreich.`
      : `Start mit ${f(g.capital)} Sim-Geld: ${g.runs} vollständige Simulationen${g.runs ? `, im Mittel ${f(Math.round(g.rounds / g.runs))} Runden` : ''}.`;
    const content = {
      kind: 'mode-result', table: true, rulesKey: rk, rulesLabel: sess.rulesLabel, purpose: sess.mode, mode: MODES[sess.mode].label,
      title: `${MODES[sess.mode].label} · Ergebnisse · ${sess.rulesLabel}`,
      text: `${facts}${g.aborted ? ` ${g.aborted} manuell beendet (nicht gezählt).` : ''} ${enough ? `Statistische Beobachtung${ci ? ` (Erfolgsquote mit 95 % Sicherheit zwischen ${ci[0]} und ${ci[1]} %)` : ''} – kein Nachweis einer zuverlässigen Strategie.` : `Zufallsergebnisse – für eine Beobachtung braucht es mindestens ${MIN_RUNS} gleiche Simulationen.`}`,
      nature: enough ? 'observation' : 'random-outcome', groups
    };
    if (old) await memory.update('insight', id, { content, verification: enough ? VERIFICATION.UNVERIFIED : VERIFICATION.NEW, history: false });
    else await memory.add('insight', { id, content, origin: { ...ORIGIN }, verification: VERIFICATION.NEW });
  }

  _log(rounds, base) {
    const out = [];
    rounds.forEach((r, i) => {
      for (const d of r.decisions) {
        const ok = d.q === 'good' || d.q === 'profile' || d.q === 'explore' || d.q === 'unclear';
        const tag = d.q === 'error' ? 'nachweislich schlechter' : d.q === 'explore' ? 'Erkundung' : d.q === 'unclear' ? 'noch unklar' : d.q === 'gap' ? 'Strategielücke' : '';
        out.push({ ok: d.q !== 'error' && d.q !== 'gap', q: d.q || null, text: `${cellLabel(d.cell)}: ${ACTION_DE[d.action]}${tag ? ` (${tag})` : ''}`, hand: `#${base + i + 1}`, checked: r.checked !== false });
        void ok;
      }
    });
    this.meta.log = [...out.reverse(), ...this.meta.log].slice(0, LOG_SIZE);
  }

  async _saveExperiences(rounds, sess, rules, rk, mode, base, training) {
    const memory = this.agent.memory;
    const items = [];
    rounds.forEach((r, i) => {
      if (r.checked === false) return;
      this.meta.expSeq += 1;
      const first = r.decisions[0];
      const outcome = r.hands.map((h) => h.outcome).join('/');
      items.push({
        id: `tx-${String(this.meta.expSeq).padStart(10, '0')}`,
        content: {
          kind: 'hand', purpose: mode, mode: MODES[mode].label, nature: 'random-outcome', training, session: sess.id, no: base + i + 1, rulesKey: rk, rulesLabel: rules.label, decks: rules.decks,
          title: `${isAuto(mode) ? `${MODES[mode].label} · ` : ''}Runde ${base + i + 1}: ${r.hands.map((h) => h.cards.join(' ')).join(' | ')} gegen ${r.upCard}`,
          text: `${first ? `${cellLabel(first.cell)} → ${ACTION_DE[first.action]}` : 'Keine Entscheidung (Blackjack)'} · Ergebnis ${outcome} · ${r.net >= 0 ? '+' : ''}${r.net} Sim-Geld`,
          situation: first ? first.cell : null,
          info: { player: r.hands[0] ? r.hands[0].cards.slice(0, 2) : [], up: r.upCard },
          decisions: r.decisions.map(({ cell, action, legal, explore, source, q, ret, two }) => ({ cell, action, legal, explore, source, q: q || null, ret, two })),
          dealer: r.dealer, dealerTotal: r.dealerTotal, hands: r.hands, bet: r.bet, wagered: r.wagered, ...(r.stakeReason ? { betReason: r.stakeReason } : {}), net: r.net, credit: Math.round(r.credit * 100) / 100,
          // Bust zählt als eigene Kategorie, nicht zusätzlich als Lose (keine Doppelzählung).
          outcome: r.hands.length === 1 ? r.hands[0].outcome : null,
          analysis: { status: training ? 'analysiert' : 'Testdaten', checked: r.checked !== false }
        },
        origin: { ...ORIGIN },
        verification: r.checked ? VERIFICATION.VERIFIED : VERIFICATION.UNVERIFIED
      });
    });
    if (!items.length) return;
    await memory.addMany('experience', items);
    if (this.meta.expSeq % 200 < items.length || items.length >= 200) await this._pruneExperiences();
  }

  /** Nur die letzten EXPERIENCE_LIMIT Einzelrunden behalten (alle Ergebnisse stecken in der Lernstatistik). */
  async _pruneExperiences() {
    const be = this.agent.backend;
    if (!be.keys) return;
    const ids = (await be.keys('experiences')).filter((id) => String(id).startsWith('tx-')).sort();
    if (ids.length <= EXPERIENCE_LIMIT) return;
    await be.deleteMany('experiences', ids.slice(0, ids.length - EXPERIENCE_LIMIT));
  }

  // ---------- Anzeige ----------

  status() {
    const s = this.meta.settings;
    const rules = this.rules;
    return {
      loaded: this.loaded,
      settings: { ...s },
      rules, rulesKey: rulesKey(rules),
      totals: { ...this.meta.totals },
      session: this.meta.session,
      last: this.meta.last,
      log: this.meta.log,
      task: this.task,
      live: { ...this.live },
      learn: this.learnStatus
    };
  }
}

/** Situationen, die nur nach dem Ziehen entstehen (Exploring Starts für Random Learning). */
const startCache = new Map();
function afterHitStarts(rules) {
  const k = rules.decks;
  if (!startCache.has(k)) startCache.set(k, reachabilityAll(rules).afterHit);
  return startCache.get(k);
}

function autoText(rep) {
  const f = (x) => (x == null ? '—' : x.toLocaleString('de-CH'));
  const goal = rep.goal != null ? ` Ziel ${f(rep.goal)}: ${{ success: 'erreicht', failed: 'nicht erreicht', aborted: 'abgebrochen' }[rep.outcome]} (Zielfortschritt ${rep.goalProgress} %).` : '';
  return `Höchster Stand ${f(rep.high)}, niedrigster Stand ${f(rep.low)}, durchschnittlicher Einsatz ${f(rep.avgBet)}.${goal}`;
}

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(abortError()); return; }
    const t = setTimeout(() => { signal.removeEventListener('abort', on); resolve(); }, ms);
    const on = () => { clearTimeout(t); reject(abortError()); };
    signal.addEventListener('abort', on, { once: true });
  });
}

/** AI Table am gemeinsamen Agent anmelden (einmal pro App). */
export function installAiTable(agent) {
  if (agent.aiTable) return agent.aiTable;
  const t = new AiTable(agent);
  agent.aiTable = t;
  for (const m of t.modules()) agent.learning.register(m);
  t.on('change', () => agent.requestRefresh());
  t.load().catch((err) => console.warn('[yumeko] AI Table nicht geladen', err));
  // Phase 10: Learning Monitor aktuell halten, auch wenn eine separate Prüfaufgabe (Brain) Wissen ändert.
  if (agent.learningEngine && agent.learningEngine.on) {
    let timer = null;
    agent.learningEngine.on('change', () => {
      if (timer || t.live.running) return;
      timer = setTimeout(() => {
        timer = null;
        const key = (x) => (x ? JSON.stringify([x.progress, x.verified, x.conflicts, x.coverage && x.coverage.done, x.errorsOpen, x.monitor]) : '');
        const before = key(t.learnStatus);
        t.refreshLearnStatus().then(() => { if (key(t.learnStatus) !== before) t._emit(); }).catch(() => {});
      }, 400);
    });
  }
  return t;
}
