// Yumeko › AI Table › Auswertung einer Trainingseinheit (Phase 11).
// Reine Ableitung aus der gespeicherten Einheit – keine eigenen Zähler, keine Schätzwerte.

export const END_REASONS = Object.freeze({
  target: 'Zielkapital erreicht',
  broke: 'Guthaben aufgebraucht',
  'min-bet': 'Kein gültiger Mindesteinsatz mehr möglich',
  limit: 'Rundenlimit erreicht',
  done: 'Lernauftrag beendet',
  stopped: 'Manuell beendet'
});

const cents = (x) => Math.round(x * 100) / 100;

/** Farbton der Geldentwicklung gegenüber dem Startkapital: 'up' | 'down' | 'flat'. */
export function moneyTone(value, capital) {
  const d = cents(value) - cents(capital);
  return d > 0 ? 'up' : d < 0 ? 'down' : 'flat';
}

/** Kapitalverlauf inkl. aktuellem Stand (gespeichert wird jede n-te Runde). */
export function bankrollSeries(sess) {
  const b = sess.bankroll || [];
  return b.length && b[b.length - 1] !== sess.credit ? [...b, sess.credit] : b.slice();
}

/** @returns Auswertung oder null (noch keine Runde gespielt). */
export function sessionReport(sess) {
  if (!sess) return null;
  const played = sess.rounds + (sess.checkRounds || 0);
  const unlimited = sess.target == null;
  const mission = sess.mode === 'mission';
  const goal = mission ? sess.goal : null;
  const ended = !!sess.endedAt;
  let outcome = null;
  if (mission && ended) outcome = sess.endReason === 'target' ? 'success' : sess.endReason === 'stopped' ? 'aborted' : 'failed';
  return {
    mode: sess.mode, ended, played, unlimited,
    limit: unlimited ? null : sess.target,
    remaining: unlimited ? null : Math.max(0, sess.target - played),
    capital: sess.capital, credit: sess.credit, goal,
    high: sess.high ?? null, low: sess.low ?? null,
    avgBet: sess.rounds && sess.betSum != null ? cents(sess.betSum / sess.rounds) : null,
    // Zielfortschritt: Anteil des Wegs vom Startkapital zum Ziel (unter dem Startkapital 0 %)
    goalProgress: goal != null ? Math.max(0, Math.min(100, Math.floor(((sess.credit - sess.capital) / (goal - sess.capital)) * 100))) : null,
    outcome,
    reason: ended ? (END_REASONS[sess.endReason] || sess.note || null) : null,
    note: sess.note || null,
    series: bankrollSeries(sess)
  };
}

/** 95-%-Bereich einer beobachteten Erfolgsquote (Wilson). */
export function wilson(successes, n) {
  if (!n) return null;
  const z = 1.96, p = successes / n, d = 1 + (z * z) / n;
  const mid = (p + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, mid - half), Math.min(1, mid + half)];
}
