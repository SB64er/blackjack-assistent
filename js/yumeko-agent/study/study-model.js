// Yumeko › Study Learning Engine › Datenmodell (Phase 3).
//
// Begriffe, Kategorien und Zustände des Study-Lernens an einer Stelle. Alles wird im
// bestehenden Gedächtnis (YumekoMemory, IndexedDB "bjassist-yumeko") gespeichert – es gibt
// keinen zweiten Wissensspeicher. Jede Study-Kategorie ist einer bestehenden
// Gedächtnis-Kategorie zugeordnet, damit das Brain sie ohne Umbau anzeigt.

export const STUDY_ENGINE_ID = 'study-learning-engine';
export const STUDY_ENGINE_NAME = 'Study Learning Engine';
export const STUDY_ENGINE_VERSION = '1.0.0';
export const ANALYZER_ID = 'regelbasiert-1.0';           // eingebaute lokale Textanalyse
export const STUDY_SCHEMA = 1;                            // Datenformat der Study-Einträge (für spätere Migrationen)

export const TASK_STUDY = 'study.lernen';
export const META_ID = 'study';
export const TEXT_PREFIX = 'study-text:';                // Quelltext im Bereich meta (nicht in der Bibliotheksliste)
export const MAX_TEXT_CHARS = 1_500_000;                  // grössere Texte werden gekürzt (Speicher iPad)

/** Wissenskategorien des Study-Bereichs -> Gedächtnis-Kategorie (Brain-Bereich). */
export const STUDY_CATEGORIES = Object.freeze([
  { id: 'karten', label: 'Kartenwissen', memory: 'learned' },
  { id: 'spielerhaende', label: 'Spielerhände', memory: 'learned' },
  { id: 'dealerhaende', label: 'Dealer-Hände', memory: 'learned' },
  { id: 'regeln', label: 'Blackjack-Regeln', memory: 'rule' },
  { id: 'mechanik', label: 'Spielmechanik', memory: 'rule' },
  { id: 'wahrscheinlichkeiten', label: 'Wahrscheinlichkeiten', memory: 'learned' },
  { id: 'strategien', label: 'Strategien', memory: 'strategy' },
  { id: 'mathematik', label: 'Mathematische Erkenntnisse', memory: 'learned' },
  { id: 'erfahrungen', label: 'Spielerfahrungen', memory: 'learned' },
  { id: 'fehler', label: 'Fehler und Korrekturen', memory: 'correction' },
  { id: 'risiko', label: 'Risikomanagement', memory: 'learned' },
  { id: 'allgemein', label: 'Allgemeines Blackjack-Wissen', memory: 'learned' }
]);
export const CATEGORY = Object.freeze(Object.fromEntries(STUDY_CATEGORIES.map((c) => [c.id, c])));
export const MEMORY_CATEGORIES = Object.freeze([...new Set(STUDY_CATEGORIES.map((c) => c.memory))]);

/** Art einer Aussage. */
export const KINDS = Object.freeze({
  rule: 'Regel',
  definition: 'Definition',
  explanation: 'Erklärung',
  strategy: 'Strategie',
  statement: 'Aussage',
  experience: 'Erfahrungsbericht'
});

/** Grundlage: mathematisch überprüfbar, Aussage aus Lernmaterial oder unbestätigte Behauptung. */
export const BASIS = Object.freeze({
  math: 'Mathematisch überprüfbar',
  material: 'Aussage aus Lernmaterial',
  claim: 'Unbestätigte Behauptung'
});

/** Überprüfungsstatus (Werte wie im Gedächtnis). */
export const STUDY_VERIFICATION = Object.freeze({
  new: 'New – neu aufgenommen',
  unverified: 'Unverified – noch nicht überprüft',
  verified: 'Verified – nachweislich überprüft',
  conflict: 'Conflict – widerspricht anderem Wissen',
  rejected: 'Rejected – als falsch eingestuft'
});
export const VERIFY_SHORT = Object.freeze({ new: 'Neu', unverified: 'Nicht überprüft', verified: 'Überprüft', conflict: 'Widerspruch', rejected: 'Abgelehnt', outdated: 'Veraltet' });

/** Lernmaterialtypen (entsprechen den Knöpfen der Study-Seite). */
export const SOURCE_TYPES = Object.freeze({
  yt: { label: 'YouTube', tag: 'YT' },
  vid: { label: 'Video', tag: 'VID' },
  doc: { label: 'Dokument', tag: 'DOC' },
  txt: { label: 'Text', tag: 'TXT' }
});

/** Bearbeitungszustände einer Lernquelle. */
export const SOURCE_STATUS = Object.freeze({
  open: 'Offen',
  queued: 'Warteschlange',
  running: 'In Bearbeitung',
  paused: 'Pausiert',
  done: 'Abgeschlossen',
  error: 'Fehler'
});

/** Der Lernkreislauf. Die Anzeige zeigt nur Schritte, die tatsächlich ausgeführt werden. */
export const STEPS = Object.freeze([
  { id: 'receive', label: 'Lernmaterial entgegennehmen' },
  { id: 'extract', label: 'Inhalte extrahieren' },
  { id: 'analyze', label: 'Inhalte analysieren' },
  { id: 'detect', label: 'Relevantes Wissen erkennen' },
  { id: 'categorize', label: 'Wissen kategorisieren' },
  { id: 'compare', label: 'Mit Brain-Wissen vergleichen' },
  { id: 'duplicates', label: 'Doppelte Informationen erkennen' },
  { id: 'conflicts', label: 'Widersprüche erkennen' },
  { id: 'store', label: 'Erkenntnisse speichern' },
  { id: 'verify', label: 'Wissen überprüfen' },
  { id: 'progress', label: 'Lernfortschritt aktualisieren' },
  { id: 'next', label: 'Nächstes Lernmaterial' }
]);
export const STEP_LABEL = Object.freeze(Object.fromEntries(STEPS.map((s) => [s.id, s.label])));

/** Fähigkeiten der Video-/Audioverarbeitung – ehrlich gekennzeichnet. */
export const VIDEO_CAPABILITIES = Object.freeze([
  { id: 'meta', label: 'Videoinformationen (Name, Dauer, Auflösung)', available: true },
  { id: 'text', label: 'Textanalyse von Transkript oder Untertiteln', available: true },
  { id: 'audio', label: 'Audioanalyse und Transkription (Spracherkennung)', available: false, reason: 'Auf dem iPad im Browser noch nicht zuverlässig lokal möglich.' },
  { id: 'visual', label: 'Visuelle Videoanalyse (Karten, Spielsituationen, Einblendungen)', available: false, reason: 'Noch nicht verfügbar – folgt in einer späteren Phase.' }
]);
