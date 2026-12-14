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
const VERIFY_TEXT = { unverified: 'Nicht überprüft', verified: 'Überprüft', rejected: 'Widerlegt', outdated: 'Veraltet' };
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

/** Zustand des virtuellen Trainingstischs (Sim-Geld, kein Echtgeld). Leer: kein Training. */
export function tableState(agent = null) {
  const t = {
    running: 'stopped',                          // 'running' | 'paused' | 'stopped'
    hand: null,                                  // später: { no, of }
    dealer: { cards: [], total: null },
    player: { cards: [], label: null },
    result: null,                                // später: { tone, text }
    credit: null, bet: null,
    settings: { hands: null, decks: null, capital: null, rules: null },
    stats: { hands: 0, win: 0, loss: 0, bust: 0, push: 0 },
    bankroll: [],                                // Verlauf Sim-Geld
    decision: null,                              // später: { hand, title, reason }
    log: [],                                     // später: [{ ok, text, hand }]
    errors: 0, progress: 0,
    saveToBrain: false
  };
  if (!agent || !agent.ready) return t;
  // Tatsächliche Spielergebnisse und Zustand aus dem Agent Core.
  t.stats = { ...agent.snapshot.results };
  const st = stateOf(agent).state;
  if (st === 'playing') t.running = 'running';
  else if (st === 'paused' && runningTaskArea(agent) === 'table') t.running = 'paused';
  t.progress = agent.snapshot.progress || 0;
  return t;
}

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

/** Lernmaterial für Yumeko. Leer: keine Quellen, keine Erkenntnisse. */
export function studyState(agent = null) {
  const st = {
    autoLearn: false,
    sources: [],                                 // später: [{ tag, title, meta, status: 'busy'|'open'|'done', progress }]
    current: null,                               // später: { title, kind, activity, progress }
    queue: [],
    insights: [],                                // später: [{ text, source, inBrain }]
    running: 'stopped'
  };
  const l = lists(agent);
  if (!l) return st;
  st.sources = l.source.map((r) => {
    const c = r.content || {};
    return { tag: c.tag || 'TXT', title: c.title || textOf(c) || 'Lernquelle', meta: c.meta || fmtDate(r.createdAt), status: ['busy', 'open', 'done'].includes(c.status) ? c.status : 'open', progress: c.progress || 0 };
  });
  st.insights = l.insight.map((r) => ({ text: textOf(r.content), source: (r.origin && (r.origin.note || r.origin.ref || r.origin.type)) || '—', inBrain: true }));
  const s2 = stateOf(agent).state;
  if (s2 === 'learning' && runningTaskArea(agent) === 'study') st.running = 'run';
  return st;
}

export function studyStats(state = studyState()) {
  const src = state.sources || [];
  return {
    sources: src.length,
    done: src.filter((s) => s.status === 'done').length,
    open: src.filter((s) => s.status !== 'done').length,
    insights: (state.insights || []).length,
    inBrain: (state.insights || []).filter((i) => i.inBrain).length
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

/** Gedächtnis-Eintrag -> Anzeige im Brain. */
export function brainEntry(r) {
  const c = r.content;
  const title = (c && typeof c === 'object' && (c.title || c.name)) || textOf(c) || r.id;
  return {
    id: r.id,
    title: String(title),
    text: textOf(c) || '',
    source: (r.origin && (r.origin.note || r.origin.ref || r.origin.type)) || '—',
    date: fmtDate(r.createdAt),
    verified: VERIFY_TEXT[r.verification] || '—',
    ok: r.verification === 'verified',
    confidence: c && typeof c === 'object' && c.confidence != null ? `${c.confidence} %` : '—',
    history: (r.history || []).map((h) => ({ text: `Stand ${h.revision}`, when: fmtDate(h.updatedAt) }))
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
  for (const a of BRAIN_AREAS) st.entries[a.id] = BRAIN_MAP[a.id].flatMap((c) => l[c] || []).map(brainEntry);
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
