// Lernzentrum › Study (ab 0.11.0). Design: Study.dc.html (iPad quer 1180×820).
// Ab 0.14.0 (Yumeko Phase 3) mit der Study Learning Engine verbunden: Lernmaterial hinzufügen
// (YouTube mit Transkript, Video mit Transkript, Dokument, Text), Lernprozess mit Start/Pause/
// Stop/Fortsetzen und Warteschlange, Learning Library mit Details, Learning Insights.
// Alle Anzeigen kommen aus studyState() und damit aus tatsächlich gespeicherten Daten.
//
// Damit Eingaben beim Lernen nicht verloren gehen (die Seite wird bei jeder Änderung neu
// gezeichnet), wird der Bereich "Lernmaterial hinzufügen" nur neu aufgebaut, wenn sich an ihm
// selbst etwas ändert.
import { View } from './view-base.js';
import { esc } from '../core/dom.js';
import { lzHeader, segmented, bar, emptyBox, offAttr, followYumeko } from './lz-common.js';
import { studyState, studyStats, STUDY_TYPES, STUDY_FILTERS, INSIGHT_FILTERS, areaReady, NOT_READY_TEXT, formatLearnTime } from '../lernzentrum/bereiche.js';
import { DOC_ACCEPT, TRANSCRIPT_ACCEPT } from '../yumeko-agent/study/extractors.js';
import { STEPS, VIDEO_CAPABILITIES } from '../yumeko-agent/study/study-model.js';
import { STATE_INFO } from '../yumeko-agent/state-manager.js';

const TYPE_ICONS = {
  yt: '<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="4"/><path d="m10 9 5 3-5 3z"/></svg>',
  vid: '<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="6" width="14" height="12" rx="2"/><path d="m16 10 6-3v10l-6-3"/></svg>',
  doc: '<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/></svg>',
  txt: '<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7V5h16v2"/><path d="M12 5v14"/><path d="M9 19h6"/></svg>'
};
const STEP_NO = Object.fromEntries(STEPS.map((s, i) => [s.id, i + 1]));
const MAX_INSIGHTS = 80;

// Zustand pro App-Sitzung (bleibt beim Wechsel zwischen den Lernbereichen erhalten)
const memo = {
  add: 'yt', filter: 'all', ifilter: 'all', open: null, openInsight: null,
  values: { url: '', transcript: '', text: '' },
  files: { doc: null, vid: null, tr: null },
  attach: null, busy: false, msg: null
};

/** Dauer und Auflösung einer Videodatei lokal lesen (ohne Hochladen). */
function videoInfo(file) {
  return new Promise((resolve) => {
    let url = null;
    const done = (info) => { if (url) URL.revokeObjectURL(url); resolve(info); };
    try {
      const v = document.createElement('video');
      v.preload = 'metadata';
      v.muted = true;
      const t = setTimeout(() => done({}), 5000);
      v.onloadedmetadata = () => { clearTimeout(t); done({ duration: v.duration, width: v.videoWidth, height: v.videoHeight }); };
      v.onerror = () => { clearTimeout(t); done({}); };
      url = URL.createObjectURL(file);
      v.src = url;
    } catch { done({}); }
  });
}

export class StudyView extends View {
  mount() {
    this.el.className = 'screen screen-lz lzs lzs-study';
    this._addKey = null;
    this.el.addEventListener('click', (e) => this._click(e));
    this.el.addEventListener('input', (e) => {
      const k = e.target && e.target.dataset && e.target.dataset.val;
      if (k) memo.values[k] = e.target.value;
    });
    this.el.addEventListener('change', (e) => this._file(e));
    followYumeko(this);
    if (this.ctx.yumeko && this.ctx.yumeko.studyLearning) this.listen(this.ctx.yumeko.studyLearning, 'change', () => this.render());
    this.render();
  }

  get sl() { return this.ctx.yumeko && this.ctx.yumeko.studyLearning; }

  _say(tone, text) { memo.msg = text ? { tone, text } : null; this.render(); }

  async _do(fn, okText) {
    try {
      const r = await fn();
      if (okText) this._say('ok', typeof okText === 'function' ? okText(r) : okText);
      else this.render();
    } catch (err) {
      this._say('warn', err && err.message ? err.message : String(err));
    }
  }

  _file(e) {
    const inp = e.target;
    if (!inp || inp.type !== 'file' || !inp.dataset.file) return;
    memo.files[inp.dataset.file] = inp.files && inp.files[0] ? inp.files[0] : null;
    memo.msg = null;
    this._addKey = null;
    this.render();
  }

  _click(e) {
    const b = e.target.closest('[data-lzs]');
    if (!b || b.disabled) return;
    const a = b.dataset.lzs, id = b.dataset.id;
    const sl = this.sl;
    if (a === 'add') { memo.add = id; memo.msg = null; memo.attach = null; this.render(); return; }
    if (a === 'filter') { memo.filter = id; this.render(); return; }
    if (a === 'ifilter') { memo.ifilter = id; this.render(); return; }
    if (a === 'src') { memo.open = memo.open === id ? null : id; this.render(); return; }
    if (a === 'ins') { memo.openInsight = memo.openInsight === id ? null : id; this.render(); return; }
    if (!sl) return;
    if (a === 'submit') { this._submit(); return; }
    if (a === 'cancel-attach') { memo.attach = null; memo.msg = null; this.render(); return; }
    if (a === 'auto') { this._do(() => sl.setAutoLearn(b.getAttribute('aria-checked') !== 'true')); return; }
    if (a === 'start') { this._do(() => sl.start(), (n) => (n ? null : 'Kein offenes Lernmaterial mit Text in der Bibliothek.')); return; }
    if (a === 'pause') { this._do(() => sl.pause()); return; }
    if (a === 'stop') { this._do(() => sl.stop(), 'Gestoppt. Bereits gespeicherte Erkenntnisse bleiben im Brain.'); return; }
    if (a === 'learn') { this._do(() => sl.enqueue(id), 'In die Warteschlange gestellt.'); return; }
    if (a === 'repeat') { this._do(() => sl.enqueue(id, { repeat: true }), 'Wird erneut gelernt (Repeat Study).'); return; }
    if (a === 'remove') { this._do(() => sl.removeSource(id), 'Lernmaterial entfernt.'); memo.open = null; return; }
    if (a === 'attach') {
      const src = sl.sources.get(id);
      memo.attach = id;
      memo.add = src && src.content.type === 'vid' ? 'vid' : 'yt';
      memo.values.transcript = '';
      memo.files.tr = null;
      memo.msg = null;
      this.render();
    }
  }

  async _submit() {
    const sl = this.sl;
    if (memo.busy) return;
    const v = memo.values, f = memo.files;
    memo.busy = true;
    memo.msg = { tone: 'info', text: 'Wird eingelesen …' };
    this.render();
    try {
      let rec;
      if (memo.attach) {
        rec = await sl.attachTranscript(memo.attach, { text: v.transcript, file: f.tr });
        memo.attach = null;
      } else if (memo.add === 'txt') {
        rec = await sl.addText({ text: v.text });
        v.text = '';
      } else if (memo.add === 'doc') {
        rec = await sl.addFile(f.doc, { onProgress: (p, n) => { memo.msg = { tone: 'info', text: `PDF wird gelesen … Seite ${p} von ${n}` }; this._addKey = null; this.render(); } });
        f.doc = null;
      } else if (memo.add === 'yt') {
        rec = await sl.addYouTube({ url: v.url, transcript: v.transcript, transcriptFile: f.tr });
        v.url = ''; v.transcript = ''; f.tr = null;
      } else if (memo.add === 'vid') {
        if (!f.vid) throw new Error('Bitte ein Video auswählen.');
        const info = await videoInfo(f.vid);
        rec = await sl.addVideo({ file: f.vid, info, transcript: v.transcript, transcriptFile: f.tr });
        f.vid = null; f.tr = null; v.transcript = '';
      }
      const c = rec && rec.content;
      memo.busy = false;
      memo.open = rec ? rec.id : memo.open;
      this._say(c && c.hasText ? 'ok' : 'warn', c && c.hasText
        ? `„${c.title}“ hinzugefügt (${c.extract.chars.toLocaleString('de-CH')} Zeichen).${sl.meta.autoLearn ? ' Yumeko lernt automatisch.' : ' Mit Start lernen.'}`
        : `„${c ? c.title : 'Lernmaterial'}“ hinzugefügt – ${c && c.waiting ? c.waiting : 'noch ohne Text.'}`);
    } catch (err) {
      memo.busy = false;
      this._say('warn', err && err.message ? err.message : String(err));
    }
  }

  // ---------- Darstellung ----------

  render() {
    const ready = areaReady(this.ctx.yumeko, 'study') && !!(this.sl && this.sl.loaded);
    const st = studyState(this.ctx.yumeko);
    const n = studyStats(st);
    if (!this.el.querySelector('.lz')) {
      this.el.innerHTML = `
        <div class="lz">
          <div data-part="head"></div>
          <section class="lzs-statbar" aria-label="Statistik" data-part="stats"></section>
          <div class="lzs-body lzs-row lzs-gap16">
            <div class="lzs-col lzs-side-wide">
              <section class="lzs-panel lzs-stack12" aria-label="Lernmaterial hinzufügen" data-part="add"></section>
              <section class="lzs-panel lzs-grow lzs-stack12" aria-label="Lernprozess" data-part="run"></section>
            </div>
            <div class="lzs-col lzs-grow">
              <section class="lzs-panel lzs-grow-135 lzs-stack10" aria-label="Learning Library" data-part="lib"></section>
              <section class="lzs-panel lzs-grow lzs-stack10" aria-label="Learning Insights" data-part="ins"></section>
            </div>
          </div>
        </div>`;
      this._addKey = null;
    }
    const part = (p) => this.el.querySelector(`[data-part="${p}"]`);
    const set = (p, html) => { const el = part(p); if (el && el.innerHTML !== html) el.innerHTML = html; };
    const off = offAttr(ready, NOT_READY_TEXT);

    set('head', lzHeader('study', 'Study', 'Lernmaterial für Yumeko', `
      <button type="button" class="lzs-switch" role="switch" data-lzs="auto" aria-checked="${st.autoLearn}" ${off}>
        Automatisch lernen<span class="lzs-switch-track"><span></span></span>
      </button>`));
    set('stats', [['Lernquellen', n.sources, '#F2F4F7'], ['Verarbeitet', n.done, '#6EE7B7'], ['Offen', n.open, '#C5CBD3'], ['Erkenntnisse', n.insights, '#DDD6FE']]
      .map(([l, v, c]) => `<div class="lzs-statbar-item"><span class="lzs-muted">${l}</span><span class="lzs-statbar-val" style="color:${c}">${v}</span></div>`).join(''));

    // Lernmaterial hinzufügen: nur neu aufbauen, wenn sich hier etwas ändert
    const addKey = JSON.stringify([ready, memo.add, memo.attach, memo.busy, memo.msg, Object.entries(memo.files).map(([k, f]) => (f ? `${k}:${f.name}` : ''))]);
    if (addKey !== this._addKey) {
      this._addKey = addKey;
      part('add').innerHTML = this._addHtml(ready, off, st);
    }
    set('run', this._runHtml(ready, off, st, n));
    set('lib', this._libHtml(ready, st));
    set('ins', this._insHtml(st, n));
  }

  _addHtml(ready, off, st) {
    const v = memo.values, f = memo.files;
    const dis = memo.busy ? 'disabled' : '';
    const attachSrc = memo.attach && st.sources.find((s) => s.id === memo.attach);
    const fileBtn = (key, accept, label, extra = '') => `<label class="lzs-filebtn ${ready ? '' : 'is-off'}">${f[key] ? `<b>${esc(f[key].name)}</b>` : esc(label)}<input type="file" class="lzs-file" data-file="${key}" accept="${accept}" ${ready && !memo.busy ? '' : 'disabled'} ${extra}></label>`;
    const transcript = `<div class="lzs-trrow"><textarea rows="1" class="lzs-input lzs-textarea lzs-textarea--sm" data-val="transcript" aria-label="Transkript" placeholder="Transkript${memo.attach ? " einfügen" : " (optional)"}" ${off} ${dis}>${esc(v.transcript)}</textarea>${fileBtn('tr', TRANSCRIPT_ACCEPT, 'Datei', 'aria-label="Transkript- oder Untertiteldatei (.txt, .srt, .vtt)"')}</div>`;
    let input;
    if (memo.attach) {
      input = `<div class="lzs-attach"><span class="lzs-small">Transkript für <b>${esc(attachSrc ? attachSrc.title : '')}</b></span><button type="button" class="lzs-linkbtn" data-lzs="cancel-attach">Abbrechen</button></div>${transcript}`;
    } else if (memo.add === 'yt') {
      input = `<label class="lzs-field"><span class="lzs-muted lzs-small">YouTube-Link</span><input type="url" class="lzs-input" data-val="url" value="${esc(v.url)}" placeholder="https://youtube.com/…" ${off} ${dis}></label>${transcript}`;
    } else if (memo.add === 'vid') {
      input = `<label class="lzs-drop ${ready ? 'is-on' : ''}"><span>${f.vid ? esc(f.vid.name) : 'Video auswählen'}</span><span class="lzs-muted lzs-small">MP4 oder MOV · wird nicht hochgeladen</span><input type="file" class="lzs-file" data-file="vid" accept="video/*,.mp4,.mov,.m4v" ${ready && !memo.busy ? '' : 'disabled'}></label>
        ${fileBtn('tr', TRANSCRIPT_ACCEPT, 'Transkript-/Untertiteldatei (optional)', 'aria-label="Transkript- oder Untertiteldatei"')}
        <span class="lzs-muted lzs-xs">${VIDEO_CAPABILITIES.filter((c) => !c.available).map((c) => `${esc(c.label.split(' (')[0])}: noch nicht verfügbar`).join(' · ')}</span>`;
    } else if (memo.add === 'doc') {
      input = `<label class="lzs-drop ${ready ? 'is-on' : ''}"><span>${f.doc ? esc(f.doc.name) : 'Dokument auswählen'}</span><span class="lzs-muted lzs-small">PDF, Word (.docx) oder Text</span><input type="file" class="lzs-file" data-file="doc" accept="${DOC_ACCEPT}" ${ready && !memo.busy ? '' : 'disabled'}></label>`;
    } else {
      input = `<label class="lzs-field"><span class="lzs-muted lzs-small">Yumeko etwas beibringen</span><textarea rows="2" class="lzs-input lzs-textarea" data-val="text" placeholder="Text eingeben …" ${off} ${dis}>${esc(v.text)}</textarea></label>
        <span class="lzs-muted lzs-xs">Wird mit Herkunft gespeichert und gilt nicht automatisch als überprüft.</span>`;
    }
    const msg = memo.msg ? `<span class="lzs-msg is-${memo.msg.tone}" role="status">${esc(memo.msg.text)}</span>` : (ready ? '' : `<span class="lzs-muted lzs-small">${esc(NOT_READY_TEXT)}</span>`);
    return `
      <span class="lzs-cap">LERNMATERIAL HINZUFÜGEN</span>
      <div class="lzs-addtypes">
        ${STUDY_TYPES.map((t) => `<button type="button" class="lzs-addtype" data-lzs="add" data-id="${t.id}" aria-pressed="${!memo.attach && t.id === memo.add}" ${memo.busy || memo.attach ? 'disabled' : ''}>${TYPE_ICONS[t.id]}${esc(t.label)}</button>`).join('')}
      </div>
      ${input}
      <button type="button" class="lzs-btn" data-lzs="submit" ${off} ${dis}>${memo.busy ? 'Wird eingelesen …' : memo.attach ? 'Transkript hinzufügen' : 'Zur Bibliothek hinzufügen'}</button>
      ${msg}`;
  }

  _runHtml(ready, off, st, n) {
    const runText = st.running === 'run' ? 'Lernt gerade' : (st.running === 'pause' ? 'Pausiert' : 'Gestoppt');
    const runDot = st.running === 'run' ? '#A78BFA' : (st.running === 'pause' ? '#FACC15' : '#6B7280');
    const cur = st.current;
    const paused = st.running === 'pause';
    const busy = st.running === 'run';
    const activity = cur ? (cur.step ? `Schritt ${STEP_NO[cur.step]}/${STEPS.length}: ${cur.activity}${cur.chunks > 1 ? ` · Abschnitt ${Math.min(cur.chunk + 1, cur.chunks)} von ${cur.chunks}` : ''}` : cur.activity) : '—';
    const agent = st.agentState && STATE_INFO[st.agentState.state] ? STATE_INFO[st.agentState.state].label : 'Idle';
    const startOff = ready && !busy ? '' : 'disabled';
    return `
      <div class="lzs-spread"><span class="lzs-cap">LERNPROZESS</span><span class="lzs-run lzs-small"><span class="lzs-dot" style="background:${runDot}"></span>${runText}</span></div>
      <div class="lzs-stack6">
        <span class="lzs-val lzs-val--sm lzs-ellipsis">${cur ? esc(cur.title) : 'Kein Lernmaterial in Arbeit'}</span>
        <span class="lzs-muted lzs-small">${cur ? esc(`${cur.kind} · ${activity}`) : '—'}</span>
        ${bar(cur ? cur.progress : 0, '#A78BFA')}
        <span class="lzs-muted lzs-small">${cur ? cur.progress : 0} % verarbeitet</span>
      </div>
      <div class="lzs-ctrl3">
        <button type="button" class="lzs-btn lzs-btn--sm" data-lzs="start" ${startOff}>${paused ? 'Fortsetzen' : 'Start'}</button>
        <button type="button" class="lzs-btn lzs-btn--sm" data-lzs="pause" ${ready && busy ? '' : 'disabled'}>Pause</button>
        <button type="button" class="lzs-btn lzs-btn--sm" data-lzs="stop" ${ready && (busy || paused) ? '' : 'disabled'}>Stop</button>
      </div>
      <span class="lzs-muted lzs-xs lzs-runstats">Überprüft ${n.verified} · Widersprüche ${n.conflicts} · Abgelehnt ${n.rejected} · Lernzeit ${formatLearnTime(n.learnMs)} · ${esc(agent)}</span>
      <div class="lzs-stack8 lzs-divider lzs-queuebox">
        <span class="lzs-muted lzs-small">Warteschlange</span>
        ${st.queue.length ? st.queue.map((q, i) => `<span class="lzs-queue"><span class="lzs-queue-n">${i + 1}</span><span class="lzs-ellipsis">${esc(q.title)}</span>${q.status === 'paused' ? '<span class="lzs-muted lzs-xs">pausiert</span>' : ''}</span>`).join('') : '<span class="lzs-muted lzs-text-sm">Leer</span>'}
      </div>`;
  }

  _libHtml(ready, st) {
    const lib = st.sources.filter((s) => memo.filter === 'all' || s.group === memo.filter);
    const row = (l) => {
      const open = memo.open === l.id;
      const busy = ['queued', 'running', 'paused'].includes(l.status);
      const acts = [];
      if (ready && l.hasText && !busy && (l.status === 'open' || l.status === 'error')) acts.push(`<button type="button" class="lzs-btn lzs-btn--xs" data-lzs="learn" data-id="${l.id}">Lernen</button>`);
      if (ready && l.hasText && !busy && l.status === 'done') acts.push(`<button type="button" class="lzs-btn lzs-btn--xs" data-lzs="repeat" data-id="${l.id}">Erneut lernen</button>`);
      if (ready && !busy && (l.type === 'yt' || l.type === 'vid')) acts.push(`<button type="button" class="lzs-btn lzs-btn--xs" data-lzs="attach" data-id="${l.id}">${l.hasText ? 'Transkript ersetzen' : 'Transkript hinzufügen'}</button>`);
      const url = (l.details.find(([k]) => k === 'YouTube-Link') || [])[1];
      if (url && /^https:\/\/www\.youtube\.com\/watch\?v=[\w-]{11}$/.test(url)) acts.push(`<a class="lzs-btn lzs-btn--xs" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Video öffnen</a>`);
      if (ready && !busy && !l.insightsTotal) acts.push(`<button type="button" class="lzs-btn lzs-btn--xs lzs-btn--quiet" data-lzs="remove" data-id="${l.id}">Entfernen</button>`);
      return `<div class="lzs-libitem${open ? ' is-open' : ''}">
        <button type="button" class="lzs-lib" data-lzs="src" data-id="${l.id}" aria-expanded="${open}"><span class="lzs-tag">${esc(l.tag)}</span><span class="lzs-lib-text"><span class="lzs-lib-title">${esc(l.title)}</span><span class="lzs-muted lzs-small">${esc(l.meta)}</span></span>${busy && l.progress ? `<span class="lzs-muted lzs-xs">${l.progress} %</span>` : ''}<span class="lzs-status ${l.statusCls}">${esc(l.statusLabel)}</span></button>
        ${open ? `<div class="lzs-srcdetail">
          ${l.waiting ? `<span class="lzs-msg is-warn">${esc(l.waiting)}</span>` : ''}
          <dl class="lzs-dl">${l.details.map(([k, val]) => `<dt>${esc(k)}</dt><dd>${esc(val)}</dd>`).join('')}</dl>
          ${l.analysis ? `<span class="lzs-muted lzs-xs">Analyse: Text ${l.analysis.text ? 'ja' : 'nein (kein Transkript)'} · Audio nein (nicht verfügbar) · Bild nein (nicht verfügbar)</span>` : ''}
          ${acts.length ? `<div class="lzs-acts">${acts.join('')}</div>` : ''}
        </div>` : ''}
      </div>`;
    };
    return `
      <div class="lzs-spread"><span class="lzs-cap">LEARNING LIBRARY</span>${segmented(STUDY_FILTERS, memo.filter, 'filter', { label: 'Filter', cls: 'lzs-seg--sm' })}</div>
      ${lib.length ? `<div class="lzs-list">${lib.map(row).join('')}</div>`
        : emptyBox(st.sources.length ? 'Kein Lernmaterial in diesem Filter' : 'Noch kein Lernmaterial', st.sources.length ? '' : 'Hier erscheinen YouTube-Links, Videos, Dokumente und Texte, aus denen Yumeko lernt.', 'lzs-grow')}`;
  }

  _insHtml(st, n) {
    const f = memo.ifilter;
    const list = st.insights.filter((i) => f === 'all'
      || (f === 'new' && (i.status === 'new' || (!i.known && i.status !== 'rejected')))
      || (f === 'known' && (i.known || i.cardKnown))
      || (f === 'conflict' && (i.status === 'conflict' || i.conflicts > 0))
      || (f === 'check' && ['new', 'unverified', 'conflict'].includes(i.status)));
    const item = (i) => {
      const open = memo.openInsight === i.id;
      const tags = [i.known ? `${i.sources} Quellen` : null, i.cardKnown ? 'Kartenwissen' : null, i.viaModel ? 'Sprachmodell' : null].filter(Boolean);
      return `<div class="lzs-insitem${open ? ' is-open' : ''}">
        <button type="button" class="lzs-insight" data-lzs="ins" data-id="${i.id}" aria-expanded="${open}"><span class="lzs-insight-dot"></span><span class="lzs-lib-text"><span class="lzs-ins-text">${esc(i.text)}</span><span class="lzs-muted lzs-small">Quelle: ${esc(i.source)}${i.ref ? ` · ${esc(i.ref)}` : ''} · ${esc(i.category)}${tags.length ? ` · ${esc(tags.join(' · '))}` : ''}</span></span><span class="lzs-status ${i.statusCls}">${esc(i.statusLabel)}</span></button>
        ${open ? `<div class="lzs-srcdetail"><dl class="lzs-dl">
          <dt>Wissens-ID</dt><dd>${esc(i.id)}</dd>
          <dt>Kategorie</dt><dd>${esc(i.category)}</dd>
          <dt>Art</dt><dd>${esc(i.kind)} · ${esc(i.basis)}</dd>
          ${i.excerpt ? `<dt>Textstelle</dt><dd>„${esc(i.excerpt)}“</dd>` : ''}
          <dt>Überprüfung</dt><dd>${esc(i.statusLabel)}${i.check ? ` – ${esc(i.check)}` : ''}</dd>
          <dt>Quellen</dt><dd>${i.sources}${i.known ? ' (bereits bekannt – mehrfaches Vorkommen gilt nicht als Bestätigung)' : ''}</dd>
          ${i.conflicts ? `<dt>Widersprüche</dt><dd>${i.conflicts} Eintrag/Einträge widersprechen – zur späteren Prüfung gespeichert</dd>` : ''}
          <dt>Gespeichert</dt><dd>Im Brain</dd></dl></div>` : ''}
      </div>`;
    };
    const head = n.insights ? `${n.insights} Erkenntnisse · ${n.inBrain} im Brain · ${n.toCheck} zu prüfen` : '0 Erkenntnisse · 0 im Brain';
    return `
      <div class="lzs-spread"><span class="lzs-cap">LEARNING INSIGHTS</span><span class="lzs-muted lzs-small">${head}</span></div>
      ${st.insights.length ? `${segmented(INSIGHT_FILTERS, f, 'ifilter', { label: 'Erkenntnisse filtern', cls: 'lzs-seg--sm lzs-seg--fit' })}
        <div class="lzs-list">${list.length ? list.slice(0, MAX_INSIGHTS).map(item).join('') + (list.length > MAX_INSIGHTS ? `<span class="lzs-muted lzs-xs">… und ${list.length - MAX_INSIGHTS} weitere (alle im Brain)</span>` : '') : '<span class="lzs-muted lzs-text-sm">Keine Erkenntnisse in diesem Filter.</span>'}</div>`
        : emptyBox('Noch keine Erkenntnisse', 'Yumeko hat noch nichts aus Lernmaterial gelernt.', 'lzs-grow')}`;
  }
}
