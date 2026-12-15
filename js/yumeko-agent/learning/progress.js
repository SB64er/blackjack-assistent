// Yumeko › Learning Engine › Fortschrittsberechnung (Phase 10).
//
// Lernauftrag des AI Table je Regelkombination: alle 360 Situationen (ohne Hart 4, siehe
// reachability.js). Eine Situation ist ABGESCHLOSSEN, wenn
//   1. sie erkundet ist (jede erlaubte Aktion mindestens MIN_TRY-mal gespielt),
//   2. Yumeko eine Einschätzung hat,
//   3. diese Einschätzung unabhängig überprüft ist (Status "verified"),
//   4. kein offener Widerspruch und kein aktuell ungelöster Fehler vorliegt,
//   5. kein offener Prüfbedarf (nicht selbstständig lösbares Problem) für sie gespeichert ist.
//
// Fortschritt = Σ je erreichbarer Situation (50 % erkundet + 50 % abgeschlossen) / Anzahl.
// Die Gewichte entsprechen der bisherigen Anzeige (50 % Abdeckung + 50 % Überprüfung), damit
// der bisherige Stand nicht springt. 100 % erscheint NUR, wenn jede Situation abgeschlossen ist;
// sonst höchstens 99 %. Historische, bereits korrigierte Fehler bleiben dokumentiert, blockieren
// den Abschluss aber nicht. Unerreichbare Situationen zählen nur dann nicht mit, wenn
// reachability.js mit einer Begründung belegt, dass es keine Kartenfolge für sie gibt.
// 100 % bedeutet: Lernauftrag erfüllt – nicht 100 % Gewinnrate und keine Garantie für Ergebnisse.
import { VERIFICATION } from '../memory.js';
import { N } from '../table/blackjack-sim.js';
import { actionSets, beliefSource, rank, compare, Z_SIGNIFICANT, MIN_SWITCH } from './action-stats.js';

/**
 * @param {object} p
 * @param {string[]} p.required          Situationen des Lernauftrags
 * @param {{reachable:string[], unreachable:string[], reasons:object}} p.reach
 * @param {(cell:string)=>boolean} p.isExplored
 * @param {Map<string,string>} p.records  Situation -> Prüfstatus
 * @param {object} p.beliefs
 * @param {string[]} p.openErrors        Situationen mit aktuell ungelöstem Fehler
 * @param {Array<{cell?:string}>} p.reviews  offener Prüfbedarf
 */
export function computeProgress({ required, reach, isExplored, records, beliefs, openErrors = [], reviews = [] }) {
  const reachable = new Set(reach.reachable);
  const errSet = new Set(openErrors);
  const reviewCells = new Set(reviews.filter((r) => r.cell).map((r) => r.cell));
  const out = {
    total: required.length, reachable: 0, unreachable: reach.unreachable.length, unreachableReasons: reach.reasons || {},
    explored: 0, missing: [], withBelief: 0, verified: 0, unverified: [], conflicts: [], openErrors: [], blocked: [], done: 0,
    percent: 0, complete: false, generalReviews: reviews.filter((r) => !r.cell).length
  };
  let score = 0;
  for (const c of required) {
    if (!reachable.has(c)) continue;
    out.reachable += 1;
    const ex = isExplored(c);
    if (!ex) { out.missing.push(c); continue; }
    out.explored += 1;
    score += 0.5;
    if (!beliefs[c]) { out.unverified.push(c); continue; }
    out.withBelief += 1;
    const st = records.get(c);
    if (st === VERIFICATION.CONFLICT) out.conflicts.push(c);
    if (st === VERIFICATION.VERIFIED) out.verified += 1;
    else if (st !== VERIFICATION.CONFLICT) out.unverified.push(c);
    if (errSet.has(c)) out.openErrors.push(c);
    if (reviewCells.has(c)) out.blocked.push(c);
    if (st === VERIFICATION.VERIFIED && !errSet.has(c) && !reviewCells.has(c)) { out.done += 1; score += 0.5; }
  }
  out.complete = out.reachable > 0 && out.done === out.reachable && out.generalReviews === 0;
  const pct = out.reachable ? Math.floor((100 * score) / out.reachable) : 0;
  out.percent = out.complete ? 100 : Math.min(99, pct);
  return out;
}

/**
 * Fehler unterscheiden (Phase 10): Ein registrierter Fehler bedeutet, dass bei einer Entscheidung
 * eine andere Aktion nachweislich besser war. Er gilt als KORRIGIERT (historisch), wenn
 *  - die Situation danach unabhängig überprüft wurde, oder
 *  - Yumekos aktuelle Einschätzung nach ihren eigenen Daten nicht mehr nachweislich schlechter ist.
 * Sonst ist er OFFEN. Wiederkehrend = nach einer Überprüfung erneut aufgetreten.
 */
export function errorStatus(s, records) {
  const open = [], corrected = [], recurring = [];
  for (const [cell, n] of Object.entries(s.errorCells || {})) {
    if (!n) continue;
    const at = s.errorAt && s.errorAt[cell];
    const chk = s.checks && s.checks[cell];
    const verifiedAfter = records.get(cell) === VERIFICATION.VERIFIED && (!at || (chk && chk.result === 'verified' && chk.at >= at));
    if (records.get(cell) === VERIFICATION.VERIFIED && at && chk && chk.result === 'verified' && chk.at < at) recurring.push(cell);
    if (verifiedAfter || !dominated(s, cell)) corrected.push(cell);
    else open.push(cell);
  }
  return { open, corrected, recurring };
}

/** Ist eine aktuelle Einschätzung nach Yumekos Daten nachweislich schlechter als eine andere Aktion? */
export function dominated(s, cell) {
  const b = s.beliefs && s.beliefs[cell];
  if (!b) return false;
  const sets = actionSets(cell);
  for (const k of ['a', 'a2']) {
    if (!b[k]) continue;
    const st = beliefSource(cell, k, s.cells[cell], s.two, s.multi).st;
    const r = rank(st, sets[k]);
    if (!r || r.best === b[k] || !N(st[b[k]])) continue;
    const c = compare(st[r.best], st[b[k]]);
    if (c.z >= Z_SIGNIFICANT && N(st[r.best]) >= MIN_SWITCH && N(st[b[k]]) >= MIN_SWITCH) return true;
  }
  return false;
}
