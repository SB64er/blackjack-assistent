// Lernzentrum › AI Table (ab 0.11.0). Design: AITable.dc.html (iPad quer 1180×820).
// Virtueller Trainingstisch mit Sim-Geld (kein Echtgeld). Ab 0.15.0 (Yumeko Phase 5) spielt
// Yumeko hier tatsächlich: Start/Pause/Stop/Fortsetzen, Tempo, Einstellungen und Trainingsmodus
// steuern die Trainingseinheit des AI Table (agent.aiTable). Alle Anzeigen aus tableState().
import { View } from './view-base.js';
import { esc, ICONS } from '../core/dom.js';
import { lzHeader, segmented, bar, emptyBox, DASH, offAttr, followYumeko, bindActions } from './lz-common.js';
import { tableState, areaReady, NOT_READY_TEXT, TABLE_SPEEDS } from '../lernzentrum/bereiche.js';
import { percentText } from '../lernzentrum/lernzentrum.js';
import { compactNumberHtml } from '../core/number-format.js';

const PLAY = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4v16l13-8z"/></svg>';
const PAUSE = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>';
const STOP = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><rect x="5" y="5" width="14" height="14" rx="2"/></svg>';
const CHEV = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#6B7280" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>';

const show = (v) => (v == null || v === '' ? DASH : String(v));

export class TableView extends View {
  mount() {
    this.el.className = 'screen screen-lz lzs lzs-table';
    this.notice = null;
    bindActions(this, (a, id) => this._act(a, id));
    // Viele Änderungen pro Sekunde (Tempo Max) -> höchstens ein Neuzeichnen pro Bildschirmbild.
    const draw = this.render.bind(this);
    this.render = () => {
      if (this._raf) return;
      const raf = globalThis.requestAnimationFrame || ((f) => setTimeout(f, 16));
      this._raf = raf(() => { this._raf = null; if (this.el.isConnected) draw(); });
    };
    followYumeko(this);
    const at = this.ctx.yumeko && this.ctx.yumeko.aiTable;
    if (at) { this.listen(at, 'change', () => this.render()); at.load().then(() => this.render()).catch(() => {}); }
    draw();
  }

  async _act(a, id) {
    const at = this.ctx.yumeko && this.ctx.yumeko.aiTable;
    if (!at) return;
    try {
      this.notice = null;
      if (a === 'start') await at.start();
      else if (a === 'pause') await at.pause();
      else if (a === 'stop') await at.stop();
      else if (a === 'speed') await at.setSetting('speed', id);
      else if (a === 'setting') { if (!(await at.cycle(id))) this.notice = 'Einstellungen lassen sich erst ändern, wenn die Trainingseinheit gestoppt ist.'; }
      else if (a === 'brain') await at.setSetting('saveToBrain', !at.meta.settings.saveToBrain);
    } catch (err) {
      this.notice = err && err.message ? err.message : String(err);
    }
    this.render();
  }

  render() {
    const ready = areaReady(this.ctx.yumeko, 'table');
    const off = offAttr(ready, NOT_READY_TEXT);
    const t = tableState(this.ctx.yumeko);
    const s = t.stats;
    const locked = t.open;
    const slots = (cards, n) => (cards.length
      ? cards.map((c) => (c === '|' ? '<span class="lzs-tsplit" aria-label="geteilt">|</span>' : `<span class="lzs-tcard${/[♥♦]/.test(c) ? ' is-red' : ''}">${esc(c)}</span>`)).join('')
      : Array.from({ length: n }, () => '<span class="lzs-tcard lzs-tcard--empty" aria-hidden="true"></span>').join(''));
    const stats = [
      ['Hände', s.hands, '#F2F4F7'], ['Wins', s.win, '#6EE7B7'], ['Lose', s.loss, '#FCA5A5'],
      ['Bust', s.bust, '#FDBA74'], ['Gleichstand', s.push, '#93C5FD'], ['Gewinnrate', percentText(s.win, s.hands), '#F2F4F7']
    ];
    const runText = t.running === 'running' ? (t.live && t.live.step === 'Analysiert Erfahrungen' ? 'Analysiert Erfahrungen' : 'Training läuft') : (t.running === 'paused' ? 'Pausiert' : 'Kein Training');
    const runDot = t.running === 'running' ? '#34D399' : (t.running === 'paused' ? '#FACC15' : '#6B7280');
    const L = t.learn;
    const M = t.monitor;
    const learnLine = L && !M ? `${L.rounds.toLocaleString('de-CH')} Trainingsrunden · ${L.coverage.done}/${L.coverage.total} Situationen erkundet · ${L.verified} überprüft${L.conflicts ? ` · ${L.conflicts} Widersprüche` : ''}` : '';
    const settings = [['rounds', 'Anzahl Runden', t.settings.hands], ['decks', 'Kartendecks', t.settings.decks], ['capital', 'Startkapital', t.settings.capital], ['preset', 'Regeln', t.settings.rules], ['mode', 'Trainingsmodus', t.settings.mode]];

    this.el.innerHTML = `
      <div class="lz">
        ${lzHeader('table', 'AI Table', 'Training mit Sim-Geld · kein Echtgeld')}
        <div class="lzs-body lzs-row lzs-gap16">
          <div class="lzs-col lzs-grow">
            <section class="lzs-panel lzs-felt" aria-label="Blackjack-Tisch">
              <div class="lzs-seat">
                <span class="lzs-seat-head"><span class="lzs-cap lzs-cap--wide">AI DEALER</span><span class="lzs-pill">${show(t.dealer.total)}</span></span>
                <div class="lzs-tcards">${slots(t.dealer.cards, 2)}</div>
              </div>
              <span class="lzs-result${t.result ? ` is-${t.result.tone}` : ''}" data-slot="table-result">${t.result ? esc(t.result.text) : 'Noch kein Training gespielt'}</span>
              <div class="lzs-seat">
                <div class="lzs-tcards">${slots(t.player.cards, 2)}</div>
                <span class="lzs-seat-head"><span class="lzs-cap lzs-cap--wide">YUMEKO</span><span class="lzs-pill lzs-pill--green">${show(t.player.label)}</span></span>
              </div>
              <div class="lzs-felt-foot">
                <div class="lzs-money">
                  <span><span class="lzs-muted lzs-small">Credit</span><b data-slot="table-credit">${show(t.credit)}</b></span>
                  <span><span class="lzs-muted lzs-small">Einsatz</span><b>${show(t.bet)}</b></span>
                </div>
                <div class="lzs-actions" role="group" aria-label="Spielzüge von Yumeko (Anzeige)">
                  ${['hit', 'stand', 'double', 'split'].map((a) => `<span class="lzs-act${t.lastAction === a ? ' is-on' : ''}" aria-current="${t.lastAction === a}">${({ hit: 'Hit', stand: 'Stand', double: 'Double', split: 'Split' })[a]}</span>`).join('')}
                </div>
              </div>
            </section>
            <section class="lzs-panel lzs-controls" aria-label="Trainingssteuerung">
              <div class="lzs-ctrl-row">
                <div class="lzs-ctrl-btns">
                  <button type="button" class="lzs-ctrl lzs-ctrl--start" data-lzs="start" ${ready && t.running !== 'running' ? '' : (ready ? 'disabled' : off)}>${PLAY}${t.running === 'paused' ? 'Fortsetzen' : 'Start'}</button>
                  <button type="button" class="lzs-ctrl" data-lzs="pause" ${ready && t.running === 'running' ? '' : (ready ? 'disabled' : off)}>${PAUSE}Pause</button>
                  <button type="button" class="lzs-ctrl" data-lzs="stop" ${ready && t.open ? '' : (ready ? 'disabled' : off)}>${STOP}Stop</button>
                  <span class="lzs-run" data-slot="table-run"><span class="lzs-dot" style="background:${runDot}"></span>${runText}${t.hand && t.open ? ` · Runde ${t.hand.no.toLocaleString('de-CH')} / ${t.hand.of.toLocaleString('de-CH')}` : ''}</span>
                </div>
                <div class="lzs-tempo"><span class="lzs-muted">Tempo</span>${segmented(TABLE_SPEEDS.map((x) => ({ id: x, label: x })), t.speed, 'speed', { label: 'Trainingsgeschwindigkeit', disabled: !ready })}</div>
              </div>
              <div class="lzs-settings lzs-settings--5">
                ${settings.map(([k, l, v]) => `<button type="button" class="lzs-setting" data-lzs="setting" data-id="${k}" ${ready && !locked ? '' : (ready ? 'disabled title="Erst nach Stop änderbar"' : off)}><span class="lzs-setting-text"><span class="lzs-muted lzs-small">${l}</span><span class="lzs-setting-val">${esc(show(v))}</span></span>${CHEV}</button>`).join('')}
              </div>
              ${this.notice ? `<p class="notice notice--warn" role="alert">${ICONS.warning}<span>${esc(this.notice)}</span></p>` : ''}
            </section>
          </div>
          <div class="lzs-col lzs-side-wide">
            <section class="lzs-panel lzs-stack14" aria-label="Statistik">
              <span class="lzs-cap">STATISTIK</span>
              <div class="lzs-stat6" data-slot="table-stats">${stats.map(([l, v, c]) => `<div class="lzs-stack2"><span class="lzs-muted lzs-small">${l}</span>${typeof v === 'number' ? compactNumberHtml(v, { key: `table-${l}`, className: 'lzs-num', style: `color:${c}`, label: l }) : `<span class="lzs-num" style="color:${c}">${esc(v)}</span>`}</div>`).join('')}</div>
              <div class="lzs-spark-wrap">
                <span class="lzs-spark-head"><span>Sim-Geld-Entwicklung</span><span>${t.bankroll.length ? `${Math.round(t.bankroll[0]).toLocaleString('de-CH')} → <b>${Math.round(t.bankroll[t.bankroll.length - 1]).toLocaleString('de-CH')}</b>` : `${DASH} → ${DASH}`}</span></span>
                ${sparkline(t.bankroll)}
              </div>
            </section>
            <section class="lzs-panel lzs-grow lzs-stack12" aria-label="KI-Analyse">
              <div class="lzs-spread">
                <span class="lzs-cap">KI-ANALYSE</span>
                <button type="button" class="lzs-brain-toggle" data-lzs="brain" aria-pressed="${t.saveToBrain}" ${off}><span class="lzs-dot"></span>${t.saveToBrain ? 'Speichert im Brain' : 'Brain-Speicherung aus'}</button>
              </div>
              <div class="lzs-box lzs-stack6 lzs-decision">
                <span class="lzs-spread lzs-muted lzs-small"><span>Aktuelle Entscheidung</span><span>${t.decision ? `Runde ${esc(t.decision.hand)}` : DASH}</span></span>
                <span class="lzs-val lzs-val--sm">${t.decision ? esc(t.decision.title) : DASH}</span>
                <span class="lzs-text-sm">${t.decision ? esc(t.decision.reason) : (ready ? 'Noch keine Entscheidung. Starte ein Training – Yumeko entscheidet nur mit ihren eigenen Karten und der offenen Dealerkarte.' : 'Noch keine Entscheidung.')}</span>
              </div>
              ${t.log.length ? `<div class="lzs-stack6 lzs-loglist">${t.log.slice(0, M ? 3 : 6).map((l) => `<div class="lzs-log"><span class="lzs-mark ${l.ok ? 'is-ok' : 'is-bad'}">${l.ok ? '✓' : '✗'}</span><span class="lzs-grow">${esc(l.text)}</span><span class="lzs-muted">${esc(l.hand)}</span></div>`).join('')}</div>`
                : M ? '' : emptyBox('Noch keine Spielzüge', 'Hier erscheinen Yumekos Entscheidungen mit Bewertung (✓ nach bisheriger Erfahrung richtig, ✗ nachweislich schlechter).', 'lzs-empty--sm')}
              <div class="lzs-stack6 lzs-mt-auto">
                <span class="lzs-spread lzs-text-sm"><span>Trainingsfortschritt</span><span class="lzs-muted">${M ? '' : `${t.errors} Fehler · `}${t.progress} %</span></span>
                ${bar(t.progress, '#34D399')}
                ${learnLine ? `<span class="lzs-muted lzs-xs" data-slot="table-learn">${esc(learnLine)}</span>` : ''}
                ${M ? monitorHtml(M) : ''}
              </div>
            </section>
          </div>
        </div>
      </div>`;
  }
}

/** Learning Monitor (Phase 10): platzsparend unter dem Fortschrittsbalken. */
function monitorHtml(M) {
  const num = (v, key, label, color = '') => compactNumberHtml(v, { key: `lm-${key}`, className: 'lzs-lm-v', style: color ? `color:${color}` : '', label });
  const cell = (label, html) => `<span class="lzs-lm-c"><span class="lzs-muted">${label}</span>${html}</span>`;
  const frac = (a, b) => `<span class="lzs-lm-v">${a.toLocaleString('de-CH')}/${b.toLocaleString('de-CH')}</span>`;
  const plain = (v, color = '') => `<span class="lzs-lm-v"${color ? ` style="color:${color}"` : ''}>${esc(String(v))}</span>`;
  const stag = M.stagnation;
  return `<div class="lzs-lm" data-slot="learning-monitor" aria-label="Learning Monitor">
    <div class="lzs-lm-grid">
      ${cell('Runden', num(M.rounds, 'rounds', 'Trainingsrunden'))}
      ${cell('Situationen', frac(M.explored, M.reachable))}
      ${cell('Überprüft', frac(M.verified, M.reachable))}
      ${cell('Fehlend', plain(M.missing, M.missing ? '#FDBA74' : ''))}
      ${cell('Widersprüche', plain(M.conflicts, M.conflicts ? '#FCA5A5' : ''))}
      ${cell('Fehler offen', plain(M.errorsOpen, M.errorsOpen ? '#FCA5A5' : ''))}
      ${cell('korrigiert', plain(M.errorsCorrected, M.errorsCorrected ? '#6EE7B7' : ''))}
      ${cell('Prüfbedarf', plain(M.reviews, M.reviews ? '#FACC15' : ''))}
    </div>
    <span class="lzs-lm-line" data-slot="lm-mode"><span class="lzs-muted">Modus</span> ${esc(M.mode || DASH)} · <span class="lzs-muted">Status</span> ${esc(M.status)}${M.task ? ` · <span class="lzs-muted">Aufgabe</span> ${esc(M.task)}` : ''}</span>
    <span class="lzs-lm-line${stag ? ' is-warn' : ''}" data-slot="lm-stag"><span class="lzs-muted">Lernstillstand</span> ${stag ? `${esc(stag.label)}${stag.cause ? ` – ${esc(stag.cause)}` : ''}` : 'keiner erkannt'}</span>
  </div>`;
}

function sparkline(vals) {
  const W = 336, H = 72;
  if (!vals || vals.length < 2) {
    return `<svg class="lzs-spark" role="img" aria-label="Noch kein Sim-Geld-Verlauf" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><line x1="0" y1="${H / 2}" x2="${W}" y2="${H / 2}" stroke="#2A2F37" stroke-dasharray="3 4"/></svg>`;
  }
  const min = Math.min(...vals), max = Math.max(...vals), span = max - min || 1;
  const y = (v) => (H - 4 - (v - min) / span * (H - 8)).toFixed(1);
  const pts = vals.map((v, i) => `${(i * W / (vals.length - 1)).toFixed(1)},${y(v)}`).join(' ');
  return `<svg class="lzs-spark" role="img" aria-label="Sim-Geld-Verlauf" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><line x1="0" y1="${y(vals[0])}" x2="${W}" y2="${y(vals[0])}" stroke="#2A2F37" stroke-dasharray="3 4"/><polyline points="${pts}" fill="none" stroke="#34D399" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
}
