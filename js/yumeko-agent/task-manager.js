// Yumeko › Task Manager (Phase 1): Verwaltung ihrer Aufgaben.
//
// - Eine Aufgabe kann nur angelegt werden, wenn über das Learning Interface ein Modul
//   registriert ist, das sie wirklich ausführen kann. In Phase 1 ist keines registriert –
//   es gibt also keine vorgetäuschten Aufgaben.
// - Es läuft immer höchstens eine Aufgabe; weitere warten in der Warteschlange.
// - Während eine Aufgabe läuft, setzt der Task Manager den passenden Zustand
//   (z. B. Learning, Playing) und gibt ihn danach wieder frei (Idle bzw. Error).
// - Pausieren bricht die laufende Ausführung über ein AbortSignal ab; das Modul kann über
//   api.checkpoint() seinen Stand sichern und wird beim Fortsetzen damit erneut gestartet.
// - Wird die App während einer Aufgabe geschlossen, ist sie beim nächsten Start "pausiert".
import { newId } from './memory.js';
import { STATES, WORK_STATES } from './state-manager.js';
import { LOG_TYPES } from './activity-log.js';

export const TASK_STATUS = Object.freeze({
  QUEUED: 'queued', RUNNING: 'running', PAUSED: 'paused', DONE: 'done', FAILED: 'failed', CANCELLED: 'cancelled'
});
const OPEN = new Set([TASK_STATUS.QUEUED, TASK_STATUS.RUNNING, TASK_STATUS.PAUSED]);

export class TaskManager {
  /**
   * @param {{ backend, learning, state, log, memory, now? }} deps
   */
  constructor({ backend, learning, state, log, memory, now = () => new Date().toISOString() }) {
    this.backend = backend;
    this.learning = learning;
    this.state = state;
    this.log = log;
    this.memory = memory;
    this.now = now;
    this.current = null; // { task, controller, promise }
    this._listeners = new Set();
  }

  onChange(fn) { this._listeners.add(fn); return () => this._listeners.delete(fn); }
  _changed(task) { for (const fn of [...this._listeners]) { try { fn(task); } catch (e) { console.error(e); } } }

  /** Nach einem Neustart: laufende Aufgaben gelten als unterbrochen (pausiert). */
  async restore() {
    let paused = 0;
    for (const t of await this.backend.all('tasks')) {
      if (t.status === TASK_STATUS.RUNNING) {
        await this._save({ ...t, status: TASK_STATUS.PAUSED, note: 'Durch Neustart der App unterbrochen.' });
        paused += 1;
      } else if (t.status === TASK_STATUS.PAUSED) paused += 1;
    }
    return { paused };
  }

  async all() {
    const list = await this.backend.all('tasks');
    return list.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  }

  async open() { return (await this.all()).filter((t) => OPEN.has(t.status)); }
  async hasPaused() { return (await this.all()).some((t) => t.status === TASK_STATUS.PAUSED); }

  /**
   * Neue Aufgabe anlegen. type muss von einem registrierten Lernmodul unterstützt werden.
   * @param {{ type: string, title?: string, input?: any }} spec
   */
  async create({ type, title = '', input = null }) {
    const mod = this.learning.moduleFor(type);
    if (!mod) throw new Error(`Für „${type}“ gibt es noch keine Lernfunktion.`);
    const at = this.now();
    const task = {
      id: newId('task'), type, area: mod.area, module: mod.id, title: title || type, input,
      workState: mod.workState, status: TASK_STATUS.QUEUED, progress: 0, checkpoint: null,
      result: null, error: null, note: null, createdAt: at, updatedAt: at, startedAt: null, finishedAt: null
    };
    await this._save(task);
    await this.log.add(LOG_TYPES.TASK, `Aufgabe angelegt: ${task.title}`, { taskId: task.id, type });
    this._next();
    return task;
  }

  /** Laufende Aufgabe pausieren. */
  async pause(id) {
    if (!this.current || this.current.task.id !== id) return false;
    this.current.controller.abort('pause');
    await this.current.promise;
    return true;
  }

  /** Pausierte Aufgabe fortsetzen (kommt zurück in die Warteschlange). */
  async resume(id) {
    const t = await this.backend.get('tasks', id);
    if (!t || t.status !== TASK_STATUS.PAUSED) return false;
    await this._save({ ...t, status: TASK_STATUS.QUEUED, note: null });
    if (this.state.state === STATES.PAUSED && !(await this.hasPaused())) await this.state.set(STATES.IDLE);
    this._next();
    return true;
  }

  async cancel(id) {
    if (this.current && this.current.task.id === id) {
      this.current.controller.abort('cancel');
      await this.current.promise;
      return true;
    }
    const t = await this.backend.get('tasks', id);
    if (!t || !OPEN.has(t.status)) return false;
    await this._save({ ...t, status: TASK_STATUS.CANCELLED, finishedAt: this.now() });
    await this.log.add(LOG_TYPES.TASK, `Aufgabe abgebrochen: ${t.title}`, { taskId: id });
    if (this.state.state === STATES.PAUSED && !(await this.hasPaused())) await this.state.set(STATES.IDLE);
    return true;
  }

  /** Wartet, bis keine Aufgabe mehr läuft (für Tests und sauberes Beenden). */
  async idle() {
    while (this.current) await this.current.promise;
  }

  /** Nach dem Ende einer Aufgabe: Paused, wenn noch eine pausierte wartet, sonst Idle. */
  async _settle() {
    const paused = (await this.all()).find((t) => t.status === TASK_STATUS.PAUSED);
    await this.state.set(paused ? STATES.PAUSED : STATES.IDLE, { taskId: paused ? paused.id : null });
  }

  async _save(task) {
    const t = { ...task, updatedAt: this.now() };
    await this.backend.put('tasks', t);
    this._changed(t);
    return t;
  }

  _next() {
    if (this.current || this._starting) return;
    this._starting = true;
    Promise.resolve().then(async () => {
      try {
        if (this.current) return;
        if (this.state.state === STATES.ERROR) return; // erst Fehler quittieren
        const next = (await this.all()).find((t) => t.status === TASK_STATUS.QUEUED);
        if (next) this._run(next);
      } finally {
        this._starting = false;
      }
    });
  }

  _run(task) {
    const mod = this.learning.moduleFor(task.type);
    const controller = new AbortController();
    const entry = { task, controller, promise: null };
    this.current = entry;
    entry.promise = (async () => {
      let t = task;
      try {
        if (!mod) throw new Error(`Lernfunktion für „${task.type}“ ist nicht mehr verfügbar.`);
        t = await this._save({ ...t, status: TASK_STATUS.RUNNING, startedAt: t.startedAt || this.now(), error: null });
        entry.task = t;
        const work = WORK_STATES.has(t.workState) ? t.workState : STATES.ANALYZING;
        await this.state.set(work, { taskId: t.id });
        await this.log.add(LOG_TYPES.TASK, `Aufgabe gestartet: ${t.title}`, { taskId: t.id });
        const api = {
          signal: controller.signal,
          memory: this.memory,
          log: this.log,
          checkpoint: async (data) => { t = await this._save({ ...t, checkpoint: data }); entry.task = t; },
          progress: async (p) => { t = await this._save({ ...t, progress: Math.max(0, Math.min(100, Number(p) || 0)) }); entry.task = t; },
          setState: (s) => this.state.set(s, { taskId: t.id })
        };
        const result = await mod.run(t, api);
        if (controller.signal.aborted) throw abortError(controller.signal.reason);
        t = await this._save({ ...t, status: TASK_STATUS.DONE, progress: 100, result: result ?? null, finishedAt: this.now() });
        await this.log.add(LOG_TYPES.TASK, `Aufgabe abgeschlossen: ${t.title}`, { taskId: t.id });
        await this._settle();
      } catch (err) {
        const reason = controller.signal.aborted ? controller.signal.reason : null;
        if (reason === 'pause') {
          t = await this._save({ ...t, status: TASK_STATUS.PAUSED });
          await this.log.add(LOG_TYPES.TASK, `Aufgabe pausiert: ${t.title}`, { taskId: t.id });
          await this.state.set(STATES.PAUSED, { taskId: t.id });
        } else if (reason === 'cancel') {
          t = await this._save({ ...t, status: TASK_STATUS.CANCELLED, finishedAt: this.now() });
          await this.log.add(LOG_TYPES.TASK, `Aufgabe abgebrochen: ${t.title}`, { taskId: t.id });
          await this._settle();
        } else {
          const message = err && err.message ? err.message : String(err);
          t = await this._save({ ...t, status: TASK_STATUS.FAILED, error: message, finishedAt: this.now() });
          await this.log.add(LOG_TYPES.ERROR, `Aufgabe fehlgeschlagen: ${t.title} – ${message}`, { taskId: t.id });
          await this.state.set(STATES.ERROR, { error: err });
        }
      } finally {
        this.current = null;
      }
      this._next();
    })();
  }
}

function abortError(reason) {
  const e = new Error(reason === 'pause' ? 'Pausiert' : 'Abgebrochen');
  e.name = 'AbortError';
  return e;
}
