// Yumeko › Study Learning Engine › Lernsteuerung (Phase 3).
//
// Meldet sich beim Learning Interface des Agent Core als Lernmodul für den Bereich "Study" an.
// Jede Lernquelle wird als echte Aufgabe des Task Managers verarbeitet (eine nach der anderen,
// Warteschlange, Pause/Fortsetzen/Stop, Wiederaufnahme nach Neustart über Checkpoints):
//
//   1. Lernmaterial entgegennehmen   2. Inhalte extrahieren (beim Hinzufügen, extractors.js)
//   3. Inhalte analysieren           4. Relevantes Wissen erkennen
//   5. Wissen kategorisieren         (3–5 im Web Worker: knowledge-extractor.js)
//   6. Mit Brain-Wissen vergleichen  7. Doppelte Informationen erkennen
//   8. Widersprüche erkennen         9. Erkenntnisse speichern (YumekoMemory)
//  10. Wissen überprüfen (study-verifier.js) und Lernfortschritt aktualisieren
//  11. Nächstes Lernmaterial (Task Manager)
//
// Gespeichert wird ausschliesslich im bestehenden Gedächtnis (Bereiche knowledge, sources,
// meta der IndexedDB "bjassist-yumeko"). Kartenwissen aus Phase 2 (Wissens-IDs kl-…) wird nur
// gelesen und verknüpft – nie verändert oder gelöscht. Strategien werden nur als Wissen
// gespeichert und NIE als Strategie oder Strategieprofil übernommen.
import { Emitter } from '../../core/events.js';
import { VERIFICATION } from '../memory.js';
import { STATES } from '../state-manager.js';
import { TASK_STATUS } from '../task-manager.js';
import { LOG_TYPES } from '../activity-log.js';
import {
  STUDY_ENGINE_ID, STUDY_ENGINE_NAME, STUDY_ENGINE_VERSION, STUDY_SCHEMA, ANALYZER_ID, TASK_STUDY, META_ID, TEXT_PREFIX,
  CATEGORY, SOURCE_TYPES, STEP_LABEL, VIDEO_CAPABILITIES
} from './study-model.js';
import { similarity } from './text-analysis.js';
import { compareClaims } from './knowledge-extractor.js';
import { verifyClaim, phase2Links, CHECK } from './study-verifier.js';
import { extractFile, textSegments, transcriptSegments, limitSegments, ExtractError, fileKind } from './extractors.js';
import { parseYouTubeUrl, fetchVideoInfo } from './youtube.js';
import { LLM_DEFAULTS, normalizeLlmSettings, extractWithModel } from './local-llm.js';

export const ORIGIN_ENGINE = Object.freeze({ type: 'study', ref: STUDY_ENGINE_ID, note: STUDY_ENGINE_NAME });
const CHUNK_CHARS = 3500;        // Textmenge je Analyseschritt
const MAX_TICK_MS = 5000;        // längere Lücken (App im Hintergrund) zählen nicht als Lernzeit
const DUP_SIM = 0.8;             // ab dieser Ähnlichkeit gilt eine Aussage als bereits bekannt
const REL_SIM = 0.5;             // ab hier gelten Aussagen als verwandt (Verbindung im Brain)
const MAX_LINKS = 6;
const MAX_SOURCES_PER_ENTRY = 30;

const defaultMeta = () => ({ id: META_ID, autoLearn: false, learnMs: 0, runs: 0, lastRunAt: null, llm: { ...LLM_DEFAULTS }, engineVersion: STUDY_ENGINE_VERSION, schema: STUDY_SCHEMA });
const emptyCounts = () => ({ sentences: 0, relevant: 0, new: 0, known: 0, conflicts: 0, irrelevant: 0, instructions: 0, verified: 0, rejected: 0, unverified: 0, cardKnown: 0, model: 0 });

function abortError() { const e = new Error('Abgebrochen'); e.name = 'AbortError'; return e; }

/** Kurzer, stabiler Hash (für Wissens-IDs, damit gleiche Aussagen nicht doppelt entstehen). */
export function hashId(s) {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
    h2 = Math.imul(h2 + c, 2246822519) >>> 0;
  }
  return h1.toString(36) + h2.toString(36);
}

/** Textabschnitte in Arbeitspakete (~CHUNK_CHARS) bündeln. */
export function makeChunks(segments, size = CHUNK_CHARS) {
  const out = [];
  let cur = [], len = 0;
  for (const s of segments || []) {
    if (len && len + s.text.length > size) { out.push(cur); cur = []; len = 0; }
    cur.push(s);
    len += s.text.length;
  }
  if (cur.length) out.push(cur);
  return out;
}

const isStudyEntry = (r) => r && r.content && r.content.study === true && r.origin && r.origin.type === 'study' && !r.content.correctionOf;

export class StudyLearning extends Emitter {
  /**
   * @param {object} agent der gemeinsame YumekoAgent
   * @param {{ clock?: () => number, pauseMs?: number, fetchImpl?: Function }} opts
   */
  constructor(agent, { clock = () => (globalThis.performance ? performance.now() : Date.now()), pauseMs = 15, fetchImpl } = {}) {
    super();
    this.agent = agent;
    this.clock = clock;
    this.pauseMs = pauseMs;
    this.fetchImpl = fetchImpl;
    this.meta = defaultMeta();
    this.index = new Map();     // Wissens-ID -> { id, category, verification, content, updatedAt }
    this.byClaim = new Map();   // Aussage-Schlüssel -> Set(Wissens-ID)
    this.corrections = new Map();
    this.sources = new Map();   // Quellen-ID -> Gedächtnis-Eintrag (Kategorie source)
    this.tasks = [];            // offene Study-Aufgaben { id, status, sourceId, progress }
    this.live = { running: false, task: null, sourceId: null, step: null, chunk: 0, chunks: 0 };
    this.loaded = false;
    this.lastError = null;
    this._ready = null;
  }

  modules() {
    return [{
      id: 'study-lernen', area: 'study', version: STUDY_ENGINE_VERSION, title: 'Study lernen',
      taskTypes: [TASK_STUDY], workState: STATES.LEARNING, worker: true,
      run: (task, api) => this.run(task, api)
    }];
  }

  // ---------- Laden ----------

  load() {
    if (!this._ready) this._ready = this._load();
    return this._ready;
  }

  async _load() {
    await this.agent.init();
    const backend = this.agent.backend;
    if (!backend) return false;
    const meta = await backend.get('meta', META_ID);
    this.meta = { ...defaultMeta(), ...(meta || {}), llm: normalizeLlmSettings((meta && meta.llm) || {}) };
    this.index.clear(); this.byClaim.clear(); this.corrections.clear(); this.sources.clear();
    for (const r of await backend.all('knowledge')) {
      if (isStudyEntry(r)) this._indexPut(r);
      else if (r && r.content && r.content.study === true && r.content.correctionOf) this.corrections.set(r.id, r);
    }
    for (const r of await backend.all('sources')) if (r && r.content && r.content.study === true) this.sources.set(r.id, r);
    this.loaded = true;
    await this._syncTasks();
    if (this.agent.tasks) this.agent.tasks.onChange(() => { this._syncTasks(); });
    this._emit();
    return true;
  }

  _indexPut(r) {
    const old = this.index.get(r.id);
    if (old && old.content.claim) { const s = this.byClaim.get(old.content.claim.key); if (s) s.delete(r.id); }
    this.index.set(r.id, { id: r.id, category: r.category, verification: r.verification, content: r.content, updatedAt: r.updatedAt, createdAt: r.createdAt, revision: r.revision, origin: r.origin });
    if (r.content.claim) {
      const k = r.content.claim.key;
      if (!this.byClaim.has(k)) this.byClaim.set(k, new Set());
      this.byClaim.get(k).add(r.id);
    }
  }

  async _syncTasks() {
    if (!this.agent.tasks) return;
    const open = (await this.agent.tasks.open()).filter((t) => t.type === TASK_STUDY);
    const next = open.map((t) => ({ id: t.id, status: t.status, sourceId: t.input && t.input.sourceId, progress: t.progress, title: t.title }));
    if (JSON.stringify(next) !== JSON.stringify(this.tasks)) { this.tasks = next; this._emit(); }
  }

  _emit() { this.emit('change'); }

  async _saveMeta() {
    if (!this.agent.backend || (this.agent.memory && this.agent.memory.readOnly)) return;
    try { await this.agent.backend.put('meta', { ...this.meta, engineVersion: STUDY_ENGINE_VERSION, schema: STUDY_SCHEMA }); } catch (err) { console.warn('[yumeko] Study: Stand nicht gespeichert', err); }
  }

  // ---------- Lernmaterial hinzufügen ----------

  /** Manuelles Beibringen: Text direkt eingeben. */
  async addText({ text, title = '' } = {}) {
    const clean = String(text || '').trim();
    if (clean.length < 3) throw new ExtractError('Bitte einen Text eingeben.', 'empty');
    const lim = limitSegments(textSegments(clean));
    const first = clean.replace(/\s+/g, ' ').slice(0, 60);
    return this._createSource({
      type: 'txt', title: title.trim() || `Text: ${first}${clean.length > 60 ? ' …' : ''}`, provenance: 'Manuell eingegeben (nicht überprüft)',
      extract: { method: 'Manuelle Texteingabe', chars: lim.chars, segments: lim.segments.length, truncated: lim.truncated }
    }, lim.segments);
  }

  /** Dokument (PDF, Word, TXT, …) einlesen. */
  async addFile(file, { onProgress } = {}) {
    const res = await extractFile(file, { onProgress });
    return this._createSource({
      type: 'doc', title: String(file.name || 'Dokument').replace(/\.[a-z0-9]+$/i, ''), fileName: file.name || null, fileType: res.kind, size: file.size || null,
      provenance: 'Dokument (Inhalt nicht überprüft)',
      extract: { method: res.method, chars: res.chars, segments: res.segments.length, pages: res.pages, truncated: res.truncated }
    }, res.segments);
  }

  /** YouTube-Link mit optionalem Transkript (Text oder Datei). */
  async addYouTube({ url, transcript = '', transcriptFile = null } = {}) {
    const p = parseYouTubeUrl(url);
    if (!p.ok) throw new ExtractError(p.error, p.code);
    const dup = [...this.sources.values()].find((s) => s.content.videoId === p.videoId);
    if (dup) throw new ExtractError(`Dieses Video ist bereits in der Bibliothek („${dup.content.title}“).`, 'duplicate');
    const info = await fetchVideoInfo(p.url, this.fetchImpl ? { fetchImpl: this.fetchImpl } : {});
    const tr = await this._transcript(transcript, transcriptFile);
    return this._createSource({
      type: 'yt', title: info.ok ? info.title : `YouTube-Video ${p.videoId}`, url: p.url, videoId: p.videoId,
      videoInfo: info.ok ? { title: info.title, author: info.author, fetchedAt: new Date().toISOString() } : { error: info.error },
      provenance: 'YouTube (Inhalt nicht überprüft)',
      analysis: { text: !!tr, audio: false, visual: false },
      extract: tr ? tr.extract : null,
      waiting: tr ? null : 'Kein Transkript: YouTube-Untertitel können im Browser nicht automatisch geladen werden. Bitte Transkript einfügen oder als Datei hinzufügen.'
    }, tr ? tr.segments : null);
  }

  /** Videodatei: Videoinformationen + optionales Transkript. Audio/Bild werden (noch) nicht analysiert. */
  async addVideo({ file, info = {}, transcriptFile = null, transcript = '' } = {}) {
    if (!file) throw new ExtractError('Bitte ein Video auswählen.', 'none');
    const kind = fileKind(file.name, file.type);
    if (kind !== 'video') throw new ExtractError('Das ist keine Videodatei (MP4, MOV, M4V, WebM).', 'type');
    const tr = await this._transcript(transcript, transcriptFile);
    return this._createSource({
      type: 'vid', title: String(file.name || 'Video').replace(/\.[a-z0-9]+$/i, ''), fileName: file.name || null, fileType: kind, size: file.size || null,
      video: { duration: Number.isFinite(info.duration) ? Math.round(info.duration) : null, width: info.width || null, height: info.height || null, mime: file.type || null },
      capabilities: VIDEO_CAPABILITIES.map((c) => ({ id: c.id, available: c.available })),
      provenance: 'Videodatei (Inhalt nicht überprüft)',
      analysis: { text: !!tr, audio: false, visual: false },
      extract: tr ? tr.extract : null,
      waiting: tr ? null : 'Nur Videoinformationen erfasst. Ton und Bild können noch nicht analysiert werden – bitte Transkript oder Untertitel hinzufügen.'
    }, tr ? tr.segments : null);
  }

  async _transcript(text, file) {
    if (file) {
      const res = await extractFile(file, { transcript: true });
      return { segments: res.segments, extract: { method: res.method, chars: res.chars, segments: res.segments.length, truncated: res.truncated, fileName: file.name || null } };
    }
    const t = String(text || '').trim();
    if (!t) return null;
    if (t.length < 20) throw new ExtractError('Das Transkript ist zu kurz.', 'short');
    const lim = limitSegments(transcriptSegments(t));
    return { segments: lim.segments, extract: { method: 'Transkript (eingefügt)', chars: lim.chars, segments: lim.segments.length, truncated: lim.truncated } };
  }

  /** Transkript nachträglich hinzufügen (YouTube/Video). */
  async attachTranscript(sourceId, { text = '', file = null } = {}) {
    await this.load();
    const src = this.sources.get(sourceId);
    if (!src) throw new ExtractError('Lernquelle nicht gefunden.', 'missing');
    if (this._openTaskFor(sourceId)) throw new ExtractError('Die Lernquelle wird gerade bearbeitet.', 'busy');
    const tr = await this._transcript(text, file);
    if (!tr) throw new ExtractError('Bitte ein Transkript einfügen oder eine Datei wählen.', 'empty');
    await this.agent.backend.put('meta', { id: TEXT_PREFIX + sourceId, sourceId, segments: tr.segments, savedAt: new Date().toISOString() });
    await this._updateSource(sourceId, { hasText: true, extract: tr.extract, waiting: null, status: 'open', error: null, analysis: { ...(src.content.analysis || {}), text: true }, steps: { ...(src.content.steps || {}), extract: new Date().toISOString() } });
    await this.agent.log.add(LOG_TYPES.KNOWLEDGE, `Study: Transkript zu „${src.content.title}“ hinzugefügt (${tr.extract.chars} Zeichen).`, { sourceId });
    if (this.meta.autoLearn) await this.enqueue(sourceId);
    return this.sources.get(sourceId);
  }

  async _createSource(info, segments) {
    await this.load();
    if (this.agent.memory.readOnly) throw new ExtractError('Yumekos Gedächtnis ist schreibgeschützt (neuere App-Version).', 'readonly');
    const at = new Date().toISOString();
    const hasText = !!(segments && segments.length);
    const content = {
      study: true, schema: STUDY_SCHEMA, type: info.type, tag: SOURCE_TYPES[info.type].tag, title: String(info.title).slice(0, 200),
      fileName: info.fileName || null, fileType: info.fileType || null, size: info.size || null, url: info.url || null, videoId: info.videoId || null,
      videoInfo: info.videoInfo || null, video: info.video || null, capabilities: info.capabilities || null, analysis: info.analysis || null,
      provenance: info.provenance, addedAt: at, status: 'open', progress: 0, hasText, waiting: info.waiting || null,
      extract: info.extract || null, insights: null, lastProcessedAt: null, runs: 0, error: null, learnMs: 0,
      steps: { receive: at, extract: hasText ? at : null }
    };
    const rec = await this.agent.memory.add('source', { id: `src-${hashId(`${at}|${Math.random()}`)}`, content, origin: { ...ORIGIN_ENGINE, note: 'Vom Benutzer hinzugefügt' }, verification: VERIFICATION.UNVERIFIED });
    if (hasText) await this.agent.backend.put('meta', { id: TEXT_PREFIX + rec.id, sourceId: rec.id, segments, savedAt: at });
    this.sources.set(rec.id, rec);
    await this.agent.log.add(LOG_TYPES.KNOWLEDGE, `Study: Lernmaterial „${content.title}“ (${SOURCE_TYPES[info.type].label}) hinzugefügt${hasText ? `, ${content.extract.chars} Zeichen extrahiert` : ', noch ohne Text'}.`, { sourceId: rec.id });
    this._emit();
    if (hasText && this.meta.autoLearn) await this.enqueue(rec.id);
    return rec;
  }

  async _updateSource(id, patch) {
    const old = await this.agent.memory.get('source', id);
    if (!old) return null;
    const rec = await this.agent.memory.update('source', id, { content: { ...old.content, ...patch } });
    this.sources.set(id, rec);
    this._emit();
    return rec;
  }

  /** Lernquelle entfernen – nur solange aus ihr noch kein Wissen gespeichert wurde. */
  async removeSource(id) {
    await this.load();
    const src = this.sources.get(id);
    if (!src) return false;
    if (this._openTaskFor(id)) throw new ExtractError('Die Lernquelle wird gerade bearbeitet.', 'busy');
    if (this.entriesFromSource(id).length) throw new ExtractError('Aus dieser Quelle stammt bereits Wissen im Brain – sie bleibt als Herkunftsnachweis erhalten.', 'has-knowledge');
    await this.agent.memory.remove('source', id);
    try { await this.agent.backend.delete('meta', TEXT_PREFIX + id); } catch { /* egal */ }
    this.sources.delete(id);
    await this.agent.log.add(LOG_TYPES.KNOWLEDGE, `Study: Lernmaterial „${src.content.title}“ entfernt (kein Wissen daraus gespeichert).`, { sourceId: id });
    this._emit();
    return true;
  }

  entriesFromSource(id) {
    return [...this.index.values()].filter((e) => (e.content.sources || []).some((s) => s.id === id));
  }

  // ---------- Bedienung ----------

  _openTaskFor(sourceId) { return this.tasks.find((t) => t.sourceId === sourceId) || null; }

  /** Lernquelle in die Warteschlange stellen. repeat = erneut lernen (Repeat Study). */
  async enqueue(sourceId, { repeat = false } = {}) {
    await this.load();
    const src = this.sources.get(sourceId);
    if (!src || !src.content.hasText) return false;
    await this._syncTasks();
    if (this._openTaskFor(sourceId)) return false;
    if (this.agent.state.state === STATES.ERROR) await this.agent.clearError();
    await this.agent.tasks.create({ type: TASK_STUDY, title: src.content.title, input: { sourceId, repeat } });
    await this._syncTasks();
    return true;
  }

  /** Start: pausierte Aufgaben fortsetzen, sonst alle offenen Lernquellen mit Text einreihen. */
  async start() {
    await this.load();
    await this._syncTasks();
    if (this.tasks.some((t) => t.status === TASK_STATUS.PAUSED)) return this.resume();
    let n = 0;
    for (const s of this.sources.values()) {
      if (s.content.hasText && s.content.status === 'open' && !this._openTaskFor(s.id)) { if (await this.enqueue(s.id)) n += 1; }
    }
    return n;
  }

  /** Pause: laufende Quelle anhalten; wartende Quellen bleiben pausiert in der Warteschlange. */
  async pause() {
    await this._syncTasks();
    const tm = this.agent.tasks;
    for (const t of await tm.open()) {
      if (t.type === TASK_STUDY && t.status === TASK_STATUS.QUEUED) await tm._save({ ...t, status: TASK_STATUS.PAUSED, note: 'Warteschlange pausiert.' });
    }
    const cur = tm.current;
    let paused = false;
    if (cur && cur.task.type === TASK_STUDY) paused = await tm.pause(cur.task.id);
    await this._syncTasks();
    return paused || this.tasks.some((t) => t.status === TASK_STATUS.PAUSED);
  }

  /** Fortsetzen: pausierte Quellen in ursprünglicher Reihenfolge zurück in die Warteschlange. */
  async resume() {
    const tm = this.agent.tasks;
    if (this.agent.state.state === STATES.ERROR) await this.agent.clearError();
    let n = 0;
    for (const t of await tm.open()) if (t.type === TASK_STUDY && t.status === TASK_STATUS.PAUSED && await tm.resume(t.id)) n += 1;
    await this._syncTasks();
    return n;
  }

  /** Stop: alle Study-Aufgaben beenden. Bereits gespeicherte Erkenntnisse bleiben im Brain. */
  async stop() {
    const tm = this.agent.tasks;
    let n = 0;
    const cur = tm.current;
    if (cur && cur.task.type === TASK_STUDY) { await tm.cancel(cur.task.id); n += 1; }
    for (const t of await tm.open()) if (t.type === TASK_STUDY && await tm.cancel(t.id)) n += 1;
    await this._syncTasks();
    return n;
  }

  async setAutoLearn(on) {
    await this.load();
    this.meta.autoLearn = !!on;
    await this._saveMeta();
    await this.agent.log.add(LOG_TYPES.KNOWLEDGE, `Study: Automatisch lernen ${on ? 'eingeschaltet' : 'ausgeschaltet'}.`);
    this._emit();
    if (on) await this.start();
    return this.meta.autoLearn;
  }

  async setLlm(settings) {
    await this.load();
    this.meta.llm = normalizeLlmSettings({ ...this.meta.llm, ...settings });
    await this._saveMeta();
    this._emit();
    return this.meta.llm;
  }

  // ---------- Lernkreislauf ----------

  async run(task, api) {
    await this.load();
    const sourceId = task.input && task.input.sourceId;
    const src = sourceId ? await this.agent.memory.get('source', sourceId) : null;
    if (!src) return { error: 'Lernquelle nicht mehr vorhanden.' };
    const fail = async (msg) => {
      await this._updateSource(sourceId, { status: 'error', error: msg, lastProcessedAt: new Date().toISOString() });
      await api.log.add(LOG_TYPES.ERROR, `Study: „${src.content.title}“ konnte nicht verarbeitet werden – ${msg}`, { sourceId });
      return { error: msg };
    };
    const stored = await this.agent.backend.get('meta', TEXT_PREFIX + sourceId);
    if (!stored || !Array.isArray(stored.segments) || !stored.segments.length) return fail('Der Text dieser Lernquelle ist nicht mehr verfügbar. Bitte erneut hinzufügen.');

    const chunks = makeChunks(stored.segments);
    const cp = task.checkpoint || {};
    let i = Math.max(0, Math.min(chunks.length, cp.cursor || 0));
    const counts = { ...emptyCounts(), ...(cp.counts || {}) };
    const touched = new Set(cp.touched || []);
    const modelErrors = [];
    let last = this.clock();
    let srcMs = 0;
    const tick = () => { const t = this.clock(); const d = t - last; last = t; if (d > 0 && d < MAX_TICK_MS) { this.meta.learnMs += d; srcMs += d; } };
    const step = (id) => { this.live.step = id; this._emit(); };
    this.live = { running: true, task: task.id, sourceId, step: 'receive', chunk: i, chunks: chunks.length };
    this.meta.lastRunAt = new Date().toISOString();
    await this._updateSource(sourceId, { error: null, steps: { ...(src.content.steps || {}), receive: src.content.steps && src.content.steps.receive, startedAt: new Date().toISOString() } });
    const ref = { id: sourceId, title: src.content.title, type: src.content.type };
    try {
      for (; i < chunks.length; i++) {
        if (api.signal.aborted) throw abortError();
        this.live.chunk = i;
        step('analyze');
        const res = await this.agent.workers.run('study.analyze', { segments: chunks[i] });
        if (api.signal.aborted) throw abortError();
        let items = res.items;
        if (this.meta.llm.enabled) {
          step('analyze');
          const m = await extractWithModel(this.meta.llm, chunks[i].map((s) => s.text).join('\n'), chunks[i][0].ref, { signal: api.signal, fetchImpl: this.fetchImpl });
          if (m.error) modelErrors.push(m.error);
          // Vorschläge des Modells, die die eingebaute Analyse schon gefunden hat, weglassen
          const extra = m.items.filter((x) => !items.some((y) => similarity(x.fp, y.fp) >= DUP_SIM));
          counts.model += extra.length;
          items = [...items, ...extra];
        }
        counts.sentences += res.sentences;
        counts.irrelevant += res.ignored.irrelevant + res.ignored.short;
        counts.instructions += res.ignored.instructions;
        step('detect');
        counts.relevant += items.length;
        step('compare');
        for (const item of items) {
          if (api.signal.aborted) throw abortError();
          const r = await this._integrate(item, ref);
          counts[r.result] += 1;
          if (r.cardKnown) counts.cardKnown += 1;
          touched.add(r.id);
        }
        step('store');
        tick();
        await api.checkpoint({ cursor: i + 1, counts, touched: [...touched] });
        await api.progress(Math.floor(((i + 1) / chunks.length) * 90));
        this.live.chunk = i + 1;
        await this._updateSource(sourceId, { progress: Math.floor(((i + 1) / chunks.length) * 90), learnMs: (src.content.learnMs || 0) + srcMs });
        await this._saveMeta();
        await this._yield(api.signal);
        tick();
      }
      // 10. Wissen überprüfen (Mathematik, Widersprüche) – direkt aus dem Brain gelesen
      try { await api.setState(STATES.SAVING); await api.setState(STATES.REVIEWING); } catch { /* Zustand nicht zwingend */ }
      step('verify');
      const v = await this._verify([...touched], api.signal);
      counts.verified = v.verified; counts.rejected = v.rejected; counts.unverified = v.unverified;
      counts.conflicts = v.conflict;
      step('progress');
      tick();
      const at = new Date().toISOString();
      const fromThis = this.entriesFromSource(sourceId).length;
      await this._updateSource(sourceId, {
        status: 'done', progress: 100, lastProcessedAt: at, runs: (src.content.runs || 0) + 1, error: null,
        learnMs: (src.content.learnMs || 0) + srcMs,
        insights: { total: fromThis, new: counts.new, known: counts.known, conflicts: v.conflict, verified: v.verified, rejected: v.rejected, unverified: v.unverified, relevant: counts.relevant, sentences: counts.sentences, irrelevant: counts.irrelevant, instructions: counts.instructions, cardKnown: counts.cardKnown, model: counts.model },
        modelError: modelErrors[0] || null,
        steps: { ...((this.sources.get(sourceId) || src).content.steps || {}), analyzedAt: at, verifiedAt: at }
      });
      this.meta.runs += 1;
      await api.log.add(LOG_TYPES.KNOWLEDGE, `Study: „${src.content.title}“ verarbeitet – ${counts.relevant} relevante Aussagen, ${counts.new} neu, ${counts.known} bereits bekannt, ${v.conflict} Widersprüche, ${v.verified} überprüft, ${v.rejected} abgelehnt${counts.instructions ? `, ${counts.instructions} Anweisungen im Material ignoriert` : ''}.`, { sourceId, ...counts });
      step('next');
      return { sourceId, ...counts };
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
      if (api.signal.aborted) throw abortError();
      return fail(err && err.message ? err.message : String(err));
    } finally {
      tick();
      if (srcMs && this.sources.get(sourceId) && !api.signal.aborted) { /* Lernzeit der Quelle schon gespeichert */ }
      this.live = { running: false, task: null, sourceId: null, step: null, chunk: 0, chunks: 0 };
      await this._saveMeta();
      this._emit();
    }
  }

  _yield(signal) {
    return new Promise((resolve, reject) => {
      if (signal.aborted) { reject(abortError()); return; }
      const t = setTimeout(() => { signal.removeEventListener('abort', on); resolve(); }, this.pauseMs);
      const on = () => { clearTimeout(t); reject(abortError()); };
      signal.addEventListener('abort', on, { once: true });
    });
  }

  /**
   * Eine Erkenntnis mit dem Brain vergleichen und speichern.
   * @returns {{ result: 'new'|'known'|'conflicts', id: string, cardKnown: boolean }}
   */
  async _integrate(item, ref) {
    const memory = this.agent.memory;
    const sref = { id: ref.id, title: ref.title, type: ref.type, ref: item.ref || null, excerpt: item.excerpt, at: new Date().toISOString() };
    let dup = null;
    const conflicts = [];
    const related = [];
    // 6.–8. Vergleich: gleiche strukturierte Aussage (Schlüssel) oder ähnlicher Wortlaut
    if (item.claim) {
      for (const id of this.byClaim.get(item.claim.key) || []) {
        const e = this.index.get(id);
        const cmp = compareClaims(e.content.claim, item.claim);
        if (cmp === 'same') { dup = e; break; }
        if (cmp === 'conflict') conflicts.push(e);
        else related.push(e.id);
      }
    }
    if (!dup) {
      let best = null, bestSim = 0;
      for (const e of this.index.values()) {
        if (item.claim && e.content.claim && e.content.claim.key === item.claim.key) continue;
        if (item.claim && e.content.claim) continue; // strukturierte Aussagen nur über ihren Schlüssel
        const s = similarity(e.content.fp || [], item.fp || []);
        if (s > bestSim) { best = e; bestSim = s; }
        if (s >= REL_SIM && s < DUP_SIM && related.length < MAX_LINKS) related.push(e.id);
      }
      if (best && bestSim >= DUP_SIM && !item.claim) dup = best;
    }

    if (dup) {
      const srcs = dup.content.sources || [];
      if (srcs.some((s) => s.id === ref.id)) return { result: 'known', id: dup.id, cardKnown: false };
      const content = { ...dup.content, sources: [...srcs, sref].slice(-MAX_SOURCES_PER_ENTRY), mentions: (dup.content.mentions || srcs.length) + 1 };
      // Mehrfaches Vorkommen bestätigt NICHTS: Überprüfungsstatus bleibt unverändert.
      const rec = await memory.update(dup.category, dup.id, { content });
      this._indexPut(rec);
      return { result: 'known', id: dup.id, cardKnown: false };
    }

    // Neues Wissen: Verbindungen zum Kartenwissen aus Phase 2 (nur lesen)
    const cardLinks = [];
    for (const kid of phase2Links(item.claim)) {
      const r = await this.agent.backend.get('knowledge', kid);
      if (r && r.verification === VERIFICATION.VERIFIED) cardLinks.push(kid);
    }
    const cat = CATEGORY[item.category] || CATEGORY.allgemein;
    const idBase = item.claim ? `${item.claim.key}|${JSON.stringify(item.claim.value)}` : `${cat.id}|${(item.fp || []).join(' ')}`;
    const id = `st-${hashId(idBase)}`;
    const existing = await memory.get(cat.memory, id);
    if (existing && isStudyEntry(existing)) { this._indexPut(existing); return this._integrate(item, ref); }
    const content = {
      study: true, schema: STUDY_SCHEMA, studyCategory: cat.id, kind: item.kind, basis: item.basis,
      title: item.text.length > 90 ? `${item.text.slice(0, 88)} …` : item.text,
      text: item.text, excerpt: item.excerpt, ref: item.ref || null, language: item.language,
      claim: item.claim || null, concepts: item.concepts, fp: item.fp, relevance: item.relevance,
      sources: [sref], mentions: 1,
      links: [...new Set([...related, ...conflicts.map((c) => c.id)])].slice(0, MAX_LINKS), cardLinks,
      conflicts: conflicts.map((c) => c.id), check: null,
      analyzer: item.viaModel ? `ollama:${this.meta.llm.model}` : ANALYZER_ID, engineVersion: STUDY_ENGINE_VERSION
    };
    const rec = await memory.add(cat.memory, { id, content, origin: { type: 'study', ref: ref.id, note: ref.title }, verification: VERIFICATION.NEW });
    this._indexPut(rec);
    // Gegenseitige Verbindung: bestehende Einträge kennen den neuen Widerspruch/Bezug
    for (const c of conflicts) {
      const cur = this.index.get(c.id);
      const nextC = { ...cur.content, conflicts: [...new Set([...(cur.content.conflicts || []), id])], links: [...new Set([...(cur.content.links || []), id])].slice(-MAX_LINKS) };
      const r2 = await memory.update(cur.category, cur.id, { content: nextC });
      this._indexPut(r2);
    }
    return { result: conflicts.length ? 'conflicts' : 'new', id, cardKnown: cardLinks.length > 0 };
  }

  /** 10. Überprüfung der bearbeiteten Einträge (aus dem Brain gelesen). */
  async _verify(ids, signal) {
    const memory = this.agent.memory;
    const out = { verified: 0, rejected: 0, unverified: 0, conflict: 0 };
    const all = new Set(ids);
    for (const id of ids) { const e = this.index.get(id); for (const c of (e && e.content.conflicts) || []) all.add(c); }
    for (const id of all) {
      if (signal && signal.aborted) throw abortError();
      const e = this.index.get(id);
      if (!e) continue;
      const rec = await memory.get(e.category, id);
      if (!rec) continue;
      const c = rec.content;
      const check = c.claim ? verifyClaim(c.claim) : null;
      let status;
      if (check && check.result === CHECK.VERIFIED) status = VERIFICATION.VERIFIED;
      else if (check && check.result === CHECK.REJECTED) status = VERIFICATION.REJECTED;
      // Ab Phase 6: Strategie-Aussagen, die Yumeko in unabhängig überprüften Simulationen am
      // AI Table bestätigt bzw. widerlegt hat, behalten dieses Ergebnis (siehe Learning Engine).
      else if (c.simCheck && c.simCheck.result === 'verified') status = VERIFICATION.VERIFIED;
      else if (c.simCheck && c.simCheck.result === 'conflict') status = VERIFICATION.CONFLICT;
      else {
        const open = (c.conflicts || []).filter((x) => { const o = this.index.get(x); return o && o.verification !== VERIFICATION.REJECTED; });
        status = open.length ? VERIFICATION.CONFLICT : VERIFICATION.UNVERIFIED;
      }
      const nextCheck = check ? { result: check.result, note: check.note, method: check.method, at: new Date().toISOString() } : { result: 'unverifiable', note: c.basis === 'claim' ? 'Unbestätigte Behauptung aus dem Lernmaterial – nicht überprüfbar.' : 'Aussage aus Lernmaterial – nicht mathematisch überprüfbar.', method: null, at: new Date().toISOString() };
      if (rec.verification !== status || !c.check || c.check.result !== nextCheck.result) {
        const r2 = await memory.update(e.category, id, { content: { ...c, check: nextCheck }, verification: status });
        this._indexPut(r2);
      } else this._indexPut(rec);
      if (ids.includes(id)) out[status === VERIFICATION.CONFLICT ? 'conflict' : status] = (out[status === VERIFICATION.CONFLICT ? 'conflict' : status] || 0) + 1;
      if (status === VERIFICATION.REJECTED) await this._correction(rec, nextCheck);
    }
    return out;
  }

  /** Abgelehnte Aussage -> Eintrag "Fehler und Korrekturen" (nachgerechnet). */
  async _correction(rec, check) {
    const id = `st-corr-${rec.id.slice(3)}`;
    const memory = this.agent.memory;
    const content = {
      study: true, schema: STUDY_SCHEMA, studyCategory: 'fehler', kind: 'statement', basis: 'math', correctionOf: rec.id,
      title: `Korrektur: ${rec.content.text}`.slice(0, 120), text: `„${rec.content.text}“ ist falsch. ${check.note}`,
      sources: rec.content.sources, ref: rec.content.ref, check, engineVersion: STUDY_ENGINE_VERSION
    };
    const existing = await memory.get('correction', id);
    const r = existing
      ? await memory.update('correction', id, { content, verification: VERIFICATION.VERIFIED })
      : await memory.add('correction', { id, content, origin: { type: 'study', ref: rec.origin.ref, note: rec.origin.note }, verification: VERIFICATION.VERIFIED });
    this.corrections.set(id, r);
  }

  // ---------- Anzeige (nur aus tatsächlich gespeicherten Daten) ----------

  sourceStatus(src) {
    const t = this._openTaskFor(src.id);
    if (t) {
      if (this.live.running && this.live.sourceId === src.id) return 'running';
      return t.status === TASK_STATUS.PAUSED ? 'paused' : t.status === TASK_STATUS.RUNNING ? 'running' : 'queued';
    }
    return src.content.status || 'open';
  }

  status() {
    const entries = [...this.index.values()];
    const by = (v) => entries.filter((e) => e.verification === v).length;
    const sources = [...this.sources.values()].sort((a, b) => String(b.content.addedAt).localeCompare(String(a.content.addedAt)));
    const statusOf = new Map(sources.map((s) => [s.id, this.sourceStatus(s)]));
    const cur = this.live.running ? this.sources.get(this.live.sourceId) : null;
    const curTask = cur ? this.tasks.find((t) => t.sourceId === cur.id) : null;
    const paused = this.tasks.filter((t) => t.status === TASK_STATUS.PAUSED);
    const queue = this.tasks.filter((t) => t.status === TASK_STATUS.QUEUED || t.status === TASK_STATUS.PAUSED).filter((t) => !cur || t.sourceId !== cur.id);
    return {
      loaded: this.loaded,
      autoLearn: !!this.meta.autoLearn,
      llm: { ...this.meta.llm },
      sources, statusOf,
      counts: {
        sources: sources.length,
        open: sources.filter((s) => statusOf.get(s.id) !== 'done').length,
        done: sources.filter((s) => statusOf.get(s.id) === 'done').length,
        waiting: sources.filter((s) => !s.content.hasText).length,
        insights: entries.length,
        corrections: this.corrections.size,
        verified: by(VERIFICATION.VERIFIED), unverified: by(VERIFICATION.UNVERIFIED), new: by(VERIFICATION.NEW),
        conflicts: by(VERIFICATION.CONFLICT), rejected: by(VERIFICATION.REJECTED),
        known: entries.filter((e) => (e.content.sources || []).length > 1).length,
        learnMs: Math.round(this.meta.learnMs || 0)
      },
      running: this.live.running ? 'run' : paused.length ? 'pause' : this.tasks.length ? 'run' : 'stopped',
      current: cur ? {
        id: cur.id, title: cur.content.title, kind: SOURCE_TYPES[cur.content.type].label,
        step: this.live.step, activity: STEP_LABEL[this.live.step] || 'Startet',
        chunk: this.live.chunk, chunks: this.live.chunks,
        progress: curTask ? curTask.progress : 0
      } : (paused.length ? (() => { const s = this.sources.get(paused[0].sourceId); return s ? { id: s.id, title: s.content.title, kind: SOURCE_TYPES[s.content.type].label, step: null, activity: 'Pausiert', progress: paused[0].progress || 0 } : null; })() : null),
      queue: queue.map((t) => ({ id: t.id, sourceId: t.sourceId, title: t.title, status: t.status })),
      entries
    };
  }
}

/** Study-Lernen am gemeinsamen Agent anmelden (einmal pro App). */
export function installStudyLearning(agent, { doc = globalThis.document } = {}) {
  if (agent.studyLearning) return agent.studyLearning;
  const sl = new StudyLearning(agent);
  agent.studyLearning = sl;
  for (const m of sl.modules()) agent.learning.register(m);
  sl.on('change', () => agent.requestRefresh());
  sl.load().catch((err) => console.warn('[yumeko] Study-Lernen nicht geladen', err));
  // Keine vorgetäuschte Hintergrundaktivität: im Hintergrund wird ehrlich pausiert.
  if (doc && typeof doc.addEventListener === 'function') {
    let autoPaused = false;
    doc.addEventListener('visibilitychange', async () => {
      try {
        if (doc.visibilityState === 'hidden') {
          if (sl.tasks.some((t) => t.status !== TASK_STATUS.PAUSED) && await sl.pause()) { autoPaused = true; await agent.log.add(LOG_TYPES.TASK, 'Study-Lernen pausiert: App im Hintergrund.'); }
        } else if (autoPaused) {
          autoPaused = false;
          await sl.resume();
        }
      } catch (err) { console.warn('[yumeko] Study: Hintergrundwechsel', err); }
    });
  }
  return sl;
}
