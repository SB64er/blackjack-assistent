// Yumeko › Study Learning Engine › Lokale Textanalyse (Phase 3).
//
// Sprachverständnis ohne Sprachmodell und ohne Netz – für deutsche und englische Texte:
//  - Text bereinigen, Sprache erkennen, in Sätze zerlegen (mit Abkürzungen, Dezimalzahlen,
//    Aufzählungen), Zahlwörter in Ziffern umwandeln.
//  - Wörter auf Begriffe (Konzepte) abbilden: "Ass", "ace", "Asse" -> ace; "ziehen", "hit" ->
//    hit. Damit erkennt Yumeko gleiche Aussagen auch in verschiedenen Sprachen und
//    Formulierungen – nicht nur über einzelne Schlüsselwörter.
//  - Fingerabdruck und Ähnlichkeit zweier Aussagen (für doppelte Informationen).
// Reine Logik (läuft im Web Worker und in den Tests).

const NUM_WORDS = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
  'twenty-one': 21, 'twenty one': 21, 'fifty-two': 52, 'fifty two': 52,
  eins: 1, zwei: 2, drei: 3, vier: 4, 'fünf': 5, fuenf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9, zehn: 10, elf: 11,
  'zwölf': 12, zwoelf: 12, dreizehn: 13, vierzehn: 14, 'fünfzehn': 15, sechzehn: 16, siebzehn: 17, achtzehn: 18,
  neunzehn: 19, zwanzig: 20, einundzwanzig: 21, zweiundfünfzig: 52
};
// Zusammengesetzte Zahlwörter 21–99 ("zweiundvierzig", "forty-two")
{
  const unitsDe = ['', 'ein', 'zwei', 'drei', 'vier', 'fünf', 'sechs', 'sieben', 'acht', 'neun'];
  const tensDe = { 20: 'zwanzig', 30: 'dreissig', 40: 'vierzig', 50: 'fünfzig', 60: 'sechzig', 70: 'siebzig', 80: 'achtzig', 90: 'neunzig' };
  const unitsEn = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
  const tensEn = { 20: 'twenty', 30: 'thirty', 40: 'forty', 50: 'fifty', 60: 'sixty', 70: 'seventy', 80: 'eighty', 90: 'ninety' };
  for (const [t, w] of Object.entries(tensDe)) {
    NUM_WORDS[w] = Number(t);
    if (w === 'dreissig') NUM_WORDS['dreißig'] = 30;
    for (let u = 1; u <= 9; u++) NUM_WORDS[`${unitsDe[u]}und${w}`] = Number(t) + u;
  }
  for (const [t, w] of Object.entries(tensEn)) {
    NUM_WORDS[w] = Number(t);
    for (let u = 1; u <= 9; u++) { NUM_WORDS[`${w}-${unitsEn[u]}`] = Number(t) + u; NUM_WORDS[`${w} ${unitsEn[u]}`] = Number(t) + u; }
  }
}
const NUM_KEYS = Object.keys(NUM_WORDS).sort((a, b) => b.length - a.length);

/**
 * Begriffe (Konzepte) mit Wortformen in Deutsch und Englisch. Gewicht = Bedeutung für
 * Blackjack (0 = allgemein, 1 = Blackjack-Begriff, 2 = sehr spezifisch).
 */
export const CONCEPTS = {
  blackjack: { w: 2, words: ['blackjack', 'black jack', '21er', 'natural', 'natürlicher'] },
  dealer: { w: 2, words: ['dealer', 'croupier', 'kartengeber', 'geber', 'bank', 'spielbank'] },
  player: { w: 1, words: ['spieler', 'player', 'players', 'spielerin'] },
  card: { w: 1, words: ['karte', 'karten', 'card', 'cards', 'spielkarte', 'spielkarten'] },
  ace: { w: 2, words: ['ass', 'asse', 'assen', 'ace', 'aces'] },
  face: { w: 2, words: ['bildkarte', 'bildkarten', 'bild', 'bilder', 'face', 'picture', 'king', 'kings', 'könig', 'koenig', 'könige', 'queen', 'queens', 'dame', 'damen', 'jack', 'jacks', 'bube', 'buben', 'zehner', 'zehnerkarte', 'zehnerkarten', 'zehnwertig', 'zehnwertige', 'zehnwertigen', 'ten-card', 'ten-value', 'tens'] },
  deck: { w: 2, words: ['deck', 'decks', 'kartendeck', 'kartendecks', 'kartenspiel', 'paket', 'pakete'] },
  shoe: { w: 2, words: ['shoe', 'schuh', 'kartenschlitten', 'shuffle', 'mischen', 'gemischt', 'shuffled', 'penetration'] },
  hand: { w: 1, words: ['hand', 'hände', 'haende', 'hands', 'blatt'] },
  total: { w: 1, words: ['summe', 'total', 'punkte', 'punktzahl', 'points', 'wert', 'value', 'worth', 'zählt', 'zaehlt', 'counts', 'count', 'zählen'] },
  soft: { w: 2, words: ['soft', 'weich', 'weiche', 'weichen', 'weicher'] },
  hard: { w: 2, words: ['hard', 'hart', 'harte', 'harten', 'harter'] },
  pair: { w: 2, words: ['paar', 'paare', 'pair', 'pairs', 'pärchen', 'doppel'] },
  bust: { w: 2, words: ['bust', 'busts', 'busted', 'überkauft', 'ueberkauft', 'überkaufen', 'überkauf', 'über 21', 'over 21', 'verkauft'] },
  hit: { w: 2, words: ['hit', 'hits', 'hitting', 'ziehen', 'ziehe', 'zieht', 'zieh', 'ziehst', 'draw', 'draws', 'karte nehmen', 'noch eine karte'] },
  stand: { w: 2, words: ['stand', 'stands', 'standing', 'stehen', 'stehe', 'steht', 'steh', 'stehst', 'stay', 'stick', 'bleiben'] },
  double: { w: 2, words: ['double', 'doubles', 'doubling', 'double down', 'verdoppeln', 'verdoppelt', 'verdopple', 'verdopple', 'doppeln'] },
  split: { w: 2, words: ['split', 'splits', 'splitting', 'splitten', 'teilen', 'teilt', 'teile', 'aufteilen'] },
  surrender: { w: 2, words: ['surrender', 'aufgeben', 'aufgabe', 'kapitulation'] },
  insurance: { w: 2, words: ['insurance', 'versicherung', 'versichern', 'even money'] },
  peek: { w: 2, words: ['peek', 'hole card', 'holecard', 'verdeckte karte', 'lochkarte'] },
  upcard: { w: 2, words: ['upcard', 'up card', 'offene karte', 'aufgedeckte karte', 'dealerkarte', 'showing', 'zeigt'] },
  bet: { w: 1, words: ['einsatz', 'einsätze', 'bet', 'bets', 'wette', 'setzen', 'wager', 'stake'] },
  payout: { w: 2, words: ['auszahlung', 'zahlt', 'pays', 'payout', 'paid', 'ausgezahlt', 'quote', '3:2', '6:5', '2:1', '1:1'] },
  win: { w: 1, words: ['gewinnen', 'gewinnt', 'gewinnst', 'gewinn', 'gewonnen', 'win', 'wins', 'winning', 'sieg'] },
  lose: { w: 1, words: ['verlieren', 'verliert', 'verloren', 'verlierst', 'verlust', 'verluste', 'lose', 'loses', 'loss', 'losses', 'losing'] },
  push: { w: 2, words: ['push', 'unentschieden', 'gleichstand', 'tie', 'egalité'] },
  probability: { w: 1, words: ['wahrscheinlichkeit', 'wahrscheinlichkeiten', 'chance', 'chancen', 'probability', 'probabilities', 'odds', 'likely', 'wahrscheinlich'] },
  edge: { w: 2, words: ['hausvorteil', 'house edge', 'edge', 'vorteil', 'advantage', 'rtp', 'auszahlungsquote'] },
  ev: { w: 2, words: ['erwartungswert', 'expected value', 'ev', 'erwartung', 'expectation'] },
  variance: { w: 2, words: ['varianz', 'variance', 'schwankung', 'schwankungen', 'standardabweichung', 'standard deviation'] },
  strategy: { w: 1, words: ['strategie', 'strategy', 'basic strategy', 'grundstrategie', 'basisstrategie', 'strategietabelle', 'chart', 'tabelle'] },
  counting: { w: 2, words: ['zählen', 'card counting', 'kartenzählen', 'hi-lo', 'hilo', 'true count', 'running count', 'count'] },
  bankroll: { w: 2, words: ['bankroll', 'budget', 'kapital', 'spielkapital', 'stop loss', 'stop-loss', 'verlustlimit', 'limit', 'limits', 'kelly', 'einsatzhöhe', 'bet sizing', 'risiko', 'risk', 'ruin'] },
  session: { w: 1, words: ['session', 'sitzung', 'spielabend', 'casino', 'kasino', 'tisch', 'table'] },
  rule: { w: 1, words: ['regel', 'regeln', 'rule', 'rules', 'erlaubt', 'allowed', 'verboten', 'not allowed', 'darf', 'dürfen', 'muss', 'müssen', 'must'] },
  mistake: { w: 1, words: ['fehler', 'mistake', 'mistakes', 'falsch', 'wrong', 'irrtum', 'mythos', 'myth', 'myths', 'error'] },
  round: { w: 1, words: ['runde', 'runden', 'round', 'rounds', 'spielrunde', 'austeilen', 'deal', 'dealt', 'ausgeteilt', 'teilt aus'] }
};

// Wortform -> Konzept (einzelne Wörter) und Mehrwort-Ausdrücke.
const WORD_CONCEPT = new Map();
const PHRASES = [];
for (const [id, c] of Object.entries(CONCEPTS)) {
  for (const w of c.words) {
    if (/[\s:%-]/.test(w) && w.length > 1) PHRASES.push([w, id]);
    else if (!WORD_CONCEPT.has(w)) WORD_CONCEPT.set(w, id);
  }
}
PHRASES.sort((a, b) => b[0].length - a[0].length);

const STOP_DE = new Set('der die das den dem des ein eine einer eines einem einen und oder aber auch als am an auf aus bei bis da dann dass daß dem denn dich dir doch du er es für fuer hat hatte hier ich ihr im in ist ja jetzt kann man mit nach nicht noch nur ob sehr sich sie sind so über um und uns von vor war was weil wenn wer wie wir wird wo zu zum zur immer wieder diese dieser dieses welche welcher wird werden wurde haben habe sein seine ihre'.split(' '));
const STOP_EN = new Set('the a an and or but also as at on in of to for from by with is are was were be been being it its this that these those you your we our they their he she his her i me my not no do does did can could will would should shall may might than then there here when where which who what how if so just very more most some any all'.split(' '));

/** Text vereinheitlichen (Unicode, Anführungszeichen, Leerzeichen). */
export function cleanText(text) {
  return String(text ?? '')
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/[  -​  　]/g, ' ')
    .replace(/[’‘`´]/g, "'")
    .replace(/[“”„«»]/g, '"')
    .replace(/[‐‑‒–—]/g, '-')
    .replace(/­/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Sprache schätzen: 'de' | 'en' | 'unbekannt'. */
export function detectLanguage(text) {
  const words = String(text || '').toLowerCase().match(/\p{L}+/gu) || [];
  let de = 0, en = 0;
  for (const w of words) { if (STOP_DE.has(w)) de += 1; if (STOP_EN.has(w)) en += 1; }
  if (/[äöüß]/i.test(text)) de += 2;
  if (de + en < 3) return 'unbekannt';
  return de >= en ? 'de' : 'en';
}

const ABBR = /(?:\b(?:z|d|u|v|s|bzw|ca|usw|etc|vgl|evtl|ggf|inkl|nr|bzw|e|i|vs|mr|mrs|dr|st|no|min|max|sek|std|bspw|zb|dh|ua|uvm|ff)\.)$/i;

/**
 * Text in Sätze zerlegen. Absätze, Aufzählungen und Zeilen von Untertiteln bleiben getrennt.
 * @returns {string[]}
 */
export function splitSentences(text) {
  const out = [];
  for (const block of cleanText(text).split(/\n\s*\n|\n(?=\s*(?:[-•*▪●]|\d{1,2}[.)])\s)/)) {
    const flat = block.replace(/\n/g, ' ').replace(/^\s*(?:[-•*▪●]|\d{1,2}[.)])\s+/, '').trim();
    if (!flat) continue;
    let start = 0;
    const re = /[.!?]+(?=\s+["(]?[\p{Lu}\d])|[.!?]+$/gu;
    let m;
    while ((m = re.exec(flat))) {
      const end = m.index + m[0].length;
      const piece = flat.slice(start, end);
      // Abkürzungen ("z.B.", "vs.") und Dezimalzahlen nicht als Satzende werten
      if (m[0] === '.' && ABBR.test(piece.trim())) continue;
      out.push(piece.trim());
      start = end;
    }
    const rest = flat.slice(start).trim();
    if (rest) out.push(rest);
  }
  // sehr lange "Sätze" (z. B. Transkripte ohne Satzzeichen) in Stücke von ~40 Wörtern teilen
  const res = [];
  for (const s of out) {
    const words = s.split(' ');
    if (words.length <= 60) { res.push(s); continue; }
    for (let i = 0; i < words.length; i += 40) res.push(words.slice(i, i + 40).join(' '));
  }
  return res.filter((s) => /\p{L}/u.test(s));
}

/** Kleinschreibung + Zahlwörter -> Ziffern + Schreibweisen vereinheitlichen. */
export function normalizeSentence(s) {
  let t = ` ${cleanText(s).toLowerCase()} `;
  for (const k of NUM_KEYS) t = t.replace(new RegExp(`([^\\p{L}])${k}(?=[^\\p{L}])`, 'gu'), `$1${NUM_WORDS[k]}`);
  t = t
    .replace(/(\d),(\d)/g, '$1.$2')                    // 42,5 % -> 42.5 %
    .replace(/(\d)\s*(?:prozent|percent|per cent)/g, '$1 %')
    .replace(/(\d)\s+%/g, '$1 %')
    .replace(/\s+/g, ' ');
  return t.trim();
}

/** Wörter (inkl. Zahlen, 3:2, %). */
export function tokenize(norm) {
  return norm.match(/\d+(?::\d+|\.\d+)?|%|[\p{L}][\p{L}'-]*/gu) || [];
}

/** Sehr einfacher Wortstamm (de/en), damit "Karten"/"Karte", "splits"/"split" gleich werden. */
export function stem(w) {
  if (w.length <= 3 || /^\d/.test(w)) return w;
  let s = w;
  for (const suf of ['ungen', 'ung', 'ingen', 'ing', 'ed', 'es', 'en', 'er', 'em', 'e', 's', 'n']) {
    if (s.length - suf.length >= 3 && s.endsWith(suf)) { s = s.slice(0, -suf.length); break; }
  }
  return s;
}

/** Begriffe eines (normalisierten) Satzes. */
export function conceptsOf(norm) {
  const found = new Set();
  let rest = ` ${norm} `;
  for (const [p, id] of PHRASES) {
    if (rest.includes(` ${p} `) || (/[%:]/.test(p) && rest.includes(p))) { found.add(id); rest = rest.split(p).join(' '); }
  }
  for (const w of tokenize(rest)) {
    // zusammengesetzte Wörter mit Bindestrich ("Bust-Wahrscheinlichkeit") auch in Teilen prüfen
    for (const part of w.includes('-') ? [w, ...w.split('-')] : [w]) {
      const id = WORD_CONCEPT.get(part) || WORD_CONCEPT.get(stem(part));
      if (id) found.add(id);
    }
  }
  return [...found];
}

/** Relevanz für Blackjack (Summe der Begriffsgewichte). */
export function relevanceOf(concepts) {
  return concepts.reduce((s, c) => s + (CONCEPTS[c] ? CONCEPTS[c].w : 0), 0);
}

/**
 * Fingerabdruck einer Aussage: Begriffe + Zahlen + Wortstämme ohne Füllwörter.
 * Begriffe sind sprachunabhängig, dadurch werden auch übersetzte Aussagen als gleich erkannt.
 */
export function fingerprint(norm, concepts = conceptsOf(norm)) {
  const set = new Set(concepts.map((c) => `#${c}`));
  for (const w of tokenize(norm)) {
    if (STOP_DE.has(w) || STOP_EN.has(w)) continue;
    if (WORD_CONCEPT.has(w) || WORD_CONCEPT.has(stem(w))) continue; // schon als Begriff erfasst
    if (/^\d/.test(w) || w === '%') set.add(w);
    else if (w.length > 2) set.add(stem(w));
  }
  return [...set].sort();
}

/** Ähnlichkeit zweier Fingerabdrücke (Dice-Koeffizient 0..1); Zahlen müssen übereinstimmen. */
export function similarity(a, b) {
  if (!a.length || !b.length) return 0;
  const A = new Set(a), B = new Set(b);
  const numsA = a.filter((x) => /^\d|%/.test(x)), numsB = b.filter((x) => /^\d|%/.test(x));
  if (numsA.join() !== numsB.join() && numsA.length && numsB.length) return 0; // andere Zahlen = andere Aussage
  let inter = 0;
  for (const x of A) if (B.has(x)) inter += 1;
  return (2 * inter) / (A.size + B.size);
}

/** Satz kürzen (Anzeige), ohne Wörter abzuschneiden. */
export function shorten(s, max = 280) {
  const t = cleanText(s).replace(/\s+/g, ' ');
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max - 20))} …`;
}
