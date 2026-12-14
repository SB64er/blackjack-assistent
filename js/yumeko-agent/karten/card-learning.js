// Yumeko › Card Learning Engine › Lernsteuerung (Phase 2).
//
// Meldet sich beim Learning Interface des Agent Core als Lernmodul für den Bereich "Karten"
// an und führt den Lernkreislauf als echte Aufgabe des Task Managers aus:
//   1. nächste Lerneinheit erzeugen  2. Karten und Handwerte berechnen (Web Worker)
//   3. Situation klassifizieren      4. Gültigkeit prüfen   5. unabhängig überprüfen
//   6. vorhandenes Wissen erkennen   7. im Brain speichern  8. Fortschritt aktualisieren
//   9. nächste Einheit
// Gespeichert wird ausschliesslich im bestehenden Gedächtnis (YumekoMemory). Der eigene
// Fortschritt wird beim Start aus den tatsächlich gespeicherten Einträgen neu aufgebaut – es
// gibt keinen zweiten Wissensspeicher und keine erfundenen Zähler.
import { Emitter } from '../../core/events.js';
import { VERIFICATION } from '../memory.js';
import { STATES } from '../state-manager.js';
import { TASK_STATUS } from '../task-manager.js';
import { LOG_TYPES } from '../activity-log.js';
import { handValue } from './card-math.js';
import { curriculum, recordId, categoryOf, ENGINE_ID, ENGINE_NAME, ENGINE_VERSION, TABS, TAB_TITLES, STAGES, MATRIX } from './curriculum.js';

export const TASK_LEARN = 'karten.lernen';
export const TASK_REVIEW = 'karten.pruefen';
export const META_ID = 'karten';
export const SPEEDS = Object.freeze({ langsam: 1200, normal: 300, schnell: 40 });
export const SPEED_LABELS = Object.freeze({ langsam: 'Langsam', normal: 'Normal', schnell: 'Schnell' });
export const ORIGIN = Object.freeze({ type: 'karten', ref: ENGINE_ID, note: ENGINE_NAME });
const MAX_TICK_MS = 5000;   // längere Lücken (App im Hintergrund) zählen nicht als Lernzeit
const REVIEW_BATCH = 25;

const defaultMeta = () => ({ id: META_ID, speed: 'normal', learnMs: 0, errorsFound: 0, reviews: {}, lastUnit: null, lastRunAt: null, engineVersion: ENGINE_VERSION, units: 0 });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function abortError() {
  const e = new Error('Abgebrochen');
  e.name = 'AbortError';
  return e;
}

export class CardLearning extends Emitter {
  /**
   * @param {object} agent  der gemeinsame YumekoAgent
   * @param {{ speeds?: object, clock?: () => number }} opts
   */
  constructor(agent, { speeds = SPEEDS, clock = () => (globalThis.performance ? performance.now() : Date.now()) } = {}) {
    super();
    this.agent = agent;
    this.speeds = speeds;
    this.clock = clock;
    this.units = curriculum();
    this.byTab = Object.fromEntries(TABS.map((t) => [t, this.units.filter((u) => u.tab === t && u.kind !== 'review')]));
    this.index = new Map();     // Einheit -> gespeicherter Inhalt (gelernt + überprüft)
    this.errors = new Map();    // Einheit -> offene Fehlermeldung
    this.meta = defaultMeta();
    this.live = { running: false, task: null, unit: null, title: null, step: null, stage: null };
    this.loaded = false;
    this.task = null;      // offene Kartenaufgabe { id, type, status, progress }
    this._ready = null;
    this.chips = buildChips();
  }

  /** Lernmodule für das Learning Interface. */
  modules() {
    return [
      {
        id: 'karten-lernen', area: 'karten', version: ENGINE_VERSION, title: 'Karten lernen',
        taskTypes: [TASK_LEARN], workState: STATES.LEARNING, worker: true,
        run: (task, api) => this.run(task, api),
        progress: () => this.status().total
      },
      {
        id: 'karten-pruefen', area: 'karten', version: ENGINE_VERSION, title: 'Kartenwissen überprüfen',
        taskTypes: [TASK_REVIEW], workState: STATES.REVIEWING, worker: true,
        run: (task, api) => this.run(task, api)
      }
    ];
  }

  /** Lernstand aus dem Brain wiederherstellen (nach dem Start des Agent). */
  load() {
    if (!this._ready) this._ready = this._load();
    return this._ready;
  }

  async _load() {
    await this.agent.init();
    const backend = this.agent.backend;
    if (!backend) return false;
    const meta = await backend.get('meta', META_ID);
    this.meta = { ...defaultMeta(), ...(meta || {}) };
    this.index.clear();
    this.errors.clear();
    for (const r of await backend.all('knowledge')) {
      if (!r || !r.origin || r.origin.ref !== ENGINE_ID || !r.content || !r.content.unit) continue;
      if (r.category === 'correction') {
        if (r.verification === VERIFICATION.UNVERIFIED) this.errors.set(r.content.unit, r.content.text || 'Fehler');
        continue;
      }
      if (r.content.kind === 'review') continue;
      if (r.verification === VERIFICATION.VERIFIED) this.index.set(r.content.unit, r.content);
    }
    this.loaded = true;
    await this._syncTask();
    if (this.agent.tasks) this.agent.tasks.onChange(() => { this._syncTask(); });
    this._emit();
    return true;
  }

  /** Offene Kartenaufgabe merken (für eine synchrone, ehrliche Anzeige von Pause/Fortsetzen). */
  async _syncTask() {
    const t = await this.openTask();
    const next = t ? { id: t.id, type: t.type, status: t.status, progress: t.progress } : null;
    if (JSON.stringify(next) !== JSON.stringify(this.task || null)) { this.task = next; this._emit(); }
  }

  _emit() { this.emit('change', this.status()); }

  async _saveMeta() {
    if (!this.agent.backend || (this.agent.memory && this.agent.memory.readOnly)) return;
    try { await this.agent.backend.put('meta', { ...this.meta, engineVersion: ENGINE_VERSION }); } catch (err) { console.warn('[yumeko] Kartenlernen: Stand nicht gespeichert', err); }
  }

  // ---------- Bedienung (Start, Pause, Stop, Fortsetzen, Geschwindigkeit) ----------

  /** Offene Kartenaufgabe (laufend, wartend oder pausiert). */
  async openTask() {
    if (!this.agent.tasks) return null;
    const open = await this.agent.tasks.open();
    return open.find((t) => t.type === TASK_LEARN || t.type === TASK_REVIEW) || null;
  }

  async start() {
    await this.load();
    const open = await this.openTask();
    if (open) {
      if (open.status === TASK_STATUS.PAUSED) return this.agent.tasks.resume(open.id);
      return false;
    }
    if (this.agent.state.state === STATES.ERROR) await this.agent.clearError();
    await this.agent.tasks.create({ type: TASK_LEARN, title: 'Karten lernen' });
    return true;
  }

  async pause() {
    const cur = this.agent.tasks && this.agent.tasks.current;
    if (!cur || (cur.task.type !== TASK_LEARN && cur.task.type !== TASK_REVIEW)) return false;
    return this.agent.tasks.pause(cur.task.id);
  }

  async resume() {
    const open = await this.openTask();
    if (!open || open.status !== TASK_STATUS.PAUSED) return false;
    return this.agent.tasks.resume(open.id);
  }

  /** Stop: Aufgabe beenden. Gespeichertes Wissen bleibt im Brain; ein neuer Start setzt dort fort. */
  async stop() {
    const open = await this.openTask();
    if (!open) return false;
    return this.agent.tasks.cancel(open.id);
  }

  /** Wiederholung und Überprüfung des gesamten gespeicherten Kartenwissens. */
  async review() {
    await this.load();
    if (await this.openTask()) return false;
    if (this.agent.state.state === STATES.ERROR) await this.agent.clearError();
    await this.agent.tasks.create({ type: TASK_REVIEW, title: 'Kartenwissen überprüfen' });
    return true;
  }

  async setSpeed(speed) {
    if (!this.speeds[speed]) return false;
    this.meta.speed = speed;
    await this._saveMeta();
    this._emit();
    return true;
  }

  // ---------- Lernkreislauf ----------

  async run(task, api) {
    await this.load();
    const review = task.type === TASK_REVIEW;
    const list = review ? this.units.filter((u) => u.kind === 'review') : this.units;
    let i = Math.max(0, Math.min(list.length, (task.checkpoint && task.checkpoint.cursor) || 0));
    let last = this.clock();
    const tick = () => {
      const t = this.clock();
      const d = t - last;
      last = t;
      if (d > 0 && d < MAX_TICK_MS) this.meta.learnMs += d;
    };
    const counts = { learned: 0, known: 0, errors: 0, reviewed: 0 };
    this.live = { running: true, task: task.id, unit: null, title: null, step: 'Startet', stage: null };
    this.meta.lastRunAt = new Date().toISOString();
    this._emit();
    try {
      for (; i < list.length; i++) {
        if (api.signal.aborted) throw abortError();
        const u = list[i];
        this.live.unit = u.key;
        this.live.stage = u.stage;
        let worked = true;
        if (u.kind === 'review') {
          await this._enterReview(api);
          const r = await this._review(u.tab, api);
          counts.reviewed += r.ok;
        } else {
          const r = await this._learn(u, api);
          counts[r] += 1;
          worked = r !== 'known';
        }
        tick();
        this.meta.lastUnit = u.key;
        // Regelmässige Zwischenspeicherung: nach jeder bearbeiteten Einheit (bekannte Einheiten
        // werden nur übersprungen und gebündelt gesichert).
        if (worked || i % 25 === 0 || i === list.length - 1) {
          await api.checkpoint({ cursor: i + 1, unit: u.key });
          await api.progress(this.status().total);
          await this._saveMeta();
          this._emit();
        }
        if (worked) await this._wait(api.signal);
        tick();
      }
      this.live.step = 'Abgeschlossen';
      if (!review) await api.log.add(LOG_TYPES.KNOWLEDGE, `Kartenlernen: ${counts.learned} neu gelernt, ${counts.known} bereits bekannt, ${counts.errors} Fehler.`, counts);
      return { ...counts, total: this.status().total };
    } finally {
      tick();
      this.live = { running: false, task: null, unit: null, title: null, step: null, stage: null };
      await this._saveMeta();
      this._emit();
    }
  }

  async _enterReview(api) {
    const s = this.agent.state.state;
    if (s === STATES.REVIEWING) return;
    try {
      if (s !== STATES.ANALYZING) await api.setState(STATES.ANALYZING);
      await api.setState(STATES.REVIEWING);
    } catch (err) { console.warn('[yumeko] Zustand Reviewing nicht gesetzt', err); }
  }

  _wait(signal) {
    const ms = this.speeds[this.meta.speed] ?? this.speeds.normal;
    return new Promise((resolve, reject) => {
      if (signal.aborted) { reject(abortError()); return; }
      const t = setTimeout(() => { signal.removeEventListener('abort', on); resolve(); }, ms);
      const on = () => { clearTimeout(t); reject(abortError()); };
      signal.addEventListener('abort', on, { once: true });
    });
  }

  /** Eine Lerneinheit: berechnen, prüfen, vorhandenes Wissen erkennen, speichern. */
  async _learn(u, api) {
    const known = this.index.get(u.key);
    if (known && known.engineVersion === ENGINE_VERSION) return 'known';
    this.live.step = 'Berechnet und analysiert';
    this._emit();
    const r = await this.agent.workers.run('karten.unit', { key: u.key });
    if (api.signal.aborted) throw abortError();
    this.live.title = r.content.title;
    this.live.step = r.check.ok ? 'Überprüft · speichert im Brain' : 'Fehler erkannt';
    if (!r.check.ok) {
      await this._error(u.key, r.check.errors, r.content.title);
      return 'errors';
    }
    const memory = this.agent.memory;
    const id = recordId(u.key);
    const existing = await memory.get(r.category, id);
    if (existing && existing.verification === VERIFICATION.VERIFIED && same(existing.content, r.content)) {
      this.index.set(u.key, existing.content);
      return 'known';
    }
    if (existing) await memory.update(r.category, id, { content: r.content, verification: VERIFICATION.VERIFIED, origin: { ...ORIGIN } });
    else await memory.add(r.category, { id, content: r.content, origin: { ...ORIGIN }, verification: VERIFICATION.VERIFIED });
    this.index.set(u.key, r.content);
    await this._resolveError(u.key);
    return 'learned';
  }

  async _error(key, errors, title) {
    const memory = this.agent.memory;
    const id = recordId(`err:${key}`);
    const content = {
      unit: key, kind: 'error', title: `Fehler: ${title || key}`,
      text: `Berechnung und unabhängige Prüfung stimmen nicht überein: ${errors.slice(0, 3).join('; ')}. Nicht als Wissen gespeichert.`,
      errors: errors.slice(0, 10), source: ENGINE_NAME, engineVersion: ENGINE_VERSION
    };
    const existing = await memory.get('correction', id);
    if (existing) await memory.update('correction', id, { content, verification: VERIFICATION.UNVERIFIED });
    else await memory.add('correction', { id, content, origin: { ...ORIGIN }, verification: VERIFICATION.UNVERIFIED });
    this.errors.set(key, content.text);
    this.meta.errorsFound += 1;
    await this.agent.log.add(LOG_TYPES.ERROR, content.text, { unit: key });
  }

  async _resolveError(key) {
    if (!this.errors.has(key)) return;
    const memory = this.agent.memory;
    const id = recordId(`err:${key}`);
    const existing = await memory.get('correction', id);
    if (existing) await memory.update('correction', id, { content: { ...existing.content, text: `${existing.content.text} Später korrekt berechnet und überprüft.` }, verification: VERIFICATION.OUTDATED });
    this.errors.delete(key);
  }

  /** Wiederholung: Gespeicherte Einträge eines Bereichs aus dem Brain lesen und neu nachrechnen. */
  async _review(tab, api) {
    const memory = this.agent.memory;
    const units = this.byTab[tab];
    const res = { ok: 0, bad: 0, missing: 0, total: units.length };
    this.live.title = `Überprüfung ${TAB_TITLES[tab]}`;
    for (let i = 0; i < units.length; i += REVIEW_BATCH) {
      if (api.signal.aborted) throw abortError();
      const items = [];
      for (const u of units.slice(i, i + REVIEW_BATCH)) {
        const rec = await memory.get(u.category, recordId(u.key));
        if (!rec || rec.verification !== VERIFICATION.VERIFIED) { res.missing += 1; continue; }
        items.push({ key: u.key, content: rec.content });
      }
      this.live.step = `Überprüft ${Math.min(i + REVIEW_BATCH, units.length)} von ${units.length}`;
      this._emit();
      const checked = items.length ? await this.agent.workers.run('karten.review', { items }) : [];
      if (api.signal.aborted) throw abortError();
      for (const c of checked) {
        if (c.ok) { res.ok += 1; continue; }
        res.bad += 1;
        const u = units.find((x) => x.key === c.key);
        await memory.update(u.category, recordId(c.key), { verification: VERIFICATION.REJECTED });
        this.index.delete(c.key);
        await this._error(c.key, c.errors, c.key);
      }
      await new Promise((r) => setTimeout(r, 0)); // Oberfläche atmen lassen
    }
    const complete = res.missing === 0 && res.bad === 0;
    const at = new Date().toISOString();
    if (complete) this.meta.reviews[tab] = { at, ...res, engineVersion: ENGINE_VERSION };
    else delete this.meta.reviews[tab];
    const key = `review:${tab}`;
    const content = {
      unit: key, kind: 'review', stage: '2.4', tab, title: `Überprüfung ${TAB_TITLES[tab]}`,
      text: complete
        ? `${TAB_TITLES[tab]}: ${res.ok} von ${res.total} gespeicherten Einträgen aus dem Brain gelesen, neu berechnet und unabhängig bestätigt.`
        : `${TAB_TITLES[tab]}: ${res.ok} von ${res.total} bestätigt, ${res.missing} fehlen noch, ${res.bad} widersprüchlich. Wird beim nächsten Lernen ergänzt.`,
      data: res, complete, source: ENGINE_NAME, engineVersion: ENGINE_VERSION
    };
    const id = recordId(key);
    const verification = complete ? VERIFICATION.VERIFIED : VERIFICATION.UNVERIFIED;
    if (await memory.get('insight', id)) await memory.update('insight', id, { content, verification });
    else await memory.add('insight', { id, content, origin: { ...ORIGIN }, verification });
    await api.log.add(LOG_TYPES.KNOWLEDGE, content.text, { tab, ...res });
    return res;
  }

  // ---------- Fortschritt und Statistik (nur aus tatsächlich gespeicherten Daten) ----------

  isLearned(key) {
    const c = this.index.get(key);
    return !!c;
  }

  reviewed(tab) {
    const r = this.meta.reviews && this.meta.reviews[tab];
    return !!(r && r.engineVersion === ENGINE_VERSION && this.byTab[tab].every((u) => this.index.has(u.key)));
  }

  /**
   * Gesamter Lernstand. opts.decks / opts.rule wählen die Dealer-Verteilung für die Anzeige.
   * Lernumfang: 618 Wissenseinheiten + 6 Überprüfungen = 624. 100 % nur, wenn alles gelernt,
   * unabhängig überprüft und in der Wiederholung bestätigt ist.
   */
  status({ decks = 6, rule = 's17' } = {}) {
    const learnedIn = (tab) => this.byTab[tab].filter((u) => this.index.has(u.key)).length;
    const tabs = {}, tabCounts = {};
    let done = 0;
    for (const t of TABS) {
      const n = learnedIn(t);
      tabCounts[t] = { learned: n, total: this.byTab[t].length, reviewed: this.reviewed(t) };
      tabs[t] = Math.floor((n / this.byTab[t].length) * 100);
      done += n + (this.reviewed(t) ? 1 : 0);
    }
    const total = Math.floor((done / this.units.length) * 100);

    const lv = (keys, tab) => {
      const n = keys.filter((k) => this.index.has(k)).length;
      if (!n) return 0;
      if (n < keys.length) return 1;
      return this.reviewed(tab) ? 3 : 2;
    };
    const cards = {}, hands = {}, matrix = {};
    for (const [rank, keys] of Object.entries(this.chips.cards)) cards[rank] = lv(keys, 'cards');
    for (const [id, keys] of Object.entries(this.chips.hands)) hands[id] = lv(keys, 'player');
    for (const r of MATRIX) for (const c of ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'A']) {
      const k = `sit:${r.id}:${c}`;
      if (this.index.has(k)) matrix[`${r.id}:${c}`] = this.reviewed('matrix') ? 3 : 2;
    }
    let dealer = null, dealerMax = null;
    for (const c of ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'A']) {
      const e = this.index.get(`dd:${c}:${decks}:${rule}`);
      if (!e) continue;
      dealer = dealer || {};
      const d = e.data.dist;
      dealer[c] = Object.fromEntries(['17', '18', '19', '20', '21', 'bust'].map((k) => [k, Math.round(d[k] * 1000) / 10]));
      dealerMax = Math.max(dealerMax || 0, e.data.maxCards);
    }
    const typeCounts = { hard: 0, soft: 0, pair: 0, blackjack: 0, bust: 0 };
    for (const c of this.index.values()) {
      if (c.kind !== 'p2' && c.kind !== 'pn' && c.kind !== 'bust') continue;
      if (c.handType in typeCounts) typeCounts[c.handType] += 1;
      if (c.kind === 'p2' && c.data.pair) typeCounts.pair += 1;
    }
    const count = (kind) => this.units.filter((u) => u.kind === kind && this.index.has(u.key)).length;
    const playerTotal = this.byTab.player.length;
    const dealerTotal = this.byTab.dealer.length;
    const sitTotal = this.byTab.matrix.length;
    const comboLearned = count('combo');
    return {
      loaded: this.loaded,
      total, tabs, tabCounts, cards, hands, matrix, dealer, dealerMax, typeCounts,
      stats: {
        cards: count('card'), cardsTotal: 52,
        playerHands: tabCounts.player.learned, playerHandsTotal: playerTotal,
        dealerHands: tabCounts.dealer.learned, dealerHandsTotal: dealerTotal,
        situations: tabCounts.matrix.learned, situationsTotal: sitTotal,
        combos: comboLearned, combosTotal: this.units.filter((u) => u.kind === 'combo').length,
        verified: this.index.size, unitsTotal: this.units.length - TABS.length,
        reviewedTabs: TABS.filter((t) => this.reviewed(t)).length,
        errors: this.errors.size, errorsFound: this.meta.errorsFound || 0,
        learnMs: Math.round(this.meta.learnMs || 0)
      },
      complete: total === 100,
      speed: this.meta.speed,
      live: { ...this.live },
      stage: this.live.stage ? STAGES.find((s) => s.id === this.live.stage) : null,
      nextUnit: this.units.find((u) => u.kind !== 'review' && !this.index.has(u.key)) || null
    };
  }
}

/** Welche Lerneinheiten zu welcher Karte/Hand der Oberfläche gehören. */
function buildChips() {
  const cards = {};
  const valueOf = (r) => (r === 'A' ? 1 : ['10', 'J', 'Q', 'K'].includes(r) ? 10 : Number(r));
  for (const r of ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K']) {
    cards[r] = [`rank:${r}`, ...['S', 'H', 'D', 'C'].map((s) => `card:${r}${s}`), `value:${valueOf(r)}`];
  }
  const hands = {};
  const add = (id, key) => { (hands[id] = hands[id] || []).push(key); };
  for (const u of curriculum()) {
    if (u.kind === 'p2') {
      const [a, b] = u.key.slice(3).split('-').map(Number);
      const h = handValue([a, b]);
      if (h.blackjack) add('BJ', u.key);
      else add(`${h.soft ? 'S' : 'H'}${h.total}`, u.key);
      if (h.pair) add(`P${a === 1 ? 'A' : a}`, u.key);
    } else if (u.kind === 'pn') {
      const s = u.key.slice(3);
      const ace = s[0] === 'a', hard = Number(s.slice(1));
      const soft = ace && hard + 10 <= 21;
      add(`${soft ? 'S' : 'H'}${soft ? hard + 10 : hard}`, u.key);
    } else if (u.kind === 'bust') add('BUST', u.key);
    else if (u.key === 'type:blackjack') add('BJ', u.key);
    else if (u.key === 'type:bust') add('BUST', u.key);
  }
  return { cards, hands };
}

/** Kartenlernen am gemeinsamen Agent anmelden (einmal pro App). */
export function installCardLearning(agent, { doc = globalThis.document } = {}) {
  if (agent.cardLearning) return agent.cardLearning;
  const cl = new CardLearning(agent);
  agent.cardLearning = cl;
  for (const m of cl.modules()) agent.learning.register(m);
  cl.on('change', () => agent.requestRefresh());
  cl.load().catch((err) => console.warn('[yumeko] Kartenlernen nicht geladen', err));

  // Keine vorgetäuschte Hintergrundaktivität: Geht die App in den Hintergrund (iPad: App-
  // Wechsel, Bildschirm aus), wird das Lernen ehrlich pausiert und beim Zurückkehren fortgesetzt.
  if (doc && typeof doc.addEventListener === 'function') {
    let autoPaused = false;
    doc.addEventListener('visibilitychange', async () => {
      try {
        if (doc.visibilityState === 'hidden') {
          if (await cl.pause()) { autoPaused = true; await agent.log.add(LOG_TYPES.TASK, 'Kartenlernen pausiert: App im Hintergrund.'); }
        } else if (autoPaused) {
          autoPaused = false;
          await cl.resume();
        }
      } catch (err) { console.warn('[yumeko] Kartenlernen: Hintergrundwechsel', err); }
    });
  }
  return cl;
}
