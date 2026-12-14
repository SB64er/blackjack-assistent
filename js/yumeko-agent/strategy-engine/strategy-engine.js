// Yumeko › Strategy Engine (Phase 7) und Profilverwaltung (Phase 8).
//
// Yumeko entwickelt ihre Simulationsstrategien AUSSCHLIESSLICH aus ihrem eigenen Wissen:
// den Einschätzungen der Learning Engine (aus tatsächlich gespielten Händen) und deren
// unabhängiger Überprüfung. Es wird keine vorgefertigte Strategie übernommen.
//
// Ablauf "Strategie entwickeln" (Aufgabe strategie.entwickeln):
//   1. Analyzing:  Wissen prüfen – jede Situation muss erkundet sein (sonst: Wissenslücken melden).
//   2. Kandidat:   Entscheidungstabelle aus Yumekos Einschätzungen, neue Strategieversion.
//   3. Reviewing:  unabhängiger Test (eigene Startwerte, getrennt vom Training), Schwachstellen,
//                  gepaarter Vergleich mit der letzten überprüften Version.
//   4. Bewertung:  Verified nur bei vollständiger Abdeckung, ausreichend überprüften Situationen
//                  (gewichtet nach Häufigkeit), kleiner Unsicherheit und ohne signifikante
//                  Verschlechterung. Sonst Unverified (mehr Prüfung nötig) oder Rejected.
// Keine Gewinngarantie: Ergebnisse sind Simulationswerte mit statistischer Unsicherheit.
import { Emitter } from '../../core/events.js';
import { VERIFICATION } from '../memory.js';
import { STATES } from '../state-manager.js';
import { LOG_TYPES } from '../activity-log.js';
import { REQUIRED_CELLS, ALL_CELLS, rulesFromKey, seedFrom, cellLabel, ACTION_DE, twoCardPossible } from '../table/blackjack-sim.js';
import { coverage, gaps } from '../learning/action-stats.js';
import { summarize } from './strategy-test.js';
import { PROFILE_CATEGORY } from '../strategy-storage.js';

export const TASK_DEVELOP = 'strategie.entwickeln';
export const TASK_REVIEW = 'strategie.pruefen';
export const STRATEGY_ENGINE_VERSION = '1.0.0';
export const ORIGIN = Object.freeze({ type: 'brain', ref: 'yumeko-strategy-engine', note: 'Strategy Engine' });
export const TEST_ROUNDS = 40000;
export const TEST_CHUNK = 5000;
export const COMPARE_ROUNDS = 20000;
export const CRITERIA = Object.freeze({ coverage: 1, verifiedShare: 0.75, conflictShare: 0.02, ciHalf: 0.03, minRounds: TEST_ROUNDS });

const pct = (x) => `${(Math.round(x * 1000) / 10).toFixed(1).replace('.', ',')} %`;
const ev = (x) => `${x >= 0 ? '+' : ''}${x.toFixed(4).replace('.', ',')}`;
function abortError() { const e = new Error('Abgebrochen'); e.name = 'AbortError'; return e; }

/** Entscheidungstabelle aus Einschätzungen. */
export function decisionsFrom(beliefs) {
  const out = {};
  for (const c of ALL_CELLS) if (beliefs[c]) out[c] = { a: beliefs[c].a, a2: beliefs[c].a2 || beliefs[c].a };
  return out;
}

/** Unterschiede zweier Entscheidungstabellen. */
export function diffDecisions(a, b) {
  const out = [];
  for (const c of ALL_CELLS) {
    const x = a[c], y = b[c];
    if (!x && !y) continue;
    if (!x || !y || x.a !== y.a || x.a2 !== y.a2) out.push({ cell: c, label: cellLabel(c), a: x || null, b: y || null });
  }
  return out;
}

function nextVersion(list) {
  const nums = list.map((p) => String(p.content.strategyVersion || '1.0.0').split('.').map(Number));
  if (!nums.length) return '1.0.0';
  nums.sort((x, y) => y[0] - x[0] || y[1] - x[1] || y[2] - x[2]);
  return `${nums[0][0]}.${nums[0][1] + 1}.0`;
}

export class StrategyEngine extends Emitter {
  constructor(agent, { testRounds = TEST_ROUNDS, chunk = TEST_CHUNK, compareRounds = COMPARE_ROUNDS, criteria = CRITERIA } = {}) {
    super();
    this.agent = agent;
    this.testRounds = testRounds;
    this.chunk = chunk;
    this.compareRounds = compareRounds;
    this.criteria = { ...criteria, minRounds: Math.min(criteria.minRounds, testRounds) };
    this.live = { running: false, step: null };
    this.lastNote = null;
  }

  modules() {
    return [
      { id: 'strategie-entwickeln', area: 'brain', version: STRATEGY_ENGINE_VERSION, title: 'Strategie entwickeln', taskTypes: [TASK_DEVELOP], workState: STATES.ANALYZING, worker: true, run: (t, api) => this.runDevelop(t, api) },
      { id: 'strategie-pruefen', area: 'brain', version: STRATEGY_ENGINE_VERSION, title: 'Strategieprofil überprüfen', taskTypes: [TASK_REVIEW], workState: STATES.REVIEWING, worker: true, run: (t, api) => this.runReview(t, api) }
    ];
  }

  get memory() { return this.agent.memory; }
  get storage() { return this.agent.strategies; }

  async openTask() {
    if (!this.agent.tasks) return null;
    return (await this.agent.tasks.open()).find((t) => t.type === TASK_DEVELOP || t.type === TASK_REVIEW) || null;
  }

  async lineOf(rk) { return this.storage.line(rk); }

  /** Kann für diese Regeln eine Strategie entwickelt werden? */
  async readiness(rk) {
    const s = await this.agent.learningEngine.state(rk);
    const cov = coverage(s.cells, REQUIRED_CELLS);
    const missing = REQUIRED_CELLS.filter((c) => !s.beliefs[c]);
    return { ok: cov.done === cov.total && !missing.length, coverage: cov, missing, gaps: gaps(s.cells, REQUIRED_CELLS, { limit: 10 }) };
  }

  /** Strategieentwicklung anfordern (Benutzer oder automatisch). */
  async develop(rk, { auto = false } = {}) {
    if (await this.openTask()) return { started: false, reason: 'Es läuft bereits eine Strategieaufgabe.' };
    const ready = await this.readiness(rk);
    if (!ready.ok) {
      const reason = `Noch keine Strategie möglich: ${ready.coverage.total - ready.coverage.done} von ${ready.coverage.total} Situationen sind noch nicht ausreichend erkundet${ready.gaps.length ? ` (z. B. ${ready.gaps.slice(0, 3).map((g) => g.label).join(', ')})` : ''}. Weiter im AI Table trainieren (Learning oder Scenario).`;
      this.lastNote = reason;
      if (!auto) await this.agent.log.add(LOG_TYPES.STRATEGY, reason);
      this.emit('change');
      return { started: false, reason };
    }
    if (this.agent.state.state === STATES.ERROR) await this.agent.clearError();
    await this.agent.tasks.create({ type: TASK_DEVELOP, title: `Strategie entwickeln (${rulesFromKey(rk).label})`, input: { rulesKey: rk, auto } });
    return { started: true };
  }

  /** Automatisch: nur wenn vollständig erkundet und sich das Wissen seit der letzten Version verändert hat. */
  async maybeDevelop(rk) {
    if (await this.openTask()) return false;
    const ready = await this.readiness(rk);
    if (!ready.ok) return false;
    const s = await this.agent.learningEngine.state(rk);
    const line = await this.lineOf(rk);
    const latest = line[0];
    if (latest && !diffDecisions(decisionsFrom(s.beliefs), latest.content.decisions).length) {
      // Gleiche Entscheidungen: nur erneut bewerten, wenn inzwischen mehr Situationen überprüft sind.
      const st = await this.agent.learningEngine.status(rk);
      if (latest.verification !== VERIFICATION.VERIFIED && !latest.content.disabled && st.verified > (latest.content.basis ? latest.content.basis.verified : 0)) {
        await this.agent.tasks.create({ type: TASK_REVIEW, title: `Strategieprofil überprüfen (${latest.content.name})`, input: { profileId: latest.id, auto: true } });
        return true;
      }
      return false;
    }
    const r = await this.develop(rk, { auto: true });
    return r.started;
  }

  /** Bestehendes Profil erneut überprüfen (neuer unabhängiger Test, aktueller Prüfstand). */
  async review(profileId) {
    if (await this.openTask()) return false;
    const p = await this.storage.get(profileId);
    if (!p) return false;
    if (this.agent.state.state === STATES.ERROR) await this.agent.clearError();
    await this.agent.tasks.create({ type: TASK_REVIEW, title: `Strategieprofil überprüfen (${p.content.name})`, input: { profileId } });
    return true;
  }

  // ---------- Aufgaben ----------

  async runDevelop(task, api) {
    const rk = task.input.rulesKey;
    const rules = rulesFromKey(rk);
    this.live = { running: true, step: 'Wissen analysieren' };
    this.emit('change');
    try {
      const cp = task.checkpoint || {};
      let id = cp.profileId || null;
      if (!id) {
        const ready = await this.readiness(rk);
        if (!ready.ok) return { created: false, reason: 'Wissenslücken' };
        const s = await this.agent.learningEngine.state(rk);
        const decisions = decisionsFrom(s.beliefs);
        const line = await this.lineOf(rk);
        const latest = line[0] || null;
        if (latest && !diffDecisions(decisions, latest.content.decisions).length) return { created: false, reason: 'Keine neue Erkenntnis seit der letzten Version.' };
        const st = await this.agent.learningEngine.status(rk);
        const situationIds = REQUIRED_CELLS.map((c) => `tl-${rk}-${c}`);
        const sources = await this._sourcesFor(situationIds);
        const version = nextVersion(line);
        const prevVerified = line.find((p) => p.verification === VERIFICATION.VERIFIED && !p.content.disabled) || null;
        const content = {
          name: `Yumeko ${rules.label} v${version}`,
          strategyVersion: version,
          rulesKey: rk,
          rules: { decks: rules.decks, soft17: rules.soft17, payout: rules.payout, das: rules.das, peek: true, maxSplits: 1, label: rules.label },
          decks: [rules.decks],
          decisions,
          knowledgeIds: situationIds,
          sourceIds: sources,
          experiences: { trainingRounds: s.rounds, decisions: s.decisions, explored: st.coverage.done },
          basis: { verified: st.verified, conflicts: st.conflicts, beliefs: st.beliefs },
          simulations: [],
          basedOn: latest ? latest.id : null,
          changes: latest ? diffDecisions(decisions, latest.content.decisions).map((d) => ({ cell: d.cell, label: d.label, from: d.b, to: d.a })) : [],
          compareTo: prevVerified ? prevVerified.id : null,
          limitations: this._limitations(rules),
          createdBy: STRATEGY_ENGINE_VERSION,
          active: false, disabled: false
        };
        const rec = await this.storage.save(content, { ...ORIGIN });
        id = rec.id;
        await api.checkpoint({ profileId: id, done: 0, acc: null });
        await api.log.add(LOG_TYPES.STRATEGY, `Strategiekandidat erstellt: ${content.name} (${content.changes.length} Änderungen gegenüber der Vorversion).`, { profileId: id });
      }
      return await this._testAndJudge(id, task, api);
    } finally {
      this.live = { running: false, step: null };
      this.emit('change');
    }
  }

  async runReview(task, api) {
    this.live = { running: true, step: 'Profil überprüfen' };
    this.emit('change');
    try { return await this._testAndJudge(task.input.profileId, task, api); } finally { this.live = { running: false, step: null }; this.emit('change'); }
  }

  async _sourcesFor(ids) {
    const out = new Set();
    const brain = this.agent.brain;
    if (!brain) return [];
    for (const id of ids) {
      for (const l of await brain.linksOf(id)) {
        const other = l.from === id ? l.to : l.from;
        if (/^st-/.test(other)) {
          const r = await brain.find(other);
          for (const s of (r && r.content && r.content.sources) || []) if (s.id) out.add(s.id);
        }
      }
    }
    return [...out];
  }

  _limitations(rules) {
    return [
      `Gilt nur für die Tischregeln ${rules.label} (Dealer-Peek, Teilen einmal, keine Versicherung, kein Aufgeben).`,
      'Simulationsstrategie mit festem Einsatz; keine Kartenzählung und keine Einsatzsteuerung.',
      'Alle Ergebnisse sind Simulationswerte mit statistischer Unsicherheit – keine Gewinngarantie. Auch eine gute Strategie verliert langfristig, wenn der Erwartungswert negativ ist.',
      'Nur für virtuelle Trainingseinheiten am AI Table bestimmt, nicht für Echtgeld.'
    ];
  }

  /** Unabhängiger Test + Schwachstellen + Vergleich + Bewertung. */
  async _testAndJudge(id, task, api) {
    const p0 = await this.storage.get(id);
    if (!p0) throw new Error('Strategieprofil nicht gefunden.');
    const rk = p0.content.rulesKey;
    const rules = rulesFromKey(rk);
    await this._state(api, STATES.REVIEWING);
    this.live.step = 'Unabhängiger Test';
    this.emit('change');
    const cp = task.checkpoint || {};
    const runNo = cp.runNo != null ? cp.runNo : (p0.content.simulations || []).filter((x) => x.kind === 'independent-test').length;
    let done = cp.done || 0;
    let acc = cp.acc || { rounds: 0, hands: 0, win: 0, loss: 0, bust: 0, push: 0, blackjack: 0, doubles: 0, splits: 0, sum: 0, sumSq: 0, decisions: 0, cells: {} };
    const chunks = Math.ceil(this.testRounds / this.chunk);
    for (; done < chunks; done++) {
      if (api.signal.aborted) throw abortError();
      const r = await this.agent.workers.run('strategy.test', { rules, decisions: p0.content.decisions, rounds: Math.min(this.chunk, this.testRounds - done * this.chunk), seed: seedFrom(`test|${id}|${runNo}|${done}`), name: p0.content.name });
      if (api.signal.aborted) throw abortError();
      for (const k of ['rounds', 'hands', 'win', 'loss', 'bust', 'push', 'blackjack', 'doubles', 'splits', 'sum', 'sumSq', 'decisions']) acc[k] += r.stats[k] || 0;
      for (const [c, acts] of Object.entries(r.cells)) {
        const t = acc.cells[c] || (acc.cells[c] = {});
        for (const [a, v] of Object.entries(acts)) { const x = t[a] || (t[a] = [0, 0, 0]); x[0] += v[0]; x[1] += v[1]; x[2] += v[2]; }
      }
      await api.checkpoint({ profileId: id, done: done + 1, acc, runNo });
      await api.progress(Math.round(((done + 1) / chunks) * 70));
    }
    const sum = summarize(acc);
    // Schwachstellen und Prüfstand der verwendeten Situationen (gewichtet nach Häufigkeit im Test)
    this.live.step = 'Schwachstellen erkennen';
    this.emit('change');
    const recs = new Map((await this.memory.list('situation')).filter((r) => r.content && r.content.rulesKey === rk).map((r) => [r.content.cell, r]));
    let visits = 0, verifiedW = 0, conflictW = 0;
    const weak = [];
    const visitOf = (c) => Object.values(acc.cells[c] || {}).reduce((s, a) => s + a[0], 0);
    for (const c of REQUIRED_CELLS) {
      const v = visitOf(c);
      visits += v;
      const rec = recs.get(c);
      const d = p0.content.decisions[c];
      const matches = rec && rec.content.belief && d && rec.content.belief.a === d.a && (rec.content.belief.a2 || rec.content.belief.a) === d.a2;
      if (rec && matches && rec.verification === VERIFICATION.VERIFIED) verifiedW += v;
      else if (rec && rec.verification === VERIFICATION.CONFLICT) { conflictW += v; weak.push({ cell: c, label: cellLabel(c), share: v, why: 'Widerspruch bei der unabhängigen Prüfung' }); }
      else weak.push({ cell: c, label: cellLabel(c), share: v, why: rec ? (matches ? 'Noch nicht unabhängig überprüft' : 'Einschätzung hat sich seit dieser Version geändert') : 'Kein Erfahrungseintrag' });
      // Test widerspricht Trainingsschätzung deutlich?
      const tr = rec && rec.content.actions && d ? rec.content.actions[d.a] : null;
      const te = acc.cells[c] && acc.cells[c][d ? d.a : 'stand'];
      if (tr && te && te[0] >= 150 && tr.n >= 150) {
        const m = te[1] / te[0];
        const s2 = Math.sqrt(Math.max(0, (te[2] - te[0] * m * m) / (te[0] - 1))) / Math.sqrt(te[0]);
        const dz = (m - tr.mean) / Math.sqrt(s2 * s2 + (tr.se || 0) ** 2);
        if (Math.abs(dz) >= 3) weak.push({ cell: c, label: cellLabel(c), share: v, why: `Test (${ev(m)}) weicht vom Training (${ev(tr.mean)}) ab` });
      }
    }
    weak.sort((a, b) => b.share - a.share);
    const verifiedShare = visits ? verifiedW / visits : 0;
    const conflictShare = visits ? conflictW / visits : 0;
    // Vergleich mit der letzten überprüften Version (gleiche Karten für beide)
    let cmp = null;
    const prevId = p0.content.compareTo;
    if (prevId && prevId !== id) {
      const prev = await this.storage.get(prevId);
      if (prev && prev.content.rulesKey === rk) {
        this.live.step = 'Mit Vorversion vergleichen';
        this.emit('change');
        cmp = await this.agent.workers.run('strategy.compare', { rules, decisionsA: p0.content.decisions, decisionsB: prev.content.decisions, rounds: this.compareRounds, seed: seedFrom(`compare|${id}|${prevId}|${runNo}`) });
        cmp = { ...cmp, against: prevId, againstName: prev.content.name };
      }
    }
    await api.progress(90);
    if (api.signal.aborted) throw abortError();
    // Bewertung (nicht allein nach Gewinnrate)
    const crit = this.criteria;
    const reasons = [];
    const cov = REQUIRED_CELLS.filter((c) => p0.content.decisions[c]).length / REQUIRED_CELLS.length;
    const ciHalf = sum.se != null ? 1.96 * sum.se : Infinity;
    if (cov < crit.coverage) reasons.push(`Nur ${pct(cov)} der Situationen entschieden.`);
    if (acc.rounds < crit.minRounds) reasons.push(`Zu kleine Teststichprobe (${acc.rounds} Runden).`);
    if (ciHalf > crit.ciHalf) reasons.push(`Unsicherheit zu gross (±${ciHalf.toFixed(3)}).`);
    if (verifiedShare < crit.verifiedShare) reasons.push(`Erst ${pct(verifiedShare)} der gespielten Entscheidungen beruhen auf unabhängig überprüftem Wissen (nötig: ${pct(crit.verifiedShare)}).`);
    if (conflictShare > crit.conflictShare) reasons.push(`${pct(conflictShare)} der Entscheidungen betreffen Situationen mit Widerspruch.`);
    const worse = cmp && cmp.z <= -2;
    if (worse) reasons.push(`Signifikant schlechter als ${cmp.againstName} (Δ ${ev(cmp.diff)} je Runde, z=${cmp.z.toFixed(1)}).`);
    let status;
    if (worse || cov < crit.coverage) status = VERIFICATION.REJECTED;
    else if (reasons.length) status = VERIFICATION.UNVERIFIED;
    else status = VERIFICATION.VERIFIED;
    const test = {
      kind: 'independent-test', at: this.agent.now(), run: runNo, rounds: acc.rounds, seedSpace: `test|${id}|${runNo}`, ...sum,
      decisions: acc.decisions, verifiedShare, conflictShare, ciHalf
    };
    const st = await this.agent.learningEngine.status(rk);
    const cur = await this.storage.get(id);
    const content = {
      ...cur.content,
      simulations: [...(cur.content.simulations || []), test].slice(-10),
      tests: { ...test, compare: cmp },
      weaknesses: weak.slice(0, 12).map((w) => ({ ...w, share: visits ? w.share / visits : 0 })),
      verdict: { status, reasons, criteria: crit, at: this.agent.now() },
      basis: { verified: st.verified, conflicts: st.conflicts, beliefs: st.beliefs },
      coverage: cov, verifiedShare, conflictShare
    };
    await this._state(api, STATES.SAVING);
    const note = status === VERIFICATION.VERIFIED
      ? `Überprüft: unabhängiger Test mit ${acc.rounds.toLocaleString('de-CH')} Runden, Erwartungswert ${ev(sum.ev)} je Runde (95 %: ${ev(sum.ci[0])} bis ${ev(sum.ci[1])}), ${pct(verifiedShare)} der Entscheidungen unabhängig überprüft${cmp ? `, gegenüber ${cmp.againstName}: Δ ${ev(cmp.diff)} (z=${cmp.z.toFixed(1)})` : ''}. Keine Gewinngarantie.`
      : `${status === VERIFICATION.REJECTED ? 'Abgelehnt' : 'Noch nicht überprüft'}: ${reasons.join(' ')}`;
    if (status === VERIFICATION.VERIFIED) await this.agent.brain.setVerification(PROFILE_CATEGORY, id, status, { content, evidence: { method: 'strategy-test', note, rounds: acc.rounds }, reason: note, by: 'strategy-engine' });
    else await this.agent.brain.setVerification(PROFILE_CATEGORY, id, status, { content: { ...content, disabled: status === VERIFICATION.REJECTED ? true : content.disabled, active: status === VERIFICATION.REJECTED ? false : content.active }, reason: note, by: 'strategy-engine' });
    // Erkenntnis im Brain
    await this.memory.add('insight', { content: { kind: 'strategy-test', title: `Strategietest ${cur.content.name}`, text: note, profileId: id, rulesKey: rk, test }, origin: { ...ORIGIN }, verification: status === VERIFICATION.VERIFIED ? VERIFICATION.VERIFIED : VERIFICATION.UNVERIFIED }).catch(() => {});
    if (this.agent.brain) await this.agent.brain.link(id, `tl-sum-${rk}`, 'derived', 'Strategie aus dem Lernstand dieser Tischregeln entwickelt');
    await api.log.add(LOG_TYPES.STRATEGY, `${cur.content.name}: ${note}`, { profileId: id, status });
    this.lastNote = note;
    return { profileId: id, status, ev: sum.ev, verifiedShare };
  }

  async _state(api, s) { try { await api.setState(s); } catch { /* Zustand bereits passend */ } }

  /** Ergebnis einer Strategy-Test-Einheit am AI Table am Profil vermerken (Testdaten, getrennt). */
  async recordTableTest(profileId, sess) {
    const p = await this.storage.get(profileId);
    if (!p) return;
    const s = sess.stats;
    const entry = { kind: 'table-test', at: this.agent.now(), rounds: sess.rounds, hands: s.hands, win: s.win, loss: s.loss, bust: s.bust, push: s.push, net: s.net, capital: sess.capital, credit: sess.credit, winRate: s.hands ? s.win / s.hands : 0 };
    await this.memory.update(PROFILE_CATEGORY, profileId, { content: { ...p.content, simulations: [...(p.content.simulations || []), entry].slice(-10) }, history: false });
  }

  // ---------- Profilverwaltung (Phase 8) ----------

  /** Zwei Versionen vergleichen: Entscheidungen und Testergebnisse. */
  async compareVersions(idA, idB) {
    const [a, b] = await Promise.all([this.storage.get(idA), this.storage.get(idB)]);
    if (!a || !b) throw new Error('Version nicht gefunden.');
    const diff = diffDecisions(a.content.decisions, b.content.decisions);
    const ta = a.content.tests, tb = b.content.tests;
    let evDiff = null;
    if (ta && tb && ta.se != null && tb.se != null) {
      const d = ta.ev - tb.ev;
      const se = Math.sqrt(ta.se ** 2 + tb.se ** 2);
      evDiff = { diff: d, se, z: se ? d / se : 0, verdict: Math.abs(d / se) < 2 ? 'Kein statistisch gesicherter Unterschied' : (d > 0 ? `${a.content.name} besser` : `${b.content.name} besser`) };
    }
    return {
      a: { id: a.id, name: a.content.name, version: a.content.strategyVersion, verification: a.verification, ev: ta ? ta.ev : null, ci: ta ? ta.ci : null },
      b: { id: b.id, name: b.content.name, version: b.content.strategyVersion, verification: b.verification, ev: tb ? tb.ev : null, ci: tb ? tb.ci : null },
      sameRules: a.content.rulesKey === b.content.rulesKey,
      changes: diff.map((d) => ({ cell: d.cell, label: d.label, a: d.a ? describe(d.a, d.cell) : '—', b: d.b ? describe(d.b, d.cell) : '—' })),
      evDiff
    };
  }

  /** Frühere Version wiederherstellen: neue Version mit denselben Entscheidungen und Testergebnissen. */
  async restore(id) {
    const old = await this.storage.get(id);
    if (!old) throw new Error('Version nicht gefunden.');
    const line = await this.lineOf(old.content.rulesKey);
    const version = nextVersion(line);
    const rules = rulesFromKey(old.content.rulesKey);
    const content = { ...old.content, name: `Yumeko ${rules.label} v${version}`, strategyVersion: version, restoredFrom: id, basedOn: line[0] ? line[0].id : null, changes: [], active: false, disabled: false };
    const rec = await this.storage.save(content, { ...ORIGIN, note: `Wiederhergestellt aus ${old.content.name}` });
    if (old.verification === VERIFICATION.VERIFIED && !old.content.disabled) {
      await this.agent.brain.setVerification(PROFILE_CATEGORY, rec.id, VERIFICATION.VERIFIED, { evidence: { method: 'strategy-test', note: `Übernommen von ${old.content.name}: identische Entscheidungen, identische Regeln, gleiche unabhängige Testergebnisse.` }, reason: `Wiederhergestellt aus ${old.content.name}`, by: 'strategy-engine' });
    } else if (old.verification !== VERIFICATION.NEW) {
      await this.agent.brain.setVerification(PROFILE_CATEGORY, rec.id, VERIFICATION.UNVERIFIED, { reason: `Wiederhergestellt aus ${old.content.name} – muss überprüft werden`, by: 'strategy-engine' });
    }
    await this.agent.log.add(LOG_TYPES.STRATEGY, `Version ${old.content.name} als ${content.name} wiederhergestellt.`, { from: id, to: rec.id });
    return this.storage.get(rec.id);
  }

  /** Ungültiges oder fehlerhaftes Profil deaktivieren (bleibt zur Nachvollziehbarkeit gespeichert). */
  async disable(id, reason = 'Vom Benutzer deaktiviert') {
    const p = await this.storage.get(id);
    if (!p) return null;
    const content = { ...p.content, disabled: true, active: false, disabledReason: reason, disabledAt: this.agent.now() };
    await this.agent.brain.setVerification(PROFILE_CATEGORY, id, VERIFICATION.REJECTED, { content, reason, by: 'user' });
    await this.agent.log.add(LOG_TYPES.STRATEGY, `Strategieprofil deaktiviert: ${p.content.name} (${reason}).`);
    return this.storage.get(id);
  }
}

function describe(d, cell) {
  const two = twoCardPossible(cell.split(':')[0]);
  return two && d.a2 && d.a2 !== d.a ? `${ACTION_DE[d.a]} / ab 3 Karten ${ACTION_DE[d.a2]}` : ACTION_DE[d.a];
}

export function installStrategyEngine(agent, opts) {
  if (agent.strategyEngine) return agent.strategyEngine;
  const se = new StrategyEngine(agent, opts);
  agent.strategyEngine = se;
  for (const m of se.modules()) agent.learning.register(m);
  se.on('change', () => agent.requestRefresh());
  return se;
}
