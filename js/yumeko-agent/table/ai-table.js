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

export const TASK_TABLE = 'table.training';
export const META_ID = 'table';
export const MODES = Object.freeze({
  learning: { label: 'Learning', text: 'Yumeko lernt und erkundet unbekannte Situationen.' },
  free: { label: 'Free Play', text: 'Yumeko spielt mit ihrem Wissen bzw. dem aktivierten Strategieprofil.' },
  scenario: { label: 'Scenario', text: 'Gezieltes Training von Wissenslücken und unsicheren Situationen.' },
  test: { label: 'Strategy Test', text: 'Unabhängiger Test eines Strategieprofils (fliesst nicht ins Lernen ein).' }
});
export const SPEEDS = Object.freeze({ '1×': { batch: 1, delay: 1100 }, '5×': { batch: 1, delay: 220 }, '20×': { batch: 4, delay: 160 }, Max: { batch: 500, delay: 0 } });
export const ROUND_OPTIONS = Object.freeze([100, 500, 1000, 5000, 10000, 50000, 100000, 250000, 500000, 1000000]);
export const CAPITAL_OPTIONS = Object.freeze([1000, 5000, 10000, 100000, 1000000]);
export const DECK_OPTIONS = Object.freeze([1, 2, 3, 4, 5, 6, 7, 8]);
export const BET = 10;                    // Grundeinsatz in Sim-Geld
export const EXPERIENCE_LIMIT = 2000;     // so viele einzelne Runden bleiben als Erfahrung gespeichert
export const ANALYZE_EVERY = 2000;        // Runden zwischen zwei Auswertungen (Learning Engine)
export const MAX_ROUNDS_PER_TASK = 1000000;
const MAX_TICK_MS = 5000;
const LOG_SIZE = 12;
const BANKROLL_POINTS = 240;

export const ORIGIN = Object.freeze({ type: 'table', ref: 'yumeko-ai-table', note: 'AI Table' });

const defaultMeta = () => ({
  id: META_ID,
  settings: { rounds: 1000, decks: 6, capital: 100000, preset: RULE_PRESETS[0].id, mode: 'learning', speed: '5×', saveToBrain: true },
  totals: { rounds: 0, hands: 0, win: 0, loss: 0, bust: 0, push: 0, blackjack: 0, net: 0, learnMs: 0, sessions: 0, errors: 0, explore: 0, good: 0, checked: 0, checkFailed: 0 },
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
    try { this.learnStatus = await le.status(this.rulesKey); } catch (err) { console.warn('[yumeko] Lernstand', err); }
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

  /** Einstellungen ändern (nur ohne offene Trainingseinheit; Tempo und Brain-Speicherung jederzeit). */
  async setSetting(key, value) {
    const s = this.meta.settings;
    const always = key === 'speed' || key === 'saveToBrain';
    if (!always && (await this.openTask())) return false;
    if (key === 'speed' && !this.speeds[value]) return false;
    if (key === 'mode' && !MODES[value]) return false;
    if (key === 'decks' && !DECK_OPTIONS.includes(value)) return false;
    if (key === 'rounds' && !ROUND_OPTIONS.includes(value)) return false;
    if (key === 'capital' && !CAPITAL_OPTIONS.includes(value)) return false;
    if (key === 'preset' && !RULE_PRESETS.some((p) => p.id === value)) return false;
    s[key] = value;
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
    const input = { mode, rulesKey: this.rulesKey, decks: s.decks, preset: s.preset, rounds: Math.min(s.rounds, MAX_ROUNDS_PER_TASK), capital: s.capital, bet: BET, profileId: null };
    if (mode === 'test' || mode === 'free') {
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
    return this.agent.tasks.cancel(open.id);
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
      startedAt: this.agent.now(), target: inp.rounds, capital: inp.capital, credit: inp.capital, rounds: 0,
      stats: { hands: 0, win: 0, loss: 0, bust: 0, push: 0, blackjack: 0, net: 0, good: 0, error: 0, explore: 0, unclear: 0 },
      bankroll: [inp.capital], seed: seedFrom(`${training ? 'train' : 'test'}|${rk}|${this.meta.seq}|${task.id}`), learnMs: 0
    };
    if (!cp.session) { this.meta.seq += 1; }
    let shoe = cp.shoe || null;
    let rngState = cp.rngState != null ? cp.rngState : sess.seed;
    let sinceAnalysis = cp.sinceAnalysis || 0;
    let scenario = cp.scenario || null;
    this.meta.session = sess;
    this.live = { running: true, step: 'Spielt' };
    this._emit();
    let last = this.clock();
    const tick = () => { const t = this.clock(); const d = t - last; last = t; if (d > 0 && d < MAX_TICK_MS) { sess.learnMs += d; this.meta.totals.learnMs += d; } };
    let ended = null;
    try {
      if (inp.mode === 'scenario' && !scenario) {
        scenario = await le.scenarioTargets(rk);
        if (scenario.kind === 'none') { ended = 'Keine Wissenslücken und keine unsicheren Situationen für diese Regeln – nichts zu trainieren.'; return this._end(sess, api, ended, training); }
      }
      while (sess.rounds < sess.target) {
        if (api.signal.aborted) throw abortError();
        if (sess.credit < BET) { ended = 'Sim-Geld aufgebraucht.'; break; }
        const sp = this.speeds[this.meta.settings.speed] || this.speeds['5×'];
        const n = Math.min(sp.batch, sess.target - sess.rounds);
        const st = await le.state(rk);
        const policySpec = profile
          ? { kind: 'table', decisions: profile.content.decisions, name: profile.content.name, cells: st.cells, beliefs: st.beliefs }
          : { kind: inp.mode === 'free' ? 'greedy' : 'learn', cells: st.cells, beliefs: st.beliefs };
        const res = await this.agent.workers.run('table.run', {
          rules, shoe, rngState, policySpec, rounds: n, bet: BET, credit: sess.credit,
          scenarios: scenario ? scenario.cells.map((c) => ({ state: c.split(':')[0], up: c.split(':')[1] })) : null,
          keepRounds: true
        });
        if (api.signal.aborted) throw abortError();
        shoe = res.shoe; rngState = res.rngState;
        // Jede Runde unabhängig nachrechnen (eigener Rechenweg)
        let failed = 0;
        for (const r of res.rounds) { const c = checkRound(r, rules); r.checked = c.ok; if (!c.ok) { failed += 1; r.checkErrors = c.errors; } }
        this.meta.totals.checked += res.rounds.length;
        this.meta.totals.checkFailed += failed;
        if (failed) await api.log.add(LOG_TYPES.ERROR, `AI Table: ${failed} Runde(n) bei der Nachprüfung fehlerhaft – nicht als Erfahrung übernommen.`, { failed });
        // Lernen (nur Training), Entscheidungsqualität bewerten
        let q = { counts: { good: 0, error: 0, explore: 0, unclear: 0 } };
        if (training && !failed) q = await le.ingest(rk, res);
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
        for (const r of res.rounds) sess.bankroll.push(r.credit);
        if (sess.bankroll.length > BANKROLL_POINTS) sess.bankroll = thin(sess.bankroll, BANKROLL_POINTS);
        const lastRound = res.rounds[res.rounds.length - 1];
        if (lastRound) this.meta.last = { ...lastRound, no: sess.rounds, mode: inp.mode };
        this._log(res.rounds, sess.rounds - res.rounds.length);
        // Erfahrungen im Brain (nur nachgeprüfte Runden)
        if (this.meta.settings.saveToBrain && res.rounds.length) await this._saveExperiences(res.rounds, sess, rules, rk, inp.mode, sess.rounds - res.rounds.length, training);
        tick();
        sinceAnalysis += res.stats.rounds;
        if (training && sinceAnalysis >= ANALYZE_EVERY) {
          await this._analyze(rk, api);
          sinceAnalysis = 0;
          if (inp.mode === 'scenario') scenario = await le.scenarioTargets(rk);
          if (scenario && scenario.kind === 'none') { ended = 'Alle Wissenslücken geschlossen.'; break; }
        }
        await api.checkpoint({ session: sess, shoe, rngState, sinceAnalysis, scenario });
        await api.progress(Math.floor((sess.rounds / sess.target) * 100));
        await this._saveMeta();
        this._emit();
        if (sp.delay) await wait(sp.delay, api.signal);
        else await wait(0, api.signal);
        tick();
      }
      return await this._end(sess, api, ended, training, sinceAnalysis);
    } finally {
      tick();
      this.live = { running: false, step: null };
      await this._saveMeta();
      this._emit();
    }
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

  async _end(sess, api, ended, training, sinceAnalysis = 1) {
    const rk = sess.rulesKey;
    if (training && sinceAnalysis > 0) await this._analyze(rk, api);
    sess.endedAt = this.agent.now();
    sess.note = ended || 'Trainingseinheit abgeschlossen.';
    this.meta.totals.sessions += 1;
    // Zusammenfassung der Trainingseinheit als Erfahrung (bleibt dauerhaft erhalten)
    if (this.meta.settings.saveToBrain && sess.rounds > 0) {
      const s = sess.stats;
      const winrate = s.hands ? Math.round((s.win / s.hands) * 1000) / 10 : 0;
      await this.agent.memory.add('experience', {
        id: sess.id,
        content: {
          kind: 'session', purpose: sess.mode, mode: MODES[sess.mode].label, rulesKey: rk, rulesLabel: sess.rulesLabel, decks: Number(rk[0]), profileId: sess.profileId,
          title: `Trainingseinheit ${MODES[sess.mode].label} · ${sess.rulesLabel}`,
          text: `${sess.rounds} Runden, ${s.hands} Hände: ${s.win} Wins, ${s.loss} Lose, ${s.bust} Bust, ${s.push} Gleichstand (Gewinnrate ${String(winrate).replace('.', ',')} %). Sim-Geld ${sess.capital} → ${Math.round(sess.credit)}. ${sess.mode === 'test' ? 'Testdaten – nicht ins Lernen übernommen.' : `Entscheidungen: ${s.good} gut, ${s.error} nachweislich schlechter, ${s.explore} bewusste Erkundung.`} ${sess.note}`,
          stats: s, rounds: sess.rounds, capital: sess.capital, credit: sess.credit, startedAt: sess.startedAt, endedAt: sess.endedAt, learnMs: Math.round(sess.learnMs), training
        },
        origin: { ...ORIGIN },
        verification: this.meta.totals.checkFailed ? VERIFICATION.UNVERIFIED : VERIFICATION.VERIFIED
      }).catch((err) => console.warn('[yumeko] Sitzung nicht gespeichert', err));
    }
    // Teststatistik am Profil (getrennt vom Training)
    if (!training && sess.profileId && this.agent.strategyEngine) await this.agent.strategyEngine.recordTableTest(sess.profileId, sess);
    await api.log.add(LOG_TYPES.TASK, `AI Table (${MODES[sess.mode].label}, ${sess.rulesLabel}): ${sess.rounds} Runden, Sim-Geld ${sess.capital} → ${Math.round(sess.credit)}. ${sess.note}`);
    await this.refreshLearnStatus();
    // Selbstständig weiter: neue Einschätzungen unabhängig prüfen lassen, danach ggf. Strategie entwickeln.
    if (training && this.agent.learningEngine) { try { await this.agent.learningEngine.requestVerify(rk); } catch (err) { console.warn(err); } }
    if (training && this.agent.strategyEngine) { try { await this.agent.strategyEngine.maybeDevelop(rk); } catch (err) { console.warn(err); } }
    return { rounds: sess.rounds, credit: sess.credit, note: sess.note };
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
          kind: 'hand', purpose: mode, training, session: sess.id, no: base + i + 1, rulesKey: rk, rulesLabel: rules.label, decks: rules.decks,
          title: `Runde ${base + i + 1}: ${r.hands.map((h) => h.cards.join(' ')).join(' | ')} gegen ${r.upCard}`,
          text: `${first ? `${cellLabel(first.cell)} → ${ACTION_DE[first.action]}` : 'Keine Entscheidung (Blackjack)'} · Ergebnis ${outcome} · ${r.net >= 0 ? '+' : ''}${r.net} Sim-Geld`,
          situation: first ? first.cell : null,
          info: { player: r.hands[0] ? r.hands[0].cards.slice(0, 2) : [], up: r.upCard },
          decisions: r.decisions.map(({ cell, action, legal, explore, source, q, ret, two }) => ({ cell, action, legal, explore, source, q: q || null, ret, two })),
          dealer: r.dealer, dealerTotal: r.dealerTotal, hands: r.hands, net: r.net, credit: Math.round(r.credit * 100) / 100,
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

function thin(arr, max) {
  const step = arr.length / max;
  const out = [];
  for (let i = 0; i < max - 1; i++) out.push(arr[Math.floor(i * step)]);
  out.push(arr[arr.length - 1]);
  return out;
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
  return t;
}
