// Lernzentrum › Karten (ab 0.11.0). Design: Karten.dc.html (iPad quer 1180×820).
// Zeigt feste Blackjack-Regeln. Ab 0.13.0 (Yumeko Phase 2) steuert die Seite Yumekos
// Kartenlernen (Start, Pause, Fortsetzen, Stopp, Geschwindigkeit, Überprüfung); alle Lernstände
// kommen aus kartenProgress()/kartenControl() und damit aus dem tatsächlich gespeicherten Brain.
import { View } from './view-base.js';
import { esc } from '../core/dom.js';
import { lzHeader, segmented, cardFace, bar, bindActions, DASH, offAttr, followYumeko } from './lz-common.js';
import { KARTEN_TABS, LEVELS, kartenProgress, kartenControl, KARTEN_SPEEDS, formatLearnTime, areaReady, NOT_READY_TEXT } from '../lernzentrum/bereiche.js';
import { STATE_INFO } from '../yumeko-agent/state-manager.js';
import { RANKS, UPCARDS, DECK_OPTIONS, cardInfo, handGroups, handInfo, MATRIX_ROWS, HAND_TYPES, deckStats } from '../lernzentrum/karten-wissen.js';

const BLUE = '#60A5FA';
const LEVEL_COLORS = ['#4B5563', '#FB923C', '#60A5FA', '#34D399'];
const LEVEL_TEXT = ['Neu', 'In Arbeit', 'Gelernt', 'Sicher'];
// Auswahl bleibt erhalten, solange die App offen ist (kein Speichern nötig).
const memo = { tab: 'cards', decks: null, card: 'A', filter: 'all', hand: 'S18', up: '6', cell: 'h16:10' };

export class KartenView extends View {
  mount() {
    this.el.className = 'screen screen-lz lzs lzs-karten';
    if (memo.decks == null) {
      const r = this.ctx.settings.get('rules') || {};
      memo.decks = DECK_OPTIONS.includes(r.decks) && !r.decksUnknown ? r.decks : 6;
    }
    followYumeko(this);
    bindActions(this, (a, id, el) => {
      if (a === 'learn') { this._control(id, el); return; }
      if (a === 'speed') { const cl = this.ctx.yumeko && this.ctx.yumeko.cardLearning; if (cl) cl.setSpeed(id); return; }
      if (a === 'decks') memo.decks = Number(id);
      else if (a in memo) memo[a] = id;
      this.render();
    });
    this.render();
  }

  /** Bedienung des Kartenlernens. Fehler werden angezeigt, nie verschluckt. */
  async _control(cmd, el) {
    const cl = this.ctx.yumeko && this.ctx.yumeko.cardLearning;
    if (!cl || this.busy) return;
    this.busy = true;
    if (el) el.disabled = true;
    try {
      if (cmd === 'start') await cl.start();
      else if (cmd === 'pause') await cl.pause();
      else if (cmd === 'resume') await cl.resume();
      else if (cmd === 'stop') await cl.stop();
      else if (cmd === 'review') await cl.review();
      this.notice = null;
    } catch (err) {
      this.notice = err && err.message ? err.message : String(err);
    } finally {
      this.busy = false;
      this.render();
    }
  }

  _progressBox(p) {
    const c = kartenControl(this.ctx.yumeko);
    const st = c.state && STATE_INFO[c.state.state] ? c.state.state : 'idle';
    const s = p.stats;
    let buttons;
    if (c.mode === 'off') buttons = `<button type="button" class="lzs-btn" ${offAttr(false, NOT_READY_TEXT)}>Lernen starten</button>`;
    else if (c.mode === 'running') buttons = `<div class="lzs-krow"><button type="button" class="lzs-btn lzs-grow" data-lzs="learn" data-id="pause">Pausieren</button><button type="button" class="lzs-btn lzs-kstop" data-lzs="learn" data-id="stop" aria-label="Lernen stoppen">Stopp</button></div>`;
    else if (c.mode === 'paused') buttons = `<div class="lzs-krow"><button type="button" class="lzs-btn lzs-btn--go lzs-grow" data-lzs="learn" data-id="resume">Fortsetzen</button><button type="button" class="lzs-btn lzs-kstop" data-lzs="learn" data-id="stop" aria-label="Lernen stoppen">Stopp</button></div>`;
    else if (c.mode === 'done') buttons = `<button type="button" class="lzs-btn" data-lzs="learn" data-id="review">Wissen überprüfen</button>`;
    else if (c.mode === 'error') buttons = `<button type="button" class="lzs-btn" data-lzs="learn" data-id="start">Fehler quittieren · weiterlernen</button>`;
    else buttons = `<button type="button" class="lzs-btn lzs-btn--go" data-lzs="learn" data-id="start">${p.total > 0 ? 'Weiterlernen' : 'Lernen starten'}</button>`;
    const live = c.live && c.live.running ? `${c.stage ? `${c.stage.id} ${c.stage.title}` : ''}${c.live.title ? ` · ${c.live.title}` : ''}` : '';
    const statusText = c.mode === 'off' ? '' : (c.mode === 'paused' ? 'Pausiert – setzt beim gespeicherten Stand fort' : c.mode === 'done' ? 'Lernumfang vollständig gelernt und überprüft' : c.mode === 'error' ? ((c.state && c.state.lastError && c.state.lastError.message) || 'Fehler') : (live || (c.mode === 'running' ? 'Startet …' : 'Bereit')));
    return `
            <div class="lzs-box lzs-progress">
              <span class="lzs-cap">LERNSTAND KARTEN</span>
              <span class="lzs-big-line"><span class="lzs-big" data-slot="karten-total">${p.total} %</span><span class="lzs-muted">gesamt</span></span>
              ${c.mode === 'off' ? '' : `
              <span class="lzs-kstatus" data-slot="karten-status" title="${esc(STATE_INFO[st].text)}"><i style="background:${STATE_INFO[st].color}"></i><b>${esc(STATE_INFO[st].label)}</b><span class="lzs-kstatus-text" title="${esc(statusText)}">${esc(statusText)}</span></span>`}
              ${buttons}
              ${c.mode === 'off' ? '' : `
              ${segmented(KARTEN_SPEEDS, c.speed, 'speed', { label: 'Lerngeschwindigkeit', cls: 'lzs-seg--sm lzs-kspeed' })}
              ${s ? `<span class="lzs-kstats lzs-muted" data-slot="karten-stats">${s.verified}/${s.unitsTotal} überprüft · ${s.errors} Fehler · ${esc(formatLearnTime(s.learnMs))}</span>` : ''}`}
              ${this.notice ? `<span class="lzs-kerror" role="alert">${esc(this.notice)}</span>` : ''}
            </div>`;
  }

  render() {
    const rules = this.ctx.settings.get('rules') || {};
    const p = kartenProgress(this.ctx.yumeko, { decks: memo.decks, rule: rules.soft17 === 'zieht' ? 'h17' : 's17' });
    this.ready = areaReady(this.ctx.yumeko, 'karten');
    const decks = memo.decks;
    const cur = KARTEN_TABS.find((t) => t.id === memo.tab) || KARTEN_TABS[0];
    const right = `<span class="lzs-muted">Kartendecks</span>${segmented(DECK_OPTIONS.map((n) => ({ id: String(n), label: String(n) })), String(decks), 'decks', { label: 'Anzahl Kartendecks', cls: 'lzs-seg--lg' })}`;
    this.el.innerHTML = `
      <div class="lz">
        ${lzHeader('karten', 'Karten', 'Lernzentrum · Karten und Spielsituationen', right)}
        <div class="lzs-body lzs-row">
          <nav class="lzs-side lzs-tabs" aria-label="Unterbereiche">
            ${KARTEN_TABS.map((t) => `
              <button type="button" class="lzs-tab" data-lzs="tab" data-id="${t.id}" aria-current="${t.id === cur.id ? 'page' : 'false'}">
                <span class="lzs-tab-line"><span class="lzs-tab-label">${esc(t.label)}</span><span class="lzs-tab-pct">${p.tabs[t.id]}%</span></span>
                ${bar(p.tabs[t.id], BLUE)}
              </button>`).join('')}
            ${this._progressBox(p)}
          </nav>
          <main class="lzs-panel lzs-main">
            <div class="lzs-main-head">
              <div class="lzs-main-title"><h2 class="lzs-h2">${esc(cur.label)}</h2><span class="lzs-muted lzs-sub">${esc(cur.sub)}</span></div>
              <span class="lzs-muted lzs-nowrap">${decks} ${decks === 1 ? 'Deck' : 'Decks'} · ${52 * decks} Karten</span>
            </div>
            ${this[`_${cur.id}`](p, decks)}
          </main>
        </div>
      </div>`;
  }

  _cards(p, decks) {
    const sel = cardInfo(memo.card, decks);
    const lv = p.cards[memo.card] || 0;
    return `
      <div class="lzs-cardgrid">
        ${RANKS.map((r) => {
          const c = cardInfo(r, decks);
          return `<button type="button" class="lzs-bigcard" data-lzs="card" data-id="${r}" aria-pressed="${r === memo.card}" aria-label="${esc(c.name)}">
            <span class="lzs-bigcard-rank">${esc(r)}</span><span class="lzs-bigcard-val">Wert ${esc(c.short)}</span>
            <span class="lzs-bigcard-dot" style="background:${LEVEL_COLORS[p.cards[r] || 0]}"></span></button>`;
        }).join('')}
      </div>
      <div class="lzs-box lzs-facts4">
        ${fact('KARTE', sel.name, sel.kind)}
        ${fact('KARTENWERT', sel.value, sel.valueNote)}
        ${fact('IM KARTENSCHUH', `${sel.count}×`, `je ${decks}× ♠ ♥ ♦ ♣`)}
        ${fact('LERNSTATUS', LEVEL_TEXT[lv], lv === 3 ? 'gelernt und überprüft' : lv === 2 ? 'Rang, 4 Farben, Wert gelernt' : lv ? 'teilweise gelernt' : 'noch nicht gelernt', LEVEL_COLORS[lv] === '#4B5563' ? '#9AA3AE' : LEVEL_COLORS[lv])}
      </div>`;
  }

  _player(p) {
    const h = handInfo(memo.hand, memo.filter);
    const hl = p.hands[memo.hand] || 0;
    const learnNote = ['Yumeko: noch nicht gelernt.', 'Yumeko: teilweise gelernt.', 'Yumeko: alle Kombinationen gelernt.', 'Yumeko: gelernt und überprüft.'][hl];
    return `
      ${segmented([{ id: 'all', label: 'Alle' }, { id: 'two', label: '2 Karten' }, { id: 'more', label: '3+ Karten' }], memo.filter, 'filter', { label: 'Anzahl Karten', cls: 'lzs-self-start' })}
      <div class="lzs-groups">
        ${handGroups().map((g) => `
          <div class="lzs-group"><span class="lzs-group-label">${esc(g.label)}</span>
            <div class="lzs-chips">${g.items.map((it) => `<button type="button" class="lzs-chip lzs-lv${p.hands[it.id] || 0}" data-lzs="hand" data-id="${it.id}" aria-pressed="${it.id === memo.hand}">${esc(it.label)}</button>`).join('')}</div>
          </div>`).join('')}
      </div>
      <div class="lzs-box lzs-hand">
        <div class="lzs-hand-info"><span class="lzs-cap">SPIELERHAND</span><span class="lzs-val lzs-val--lg">${esc(h.title)}</span><span class="lzs-muted lzs-note">${esc(h.note)} ${esc(learnNote)}</span></div>
        <div class="lzs-hand-ex"><span class="lzs-cap">BEISPIELE</span>
          <div class="lzs-examples">${h.examples.length ? h.examples.map((ex) => `<div class="lzs-ex">${ex.map((r) => cardFace(r, 'sm')).join('')}</div>`).join('') : `<span class="lzs-muted">Mit dieser Kartenzahl nicht möglich.</span>`}</div>
        </div>
      </div>`;
  }

  _dealer(p, decks) {
    const rules = this.ctx.settings.get('rules') || {};
    const outcome = p.dealer && p.dealer[memo.up];
    const rows = ['17', '18', '19', '20', '21', 'Bust'].map((l) => {
      const v = outcome ? outcome[l === 'Bust' ? 'bust' : l] : null;
      const bust = l === 'Bust';
      return `<div class="lzs-orow"><span class="lzs-olabel" style="color:${bust ? '#FDBA74' : '#F2F4F7'}">${l}</span>
        <span class="lzs-otrack"><span style="width:${v == null ? 0 : Math.min(100, v * 2)}%;background:${bust ? '#FB923C' : 'rgba(96,165,250,0.55)'}"></span></span>
        <span class="lzs-opct">${v == null ? DASH : `${String(v).replace('.', ',')} %`}</span></div>`;
    }).join('');
    return `
      <div class="lzs-stack8"><span class="lzs-cap">OFFENE DEALERKARTE</span>
        <div class="lzs-upgrid">${UPCARDS.map((u) => `<button type="button" class="lzs-upcard" data-lzs="up" data-id="${u}" aria-pressed="${u === memo.up}">${u}</button>`).join('')}</div>
      </div>
      <div class="lzs-fill lzs-row lzs-gap16">
        <div class="lzs-box lzs-grow lzs-stack12">
          <span class="lzs-cap">MÖGLICHE ENDHÄNDE DES DEALERS · OFFEN ${memo.up === 'A' ? 'ASS' : memo.up}</span>
          ${rows}
          <span class="lzs-muted lzs-foot">${outcome ? `Von Yumeko exakt berechnet und überprüft · ${decks} ${decks === 1 ? 'Deck' : 'Decks'} · 21 inkl. Blackjack · verdeckte Karte unbekannt.` : 'Wahrscheinlichkeiten erscheinen, sobald Yumeko sie gelernt hat.'}</span>
        </div>
        <div class="lzs-box lzs-dealer-rules">
          <span class="lzs-cap">DEALER-REGELN</span>
          <span class="lzs-text">Zieht bis mindestens 17.<br>${rules.soft17 === 'zieht' ? 'Zieht auf Soft 17.' : 'Steht auf Soft 17.'}</span>
          <span class="lzs-cap">HÄNDE MIT</span>
          <span class="lzs-text">${p.dealerMax ? `2 bis ${p.dealerMax} Karten` : 'Wird noch gelernt'}</span>
          <span class="lzs-muted lzs-foot lzs-small">Gemäss deinen Tischregeln in den Einstellungen.</span>
        </div>
      </div>`;
  }

  _matrix(p) {
    let info = '';
    const rows = MATRIX_ROWS.map((r) => `
      <div class="lzs-mrow"><span class="lzs-mlabel" style="color:${r.kind === 's' ? '#C4B5FD' : '#C5CBD3'}">${esc(r.label)}</span>
        ${UPCARDS.map((c) => {
          const key = `${r.id}:${c}`;
          const lv = p.matrix[key] || 0;
          if (key === memo.cell) info = `${r.label} gegen Dealer ${c === 'A' ? 'Ass' : c} · Status: ${LEVELS[lv]}`;
          return `<button type="button" class="lzs-cell lzs-cl${lv}" data-lzs="cell" data-id="${key}" aria-pressed="${key === memo.cell}" aria-label="${esc(r.label)} gegen ${c}"></button>`;
        }).join('')}
      </div>`).join('');
    return `
      <div class="lzs-matrix">
        <div class="lzs-mrow lzs-mhead"><span class="lzs-mlabel"></span>${UPCARDS.map((c) => `<span class="lzs-mcol">${c}</span>`).join('')}</div>
        ${rows}
      </div>
      <div class="lzs-legend-row">
        <span class="lzs-text-sm">${esc(info)}</span>
        <span class="lzs-legend">${LEVELS.map((l, i) => `<span><i class="lzs-cl${i}"></i>${l}</span>`).join('')}</span>
      </div>`;
  }

  _types(p) {
    return `
      <div class="lzs-types">
        ${HAND_TYPES.map((t) => `
          <div class="lzs-box lzs-type">
            <span class="lzs-type-head"><span class="lzs-type-title" style="color:${t.color}">${esc(t.title)}</span><span class="lzs-muted lzs-small">${p.typeCounts[t.id]} gelernt</span></span>
            <span class="lzs-text-sm">${esc(t.text)}</span>
            <div class="lzs-ex lzs-mt-auto">${t.example.map((r) => cardFace(r, 'xs')).join('')}</div>
          </div>`).join('')}
        <div class="lzs-type lzs-type--dashed">
          <span class="lzs-type-mix">Mischformen</span>
          <span class="lzs-muted lzs-text-sm">Eine Hand kann ihren Typ ändern, z. B. Soft 17 wird nach einer 9 zu Hart 16.</span>
        </div>
      </div>`;
  }

  _decks(p, decks) {
    const s = deckStats(decks);
    const shoe = [
      ['Zahlenkarten 2–9', s.low, 32, 'rgba(96,165,250,0.55)'],
      ['Zehnerwerte', s.tens, 16, BLUE],
      ['Asse', s.aces, 4, '#C4B5FD']
    ];
    return `
      <div class="lzs-deckstats">
        ${[['KARTEN', s.total, `${decks} ${decks === 1 ? 'Deck' : 'Decks'} im Schuh`], ['ASSE', s.aces, 'Wert 1 oder 11'], ['ZEHNERWERTE', s.tens, '10, J, Q, K'], ['BLACKJACK', s.blackjack, 'Chance auf A + Zehnerwert']]
          .map(([l, v, n]) => `<div class="lzs-box lzs-stack6"><span class="lzs-cap">${l}</span><span class="lzs-val lzs-val--xl">${esc(v)}</span><span class="lzs-muted lzs-small">${esc(n)}</span></div>`).join('')}
      </div>
      <div class="lzs-box lzs-fill lzs-stack12">
        <span class="lzs-cap">ZUSAMMENSETZUNG DES KARTENSCHUHS</span>
        ${shoe.map(([l, v, w, c]) => `<div class="lzs-orow"><span class="lzs-shoe-label">${l}</span><span class="lzs-otrack"><span style="width:${Math.round(w / 52 * 100)}%;background:${c}"></span></span><span class="lzs-shoe-val">${v} Karten</span></div>`).join('')}
        <span class="lzs-muted lzs-foot">Yumeko lernt jede Deckanzahl von 1 bis 8 und deckabhängige Grenzfälle (z. B. 5 Asse erst ab 2 Decks): ${p.stats ? `${p.stats.combos} von ${p.stats.combosTotal}` : '0'} gelernt. Die Deckzahl oben gilt nur für diese Seite – deine Tischregeln bleiben unverändert.</span>
      </div>`;
  }
}

function fact(cap, value, note, color) {
  return `<div class="lzs-stack6"><span class="lzs-cap">${cap}</span><span class="lzs-val"${color ? ` style="color:${color}"` : ''}>${esc(value)}</span><span class="lzs-muted lzs-small">${esc(note)}</span></div>`;
}
