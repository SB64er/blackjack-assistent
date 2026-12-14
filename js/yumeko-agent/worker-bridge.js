// Yumeko › Worker-Bridge (Phase 1): Vorbereitung für rechenintensive Aufgaben.
// Der Worker wird erst beim ersten Bedarf gestartet (spart Speicher und Akku). Unterstützt
// der Browser keine Modul-Worker oder schlägt der Start fehl, laufen die Aufgaben im
// Hauptthread weiter (gleiches Ergebnis, nur ohne Entlastung der Oberfläche).
import { runJob } from './worker-jobs.js';

export class WorkerBridge {
  constructor({ WorkerClass = globalThis.Worker, url = new URL('./worker.js', import.meta.url), timeoutMs = 60000 } = {}) {
    this.WorkerClass = WorkerClass;
    this.url = url;
    this.timeoutMs = timeoutMs;
    this.worker = null;
    this.mode = WorkerClass ? 'worker' : 'main';
    this.pending = new Map();
    this.seq = 0;
  }

  _ensure() {
    if (this.worker || this.mode !== 'worker') return this.worker;
    try {
      this.worker = new this.WorkerClass(this.url, { type: 'module' });
      this.worker.onmessage = (e) => {
        const { id, ok, result, error } = e.data || {};
        const p = this.pending.get(id);
        if (!p) return;
        this.pending.delete(id);
        clearTimeout(p.timer);
        if (ok) p.resolve(result); else p.reject(new Error(error));
      };
      this.worker.onerror = (e) => {
        // Worker nicht nutzbar: offene Aufgaben im Hauptthread erledigen, danach immer dort.
        if (e && e.preventDefault) e.preventDefault();
        this._fallback();
      };
    } catch (err) {
      console.warn('[yumeko] Web Worker nicht verfügbar – Rechnen im Hauptthread', err);
      this.mode = 'main';
      this.worker = null;
    }
    return this.worker;
  }

  _fallback() {
    this.mode = 'main';
    if (this.worker) { try { this.worker.terminate(); } catch { /* egal */ } }
    this.worker = null;
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const p of waiting) { clearTimeout(p.timer); runJob(p.job, p.payload).then(p.resolve, p.reject); }
  }

  /** Rechenaufgabe ausführen (im Worker, sonst im Hauptthread). */
  run(job, payload) {
    if (!this._ensure()) return runJob(job, payload);
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Rechenaufgabe ${job} dauert zu lange.`));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer, job, payload });
      this.worker.postMessage({ id, job, payload });
    });
  }

  terminate() {
    if (this.worker) this.worker.terminate();
    this.worker = null;
  }
}
