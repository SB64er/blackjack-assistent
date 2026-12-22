// Yumeko-Lernzentrum (ab 0.11.0): Datenquellen der vier Bereiche Karten, AI Table, Study, Brain.
//
// WICHTIG: Hier gibt es bewusst KEINE KI, keine Lernalgorithmen, keine Strategien und keine
// Beispieldaten. Alle Funktionen liefern den leeren Startzustand (0, 0 %, leere Listen).
// Die Oberflächen lesen ihre Anzeigen ausschliesslich über diese Funktionen. Sobald die neue
// Yumeko-KI entwickelt ist, wird sie hier angeschlossen – die Ansichten bleiben unverändert.
//
// Ab 0.12.0 (Yumeko Phase 1) ist der Agent Core angeschlossen: Alle Funktionen nehmen
// optional den gemeinsamen Agent (ctx.yumeko) entgegen und lesen Zahlen und Listen aus
// Yumekos Gedächtnis. Ohne Agent bzw. mit leerem Gedächtnis bleibt alles 0 / leer.
//
// `YUMEKO_READY` bleibt aus Kompatibilität bestehen (immer false). Ob ein Lernbereich bedienbar
// ist, entscheidet jetzt `areaReady()`: erst wenn ein Lernmodul für den Bereich angemeldet ist.
import { formatCompact } from '../core/number-format.js';
import { sessionReport, moneyTone } from '../yumeko-agent/table/session-report.js';

export const YUMEKO_READY = false;

/** Ist der Lernbereich bedienbar? (Phase 1: nie – es gibt noch kein Lernmodul.) */
export function areaReady(agent, area) {
  return !!(agent && agent.learning && agent.learning.isAvailable(area) && agent.ready && !agent.snapshot.readOnly);
}

const lists = (agent) => (agent && agent.ready && agent.lists) || null;
const stateOf = (agent) => (agent && agent.snapshot && agent.snapshot.state) || { state: 'idle' };
const runningTaskArea = (agent) => {
  const cur = agent && agent.tasks && agent.tasks.current;
  return cur ? cur.task.area : null;
};
const fmtDate = (iso) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('de-CH');
};
const VERIFY_TEXT = { new: 'New – Prüfung ausstehend', unverified: 'Unverified – nicht überprüft', verified: 'Verified – überprüft', conflict: 'Conflict – Widerspruch', rejected: 'Rejected – widerlegt', outdated: 'Veraltet' };
const textOf = (c) => (c == null ? '' : typeof c === 'string' ? c : (c.text || c.title || c.name || ''));

/** Hinweis für deaktivierte Funktionen. */
export const NOT_READY_TEXT = 'Folgt, sobald Yumeko lernen kann.';

/** Unterseiten des Lernzentrums (Route = Ansicht in app.js). */
export const SUBPAGES = Object.freeze({
  karten: 'lz-karten',
  table: 'lz-table',
  study: 'lz-study',
  brain: 'lz-brain'
});

// ---------- Karten ----------

export const KARTEN_TABS = Object.freeze([
  { id: 'cards', label: 'Einzelkarten', sub: 'Jede Karte von 2 bis Ass und ihr Wert' },
  { id: 'player', label: 'Spielerhände', sub: 'Alle Handsummen mit zwei oder mehr Karten' },
  { id: 'dealer', label: 'Dealer-Hände', sub: 'Von der offenen Karte bis zur Endhand' },
  { id: 'matrix', label: 'Spieler × Dealer', sub: 'Jede Spielerhand gegen jede offene Dealerkarte' },
  { id: 'types', label: 'Handtypen', sub: 'Harte und weiche Hände, Paare, Blackjack und Bust' },
  { id: 'decks', label: 'Kartendecks', sub: 'Spielsituationen mit einem oder mehreren Decks' }
]);

/** Lernstände 0 = neu, 1 = gesehen, 2 = geübt, 3 = sicher. */
export const LEVELS = Object.freeze(['neu', 'gesehen', 'geübt', 'sicher']);

/**
 * Lernstand des Bereichs Karten. Leer: alles 0 %, jede Karte/Hand/Situation "neu".
 * Ab 0.13.0 (Phase 2) kommen alle Werte aus Yumekos Kartenlernen (agent.cardLearning), das
 * seinen Stand ausschliesslich aus den tatsächlich im Brain gespeicherten Einträgen aufbaut.
 * opts.decks / opts.rule wählen die Dealer-Verteilung (Deckzahl der Seite, Tischregel Soft 17).
 */
export function kartenProgress(agent = null, opts = {}) {
  const base = {
    total: 0,                                   // Prozent gesamt
    tabs: Object.fromEntries(KARTEN_TABS.map((t) => [t.id, 0])),
    cards: {}, hands: {}, matrix: {},           // fehlender Eintrag = 0 (neu)
    dealer: null,                               // { [Dealerkarte]: { '17': p, …, bust: p } }
    dealerMax: null,
    typeCounts: { hard: 0, soft: 0, pair: 0, blackjack: 0, bust: 0 },
    tabCounts: null,
    stats: null
  };
  const cl = agent && agent.ready && agent.cardLearning;
  if (cl && cl.loaded) {
    const s = cl.status(opts);
    return { ...base, total: s.total, tabs: { ...base.tabs, ...s.tabs }, cards: s.cards, hands: s.hands, matrix: s.matrix, dealer: s.dealer, dealerMax: s.dealerMax, typeCounts: s.typeCounts, tabCounts: s.tabCounts, stats: s.stats };
  }
  const l = lists(agent);
  if (!l) return base;
  // Ohne Lernmodul: Lernstand je Karte direkt aus dem Gedächtnis (Kategorie "card", content: { rank, level }).
  for (const r of l.card) {
    const c = r.content || {};
    if (c.rank != null && c.level != null) base.cards[c.rank] = Math.max(0, Math.min(3, Number(c.level) || 1));
  }
  for (const r of l['player-hand']) {
    const c = r.content || {};
    if (c.hand != null) base.hands[c.hand] = Math.max(0, Math.min(3, Number(c.level) || 1));
  }
  return base;
}

/** Lerngeschwindigkeiten (Anzeige). */
export const KARTEN_SPEEDS = Object.freeze([{ id: 'langsam', label: 'Langsam' }, { id: 'normal', label: 'Normal' }, { id: 'schnell', label: 'Schnell' }]);

/**
 * Bedienzustand des Kartenlernens – entspricht immer der tatsächlichen Aktivität:
 *   mode: 'off' (kein Lernmodul) | 'idle' | 'running' | 'paused' | 'error' | 'done'
 */
export function kartenControl(agent = null) {
  const out = { mode: 'off', state: stateOf(agent), speed: 'normal', live: null, stage: null, task: null };
  if (!areaReady(agent, 'karten') || !agent.cardLearning) return out;
  const cl = agent.cardLearning;
  const st = cl.status();
  out.speed = st.speed;
  out.live = st.live;
  out.stage = st.stage;
  out.task = cl.task || null;
  const cur = agent.tasks && agent.tasks.current;
  const mine = (t) => t && (t.type === 'karten.lernen' || t.type === 'karten.pruefen');
  if (cur && mine(cur.task)) out.mode = 'running';
  else if (mine(out.task) && out.task.status === 'queued') out.mode = 'running';
  else if (mine(out.task) && out.task.status === 'paused') out.mode = 'paused';
  else if (out.state.state === 'error') out.mode = 'error';
  else if (st.complete) out.mode = 'done';
  else out.mode = 'idle';
  out.reviewing = out.mode === 'running' && ((cur && cur.task.type === 'karten.pruefen') || out.state.state === 'reviewing');
  return out;
}

/** Lernzeit lesbar (z. B. "3 min 20 s"). */
export function formatLearnTime(ms) {
  const s = Math.round((Number(ms) || 0) / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${s % 60} s`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

// ---------- AI Table ----------

const OUT_TEXT = { win: 'Win', loss: 'Lose', bust: 'Bust', push: 'Gleichstand' };
const ACT_LABEL = { stand: 'Stand', hit: 'Hit', double: 'Double', split: 'Split' };
const ACT_DE = { stand: 'Stehen', hit: 'Ziehen', double: 'Verdoppeln', split: 'Teilen' };
const MODE_LABEL = { learning: 'Random Learning', auto: 'Auto Learning', targeted: 'Targeted Learning', validation: 'Validation Learning', conflict: 'Conflict Learning', error: 'Error Learning', free: 'Free Play', scenario: 'Scenario', survival: 'Survival', mission: 'Mission', test: 'Strategy Test' };
const LEARN_STATUS = { learning: 'Lernt', complete: 'Lernauftrag erfüllt', blocked: 'Stillstand – Prüfbedarf', idle: 'Bereit' };
export const TABLE_SPEEDS = Object.freeze(['1×', '5×', '20×', 'Max']);

function cellText(cell) {
  if (!cell) return '';
  const [s, u] = cell.split(':');
  const m = /^([HSP])(\w+)$/.exec(s);
  const st = !m ? s : m[1] === 'P' ? `Paar ${m[2] === 'A' ? 'Asse' : m[2]}` : `${m[1] === 'H' ? 'Hart' : 'Soft'} ${m[2]}`;
  return `${st} gegen ${u === 'A' ? 'Ass' : u}`;
}

/** Beträge und Rundenzahlen in Knöpfen: bis 7 Stellen genau, darüber kompakt (K, Mio, Mrd, Bio). */
export const tileNumber = (n) => (Math.abs(n) < 1e7 ? Math.round(n).toLocaleString('de-CH') : formatCompact(n));

/**
 * Zustand des virtuellen Trainingstischs (Sim-Geld, kein Echtgeld). Ab 0.15.0 (Phase 5) vollständig
 * aus Yumekos AI Table (agent.aiTable): tatsächlich gespielte Runden, Gesamtzähler, Lernstand.
 */
export function tableState(agent = null) {
  const t = {
    running: 'stopped',                          // 'running' | 'paused' | 'stopped'
    hand: null,                                  // { no, of }
    dealer: { cards: [], total: null },
    player: { cards: [], label: null },
    result: null,                                // { tone, text }
    credit: null, bet: null,
    settings: { hands: null, bet: null, decks: null, capital: null, target: null, rules: null, mode: null },
    report: null, tone: 'flat',                  // Phase 11: Auswertung der Einheit, Farbton gegenüber dem Startkapital
    stats: { hands: 0, win: 0, loss: 0, bust: 0, push: 0 },
    bankroll: [],                                // Verlauf Sim-Geld (aktuelle/letzte Einheit)
    decision: null,                              // { hand, title, reason }
    log: [],                                     // [{ ok, text, hand }]
    errors: 0, progress: 0,
    saveToBrain: false,
    speed: null, mode: null, lastAction: null, learn: null, live: null, loaded: false, open: false,
    monitor: null                                // Phase 10: Learning Monitor (nur echte Werte)
  };
  if (!agent || !agent.ready) return t;
  t.stats = { ...agent.snapshot.results };
  const st = stateOf(agent).state;
  if (st === 'playing') t.running = 'running';
  else if (st === 'paused' && runningTaskArea(agent) === 'table') t.running = 'paused';
  t.progress = agent.snapshot.progress || 0;
  const at = agent.aiTable;
  if (!at || !at.loaded) return t;
  const s = at.status();
  t.loaded = true;
  t.settings = { hands: s.settings.rounds == null ? 'Unbegrenzt' : tileNumber(s.settings.rounds), bet: tileNumber(s.settings.bet), decks: s.settings.decks, capital: tileNumber(s.settings.capital), target: tileNumber(s.settings.target), rules: s.rules.label.replace(/^\d+ Decks? · /, ''), mode: MODE_LABEL[s.settings.mode] };
  t.mode = s.settings.mode;
  t.speed = s.settings.speed;
  t.saveToBrain = !!s.settings.saveToBrain;
  t.stats = { hands: s.totals.hands, win: s.totals.win, loss: s.totals.loss, bust: s.totals.bust, push: s.totals.push };
  t.errors = s.totals.errors;
  t.learn = s.learn;
  t.progress = s.learn ? s.learn.progress : 0;
  if (s.learn && s.learn.detail) t.monitor = learnMonitor(s.learn, s, agent);
  t.live = s.live;
  const cur = agent.tasks && agent.tasks.current;
  const mine = cur && cur.task.type === 'table.training';
  if (s.task) {
    t.open = true;
    t.running = mine || s.task.status === 'queued' || s.task.status === 'running' ? 'running' : (s.task.status === 'paused' ? 'paused' : 'stopped');
  } else t.running = 'stopped';
  const sess = s.session;
  if (sess) {
    t.hand = { no: sess.rounds + (sess.checkRounds || 0), of: sess.target };
    t.credit = tileNumber(sess.credit);
    t.bet = tileNumber(sess.lastBet || 10);
    t.report = sessionReport(sess);
    t.bankroll = t.report.series;
    t.tone = moneyTone(sess.credit, sess.capital);
  }
  const last = s.last;
  if (last) {
    t.dealer = { cards: last.dealer, total: last.dealerBlackjack ? 'BJ' : last.dealerTotal > 21 ? `${last.dealerTotal} Bust` : last.dealerTotal };
    t.player = { cards: last.hands.flatMap((h, i) => (i ? ['|', ...h.cards] : h.cards)), label: last.hands.map((h) => (h.blackjack ? 'BJ' : h.total > 21 ? `${h.total} Bust` : h.total)).join(' / ') };
    const net = last.net;
    t.result = { tone: net > 0 ? 'win' : net < 0 ? 'loss' : 'push', text: `Runde ${last.no}: ${last.hands.map((h) => OUT_TEXT[h.outcome]).join(' / ')} · ${net > 0 ? '+' : ''}${net} Sim-Geld${last.checked === false ? ' · Nachprüfung fehlgeschlagen' : ''}` };
    const d = last.decisions[last.decisions.length - 1];
    if (d) {
      t.lastAction = d.action;
      t.decision = { hand: last.no, title: `${cellText(d.cell)}: ${ACT_DE[d.action]}`, reason: `${d.reason || ''}${d.q === 'error' ? ` Bewertung: ${d.qNote || 'nachweislich schlechter'}.` : d.q === 'good' ? ' Bewertung: nach bisheriger Erfahrung richtig (unabhängig vom Ausgang der Hand).' : ''}` };
    } else {
      t.decision = { hand: last.no, title: last.dealerBlackjack ? 'Dealer-Blackjack' : 'Blackjack', reason: 'Keine Entscheidung nötig – die Runde war nach dem Austeilen entschieden.' };
    }
  }
  t.log = (s.log || []).map((l) => ({ ok: l.ok, text: l.text, hand: l.hand }));
  return t;
}

/**
 * Learning Monitor (Phase 10): kompakte, tatsächliche Werte des Lernauftrags. Grosse Zahlen
 * werden in der Ansicht mit der kompakten Darstellung (K/Mio/Mrd/Bio) gezeigt.
 */
function learnMonitor(L, s, agent) {
  const d = L.detail;
  const m = L.monitor || {};
  const cur = agent.tasks && agent.tasks.current;
  const running = !!(cur && cur.task.type === 'table.training');
  let status = running ? 'Lernt' : (LEARN_STATUS[m.status] || 'Bereit');
  if (L.complete) status = LEARN_STATUS.complete;
  return {
    progress: L.progress, complete: !!L.complete,
    rounds: L.rounds, checkRounds: (s.totals && s.totals.checkRounds) || 0,
    reachable: d.reachable, explored: d.explored, verified: d.verified,
    missing: d.missing.length, unverified: d.unverified.length, conflicts: d.conflicts.length,
    errorsOpen: L.errorsOpen || 0, errorsCorrected: L.errorsCorrected || 0, errorsHistoric: L.errorsHistoric || 0,
    unreachable: d.unreachable || 0, reviews: m.reviews || 0,
    mode: m.modeLabel || null, task: running ? (m.task || null) : null, reason: m.reason || null,
    status, stagnation: m.stagnation ? { label: m.stagnation.label, cause: m.stagnation.cause } : null
  };
}

export { ACT_LABEL, MODE_LABEL };

// ---------- Study ----------

export const STUDY_TYPES = Object.freeze([
  { id: 'yt', label: 'YouTube' },
  { id: 'vid', label: 'Video' },
  { id: 'doc', label: 'Dokument' },
  { id: 'txt', label: 'Text' }
]);

export const STUDY_FILTERS = Object.freeze([
  { id: 'all', label: 'Alle' },
  { id: 'busy', label: 'In Arbeit' },
  { id: 'open', label: 'Offen' },
  { id: 'done', label: 'Verarbeitet' }
]);

/** Filter der Learning Insights (ab 0.14.0). */
export const INSIGHT_FILTERS = Object.freeze([
  { id: 'all', label: 'Alle' },
  { id: 'new', label: 'Neu' },
  { id: 'known', label: 'Bekannt' },
  { id: 'conflict', label: 'Widerspruch' },
  { id: 'check', label: 'Zu prüfen' }
]);

// Bearbeitungszustand einer Lernquelle -> Anzeige [Text, CSS-Klasse, Filtergruppe]
export const SOURCE_STATE = Object.freeze({
  open: ['Offen', '', 'open'],
  queued: ['Warteschlange', 'is-busy', 'busy'],
  running: ['In Bearbeitung', 'is-busy', 'busy'],
  paused: ['Pausiert', 'is-paused', 'busy'],
  done: ['Abgeschlossen', 'is-done', 'done'],
  error: ['Fehler', 'is-error', 'open']
});
const STUDY_VERIFY = { new: ['Neu', 'is-new'], unverified: ['Nicht überprüft', 'is-check'], verified: ['Überprüft', 'is-done'], conflict: ['Widerspruch', 'is-error'], rejected: ['Abgelehnt', 'is-rejected'], outdated: ['Veraltet', ''] };
const TYPE_LABEL = { yt: 'YouTube', vid: 'Video', doc: 'Dokument', txt: 'Text' };
const KIND_LABEL = { rule: 'Regel', definition: 'Definition', explanation: 'Erklärung', strategy: 'Strategie', statement: 'Aussage', experience: 'Erfahrungsbericht' };
const BASIS_LABEL = { math: 'Mathematisch überprüfbar', material: 'Aussage aus Lernmaterial', claim: 'Unbestätigte Behauptung' };
const CAT_LABEL = {
  karten: 'Kartenwissen', spielerhaende: 'Spielerhände', dealerhaende: 'Dealer-Hände', regeln: 'Blackjack-Regeln', mechanik: 'Spielmechanik',
  wahrscheinlichkeiten: 'Wahrscheinlichkeiten', strategien: 'Strategien', mathematik: 'Mathematische Erkenntnisse', erfahrungen: 'Spielerfahrungen',
  fehler: 'Fehler und Korrekturen', risiko: 'Risikomanagement', allgemein: 'Allgemeines Blackjack-Wissen'
};
const fmtSize = (b) => (!b ? '' : b > 1048576 ? `${(b / 1048576).toFixed(1).replace('.', ',')} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const fmtDateTime = (iso) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('de-CH', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};

/** Lernquelle (Gedächtnis-Eintrag) -> Anzeige in der Learning Library. */
export function studySource(r, status = null) {
  const c = r.content || {};
  const st = status || (SOURCE_STATE[c.status] ? c.status : 'open');
  const ins = c.insights || null;
  const meta = [TYPE_LABEL[c.type] || 'Text', c.fileName && c.type !== 'txt' ? c.fileName : null, c.extract && c.extract.pages ? `${c.extract.pages} Seiten` : null,
    ins ? `${ins.total} Erkenntnisse` : (c.hasText ? fmtDate(c.addedAt || r.createdAt) : 'ohne Text')].filter(Boolean).join(' · ');
  return {
    id: r.id, tag: c.tag || 'TXT', title: c.title || textOf(c) || 'Lernquelle', meta,
    status: st, statusLabel: SOURCE_STATE[st][0], statusCls: SOURCE_STATE[st][1], group: SOURCE_STATE[st][2],
    progress: st === 'done' ? 100 : (c.progress || 0), type: c.type, hasText: !!c.hasText, waiting: c.waiting || null,
    details: [
      ['Quellen-ID', r.id],
      ['Titel', c.title || '—'],
      ['Lernmaterialtyp', TYPE_LABEL[c.type] || '—'],
      ...(c.fileName ? [['Dateiname', `${c.fileName}${c.size ? ` (${fmtSize(c.size)})` : ''}`]] : []),
      ...(c.url ? [['YouTube-Link', c.url]] : []),
      ...(c.videoInfo && c.videoInfo.author ? [['Kanal', c.videoInfo.author]] : []),
      ...(c.video && c.video.duration ? [['Videodauer', formatLearnTime(c.video.duration * 1000)]] : []),
      ['Hinzugefügt am', fmtDateTime(c.addedAt || r.createdAt)],
      ['Bearbeitungsstatus', SOURCE_STATE[st][0]],
      ['Lernfortschritt', `${st === 'done' ? 100 : (c.progress || 0)} %`],
      ['Extraktion', c.extract ? `${c.extract.method} · ${c.extract.chars.toLocaleString('de-CH')} Zeichen${c.extract.truncated ? ' (gekürzt)' : ''}` : 'Noch kein Text'],
      ['Extrahierte Erkenntnisse', ins ? String(ins.total) : '0'],
      ...(ins ? [['Ergebnis letzter Durchgang', `${ins.relevant} relevant · ${ins.new} neu · ${ins.known} bereits bekannt · ${ins.conflicts} Widersprüche · ${ins.verified} überprüft · ${ins.rejected} abgelehnt`]] : []),
      ...(ins && ins.instructions ? [['Ignorierte Anweisungen', `${ins.instructions} (nicht ausgeführt)`]] : []),
      ['Letzte Verarbeitung', fmtDateTime(c.lastProcessedAt)],
      ...(c.learnMs ? [['Lernzeit', formatLearnTime(c.learnMs)]] : []),
      ['Herkunft', c.provenance || '—'],
      ...(c.videoInfo && c.videoInfo.error ? [['Videoinformationen', c.videoInfo.error]] : []),
      ...(c.modelError ? [['Sprachmodell', c.modelError]] : []),
      ['Fehlermeldungen', c.error || 'Keine']
    ],
    error: c.error || null,
    analysis: c.analysis || null,
    insightsTotal: ins ? ins.total : 0
  };
}

/** Study-Eintrag im Brain -> Learning Insight. */
export function studyInsight(e, sourceTitles = new Map()) {
  const c = e.content || {};
  const srcs = c.sources || [];
  const first = srcs[0] || {};
  const [statusLabel, statusCls] = STUDY_VERIFY[e.verification] || ['—', ''];
  return {
    id: e.id,
    text: c.text || c.title || e.id,
    source: sourceTitles.get(first.id) || first.title || (e.origin && e.origin.note) || '—',
    ref: first.ref || c.ref || null,
    sources: srcs.length,
    category: CAT_LABEL[c.studyCategory] || '—',
    kind: KIND_LABEL[c.kind] || 'Aussage',
    basis: BASIS_LABEL[c.basis] || '',
    status: e.verification, statusLabel, statusCls,
    known: srcs.length > 1,
    cardKnown: (c.cardLinks || []).length > 0,
    conflicts: (c.conflicts || []).length,
    check: c.check ? c.check.note : null,
    excerpt: c.excerpt || null,
    viaModel: /^ollama/.test(c.analyzer || ''),
    inBrain: true,
    updatedAt: e.updatedAt
  };
}

/**
 * Lernmaterial für Yumeko (ab 0.14.0 / Phase 3 aus der Study Learning Engine).
 * Alles stammt aus tatsächlich gespeicherten Daten: Lernquellen im Gedächtnis, offene
 * Aufgaben des Task Managers und gespeicherte Erkenntnisse.
 */
export function studyState(agent = null) {
  const st = {
    autoLearn: false,
    sources: [],
    current: null,
    queue: [],
    insights: [],
    running: 'stopped',
    counts: null,
    agentState: stateOf(agent),
    llm: null,
    loaded: false
  };
  const sl = agent && agent.ready && agent.studyLearning;
  if (sl && sl.loaded) {
    const s = sl.status();
    const titles = new Map(s.sources.map((r) => [r.id, r.content.title]));
    st.loaded = true;
    st.autoLearn = s.autoLearn;
    st.sources = s.sources.map((r) => studySource(r, s.statusOf.get(r.id)));
    st.current = s.current;
    st.queue = s.queue;
    st.running = s.running;
    st.counts = s.counts;
    st.llm = s.llm;
    st.insights = s.entries
      .slice()
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
      .map((e) => studyInsight(e, titles));
    return st;
  }
  const l = lists(agent);
  if (!l) return st;
  // Ohne Lernmodul: nur Study-Lernquellen aus dem Gedächtnis (keine Erkenntnisse anderer Bereiche).
  st.sources = l.source.filter((r) => r.content && r.content.study === true).map((r) => studySource(r));
  return st;
}

export function studyStats(state = studyState()) {
  const src = state.sources || [];
  const c = state.counts;
  return {
    sources: src.length,
    done: src.filter((s) => s.status === 'done').length,
    open: src.filter((s) => s.status !== 'done').length,
    insights: (state.insights || []).length,
    inBrain: (state.insights || []).filter((i) => i.inBrain).length,
    verified: c ? c.verified : 0,
    conflicts: c ? c.conflicts : 0,
    rejected: c ? c.rejected : 0,
    toCheck: c ? c.unverified + c.new + c.conflicts : 0,
    known: c ? c.known : 0,
    learnMs: c ? c.learnMs : 0
  };
}

// ---------- Brain ----------

export const BRAIN_AREAS = Object.freeze([
  { id: 'knowledge', label: 'Knowledge', color: '#60A5FA', glow: 'rgba(96,165,250,0.6)' },
  { id: 'experience', label: 'Experience', color: '#34D399', glow: 'rgba(52,211,153,0.6)' },
  { id: 'strategies', label: 'Strategies', color: '#A78BFA', glow: 'rgba(167,139,250,0.6)' },
  { id: 'rules', label: 'Rules', color: '#2DD4BF', glow: 'rgba(45,212,191,0.6)' },
  { id: 'sources', label: 'Learning Sources', color: '#FB923C', glow: 'rgba(251,146,60,0.6)' },
  { id: 'errors', label: 'Errors & Insights', color: '#F472B6', glow: 'rgba(244,114,182,0.6)' }
]);

/** Yumekos Gedächtnis. Leer: kein Eintrag in keinem Bereich. */
/** Welche Gedächtnis-Kategorien in welchem Brain-Bereich erscheinen. */
export const BRAIN_MAP = Object.freeze({
  knowledge: ['card', 'card-combination', 'player-hand', 'dealer-hand', 'situation', 'learned'],
  experience: ['experience'],
  strategies: ['strategy', 'strategy-profile'],
  rules: ['rule'],
  sources: ['source'],
  errors: ['insight', 'correction']
});

/** Wissenskategorien (Knowledge Manager, ab 0.15.0) für die Anzeige. */
const KIND_TEXT = { karten: 'Kartenwissen', situationen: 'Spielsituation', regeln: 'Spielregel', erfahrungen: 'Spielerfahrung', quellen: 'Lernquelle', strategien: 'Strategie', wahrscheinlichkeiten: 'Wahrscheinlichkeit', erkenntnisse: 'Erkenntnis', fehler: 'Fehler', korrekturen: 'Korrektur', profile: 'Strategieprofil' };
export const VERIFY_FILTERS = Object.freeze([
  { id: 'all', label: 'Alle' }, { id: 'new', label: 'New' }, { id: 'unverified', label: 'Unverified' },
  { id: 'verified', label: 'Verified' }, { id: 'conflict', label: 'Conflict' }, { id: 'rejected', label: 'Rejected' }
]);

/** Gedächtnis-Eintrag -> Anzeige im Brain. kindOf: optionale Funktion des Knowledge Managers. */
export function brainEntry(r, kindOf = null) {
  const c = r.content;
  const title = (c && typeof c === 'object' && (c.title || c.name)) || textOf(c) || r.id;
  // Study-Einträge (Phase 3): Fundstelle, weitere Quellen und Prüfergebnis mit anzeigen
  const study = c && typeof c === 'object' && c.study === true && Array.isArray(c.sources);
  const more = study && c.sources.length > 1 ? ` (+${c.sources.length - 1} weitere)` : '';
  const where = study && c.sources[0] && c.sources[0].ref ? ` · ${c.sources[0].ref}` : '';
  const sim = c && typeof c === 'object' && c.simCheck ? ` — Simulation: ${c.simCheck.note}` : '';
  return {
    id: r.id,
    category: r.category,
    status: r.verification,
    kind: kindOf ? KIND_TEXT[kindOf(r)] || '—' : '—',
    title: String(title),
    text: (study && c.check && c.check.note ? `${textOf(c)} — Prüfung: ${c.check.note}` : (textOf(c) || '')) + sim,
    source: `${(r.origin && (r.origin.note || r.origin.ref || r.origin.type)) || '—'}${where}${more}`,
    date: fmtDate(r.createdAt),
    updated: fmtDate(r.updatedAt),
    verified: VERIFY_TEXT[r.verification] || '—',
    ok: r.verification === 'verified',
    confidence: c && typeof c === 'object' && c.confidence != null ? `${c.confidence} %` : '—',
    revision: r.revision,
    history: (r.history || []).map((h) => ({ text: `Stand ${h.revision} · ${VERIFY_TEXT[h.verification] || h.verification}${h.reason ? ` – ${h.reason}` : ''}`, when: fmtDate(h.updatedAt) }))
  };
}

/** Yumekos Gedächtnis. Leer: kein Eintrag in keinem Bereich. */
export function brainState(agent = null) {
  const st = {
    entries: Object.fromEntries(BRAIN_AREAS.map((a) => [a.id, []])),
    recent: []
  };
  const l = lists(agent);
  if (!l) return st;
  const kindOf = agent && agent.brain ? agent.brain.constructor.kindOf || null : null;
  for (const a of BRAIN_AREAS) st.entries[a.id] = BRAIN_MAP[a.id].flatMap((c) => l[c] || []).map((r) => brainEntry(r, kindOf));
  st.recent = [...l.insight, ...l.correction]
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, 5)
    .map((r) => ({ text: textOf(r.content) || r.id, meta: fmtDate(r.createdAt) }));
  return st;
}

export function brainStats(state = brainState(), agent = null) {
  if (agent && agent.ready) {
    // Genaue Zahlen aus dem Gedächtnis (die Listen sind für die Anzeige begrenzt).
    const b = agent.snapshot.byCategory;
    const sum = (id) => BRAIN_MAP[id].reduce((s, c) => s + (b[c] || 0), 0);
    return { knowledge: agent.snapshot.counts.knowledge, experience: sum('experience'), strategies: sum('strategies'), sources: sum('sources') };
  }
  const n = (id) => (state.entries[id] || []).length;
  return {
    knowledge: BRAIN_AREAS.reduce((s, a) => s + n(a.id), 0),
    experience: n('experience'),
    strategies: n('strategies'),
    sources: n('sources')
  };
}
