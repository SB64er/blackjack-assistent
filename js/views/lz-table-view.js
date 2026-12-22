// Lernzentrum › AI Table (ab 0.11.0). Design: AITable.dc.html (iPad quer 1180×820).
// Virtueller Trainingstisch mit Sim-Geld (kein Echtgeld). Ab 0.15.0 (Yumeko Phase 5) spielt
// Yumeko hier tatsächlich: Start/Pause/Stop/Fortsetzen, Tempo, Einstellungen und Trainingsmodus
// steuern die Trainingseinheit des AI Table (agent.aiTable). Alle Anzeigen aus tableState().
// Ab 0.17.0 (Phase 11): freie Rundenzahl/Einsatz/Kapital, Survival und Mission, Auswertung.
import { View } from './view-base.js';
import { esc, ICONS } from '../core/dom.js';
import { lzHeader, segmented, bar, emptyBox, DASH, offAttr, followYumeko, bindActions } from './lz-common.js';
import { tableState, tileNumber, areaReady, NOT_READY_TEXT, TABLE_SPEEDS } from '../lernzentrum/bereiche.js';
import { percentText } from '../lernzentrum/lernzentrum.js';
import { compactNumberHtml, formatCompact } from '../core/number-format.js';
import { moneyTone } from '../yumeko-agent/table/session-report.js';
import { MODES, ROUND_OPTIONS, BET_OPTIONS, CAPITAL_OPTIONS, AUTO_BET_MODES } from '../yumeko-agent/table/ai-table.js';

const PLAY = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4v16l13-8z"/></svg>';
const PAUSE = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>';
const STOP = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><rect x="5" y="5" width="14" height="14" rx="2"/></svg>';
const CHEV = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#6B7280" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>';

// Farben der Geldentwicklung gegenüber dem Startkapital (Phase 11.3)
const TONE = { up: '#34D399', down: '#F87171', flat: '#9CA3AF' };
const TONE_TEXT = { up: 'über dem Startkapital', down: 'unter dem Startkapital', flat: 'auf Höhe des Startkapitals' };
const LOCKED = 'Einstellungen lassen sich erst ändern, wenn die Trainingseinheit gestoppt ist.';
/** Einstellungen mit freier Eingabe (Dialog mit Vorschlägen). */
const FIELDS = {
  rounds: { title: 'Anzahl Runden', options: () => ROUND_OPTIONS, text: 'Die Simulation endet automatisch nach dieser Rundenzahl.' },
  bet: { title: 'Einsatz pro Runde', options: (s) => BET_OPTIONS.filter((x) => x <= s.capital), text: 'Virtueller Einsatz in Sim-Geld. Verdoppeln und Teilen kosten je einen weiteren Einsatz.' },
  capital: { title: 'Startkapital', options: () => CAPITAL_OPTIONS, text: 'Sim-Geld zu Beginn der Trainingseinheit.' },
  target: { title: 'Zielkapital', options: (s) => [1.25, 1.5, 2, 3, 5].map((f) => Math.ceil(s.capital * f)), text: 'Die Mission ist erfolgreich, sobald das Sim-Geld diesen Betrag erreicht.' }
};

/** Limit und Rest in der Statuszeile: kleine Zahlen genau, grosse kompakt (exakt in der Auswertung). */
const short = (n) => (n < 10000 ? n.toLocaleString('de-CH') : formatCompact(n));
const show = (v) => (v == null || v === '' ? DASH : String(v));

export class TableView extends View {
  mount() {
    this.el.className = 'screen screen-lz lzs lzs-table';
    this.notice = null;
    this.dialog = null; // { kind: 'field'|'mode'|'report', key, el }
    this._onKey = (e) => { if (e.key === 'Escape') this._closeDialog(); };
    document.addEventListener('keydown', this._onKey);
    this.el.addEventListener('click', (e) => { if (this.dialog && e.target === this.dialog.el) this._closeDialog(); });
    this.el.addEventListener('submit', (e) => { e.preventDefault(); this._submitField(); });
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

  destroy() {
    document.removeEventListener('keydown', this._onKey);
    super.destroy();
  }

  _openDialog(kind, key = null) {
    this._closeDialog();
    const el = document.createElement('div');
    el.className = 'lz-backdrop';
    this.dialog = { kind, key, el };
    this._drawDialog();
    this.el.appendChild(el);
    const f = el.querySelector('[data-lzs="dlg-close"]');
    if (f) f.focus({ preventScroll: true });
  }

  _closeDialog() {
    if (!this.dialog) return;
    this.dialog.el.remove();
    this.dialog = null;
    this.render();
  }

  _drawDialog() {
    const { kind, key, el } = this.dialog;
    const at = this.ctx.yumeko.aiTable;
    if (kind === 'field') el.innerHTML = fieldDialog(key, at.meta.settings);
    else if (kind === 'mode') el.innerHTML = modeDialog(at.meta.settings.mode);
    else {
      const box = el.firstElementChild;
      const top = box ? box.scrollTop : 0;
      el.innerHTML = reportDialog(tableState(this.ctx.yumeko).report);
      el.firstElementChild.scrollTop = top;
    }
  }

  async _setField(value) {
    const at = this.ctx.yumeko.aiTable;
    const { key, el } = this.dialog;
    const err = at.settingError(key, value);
    if (!err && await at.setSetting(key, value)) { this._closeDialog(); return; }
    const out = el.querySelector('[data-slot="field-error"]');
    if (out) out.textContent = err || LOCKED;
  }

  _submitField() {
    if (!this.dialog || this.dialog.kind !== 'field') return;
    // Tausendertrennzeichen und Leerzeichen erlauben; alles andere muss eine ganze Zahl sein.
    const raw = this.dialog.el.querySelector('input').value.replace(/['’\s]/g, '');
    return this._setField(/^\d+$/.test(raw) ? Number(raw) : NaN);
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
      else if (a === 'dlg-close') { this._closeDialog(); return; }
      else if (a === 'field-value') { await this._setField(id === 'unlimited' ? null : Number(id)); return; }
      else if (a === 'mode-value') { if (!(await at.setSetting('mode', id))) this.notice = LOCKED; this._closeDialog(); }
      else if (a === 'report') { this._openDialog('report'); return; }
      else if (a === 'setting' && (FIELDS[id] || id === 'mode')) { if (await at.openTask()) this.notice = LOCKED; else { this._openDialog(id === 'mode' ? 'mode' : 'field', id); return; } }
      else if (a === 'setting') { if (!(await at.cycle(id))) this.notice = LOCKED; }
      else if (a === 'brain') await at.setSetting('saveToBrain', !at.meta.settings.saveToBrain);
    } catch (err) {
      this.notice = err && err.message ? err.message : String(err);
    }
    this.render();
  }

  render() {
    // Offene Eingabe nicht überzeichnen (Tastatur auf dem iPad bliebe sonst nicht offen)
    if (this.dialog && this.dialog.kind !== 'report') return;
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
    const R = t.report;
    const survival = t.mode === 'survival', mission = t.mode === 'mission';
    const settings = [survival ? ['', 'Anzahl Runden', 'Bis Guthaben leer'] : ['rounds', mission ? 'Max. Runden' : 'Anzahl Runden', t.settings.hands],
      mission ? ['target', 'Zielkapital', t.settings.target] : survival ? ['', 'Einsatz', 'Yumeko wählt'] : ['bet', 'Einsatz', t.settings.bet],
      ['capital', 'Startkapital', t.settings.capital], ['decks', 'Kartendecks', t.settings.decks], ['preset', 'Regeln', t.settings.rules], ['mode', 'Trainingsmodus', t.settings.mode]];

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
                  <span><span class="lzs-muted lzs-small">Credit</span><b data-slot="table-credit"${R ? ` style="color:${t.tone === 'flat' ? 'inherit' : TONE[t.tone]}" title="${TONE_TEXT[t.tone]}"` : ''}>${show(t.credit)}</b></span>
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
                  <span class="lzs-run" data-slot="table-run"><span class="lzs-dot" style="background:${runDot}"></span>${runText}${R && t.open ? ` · Runde ${R.played.toLocaleString('de-CH')}${R.unlimited ? ' · unbegrenzt' : ` / ${short(R.limit)} · noch ${short(R.remaining)}`}` : ''}</span>
                </div>
                <div class="lzs-tempo"><span class="lzs-muted">Tempo</span>${segmented(TABLE_SPEEDS.map((x) => ({ id: x, label: x })), t.speed, 'speed', { label: 'Trainingsgeschwindigkeit', disabled: !ready })}${R && R.played ? `<button type="button" class="lzs-btn-sm" data-lzs="report">${R.ended && R.outcome ? `${OUTCOME[R.outcome].text} · ` : ''}Auswertung</button>` : ''}</div>
              </div>
              <div class="lzs-settings lzs-settings--6">
                ${settings.map(([k, l, v]) => `<button type="button" class="lzs-setting" data-lzs="setting" data-id="${k}" ${!k ? 'disabled title="In Survival entscheidet Yumeko selbst"' : ready && !locked ? '' : (ready ? 'disabled title="Erst nach Stop änderbar"' : off)}><span class="lzs-setting-text"><span class="lzs-muted lzs-small">${l}</span><span class="lzs-setting-val">${esc(show(v))}</span></span>${k ? CHEV : ''}</button>`).join('')}
              </div>
              ${this.notice ? `<p class="notice notice--warn" role="alert">${ICONS.warning}<span>${esc(this.notice)}</span></p>` : ''}
            </section>
          </div>
          <div class="lzs-col lzs-side-wide">
            <section class="lzs-panel lzs-stack14" aria-label="Statistik">
              <span class="lzs-cap">STATISTIK</span>
              <div class="lzs-stat6" data-slot="table-stats">${stats.map(([l, v, c]) => `<div class="lzs-stack2"><span class="lzs-muted lzs-small">${l}</span>${typeof v === 'number' ? compactNumberHtml(v, { key: `table-${l}`, className: 'lzs-num', style: `color:${c}`, label: l }) : `<span class="lzs-num" style="color:${c}">${esc(v)}</span>`}</div>`).join('')}</div>
              <div class="lzs-spark-wrap">
                <span class="lzs-spark-head"><span>Sim-Geld-Entwicklung</span><span>${t.bankroll.length ? `${tileNumber(t.bankroll[0])} → <b data-slot="table-money" data-tone="${t.tone}" style="color:${TONE[t.tone]}">${tileNumber(t.bankroll[t.bankroll.length - 1])}</b>` : `${DASH} → ${DASH}`}</span></span>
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
    if (this.dialog) {
      if (!R) { this.dialog = null; return; }
      this._drawDialog();
      this.el.appendChild(this.dialog.el);
    }
  }
}

const OUTCOME = {
  success: { text: 'Mission erfolgreich', color: '#6EE7B7' },
  failed: { text: 'Mission fehlgeschlagen', color: '#FCA5A5' },
  aborted: { text: 'Mission abgebrochen', color: '#FACC15' }
};
const dialogHtml = (title, body, foot = '') => `<div class="lz-dialog lzs-dialog" role="dialog" aria-modal="true" aria-label="${esc(title)}">
  <span class="lz-dialog-title">${esc(title)}</span>${body}
  <div class="lzs-dlg-foot">${foot}<button type="button" class="lz-close" data-lzs="dlg-close">Schliessen</button></div></div>`;

function fieldDialog(key, s) {
  const f = FIELDS[key];
  const cur = s[key];
  const chip = (id, label, on) => `<button type="button" class="lzs-chip" data-lzs="field-value" data-id="${id}" aria-pressed="${on}">${label}</button>`;
  const max = key === 'rounds' && s.mode === 'mission' ? 'Maximale Rundenanzahl' : f.title;
  return dialogHtml(max, `<p class="lz-note">${f.text}</p>
    <div class="lzs-chips">${f.options(s).map((v) => chip(v, v.toLocaleString('de-CH'), v === cur)).join('')}${key === 'rounds' ? chip('unlimited', 'Unbegrenzt', cur === null) : ''}</div>
    <form class="lzs-dlg-form" novalidate>
      <input class="lzs-input" type="text" inputmode="numeric" autocomplete="off" aria-label="${esc(max)} eingeben" placeholder="Eigener Wert" value="${cur == null ? '' : cur}">
      <button type="submit" class="lzs-btn">Übernehmen</button>
    </form>
    <span class="lzs-dlg-err" role="alert" data-slot="field-error"></span>`);
}

function modeDialog(cur) {
  return dialogHtml('Trainingsmodus', `<div class="lzs-modes">${Object.entries(MODES).map(([id, m]) => `<button type="button" class="lzs-mode" data-lzs="mode-value" data-id="${id}" aria-pressed="${id === cur}"><b>${esc(m.label)}</b><span class="lzs-muted lzs-small">${esc(m.text)}</span></button>`).join('')}</div>`);
}

/** Auswertung der laufenden bzw. letzten Trainingseinheit (nur gespeicherte Werte). */
function reportDialog(r) {
  const num = (v, key, label) => (v == null ? DASH : v < 10000 ? v.toLocaleString('de-CH') : compactNumberHtml(v, { key: `rep-${key}`, label }));
  const rows = [['Modus', esc(MODES[r.mode] ? MODES[r.mode].label : r.mode)]];
  if (r.outcome) rows.push(['Ergebnis', `<span style="color:${OUTCOME[r.outcome].color}">${OUTCOME[r.outcome].text}</span>`]);
  rows.push([r.mode === 'mission' ? 'Benötigte Runden' : 'Gespielte Runden', num(r.played, 'played', 'Gespielte Runden')],
    ['Verbleibende Runden', r.unlimited ? 'Unbegrenzt' : num(r.remaining, 'left', 'Verbleibende Runden')],
    ['Startkapital', num(r.capital, 'cap', 'Startkapital')]);
  if (r.goal != null) rows.push(['Zielkapital', num(r.goal, 'goal', 'Zielkapital')], ['Zielfortschritt', `${r.goalProgress} %`]);
  const tone = moneyTone(r.credit, r.capital);
  rows.push([r.ended ? 'Endkapital' : 'Aktuelles Kapital', `<span style="color:${TONE[tone]}">${num(r.credit, 'end', 'Kapital')}</span>`],
    ['Höchster Stand', num(r.high, 'high', 'Höchster Stand')], ['Niedrigster Stand', num(r.low, 'low', 'Niedrigster Stand')],
    [AUTO_BET_MODES.includes(r.mode) ? 'Durchschnittlicher Einsatz (von Yumeko gewählt)' : 'Durchschnittlicher Einsatz', num(r.avgBet, 'bet', 'Durchschnittlicher Einsatz')],
    ['Grund für das Ende', r.reason ? esc(r.reason) : 'Einheit läuft noch']);
  return dialogHtml('Auswertung', `<div data-slot="report">${sparkline(r.series)}
    <dl class="lz-facts">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl></div>
    ${AUTO_BET_MODES.includes(r.mode) ? '<p class="lz-note">Eine einzelne Simulation ist ein zufälliges Ergebnis mit Sim-Geld und kein Nachweis einer zuverlässigen Strategie.</p>' : ''}`);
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
  const x = (i) => i * W / (vals.length - 1);
  // Linie an der Höhe des Startkapitals teilen: darüber grün, darunter rot, genau darauf neutral.
  const base = vals[0];
  const parts = [];
  const add = (tone, a, b) => {
    const last = parts[parts.length - 1];
    if (last && last.tone === tone) last.pts.push(b); else parts.push({ tone, pts: [a, b] });
  };
  for (let i = 1; i < vals.length; i++) {
    const p = vals[i - 1], v = vals[i];
    const a = [x(i - 1), p], b = [x(i), v];
    if ((p - base) * (v - base) < 0) {
      const c = [x(i - 1) + (x(i) - x(i - 1)) * (base - p) / (v - p), base];
      add(moneyTone(p, base), a, c);
      add(moneyTone(v, base), c, b);
    } else add(moneyTone(p === base ? v : p, base), a, b);
  }
  const lines = parts.map((l) => `<polyline points="${l.pts.map(([px, v]) => `${px.toFixed(1)},${y(v)}`).join(' ')}" data-tone="${l.tone}" fill="none" stroke="${TONE[l.tone]}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`).join('');
  return `<svg class="lzs-spark" role="img" aria-label="Sim-Geld-Verlauf, aktuell ${TONE_TEXT[moneyTone(vals[vals.length - 1], base)]}" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><line x1="0" y1="${y(base)}" x2="${W}" y2="${y(base)}" stroke="#2A2F37" stroke-dasharray="3 4"/>${lines}</svg>`;
}
