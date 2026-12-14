// Yumeko › Web Worker (Phase 1). Führt Rechenaufgaben aus worker-jobs.js getrennt von der
// Oberfläche aus, damit diese später auch bei langen Berechnungen flüssig bleibt.
import { runJob } from './worker-jobs.js';

self.onmessage = async (e) => {
  const { id, job, payload } = e.data || {};
  try {
    const result = await runJob(job, payload);
    self.postMessage({ id, ok: true, result });
  } catch (err) {
    self.postMessage({ id, ok: false, error: err && err.message ? err.message : String(err) });
  }
};
