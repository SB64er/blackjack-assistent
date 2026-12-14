// Lernzentrum › Brain (ab 0.11.0). Design: Brain.dc.html (iPad quer 1180×820), Zustand "Start (leer)".
// Yumekos Gedächtnis; Daten kommen aus brainState(). Das Gedächtnis der früheren KI (bis 0.8.0)
// wird hier bewusst NICHT angezeigt.
// Ab 0.15.0 (Yumeko Phase 4): Suche (Knowledge Retrieval), Filter nach Überprüfungszustand,
// Wissenskategorie, Verbindungen (Knowledge Connections) und Verlauf (Knowledge History) je Eintrag,
// "Analysieren" startet den Knowledge Analyzer (Zusammenhänge, Widersprüche, Integrität).
import { View } from './view-base.js';
import { esc } from '../core/dom.js';
import { lzHeader, emptyBox, bindActions, followYumeko, segmented } from './lz-common.js';
import { brainState, brainStats, brainEntry, BRAIN_AREAS, NOT_READY_TEXT, areaReady, VERIFY_FILTERS } from '../lernzentrum/bereiche.js';

const SEARCH = '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';
const memo = { area: 'knowledge', entry: 0, filter: 'all', query: '' };
const LINK_TEXT = { supports: 'bestätigt', contradicts: 'widerspricht', related: 'gehört zu', derived: 'abgeleitet von', uses: 'verwendet', corrects: 'korrigiert' };

export class BrainView extends View {
  mount() {
    this.el.className = 'screen screen-lz lzs lzs-brain';
    this.results = null;     // Suchergebnisse (Knowledge Retrieval)
    this.extra = null;       // Verbindungen + Verlauf des gewählten Eintrags
    bindActions(this, (a, id) => {
      if (a === 'area') { memo.area = id; memo.entry = 0; this.extra = null; }
      else if (a === 'entry') { memo.entry = Number(id); this.extra = null; }
      else if (a === 'vfilter') { memo.filter = id; memo.entry = 0; this.extra = null; }
      else if (a === 'analyze') { const b = this.ctx.yumeko && this.ctx.yumeko.brain; if (b) b.analyze().then(() => this.render()).catch(() => {}); }
      else if (a === 'clear') { memo.query = ''; this.results = null; }
      this.render();
    });
    this.el.addEventListener('input', (e) => {
      if (!e.target.matches('input[name="brain-q"]')) return;
      memo.query = e.target.value;
      clearTimeout(this._t);
      this._t = setTimeout(() => this._search(), 250);
    });
    followYumeko(this);
    if (memo.query) this._search();
    this.render();
  }

  destroy() { super.destroy(); clearTimeout(this._t); }

  async _search() {
    const b = this.ctx.yumeko && this.ctx.yumeko.brain;
    if (!b || !memo.query.trim()) { this.results = null; this.render(); return; }
    const q = memo.query;
    const list = await b.search(q, { limit: 200 });
    if (q !== memo.query) return;
    this.results = list.map((r) => brainEntry(r, b.constructor.kindOf));
    memo.entry = 0;
    this.extra = null;
    this.render();
    const inp = this.el.querySelector('input[name="brain-q"]');
    if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
  }

  async _loadExtra(entry) {
    const b = this.ctx.yumeko && this.ctx.yumeko.brain;
    if (!b || !entry || (this.extra && this.extra.id === entry.id) || this._loading === entry.id) return;
    this._loading = entry.id;
    try {
      const [links, hist] = await Promise.all([b.linksOf(entry.id), b.history(entry.id)]);
      const items = [];
      for (const l of links.slice(0, 12)) {
        const other = l.from === entry.id ? l.to : l.from;
        const r = await b.find(other);
        const t = r ? ((r.content && (r.content.title || r.content.name || r.content.text)) || r.id) : other;
        items.push({ type: l.type, dir: l.from === entry.id ? 'out' : 'in', title: String(t).slice(0, 120), reason: l.reason });
      }
      this.extra = { id: entry.id, links: items, more: Math.max(0, links.length - 12), journal: hist.journal.slice(0, 8), dropped: hist.dropped };
    } catch { this.extra = { id: entry.id, links: [], more: 0, journal: [], dropped: 0 }; }
    this._loading = null;
    this.render();
  }

  render() {
    const y = this.ctx.yumeko;
    const st = brainState(y);
    const n = brainStats(st, y);
    const area = BRAIN_AREAS.find((a) => a.id === memo.area) || BRAIN_AREAS[0];
    const searching = !!(this.results && memo.query.trim());
    const base = searching ? this.results : (st.entries[area.id] || []);
    const list = memo.filter === 'all' ? base : base.filter((e) => e.status === memo.filter);
    const total = n.knowledge;
    const entry = list[memo.entry] || null;
    const canUse = areaReady(y, 'brain');
    const b = y && y.brain;
    const busy = !!(b && b.live && b.live.running);
    const meta = b && b.meta;
    if (entry && (!this.extra || this.extra.id !== entry.id)) this._loadExtra(entry);
    const ae = document.activeElement;
    const typing = ae && ae.name === 'brain-q' && this.el.contains(ae) ? { s: ae.selectionStart, e: ae.selectionEnd } : null;

    this.el.innerHTML = `
      <div class="lz">
        ${lzHeader('brain', 'Brain', 'Yumekos Gedächtnis', `
          <div class="lzs-brain-tools">
            <label class="lzs-search">${SEARCH}<span class="sr-only">Wissen durchsuchen</span>
              <input type="search" name="brain-q" value="${esc(memo.query)}" placeholder="Wissen durchsuchen …" ${total && canUse ? '' : `disabled title="${esc(NOT_READY_TEXT)}"`}>
            </label>
            <button type="button" class="lzs-btn-sm" data-lzs="analyze" ${canUse && total && !busy ? '' : 'disabled'} title="Zusammenhänge, Widersprüche und Integrität prüfen">${busy ? 'Analysiert …' : 'Analysieren'}</button>
          </div>`)}
        <section class="lzs-statbar" aria-label="Brain Statistik">
          ${[['Gespeichertes Wissen', n.knowledge], ['Erfahrungen', n.experience], ['Strategien', n.strategies], ['Lernquellen', n.sources]]
            .map(([l, v]) => `<div class="lzs-statbar-item"><span class="lzs-muted">${l}</span><span class="lzs-statbar-val">${v}</span></div>`).join('')}
        </section>
        <div class="lzs-body lzs-row lzs-gap16">
          <div class="lzs-col lzs-side">
            <nav class="lzs-stack6" aria-label="Wissensbereiche">
              ${BRAIN_AREAS.map((a) => {
                const c = (st.entries[a.id] || []).length;
                const on = !searching && a.id === area.id;
                return `<button type="button" class="lzs-area" data-lzs="area" data-id="${a.id}" aria-current="${on}" style="${on ? `border-color:${a.color}` : ''}">
                  <span class="lzs-area-dot" style="background:${c ? a.color : '#4B5563'};box-shadow:${c ? `0 0 10px ${a.glow}` : 'none'}"></span>
                  <span class="lzs-area-label">${esc(a.label)}</span><span class="lzs-muted lzs-tnum">${c}</span></button>`;
              }).join('')}
            </nav>
            <section class="lzs-panel lzs-grow lzs-stack10" aria-label="Letzte Erkenntnisse">
              <span class="lzs-cap">LETZTE ERKENNTNISSE</span>
              ${st.recent.length ? st.recent.map((r) => `<div class="lzs-stack2"><span class="lzs-text-sm">${esc(r.text)}</span><span class="lzs-muted lzs-xs">${esc(r.meta)}</span></div>`).join('')
                : '<span class="lzs-muted lzs-text-sm">Noch keine Erkenntnisse.</span>'}
            </section>
          </div>
          <div class="lzs-col lzs-grow">
            <section class="lzs-net" aria-label="Wissensnetz">
              <span class="lzs-cap lzs-net-cap">WISSENSNETZ</span>
              <span class="lzs-muted lzs-small lzs-net-fill">${total ? `Gedächtnis wächst · ${total} Einträge${meta && meta.links ? ` · ${meta.links} Verbindungen` : ''}${meta && meta.lastAnalysis ? ` · analysiert ${new Date(meta.lastAnalysis).toLocaleDateString('de-CH')}` : ''}` : 'Gedächtnis leer'}</span>
              ${network(st, area.id)}
            </section>
            <section class="lzs-panel lzs-grow lzs-stack6" aria-label="Wissenseinträge">
              <div class="lzs-spread"><span class="lzs-cap">${searching ? `SUCHE „${esc(memo.query.trim())}“` : esc(area.label.toUpperCase())}</span><span class="lzs-muted lzs-small">${list.length}${base.length >= 200 ? '+' : ''} Einträge${searching ? ' · <button type="button" class="lzs-linkbtn" data-lzs="clear">Suche löschen</button>' : ''}</span></div>
              ${base.length ? segmented(VERIFY_FILTERS, memo.filter, 'vfilter', { label: 'Nach Überprüfungszustand filtern', cls: 'lzs-vfilter' }) : ''}
              <div class="lzs-entries-scroll">
              ${list.length ? list.map((e, i) => `<button type="button" class="lzs-entry" data-lzs="entry" data-id="${i}" aria-pressed="${i === memo.entry}"><span class="lzs-entry-title">${esc(e.title)}</span><span class="lzs-small" style="color:${e.ok ? '#6EE7B7' : e.status === 'conflict' ? '#FDBA74' : e.status === 'rejected' ? '#FCA5A5' : '#9AA3AE'}">${esc(shortState(e.status))}</span></button>`).join('')
                : emptyBox(searching ? 'Nichts gefunden' : (base.length ? 'Kein Eintrag mit diesem Zustand' : 'Noch kein Wissen gespeichert'), searching ? 'Andere Suchbegriffe versuchen.' : 'Das Gedächtnis füllt sich, sobald Yumeko über Karten, AI Table und Study lernt.', 'lzs-grow')}
              </div>
            </section>
          </div>
          <section class="lzs-panel lzs-detail" aria-label="Wissenseintrag">
            ${entry ? detail(entry, area, this.extra && this.extra.id === entry.id ? this.extra : null) : `
              <div class="lzs-detail-empty">
                <span class="lzs-y-empty">Y</span>
                <span class="lzs-empty-title">${total ? 'Eintrag wählen' : 'Leeres Gedächtnis'}</span>
                <span class="lzs-muted lzs-text-sm">Einzelne Wissenseinträge mit Herkunft, Datum, Überprüfung, Verbindungen und Verlauf.</span>
              </div>`}
          </section>
        </div>
      </div>`;
    if (typing) {
      const inp = this.el.querySelector('input[name="brain-q"]');
      if (inp) { inp.focus(); try { inp.setSelectionRange(typing.s, typing.e); } catch { /* egal */ } }
    }
  }
}

function shortState(s) {
  return ({ new: 'New', unverified: 'Unverified', verified: 'Verified', conflict: 'Conflict', rejected: 'Rejected', outdated: 'Veraltet' })[s] || '—';
}

// Wissensnetz als skalierbares SVG (520×284 wie im Design). Leer: gestrichelte Bereiche ohne Verbindungen.
function network(st, current) {
  const cx = 260, cy = 150;
  let links = '', nodes = '', dots = '';
  BRAIN_AREAS.forEach((a, i) => {
    const ang = -Math.PI / 2 + i * (Math.PI * 2 / BRAIN_AREAS.length);
    const x = cx + Math.cos(ang) * 172, y = cy + Math.sin(ang) * 86;
    const c = (st.entries[a.id] || []).length;
    const on = a.id === current && c > 0;
    const r = c ? Math.min(26, 12 + Math.sqrt(c) * 1.6) : 14; // ab 0.13.0 begrenzt (viele Einträge)
    const col = c ? a.color : '#3A404A';
    if (c) {
      links += `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${a.color}" stroke-width="${on ? 1.6 : 1}" stroke-opacity="${on ? 0.7 : 0.25}"/>`;
      const k = Math.min(14, Math.round(c / 4) + 2);
      for (let j = 0; j < k; j++) {
        const aa = ang + (j - k / 2) * 0.16, rr = r + 10 + (j % 3) * 7, dr = 1.6 + (j % 2);
        dots += `<circle cx="${(x + Math.cos(aa) * rr).toFixed(1)}" cy="${(y + Math.sin(aa) * rr * 0.75).toFixed(1)}" r="${dr}" fill="${a.color}" opacity="${on ? 0.9 : 0.45}"/>`;
      }
    }
    nodes += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r}" fill="#0E1015" stroke="${col}" stroke-width="${on ? 2.5 : 1.2}" ${c ? '' : 'stroke-dasharray="3 3"'}/>
      <text x="${x.toFixed(1)}" y="${(y + r + 14).toFixed(1)}" text-anchor="middle" class="lzs-net-label" fill="${c ? (on ? '#F2F4F7' : '#9AA3AE') : '#6B7280'}">${esc(a.label)}</text>`;
  });
  return `<svg class="lzs-net-svg" role="img" aria-label="${dots ? 'Wissensnetz mit sechs Bereichen' : 'Leeres Wissensnetz mit sechs Bereichen'}" viewBox="0 0 520 284" preserveAspectRatio="xMidYMid meet">
    <circle cx="${cx}" cy="${cy}" r="118" fill="none" stroke="#1C2028" stroke-dasharray="2 6"/>
    <circle cx="${cx}" cy="${cy}" r="64" fill="none" stroke="#1C2028" stroke-dasharray="2 6"/>
    ${links}${dots}${nodes}
    <circle cx="${cx}" cy="${cy}" r="22" fill="#16111A" stroke="#F472B6" stroke-width="1.5"/>
    <text x="${cx}" y="${cy + 6}" text-anchor="middle" class="lzs-net-y">Y</text>
  </svg>`;
}

function detail(e, area, extra) {
  return `
    <div class="lzs-stack8">
      <span class="lzs-cap" style="color:${area.color}">${esc(e.kind && e.kind !== '—' ? e.kind.toUpperCase() : area.label.toUpperCase())}</span>
      <span class="lzs-val lzs-val--sm">${esc(e.title)}</span>
      <span class="lzs-text-sm">${esc(e.text)}</span>
    </div>
    <div class="lzs-detail-grid">
      ${[['Quelle', e.source], ['Gelernt am', e.date], ['Überprüfung', e.verified], ['Sicherheit', e.confidence], ['Stand', `${e.revision || 1} · ${e.updated || e.date}`], ['Wissens-ID', e.id]].map(([l, v]) => `<span class="lzs-stack2"><span class="lzs-muted lzs-xs">${l}</span><b class="lzs-small">${esc(v)}</b></span>`).join('')}
    </div>
    <div class="lzs-stack10"><span class="lzs-cap">VERBINDUNGEN</span>
      ${!extra ? '<span class="lzs-muted lzs-text-sm">Wird geladen …</span>' : extra.links.length ? `<div class="lzs-links">${extra.links.map((l) => `<span class="lzs-link"><span class="${l.type === 'contradicts' ? 'is-contra' : l.type === 'supports' ? 'is-support' : ''}">${esc(l.dir === 'out' ? LINK_TEXT[l.type] || l.type : `← ${LINK_TEXT[l.type] || l.type}`)}</span><b>${esc(l.title)}</b>${l.reason ? `<span class="lzs-muted lzs-xs">${esc(l.reason)}</span>` : ''}</span>`).join('')}${extra.more ? `<span class="lzs-muted lzs-xs">+${extra.more} weitere</span>` : ''}</div>` : '<span class="lzs-muted lzs-text-sm">Keine Verbindungen (Analyse im Brain erkennt Zusammenhänge).</span>'}
    </div>
    <div class="lzs-stack10"><span class="lzs-cap">ENTWICKLUNG</span>
      ${(extra && extra.journal.length ? extra.journal.map((j) => `<span class="lzs-stack2"><span class="lzs-text-sm">${esc(j.to ? `${shortState(j.from)} → ${shortState(j.to)}` : 'Aktualisiert')}${j.reason ? ` – ${esc(j.reason)}` : ''}</span><span class="lzs-muted lzs-xs">${esc(new Date(j.at).toLocaleString('de-CH'))}</span></span>`).join('') : '')}
      ${(e.history || []).slice(-6).reverse().map((h) => `<span class="lzs-stack2"><span class="lzs-text-sm">${esc(h.text)}</span><span class="lzs-muted lzs-xs">${esc(h.when)}</span></span>`).join('')}
      ${!(e.history || []).length && !(extra && extra.journal.length) ? '<span class="lzs-muted lzs-text-sm">Noch unverändert (erster Stand).</span>' : ''}
    </div>`;
}
