// Yumeko-Lernzentrum (0.10.0): Grundgerüst nach dem iPad-Design (quer 1180×820).
// Ab 0.11.0 öffnen die vier Kacheln eigene Unterseiten.
// Ab 0.12.0 (Yumeko Phase 1): Status, Statistik und Profil lesen die echten Daten des gemeinsamen
// Agent Core (ctx.yumeko). "Yumeko Profil aktivieren" bleibt deaktiviert, bis Yumeko ein gültiges,
// überprüftes Strategieprofil besitzt. Ein bereits früher (0.10/0.11) aktiviertes Yumeko-Profil
// kann weiterhin ausgeschaltet werden.
// Ab 0.15.0 (Phase 8): Profilverwaltung im Dialog "Yumeko Profil" – Strategieversionen erstellen,
// einsehen, unabhängig prüfen, vergleichen, wiederherstellen, deaktivieren und aktivieren.
import { View } from './view-base.js';
import { ICONS, esc } from '../core/dom.js';
import { DASH } from './lz-common.js';
import { compactNumberHtml } from '../core/number-format.js';
import { AREAS, PROFILE_PANEL, yumekoStats, percentText, toggleYumekoProfile } from '../lernzentrum/lernzentrum.js';
import { SUBPAGES, kartenProgress, formatLearnTime } from '../lernzentrum/bereiche.js';
import { emptySnapshot } from '../yumeko-agent/agent-core.js';

const AREA_ICONS = {
  karten: '<svg aria-hidden="true" width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="3" width="12" height="16" rx="2"/><path d="M16 21H6a2 2 0 0 1-2-2V7"/></svg>',
  table: '<svg aria-hidden="true" width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="10" rx="9" ry="5"/><path d="M3 10v3c0 2.8 4 5 9 5s9-2.2 9-5v-3"/></svg>',
  study: '<svg aria-hidden="true" width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2 4h6a4 4 0 0 1 4 4v12a3 3 0 0 0-3-3H2z"/><path d="M22 4h-6a4 4 0 0 0-4 4v12a3 3 0 0 1 3-3h7z"/></svg>',
  brain: '<svg aria-hidden="true" width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="4.5" r="2"/><circle cx="4.5" cy="12" r="2"/><circle cx="19.5" cy="12" r="2"/><circle cx="12" cy="19.5" r="2"/><path d="M10.6 5.9 5.9 10.6M13.4 5.9l4.7 4.7M5.9 13.4l4.7 4.7M18.1 13.4l-4.7 4.7"/></svg>'
};
const POWER = '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.8 0"/></svg>';
const CHECK = '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';

export class LernzentrumView extends View {
  mount() {
    this.el.className = 'screen screen-lz';
    this.panel = null;
    this.notice = null;
    this.pnote = null;       // Hinweis in der Profilverwaltung
    this.profiles = [];      // Strategieversionen (aus Yumekos Gedächtnis)
    this.openProfile = null;
    this.compare = null;
    this.el.addEventListener('click', (e) => this._onClick(e));
    this._onKey = (e) => { if (e.key === 'Escape' && this.panel) { this.panel = null; this.render(); } };
    document.addEventListener('keydown', this._onKey);
    const r = () => this.render();
    this.listen(this.ctx.profiles, 'change', r);
    if (this.ctx.archive) this.listen(this.ctx.archive, 'change', r);
    if (this.ctx.yumeko) this.listen(this.ctx.yumeko, 'change', () => { if (this.panel === 'profil') this._loadProfiles(); else r(); });
    this.render();
  }

  destroy() {
    super.destroy();
    document.removeEventListener('keydown', this._onKey);
  }

  async _loadProfiles() {
    const y = this.ctx.yumeko;
    if (!y || !y.strategies || !y.ready) { this.render(); return; }
    try { this.profiles = await y.strategies.list(); } catch { this.profiles = []; }
    try { this.ready = y.strategyEngine && y.aiTable && y.aiTable.loaded ? await y.strategyEngine.readiness(y.aiTable.rulesKey) : null; } catch { this.ready = null; }
    this.render();
  }

  async _profileAction(a, id) {
    const y = this.ctx.yumeko;
    const se = y && y.strategyEngine;
    if (!se) return;
    try {
      this.pnote = null;
      if (a === 'p-open') { this.openProfile = this.openProfile === id ? null : id; this.compare = null; }
      else if (a === 'develop') {
        const r = await se.develop(y.aiTable.rulesKey);
        this.pnote = r.started ? 'Yumeko entwickelt eine neue Strategieversion und testet sie unabhängig (läuft im Hintergrund der App).' : r.reason;
      } else if (a === 'p-review') { this.pnote = (await se.review(id)) ? 'Unabhängige Überprüfung gestartet.' : 'Es läuft bereits eine Strategieaufgabe.'; }
      else if (a === 'p-compare') {
        const list = this.profiles;
        const i = list.findIndex((p) => p.id === id);
        const other = list.slice(i + 1).find((p) => p.content.rulesKey === list[i].content.rulesKey);
        this.compare = other ? await se.compareVersions(id, other.id) : null;
        if (!other) this.pnote = 'Keine ältere Version mit denselben Regeln zum Vergleichen.';
        this.openProfile = id;
      } else if (a === 'p-restore') { const p = await se.restore(id); this.pnote = `Wiederhergestellt als ${p.content.name}.`; this.openProfile = p.id; }
      else if (a === 'p-disable') { await se.disable(id, 'Vom Benutzer als ungültig/fehlerhaft deaktiviert'); this.pnote = 'Profil deaktiviert. Es bleibt zur Nachvollziehbarkeit gespeichert.'; }
      else if (a === 'p-activate') {
        await y.strategies.activate(id, y.aiTable.rulesKey);
        this.pnote = 'Profil aktiviert – Yumeko verwendet es in Free Play und Strategy Test am AI Table (kein Echtgeld).';
        await y.refresh();
      } else if (a === 'p-deactivate') { await y.strategies.deactivate(); this.pnote = 'Profil ausgeschaltet.'; await y.refresh(); }
    } catch (err) {
      this.pnote = err && err.message ? err.message : String(err);
    }
    await this._loadProfiles();
  }

  async _onClick(e) {
    const btn = e.target.closest('[data-lz]');
    if (!btn) {
      if (this.panel && e.target.classList.contains('lz-backdrop')) { this.panel = null; this.render(); }
      return;
    }
    const a = btn.dataset.lz;
    if (btn.disabled) return;
    if (/^(p-|develop)/.test(a)) { this._profileAction(a, btn.dataset.id); return; }
    if (a === 'open') { this.panel = btn.dataset.id; if (this.panel === 'profil') this._loadProfiles(); }
    else if (a === 'close') { this.panel = null; this.openProfile = null; this.compare = null; this.pnote = null; }
    else if (a === 'toggle') {
      if (!canToggle(this.ctx)) return;
      try {
        await toggleYumekoProfile(this.ctx);
        this.notice = null;
      } catch (err) {
        this.notice = err.message || 'Das Yumeko-Profil konnte nicht umgeschaltet werden.';
      }
    }
    this.render();
    if (a === 'open') { const c = this.el.querySelector('.lz-dialog [data-lz="close"]'); if (c) c.focus(); }
  }

  render() {
    const { profiles, archive, yumeko } = this.ctx;
    const snap = yumekoSnapshot(yumeko);
    const active = profiles.yumekoActive || snap.profileActive;
    const s = combineStats(yumekoStats(archive ? archive.rounds : []), snap.results);
    // Yumekos eigene Strategie (Strategieprofil aus ihrem Gedächtnis). Phase 1: keine.
    const strategy = snap.activeStrategy || 'keine';
    const fallback = profiles.yumekoActive && !snap.profileActive ? 'Standardstrategie (Ersatz)' : null;
    const toggleOk = canToggle(this.ctx);
    const stateTxt = snap.state.label;
    const stats = [
      { label: 'HAND', value: s.hands, sub: 'gespielt', color: '#C5CBD3' },
      { label: 'WINS', value: s.win, sub: percentText(s.win, s.hands), color: '#34D399' },
      { label: 'LOSE', value: s.loss, sub: percentText(s.loss, s.hands), color: '#F87171' },
      { label: 'BUST', value: s.bust, sub: percentText(s.bust, s.hands), color: '#FB923C' },
      { label: 'GLEICHSTAND', value: s.push, sub: percentText(s.push, s.hands), color: '#60A5FA' }
    ];
    const panel = this.panel === 'profil' ? PROFILE_PANEL : null;

    this.el.innerHTML = `
      <div class="lz">
        <header class="lz-head">
          <div class="lz-head-left">
            <button type="button" class="lz-back" data-nav="haupt" aria-label="Zurück zum Blackjack-Assistenten">${ICONS.back}</button>
            <div class="lz-head-text">
              <h1 class="lz-title">Lernzentrum</h1>
              <span class="lz-subtitle">Yumeko AI · Training und Wissen</span>
            </div>
          </div>
          <div class="lz-head-right">
            <span class="lz-status" data-slot="lz-status" title="${esc(snap.state.text)}"><span class="lz-dot ${active ? 'is-on' : ''}"></span><span data-slot="lz-agent-state">${esc(stateTxt)}</span> · ${active ? 'Profil aktiv' : 'Profil inaktiv'}</span>
            <div class="lz-avatar" role="img" aria-label="Yumeko">Y</div>
          </div>
        </header>

        <section class="lz-stats" aria-label="Statistik">
          ${stats.map((x) => `
            <div class="lz-stat">
              <span class="lz-stat-label"><span class="lz-stat-dot" style="background:${x.color}"></span>${esc(x.label)}</span>
              <span class="lz-stat-line">${compactNumberHtml(x.value, { key: `lz-${x.label}`, className: 'lz-stat-value', label: x.label })}<span class="lz-stat-sub">${esc(x.sub)}</span></span>
            </div>`).join('')}
        </section>

        <button type="button" class="lz-profile" data-lz="open" data-id="profil" aria-label="Yumeko Profil anzeigen">
          <span class="lz-profile-avatar">Y</span>
          <span class="lz-profile-text">
            <span class="lz-profile-name">Yumeko Profil</span>
            <span class="lz-profile-strategy">Strategie: <b>${esc(strategy)}</b>${fallback ? ` · ${esc(fallback)}` : ''}</span>
          </span>
          ${ICONS.chevron}
        </button>

        <section class="lz-tiles" aria-label="Bereiche">
          ${AREAS.map((t) => `
            <button type="button" class="lz-tile" data-nav="${SUBPAGES[t.id]}" data-id="${t.id}" aria-label="${esc(t.title)} öffnen">
              <span class="lz-tile-icon" style="background:${t.tint};color:${t.color}">${AREA_ICONS[t.id]}</span>
              <span class="lz-tile-title">${esc(t.title)}</span>
            </button>`).join('')}
        </section>

        ${this.notice ? `<p class="notice notice--warn" role="alert">${ICONS.warning}<span>${esc(this.notice)}</span></p>` : ''}
        <button type="button" class="lz-activate ${active ? 'is-active' : ''}" data-lz="toggle" aria-pressed="${active}" ${toggleOk ? '' : `disabled title="${esc(ACTIVATE_HINT)}"`}>
          ${active ? CHECK : POWER}<span>${active ? 'Yumeko Profil aktiv' : 'Yumeko Profil aktivieren'}</span>
        </button>
      </div>
      ${panel ? `
        <div class="lz-backdrop">
          <div class="lz-dialog" role="dialog" aria-modal="true" aria-label="${esc(panel.title)}">
            <span class="lz-dialog-head"><span class="lz-dialog-dot" style="background:${panel.color}"></span><span class="lz-dialog-title">${esc(panel.title)}</span></span>
            <p class="lz-dialog-text">${esc(panel.text)}</p>
            <ul class="lz-dialog-points">
              ${panel.points.map((pt) => `<li><span style="background:${panel.color}"></span>${esc(pt)}</li>`).join('')}
            </ul>
            ${panel.id === 'profil' ? `
              <dl class="lz-facts">
                ${profileFacts(snap, active, fallback, yumeko).map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}
              </dl>` : ''}
            ${panel.id === 'profil' ? this._profilesHtml(snap) : ''}
            ${snap.error ? `<div class="lz-placeholder">${esc(`Yumeko konnte nicht gestartet werden: ${snap.error}`)}</div>` : ''}
            <button type="button" class="lz-close" data-lz="close">Schliessen</button>
          </div>
        </div>` : ''}`;
  }
}

const VSTATE = { new: ['New', ''], unverified: ['Unverified', ''], verified: ['Verified', 'is-verified'], conflict: ['Conflict', 'is-conflict'], rejected: ['Rejected', 'is-rejected'], outdated: ['Veraltet', ''] };
const num = (x, d = 4) => (x == null ? '—' : `${x >= 0 ? '+' : ''}${x.toFixed(d).replace('.', ',')}`);
const pc = (x) => (x == null ? '—' : `${(Math.round(x * 1000) / 10).toFixed(1).replace('.', ',')} %`);

LernzentrumView.prototype._profilesHtml = function profilesHtml(snap) {
  const y = this.ctx.yumeko;
  if (!y || !y.ready) return '';
  const rk = snap.tableRulesKey;
  const list = this.profiles || [];
  const r = this.ready;
  const se = y.strategyEngine;
  const busy = se && se.live && se.live.running;
  const items = list.map((p) => {
    const c = p.content;
    const [vl, vc] = VSTATE[p.verification] || ['—', ''];
    const t = c.tests;
    const open = this.openProfile === p.id;
    const compatible = c.rulesKey === rk;
    const canAct = p.verification === 'verified' && !c.disabled && compatible && !c.active;
    const older = list.indexOf(p) > 0;
    return `
      <div class="lz-prof ${c.active ? 'is-active' : ''}" data-slot="profile" data-id="${esc(p.id)}">
        <div class="lz-prof-head"><span class="lz-prof-name">${esc(c.name)}${c.active ? ' · aktiv' : ''}${c.disabled ? ' · deaktiviert' : ''}</span><span class="lz-prof-badge ${vc}">${esc(vl)}</span></div>
        <span class="lz-prof-meta">${t ? `Unabhängiger Test: ${t.rounds.toLocaleString('de-CH')} Runden · Erwartungswert ${num(t.ev)} je Runde (95 %: ${num(t.ci[0])} bis ${num(t.ci[1])}) · Gewinnrate ${pc(t.winRate)} · überprüfte Entscheidungen ${pc(c.verifiedShare)}` : 'Noch nicht getestet.'}</span>
        <div class="lz-prof-btns">
          <button type="button" data-lz="p-open" data-id="${esc(p.id)}">${open ? 'Weniger' : 'Details'}</button>
          ${c.active ? `<button type="button" data-lz="p-deactivate" data-id="${esc(p.id)}">Ausschalten</button>` : `<button type="button" data-lz="p-activate" data-id="${esc(p.id)}" ${canAct ? '' : `disabled title="${esc(!compatible ? 'Passt nicht zu den aktuellen Tischregeln' : 'Nur überprüfte, gültige Profile')}"`}>Aktivieren</button>`}
          <button type="button" data-lz="p-review" data-id="${esc(p.id)}" ${busy || c.disabled ? 'disabled' : ''}>Überprüfen</button>
          <button type="button" data-lz="p-compare" data-id="${esc(p.id)}">Vergleichen</button>
          ${older ? `<button type="button" data-lz="p-restore" data-id="${esc(p.id)}">Wiederherstellen</button>` : ''}
          ${c.disabled ? '' : `<button type="button" data-lz="p-disable" data-id="${esc(p.id)}">Deaktivieren</button>`}
        </div>
        ${open ? profileDetail(p, this.compare && this.compare.a.id === p.id ? this.compare : null) : ''}
      </div>`;
  }).join('');
  return `
    <span class="lz-section-title">STRATEGIEPROFILE</span>
    <div class="lz-dev">
      <button type="button" data-lz="develop" ${busy || !y.strategyEngine ? 'disabled' : ''}>${busy ? 'Strategie wird entwickelt …' : 'Neue Strategieversion entwickeln'}</button>
      ${r ? `<span class="lz-note">${r.ok ? `Alle ${r.coverage.total} Situationen erkundet (${esc(y.aiTable ? y.aiTable.rules.label : '')}).` : `${r.coverage.done} von ${r.coverage.total} Situationen erkundet – erst danach entsteht eine Strategie.`}</span>` : ''}
    </div>
    ${this.pnote ? `<p class="lz-note" role="status">${esc(this.pnote)}</p>` : ''}
    ${se && se.lastNote && !this.pnote ? `<p class="lz-note">${esc(se.lastNote)}</p>` : ''}
    ${items ? `<div class="lz-profiles">${items}</div>` : '<p class="lz-note">Noch keine Strategieversion. Yumeko entwickelt Strategien ausschliesslich aus ihren eigenen, überprüften Erfahrungen am AI Table – es gibt keine vorgegebene Strategie.</p>'}`;
};

function profileDetail(p, cmp) {
  const c = p.content;
  const v = c.verdict;
  const changes = (c.changes || []).length;
  const sims = (c.simulations || []).slice(-4).reverse();
  return `
    <div class="lz-prof-detail">
      <span><b>Profil-ID:</b> ${esc(p.id)} · <b>Version:</b> ${esc(c.strategyVersion)}</span>
      <span><b>Erstellt:</b> ${esc(new Date(p.createdAt).toLocaleString('de-CH'))} · <b>Aktualisiert:</b> ${esc(new Date(p.updatedAt).toLocaleString('de-CH'))}</span>
      <span><b>Regeln:</b> ${esc(c.rules ? c.rules.label : c.rulesKey)} · <b>Decks:</b> ${esc((c.decks || []).join(', '))}</span>
      <span><b>Verwendetes Wissen:</b> ${(c.knowledgeIds || []).length} Situationen aus dem Brain · <b>Lernquellen:</b> ${(c.sourceIds || []).length}</span>
      <span><b>Erfahrung:</b> ${c.experiences ? `${c.experiences.trainingRounds.toLocaleString('de-CH')} Trainingsrunden, ${c.experiences.decisions.toLocaleString('de-CH')} Entscheidungen` : '—'}${changes ? ` · ${changes} Änderungen zur Vorversion` : ''}</span>
      ${v ? `<span><b>Bewertung:</b> ${esc(v.reasons && v.reasons.length ? v.reasons.join(' ') : 'Alle Kriterien erfüllt (Abdeckung, überprüfte Entscheidungen, Unsicherheit, kein Rückschritt).')}</span>` : ''}
      ${c.tests && c.tests.compare ? `<span><b>Vergleich mit ${esc(c.tests.compare.againstName)}:</b> Δ ${num(c.tests.compare.diff)} je Runde (z=${c.tests.compare.z.toFixed(1).replace('.', ',')}, gleiche Karten)</span>` : ''}
      ${sims.length ? `<span><b>Simulationen:</b></span><ul>${sims.map((s) => `<li>${s.kind === 'table-test' ? `AI Table Strategy Test: ${s.rounds} Runden, Sim-Geld ${s.capital} → ${Math.round(s.credit)}` : `Unabhängiger Test ${s.rounds.toLocaleString('de-CH')} Runden: ${num(s.ev)} ± ${(1.96 * s.se).toFixed(4).replace('.', ',')}`} (${esc(new Date(s.at).toLocaleDateString('de-CH'))})</li>`).join('')}</ul>` : ''}
      ${(c.weaknesses || []).length ? `<span><b>Schwachstellen:</b></span><ul>${c.weaknesses.slice(0, 5).map((w) => `<li>${esc(w.label)} – ${esc(w.why)} (${pc(w.share)} der Entscheidungen)</li>`).join('')}</ul>` : ''}
      <span><b>Bekannte Einschränkungen:</b></span><ul>${(c.limitations || []).map((l) => `<li>${esc(l)}</li>`).join('')}</ul>
      ${c.disabled ? `<span><b>Deaktiviert:</b> ${esc(c.disabledReason || '')}</span>` : ''}
      ${cmp ? `<span><b>Vergleich ${esc(cmp.a.name)} ↔ ${esc(cmp.b.name)}:</b> ${cmp.changes.length} unterschiedliche Situationen${cmp.evDiff ? ` · ${esc(cmp.evDiff.verdict)} (Δ ${num(cmp.evDiff.diff)})` : ''}</span>${cmp.changes.length ? `<ul>${cmp.changes.slice(0, 8).map((d) => `<li>${esc(d.label)}: ${esc(d.a)} ↔ ${esc(d.b)}</li>`).join('')}</ul>` : ''}` : ''}
    </div>`;
}

export const ACTIVATE_HINT = 'Erst möglich, wenn Yumeko ein gültiges und überprüftes Strategieprofil für die aktuellen Tischregeln des AI Table besitzt.';

function yumekoSnapshot(yumeko) {
  return yumeko ? yumeko.snapshot : emptySnapshot();
}

/** Darf der Knopf umschalten? Ausschalten immer; Einschalten nur mit überprüftem Strategieprofil. */
export function canToggle(ctx) {
  const { profiles, yumeko } = ctx;
  if (profiles.yumekoActive) return !profiles.readOnly;
  if (!yumeko || yumeko.snapshot.readOnly) return false;
  if (yumeko.snapshot.profileActive) return true;
  return !!yumeko.snapshot.canActivate;
}

/** Archiv-Hände mit Yumeko-Profil + Yumekos eigene Spielerfahrungen (AI Table, später). */
export function combineStats(a, b) {
  const out = {};
  for (const k of ['hands', 'win', 'loss', 'bust', 'push']) out[k] = (a[k] || 0) + ((b && b[k]) || 0);
  return out;
}

function profileFacts(snap, active, fallback, yumeko) {
  const c = snap.counts;
  const k = kartenProgress(yumeko).stats;
  const L = yumeko && yumeko.aiTable && yumeko.aiTable.learnStatus;
  const tableFacts = L ? [
    ['AI Table Trainingsrunden', L.rounds.toLocaleString('de-CH')],
    ['Erkundete Situationen', `${L.coverage.done} / ${L.coverage.total}`],
    ['Unabhängig überprüfte Situationen', L.verified],
    ['Erkannte Entscheidungsfehler', L.errors]
  ] : [];
  return [
    ['Status', snap.state.label],
    ['Agent-Version', snap.identity.version],
    ['Erlernte Karten', c.cards],
    ['Erlernte Spielsituationen', c.situations],
    ['Verarbeitete Lernquellen', c.sourcesProcessed],
    ['Gespeicherte Erkenntnisse', c.insights],
    ['Gelernte Spielerhände', k ? `${k.playerHands} / ${k.playerHandsTotal}` : 0],
    ['Gelernte Dealer-Hände', k ? `${k.dealerHands} / ${k.dealerHandsTotal}` : 0],
    ['Überprüfte Erkenntnisse', k ? k.verified : 0],
    ['Erkannte Fehler', k ? k.errors : 0],
    ['Lernzeit', k ? formatLearnTime(k.learnMs) : DASH],
    ['Gespeichertes Wissen', c.knowledge],
    ['Lernfortschritt', `${snap.progress} %`],
    ...tableFacts,
    ['Strategieprofile', c.strategyProfiles],
    ['Aktive Strategie', snap.activeStrategy || 'keine'],
    ['Profil aktiviert', active ? (fallback ? `ja (${fallback})` : 'ja') : 'nein'],
    ['Gestartet am', snap.identity.createdAt ? new Date(snap.identity.createdAt).toLocaleDateString('de-CH') : DASH]
  ];
}
