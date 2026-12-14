// Yumeko › Brain › Sicherung und Wiederherstellung (Phase 9).
//
// Sicherung: das gesamte Gedächtnis (Wissen, Erfahrungen, Lernquellen, Strategieprofile,
// Verbindungen, Wissensverlauf, Lernstatistik und Lernstände) als eine JSON-Datei mit Prüfsumme.
// Wiederherstellung: nur ZUSAMMENFÜHREN, nie löschen. Ein vorhandener Eintrag wird nur ersetzt,
// wenn die Sicherung einen neueren Stand enthält (höhere Revision). Beschädigte Einträge werden
// übersprungen und gezählt. Eine Datei mit falscher Prüfsumme wird abgelehnt.
import { KNOWLEDGE_STORES, BRAIN_STORES, validateRecord, MEMORY_SCHEMA_VERSION } from '../memory.js';
import { AGENT_VERSION } from '../identity.js';
import { YUMEKO_DB_VERSION } from '../storage.js';

export const BACKUP_FORMAT = 'yumeko-brain-backup';
export const BACKUP_VERSION = 1;
const META_KEYS = ['karten', 'study', 'table', 'brain'];

/** Einfache, stabile Prüfsumme (FNV-1a über den JSON-Text). */
export function checksum(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export async function exportBrain(agent) {
  await agent.init();
  const be = agent.backend;
  const stores = {};
  for (const s of [...KNOWLEDGE_STORES, ...BRAIN_STORES]) {
    try { stores[s] = await be.all(s); } catch { stores[s] = []; }
  }
  const meta = [];
  for (const k of META_KEYS) { const m = await be.get('meta', k); if (m) meta.push(m); }
  stores.meta = meta;
  const body = JSON.stringify(stores);
  const counts = Object.fromEntries(Object.entries(stores).map(([k, v]) => [k, v.length]));
  return { format: BACKUP_FORMAT, version: BACKUP_VERSION, agentVersion: AGENT_VERSION, dbVersion: YUMEKO_DB_VERSION, schema: MEMORY_SCHEMA_VERSION, exportedAt: agent.now(), counts, checksum: checksum(body), stores };
}

/**
 * Sicherung einlesen (zusammenführen). Gibt eine Zusammenfassung zurück.
 * @returns {{ added, updated, kept, skipped, links, stats, meta }}
 */
export async function importBrain(agent, data) {
  await agent.init();
  if (agent.memory.readOnly) throw new Error('Yumekos Gedächtnis ist schreibgeschützt (neuere App-Version).');
  if (!data || data.format !== BACKUP_FORMAT || !data.stores) throw new Error('Keine Yumeko-Gedächtnissicherung.');
  if (data.version > BACKUP_VERSION || data.schema > MEMORY_SCHEMA_VERSION) throw new Error('Die Sicherung stammt von einer neueren App-Version.');
  if (data.checksum && checksum(JSON.stringify(data.stores)) !== data.checksum) throw new Error('Die Sicherungsdatei ist beschädigt (Prüfsumme stimmt nicht).');
  const be = agent.backend;
  const out = { added: 0, updated: 0, kept: 0, skipped: 0, links: 0, journal: 0, stats: 0, meta: 0 };
  for (const store of KNOWLEDGE_STORES) {
    const put = [];
    for (const r of data.stores[store] || []) {
      if (validateRecord(r).length) { out.skipped += 1; continue; }
      const old = await be.get(store, r.id);
      if (!old) { put.push(r); out.added += 1; } else if ((r.revision || 0) > (old.revision || 0)) { put.push(r); out.updated += 1; } else out.kept += 1;
    }
    if (put.length) await be.putMany(store, put);
  }
  for (const [store, key] of [['links', 'links'], ['journal', 'journal']]) {
    const put = [];
    for (const r of data.stores[store] || []) { if (r && r.id && !(await be.get(store, r.id))) put.push(r); }
    if (put.length) await be.putMany(store, put);
    out[key] = put.length;
  }
  // Lernstatistik: Summen lassen sich nicht doppelt zählen – der umfangreichere Stand gewinnt.
  for (const r of data.stores.stats || []) {
    if (!r || !r.id) continue;
    const old = await be.get('stats', r.id);
    if (!old || (r.rounds || 0) > (old.rounds || 0)) { await be.put('stats', r); out.stats += 1; }
  }
  for (const m of data.stores.meta || []) {
    if (!m || !META_KEYS.includes(m.id)) continue;
    if (!(await be.get('meta', m.id))) { await be.put('meta', m); out.meta += 1; }
  }
  await agent.log.add('knowledge', `Gedächtnissicherung eingelesen: ${out.added} neu, ${out.updated} aktualisiert, ${out.kept} unverändert, ${out.skipped} beschädigt übersprungen.`, out);
  agent.memory._changed({ type: 'import' });
  return out;
}
