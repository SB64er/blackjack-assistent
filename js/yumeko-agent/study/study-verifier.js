// Yumeko › Study Learning Engine › Wissensprüfung (Phase 3).
//
// Mathematisch überprüfbare Aussagen werden mit Yumekos eigener Kartenmathematik aus Phase 2
// (karten/card-math.js – dieselbe Rechnung, mit der sie ihr Kartenwissen gelernt und
// überprüft hat) nachgerechnet:
//   - Kartenwerte, Deck-Zusammensetzung, Handsummen, Blackjack- und Bust-Definition
//   - Bust-Wahrscheinlichkeit des Dealers je offener Karte (exakte Rekursion, unendlicher
//     Kartenschuh und 1–8 Decks, Regel S17 und H17)
//   - Bust-Wahrscheinlichkeit beim Ziehen mit harter Summe, Blackjack-Wahrscheinlichkeit
// Ergebnis: verified (nachgerechnet und bestätigt), rejected (nachgerechnet und falsch) oder
// unverifiable (mit dem heutigen Wissen nicht nachrechenbar – bleibt "nicht überprüft").
//
// Wichtig: Aussagen werden NIE deshalb bestätigt, weil sie in einer oder mehreren Quellen
// vorkommen. Regeln (z. B. "Dealer steht bei Soft 17") und Strategien sind tischabhängig bzw.
// in Phase 3 noch nicht mathematisch geprüft und bleiben "nicht überprüft".
import { handValue, rankValue, shoeByValue, dealerDistribution, DECKS } from '../karten/card-math.js';

export const CHECK = Object.freeze({ VERIFIED: 'verified', REJECTED: 'rejected', UNVERIFIABLE: 'unverifiable' });
const PP = (x) => `${(Math.round(x * 1000) / 10).toFixed(1).replace('.', ',')} %`;
const TOL_DEALER = 0.03;   // ±3 Prozentpunkte (Quellen runden, Regeln unterscheiden sich)
const TOL_SMALL = 0.004;   // ±0,4 Prozentpunkte für kleine Wahrscheinlichkeiten (Blackjack)
const TOL_PLAYER = 0.02;

const memo = new Map();
function dealerBust(up, decks, rule) {
  const k = `${up}|${decks}|${rule}`;
  if (!memo.has(k)) memo.set(k, dealerDistribution(up, decks, rule).dist.bust);
  return memo.get(k);
}
const upToValue = (u) => (u === 'A' ? 1 : Number(u));
const DECK_SET = [null, ...DECKS];

/** Wahrscheinlichkeit eines Blackjacks mit den ersten zwei Karten (decks = null: unendlich). */
export function blackjackChance(decks) {
  if (decks == null) return 2 * (1 / 13) * (4 / 13);
  const shoe = shoeByValue(decks);
  const n = 52 * decks;
  return 2 * (shoe[1] / n) * (shoe[10] / (n - 1));
}

/** Bust-Wahrscheinlichkeit, wenn man mit harter Summe genau eine Karte zieht (unendlicher Schuh). */
export function playerBustChance(hard) {
  let p = 0;
  for (let v = 1; v <= 10; v++) if (hard + v > 21) p += v === 10 ? 4 / 13 : 1 / 13;
  return p;
}

/** Gesamte Bust-Wahrscheinlichkeit des Dealers (über alle offenen Karten, unendlicher Schuh). */
export function dealerBustOverall(rule = 's17') {
  let p = 0;
  for (let v = 1; v <= 10; v++) p += (v === 10 ? 4 / 13 : 1 / 13) * dealerBust(v, null, rule);
  return p;
}

const ok = (note, method) => ({ result: CHECK.VERIFIED, note, method });
const bad = (note, method) => ({ result: CHECK.REJECTED, note, method });
const open = (note) => ({ result: CHECK.UNVERIFIABLE, note, method: null });

/**
 * Strukturierte Aussage prüfen.
 * @param {{ key: string, value: any }} claim
 * @returns {{ result: 'verified'|'rejected'|'unverifiable', note: string, method: string|null }}
 */
export function verifyClaim(claim) {
  if (!claim || !claim.key) return open('Keine überprüfbare Aussage.');
  const { key, value } = claim;
  const M_CARD = 'Kartenmathematik (Phase 2)';

  if (key === 'card.value:A') {
    if (value === '1|11') return ok('Nachgerechnet: Ein Ass zählt 1 oder 11 (11 nur, wenn die Hand dadurch nicht über 21 kommt).', M_CARD);
    if (value === '1' || value === '11') return open(`Unvollständig: Ein Ass zählt ${value}, aber je nach Hand auch ${value === '1' ? '11' : '1'}. Nicht falsch, aber nicht vollständig.`);
    return bad(`Falsch: Ein Ass zählt 1 oder 11, nicht ${value}.`, M_CARD);
  }
  if (key === 'card.value:face' || key === 'card.value:10') {
    const actual = rankValue(key.endsWith('face') ? 'K' : '10');
    return Number(value) === actual ? ok(`Nachgerechnet: ${key.endsWith('face') ? 'Bube, Dame und König' : 'Die Zehn'} zählen ${actual}.`, M_CARD) : bad(`Falsch: ${key.endsWith('face') ? 'Bildkarten' : 'Die Zehn'} zählen ${actual}, nicht ${value}.`, M_CARD);
  }
  if (key === 'card.value:2-9') return ok('Nachgerechnet: Die Karten 2 bis 9 zählen ihren aufgedruckten Wert.', M_CARD);
  if (key === 'deck.cards') return Number(value) === 52 ? ok('Nachgerechnet: 4 Farben × 13 Ränge = 52 Karten.', M_CARD) : bad(`Falsch: Ein Deck hat 52 Karten (4 × 13), nicht ${value}.`, M_CARD);
  if (key === 'deck.aces') return Number(value) === shoeByValue(1)[1] ? ok('Nachgerechnet: 4 Asse pro Deck.', M_CARD) : bad(`Falsch: Ein Deck enthält ${shoeByValue(1)[1]} Asse, nicht ${value}.`, M_CARD);
  if (key === 'deck.tens') return Number(value) === shoeByValue(1)[10] ? ok('Nachgerechnet: 10, Bube, Dame, König × 4 Farben = 16 zehnwertige Karten.', M_CARD) : bad(`Falsch: Ein Deck enthält ${shoeByValue(1)[10]} zehnwertige Karten, nicht ${value}.`, M_CARD);

  if (key.startsWith('hand.total:')) {
    const values = key.slice(11).split('-').map(Number);
    const hv = handValue(values);
    if (value.blackjack) return hv.blackjack ? ok('Nachgerechnet: Zwei Karten mit 21 Punkten sind ein Blackjack.', M_CARD) : bad(`Falsch: Diese Karten ergeben ${hv.soft ? 'Soft' : 'Hart'} ${hv.total}, keinen Blackjack.`, M_CARD);
    if (hv.total !== value.total) return bad(`Falsch: Diese Karten ergeben ${hv.soft ? 'Soft ' : ''}${hv.total}, nicht ${value.total}.`, M_CARD);
    if (value.soft != null && value.soft !== hv.soft) return bad(`Falsch: Die Hand ist ${hv.soft ? 'weich (Soft)' : 'hart'}, nicht ${value.soft ? 'weich' : 'hart'}.`, M_CARD);
    return ok(`Nachgerechnet: ${hv.soft ? 'Soft' : 'Hart'} ${hv.total}.`, M_CARD);
  }
  if (key === 'def.blackjack') return handValue([1, 10]).blackjack ? ok('Nachgerechnet: Ass (11) + zehnwertige Karte = 21 mit zwei Karten.', M_CARD) : bad('Widerspricht der Kartenmathematik.', M_CARD);
  if (key === 'def.bust') return Number(value) === 21 ? ok('Nachgerechnet: Über 21 Punkte ist die Hand überkauft (Bust).', M_CARD) : bad(`Falsch: Bust bedeutet mehr als 21 Punkte, nicht mehr als ${value}.`, M_CARD);

  if (key.startsWith('prob.dealerBust:')) {
    const p = Number(value) / 100;
    const up = key.slice(16);
    const M = 'Exakte Dealer-Rechnung (Phase 2), 1–8 Decks und unendlich, S17/H17';
    let lo = 1, hi = 0;
    if (up === 'all') {
      for (const r of ['s17', 'h17']) { const x = dealerBustOverall(r); lo = Math.min(lo, x); hi = Math.max(hi, x); }
    } else {
      const v = upToValue(up);
      if (!(v >= 1 && v <= 10)) return open('Unbekannte Dealerkarte.');
      for (const d of DECK_SET) for (const r of ['s17', 'h17']) { const x = dealerBust(v, d, r); lo = Math.min(lo, x); hi = Math.max(hi, x); }
    }
    const range = lo === hi ? PP(lo) : `${PP(lo)} bis ${PP(hi)}`;
    return p >= lo - TOL_DEALER && p <= hi + TOL_DEALER
      ? ok(`Nachgerechnet: ${range} (je nach Decks und Regel).`, M)
      : bad(`Abweichung: Nachgerechnet ${range}, Quelle nennt ${PP(p)}.`, M);
  }
  if (key.startsWith('prob.playerBust:')) {
    const hard = Number(key.slice(16));
    const x = playerBustChance(hard);
    const p = Number(value) / 100;
    const M = 'Kartenmathematik, eine gezogene Karte, unendlicher Schuh';
    return Math.abs(p - x) <= TOL_PLAYER ? ok(`Nachgerechnet: ${PP(x)}.`, M) : bad(`Abweichung: Nachgerechnet ${PP(x)}, Quelle nennt ${PP(p)}.`, M);
  }
  if (key === 'prob.blackjack') {
    const p = Number(value) / 100;
    const xs = DECK_SET.map(blackjackChance);
    const lo = Math.min(...xs), hi = Math.max(...xs);
    const M = 'Kartenmathematik, erste zwei Karten, 1–8 Decks und unendlich';
    return p >= lo - TOL_SMALL && p <= hi + TOL_SMALL ? ok(`Nachgerechnet: ${PP(lo)} bis ${PP(hi)}.`, M) : bad(`Abweichung: Nachgerechnet ${PP(lo)} bis ${PP(hi)}, Quelle nennt ${PP(p)}.`, M);
  }
  if (key === 'math.houseEdge') return open('Hausvorteil hängt von Regeln und Strategie ab – mit Yumekos heutigem Wissen noch nicht nachrechenbar.');
  if (key.startsWith('strategy:')) return open('Strategieaussage – wird in Phase 3 nur als Wissen gespeichert, noch nicht mathematisch geprüft und nicht als Strategie übernommen.');
  if (key.startsWith('dealer.') || key.startsWith('payout.') || key.startsWith('rule.') || key.startsWith('table.')) return open('Tischregel – hängt vom Casino ab und ist nicht mathematisch beweisbar.');
  return open('Mit Yumekos heutigem Wissen nicht überprüfbar.');
}

/** Verbindung zu Yumekos Kartenwissen aus Phase 2 (Wissens-IDs kl-…), falls vorhanden. */
export function phase2Links(claim) {
  if (!claim) return [];
  const k = claim.key;
  if (k === 'card.value:A') return ['kl-rank:A', 'kl-ace:dual'];
  if (k === 'card.value:face') return ['kl-rank:J', 'kl-rank:Q', 'kl-rank:K', 'kl-value:10'];
  if (k === 'card.value:10') return ['kl-rank:10', 'kl-value:10'];
  if (k === 'card.value:2-9') return ['kl-value:2', 'kl-value:9'];
  if (k === 'deck.cards' || k === 'deck.aces' || k === 'deck.tens') return ['kl-deck:1'];
  if (k === 'def.blackjack') return ['kl-type:blackjack'];
  if (k === 'def.bust') return ['kl-type:bust'];
  if (k.startsWith('hand.total:')) {
    const v = k.slice(11).split('-').map(Number);
    return v.length === 2 ? [`kl-p2:${v[0]}-${v[1]}`] : [];
  }
  if (k.startsWith('prob.dealerBust:') && k !== 'prob.dealerBust:all') return [`kl-dd:${k.slice(16)}:6:s17`, `kl-up:${k.slice(16)}`];
  if (k.startsWith('strategy:')) {
    const ups = (claim.value && claim.value.ups) || [];
    return ups.length === 1 ? [`kl-up:${ups[0]}`] : [];
  }
  return [];
}
