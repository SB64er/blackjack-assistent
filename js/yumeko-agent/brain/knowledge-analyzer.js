// Yumeko › Brain › Knowledge Analyzer (Phase 4): Zusammenhänge und Widersprüche erkennen.
//
// Reine Funktionen über die gespeicherten Gedächtnis-Einträge (keine Speicherzugriffe):
//   buildConnections(records) -> [{ from, to, type, reason }]
//   findConflicts(records)    -> [{ a, b, reason }]
// Verbunden wird nur, was sich aus den Einträgen selbst begründen lässt (gleiche Situation,
// gleiche Aussage, Korrektur von, abgeleitet von …). Nichts wird erfunden.

const UPS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'A'];

/** Tabellenzelle (AI Table, z. B. "H16:10") -> Zeile der Karten-Matrix (Phase 2). */
export function matrixRowOf(state) {
  const m = /^([HS])(\d+)$/.exec(state);
  if (!m) return null;
  const t = Number(m[2]);
  if (m[1] === 'H') {
    if (t >= 5 && t <= 8) return 'h5-8';
    if (t >= 9 && t <= 16) return `h${t}`;
    if (t >= 17) return 'h17';
    return null;
  }
  if (t <= 14) return 's13-14';
  if (t <= 16) return 's15-16';
  if (t === 17) return 's17';
  if (t === 18) return 's18';
  return 's19';
}

/** Study-Strategieaussage ("hard16", "soft18", "pair8", "pairA") -> Zeile der Tabelle (H16, S18, P8, PA). */
export function studyCellState(cell) {
  const m = /^(hard|soft|pair)(\w+)$/.exec(cell);
  if (!m) return null;
  if (m[1] === 'pair') return `P${m[2] === '11' || m[2] === '1' ? 'A' : m[2]}`;
  return `${m[1] === 'hard' ? 'H' : 'S'}${m[2]}`;
}

/** Zellen (z. B. "H16:10"), die eine Study-Strategieaussage betrifft. */
export function studyClaimCells(claim) {
  if (!claim || !/^strategy:/.test(claim.key || '') || !claim.value || !claim.value.action) return [];
  const hands = String(claim.key).slice('strategy:'.length).split('|').map(studyCellState).filter(Boolean);
  const ups = Array.isArray(claim.value.ups) && claim.value.ups.length ? claim.value.ups : UPS;
  return hands.flatMap((h) => ups.map((u) => `${h}:${u}`));
}

/** Passt eine Aktion zur Study-Aussage? (verneinte Aussage: "nicht teilen") */
export function claimAgrees(claim, action) {
  const v = claim.value;
  if (v.action === 'insurance' || v.action === 'surrender') return null; // am AI Table nicht vorhanden
  return v.negated ? action !== v.action : action === v.action;
}

export function buildConnections(records) {
  const byId = new Map(records.map((r) => [r.id, r]));
  const out = [];
  const add = (from, to, type, reason) => { if (from && to && from !== to && byId.has(from) && byId.has(to)) out.push({ from, to, type, reason }); };
  const situations = records.filter((r) => r.category === 'situation' && r.content && r.content.kind === 'action-value');
  const sitByCell = new Map();
  for (const s of situations) { const k = s.content.cell; if (!sitByCell.has(k)) sitByCell.set(k, []); sitByCell.get(k).push(s); }

  for (const r of records) {
    const c = r.content || {};
    // Study -> Kartenwissen (die Study Engine hat die passenden Karten-Einträge selbst ermittelt)
    if (c.study) {
      for (const k of c.cardLinks || []) add(r.id, k, 'supports', 'Durch Yumekos Kartenwissen nachgerechnet');
      const key = c.claim && c.claim.key;
      if (key && /^prob\.dealerBust:/.test(key)) {
        const up = key.split(':')[1];
        for (const d of [6, 8, 1, 2]) add(r.id, `kl-dd:${up}:${d}:s17`, 'related', `Dealer-Verteilung bei offener ${up} (${d} Decks, S17)`);
      }
      if (key === 'card.value:A') add(r.id, 'kl-rank:A', 'related', 'Kartenwert des Asses');
      if (key && /^strategy:/.test(key)) {
        for (const cell of studyClaimCells(c.claim)) {
          for (const s of sitByCell.get(cell) || []) add(r.id, s.id, 'related', `Gleiche Spielsituation am AI Table (${s.content.rulesLabel || s.content.rulesKey})`);
        }
      }
      if (c.correctionOf) add(r.id, c.correctionOf, 'corrects', 'Korrektur einer widerlegten Aussage');
    }
    // AI Table -> Kartenwissen (gleiche Situation, Dealer-Verteilung für den Mathe-Abgleich)
    if (r.category === 'situation' && c.kind === 'action-value') {
      const [state, up] = String(c.cell).split(':');
      const row = matrixRowOf(state);
      if (row) add(r.id, `kl-sit:${row}:${up}`, 'related', 'Gleiche Spielsituation im Kartenwissen');
      if (c.math && c.math.source) add(r.id, c.math.source, c.math.consistent ? 'supports' : 'contradicts', c.math.consistent ? 'Simulierter Stehen-Wert stimmt mit der Dealer-Verteilung überein' : 'Simulierter Stehen-Wert weicht von der Dealer-Verteilung ab');
    }
    // Korrekturen -> korrigierter Eintrag
    if (r.category === 'correction') {
      if (c.unit && c.kind === 'error') add(r.id, `kl-${c.unit}`, 'corrects', 'Fehler im Kartenlernen');
      if (c.recordId) add(r.id, c.recordId, 'corrects', c.title || 'Korrektur');
    }
    // Strategieprofile: Versionen
    if (r.category === 'strategy-profile') {
      if (c.basedOn) add(r.id, c.basedOn, 'derived', 'Neuere Strategieversion');
      if (c.restoredFrom) add(r.id, c.restoredFrom, 'derived', 'Wiederhergestellt aus früherer Version');
    }
    // Erfahrungsblöcke/Sitzungen -> verwendetes Profil
    if (r.category === 'experience' && c.kind === 'session' && c.profileId) add(r.id, c.profileId, 'uses', 'Gespielt mit diesem Strategieprofil');
  }
  // Duplikate entfernen
  const seen = new Set();
  return out.filter((l) => { const k = `${l.from}>${l.type}>${l.to}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

export function findConflicts(records) {
  const byId = new Map(records.map((r) => [r.id, r]));
  const out = [];
  const seen = new Set();
  const add = (a, b, reason) => {
    if (!byId.has(a) || !byId.has(b) || a === b) return;
    const k = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ a, b, reason });
  };
  const verifiedSit = new Map();
  for (const r of records) {
    const c = r.content || {};
    if (r.category === 'situation' && c.kind === 'action-value' && r.verification === 'verified' && c.belief) {
      if (!verifiedSit.has(c.cell)) verifiedSit.set(c.cell, []);
      verifiedSit.get(c.cell).push(r);
    }
  }
  for (const r of records) {
    const c = r.content || {};
    if (c.study && Array.isArray(c.conflicts)) for (const x of c.conflicts) add(r.id, x, 'Widersprüchliche Aussagen im Lernmaterial');
    if (c.study && c.claim && /^strategy:/.test(c.claim.key || '')) {
      for (const cell of studyClaimCells(c.claim)) {
        for (const s of verifiedSit.get(cell) || []) {
          const ok = claimAgrees(c.claim, s.content.belief.a);
          if (ok === false) add(r.id, s.id, `Lernmaterial: „${c.claim.label || c.text}“ – überprüfte Simulation (${s.content.rulesLabel}): ${s.content.beliefLabel || s.content.belief.a}`);
        }
      }
    }
    if (r.category === 'situation' && c.kind === 'action-value' && c.math && c.math.consistent === false && c.math.source) add(r.id, c.math.source, 'Simulierter Stehen-Wert weicht von Yumekos Kartenwissen ab');
  }
  return out;
}
