// Yumeko › Adaptive Learning Engine (Phase 10).
//
// Erweitert die bestehende Learning Engine: Yumeko analysiert ihren tatsächlichen Wissensstand,
// erkennt offene Lernaufgaben und wählt selbstständig die passende Lernmethode. Läuft innerhalb
// des Agent Core als Teil der AI-Table-Aufgabe (Task Manager, Worker, Checkpoints).
//
// Lernmodi:
//   random     – Random Learning: zufälliges Simulationstraining (Exploring Starts, inkl. Starts in
//                Situationen, die nur nach dem Ziehen entstehen)
//   targeted   – Targeted Learning: noch nicht erkundete, erreichbare Situationen gezielt als Start
//   validation – Validation Learning: vorhandene Einschätzungen unabhängig überprüfen
//   conflict   – Conflict Learning: Widersprüche mit getrennten Prüfdaten untersuchen und korrigieren
//   error      – Error Learning: aktuell ungelöste Fehler analysieren und prüfen
//   auto       – Auto Learning: Yumeko entscheidet anhand ihres Lernstands
//
// Lernkreislauf (je Zyklus): analysieren -> fehlende Situationen -> offene Prüfungen ->
// Widersprüche/Fehler -> Modus wählen -> Aufgabe in der Simulation bearbeiten -> unabhängig prüfen
// -> im Brain speichern -> Fortschritt aktualisieren -> nächste Aufgabe.
//
// Stagnation Detection: Jeder Zyklus misst überprüfbaren Fortschritt. Bleibt er in einem Modus
// mehrfach aus, wird die Ursache dokumentiert und der Modus gewechselt. Nicht selbstständig
// lösbare Probleme werden als offener Prüfbedarf gespeichert (für den späteren Yumeko Chat).
import { VERIFICATION } from '../memory.js';
import { LOG_TYPES } from '../activity-log.js';
import { cellLabel, rulesFromKey } from '../table/blackjack-sim.js';
import { OUT_OF_SCOPE } from '../table/reachability.js';

export const ADAPTIVE_VERSION = '1.0.0';
export const LEARN_MODES = Object.freeze({
  random: { label: 'Random Learning', short: 'Random', text: 'Zufälliges Simulationstraining für allgemeine Spielerfahrung.' },
  targeted: { label: 'Targeted Learning', short: 'Targeted', text: 'Gezielt noch nicht erkundete, erreichbare Situationen untersuchen.' },
  validation: { label: 'Validation Learning', short: 'Validation', text: 'Vorhandene Erkenntnisse unabhängig überprüfen.' },
  conflict: { label: 'Conflict Learning', short: 'Conflict', text: 'Widersprüchliche Einträge mit getrennten Prüfdaten untersuchen.' },
  error: { label: 'Error Learning', short: 'Error', text: 'Erkannte Fehler, Ursachen und Korrekturstatus analysieren.' },
  auto: { label: 'Auto Learning', short: 'Auto', text: 'Yumeko wählt die Lernmethode selbst anhand ihres Lernstands.' }
});
export const PRIORITY = Object.freeze(['targeted', 'conflict', 'error', 'validation']);
export const CYCLE_ROUNDS = 2000;        // Trainingsrunden je Zyklus (random/targeted)
export const CHECK_CELLS = 8;            // Situationen je Prüfzyklus (validation/conflict/error)
export const STALL_LIMIT = 3;            // Zyklen ohne Fortschritt, bis ein Stillstand gemeldet wird
export const TARGET_ATTEMPTS = 6;        // gezielte Zyklen je Situation ohne neue Daten -> Prüfbedarf
export const START_SHARE = 0.04;         // Random Learning: Anteil Exploring Starts in Nach-Ziehen-Situationen
const HISTORY = 30;
const DONE_LIMIT = 40;

export const STAGNATION_TYPES = Object.freeze({
  'progress-flat': 'Unveränderter Lernfortschritt',
  'no-insights': 'Keine neuen Erkenntnisse',
  'recurring-errors': 'Wiederkehrende Fehler',
  'conflict-unresolvable': 'Nicht auflösbare Widersprüche',
  unreachable: 'Unerreichbare Situationen',
  'validation-failed': 'Fehlgeschlagene Wissensüberprüfung',
  technical: 'Technisches Problem',
  storage: 'Fehler bei der Wissensspeicherung'
});

const emptyAdaptive = (rk) => ({
  id: `adaptive:${rk}`, kind: 'adaptive', rulesKey: rk, version: ADAPTIVE_VERSION,
  mode: null, task: null, status: 'idle', reason: null, cycles: 0, history: [], stalls: {},
  stagnation: null, stagnations: [], reviews: [], targets: {}, done: [], checkRounds: 0, updatedAt: null
});

export class AdaptiveLearning {
  constructor(agent) {
    this.agent = agent;
    this.cache = new Map();
  }

  get le() { return this.agent.learningEngine; }
  get memory() { return this.agent.memory; }

  async state(rk) {
    if (this.cache.has(rk)) return this.cache.get(rk);
    let s = null;
    try { s = await this.agent.backend.get('stats', `adaptive:${rk}`); } catch { s = null; }
    s = { ...emptyAdaptive(rk), ...(s || {}) };
    this.cache.set(rk, s);
    return s;
  }

  async save(rk) {
    if (this.memory.readOnly) return;
    const s = await this.state(rk);
    s.updatedAt = this.agent.now();
    try { await this.agent.backend.put('stats', s); } catch (err) {
      this.le.storageErrors = (this.le.storageErrors || 0) + 1;
      console.warn('[yumeko] Lernsteuerung nicht gespeichert', err);
    }
  }

  openReviews(ad) { return ad.reviews.filter((r) => r.status === 'open'); }

  // ---------- 1.–4. Wissensstand analysieren ----------

  async analyze(rk) {
    const ad = await this.state(rk);
    const s = await this.le.state(rk);
    await this._resolveReviews(rk, ad, s);
    const status = await this.le.status(rk, { reviews: this.openReviews(ad) });
    const d = status.detail;
    const blocked = new Set(this.openReviews(ad).filter((r) => r.cell).map((r) => r.cell));
    const targets = d.missing.filter((c) => !blocked.has(c));
    const exhausted = (c) => this.le.exhausted(s, c);
    const conflicts = d.conflicts.filter((c) => !exhausted(c) && !blocked.has(c));
    const errors = d.openErrors.filter((c) => !exhausted(c) && !blocked.has(c) && !conflicts.includes(c));
    const validation = d.unverified.filter((c) => s.beliefs[c] && !exhausted(c) && !blocked.has(c));
    return { rulesKey: rk, status, detail: d, targets, conflicts, errors, validation, reviews: this.openReviews(ad), complete: status.complete };
  }

  // ---------- 5. Lernmodus wählen ----------

  /** Auto Learning: Modus nach Lernstand, ohne Modi, die gerade stagnieren. */
  choose(an, ad) {
    const lists = { targeted: an.targets, conflict: an.conflicts, error: an.errors, validation: an.validation };
    const open = PRIORITY.filter((m) => lists[m].length);
    if (an.complete) return { mode: null, reason: 'Lernauftrag vollständig erfüllt – alle erreichbaren Situationen erkundet und unabhängig überprüft.' };
    const fresh = open.filter((m) => (ad.stalls[m] || 0) < STALL_LIMIT);
    if (fresh.length) {
      const m = fresh[0];
      const why = {
        targeted: `${an.targets.length} erreichbare Situation${an.targets.length === 1 ? '' : 'en'} noch nicht erkundet`,
        conflict: an.conflicts.length === 1 ? "1 offener Widerspruch" : `${an.conflicts.length} offene Widersprüche`,
        error: `${an.errors.length} ungelöste Fehler`,
        validation: `${an.validation.length} Einschätzung${an.validation.length === 1 ? '' : 'en'} noch nicht überprüft`
      }[m];
      const skipped = open.filter((x) => !fresh.includes(x));
      return { mode: m, reason: `${why}${skipped.length ? ` (${skipped.map((x) => LEARN_MODES[x].short).join(', ')} stagniert – Methode gewechselt)` : ''}.` };
    }
    if ((ad.stalls.random || 0) < STALL_LIMIT) {
      return { mode: 'random', reason: open.length ? 'Gezielte Methoden stagnieren – mehr allgemeine Erfahrung sammeln.' : 'Keine gezielte Aufgabe offen – allgemeine Erfahrung sammeln.' };
    }
    return { mode: null, blocked: true, reason: 'Alle Lernmethoden stagnieren – offene Probleme als Prüfbedarf gespeichert.' };
  }

  /** Aufgabenliste eines Modus (für Lernaufgabe und Ausführung). */
  taskFor(mode, an) {
    if (mode === 'targeted') return { cells: an.targets.slice(0, 24), title: `${Math.min(24, an.targets.length)} fehlende Situation${an.targets.length === 1 ? '' : 'en'} erkunden` };
    if (mode === 'conflict') return { cells: an.conflicts.slice(0, CHECK_CELLS), title: `Widersprüche prüfen: ${an.conflicts.slice(0, 2).map(cellLabel).join(', ')}${an.conflicts.length > 2 ? ' …' : ''}` };
    if (mode === 'error') return { cells: an.errors.slice(0, CHECK_CELLS), title: `Fehler analysieren: ${an.errors.slice(0, 2).map(cellLabel).join(', ')}${an.errors.length > 2 ? ' …' : ''}` };
    if (mode === 'validation') return { cells: an.validation.slice(0, CHECK_CELLS), title: `Überprüfen: ${an.validation.slice(0, 2).map(cellLabel).join(', ')}${an.validation.length > 2 ? ' …' : ''}` };
    return { cells: [], title: 'Allgemeine Spielerfahrung sammeln' };
  }

  // ---------- 8.–10. Ergebnis bewerten, Stillstand erkennen, speichern ----------

  /**
   * Zyklus abschliessen: Fortschritt messen, Stillstand erkennen, Brain aktualisieren.
   * info: { written, beliefChanges, checks: {verified, conflict, unclear, cells}, skipped, techErrors, explored: {cell:n} }
   */
  async finishCycle(rk, { mode, task, before, after, info = {} }) {
    const ad = await this.state(rk);
    const gain = {
      progress: after.status.progress - before.status.progress,
      explored: after.detail.explored - before.detail.explored,
      verified: after.detail.verified - before.detail.verified,
      conflicts: before.detail.conflicts.length - after.detail.conflicts.length,
      errors: before.detail.openErrors.length - after.detail.openErrors.length,
      beliefs: info.beliefChanges || 0,
      data: info.newData || 0
    };
    // Prüfmodi: neue Prüfdaten zählen als Fortschritt, solange die Grenze (VERIFY_CAP) nicht erreicht
    // ist – danach ist die Situation "ausgeschöpft" und wird zum Prüfbedarf (keine endlose Wiederholung).
    const checkData = info.checks ? info.checks.cells.filter((c) => !c.exhausted).length : 0;
    const progressed = gain.progress > 0 || gain.explored > 0 || gain.verified > 0 || gain.conflicts > 0 || gain.errors > 0 || gain.beliefs > 0 || checkData > 0 || (mode === 'random' && info.written > 0);
    if (progressed) this._resolveGeneral(ad);
    ad.cycles += 1;
    ad.stalls[mode] = progressed ? 0 : (ad.stalls[mode] || 0) + 1;
    if (progressed) for (const m of Object.keys(ad.stalls)) if (m !== mode && ad.stalls[m] >= STALL_LIMIT) ad.stalls[m] = STALL_LIMIT - 1; // anderen Modi neue Chance geben
    ad.history = [...ad.history, { at: this.agent.now(), mode, task: task.title, progress: after.status.progress, gain, progressed }].slice(-HISTORY);
    if (progressed) {
      ad.done = [{ at: this.agent.now(), mode, title: task.title, result: summarizeGain(gain, info) }, ...ad.done].slice(0, DONE_LIMIT);
    }

    // Gezielte Situationen ohne neue Daten zählen (unerreichbar in der Simulation?)
    if (mode === 'targeted') {
      for (const c of task.cells) {
        const t = ad.targets[c] || (ad.targets[c] = { attempts: 0, stale: 0 });
        t.attempts += 1;
        t.stale = info.explored && info.explored[c] > 0 ? 0 : t.stale + 1;
        if (t.stale >= TARGET_ATTEMPTS) this._addReview(ad, { cell: c, type: 'unreachable', text: `${cellLabel(c)}: In ${t.stale} gezielten Zyklen entstanden keine neuen Daten, obwohl die Situation laut Kartenrechnung erreichbar ist. Ursache unklar – bitte prüfen.` });
      }
    }
    // Ausgeschöpfte Prüfungen -> Prüfbedarf
    const s = await this.le.state(rk);
    for (const c of task.cells || []) {
      if (!this.le.exhausted(s, c)) continue;
      const isConflict = after.detail.conflicts.includes(c);
      const v = s.vchk[c];
      this._addReview(ad, { cell: c, type: isConflict ? 'conflict-unresolvable' : 'validation-failed', text: `${cellLabel(c)}: Nach ${(v ? v.rounds : 0).toLocaleString('de-CH')} Prüfrunden kein eindeutiges Ergebnis. ${v && v.exhausted ? v.exhausted.note : ''}`.trim() });
    }

    // Stillstandsursachen
    const signals = [];
    const recent = ad.history.slice(-STALL_LIMIT);
    if (recent.length >= STALL_LIMIT && recent.every((h) => h.gain.progress <= 0)) signals.push({ type: 'progress-flat', cause: `Fortschritt seit ${STALL_LIMIT} Zyklen unverändert bei ${after.status.progress} %.` });
    if (recent.length >= STALL_LIMIT && recent.every((h) => !h.progressed)) signals.push({ type: 'no-insights', cause: `In ${STALL_LIMIT} Zyklen (${[...new Set(recent.map((h) => LEARN_MODES[h.mode].short))].join(', ')}) keine neuen, überprüfbaren Erkenntnisse.` });
    if (after.status.errorCells.recurring.length) signals.push({ type: 'recurring-errors', cause: `Fehler nach erfolgreicher Prüfung erneut aufgetreten: ${after.status.errorCells.recurring.slice(0, 3).map(cellLabel).join(', ')}.` });
    if (after.detail.unreachable) signals.push({ type: 'unreachable', cause: `${after.detail.unreachable} Situation(en) mit diesen Regeln nicht erreichbar: ${Object.values(after.detail.unreachableReasons).slice(0, 2).join(' ')}` });
    const exh = this.openReviews(ad).filter((r) => r.type === 'conflict-unresolvable');
    if (exh.length) signals.push({ type: 'conflict-unresolvable', cause: `${exh.length} Widerspruch/Widersprüche trotz maximaler Prüfdaten nicht auflösbar.` });
    const vf = this.openReviews(ad).filter((r) => r.type === 'validation-failed');
    if (vf.length) signals.push({ type: 'validation-failed', cause: `${vf.length} Überprüfung(en) ohne eindeutiges Ergebnis.` });
    if (info.techErrors) signals.push({ type: 'technical', cause: `${info.techErrors} technische Fehler (z. B. Nachprüfung einer Runde fehlgeschlagen).` });
    const se = this.le.storageErrors || 0;
    if (se > (ad.storageErrorsSeen || 0)) { signals.push({ type: 'storage', cause: `Speichern im Brain ist ${se - (ad.storageErrorsSeen || 0)}× fehlgeschlagen${this.le.lastStorageError ? ` (${this.le.lastStorageError.message})` : ''}.` }); ad.storageErrorsSeen = se; }

    const stalled = (ad.stalls[mode] || 0) >= STALL_LIMIT;
    const main = stalled ? (signals.find((x) => x.type !== 'progress-flat' && x.type !== 'no-insights') || signals[0] || { type: 'progress-flat', cause: 'Kein messbarer Fortschritt.' }) : signals.find((x) => ['technical', 'storage', 'recurring-errors'].includes(x.type)) || null;
    if (main) {
      const entry = { ...main, label: STAGNATION_TYPES[main.type], mode, at: this.agent.now(), action: stalled ? `${LEARN_MODES[mode].label} pausiert, andere Methode wird gewählt.` : 'Beobachtet.' };
      ad.stagnation = entry;
      ad.stagnations = [entry, ...ad.stagnations.filter((x) => !(x.type === entry.type && x.mode === entry.mode))].slice(0, 12);
      await this._brainStagnation(rk, entry).catch(() => {});
      if (stalled) await this.agent.log.add(LOG_TYPES.KNOWLEDGE, `Lernstillstand erkannt (${entry.label}): ${entry.cause} ${entry.action}`, { mode, type: main.type });
    } else if (progressed) ad.stagnation = null;
    ad.signals = signals;
    await this._brainPlan(rk, ad, after).catch((err) => { this.le.storageErrors = (this.le.storageErrors || 0) + 1; console.warn(err); });
    await this.save(rk);
    return { progressed, gain, signals, stagnation: ad.stagnation };
  }

  /** Allgemeiner Prüfbedarf ("alle Methoden stagnieren") ist erledigt, sobald wieder Fortschritt entsteht. */
  _resolveGeneral(ad) {
    for (const r of ad.reviews) if (r.status === 'open' && !r.cell) { r.status = 'resolved'; r.resolvedAt = this.agent.now(); ad.reviewsChanged = true; }
  }

  /** Neue Trainingseinheit: Methoden erhalten wieder eine Chance (Stillstand gilt je Einheit). */
  async beginSession(rk) {
    const ad = await this.state(rk);
    ad.stalls = {};
    await this.save(rk);
  }

  _addReview(ad, { cell = null, type, text }) {
    const id = `${type}:${cell || '-'}`;
    const old = ad.reviews.find((r) => r.id === id);
    if (old) { if (old.status !== 'open') { old.status = 'open'; old.reopenedAt = this.agent.now(); } old.text = text; return; }
    ad.reviews.push({ id, cell, type, label: STAGNATION_TYPES[type] || type, text, at: this.agent.now(), status: 'open' });
    ad.reviewsChanged = true;
  }

  /** Prüfbedarf schliessen, sobald die Situation gelöst ist (z. B. neue Einschätzung überprüft). */
  async _resolveReviews(rk, ad, s) {
    let changed = false;
    for (const r of ad.reviews) {
      if (r.status !== 'open' || !r.cell) continue;
      const rec = await this.memory.get('situation', `tl-${rk}-${r.cell}`).catch(() => null);
      const solved = (r.type === 'unreachable' && s.cells[r.cell] && Object.values(s.cells[r.cell]).some((x) => x[0] >= 30))
        || (rec && rec.verification === VERIFICATION.VERIFIED)
        || ((r.type === 'conflict-unresolvable' || r.type === 'validation-failed') && !this.le.exhausted(s, r.cell));
      if (solved) { r.status = 'resolved'; r.resolvedAt = this.agent.now(); changed = true; }
    }
    // Allgemeiner Prüfbedarf: erledigt, wenn jede erreichbare Situation abgeschlossen ist.
    if (ad.reviews.some((r) => r.status === 'open' && !r.cell)) {
      const st = await this.le.status(rk, { reviews: [] });
      if (st.complete) { this._resolveGeneral(ad); changed = true; }
    }
    if (changed) { ad.reviewsChanged = true; await this.save(rk); }
  }

  // ---------- Brain-Integration ----------

  async _upsert(category, id, content, verification = VERIFICATION.UNVERIFIED) {
    const origin = { type: 'table', ref: 'yumeko-adaptive-learning', note: 'Adaptive Learning Engine' };
    const old = await this.memory.get(category, id);
    if (!old) return this.memory.add(category, { id, content, origin, verification });
    return this.memory.update(category, id, { content, history: false });
  }

  /** Lernplan: offene und abgeschlossene Lernaufgaben, Wissenslücken, Fehlerstatus. */
  async _brainPlan(rk, ad, an) {
    const rules = rulesFromKey(rk);
    const d = an.detail;
    const st = an.status;
    await this._upsert('insight', `tl-plan-${rk}`, {
      kind: 'learning-plan', table: true, rulesKey: rk, rulesLabel: rules.label,
      title: `Lernplan AI Table · ${rules.label}`,
      text: `Fortschritt ${st.progress} %${st.complete ? ' – Lernauftrag erfüllt' : ''}. Offen: ${d.missing.length} fehlende Situationen, ${d.unverified.length} ungeprüft, ${d.conflicts.length} Widersprüche, ${d.openErrors.length} ungelöste Fehler, ${this.openReviews(ad).length} Prüfbedarf. Aktueller Modus: ${ad.mode ? LEARN_MODES[ad.mode].label : '—'}.`,
      progress: st.progress, complete: st.complete, mode: ad.mode, task: ad.task,
      open: { missing: d.missing, unverified: d.unverified.length, conflicts: d.conflicts, errors: d.openErrors, reviews: this.openReviews(ad) },
      done: ad.done.slice(0, 10), engineVersion: ADAPTIVE_VERSION
    });
    await this._upsert('insight', `tl-gaps-${rk}`, {
      kind: 'knowledge-gap', table: true, rulesKey: rk, rulesLabel: rules.label,
      title: `Wissenslücken AI Table · ${rules.label}`,
      text: d.missing.length ? `${d.missing.length} erreichbare Situationen noch nicht erkundet: ${d.missing.slice(0, 6).map(cellLabel).join(', ')}${d.missing.length > 6 ? ' …' : ''}.` : `Keine Wissenslücken: alle ${d.reachable} erreichbaren Situationen erkundet. ${OUT_OF_SCOPE.reason}`,
      missing: d.missing, unreachable: d.unreachableReasons, outOfScope: OUT_OF_SCOPE
    });
    const e = st.errorCells;
    await this._upsert('correction', `tl-errors-${rk}`, {
      kind: 'error', table: true, rulesKey: rk, rulesLabel: rules.label,
      title: `Fehleranalyse AI Table · ${rules.label}`,
      text: `${st.errorsHistoric.toLocaleString('de-CH')} registrierte Fehlentscheidungen (historisch, bleiben dokumentiert) in ${e.open.length + e.corrected.length} Situationen: ${e.corrected.length} korrigiert, ${e.open.length} offen${e.recurring.length ? `, ${e.recurring.length} wiederkehrend` : ''}. Häufigste Ursache: Entscheidungen, die vor einem statistisch gesicherten Wechsel der Einschätzung getroffen wurden (Lernverzögerung); sie sind korrigiert, sobald die neue Einschätzung gilt oder überprüft ist.`,
      historic: st.errorsHistoric, open: e.open, corrected: e.corrected.length, recurring: e.recurring
    });
    for (const r of ad.reviews) {
      if (!ad.reviewsChanged) break;
      await this._upsert('insight', `tl-review-${rk}-${r.id.replace(/[^\w-]/g, '_')}`, { kind: 'review', table: true, rulesKey: rk, title: `Prüfbedarf: ${r.cell ? cellLabel(r.cell) : r.label}`, text: r.text, type: r.type, cell: r.cell, status: r.status, label: r.label });
    }
    ad.reviewsChanged = false;
  }

  async _brainStagnation(rk, entry) {
    const rules = rulesFromKey(rk);
    await this._upsert('insight', `tl-stag-${rk}-${entry.type}`, {
      kind: 'stagnation', table: true, rulesKey: rk, rulesLabel: rules.label,
      title: `Lernstillstand: ${entry.label}`, text: `${entry.cause} ${entry.action}`, type: entry.type, mode: entry.mode, at: entry.at
    });
  }

  // ---------- Anzeige und Yumeko Chat (Phase 11) ----------

  /** Kompakte Werte für den Learning Monitor. */
  async monitor(rk) {
    const ad = await this.state(rk);
    return {
      mode: ad.mode, modeLabel: ad.mode ? LEARN_MODES[ad.mode].label : null, task: ad.task, status: ad.status, reason: ad.reason,
      stagnation: ad.stagnation, reviews: this.openReviews(ad).length, cycles: ad.cycles, checkRounds: ad.checkRounds
    };
  }

  /**
   * Strukturierter Lernbericht für den geplanten Yumeko Chat (Phase 11). Nur echte Daten, keine
   * erfundenen Aussagen – der Chat soll daraus Antworten wie "Warum lernst du nicht weiter?" bilden.
   */
  async report(rk) {
    const ad = await this.state(rk);
    const an = await this.analyze(rk);
    const d = an.detail;
    return {
      rulesKey: rk, rulesLabel: rulesFromKey(rk).label, at: this.agent.now(),
      progress: an.status.progress, complete: an.status.complete,
      meaning: '100 % bedeutet: Lernauftrag erfüllt (alle erreichbaren Situationen erkundet und unabhängig überprüft) – keine Gewinngarantie.',
      counts: { reachable: d.reachable, explored: d.explored, verified: d.verified, missing: d.missing.length, unverified: d.unverified.length, conflicts: d.conflicts.length, errorsOpen: an.status.errorsOpen, errorsCorrected: an.status.errorsCorrected, errorsHistoric: an.status.errorsHistoric, unreachable: d.unreachable },
      mode: ad.mode, task: ad.task, status: ad.status, reason: ad.reason,
      stagnation: ad.stagnation, stagnations: ad.stagnations, signals: ad.signals || [],
      openReviews: this.openReviews(ad), recentTasks: ad.done.slice(0, 10), next: this.choose(an, ad),
      unreachableReasons: d.unreachableReasons, outOfScope: OUT_OF_SCOPE
    };
  }
}

function summarizeGain(g, info) {
  const parts = [];
  if (g.explored > 0) parts.push(`${g.explored} Situation(en) erkundet`);
  if (g.verified > 0) parts.push(`${g.verified} überprüft`);
  if (g.conflicts > 0) parts.push(`${g.conflicts} Widerspruch/Widersprüche gelöst`);
  if (g.errors > 0) parts.push(`${g.errors} Fehler korrigiert`);
  if (g.beliefs > 0) parts.push(`${g.beliefs} Einschätzung(en) korrigiert`);
  if (!parts.length && info.written) parts.push(`${info.written} Erkenntnis(se) aktualisiert`);
  return parts.join(', ') || 'Daten gesammelt';
}

export function installAdaptiveLearning(agent) {
  if (agent.adaptive) return agent.adaptive;
  agent.adaptive = new AdaptiveLearning(agent);
  return agent.adaptive;
}
