// Yumeko › Learning Engine (Phase 6): Lernen aus tatsächlichen Simulationserfahrungen.
//
// Lernverfahren (geprüft und gewählt): Monte-Carlo-Control mit "Exploring Starts" – ein
// klassisches Reinforcement-Learning-Verfahren, das ohne Modell und ohne vorgegebene Strategie
// aus gespielten Händen lernt und im Browser sehr schnell rechnet (keine Bibliothek, kein Server).
// Tiefe neuronale Netze wären für 370 Spielsituationen unnötig, schwer nachvollziehbar und auf
// dem iPad langsam – darum bewusst nicht verwendet.
//
// Ablauf:
//   1. ingest():   Ergebnisse jeder gespielten Entscheidung je Situation und Aktion sammeln
//                  (nur Trainingsdaten – Strategie-Tests bleiben getrennt).
//   2. Überzeugungen mit Hysterese: Eine Einschätzung ändert sich nur bei statistisch
//      gesichertem Vorsprung (z ≥ 2, je Aktion ≥ 60 Fälle) – nie durch ein einzelnes Ergebnis.
//   3. Entscheidungsqualität: unabhängig vom Ausgang der Hand (Gewinn ≠ richtig, Verlust ≠ falsch).
//   4. analyze():  Erkenntnisse je Situation im Brain speichern (New/Unverified), Wissenslücken
//                  erkennen, Stehen-Werte mit Yumekos Kartenwissen (Phase 2) mathematisch abgleichen.
//   5. Aufgabe "lernen.pruefen": jede Einschätzung in einer UNABHÄNGIGEN Simulation (eigene
//      Startwerte, getrennt vom Training) überprüfen -> Verified / Conflict; Widersprüche werden
//      als Korrektur dokumentiert. Danach Abgleich mit Strategie-Aussagen aus Study.
import { Emitter } from '../../core/events.js';
import { VERIFICATION } from '../memory.js';
import { STATES } from '../state-manager.js';
import { LOG_TYPES } from '../activity-log.js';
import { REQUIRED_CELLS, ALL_CELLS, cellLabel, stateLabel, ACTION_DE, N, mean, rulesFromKey, seedFrom, twoCardPossible, compositionsFor, compositions3For } from '../table/blackjack-sim.js';
import { mergeCells, updateBeliefs, decisionQuality, coverage, gaps, explored, rank, compare, actionInfo, mathCheck, cellTotal, Z_SIGNIFICANT, EQUIV_MARGIN, MIN_SWITCH, actionSets, beliefSource } from './action-stats.js';
import { reachabilityAll } from '../table/reachability.js';
import { computeProgress, errorStatus } from './progress.js';
import { studyClaimCells, claimAgrees } from '../brain/knowledge-analyzer.js';
import { recordId as kartenRecordId } from '../karten/curriculum.js';

export const TASK_VERIFY = 'lernen.pruefen';
export const LEARNING_VERSION = '1.1.0'; // 1.1.0 = Phase 10 (getrennte Zwei-/Drei-Karten-Daten, kumulierte Prüfung, neue Fortschrittsberechnung)
export const ORIGIN = Object.freeze({ type: 'table', ref: 'yumeko-learning-engine', note: 'Learning Engine (AI Table)' });
export const VERIFY_ROUNDS = 4000;        // Prüfrunden je Aktion beim ersten Prüfdurchgang
export const VERIFY_MAX_ROUNDS = 16000;
export const VERIFY_CAP = 64000;          // Phase 10: Prüfdaten je Aktion werden gesammelt, bis höchstens so viele vorliegen
export const VERIFY_LIMIT = 40;           // Situationen je Prüfaufgabe (danach neue Aufgabe)

const fmt = (x) => (x == null ? '—' : `${x >= 0 ? '+' : ''}${x.toFixed(3).replace('.', ',')}`);
const sitId = (rk, cell) => `tl-${rk}-${cell}`;
// Phase 10: two/multi = Erträge getrennt nach Zwei-Karten-Händen und Händen ab drei Karten,
// vchk = gesammelte Daten der unabhängigen Prüfungen je Situation, errorAt = letzter Fehler je Situation.
const emptyState = (rk) => ({ id: `q:${rk}`, kind: 'q', rulesKey: rk, cells: {}, two: {}, multi: {}, beliefs: {}, rounds: 0, decisions: 0, explore: 0, errors: 0, good: 0, unclear: 0, errorCells: {}, errorAt: {}, records: {}, checks: {}, vchk: {}, version: LEARNING_VERSION, updatedAt: null });

function abortError() { const e = new Error('Abgebrochen'); e.name = 'AbortError'; return e; }

export class LearningEngine extends Emitter {
  constructor(agent) {
    super();
    this.agent = agent;
    this.states = new Map();   // rulesKey -> Lernstand
    this.live = { running: false, step: null, cell: null };
    this.loaded = false;
  }

  modules() {
    return [{
      id: 'lernen-pruefen', area: 'brain', version: LEARNING_VERSION, title: 'Erfahrungswissen unabhängig überprüfen',
      taskTypes: [TASK_VERIFY], workState: STATES.REVIEWING, worker: true,
      run: (task, api) => this.runVerify(task, api)
    }];
  }

  get memory() { return this.agent.memory; }

  /** Lernstand einer Regelkombination (aus dem Speicher "stats"). */
  async state(rk) {
    if (this.states.has(rk)) return this.states.get(rk);
    let s = null;
    try { s = await this.agent.backend.get('stats', `q:${rk}`); } catch { s = null; }
    const stored = s;
    s = { ...emptyState(rk), ...(s || {}) };
    // Phase 10: Sicherung des bisherigen Lernstands, bevor das neue Datenformat zum ersten Mal
    // geschrieben wird (einmalig, nichts wird gelöscht oder zurückgesetzt).
    if (stored && stored.version !== LEARNING_VERSION && !this.memory.readOnly) {
      try {
        await this.agent.backend.put('stats', { ...JSON.parse(JSON.stringify(stored)), id: `q-backup-${stored.version || '1.0.0'}:${rk}`, kind: 'q-backup', backupAt: this.agent.now(), note: `Sicherung vor Umstellung auf Learning Engine ${LEARNING_VERSION}` });
        s.migratedFrom = stored.version || '1.0.0';
        s.migratedAt = this.agent.now();
      } catch (err) { console.warn('[yumeko] Sicherung des Lernstands fehlgeschlagen', err); this.storageErrors = (this.storageErrors || 0) + 1; }
      s.version = LEARNING_VERSION;
    }
    this.states.set(rk, s);
    return s;
  }

  /** Bekannte Regelkombinationen mit Lerndaten. */
  async rulesKeys() {
    try { return (await this.agent.backend.all('stats')).filter((x) => x.kind === 'q').map((x) => x.rulesKey); } catch { return []; }
  }

  async save(rk) {
    if (this.memory.readOnly) return;
    const s = await this.state(rk);
    s.updatedAt = this.agent.now();
    try { await this.agent.backend.put('stats', s); } catch (err) {
      this.storageErrors = (this.storageErrors || 0) + 1;
      this.lastStorageError = { at: this.agent.now(), message: err && err.message ? err.message : String(err) };
      throw err;
    }
  }

  // ---------- 1.–3. Erfahrungen aufnehmen ----------

  /**
   * Ergebnisse einer gespielten Serie übernehmen (nur Trainingsdaten).
   * Bewertet jede Entscheidung (Qualität) und setzt d.q in den Runden.
   */
  async ingest(rk, result, { mode = null } = {}) {
    const s = await this.state(rk);
    mergeCells(s.cells, result.cells);
    mergeCells(s.two, result.two);
    mergeCells(s.multi, result.multi);
    s.rounds += result.stats.rounds;
    s.decisions += result.stats.decisions;
    s.explore += result.stats.explore;
    // Phase 11: Herkunft der Erfahrungen nach Trainingsmodus (nur Zähler, ändert keine Einschätzung)
    if (mode) {
      s.byMode = s.byMode || {};
      const m = s.byMode[mode] || (s.byMode[mode] = { rounds: 0, decisions: 0 });
      m.rounds += result.stats.rounds; m.decisions += result.stats.decisions;
    }
    const changes = updateBeliefs(s.cells, s.beliefs, { at: this.agent.now(), only: Object.keys(result.cells), two: s.two, multi: s.multi });
    const counts = { good: 0, error: 0, explore: 0, unclear: 0 };
    const now = this.agent.now();
    for (const r of result.rounds || []) {
      for (const d of r.decisions) {
        const q = decisionQuality(d, s.cells, { two: s.two, multi: s.multi });
        d.q = q.q;
        d.qNote = q.note;
        counts[q.q] += 1;
        if (q.q === 'error') { s.errorCells[d.cell] = (s.errorCells[d.cell] || 0) + 1; s.errorAt[d.cell] = now; }
      }
    }
    // Ohne gespeicherte Runden (Max-Tempo im Worker) zählt die Erkundung aus der Statistik.
    if (!result.rounds || !result.rounds.length) counts.explore = result.stats.explore;
    s.good += counts.good; s.errors += counts.error; s.unclear += counts.unclear;
    const real = changes.filter((c) => c.kind !== 'new');
    for (const c of real) await this._beliefChanged(rk, c);
    await this.save(rk);
    this.emit('change');
    return { counts, changes: real.length, newBeliefs: changes.length - real.length };
  }

  /** Einschätzung hat sich (signifikant) geändert -> Korrektur dokumentieren. */
  async _beliefChanged(rk, c) {
    const rules = rulesFromKey(rk);
    const id = `tl-corr-${rk}-${c.cell}-${c.kind}-${Date.now().toString(36)}`;
    const which = c.kind === 'a' ? 'mit zwei Karten' : 'ab drei Karten';
    const text = `${cellLabel(c.cell)} (${rules ? rules.label : rk}, ${which}): Einschätzung von ${ACTION_DE[c.from]} zu ${ACTION_DE[c.to]} korrigiert – ${ACTION_DE[c.to]} ist nach ${c.n} Entscheidungen statistisch gesichert besser (Δ ${fmt(c.diff)} je Einsatz, z=${c.z.toFixed(1).replace('.', ',')}).`;
    await this.memory.add('correction', { id, content: { kind: 'belief-change', title: `Korrektur: ${cellLabel(c.cell)}`, text, cell: c.cell, rulesKey: rk, from: c.from, to: c.to, which: c.kind, z: c.z, diff: c.diff, n: c.n, recordId: sitId(rk, c.cell) }, origin: { ...ORIGIN }, verification: VERIFICATION.UNVERIFIED });
    const rec = await this.memory.get('situation', sitId(rk, c.cell));
    if (rec && rec.verification === VERIFICATION.VERIFIED) {
      await this.agent.brain.setVerification('situation', rec.id, VERIFICATION.UNVERIFIED, { reason: `Frühere Einschätzung (${ACTION_DE[c.from]}) durch neue, signifikante Erfahrungen widerlegt – muss erneut überprüft werden.`, by: 'learning-engine' });
    }
    await this.agent.log.add(LOG_TYPES.KNOWLEDGE, text, { cell: c.cell, rulesKey: rk });
  }

  // ---------- 4. Analyse: Erkenntnisse im Brain ----------

  /** Dealer-Verteilung aus Yumekos Kartenwissen (nur überprüfte Einträge). */
  async _dealerDist(up, decks, rule) {
    const key = `dd:${up}:${decks}:${rule}`;
    const cl = this.agent.cardLearning;
    let c = cl && cl.index ? cl.index.get(key) : null;
    if (!c) {
      const r = await this.memory.get('dealer-hand', kartenRecordId(key)).catch(() => null);
      c = r && r.verification === VERIFICATION.VERIFIED ? r.content : null;
    }
    return c && c.data && c.data.dist ? { dist: c.data.dist, source: kartenRecordId(key) } : null;
  }

  /**
   * Erfahrungen auswerten und als Erkenntnisse speichern (gebündelt; nur geänderte Einträge).
   * @returns {{ written, cells, math: {checked, consistent}, coverage }}
   */
  async analyze(rk, { signal = null } = {}) {
    const s = await this.state(rk);
    const rules = rulesFromKey(rk);
    const out = { written: 0, cells: 0, math: { checked: 0, consistent: 0, missing: 0 } };
    for (const cell of ALL_CELLS) {
      if (signal && signal.aborted) throw abortError();
      const st = s.cells[cell];
      if (!st || !explored(st, cell)) continue;
      out.cells += 1;
      const b = s.beliefs[cell];
      if (!b) continue;
      const sets = actionSets(cell);
      const src = beliefSource(cell, 'a', st, s.two, s.multi);
      const r = rank(src.st, sets.a);
      const sig = r && r.best === b.a && r.z != null && r.z >= Z_SIGNIFICANT;
      const total = sets.a.reduce((n, a) => n + N(st[a]), 0);
      // Mathematischer Abgleich "Stehen" mit Kartenwissen
      const [, up] = cell.split(':');
      const dd = await this._dealerDist(up, rules.decks, rules.soft17);
      let math = null;
      if (dd) {
        const m = mathCheck(st, cellTotal(cell), dd.dist, rules.decks);
        if (m) { math = { ...m, source: dd.source }; out.math.checked += 1; if (m.consistent) out.math.consistent += 1; }
      } else out.math.missing += 1;
      const prev = s.records[cell];
      const changed = !prev || prev.a !== b.a || prev.a2 !== b.a2 || prev.sig !== !!sig || total >= prev.n * 1.3 || prev.src !== src.source || (math && (!prev.math || prev.mathOk !== math.consistent));
      if (!changed) continue;
      const content = this._content(rk, rules, cell, src.st, b, r, sig, total, math, s.checks[cell]);
      content.dataSource = src.source;
      const id = sitId(rk, cell);
      const rec = await this.memory.get('situation', id);
      if (!rec) {
        await this.memory.add('situation', { id, content, origin: { ...ORIGIN }, verification: sig ? VERIFICATION.UNVERIFIED : VERIFICATION.NEW });
      } else {
        const beliefChanged = rec.content.belief && (rec.content.belief.a !== b.a || rec.content.belief.a2 !== b.a2);
        let v = rec.verification;
        if (beliefChanged && v === VERIFICATION.VERIFIED) v = VERIFICATION.UNVERIFIED;
        if (v === VERIFICATION.NEW && sig) v = VERIFICATION.UNVERIFIED;
        await this.memory.update('situation', id, { content, verification: v, history: beliefChanged || v !== rec.verification, reason: beliefChanged ? `Einschätzung geändert: ${ACTION_DE[rec.content.belief.a]} → ${ACTION_DE[b.a]}` : null, by: 'learning-engine' });
      }
      s.records[cell] = { n: total, a: b.a, a2: b.a2, sig: !!sig, math: !!math, mathOk: math ? math.consistent : null, src: src.source };
      out.written += 1;
    }
    out.coverage = coverage(s.cells, REQUIRED_CELLS);
    await this._summary(rk, rules, s, out);
    await this.save(rk);
    this.emit('change');
    return out;
  }

  _content(rk, rules, cell, st, b, r, sig, total, math, check) {
    const sets = actionSets(cell);
    const actions = Object.fromEntries(sets.a.filter((a) => N(st[a])).map((a) => [a, actionInfo(st[a])]));
    const list = sets.a.filter((a) => N(st[a])).sort((x, y) => mean(st[y]) - mean(st[x])).map((a) => `${ACTION_DE[a]} ${fmt(mean(st[a]))} (n=${N(st[a])})`).join(' · ');
    const two = twoCardPossible(cell.split(':')[0]);
    const beliefLabel = two && b.a2 && b.a2 !== b.a ? `${ACTION_DE[b.a]} (ab drei Karten: ${ACTION_DE[b.a2]})` : ACTION_DE[b.a];
    const conf = r && r.z != null ? Math.round(100 * Math.min(0.999, 0.5 * (1 + erf(r.z / Math.SQRT2)))) : null;
    return {
      kind: 'action-value', table: true, rulesKey: rk, rulesLabel: rules.label, cell, state: cell.split(':')[0], up: cell.split(':')[1],
      title: `${cellLabel(cell)} · ${rules.label}`,
      text: `Erfahrung am AI Table (Ertrag je Einsatz): ${list}. Einschätzung: ${beliefLabel}${sig ? ' – statistisch gesichert' : ' – noch nicht statistisch gesichert'}.${math ? ` Stehen-Wert ${math.consistent ? 'stimmt' : 'stimmt NICHT'} mit dem Kartenwissen überein (Rechnung ${fmt(math.math)}, Simulation ${fmt(math.sim)}).` : ''}${check ? ` Unabhängige Prüfung: ${check.note}` : ''}`,
      actions, belief: { a: b.a, a2: b.a2 }, beliefLabel, significant: !!sig, z: r ? r.z : null, n: total, confidence: conf,
      math, check: check || null, engineVersion: LEARNING_VERSION
    };
  }

  async _summary(rk, rules, s, out) {
    const id = `tl-sum-${rk}`;
    const cov = out.coverage;
    const recs = (await this.memory.list('situation')).filter((r) => r.content && r.content.rulesKey === rk);
    const by = (v) => recs.filter((r) => r.verification === v).length;
    const m = out.math;
    const content = {
      kind: 'table-summary', rulesKey: rk, rulesLabel: rules.label,
      title: `AI Table Lernstand · ${rules.label}`,
      text: `${s.rounds.toLocaleString('de-CH')} Trainingsrunden, ${cov.done} von ${cov.total} Situationen erkundet, ${Object.keys(s.beliefs).length} Einschätzungen (${by('verified')} unabhängig überprüft, ${by('conflict')} Widersprüche). Stehen-Werte mit Kartenwissen verglichen: ${m.checked ? `${m.consistent} von ${m.checked} übereinstimmend` : (m.missing ? 'Kartenwissen (Dealer-Verteilungen) für diese Deckanzahl noch nicht gelernt' : 'noch zu wenige Daten')}.`,
      rounds: s.rounds, coverage: cov, verified: by('verified'), conflicts: by('conflict'), math: m, engineVersion: LEARNING_VERSION
    };
    const old = await this.memory.get('insight', id);
    let v = VERIFICATION.UNVERIFIED;
    let evidence = null;
    if (m.checked >= 10 && m.consistent === m.checked) { v = VERIFICATION.VERIFIED; evidence = { method: 'math', note: `${m.consistent} Stehen-Werte stimmen mit der exakten Dealer-Verteilung überein.` }; }
    else if (m.checked && m.consistent < m.checked) v = VERIFICATION.CONFLICT;
    if (!old) await this.memory.add('insight', { id, content: evidence ? { ...content, evidence: [{ ...evidence, at: this.agent.now() }] } : content, origin: { ...ORIGIN }, verification: v === VERIFICATION.VERIFIED ? VERIFICATION.UNVERIFIED : v });
    if (v === VERIFICATION.VERIFIED) await this.agent.brain.setVerification('insight', id, v, { content, evidence, reason: 'Simulation mit Kartenwissen abgeglichen', by: 'learning-engine' });
    else if (old) await this.memory.update('insight', id, { content, verification: v, history: old.verification !== v });
  }

  /** Wissenslücken und Prüfbedarf (für Szenario-Training). */
  async scenarioTargets(rk, { limit = 24 } = {}) {
    const s = await this.state(rk);
    const g = gaps(s.cells, REQUIRED_CELLS, { limit });
    if (g.length) return { kind: 'gaps', cells: g.map((x) => x.cell), labels: g.map((x) => x.label) };
    const recs = (await this.memory.list('situation')).filter((r) => r.content && r.content.rulesKey === rk);
    const conflict = recs.filter((r) => r.verification === VERIFICATION.CONFLICT).map((r) => r.content.cell);
    const open = recs.filter((r) => r.verification === VERIFICATION.NEW || r.verification === VERIFICATION.UNVERIFIED).sort((a, b) => a.content.n - b.content.n).map((r) => r.content.cell);
    const cells = [...conflict, ...open].slice(0, limit);
    return { kind: cells.length ? 'uncertain' : 'none', cells, labels: cells.map(cellLabel) };
  }

  /** Lernstand für Anzeigen (nur echte Daten). */
  async status(rk, { reviews = [] } = {}) {
    const s = await this.state(rk);
    const rules = rulesFromKey(rk);
    const cov = coverage(s.cells, REQUIRED_CELLS);
    const recs = (await this.memory.list('situation')).filter((r) => r.content && r.content.rulesKey === rk);
    const by = (v) => recs.filter((r) => r.verification === v).length;
    const verified = by(VERIFICATION.VERIFIED);
    const records = new Map(recs.map((r) => [r.content.cell, r.verification]));
    const reach = reachabilityAll(rules);
    const errs = errorStatus(s, records);
    const p = computeProgress({ required: REQUIRED_CELLS, reach, isExplored: (c) => explored(s.cells[c], c), records, beliefs: s.beliefs, openErrors: errs.open, reviews });
    return {
      rulesKey: rk, rounds: s.rounds, decisions: s.decisions, explore: s.explore, errors: s.errors, good: s.good,
      coverage: cov, beliefs: Object.keys(s.beliefs).length, verified, conflicts: by(VERIFICATION.CONFLICT), unverified: by(VERIFICATION.UNVERIFIED) + by(VERIFICATION.NEW),
      progress: p.percent, complete: p.complete, detail: p, errorsOpen: errs.open.length, errorsCorrected: errs.corrected.length, errorsHistoric: s.errors,
      errorCells: errs, reach: { reachable: reach.reachable.length, unreachable: reach.unreachable.length, afterHit: reach.afterHit.length, reasons: reach.reasons },
      // Bisherige Berechnung (bis 0.15.2) zum Vergleich: 50 % Abdeckung + 50 % überprüfte Situationen.
      legacyProgress: Math.floor(50 * cov.share + 50 * (verified / REQUIRED_CELLS.length))
    };
  }

  // ---------- 5. Unabhängige Überprüfung ----------

  async openTask() {
    if (!this.agent.tasks) return null;
    return (await this.agent.tasks.open()).find((t) => t.type === TASK_VERIFY) || null;
  }

  /** Prüfaufgabe anlegen, falls es etwas zu prüfen gibt. */
  async requestVerify(rk) {
    if (await this.openTask()) return false;
    const cand = await this._candidates(rk);
    if (!cand.length) return false;
    if (this.agent.state.state === STATES.ERROR) await this.agent.clearError();
    await this.agent.tasks.create({ type: TASK_VERIFY, title: `Erfahrungswissen überprüfen (${rulesFromKey(rk).label})`, input: { rulesKey: rk } });
    return true;
  }

  /**
   * Situationen mit offener Prüfung (Phase 10). Vorher galt: erneute Prüfung erst bei 1,5-facher
   * Erfahrung – nach Millionen Runden wuchs dieser Abstand immer weiter, Widersprüche und unklare
   * Situationen wurden praktisch nie mehr geprüft (Stillstand). Jetzt werden Prüfdaten je Situation
   * gesammelt (vchk), bis das Ergebnis eindeutig ist oder VERIFY_CAP erreicht ist ("ausgeschöpft" ->
   * offener Prüfbedarf statt endloser Wiederholung).
   */
  async _candidates(rk, { cells = null, limit = VERIFY_LIMIT } = {}) {
    const s = await this.state(rk);
    const recs = (await this.memory.list('situation')).filter((r) => r.content && r.content.rulesKey === rk && s.beliefs[r.content.cell]);
    const want = cells ? new Set(cells) : null;
    return recs.filter((r) => {
      if (want && !want.has(r.content.cell)) return false;
      if (r.verification === VERIFICATION.VERIFIED || r.verification === VERIFICATION.REJECTED || r.verification === VERIFICATION.OUTDATED) return false;
      return !this.exhausted(s, r.content.cell);
    }).sort((a, b) => {
      const va = s.vchk[a.content.cell], vb = s.vchk[b.content.cell];
      return (va ? va.attempts : 0) - (vb ? vb.attempts : 0) || (b.verification === VERIFICATION.CONFLICT) - (a.verification === VERIFICATION.CONFLICT) || b.content.n - a.content.n;
    }).slice(0, limit);
  }

  /** Prüfdaten ausgeschöpft, ohne dass ein eindeutiges Ergebnis für die aktuelle Einschätzung vorliegt? */
  exhausted(s, cell) {
    const v = s.vchk[cell];
    const b = s.beliefs[cell];
    return !!(v && v.exhausted && b && v.exhausted.a === b.a && v.exhausted.a2 === b.a2);
  }

  /** Bestimmte Situationen sofort prüfen (Validation/Conflict/Error Learning des AI Table). */
  async verifyCells(rk, cells, { signal = null, onCell = null } = {}) {
    const rules = rulesFromKey(rk);
    const s = await this.state(rk);
    const list = await this._candidates(rk, { cells, limit: cells.length });
    const out = { verified: 0, conflict: 0, unclear: 0, rounds: 0, cells: [] };
    for (const rec of list) {
      if (signal && signal.aborted) throw abortError();
      const cell = rec.content.cell;
      this.live = { running: true, step: 'Unabhängige Simulation', cell };
      this.emit('change');
      const res = await this._verifyCell(rk, rules, s, cell, signal);
      out[res.result] += 1;
      out.rounds += res.rounds || 0;
      out.cells.push({ cell, result: res.result, note: res.note, exhausted: !!res.exhausted });
      await this.save(rk);
      if (onCell) await onCell(cell, res);
    }
    this.live = { running: false, step: null, cell: null };
    this.emit('change');
    return out;
  }

  async runVerify(task, api) {
    const rk = task.input && task.input.rulesKey;
    const rules = rulesFromKey(rk);
    if (!rules) throw new Error('Unbekannte Tischregeln für die Überprüfung.');
    const s = await this.state(rk);
    const list = await this._candidates(rk);
    let i = Math.min(list.length, (task.checkpoint && task.checkpoint.done) || 0);
    const counts = { verified: 0, conflict: 0, unclear: 0 };
    this.live = { running: true, step: 'Unabhängige Simulation', cell: null };
    this.emit('change');
    try {
      for (; i < list.length; i++) {
        if (api.signal.aborted) throw abortError();
        const rec = list[i];
        const cell = rec.content.cell;
        this.live.cell = cell;
        this.emit('change');
        const res = await this._verifyCell(rk, rules, s, cell, api.signal);
        counts[res.result] += 1;
        await this.save(rk);
        await api.checkpoint({ done: i + 1 });
        await api.progress(Math.round(((i + 1) / list.length) * 90));
      }
      await this.compareStudy(rk);
      await this.save(rk);
      await api.log.add(LOG_TYPES.KNOWLEDGE, `Unabhängige Prüfung (${rules.label}): ${counts.verified} bestätigt, ${counts.conflict} Widersprüche, ${counts.unclear} noch nicht eindeutig.`, counts);
      return counts;
    } finally {
      this.live = { running: false, step: null, cell: null };
      this.emit('change');
    }
  }

  /**
   * Eine Situation unabhängig prüfen (eigene Startwerte, erste Entscheidung vorgegeben, danach
   * eigene Einschätzung). Phase 10:
   *  - Teil 1 prüft die Einschätzung "mit zwei Karten" mit Zwei-Karten-Starts (bei Hart 20/21 und
   *    Soft 21 mit Drei-Karten-Starts), Teil 2 die Einschätzung "ab drei Karten" mit
   *    Drei-Karten-Starts. Vorher wurde Teil 2 mit Zwei-Karten-Daten geprüft -> Widersprüche, die
   *    sich nie auflösen konnten (z. B. Hart 16 gegen 10).
   *  - Prüfdaten werden je Situation gesammelt; jeder Durchgang verdoppelt die Rundenzahl, bis das
   *    Ergebnis eindeutig ist oder VERIFY_CAP je Aktion erreicht ist.
   */
  async _verifyCell(rk, rules, s, cell, signal) {
    const b = s.beliefs[cell];
    const [state] = cell.split(':');
    const acts = actionSets(cell).a;
    const two = twoCardPossible(state);
    const v = s.vchk[cell] || (s.vchk[cell] = { two: {}, multi: {}, attempts: 0, rounds: 0 });
    const comps3 = two && acts.length > 2 ? compositions3For(state) : [];
    const partA = two ? 'two' : 'multi';
    const have = Math.min(...acts.map((a) => N(v[partA][a])));
    const rounds = Math.max(200, Math.min(VERIFY_ROUNDS * 2 ** v.attempts, VERIFY_CAP - have));
    const seed = seedFrom(`verify|${rk}|${cell}|${v.attempts}|${s.rounds}`);
    const jobs = [this.agent.workers.run('learning.verify', { rules, cell, actions: acts, beliefs: s.beliefs, cells: s.cells, rounds, seed, comps: two ? compositionsFor(state).filter((c) => c.length === 2) : compositionsFor(state) })];
    if (comps3.length) jobs.push(this.agent.workers.run('learning.verify', { rules, cell, actions: ['stand', 'hit'], beliefs: s.beliefs, cells: s.cells, rounds, seed: (seed ^ 0x9e3779b9) >>> 0, comps: comps3 }));
    const [ra, rm] = await Promise.all(jobs);
    if (signal && signal.aborted) throw abortError();
    const delta = { two: two ? ra : {}, multi: two ? (rm || {}) : ra };
    v.two = mergeCells({ x: v.two }, { x: delta.two }).x;
    v.multi = mergeCells({ x: v.multi }, { x: delta.multi }).x;
    v.attempts += 1;
    const used = Object.values(delta.two).reduce((x, a) => x + a[0], 0) + Object.values(delta.multi).reduce((x, a) => x + a[0], 0);
    v.rounds += used;
    const verdict = judgeParts(two ? v.two : v.multi, two ? v.multi : null, b, acts, { threeCards: comps3.length > 0 });
    const capReached = acts.every((a) => N(v[partA][a]) >= VERIFY_CAP - 1) && (!comps3.length || ['stand', 'hit'].every((a) => N(v.multi[a]) >= VERIFY_CAP - 1));
    v.last = { at: this.agent.now(), result: verdict.result, a: b.a, a2: b.a2 };
    v.exhausted = verdict.result === 'unclear' && capReached ? { a: b.a, a2: b.a2, at: this.agent.now(), note: verdict.note } : null;
    const res = await this._applyCheck(rk, s, cell, b, two ? v.two : v.multi, verdict, delta, two);
    return { ...res, rounds: used, exhausted: !!v.exhausted };
  }

  async _applyCheck(rk, s, cell, b, ind, v, delta = null, two = true) {
    const id = sitId(rk, cell);
    const n = Object.values(ind || {}).reduce((x, a) => x + a[0], 0);
    s.checks[cell] = { at: this.agent.now(), result: v.result, note: v.note, a: b.a, a2: b.a2, n: s.records[cell] ? s.records[cell].n : 0, rounds: n };
    const rec = await this.memory.get('situation', id);
    if (!rec) return v;
    const content = { ...rec.content, check: { result: v.result, note: v.note, rounds: n, at: this.agent.now(), actions: Object.fromEntries(Object.entries(ind || {}).map(([a, x]) => [a, actionInfo(x)])) } };
    if (v.result === 'verified') {
      await this.agent.brain.setVerification('situation', id, VERIFICATION.VERIFIED, { content, evidence: { method: 'independent-simulation', note: v.note, rounds: n }, reason: v.note, by: 'learning-engine' });
    } else if (v.result === 'conflict') {
      await this.agent.brain.setVerification('situation', id, VERIFICATION.CONFLICT, { content, reason: v.note, by: 'learning-engine' });
      // Korrektur: Die unabhängigen (unverzerrten) Ergebnisse fliessen in die Erfahrung ein – getrennt
      // nach zwei Karten / ab drei Karten –, damit sich die Einschätzung korrigieren kann, wenn die Daten es tragen.
      if (delta) {
        mergeCells(s.cells, { [cell]: two ? delta.two : delta.multi });
        if (two) { mergeCells(s.two, { [cell]: delta.two }); mergeCells(s.multi, { [cell]: delta.multi }); }
        else mergeCells(s.multi, { [cell]: delta.multi });
      }
      const ch = updateBeliefs(s.cells, s.beliefs, { at: this.agent.now(), only: [cell], two: s.two, multi: s.multi }).filter((c) => c.kind !== 'new');
      for (const c of ch) await this._beliefChanged(rk, c);
      await this.memory.add('correction', { id: `tl-corr-${rk}-${cell}-check-${Date.now().toString(36)}`, content: { kind: 'check-conflict', title: `Prüfung widerspricht: ${cellLabel(cell)}`, text: `${v.note} Die Ergebnisse der Prüfung wurden in Yumekos Erfahrung übernommen${ch.length ? `; Einschätzung jetzt ${ACTION_DE[s.beliefs[cell].a]}` : '; die Einschätzung bleibt, bis die Daten einen Wechsel tragen'}.`, cell, rulesKey: rk, recordId: id, beliefChanged: ch.length > 0 }, origin: { ...ORIGIN }, verification: VERIFICATION.UNVERIFIED });
    } else {
      await this.memory.update('situation', id, { content, history: false });
    }
    return v;
  }

  /** Strategie-Aussagen aus Study mit überprüften Einschätzungen vergleichen. */
  async compareStudy(rk) {
    const sl = this.agent.studyLearning;
    if (!sl || !sl.index) return { compared: 0 };
    const rules = rulesFromKey(rk);
    const sit = new Map((await this.memory.list('situation')).filter((r) => r.content && r.content.rulesKey === rk && r.verification === VERIFICATION.VERIFIED).map((r) => [r.content.cell, r]));
    let compared = 0;
    for (const e of [...sl.index.values()]) {
      const c = e.content || {};
      if (!c.claim || !/^strategy:/.test(c.claim.key || '')) continue;
      const cells = studyClaimCells(c.claim);
      if (!cells.length) continue;
      const known = cells.filter((x) => sit.has(x));
      if (known.length < cells.length) continue; // nur vollständig überprüfbare Aussagen
      const verdicts = known.map((x) => claimAgrees(c.claim, sit.get(x).content.belief.a));
      if (verdicts.some((x) => x === null)) continue;
      const agree = verdicts.every(Boolean);
      const bad = known.filter((x, i) => !verdicts[i]).map(cellLabel);
      const note = agree
        ? `Durch Yumekos unabhängig überprüfte Simulation bestätigt (${rules.label}, ${known.length} Situation${known.length === 1 ? '' : 'en'}).`
        : `Widerspricht Yumekos überprüfter Simulation (${rules.label}): ${bad.slice(0, 4).join(', ')}${bad.length > 4 ? ' …' : ''}.`;
      const simCheck = { result: agree ? 'verified' : 'conflict', rulesKey: rk, rulesLabel: rules.label, cells: known.length, note, at: this.agent.now() };
      const rec = await this.memory.get(e.category, e.id);
      if (!rec) continue;
      const content = { ...rec.content, simCheck };
      if (agree) await this.agent.brain.setVerification(e.category, e.id, VERIFICATION.VERIFIED, { content, evidence: { method: 'independent-simulation', note }, reason: note, by: 'learning-engine' });
      else await this.agent.brain.setVerification(e.category, e.id, VERIFICATION.CONFLICT, { content, reason: note, by: 'learning-engine' });
      if (sl._indexPut) sl._indexPut(await this.memory.get(e.category, e.id));
      for (const x of known) await this.agent.brain.link(e.id, sit.get(x).id, agree ? 'supports' : 'contradicts', note, 'learning-engine');
      compared += 1;
    }
    return { compared };
  }
}

/** Ergebnis einer unabhängigen Prüfung bewerten. */
export function judge(ind, b, acts) {
  const part = (set, belief) => {
    const r = rank(ind, set.filter((a) => N(ind[a]) >= 200));
    if (!r || !r.second) return { r: 'unclear', text: 'zu wenige Prüfdaten' };
    if (r.best === belief) {
      if (r.z >= Z_SIGNIFICANT) return { r: 'ok', text: `${ACTION_DE[belief]} bestätigt (Vorsprung ${fmt(r.diff)}, z=${r.z.toFixed(1).replace('.', ',')})` };
      if (Math.abs(r.diff) + 2 * r.seDiff <= EQUIV_MARGIN) return { r: 'eq', text: `${ACTION_DE[belief]} und ${ACTION_DE[r.second]} praktisch gleichwertig (Δ ${fmt(r.diff)} ± ${(2 * r.seDiff).toFixed(3).replace('.', ',')})` };
      return { r: 'unclear', text: `${ACTION_DE[belief]} vorne, aber noch nicht gesichert` };
    }
    if (!N(ind[belief])) return { r: 'unclear', text: 'Einschätzung nicht prüfbar' };
    const c = compare(ind[r.best], ind[belief]);
    if (c.z >= Z_SIGNIFICANT) return { r: 'bad', text: `${ACTION_DE[r.best]} statt ${ACTION_DE[belief]} besser (Δ ${fmt(c.diff)}, z=${c.z.toFixed(1).replace('.', ',')})` };
    if (Math.abs(c.diff) + 2 * c.se <= EQUIV_MARGIN) return { r: 'eq', text: `${ACTION_DE[belief]} und ${ACTION_DE[r.best]} praktisch gleichwertig (Δ ${fmt(c.diff)})` };
    return { r: 'unclear', text: `${ACTION_DE[r.best]} knapp vor ${ACTION_DE[belief]}, nicht gesichert` };
  };
  if (!b) return { result: 'unclear', note: 'Noch keine Einschätzung.' };
  const p1 = part(acts, b.a);
  const p2 = acts.length > 2 ? part(['stand', 'hit'], b.a2) : p1;
  const rs = [p1.r, p2.r];
  const note = acts.length > 2 && b.a2 !== b.a ? `Zwei Karten: ${p1.text}; ab drei Karten: ${p2.text}.` : `${p1.text}.`;
  if (rs.includes('bad')) return { result: 'conflict', note: `Unabhängige Prüfung widerspricht: ${note}` };
  if (rs.every((x) => x === 'ok' || x === 'eq')) return { result: 'verified', note: `Unabhängig überprüft: ${note}` };
  return { result: 'unclear', note: `Noch nicht eindeutig: ${note}` };
}

/**
 * Phase 10: Prüfung mit getrennten Daten. indA = Prüfdaten der Einschätzung a (zwei Karten bzw.
 * bei reinen Drei-Karten-Situationen ab drei Karten), indM = Drei-Karten-Prüfdaten für a2.
 * Ohne mögliche Drei-Karten-Hand (z. B. Hart 5) gibt es für a2 nichts zu prüfen.
 */
export function judgeParts(indA, indM, b, acts, { threeCards = false } = {}) {
  if (!b) return { result: 'unclear', note: 'Noch keine Einschätzung.' };
  const p1 = judgePart(indA || {}, acts, b.a);
  const hasA2 = acts.length > 2;
  const p2 = hasA2 && threeCards ? judgePart(indM || {}, ['stand', 'hit'], b.a2) : null;
  const rs = [p1.r, ...(p2 ? [p2.r] : [])];
  const note = hasA2 ? `Zwei Karten: ${p1.text}; ab drei Karten: ${p2 ? p2.text : 'mit drei Karten nicht möglich – nichts zu prüfen'}.` : `${p1.text}.`;
  if (rs.includes('bad')) return { result: 'conflict', note: `Unabhängige Prüfung widerspricht: ${note}` };
  if (rs.every((x) => x === 'ok' || x === 'eq')) return { result: 'verified', note: `Unabhängig überprüft: ${note}` };
  return { result: 'unclear', note: `Noch nicht eindeutig: ${note}` };
}

function judgePart(ind, set, belief) {
  const r = rank(ind, set.filter((a) => N(ind[a]) >= 200));
  if (!r || !r.second) return { r: 'unclear', text: 'zu wenige Prüfdaten' };
  if (r.best === belief) {
    if (r.z >= Z_SIGNIFICANT) return { r: 'ok', text: `${ACTION_DE[belief]} bestätigt (Vorsprung ${fmt(r.diff)}, z=${r.z.toFixed(1).replace('.', ',')})` };
    if (Math.abs(r.diff) + 2 * r.seDiff <= EQUIV_MARGIN) return { r: 'eq', text: `${ACTION_DE[belief]} und ${ACTION_DE[r.second]} praktisch gleichwertig (Δ ${fmt(r.diff)} ± ${(2 * r.seDiff).toFixed(3).replace('.', ',')})` };
    return { r: 'unclear', text: `${ACTION_DE[belief]} vorne, aber noch nicht gesichert` };
  }
  if (!N(ind[belief])) return { r: 'unclear', text: 'Einschätzung nicht prüfbar' };
  const c = compare(ind[r.best], ind[belief]);
  if (c.z >= Z_SIGNIFICANT) return { r: 'bad', text: `${ACTION_DE[r.best]} statt ${ACTION_DE[belief]} besser (Δ ${fmt(c.diff)}, z=${c.z.toFixed(1).replace('.', ',')})` };
  if (Math.abs(c.diff) + 2 * c.se <= EQUIV_MARGIN) return { r: 'eq', text: `${ACTION_DE[belief]} und ${ACTION_DE[r.best]} praktisch gleichwertig (Δ ${fmt(c.diff)})` };
  return { r: 'unclear', text: `${ACTION_DE[r.best]} knapp vor ${ACTION_DE[belief]}, nicht gesichert` };
}

// Fehlerfunktion (Abramowitz/Stegun 7.1.26) für die Sicherheit in Prozent.
function erf(x) {
  const s = Math.sign(x); x = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * x);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return s * y;
}

export function installLearningEngine(agent) {
  if (agent.learningEngine) return agent.learningEngine;
  const le = new LearningEngine(agent);
  agent.learningEngine = le;
  for (const m of le.modules()) agent.learning.register(m);
  le.on('change', () => agent.requestRefresh());
  le.loaded = true;
  return le;
}

export { stateLabel };
