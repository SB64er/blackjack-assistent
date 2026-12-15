// Yumeko › AI Table › Erreichbarkeit von Spielsituationen (Phase 10).
//
// Prüft für jede Situation des Lernauftrags, ob sie unter den gewählten Tischregeln tatsächlich
// entstehen kann – nachvollziehbar über konkrete Startkarten (Kartenwerte) und den Kartenvorrat
// des Schuhs (je Wert 4 × Decks, Zehnwerte 16 × Decks; die offene Dealerkarte zählt mit).
// Eine Situation gilt nur dann als unerreichbar, wenn es KEINE gültige Kartenfolge gibt.
// Unerreichbare Situationen werden mit Begründung gemeldet und nie stillschweigend aus dem
// Fortschritt entfernt.
import { REQUIRED_CELLS, ALL_CELLS, compositionsFor, compositions3For, cellActions, twoCardPossible, cellLabel } from './blackjack-sim.js';

/** Vorrat je Kartenwert (1 = Ass, 10 = alle Zehnwerte). */
export function stock(decks) {
  const s = {};
  for (let v = 1; v <= 10; v++) s[v] = (v === 10 ? 16 : 4) * decks;
  return s;
}

/** Reicht der Schuh für Spielerkarten + offene Dealerkarte? */
export function feasible(values, upValue, decks) {
  const need = {};
  for (const v of [...values, upValue]) need[v] = (need[v] || 0) + 1;
  const st = stock(decks);
  return Object.entries(need).every(([v, n]) => st[v] >= n);
}

/**
 * Erreichbarkeit einer Situation.
 * @returns {{ cell, reachable, how, example, reason, actions }}
 */
export function reachability(cell, rules) {
  const [state, up] = cell.split(':');
  const upV = up === 'A' ? 1 : Number(up);
  const decks = rules ? rules.decks : 6;
  const two = compositionsFor(state).filter((c) => c.length === 2 && feasible(c, upV, decks));
  const three = compositions3For(state).filter((c) => feasible(c, upV, decks));
  const ex = two[0] || three[0] || null;
  const reachable = !!ex;
  const how = two.length ? 'zwei Karten' : three.length ? 'nur nach Ziehen (ab drei Karten)' : null;
  const reason = reachable
    ? `${cellLabel(cell)} entsteht ${two.length ? `mit zwei Karten (z. B. ${ex.map(vt).join(' + ')})` : `erst nach dem Ziehen (z. B. ${ex.map(vt).join(' + ')})`}.`
    : `${cellLabel(cell)} kann mit ${decks} ${decks === 1 ? 'Deck' : 'Decks'} nicht entstehen: Es gibt keine Kartenfolge, die der Schuh hergibt.`;
  // Aktionen: Verdoppeln nur mit zwei Karten, Teilen nur bei Paaren (siehe cellActions).
  const actions = cellActions(cell).map((a) => ({ a, reachable: reachable && (a !== 'double' || (two.length > 0 && twoCardPossible(state))) }));
  return { cell, reachable, how, example: ex, reason, actions };
}

/** Erreichbarkeit aller Situationen des Lernauftrags. */
export function reachabilityAll(rules, cells = REQUIRED_CELLS) {
  const out = { reachable: [], unreachable: [], afterHit: [], reasons: {} };
  for (const c of cells) {
    const r = reachability(c, rules);
    if (r.reachable) out.reachable.push(c); else out.unreachable.push(c);
    if (r.reachable && r.how !== 'zwei Karten') out.afterHit.push(c);
    if (!r.reachable) out.reasons[c] = r.reason;
  }
  return out;
}

/** Begründung, warum Hart 4 nicht zum Lernauftrag gehört (wird trotzdem gelernt). */
export const OUT_OF_SCOPE = Object.freeze({
  cells: ALL_CELLS.filter((c) => !REQUIRED_CELLS.includes(c)),
  reason: 'Hart 4 entsteht nur nach dem Teilen von Zweien (2 + 2 ist sonst ein Paar). Diese 10 Situationen gehören nicht zum Lernauftrag der 360 Situationen; Yumeko sammelt dort trotzdem Erfahrung.'
});

const vt = (v) => (v === 1 ? 'A' : String(v));
