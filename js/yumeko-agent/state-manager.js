// Yumeko › State Manager (Phase 1): aktueller Zustand des Agents.
//
// Der Zustand zeigt nur TATSÄCHLICHE Aktivitäten. Ein Arbeitszustand (Learning, Playing,
// Analyzing, Reviewing, Saving) darf nur gesetzt werden, solange eine echte Aufgabe läuft –
// der Task Manager setzt ihn beim Start einer Aufgabe und gibt ihn danach wieder frei.
// Nach einem Neustart der App läuft keine Aufgabe mehr: Arbeitszustände werden darum
// beim Wiederherstellen zu Idle (bzw. Paused, wenn eine pausierte Aufgabe existiert).

export const STATES = Object.freeze({
  IDLE: 'idle',
  LEARNING: 'learning',
  PLAYING: 'playing',
  ANALYZING: 'analyzing',
  REVIEWING: 'reviewing',
  SAVING: 'saving',
  PAUSED: 'paused',
  ERROR: 'error'
});

export const STATE_INFO = Object.freeze({
  idle: { label: 'Idle', text: 'Wartet auf eine Aufgabe', color: '#9AA3AE' },
  learning: { label: 'Learning', text: 'Lernt neues Wissen', color: '#A78BFA' },
  playing: { label: 'Playing', text: 'Spielt am AI Table', color: '#34D399' },
  analyzing: { label: 'Analyzing', text: 'Analysiert Informationen', color: '#60A5FA' },
  reviewing: { label: 'Reviewing', text: 'Überprüft Wissen', color: '#2DD4BF' },
  saving: { label: 'Saving', text: 'Speichert Wissen', color: '#F472B6' },
  paused: { label: 'Paused', text: 'Aktivität pausiert', color: '#FACC15' },
  error: { label: 'Error', text: 'Ein Fehler ist aufgetreten', color: '#F87171' }
});

export const WORK_STATES = new Set([STATES.LEARNING, STATES.PLAYING, STATES.ANALYZING, STATES.REVIEWING, STATES.SAVING]);
const ALL = new Set(Object.values(STATES));

// Erlaubte Wechsel. Idle ist der Ruhezustand; Error kann von überall erreicht werden.
const TRANSITIONS = {
  idle: [...WORK_STATES, STATES.ERROR],
  learning: [STATES.IDLE, STATES.SAVING, STATES.ANALYZING, STATES.PAUSED, STATES.ERROR],
  playing: [STATES.IDLE, STATES.SAVING, STATES.ANALYZING, STATES.PAUSED, STATES.ERROR],
  analyzing: [STATES.IDLE, STATES.SAVING, STATES.REVIEWING, STATES.PLAYING, STATES.PAUSED, STATES.ERROR],
  reviewing: [STATES.IDLE, STATES.SAVING, STATES.ANALYZING, STATES.PAUSED, STATES.ERROR],
  saving: [STATES.IDLE, ...WORK_STATES, STATES.PAUSED, STATES.ERROR],
  paused: [STATES.IDLE, ...WORK_STATES, STATES.ERROR],
  error: [STATES.IDLE]
};

export function canTransition(from, to) {
  return from === to || (TRANSITIONS[from] || []).includes(to);
}

/** Gültigen Startzustand aus einem gespeicherten Zustand ableiten. */
export function restoreState(saved, { hasPausedTask = false } = {}) {
  if (hasPausedTask) return STATES.PAUSED;
  const s = saved && ALL.has(saved.state) ? saved.state : STATES.IDLE;
  // Arbeitszustände und Fehler überleben keinen Neustart: Es läuft nichts mehr.
  if (WORK_STATES.has(s) || s === STATES.ERROR || s === STATES.PAUSED) return STATES.IDLE;
  return s;
}

export class StateManager {
  constructor({ backend, now = () => new Date().toISOString() } = {}) {
    this.backend = backend;
    this.now = now;
    this.state = STATES.IDLE;
    this.since = now();
    this.taskId = null;
    this.lastError = null;
    this.restoredFrom = null;
    this._listeners = new Set();
  }

  onChange(fn) { this._listeners.add(fn); return () => this._listeners.delete(fn); }

  async restore({ hasPausedTask = false } = {}) {
    const saved = this.backend ? await this.backend.get('meta', 'state') : null;
    this.restoredFrom = saved ? saved.state : null;
    this.state = restoreState(saved, { hasPausedTask });
    this.lastError = saved && saved.lastError ? saved.lastError : null;
    this.taskId = null;
    this.since = this.now();
    await this._persist();
    return this.state;
  }

  get info() { return STATE_INFO[this.state]; }

  /** Zustand wechseln. Arbeitszustände nur mit laufender Aufgabe (taskId). */
  async set(next, { taskId = null, error = null } = {}) {
    if (!ALL.has(next)) throw new Error(`Unbekannter Zustand: ${next}`);
    if (WORK_STATES.has(next) && !taskId) throw new Error(`Zustand „${STATE_INFO[next].label}“ nur mit einer laufenden Aufgabe möglich.`);
    if (!canTransition(this.state, next)) throw new Error(`Wechsel von ${STATE_INFO[this.state].label} zu ${STATE_INFO[next].label} ist nicht erlaubt.`);
    const prev = this.state;
    this.state = next;
    this.taskId = WORK_STATES.has(next) || next === STATES.PAUSED ? taskId : null;
    if (next === STATES.ERROR) this.lastError = { message: String(error && error.message ? error.message : error || 'Unbekannter Fehler'), at: this.now() };
    if (prev !== next) this.since = this.now();
    await this._persist();
    if (prev !== next) for (const fn of [...this._listeners]) { try { fn({ from: prev, to: next }); } catch (e) { console.error(e); } }
    return next;
  }

  snapshot() {
    return { state: this.state, label: STATE_INFO[this.state].label, text: STATE_INFO[this.state].text, since: this.since, taskId: this.taskId, lastError: this.lastError };
  }

  async _persist() {
    if (!this.backend) return;
    try {
      await this.backend.put('meta', { id: 'state', state: this.state, since: this.since, taskId: this.taskId, lastError: this.lastError });
    } catch (err) {
      console.warn('[yumeko] Zustand nicht gespeichert', err);
    }
  }
}
