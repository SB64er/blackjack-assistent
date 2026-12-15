// Yumeko › Learning Engine › Statistik der Entscheidungen (Phase 6).
//
// Reine, nachvollziehbare Statistik ohne DOM (läuft im Worker und in den Tests):
//   - Monte-Carlo-Schätzung des Ertrags je Situation und Aktion (Reinforcement Learning,
//     "Monte-Carlo-Control"): Mittelwert, Standardabweichung, Standardfehler, 95-%-Intervall.
//   - Überzeugungen (beliefs) mit Hysterese: Eine bestehende Einschätzung wird nur geändert,
//     wenn eine andere Aktion nach genügend Händen STATISTISCH SIGNIFIKANT besser ist. Ein
//     einzelnes Spielergebnis kann eine Einschätzung darum nie unmittelbar verändern.
//   - Entscheidungsqualität unabhängig vom Ausgang der Hand: Eine Entscheidung ist ein Fehler,
//     wenn eine andere erlaubte Aktion nachweislich besser ist – egal ob die Hand gewonnen wurde.
//   - Mathematischer Abgleich mit Yumekos Kartenwissen (Dealer-Verteilungen aus Phase 2).
import { N, mean, sd, se, MIN_TRY, cellActions, ACTION_DE, cellLabel, twoCardPossible } from '../table/blackjack-sim.js';

export const Z_SIGNIFICANT = 2.0;   // ~95 %: Unterschied gilt als statistisch gesichert
export const MIN_SWITCH = 60;       // Mindestanzahl je Aktion, bevor eine Einschätzung wechseln darf
export const EQUIV_MARGIN = 0.04;   // praktisch gleichwertig: Unterschied sicher kleiner als 0,04 Einsätze

export { MIN_TRY };

/** Statistik zusammenführen (target += delta). */
export function mergeCells(target, delta) {
  for (const [cell, acts] of Object.entries(delta || {})) {
    const t = target[cell] || (target[cell] = {});
    for (const [a, v] of Object.entries(acts)) {
      const x = t[a] || (t[a] = [0, 0, 0]);
      x[0] += v[0]; x[1] += v[1]; x[2] += v[2];
    }
  }
  return target;
}

/** Vergleich zweier Aktionen: Differenz der Mittelwerte, Standardfehler, z-Wert. */
export function compare(a, b) {
  const diff = mean(a) - mean(b);
  const s = Math.sqrt(se(a) ** 2 + se(b) ** 2);
  return { diff, se: s, z: Number.isFinite(s) && s > 0 ? diff / s : 0 };
}

export function actionInfo(arr) {
  const n = N(arr);
  const m = mean(arr);
  const e = se(arr);
  return { n, mean: m, sd: n > 1 ? sd(arr) : null, se: Number.isFinite(e) ? e : null, lo: Number.isFinite(e) ? m - 1.96 * e : null, hi: Number.isFinite(e) ? m + 1.96 * e : null };
}

/** Beste Aktion unter den gegebenen (nach Mittelwert), mit Abstand zur zweitbesten. */
export function rank(st, actions) {
  const list = actions.filter((a) => N(st[a]) > 0).sort((x, y) => mean(st[y]) - mean(st[x]));
  if (!list.length) return null;
  const best = list[0];
  const second = list[1] || null;
  const c = second ? compare(st[best], st[second]) : null;
  return { best, second, z: c ? c.z : null, diff: c ? c.diff : null, seDiff: c ? c.se : null };
}

/** Aktionen einer Zelle: mit zwei Karten (inkl. Verdoppeln/Teilen) und ohne Verdoppeln. */
export function actionSets(cell) {
  const all = cellActions(cell);
  return { a: all, a2: ['stand', 'hit'] };
}

/** Hat jede Aktion der Zelle genug Daten (Erkundung abgeschlossen)? */
export function explored(st, cell, minTry = MIN_TRY) {
  return actionSets(cell).a.every((a) => N(st && st[a]) >= minTry);
}

/**
 * Überzeugungen aktualisieren (mit Hysterese). Gibt die Änderungen zurück.
 * beliefs[cell] = { a, a2, since, n }  (a: mit zwei Karten, a2: ohne Verdoppeln)
 */
export function updateBeliefs(cells, beliefs, { minTry = MIN_TRY, at = null, only = null, two = null, multi = null } = {}) {
  const changes = [];
  for (const cell of only || Object.keys(cells)) {
    const pooled = cells[cell];
    if (!pooled || !explored(pooled, cell, minTry)) continue;
    const sets = actionSets(cell);
    const cur = beliefs[cell] || null;
    const next = cur ? { ...cur } : {};
    let changed = false;
    for (const k of ['a', 'a2']) {
      const st = beliefSource(cell, k, pooled, two, multi).st;
      const r = rank(st, sets[k]);
      if (!r) continue;
      if (!cur || !cur[k]) { next[k] = r.best; changed = true; continue; }
      if (r.best === cur[k]) continue;
      // Wechsel nur bei signifikantem Vorsprung und genügend Daten beider Aktionen.
      const c = compare(st[r.best], st[cur[k]]);
      if (c.z >= Z_SIGNIFICANT && N(st[r.best]) >= MIN_SWITCH && N(st[cur[k]]) >= MIN_SWITCH) {
        changes.push({ cell, kind: k, from: cur[k], to: r.best, z: c.z, diff: c.diff, n: N(st[r.best]) + N(st[cur[k]]) });
        next[k] = r.best;
        changed = true;
      }
    }
    if (changed) {
      next.since = at;
      next.n = sets.a.reduce((s, a) => s + N(pooled[a]), 0);
      if (!cur) changes.push({ cell, kind: 'new', from: null, to: next.a, z: null, diff: null, n: next.n });
      beliefs[cell] = next;
    }
  }
  return changes;
}

/**
 * Qualität einer einzelnen Entscheidung – unabhängig vom Ergebnis der Hand.
 * 'explore' (bewusste Erkundung) | 'good' | 'error' (andere Aktion nachweislich besser) | 'unclear'
 */
export function decisionQuality(d, cells, { two = null, multi = null } = {}) {
  if (d.explore) return { q: 'explore', note: 'Bewusste Erkundung' };
  const pooled = cells[d.cell];
  if (!pooled) return { q: 'unclear', note: 'Noch keine Daten' };
  const legal = d.legal || ['stand', 'hit'];
  // Phase 10: Bewertung mit den Daten, die für diese Hand gelten (zwei Karten bzw. ab drei Karten).
  const src = d.two === true ? two : d.two === false ? multi : null;
  const sep = src && src[d.cell];
  const st = sep && legal.every((a) => N(sep[a]) >= MIN_SWITCH) ? sep : pooled;
  const r = rank(st, legal);
  if (!r || !N(st[d.action])) return { q: 'unclear', note: 'Zu wenige Daten' };
  if (r.best === d.action) return { q: 'good', note: 'Nach bisheriger Erfahrung die beste Aktion' };
  const c = compare(st[r.best], st[d.action]);
  if (c.z >= Z_SIGNIFICANT && N(st[r.best]) >= MIN_SWITCH && N(st[d.action]) >= MIN_SWITCH) {
    return { q: 'error', note: `${ACTION_DE[r.best]} ist nachweislich besser (+${c.diff.toFixed(2).replace('.', ',')} je Einsatz, z=${c.z.toFixed(1).replace('.', ',')})`, better: r.best };
  }
  return { q: 'good', note: 'Kein nachweisbar besserer Zug' };
}

/**
 * Datengrundlage einer Einschätzung (Phase 10).
 *  a  (mit zwei Karten): Erträge aus Zwei-Karten-Händen, sobald jede Aktion ≥ MIN_SWITCH Fälle hat.
 *  a2 (ab drei Karten):  Erträge aus Händen mit drei und mehr Karten, sobald Stehen und Ziehen ≥ MIN_SWITCH haben.
 *  Situationen, die nie mit zwei Karten entstehen (Hart 20/21, Soft 21): beide aus "ab drei Karten".
 *  Sonst (zu wenig getrennte Daten, z. B. Altdaten vor Phase 10): alle Erträge gemeinsam.
 */
export function beliefSource(cell, k, pooled, two, multi) {
  const sets = actionSets(cell);
  const state = cell.split(':')[0];
  const useMulti = k === 'a2' || !twoCardPossible(state);
  const sep = useMulti ? (multi && multi[cell]) : (two && two[cell]);
  const need = useMulti ? sets.a2 : sets.a;
  if (sep && need.every((a) => N(sep[a]) >= MIN_SWITCH)) return { st: sep, source: useMulti ? 'multi' : 'two' };
  return { st: pooled || {}, source: 'pooled' };
}

/** Abdeckung: Anteil der Zellen mit abgeschlossener Erkundung. */
export function coverage(cells, required) {
  let done = 0;
  for (const c of required) if (explored(cells[c], c)) done += 1;
  return { done, total: required.length, share: required.length ? done / required.length : 0 };
}

/** Wissenslücken: Zellen mit fehlender Erkundung (grösster Mangel zuerst). */
export function gaps(cells, required, { limit = 40 } = {}) {
  const out = [];
  for (const c of required) {
    const st = cells[c] || {};
    const acts = actionSets(c).a;
    const missing = acts.reduce((s, a) => s + Math.max(0, MIN_TRY - N(st[a])), 0);
    if (missing > 0) out.push({ cell: c, missing, label: cellLabel(c) });
  }
  out.sort((a, b) => b.missing - a.missing);
  return out.slice(0, limit);
}

// ---------- Abgleich mit Kartenwissen (Mathematik aus Phase 2) ----------

/**
 * Erwarteter Ertrag von "Stehen" mit Summe `total` aus einer Dealer-Endverteilung
 * (Yumekos gelerntes Kartenwissen dd:<Karte>:<Decks>:<Regel>). Mit Peek: Ein Dealer-Blackjack
 * ist vor der Entscheidung bereits ausgeschlossen -> bedingte Verteilung ohne Blackjack.
 */
export function standEvFromDist(total, dist, { peek = true } = {}) {
  const bj = peek ? (dist.blackjack || 0) : 0;
  const norm = 1 - bj;
  if (norm <= 0) return null;
  const q = (k) => ((dist[k] || 0) - (k === '21' ? bj : 0)) / norm;
  let ev = (dist.bust || 0) / norm;
  for (const k of ['17', '18', '19', '20', '21']) {
    const x = Number(k);
    if (x < total) ev += q(k);
    else if (x > total) ev -= q(k);
  }
  if (total > 21) return -1;
  return ev;
}

/** Totale der Zelle für "Stehen" (Paare: Summe beider Karten). */
export function cellTotal(cell) {
  const s = cell.split(':')[0];
  if (s[0] === 'P') { const v = s.slice(1) === 'A' ? 1 : Number(s.slice(1)); return v === 1 ? 12 : v * 2; }
  return Number(s.slice(1));
}

/**
 * Simulation und Mathematik vergleichen. Toleranz: 3 Standardfehler + Kartenentnahme-Effekt
 * (die Dealer-Verteilung berücksichtigt nur die offene Karte, nicht die Spielerkarten).
 */
export function mathCheck(st, total, dist, decks) {
  if (!st || N(st.stand) < 200 || !dist) return null;
  const ev = standEvFromDist(total, dist);
  if (ev == null) return null;
  const m = mean(st.stand);
  const tol = 3 * se(st.stand) + (decks <= 2 ? 0.05 : 0.025);
  return { math: ev, sim: m, diff: m - ev, tol, consistent: Math.abs(m - ev) <= tol, n: N(st.stand) };
}

export { cellLabel, twoCardPossible };
