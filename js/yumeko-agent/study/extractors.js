// Yumeko › Study Learning Engine › Inhalte extrahieren (Phase 3).
//
// Wandelt Lernmaterial in Textabschnitte { text, ref } um. ref = Herkunft im Material
// (Seite, Absatz, Zeitstempel), damit jede Erkenntnis auf ihre Stelle zurückführbar bleibt.
// Unterstützt (alles lokal im Browser, kostenlos):
//   - Text: .txt, .md, .csv, .html/.htm (Text ohne Markup)
//   - Untertitel/Transkripte: .srt, .vtt, YouTube-Transkript (kopiert, mit Zeitstempeln)
//   - PDF: mit pdf.js (Mozilla, Apache-2.0, im Ordner vendor/pdfjs, nur bei Bedarf geladen)
//   - Word: .docx (ZIP + XML, entpackt mit der eingebauten DecompressionStream des Browsers)
// Nicht unterstützt (ehrliche Fehlermeldung): gescannte PDFs ohne Textebene (keine lokale
// Texterkennung/OCR), altes Word-Format .doc, Bilder, passwortgeschützte PDFs.
import { cleanText } from './text-analysis.js';
import { MAX_TEXT_CHARS } from './study-model.js';

export class ExtractError extends Error {
  constructor(message, code) { super(message); this.name = 'ExtractError'; this.code = code; }
}

export const DOC_ACCEPT = '.pdf,.docx,.txt,.md,.markdown,.csv,.srt,.vtt,.html,.htm,application/pdf,text/plain';
export const TRANSCRIPT_ACCEPT = '.txt,.srt,.vtt,.md,text/plain';
export const MAX_FILE_BYTES = 40 * 1024 * 1024;
const MIN_PDF_CHARS = 40;          // weniger Text in einem PDF = vermutlich gescannt

/** Dateityp aus Name/MIME. */
export function fileKind(name = '', type = '') {
  const ext = (String(name).toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1] || '';
  if (ext === 'pdf' || type === 'application/pdf') return 'pdf';
  if (ext === 'docx') return 'docx';
  if (ext === 'doc') return 'doc';
  if (ext === 'srt') return 'srt';
  if (ext === 'vtt') return 'vtt';
  if (ext === 'html' || ext === 'htm') return 'html';
  if (['txt', 'md', 'markdown', 'csv', 'text'].includes(ext) || /^text\//.test(type)) return 'txt';
  if (/^video\//.test(type) || ['mp4', 'mov', 'm4v', 'webm'].includes(ext)) return 'video';
  if (/^audio\//.test(type) || ['mp3', 'm4a', 'wav', 'aac'].includes(ext)) return 'audio';
  if (/^image\//.test(type)) return 'image';
  return ext || 'unbekannt';
}

/** Zeitstempel "00:01:23,456" / "1:23" -> Sekunden. */
export function parseTimestamp(s) {
  const m = /^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:[.,]\d+)?$/.exec(String(s).trim());
  if (!m) return null;
  return Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}
export function fmtTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '';
  const s = Math.floor(sec % 60), m = Math.floor(sec / 60) % 60, h = Math.floor(sec / 3600);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

/** Text in Abschnitte (Absätze) mit Verweis "Absatz n" zerlegen; kleine Absätze werden zusammengefasst. */
export function textSegments(text, label = 'Absatz') {
  const parts = cleanText(text).split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const out = [];
  let buf = [], start = 1;
  parts.forEach((p, i) => {
    buf.push(p);
    if (buf.join(' ').length > 600 || i === parts.length - 1) {
      out.push({ text: buf.join('\n\n'), ref: buf.length > 1 ? `${label} ${start}–${i + 1}` : `${label} ${i + 1}` });
      buf = []; start = i + 2;
    }
  });
  if (!out.length && cleanText(text)) out.push({ text: cleanText(text), ref: `${label} 1` });
  return out;
}

/**
 * Untertitel (SRT/VTT) oder kopiertes YouTube-Transkript mit Zeitstempeln in Abschnitte
 * (~45 s) mit Zeitstempel zerlegen. Ohne Zeitstempel: wie normaler Text.
 */
export function transcriptSegments(text) {
  const lines = cleanText(text).split('\n');
  const cues = [];
  let cur = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || /^WEBVTT/.test(line) || /^NOTE\b/.test(line) || /^\d+$/.test(line)) continue;
    const arrow = /^(\d{1,2}:)?\d{1,2}:\d{2}[.,]?\d*\s*-->\s*/.exec(line);
    if (arrow) { cur = { t: parseTimestamp(line.split('-->')[0].trim()), text: [] }; cues.push(cur); continue; }
    // YouTube-Transkript: "1:23" allein auf einer Zeile oder "1:23 Text"
    const yt = /^((?:\d{1,2}:)?\d{1,2}:\d{2})(?:\s+(.*))?$/.exec(line);
    if (yt) { cur = { t: parseTimestamp(yt[1]), text: yt[2] ? [yt[2]] : [] }; cues.push(cur); continue; }
    const clean = line.replace(/<[^>]+>/g, '').replace(/\{[^}]+\}/g, '').trim();
    if (!clean) continue;
    if (!cur) { cur = { t: null, text: [] }; cues.push(cur); }
    cur.text.push(clean);
  }
  const timed = cues.filter((c) => c.t != null).length;
  if (!timed) return textSegments(text);
  const out = [];
  let group = null;
  for (const c of cues) {
    const words = c.text.join(' ').trim();
    if (!words) continue;
    if (!group || (c.t != null && group.t != null && c.t - group.t > 20)) {
      group = { t: c.t, text: [] };
      out.push(group);
    }
    // doppelte Zeilen (automatische Untertitel wiederholen Text) überspringen
    if (group.text[group.text.length - 1] !== words) group.text.push(words);
  }
  return out.map((g) => ({ text: g.text.join(' '), ref: g.t != null ? fmtTime(g.t) : null, t: g.t }));
}

/** HTML -> Text (ohne Skripte; nichts wird ausgeführt). */
export function htmlToText(html) {
  return String(html)
    .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|h[1-6]|li|tr|br|section|article)>/gi, '\n\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

/** Gesamtlänge begrenzen (Speicher). */
export function limitSegments(segments, max = MAX_TEXT_CHARS) {
  let total = 0;
  const out = [];
  for (const s of segments) {
    if (total + s.text.length > max) {
      const rest = max - total;
      if (rest > 200) out.push({ ...s, text: s.text.slice(0, rest) });
      return { segments: out, truncated: true, chars: max };
    }
    total += s.text.length;
    out.push(s);
  }
  return { segments: out, truncated: false, chars: total };
}

// ---------- DOCX (ZIP) ----------

/** Eine Datei aus einem ZIP-Archiv lesen (nur "stored" und "deflate"). */
export async function unzipEntry(buffer, wanted) {
  const u8 = new Uint8Array(buffer);
  const dv = new DataView(buffer instanceof ArrayBuffer ? buffer : u8.buffer, u8.byteOffset, u8.byteLength);
  // Ende des zentralen Verzeichnisses suchen
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 66000); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new ExtractError('Die Datei ist kein gültiges Word-Dokument (.docx).', 'zip');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  for (let n = 0; n < count && p + 46 <= u8.length; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commLen;
    if (name !== wanted) continue;
    const lNameLen = dv.getUint16(local + 26, true), lExtraLen = dv.getUint16(local + 28, true);
    const data = u8.subarray(local + 30 + lNameLen + lExtraLen, local + 30 + lNameLen + lExtraLen + csize);
    if (method === 0) return new TextDecoder().decode(data);
    if (method !== 8) throw new ExtractError('Dieses Word-Dokument ist mit einem nicht unterstützten Verfahren komprimiert.', 'zip-method');
    if (typeof DecompressionStream !== 'function') throw new ExtractError('Dieser Browser kann Word-Dokumente nicht entpacken (DecompressionStream fehlt). Bitte als PDF oder Text speichern.', 'no-inflate');
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Response(stream).text();
  }
  throw new ExtractError('Im Word-Dokument wurde kein Text gefunden.', 'docx-empty');
}

/** Text aus word/document.xml (Absätze). */
export function docxXmlToText(xml) {
  return String(xml)
    .replace(/<w:tab\/>/g, ' ')
    .replace(/<w:br\/>/g, '\n')
    .replace(/<\/w:p>/g, '\n\n')
    .replace(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g, '\u0001$1\u0002')
    .replace(/<[^>]+>/g, '')
    .replace(/[\u0001\u0002]/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
}

// ---------- PDF (pdf.js, nur bei Bedarf geladen) ----------
let pdfjsP = null;
async function loadPdfJs() {
  if (!pdfjsP) {
    const base = new URL('../../../vendor/pdfjs/', import.meta.url);
    pdfjsP = import(new URL('pdf.min.js', base).href).then((lib) => {
      lib.GlobalWorkerOptions.workerSrc = new URL('pdf.worker.min.js', base).href;
      return lib;
    }).catch((err) => { pdfjsP = null; throw new ExtractError(`PDF-Leser konnte nicht geladen werden (offline?): ${err.message || err}`, 'pdfjs'); });
  }
  return pdfjsP;
}

/** PDF -> Abschnitte je Seite. onProgress(seite, seiten). */
export async function pdfSegments(buffer, { onProgress = () => {}, signal = null } = {}) {
  const lib = await loadPdfJs();
  let doc;
  try {
    doc = await lib.getDocument({ data: new Uint8Array(buffer), isEvalSupported: false, useSystemFonts: true, disableFontFace: true }).promise;
  } catch (err) {
    if (err && err.name === 'PasswordException') throw new ExtractError('Das PDF ist passwortgeschützt und kann nicht gelesen werden.', 'pdf-password');
    throw new ExtractError('Das PDF ist beschädigt oder kein gültiges PDF.', 'pdf-invalid');
  }
  const segments = [];
  let chars = 0;
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      if (signal && signal.aborted) throw new ExtractError('Abgebrochen.', 'aborted');
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      let text = '';
      for (const it of tc.items) {
        if (!('str' in it)) continue;
        text += it.str + (it.hasEOL ? '\n' : ' ');
      }
      page.cleanup();
      text = cleanText(text.replace(/-\n(\p{Ll})/gu, '$1'));
      chars += text.length;
      if (text) segments.push({ text, ref: `Seite ${i}` });
      onProgress(i, doc.numPages);
      if (chars > MAX_TEXT_CHARS) break;
    }
  } finally {
    try { await doc.destroy(); } catch { /* egal */ }
  }
  const pages = doc.numPages;
  if (chars < MIN_PDF_CHARS) {
    throw new ExtractError(`Dieses PDF (${pages} Seite${pages === 1 ? '' : 'n'}) enthält keinen lesbaren Text – vermutlich eingescannt. Eine lokale Texterkennung (OCR) ist auf dem iPad noch nicht verfügbar. Bitte eine Textversion verwenden.`, 'pdf-scanned');
  }
  return { segments, pages };
}

/**
 * Eine Datei einlesen.
 * @param {File|Blob & {name?:string}} file
 * @returns {Promise<{ segments, method, pages?, chars, truncated, kind }>}
 */
export async function extractFile(file, { onProgress = () => {}, transcript = false } = {}) {
  if (!file) throw new ExtractError('Keine Datei ausgewählt.', 'none');
  const name = file.name || 'Datei';
  if (file.size > MAX_FILE_BYTES) throw new ExtractError(`Die Datei ist zu gross (${Math.round(file.size / 1048576)} MB, höchstens ${MAX_FILE_BYTES / 1048576} MB).`, 'too-big');
  if (!file.size) throw new ExtractError('Die Datei ist leer.', 'empty');
  const kind = fileKind(name, file.type);
  let segments, method, pages = null;
  if (kind === 'pdf') {
    ({ segments, pages } = await pdfSegments(await file.arrayBuffer(), { onProgress }));
    method = 'PDF-Textebene (pdf.js)';
  } else if (kind === 'docx') {
    const xml = await unzipEntry(await file.arrayBuffer(), 'word/document.xml');
    segments = textSegments(docxXmlToText(xml));
    method = 'Word-Dokument (.docx)';
  } else if (kind === 'srt' || kind === 'vtt' || (transcript && kind === 'txt')) {
    segments = transcriptSegments(await file.text());
    method = kind === 'txt' ? 'Transkript (Text)' : `Untertitel (.${kind})`;
  } else if (kind === 'html') {
    segments = textSegments(htmlToText(await file.text()));
    method = 'Webseite (HTML, nur Text)';
  } else if (kind === 'txt') {
    segments = textSegments(await file.text());
    method = 'Textdatei';
  } else if (kind === 'doc') {
    throw new ExtractError('Das alte Word-Format (.doc) wird nicht unterstützt. Bitte als .docx, PDF oder Text speichern.', 'doc');
  } else if (kind === 'image') {
    throw new ExtractError('Bilder können nicht gelesen werden – eine lokale Texterkennung (OCR) ist noch nicht verfügbar.', 'image');
  } else {
    throw new ExtractError(`Dieser Dateityp (${kind}) wird nicht unterstützt. Möglich: PDF, Word (.docx), TXT, MD, SRT, VTT, HTML.`, 'type');
  }
  if (!segments.length || !segments.some((s) => /\p{L}{2}/u.test(s.text))) throw new ExtractError('In der Datei wurde kein lesbarer Text gefunden.', 'no-text');
  const lim = limitSegments(segments);
  return { segments: lim.segments, chars: lim.chars, truncated: lim.truncated, method, pages, kind };
}
