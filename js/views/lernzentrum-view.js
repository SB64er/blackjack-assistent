// Yumeko-Lernzentrum (0.10.0): Grundgerüst nach dem iPad-Design (quer 1180×820).
// Ab 0.11.0 öffnen die vier Kacheln eigene Unterseiten.
// Ab 0.12.0 (Yumeko Phase 1): Status, Statistik und Profil lesen die echten Daten des gemeinsamen
// Agent Core (ctx.yumeko). "Yumeko Profil aktivieren" bleibt deaktiviert, bis Yumeko ein gültiges,
// überprüftes Strategieprofil besitzt. Ein bereits früher (0.10/0.11) aktiviertes Yumeko-Profil
// kann weiterhin ausgeschaltet werden.
import { View } from './view-base.js';
import { ICONS, esc } from '../core/dom.js';
import { DASH } from './lz-common.js';
import { AREAS, PROFILE_PANEL, yumekoStats, percentText, toggleYumeko } from '../lernzentrum/lernzentrum.js';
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
    this.el.addEventListener('click', (e) => this._onClick(e));
    this._onKey = (e) => { if (e.key === 'Escape' && this.panel) { this.panel = null; this.render(); } };
    document.addEventListener('keydown', this._onKey);
    const r = () => this.render();
    this.listen(this.ctx.profiles, 'change', r);
    if (this.ctx.archive) this.listen(this.ctx.archive, 'change', r);
    if (this.ctx.yumeko) this.listen(this.ctx.yumeko, 'change', r);
    this.render();
  }

  destroy() {
    super.destroy();
    document.removeEventListener('keydown', this._onKey);
  }

  _onClick(e) {
    const btn = e.target.closest('[data-lz]');
    if (!btn) {
      if (this.panel && e.target.classList.contains('lz-backdrop')) { this.panel = null; this.render(); }
      return;
    }
    const a = btn.dataset.lz;
    if (a === 'open') this.panel = btn.dataset.id;
    else if (a === 'close') this.panel = null;
    else if (a === 'toggle') {
      if (btn.disabled || !canToggle(this.ctx)) return;
      try {
        toggleYumeko(this.ctx.profiles);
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
    const active = profiles.yumekoActive;
    const s = combineStats(yumekoStats(archive ? archive.rounds : []), snap.results);
    // Yumekos eigene Strategie (Strategieprofil aus ihrem Gedächtnis). Phase 1: keine.
    const strategy = snap.activeStrategy || 'keine';
    const fallback = active && !snap.profileActive ? 'Standardstrategie (Ersatz)' : null;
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
              <span class="lz-stat-line"><span class="lz-stat-value">${esc(x.value)}</span><span class="lz-stat-sub">${esc(x.sub)}</span></span>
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
            <div class="lz-placeholder">${snap.error ? esc(`Yumeko konnte nicht gestartet werden: ${snap.error}`) : (snap.availability && snap.availability.study ? 'Yumeko lernt in den Bereichen Karten (Phase 2) und Study (Phase 3). AI Table und Strategien folgen in den nächsten Entwicklungsphasen.' : snap.availability && snap.availability.karten ? 'Yumeko lernt im Bereich Karten (Phase 2). AI Table, Study und Strategien folgen in den nächsten Entwicklungsphasen.' : 'Yumeko lernt noch nichts. Die Lernfunktionen folgen in den nächsten Entwicklungsphasen.')}</div>
            <button type="button" class="lz-close" data-lz="close">Schliessen</button>
          </div>
        </div>` : ''}`;
  }
}

export const ACTIVATE_HINT = 'Erst möglich, wenn Yumeko ein gültiges und überprüftes Strategieprofil besitzt.';

function yumekoSnapshot(yumeko) {
  return yumeko ? yumeko.snapshot : emptySnapshot();
}

/** Darf der Knopf umschalten? Ausschalten immer; Einschalten nur mit überprüftem Strategieprofil. */
export function canToggle(ctx) {
  const { profiles, yumeko } = ctx;
  if (profiles.readOnly) return false;
  if (profiles.yumekoActive) return true;
  return !!(yumeko && yumeko.snapshot.canActivate && !yumeko.snapshot.readOnly);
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
    ['Strategieprofile', c.strategyProfiles],
    ['Aktive Strategie', snap.activeStrategy || 'keine'],
    ['Profil aktiviert', active ? (fallback ? `ja (${fallback})` : 'ja') : 'nein'],
    ['Gestartet am', snap.identity.createdAt ? new Date(snap.identity.createdAt).toLocaleDateString('de-CH') : DASH]
  ];
}
