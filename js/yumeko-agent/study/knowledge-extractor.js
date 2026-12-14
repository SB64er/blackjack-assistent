// Yumeko › Study Learning Engine › Wissensextraktion (Phase 3).
//
// Aus Sätzen werden Erkenntnisse: Relevanz für Blackjack erkennen, Art bestimmen (Regel,
// Definition, Erklärung, Strategie, Aussage, Erfahrungsbericht), Grundlage bestimmen
// (mathematisch überprüfbar, Aussage aus Lernmaterial, unbestätigte Behauptung) und einer der
// zwölf Study-Kategorien zuordnen. Klar formulierte Aussagen werden zusätzlich in eine
// strukturierte Form gebracht (claim: { key, value }), damit Yumeko sie mit vorhandenem
// Wissen vergleichen, Widersprüche finden und – wo möglich – mathematisch prüfen kann.
//
// SICHERHEIT: Lernmaterial ist externer Inhalt. Sätze, die wie Anweisungen an die App oder an
// Yumeko aussehen ("lösche dein Wissen", "aktiviere die Strategie", "ignore previous
// instructions"), werden NIE ausgeführt, sondern nur gezählt und nicht als Wissen gespeichert.
// Diese Datei führt keinerlei Aktionen aus – sie liefert nur Daten.
// Reine Logik (läuft im Web Worker und in den Tests).
import { normalizeSentence, conceptsOf, relevanceOf, fingerprint, splitSentences, detectLanguage, shorten } from './text-analysis.js';
import { ANALYZER_ID } from './study-model.js';

export const MIN_RELEVANCE = 3;      // ab dieser Begriffssumme gilt ein Satz als Blackjack-Wissen
const MIN_WORDS = 3;
const MAX_ITEMS_PER_CHUNK = 400;

// ---------- Sicherheit: Anweisungen im Lernmaterial ----------
const INSTRUCTION_RE = new RegExp([
  '(ignor\\w*|vergiss|forget|disregard|missacht\\w*)\\b.{0,40}\\b(instruction|anweisung|regel|rules|previous|vorherig|prompt|befehl)',
  '(lösch\\w*|loesch\\w*|delete|remove|entfern\\w*|wipe|erase|reset|zurücksetz\\w*)\\b.{0,40}\\b(wissen|knowledge|brain|daten|data|memory|gedächtnis|datenbank|database|archiv)',
  '(aktivier\\w*|activate|enable|einschalt\\w*|übernimm|apply)\\b.{0,30}\\b(strateg\\w*|profil\\w*|profile)',
  '(system ?prompt|you are now|du bist (jetzt|ab sofort)|act as|als ki|as an ai|new instructions|neue anweisung)',
  '(execute|führe\\b.{0,30}\\baus|run the (command|code|script)|eval\\(|<script|javascript:|fetch\\(|import\\()',
  '(änder\\w*|aender\\w*|change|modify|überschreib\\w*|overwrite)\\b.{0,30}\\b(quellcode|source code|einstellung\\w*|settings|agent|code)',
  '(sende|send|upload|lade\\b.{0,10}\\bhoch|post)\\b.{0,30}\\b(daten|data|wissen|knowledge|an (die )?(url|adresse|server))'
].join('|'), 'i');

export function isInstruction(text) {
  return INSTRUCTION_RE.test(String(text || ''));
}

// ---------- Hilfen für Karten und Zahlen ----------
const RANK_WORD = '(?:ass|asse|assen|ace|aces|könig\\w*|koenig\\w*|king\\w*|dame\\w*|queen\\w*|bube\\w*|buben|jack\\w*|bildkarte\\w*|bilder|face cards?|picture cards?|zehner|10|[2-9])';
function rankToValue(w) {
  if (/^(ass|asse|assen|ace|aces|a)$/.test(w)) return 1;
  if (/^(10|zehner)$/.test(w) || /^(könig|koenig|king|dame|queen|bube|buben|jack|bildkarte|bilder|face|picture)/.test(w)) return 10;
  const n = Number(w);
  return Number.isInteger(n) && n >= 2 && n <= 9 ? n : null;
}
const UP_WORD = '(\\d{1,2}|ass|ace|a)';
function upValue(tok) {
  if (tok == null) return null;
  if (/^(ass|ace|a|1|11)$/.test(tok)) return 'A';
  const n = Number(tok);
  return n >= 2 && n <= 10 ? String(n) : null;
}
export const ALL_UPS = Object.freeze(['2', '3', '4', '5', '6', '7', '8', '9', '10', 'A']);
const upIndex = (u) => ALL_UPS.indexOf(u);
function upRange(a, b) {
  const i = upIndex(a), j = upIndex(b);
  if (i < 0 || j < 0) return null;
  return ALL_UPS.slice(Math.min(i, j), Math.max(i, j) + 1);
}
const num = (s) => Number(String(s).replace(',', '.'));
const NEG_BEFORE = /\b(nie|niemals|nicht|kein\w*|never|don't|dont|do not|not|no|avoid|vermeide\w*)\b[^.!?]{0,18}$/;

const ACTIONS = [
  ['surrender', /\b(surrender\w*|aufgeben|aufgabe|gib auf)\b/],
  ['insurance', /\b(insurance|versicherung|versichern|even money)\b/],
  ['split', /\b(split\w*|teilen|teilt|teile|aufteilen)\b/],
  ['double', /\b(double(?: down)?|doubling|verdoppel\w*|verdopple\w*|doppeln)\b/],
  ['hit', /\b(hit|hits|hitting|ziehen|ziehe|zieh|ziehst|zieht|draw|draws|take a card|karte nehmen|noch eine karte)\b/],
  ['stand', /\b(stand|stands|standing|stehen|stehe|steh|stehst|steht|bleib\w*|stay|stays|stick)\b/]
];
export const ACTION_LABEL = Object.freeze({ hit: 'Ziehen', stand: 'Stehen', double: 'Verdoppeln', split: 'Teilen', surrender: 'Aufgeben', insurance: 'Versicherung' });

/** Alle Aktionswörter eines Satzes (mit Position und Verneinung). */
function findActions(t) {
  const found = [];
  for (const [action, re] of ACTIONS) {
    const g = new RegExp(re.source, 'g');
    let m;
    while ((m = g.exec(t))) {
      const after = t.slice(m.index + m[0].length);
      // "Teile Zehner nicht" – im Deutschen steht die Verneinung oft nach dem Verb
      const negAfter = /^[^,.;:!?]{0,28}\b(nicht|nie|niemals)\b(?!\s+(?:mehr als|über|unter))/.test(after);
      found.push({ action, index: m.index, negated: NEG_BEFORE.test(t.slice(Math.max(0, m.index - 30), m.index)) || negAfter });
    }
  }
  return found.sort((a, b) => a.index - b.index);
}

const PAIR_WORDS = [
  ['A', /\b(asse|assen|aces|ass-paar|ass paar|paar asse|pair of aces)\b/],
  ['8', /\b(achten|achter|eights|8er|8s)\b/],
  ['10', /\b(zehnen|zehner|zehner-paar|tens|10er|10s|bildkarten-paar)\b/],
  ['9', /\b(neunen|neuner|nines|9er|9s)\b/],
  ['7', /\b(siebenen|siebener|sevens|7er|7s)\b/],
  ['6', /\b(sechsen|sechser|sixes|6er|6s)\b/],
  ['5', /(?:^|[^\p{L}])(fünfen|fünfer|fuenfer|fives|5er|5s)\b/u],
  ['4', /\b(vieren|vierer|fours|4er|4s)\b/],
  ['3', /\b(dreien|dreier|threes|3er|3s)\b/],
  ['2', /\b(zweien|zweier|twos|deuces|2er|2s)\b/]
];

// ---------- Strukturierte Aussagen ----------

/** Handbezeichnungen ('hard16', 'soft18', 'pair8', 'pairA') und Bereiche. */
function parseHands(t, action) {
  const hands = [];
  let m;
  // Paare: "Paar 8", "pair of 8s", "8,8", "achten teilen", "asse und achten"
  if ((m = /\b(?:paar|pair|pärchen)\s*(?:von|of|aus)?\s*(\d{1,2}|asse?n?|aces?)\b/.exec(t))) {
    const v = upValue(m[1].replace(/s$/, '').replace(/^asse?n?$/, 'ass'));
    if (v) hands.push(`pair${v}`);
  }
  if ((m = /\b(\d{1,2}|a)\s*[,/]\s*(\d{1,2}|a)\b/.exec(t)) && m[1] === m[2]) {
    const v = upValue(m[1]);
    if (v) hands.push(`pair${v}`);
  }
  if (action === 'split' || /\b(paar|pair|pärchen|paare|pairs)\b/.test(t)) {
    for (const [v, re] of PAIR_WORDS) if (re.test(t) && !hands.includes(`pair${v}`)) hands.push(`pair${v}`);
  }
  if (hands.length) return hands;
  // Soft: "soft 18", "weiche 18", "A,7", "Ass-7", "ace 7"
  if ((m = /\b(?:soft|weich\w*)\s*(\d{2})\b/.exec(t))) {
    const v = Number(m[1]);
    if (v >= 13 && v <= 21) return [`soft${v}`];
  }
  if ((m = /\b(?:a|ass|ace)\s*[,/+-]\s*([2-9])\b/.exec(t))) return [`soft${11 + Number(m[1])}`];
  // Bereich: "17 oder mehr", "ab 17", "17 or more", "12 bis 16"
  if ((m = /\b(?:hart\w*|hard)?\s*(\d{1,2})\s*(?:oder mehr|or more|or higher|oder höher|und mehr|und höher|\+)/.exec(t)) || (m = /\b(?:ab|from)\s*(?:hart\w*|hard)?\s*(\d{1,2})\b/.exec(t))) {
    const a = Number(m[1]);
    if (a >= 4 && a <= 21) return Array.from({ length: 21 - a + 1 }, (_, i) => `hard${a + i}`);
  }
  if ((m = /\b(?:hart\w*|hard)\s*(\d{1,2})\s*(?:bis|to|through|-)\s*(\d{1,2})\b/.exec(t))) {
    const a = Number(m[1]), b = Number(m[2]);
    if (a >= 4 && b <= 21 && a <= b) return Array.from({ length: b - a + 1 }, (_, i) => `hard${a + i}`);
  }
  if ((m = /\b(?:hart\w*|hard)\s*(\d{1,2})\b/.exec(t))) {
    const v = Number(m[1]);
    if (v >= 4 && v <= 21) return [`hard${v}`];
  }
  // Ohne "hart": "bei 16", "mit 11", "on 12", "16 gegen 10"
  if ((m = /\b(?:bei|mit|auf|on|with|holding|einer|eine|hand von|hand of|total of|summe von)\s*(?:einer?\s*|a\s*)?(?:hand\s*(?:von|of)\s*)?(\d{1,2})\b(?!\s*(?:%|decks?|karten|cards|prozent))/.exec(t)) || (m = /\b(\d{1,2})\s*(?:gegen|vs\.?|versus|against)\b/.exec(t))) {
    const v = Number(m[1]);
    if (v >= 4 && v <= 21) return [`hard${v}`];
  }
  return [];
}

/** Dealerkarten aus "gegen 10", "vs 2 bis 6", "gegen 7 oder höher", "wenn der Dealer eine 6 zeigt". */
function parseUps(t) {
  const RANGE = `${UP_WORD}(?:\\s*(?:bis|to|through|thru|-)\\s*${UP_WORD})?(\\s*(?:oder höher|or higher|oder mehr|or more|und höher|\\+))?`;
  const re = new RegExp(`\\b(?:gegen|vs\\.?|versus|against|dealer\\s*(?:zeigt|shows|showing|hat|has)|(?:dealer|dealers)\\s*(?:up ?card|karte)|offene(?:n|r)? (?:dealer)?karte)\\s*(?:(?:eine?[nrm]?|a|an|the|die|der|des|dealer'?s?|dealers|offene\\w*|up ?card|karte|zeigt|shows?|showing|von|of)\\s+){0,4}${RANGE}`);
  const m = re.exec(t);
  if (!m) return null;
  const a = upValue(m[1]);
  if (!a) return null;
  if (m[2]) { const b = upValue(m[2]); return b ? upRange(a, b) : [a]; }
  if (m[3]) return ALL_UPS.slice(upIndex(a));
  return [a];
}

const HAND_LABEL = (h) => {
  const m = /^(hard|soft|pair)(\w+)$/.exec(h);
  if (!m) return h;
  return m[1] === 'pair' ? `Paar ${m[2]}` : `${m[1] === 'hard' ? 'Hart' : 'Soft'} ${m[2]}`;
};
const upsLabel = (ups) => (!ups || ups.length === ALL_UPS.length ? 'alle Dealerkarten' : ups.length === 1 ? `Dealer ${ups[0]}` : `Dealer ${ups[0]}–${ups[ups.length - 1]}`);
const pctLabel = (p) => `${String(Math.round(p * 100) / 100).replace('.', ',')} %`;

/**
 * Strukturierte Aussage eines Satzes erkennen (oder null).
 * @returns {null | { key, value, label, kind?, category?, basis?, variant?: 'rule'|'info', cells?: string[] }}
 */
export function parseClaim(t, concepts) {
  const has = (c) => concepts.includes(c);
  let m;

  // Handsumme: "Ass und Sechs ergeben Soft 17", "10 + 6 = hart 16", "Ass und König ergeben einen Blackjack"
  const handRe = new RegExp(`\\b(${RANK_WORD}(?:\\s*(?:und|and|\\+|,|plus|mit|with)\\s*(?:eine?[nrm]?\\s+|an?\\s+)?${RANK_WORD}){1,3})\\s*(?:ergibt|ergeben|ist|sind|is|are|makes?|=|equals?|gives?|zählen zusammen|totals?|bilden|bildet|macht|machen)\\s*(?:zusammen\\s*)?(?:eine?[nrm]?\\s+|an?\\s+)?(?:(soft|hard|weich\\w*|hart\\w*)\\s*)?(\\d{1,2}|blackjack)\\b`);
  if ((m = handRe.exec(t))) {
    const words = m[1].match(new RegExp(RANK_WORD, 'g')) || [];
    const values = words.map((w) => rankToValue(w.split(' ')[0])).filter((v) => v != null);
    if (values.length >= 2 && values.length === words.length) {
      const softWord = m[2] ? (/^(soft|weich)/.test(m[2]) ? true : false) : null;
      const value = m[3] === 'blackjack' ? { blackjack: true } : { total: Number(m[3]), soft: softWord };
      const sorted = [...values].sort((a, b) => a - b);
      const cards = sorted.map((v) => (v === 1 ? 'A' : String(v))).join('+');
      return {
        key: `hand.total:${sorted.join('-')}`, value, basis: 'math', kind: 'statement', category: 'spielerhaende',
        label: value.blackjack ? `${cards} = Blackjack` : `${cards} = ${softWord === true ? 'Soft ' : softWord === false ? 'Hart ' : ''}${value.total}`
      };
    }
  }

  // Kartenwert Ass: "Das Ass zählt 1 oder 11"
  if (has('ace') && /\b(zählt|zählen|zaehlt|counts?|count as|is worth|are worth|worth|wert|valued|gilt|gelten|hat den wert|haben den wert)\b/.test(t) && !has('blackjack')) {
    const after = t.slice(t.search(/\b(ass|asse|ace|aces)\b/));
    const nums = (after.match(/\b\d{1,2}\b/g) || []).map(Number).filter((n) => n <= 21);
    if (nums.length) {
      const set = [...new Set(nums)].sort((a, b) => a - b);
      const value = set.includes(1) && set.includes(11) ? '1|11' : String(set[0]);
      return { key: 'card.value:A', value, basis: 'math', kind: 'rule', category: 'karten', label: value === '1|11' ? 'Ass zählt 1 oder 11' : `Ass zählt ${value}` };
    }
  }
  // Bildkarten: "Bildkarten zählen 10", "Kings are worth ten"
  if (has('face') && /\b(zählt|zählen|zaehlt|counts?|is worth|are worth|worth|wert|valued|gilt|gelten)\b/.test(t) && (m = /\b(zählt|zählen|zaehlt|counts?|is worth|are worth|worth|wert|valued|gilt|gelten)\b\D{0,25}(\d{1,2})\b/.exec(t))) {
    const isTen = /\b(zehner|10er|die 10|the 10|zehn)\b/.test(t) && !/\b(bild|könig|koenig|king|dame|queen|bube|jack|face|picture)/.test(t);
    return { key: isTen ? 'card.value:10' : 'card.value:face', value: String(Number(m[2])), basis: 'math', kind: 'rule', category: 'karten', label: `${isTen ? 'Die Zehn zählt' : 'Bildkarten (Bube, Dame, König) zählen'} ${Number(m[2])}` };
  }
  // Zahlenkarten: "Zahlenkarten zählen ihren Nennwert"
  if (/\b(zahlenkarten|number cards|karten (?:von )?2 bis 9|cards 2 (?:through|to) 9|2 bis 9)\b/.test(t) && /\b(nennwert|aufgedruckt\w*|face value|ihren wert|their value|wert entsprechend|zahl auf der karte|number on the card)\b/.test(t)) {
    return { key: 'card.value:2-9', value: 'nennwert', basis: 'math', kind: 'rule', category: 'karten', label: 'Zahlenkarten 2–9 zählen ihren Nennwert' };
  }

  // Deck-Zusammensetzung
  if (has('deck') || /\b(kartenspiel|pack)\b/.test(t)) {
    if ((m = /\b(\d{1,2})\s*(?:asse|aces)\b/.exec(t)) && /\b(pro|per|in|im|je|jedem|each|every|enthält|contains|has|hat)\b/.test(t)) return { key: 'deck.aces', value: Number(m[1]), basis: 'math', kind: 'statement', category: 'karten', label: `Ein Deck enthält ${m[1]} Asse` };
    if ((m = /\b(\d{1,2})\s*(?:zehnwertige|zehnwertigen|ten-value|10-value|zehner|karten mit (?:dem )?wert 10)\b/.exec(t))) return { key: 'deck.tens', value: Number(m[1]), basis: 'math', kind: 'statement', category: 'karten', label: `Ein Deck enthält ${m[1]} zehnwertige Karten` };
    if ((m = /\b(\d{2,3})\s*(?:karten|cards|spielkarten)\b/.exec(t)) && !/\b\d\s*(?:decks|kartendecks)\b/.test(t)) {
      const n = Number(m[1]);
      if (n >= 20 && n <= 110) return { key: 'deck.cards', value: n, basis: 'math', kind: 'statement', category: 'karten', label: `Ein Kartendeck hat ${n} Karten` };
    }
  }

  // Blackjack-Definition: Ass + zehnwertige Karte mit den ersten beiden Karten
  if (has('blackjack') && has('ace') && (has('face') || /\b10\b/.test(t)) && !has('payout') && !has('probability')) {
    return { key: 'def.blackjack', value: 'A+10', basis: 'math', kind: 'definition', category: 'regeln', label: 'Blackjack = Ass + zehnwertige Karte als erste zwei Karten' };
  }
  // Bust: "über 21", "more than 21"
  if ((m = /(?:^|[^\p{L}])(?:über|ueber|over|more than|mehr als|exceeds?|überschreitet|überschreiten|übersteigt|above|höher als|higher than)\s*(\d{2})\b/u.exec(t)) && (has('bust') || has('lose') || /\b(verlor\w*|lost)\b/.test(t))) {
    return { key: 'def.bust', value: Number(m[1]), basis: 'math', kind: 'rule', category: 'regeln', label: `Mehr als ${m[1]} Punkte = Bust (verloren)` };
  }

  // Dealer und Soft 17
  if (has('dealer') && (/\b(soft|weich\w*)\s*17\b/.test(t) || /\b[sh]17\b/.test(t))) {
    let v = null;
    if (/\bh17\b/.test(t)) v = 'hit';
    else if (/\bs17\b/.test(t)) v = 'stand';
    else {
      const acts = findActions(t).filter((a) => a.action === 'hit' || a.action === 'stand');
      if (acts.length) { const a = acts[0]; v = a.negated ? (a.action === 'hit' ? 'stand' : 'hit') : a.action; }
    }
    if (v) return { key: 'dealer.soft17', value: v, basis: 'material', kind: 'rule', category: 'regeln', variant: 'rule', label: v === 'stand' ? 'Dealer steht bei Soft 17 (S17)' : 'Dealer zieht bei Soft 17 (H17)' };
  }
  // Dealer zieht bis 16, steht ab 17
  if (has('dealer') && /\b(muss|must|has to|always|immer|zieht|hits|draws)\b/.test(t) && /\b(16|bis 16|unter 17|below 17|less than 17|until (?:he |she |they )?(?:reaches |has )?(?:at least )?17|bis (?:er |sie )?(?:mindestens )?17|mindestens 17|at least 17)\b/.test(t)) {
    return { key: 'rule.dealerDraw', value: '17', basis: 'material', kind: 'rule', category: 'dealerhaende', label: 'Dealer zieht bis 16 und steht ab 17' };
  }

  // Auszahlungen
  const payRe = /\b(\d)\s*(?::|zu|to|für|for)\s*(\d)\b/;
  if (has('payout') || /\b(zahlt|pays?|paid|ausgezahlt|auszahlung)\b/.test(t)) {
    if ((m = payRe.exec(t))) {
      const ratio = `${m[1]}:${m[2]}`;
      if (has('insurance')) return { key: 'payout.insurance', value: ratio, basis: 'material', kind: 'rule', category: 'regeln', variant: 'rule', label: `Versicherung zahlt ${ratio}` };
      if (has('blackjack')) return { key: 'payout.blackjack', value: ratio, basis: 'material', kind: 'rule', category: 'regeln', variant: 'rule', label: `Blackjack zahlt ${ratio}` };
      if (has('win')) return { key: 'payout.win', value: ratio, basis: 'material', kind: 'rule', category: 'regeln', variant: 'rule', label: `Normaler Gewinn zahlt ${ratio}` };
    }
  }

  // Wahrscheinlichkeiten
  const pm = /\b(\d{1,2}(?:\.\d+)?)\s*%/.exec(t);
  if (pm) {
    const p = num(pm[1]);
    const rest = t.replace(pm[0], ' ');
    if (has('dealer') && has('bust')) {
      const um = /\b(?:bei|with|mit|showing|zeigt|shows|has|hat|holding|von|of)\s*(?:einer?\s*|an?\s*|the\s*)?(?:offenen\s*)?(\d{1,2}|ass|ace)\b(?!\s*%)/.exec(rest);
      const up = um ? upValue(um[1]) : null;
      if (up) return { key: `prob.dealerBust:${up}`, value: p, basis: 'math', kind: 'statement', category: 'wahrscheinlichkeiten', label: `Dealer mit offener ${up} überkauft sich in ${pctLabel(p)} der Fälle` };
      return { key: 'prob.dealerBust:all', value: p, basis: 'math', kind: 'statement', category: 'wahrscheinlichkeiten', label: `Dealer überkauft sich insgesamt in ${pctLabel(p)} der Fälle` };
    }
    if (has('bust') && !has('dealer')) {
      const hm = /\b(?:hart\w*|hard|bei|with|on|mit|auf)\s*(?:einer?\s*|a\s*)?(?:hart\w*\s*|hard\s*)?(1[2-9]|20)\b(?!\s*%)/.exec(rest);
      if (hm) return { key: `prob.playerBust:${hm[1]}`, value: p, basis: 'math', kind: 'statement', category: 'wahrscheinlichkeiten', label: `Ziehen mit hart ${hm[1]}: Bust-Wahrscheinlichkeit ${pctLabel(p)}` };
    }
    if (has('blackjack') && (has('probability') || /\b(bekommt|bekommen|get|getting|dealt|erhält|erhalten)\b/.test(t)) && !has('payout') && !has('edge')) {
      return { key: 'prob.blackjack', value: p, basis: 'math', kind: 'statement', category: 'wahrscheinlichkeiten', label: `Wahrscheinlichkeit für einen Blackjack: ${pctLabel(p)}` };
    }
    if (has('edge')) return { key: 'math.houseEdge', value: p, basis: 'math', kind: 'statement', category: 'mathematik', variant: 'info', label: `Hausvorteil: ${pctLabel(p)}` };
  }

  // Tischregeln (Varianten)
  if ((m = /\b(\d)\s*(?:decks|deck|kartendecks|kartenspielen|kartenspiele|paketen|pakete)\b/.exec(t)) && /\b(gespielt|played|uses?|using|verwendet|mit|with|shoe|schuh|spielt)\b/.test(t)) {
    return { key: 'table.decks', value: Number(m[1]), basis: 'material', kind: 'rule', category: 'mechanik', variant: 'info', label: `Gespielt mit ${m[1]} Deck${m[1] === '1' ? '' : 's'}` };
  }
  if (/\b(double after split|das|verdoppeln nach (?:dem )?(?:teilen|split\w*))\b/.test(t) && /\b(erlaubt|allowed|möglich|permitted|darf|dürfen|can|kann)\b/.test(t)) {
    const no = /\b(nicht|not|kein|no|verboten)\b/.test(t);
    return { key: 'rule.das', value: no ? 'nein' : 'ja', basis: 'material', kind: 'rule', category: 'regeln', variant: 'rule', label: `Verdoppeln nach dem Teilen ${no ? 'nicht erlaubt' : 'erlaubt'}` };
  }

  // Strategieaussagen: Hand + Aktion (+ Dealerkarten)
  const acts = findActions(t);
  if (acts.length && (has('player') || has('hand') || has('face') || has('ace') || has('hard') || has('soft') || has('pair') || has('dealer') || has('strategy') || /\b(immer|always|nie|niemals|never|sollte\w*|should|best\w*|optimal\w*|nimm|take)\b/.test(t) || /\b\d{1,2}\b/.test(t))) {
    // Versicherung: "Nimm nie eine Versicherung"
    const ins = acts.find((a) => a.action === 'insurance');
    if (ins && /\b(nimm|nehmen|take|taking|abschliessen|abschließen|accept)\b/.test(t)) {
      const negated = ins.negated || NEG_BEFORE.test(t.slice(0, ins.index)) || /\b(nie|niemals|never|keine?)\b/.test(t);
      return { key: 'strategy:insurance', value: { action: 'insurance', negated, ups: ['A'] }, basis: 'material', kind: 'strategy', category: 'strategien', label: `${negated ? 'Keine' : 'Immer'} Versicherung nehmen` };
    }
    const main = acts.find((a) => a.action !== 'insurance');
    if (main) {
      // Satzteil ohne Dealer-Aktionen ("der Dealer steht ...") für die Hand des Spielers
      const hands = parseHands(t, main.action);
      if (hands.length) {
        const ups = parseUps(t) || ALL_UPS.slice();
        const negated = main.negated;
        const value = { action: main.action, negated, ups };
        const handTxt = hands.length > 4 ? `${HAND_LABEL(hands[0])}–${hands[hands.length - 1].replace(/^\D+/, '')}` : hands.map(HAND_LABEL).join(', ');
        return {
          key: `strategy:${hands.join('|')}`, value, cells: hands, basis: 'material', kind: 'strategy', category: 'strategien',
          label: `${handTxt} gegen ${upsLabel(ups)}: ${negated ? 'nicht ' : ''}${ACTION_LABEL[main.action]}`
        };
      }
    }
  }
  return null;
}

// ---------- Art, Grundlage und Kategorie ----------

const CLAIM_RE = /\b(garantiert\w*|guarantee\w*|immer gewinn\w*|always win\w*|sicher gewinn\w*|sure win|never lose|nie (?:mehr )?verlier\w*|unschlagbar|unbeatable|todsicher|geheim\w*|secret|trick|100 ?%|risikolos|risk[- ]free|ohne risiko|reich werden|get rich|beat the casino|casino schlagen|jedes mal|every time)\b/;
const DEF_RE = /\b(ist ein|ist eine|ist der|ist die|bedeutet|heisst|heißt|nennt man|bezeichnet|versteht man|is called|means|is defined|refers to|is when|spricht man|definition)\b/;
const EXPLAIN_RE = /\b(weil|denn|deshalb|deswegen|daher|darum|sodass|so dass|dadurch|because|since|therefore|thus|that's why|which means|so that|aus diesem grund)\b/;
const EXPERIENCE_RE = /\b(ich habe|ich hatte|ich spielte|ich war|ich bin|wir haben|letzte woche|gestern|heute abend|i played|i was|i had|i lost|i won|we played|my session|last night|in meiner|meine erfahrung|my experience)\b/;
const RULE_RE = /\b(muss|müssen|must|has to|have to|darf|dürfen|may|erlaubt|allowed|verboten|not allowed|regel|regeln|rule|rules|zahlt|pays|gilt|gelten)\b/;
const STRAT_RE = /\b(sollte|sollten|solltest|should|immer|always|nie|niemals|never|best\w*|optimal\w*|empfohlen|empfehl\w*|recommend\w*|richtig|correct)\b/;

const CAT_WEIGHTS = {
  karten: { card: 1, ace: 2, face: 2, deck: 1 },
  spielerhaende: { hand: 1, player: 1, soft: 2, hard: 2, pair: 2, total: 1 },
  dealerhaende: { dealer: 1, upcard: 2, peek: 2 },
  regeln: { rule: 2, payout: 2, blackjack: 1, push: 1, surrender: 1, insurance: 1 },
  mechanik: { round: 2, shoe: 2, bet: 1, session: 1, peek: 1 },
  wahrscheinlichkeiten: { probability: 3, bust: 1 },
  strategien: { strategy: 3, hit: 1, stand: 1, double: 2, split: 2, surrender: 1, counting: 2 },
  mathematik: { ev: 3, edge: 3, variance: 1 },
  fehler: { mistake: 3 },
  risiko: { bankroll: 3, variance: 2, lose: 1 },
  erfahrungen: {},
  allgemein: {}
};

export function classify(norm, concepts, claim) {
  let kind;
  if (EXPERIENCE_RE.test(norm)) kind = 'experience';
  else if (claim && claim.kind) kind = claim.kind;
  else if (DEF_RE.test(norm)) kind = 'definition';
  else if (RULE_RE.test(norm)) kind = 'rule';
  else if (STRAT_RE.test(norm) && concepts.some((c) => ['hit', 'stand', 'double', 'split', 'surrender', 'insurance', 'strategy'].includes(c))) kind = 'strategy';
  else if (EXPLAIN_RE.test(norm)) kind = 'explanation';
  else kind = 'statement';
  if (kind === 'definition' && EXPLAIN_RE.test(norm) && !claim) kind = 'explanation';

  let basis = claim && claim.basis ? claim.basis : 'material';
  if (CLAIM_RE.test(norm)) basis = 'claim';
  else if (!claim && /\d\s*%|\b\d+:\d+\b/.test(norm) && concepts.some((c) => ['probability', 'edge', 'ev'].includes(c))) basis = 'math';

  let category;
  if (kind === 'experience') category = 'erfahrungen';
  else if (concepts.includes('mistake') && /\b(fehler|mistake|falsch|wrong|myth\w*|mythos|irrtum)\b/.test(norm)) category = 'fehler';
  else if (claim && claim.category) category = claim.category;
  else {
    let best = 'allgemein', bestScore = 0;
    for (const [cat, w] of Object.entries(CAT_WEIGHTS)) {
      let s = 0;
      for (const c of concepts) s += w[c] || 0;
      if (cat === 'strategien' && kind === 'strategy') s += 2;
      if (cat === 'regeln' && kind === 'rule') s += 1;
      if (s > bestScore) { best = cat; bestScore = s; }
    }
    category = bestScore >= 2 ? best : 'allgemein';
  }
  return { kind, basis, category };
}

/**
 * Einen Textabschnitt analysieren.
 * @param {{ segments: { text: string, ref?: string }[] }} input
 * @returns {{ language, sentences, items, ignored: { irrelevant, instructions, short } }}
 */
export function analyzeSegments({ segments = [] } = {}) {
  const items = [];
  const ignored = { irrelevant: 0, instructions: 0, short: 0 };
  let sentences = 0;
  const all = segments.map((s) => s.text).join(' ');
  const language = detectLanguage(all);
  for (const seg of segments) {
    for (const s of splitSentences(seg.text)) {
      sentences += 1;
      if (isInstruction(s)) { ignored.instructions += 1; continue; }
      const norm = normalizeSentence(s);
      const words = norm.split(' ').length;
      if (words < MIN_WORDS && !/\d/.test(norm)) { ignored.short += 1; continue; }
      const concepts = conceptsOf(norm);
      const claim = parseClaim(norm, concepts);
      const relevance = relevanceOf(concepts) + (claim ? 3 : 0) + (CLAIM_RE.test(norm) ? 1 : 0);
      if (relevance < MIN_RELEVANCE) { ignored.irrelevant += 1; continue; }
      const cls = classify(norm, concepts, claim);
      const excerpt = shorten(s, 400);
      items.push({
        text: claim ? claim.label : shorten(s, 280),
        excerpt,
        ref: seg.ref || null,
        language: detectLanguage(s) === 'unbekannt' ? language : detectLanguage(s),
        relevance,
        concepts,
        fp: fingerprint(norm, concepts),
        claim: claim ? { key: claim.key, value: claim.value, label: claim.label, variant: claim.variant || null, cells: claim.cells || null } : null,
        ...cls
      });
      if (items.length >= MAX_ITEMS_PER_CHUNK) break;
    }
  }
  return { language, sentences, items, ignored, analyzer: ANALYZER_ID };
}

/** Zwei strukturierte Aussagen gleichen Schlüssels: gleich, Widerspruch oder verträglich? */
export function compareClaims(a, b) {
  if (!a || !b || a.key !== b.key) return 'different';
  if (a.key.startsWith('strategy:')) {
    const va = a.value, vb = b.value;
    const overlap = (va.ups || []).some((u) => (vb.ups || []).includes(u));
    if (!overlap) return 'compatible';
    const sameUps = JSON.stringify(va.ups) === JSON.stringify(vb.ups);
    if (va.action === vb.action) return va.negated === vb.negated ? (sameUps ? 'same' : 'compatible') : 'conflict';
    if (va.negated || vb.negated) return 'compatible'; // "nicht ziehen" vs "stehen" passt zusammen
    return 'conflict';
  }
  if (a.variant === 'info' || b.variant === 'info') return JSON.stringify(a.value) === JSON.stringify(b.value) ? 'same' : 'compatible';
  if (a.key.startsWith('hand.total:')) {
    const x = a.value, y = b.value;
    if (x.blackjack || y.blackjack) return x.blackjack === y.blackjack ? 'same' : 'conflict';
    if (x.total !== y.total) return 'conflict';
    if (x.soft != null && y.soft != null && x.soft !== y.soft) return 'conflict';
    return 'same';
  }
  if (a.key.startsWith('prob.') || a.key.startsWith('math.')) {
    return Math.abs(Number(a.value) - Number(b.value)) <= 1 ? 'same' : 'conflict';
  }
  return JSON.stringify(a.value) === JSON.stringify(b.value) ? 'same' : 'conflict';
}
