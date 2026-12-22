// Yumeko › AI Table › unabhängige Nachprüfung einer gespielten Runde (Phase 5/9).
//
// Bewusst eigener, einfacher Rechenweg (keine gemeinsame Funktion mit blackjack-sim.js):
// Aus den gespeicherten Karten werden Handsummen, Dealer-Ablauf, Ergebnis-Kategorie und
// Sim-Geld-Ergebnis neu berechnet. Nur wenn alles übereinstimmt, gilt die Erfahrung als
// überprüft – eine Erfahrung wird also nicht schon deshalb "überprüft", weil sie aus der
// Simulation stammt. Reine Logik (Tests, Worker, Hauptthread).

const VAL = { A: 1, J: 10, Q: 10, K: 10 };
const cardValue = (txt) => { const r = String(txt).replace(/[♠♥♦♣]/g, ''); return VAL[r] || Number(r); };

function sum(cards) {
  let hard = 0, aces = 0;
  for (const c of cards) { const v = cardValue(c); hard += v; if (v === 1) aces += 1; }
  const best = aces && hard + 10 <= 21 ? hard + 10 : hard;
  return { best, soft: aces > 0 && hard + 10 <= 21, hard };
}

/**
 * Runde nachprüfen. rules: { soft17: 's17'|'h17', payout: '3:2'|'6:5' }
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function checkRound(round, rules) {
  const errors = [];
  if (!round || !Array.isArray(round.dealer) || !Array.isArray(round.hands) || !round.hands.length) return { ok: false, errors: ['Runde unvollständig.'] };
  const dealer = round.dealer;
  const d = sum(dealer);
  const dealerBJ = dealer.length === 2 && d.best === 21;
  const anyAlive = round.hands.some((h) => sum(h.cards).best <= 21);
  const singleNatural = round.hands.length === 1 && round.hands[0].cards.length === 2 && sum(round.hands[0].cards).best === 21 && !round.hands[0].fromSplit;
  // Dealer-Ablauf: zieht unter 17 (und bei Soft 17 mit H17), sonst steht er.
  const resolvedEarly = dealerBJ || singleNatural;
  if (!resolvedEarly && anyAlive) {
    for (let i = 2; i <= dealer.length; i++) {
      const s = sum(dealer.slice(0, i));
      const mustDraw = s.best < 17 || (s.best === 17 && s.soft && rules.soft17 === 'h17');
      if (i < dealer.length && !mustDraw) errors.push(`Dealer hat bei ${s.best} gezogen, obwohl er stehen muss.`);
      if (i === dealer.length && mustDraw && s.best <= 21) errors.push(`Dealer hat bei ${s.best} nicht gezogen.`);
    }
  }
  if (cardValue(dealer[0]) !== (round.upCard === 'A' ? 1 : Number(round.upCard))) errors.push('Offene Dealerkarte stimmt nicht.');
  const pay = rules.payout === '6:5' ? 1.2 : 1.5;
  let net = 0;
  for (const h of round.hands) {
    const p = sum(h.cards);
    let outcome, hnet;
    if (p.best > 21) { outcome = 'bust'; hnet = -h.bet; }
    else if (singleNatural && !h.fromSplit) {
      if (dealerBJ) { outcome = 'push'; hnet = 0; } else { outcome = 'win'; hnet = h.bet * pay; }
    } else if (dealerBJ) { outcome = 'loss'; hnet = -h.bet; }
    else if (d.best > 21 || p.best > d.best) { outcome = 'win'; hnet = h.bet; }
    else if (p.best < d.best) { outcome = 'loss'; hnet = -h.bet; }
    else { outcome = 'push'; hnet = 0; }
    if (outcome !== h.outcome) errors.push(`Ergebnis ${h.outcome} statt ${outcome} (${p.best} gegen ${d.best}).`);
    if (Math.abs(hnet - h.net) > 1e-9) errors.push(`Sim-Geld ${h.net} statt ${hnet}.`);
    if (h.doubled && h.cards.length !== 3) errors.push('Verdoppelte Hand hat nicht genau eine Karte mehr erhalten.');
    net += hnet;
  }
  // Phase 11: Einsätze und Abrechnung (Grundeinsatz, Verdoppeln, Teilen, Kontostand)
  if (round.bet != null) {
    if (!(round.bet > 0)) errors.push('Ungültiger Einsatz.');
    let stake = 0;
    for (const h of round.hands) {
      if (h.bet !== (h.doubled ? 2 : 1) * round.bet) errors.push(`Einsatz ${h.bet} passt nicht zum Grundeinsatz ${round.bet}.`);
      stake += h.bet;
    }
    if (stake !== round.wagered) errors.push(`Gesamteinsatz ${round.wagered} statt ${stake}.`);
    if (Math.abs(stake + net - round.payout) > 0.01) errors.push(`Auszahlung ${round.payout} statt ${stake + net}.`);
    if (Number.isFinite(round.creditBefore)) {
      if (stake > round.creditBefore + 0.01) errors.push('Einsatz höher als das verfügbare Sim-Geld.');
      if (Math.abs(round.creditBefore + net - round.credit) > 0.011) errors.push('Kontostand nach der Runde stimmt nicht.');
    }
    if (round.credit < 0) errors.push('Negatives Guthaben.');
  }
  if (Math.abs(net - round.net) > 1e-9) errors.push(`Rundenergebnis ${round.net} statt ${net}.`);
  return { ok: errors.length === 0, errors };
}
