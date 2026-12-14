// Yumeko › Agent Core (Phase 1): zentrale Steuerung.
//
// Verbindet Identity, Memory, State Manager, Task Manager, Learning Interface, Activity Log,
// Strategy Storage und Worker-Bridge zu EINEM Agent. Die App erzeugt ihn genau einmal
// (getYumeko) und gibt ihn an alle Lernbereiche weiter – ein Wechsel zwischen den Bereichen
// erzeugt keine weitere Instanz.
//
// Phase 1: technisches Fundament. Phase 2: Lernmodul "Kartenlernen" (karten/card-learning.js)
// meldet sich über installCardLearning() an. Phase 3: Study. Ab Phase 4–8 (installYumekoSystem):
// Brain (Wissensmanagement), AI Table (Simulation), Learning Engine, Strategy Engine und
// Profilverwaltung – alle am selben Agent, im selben Gedächtnis. Kein vorgegebenes Wissen und
// keine vorgefertigte Strategie: Alles entsteht aus Yumekos eigenen Lernprozessen.
import { Emitter } from '../core/events.js';
import { IDENTITY, AGENT_VERSION, describeIdentity } from './identity.js';
import { openYumekoBackend } from './storage.js';
import { YumekoMemory, CATEGORIES, VERIFICATION } from './memory.js';
import { StateManager, STATES, STATE_INFO } from './state-manager.js';
import { ActivityLog, LOG_TYPES } from './activity-log.js';
import { TaskManager, TASK_STATUS } from './task-manager.js';
import { LearningInterface } from './learning-interface.js';
import { StrategyStorage } from './strategy-storage.js';
import { WorkerBridge } from './worker-bridge.js';

const LIST_LIMIT = 200; // Einträge je Kategorie, die die Oberfläche höchstens lädt
const REFRESH_MS = 250;  // gebündelte Aktualisierung bei vielen Änderungen

/** Leere Ergebnisse (Spielerfahrungen). */
export const EMPTY_RESULTS = Object.freeze({ hands: 0, win: 0, loss: 0, bust: 0, push: 0 });

/** Anfangsanzeige, solange der Agent noch startet (alles 0 / leer, Zustand Idle). */
export function emptySnapshot() {
  return {
    ready: false,
    error: null,
    identity: describeIdentity(null),
    state: { state: STATES.IDLE, label: STATE_INFO.idle.label, text: STATE_INFO.idle.text, since: null, taskId: null, lastError: null },
    storage: null,
    readOnly: false,
    counts: { knowledge: 0, cards: 0, situations: 0, experiences: 0, sources: 0, sourcesProcessed: 0, insights: 0, strategyProfiles: 0 },
    byCategory: Object.fromEntries(Object.keys(CATEGORIES).map((c) => [c, 0])),
    results: { ...EMPTY_RESULTS },
    progress: 0,
    activeStrategy: null,
    profileActive: false,
    canActivate: false,
    availability: { karten: false, table: false, study: false, brain: false },
    tasks: { open: 0, running: null }
  };
}

export class YumekoAgent extends Emitter {
  /**
   * @param {{ openBackend?: () => Promise<object>, now?: () => string, WorkerClass?: any }} opts
   */
  constructor({ openBackend = () => openYumekoBackend(), now = () => new Date().toISOString(), WorkerClass } = {}) {
    super();
    this.identity = IDENTITY;
    this.openBackend = openBackend;
    this.now = now;
    // Sofort verfügbar (synchron), damit die Oberfläche fragen kann, was schon geht.
    this.learning = new LearningInterface();
    this.workers = new WorkerBridge(WorkerClass === undefined ? {} : { WorkerClass });
    this.backend = null;
    this.memory = null;
    this.state = null;
    this.log = null;
    this.tasks = null;
    this.strategies = null;
    this.snapshot = emptySnapshot();
    this.lists = emptyLists();
    this.instanceId = Math.random().toString(36).slice(2, 10);
    this._ready = null;
    this._refreshing = null;
    this._refreshAgain = false;
    this._refreshTimer = null;
  }

  /** Einmalige Initialisierung. Mehrfache Aufrufe liefern dasselbe Ergebnis. */
  init() {
    if (!this._ready) this._ready = this._init();
    return this._ready;
  }

  get ready() { return this.snapshot.ready; }

  async _init() {
    try {
      this.backend = await this.openBackend();
      this.memory = new YumekoMemory({ backend: this.backend, now: this.now });
      const opened = await this.memory.open();
      this.log = new ActivityLog({ backend: this.backend, now: this.now });
      this.state = new StateManager({ backend: this.backend, now: this.now });
      this.tasks = new TaskManager({ backend: this.backend, learning: this.learning, state: this.state, log: this.log, memory: this.memory, now: this.now });
      this.strategies = new StrategyStorage({ memory: this.memory });

      if (opened.created) await this.log.add(LOG_TYPES.CREATED, `${IDENTITY.name} erstellt (Agent-Version ${AGENT_VERSION}). Gedächtnis leer.`);
      for (const m of opened.migrated || []) await this.log.add(LOG_TYPES.MIGRATED, `Gedächtnis von Format ${m.from} auf ${m.to} aktualisiert.`, m);
      await this._agentMeta();

      const { paused } = await this.tasks.restore();
      await this.state.restore({ hasPausedTask: paused > 0 });

      this.state.onChange(({ from, to }) => {
        this.log.add(LOG_TYPES.STATE, `Zustand: ${STATE_INFO[from].label} → ${STATE_INFO[to].label}`, { from, to });
        this.refresh();
      });
      // Viele Änderungen kurz hintereinander (z. B. beim Kartenlernen) werden gebündelt,
      // damit Oberfläche und Speicher nicht bei jedem einzelnen Eintrag neu rechnen müssen.
      this.memory.onChange(() => this.requestRefresh());
      this.tasks.onChange(() => this.requestRefresh());
      this.learning.onChange(() => this.refresh());
      await this.refresh();
      this.emit('ready', this.snapshot);
      // Phase 9: beschädigte Einträge beim Start in die Quarantäne (blockiert den Start nicht).
      if (!this.memory.readOnly) this.memory.checkIntegrity().then((r) => { if (r.quarantined) this.log.add(LOG_TYPES.ERROR, `${r.quarantined} beschädigte(r) Eintrag/Einträge in Quarantäne verschoben (nicht gelöscht).`, r); }).catch((err) => console.warn('[yumeko] Integritätsprüfung', err));
      return this.snapshot;
    } catch (err) {
      console.error('[yumeko] Start fehlgeschlagen', err);
      this.snapshot = {
        ...emptySnapshot(),
        error: err && err.message ? err.message : String(err),
        state: { state: STATES.ERROR, label: STATE_INFO.error.label, text: STATE_INFO.error.text, since: this.now(), taskId: null, lastError: null }
      };
      this.emit('change', this.snapshot);
      return this.snapshot;
    }
  }

  async _agentMeta() {
    const at = this.now();
    const meta = await this.backend.get('meta', 'agent');
    const next = {
      id: 'agent',
      name: IDENTITY.name,
      version: AGENT_VERSION,
      createdAt: (meta && meta.createdAt) || this.memory.createdAt || at,
      lastStartedAt: at,
      starts: ((meta && meta.starts) || 0) + 1,
      versions: meta && Array.isArray(meta.versions) ? meta.versions : []
    };
    if (!next.versions.length || next.versions[next.versions.length - 1].version !== AGENT_VERSION) {
      next.versions = [...next.versions, { version: AGENT_VERSION, since: at }];
      if (meta && meta.version && meta.version !== AGENT_VERSION) {
        await this.log.add(LOG_TYPES.STARTED, `Agent-Version ${meta.version} → ${AGENT_VERSION}`);
      }
    }
    if (!this.memory.readOnly) await this.backend.put('meta', next);
    this.agentMeta = next;
  }

  /** Anzeige-Aktualisierung anfordern: höchstens alle REFRESH_MS, die letzte Änderung zählt immer. */
  requestRefresh() {
    if (this._refreshTimer) return;
    this._refreshTimer = setTimeout(() => { this._refreshTimer = null; this.refresh(); }, REFRESH_MS);
  }

  /** Anzeigen neu berechnen (gebündelt, falls viele Änderungen kurz hintereinander kommen). */
  refresh() {
    if (!this.memory) return Promise.resolve(this.snapshot);
    if (this._refreshing) { this._refreshAgain = true; return this._refreshing; }
    this._refreshing = (async () => {
      try {
        do {
          this._refreshAgain = false;
          await this._compute();
        } while (this._refreshAgain);
      } catch (err) {
        console.warn('[yumeko] Anzeige nicht aktualisiert', err);
      } finally {
        this._refreshing = null;
      }
      this.emit('change', this.snapshot);
      return this.snapshot;
    })();
    return this._refreshing;
  }

  async _compute() {
    const { total, byCategory } = await this.memory.stats();
    const lists = emptyLists();
    for (const c of Object.keys(CATEGORIES)) lists[c] = byCategory[c] ? await this.memory.list(c, { limit: LIST_LIMIT }) : [];
    const sourcesProcessed = lists.source.filter((s) => s.content && s.content.status === 'done').length;
    // Ab Phase 5: Spielergebnisse aus den Gesamtzählern des AI Table (alle tatsächlich gespielten
    // Hände; einzelne Erfahrungen werden nur begrenzt aufbewahrt, die Zähler vollständig).
    const table = this.aiTable && this.aiTable.loaded ? this.aiTable : null;
    const results = table ? pick(table.meta.totals) : resultsFrom(lists.experience);
    const tableRk = table ? table.rulesKey : null;
    const active = byCategory['strategy-profile'] ? await this.strategies.active() : null;
    const canActivate = byCategory['strategy-profile'] ? await this.strategies.hasActivatable(tableRk) : false;
    const open = await this.tasks.open();
    this.lists = lists;
    this.snapshot = {
      ready: true,
      error: null,
      identity: describeIdentity(this.agentMeta ? this.agentMeta.createdAt : null),
      state: this.state.snapshot(),
      storage: this.backend.kind,
      readOnly: this.memory.readOnly,
      counts: {
        knowledge: total,
        cards: byCategory.card,
        situations: byCategory.situation,
        experiences: byCategory.experience,
        sources: byCategory.source,
        sourcesProcessed,
        insights: byCategory.insight,
        strategyProfiles: byCategory['strategy-profile']
      },
      byCategory,
      results,
      // Lernfortschritt: von den Lernmodulen gemessen (Phase 2: Kartenlernen). Ohne Lernmodul 0 %.
      progress: this.learning.progress(),
      activeStrategy: active ? active.content.name : null,
      activeProfileId: active ? active.id : null,
      activeCompatible: !!(active && (!tableRk || active.content.rulesKey === tableRk)),
      profileActive: !!active,
      canActivate,
      tableRulesKey: tableRk,
      availability: this.learning.availability(),
      tasks: { open: open.length, running: this.tasks.current ? this.tasks.current.task.id : null }
    };
  }

  /** Fehlerzustand quittieren (zurück zu Idle). */
  async clearError() {
    if (!this.state || this.state.state !== STATES.ERROR) return false;
    await this.state.set(STATES.IDLE);
    this.tasks._next();
    return true;
  }

  /**
   * iPad/iOS pausiert Web-Apps im Hintergrund. Statt eine Hintergrundaktivität vorzutäuschen, wird
   * die laufende Aufgabe ehrlich pausiert und beim Zurückkehren fortgesetzt. (Kartenlernen und
   * Study haben dafür eigene, ältere Regeln – sie sind hier ausgenommen.)
   */
  watchVisibility(doc = globalThis.document, types = (t) => /^(table|lernen|strategie|brain)\./.test(t)) {
    if (!doc || typeof doc.addEventListener !== 'function' || this._visibility) return;
    this._visibility = true;
    let autoPaused = null;
    doc.addEventListener('visibilitychange', async () => {
      try {
        await this.init();
        if (doc.visibilityState === 'hidden') {
          const cur = this.tasks && this.tasks.current;
          if (cur && types(cur.task.type) && await this.tasks.pause(cur.task.id)) {
            autoPaused = cur.task.id;
            await this.log.add(LOG_TYPES.TASK, `${cur.task.title} pausiert: App im Hintergrund.`);
          }
        } else if (autoPaused) {
          const id = autoPaused;
          autoPaused = null;
          await this.tasks.resume(id);
        }
      } catch (err) { console.warn('[yumeko] Hintergrundwechsel', err); }
    });
  }

  /** Technischer Selbsttest (keine Lernfunktion): Speicher lesbar, Worker erreichbar. */
  async selfCheck() {
    await this.init();
    const out = { identity: IDENTITY.name, version: AGENT_VERSION, storage: this.snapshot.storage, memory: false, worker: null };
    try { await this.memory.stats(); out.memory = true; } catch { out.memory = false; }
    try { const r = await this.workers.run('ping', 1); out.worker = r && r.pong ? this.workers.mode : false; } catch { out.worker = false; }
    return out;
  }
}

const pick = (t) => ({ hands: t.hands || 0, win: t.win || 0, loss: t.loss || 0, bust: t.bust || 0, push: t.push || 0 });

function emptyLists() {
  return Object.fromEntries(Object.keys(CATEGORIES).map((c) => [c, []]));
}

/** Spielergebnisse aus Spielerfahrungen (content.outcome: win|loss|bust|push). */
export function resultsFrom(experiences) {
  const r = { ...EMPTY_RESULTS };
  for (const e of experiences || []) {
    const o = e && e.content && e.content.outcome;
    if (!o || !(o in r) || o === 'hands') continue;
    r[o] += 1;
    r.hands += 1;
  }
  return r;
}

// ---------- Eine gemeinsame Instanz für die ganze App ----------
let shared = null;

/** Die eine Yumeko-Instanz der App (wird beim ersten Aufruf erzeugt und initialisiert). */
export function getYumeko(opts) {
  if (!shared) {
    shared = new YumekoAgent(opts);
    shared.init();
  }
  return shared;
}

export { STATES, STATE_INFO, TASK_STATUS, VERIFICATION, AGENT_VERSION };
