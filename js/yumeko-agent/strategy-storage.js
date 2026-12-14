// Yumeko › Strategy Storage (Phase 1): Speicher für zukünftige Strategieprofile.
//
// Startet LEER. Es werden keine Strategien erstellt oder vorgegeben – auch nicht die
// Standardstrategie der App. Ab Phase 7/8 speichert die Strategy Engine hier Yumekos selbst
// entwickelte Strategieversionen (jede Version ein eigener Eintrag; neue Lernprozesse
// überschreiben nie eine bestehende – insbesondere nicht die aktive – Version).
// Aktiviert werden darf nur ein gültiges, überprüftes Profil (VERIFIED). Solange es keines
// gibt, bleibt "Yumeko Profil aktivieren" im Lernzentrum deaktiviert.
//
// Die Profile liegen als Gedächtnis-Einträge der Kategorie 'strategy-profile' im Memory
// (Store "strategies") und haben damit Herkunft, Datum, Überprüfungsstatus und Versionsstand.
import { VERIFICATION } from './memory.js';

export const PROFILE_CATEGORY = 'strategy-profile';

/** Inhalt eines Strategieprofils (Feld `content` des Gedächtnis-Eintrags). */
export const PROFILE_SCHEMA = Object.freeze({
  name: 'Profilname',
  strategyVersion: 'Strategieversion (z. B. "1.0.0")',
  knowledgeIds: 'Verwendetes Wissen: IDs der Gedächtnis-Einträge',
  rules: 'Unterstützte Spielregeln (Objekt)',
  decks: 'Unterstützte Kartendecks (z. B. [1, 2, 6, 8])',
  decisions: 'Strategieentscheidungen (Objekt: Situation -> Entscheidung)',
  simulations: 'Simulationsergebnisse (Liste)',
  active: 'Aktivierungsstatus (true/false)',
  // ab Phase 7/8:
  rulesKey: 'Regelkombination (z. B. "6d-s17-32-das")',
  sourceIds: 'Verwendete Lernquellen (IDs der Study-Quellen)',
  experiences: 'Simulierte Spielerfahrungen (Trainingsrunden, Entscheidungen)',
  tests: 'Letzter unabhängiger Test (Erwartungswert, Unsicherheit, Vergleich)',
  weaknesses: 'Erkannte Schwachstellen',
  limitations: 'Bekannte Einschränkungen',
  verdict: 'Bewertung mit Gründen',
  disabled: 'Deaktiviert (ungültig/fehlerhaft)'
});
// Profil-ID, Erstellungsdatum, letzte Aktualisierung und Überprüfungsstatus kommen aus dem
// Gedächtnis-Eintrag (id, createdAt, updatedAt, verification).

export function validateProfileContent(c) {
  const errors = [];
  if (!c || typeof c !== 'object') return ['Kein Profilinhalt.'];
  if (!c.name || typeof c.name !== 'string') errors.push('Profilname fehlt.');
  if (!c.strategyVersion) errors.push('Strategieversion fehlt.');
  if (!Array.isArray(c.knowledgeIds) || !c.knowledgeIds.length) errors.push('Verwendetes Wissen fehlt.');
  if (!c.rules || typeof c.rules !== 'object') errors.push('Unterstützte Spielregeln fehlen.');
  if (!Array.isArray(c.decks) || !c.decks.length || !c.decks.every((d) => Number.isInteger(d) && d > 0)) errors.push('Unterstützte Kartendecks fehlen.');
  if (!c.decisions || typeof c.decisions !== 'object' || !Object.keys(c.decisions).length) errors.push('Strategieentscheidungen fehlen.');
  if (!Array.isArray(c.simulations)) errors.push('Simulationsergebnisse fehlen.');
  return errors;
}

/** Darf dieses Profil aktiviert werden? Gültig + überprüft + nicht deaktiviert (+ passende Regeln). */
export function isActivatable(record, rulesKey = null) {
  return !!record && record.category === PROFILE_CATEGORY && record.verification === VERIFICATION.VERIFIED
    && validateProfileContent(record.content).length === 0 && !record.content.disabled
    && (!rulesKey || !record.content.rulesKey || record.content.rulesKey === rulesKey);
}

export class StrategyStorage {
  constructor({ memory }) {
    this.memory = memory;
  }

  list() { return this.memory.list(PROFILE_CATEGORY).then((l) => l.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || String(b.id).localeCompare(String(a.id)))); }
  /** Versionen einer Regelkombination (neueste zuerst). */
  async line(rulesKey) { return (await this.list()).filter((p) => p.content && p.content.rulesKey === rulesKey); }
  count() { return this.memory.count(PROFILE_CATEGORY); }
  get(id) { return this.memory.get(PROFILE_CATEGORY, id); }

  /** Profil speichern (spätere Phasen). Inhalt muss vollständig sein, Herkunft ist Pflicht. */
  async save(content, origin, verification = VERIFICATION.NEW) {
    const errors = validateProfileContent(content);
    if (errors.length) throw new Error(`Strategieprofil ungültig: ${errors.join(' ')}`);
    return this.memory.add(PROFILE_CATEGORY, { content: { ...content, active: false }, origin, verification });
  }

  async activatable(rulesKey = null) { return (await this.list()).filter((p) => isActivatable(p, rulesKey)); }
  async hasActivatable(rulesKey = null) { return (await this.activatable(rulesKey)).length > 0; }
  async active() { return (await this.list()).find((p) => p.content && p.content.active) || null; }

  /** Ein überprüftes Profil aktivieren (alle anderen werden deaktiviert). */
  async activate(id, rulesKey = null) {
    const p = await this.get(id);
    if (!isActivatable(p, rulesKey)) throw new Error(rulesKey && p && p.content.rulesKey !== rulesKey ? 'Dieses Strategieprofil passt nicht zu den aktuellen Tischregeln des AI Table.' : 'Nur ein gültiges und überprüftes Strategieprofil kann aktiviert werden.');
    for (const other of await this.list()) {
      if (other.id !== id && other.content.active) await this.memory.update(PROFILE_CATEGORY, other.id, { content: { ...other.content, active: false } });
    }
    return this.memory.update(PROFILE_CATEGORY, id, { content: { ...p.content, active: true } });
  }

  async deactivate() {
    const a = await this.active();
    if (!a) return null;
    return this.memory.update(PROFILE_CATEGORY, a.id, { content: { ...a.content, active: false } });
  }
}
