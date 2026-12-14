// Zentrale Zahlenformatierung (ab 0.15.1).
// Nur DARSTELLUNG: gespeicherte Werte bleiben unverändert und exakt.
//
//   formatCompact(950)           -> "950"
//   formatCompact(1500)          -> "1.5K"
//   formatCompact(150000)        -> "150K"
//   formatCompact(999950)        -> "1 Mio"   (Rundungsgrenze: nie "1000K")
//   formatCompact(2500000)       -> "2.5 Mio"
//   formatCompact(1500000000)    -> "1.5 Mrd"
//   formatCompact(2e12)          -> "2 Bio"
//   formatExact(1234567)         -> "1’234’567" (Schweizer Schreibweise, Trennzeichen wie toLocaleString)
//
// compactNumberHtml() liefert ein antippbares Element: Antippen wechselt zwischen
// kompakter und exakter Zahl. Der Zustand bleibt beim Neuzeichnen erhalten (Schlüssel).

const UNITS = [
  { base: 1e3, suffix: 'K', space: false },
  { base: 1e6, suffix: 'Mio', space: true },
  { base: 1e9, suffix: 'Mrd', space: true },
  { base: 1e12, suffix: 'Bio', space: true }
];

let sep = null;
function groupSep() {
  if (sep == null) {
    try { sep = (1000).toLocaleString('de-CH').replace(/\d/g, '') || '’'; } catch { sep = '’'; }
  }
  return sep;
}

export function formatExact(n) {
  if (n == null || n === '') return '';
  const v = Number(n);
  if (!Number.isFinite(v)) return String(n == null ? '' : n);
  // Tausendertrennzeichen wie im übrigen App-Text (de-CH: ’ auf dem iPad).
  const [int, frac] = Math.abs(Math.round(v * 100) / 100).toString().split('.');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, groupSep());
  return (v < 0 ? '-' : '') + grouped + (frac ? `.${frac}` : '');
}

export function formatCompact(n) {
  if (n == null || n === '') return '';
  const v = Number(n);
  if (!Number.isFinite(v)) return String(n == null ? '' : n);
  const sign = v < 0 ? '-' : '';
  const abs = Math.abs(v);
  if (abs < 1000) return sign + formatExact(Math.round(abs * 10) / 10);
  let i = UNITS.length - 1;
  while (i > 0 && abs < UNITS[i].base) i--;
  let scaled = Math.round((abs / UNITS[i].base) * 10) / 10;
  // Rundungsgrenze: 999'950 ergibt 1000.0K -> nächste Einheit (1 Mio).
  if (scaled >= 1000 && i < UNITS.length - 1) {
    i++;
    scaled = Math.round((abs / UNITS[i].base) * 10) / 10;
  }
  const u = UNITS[i];
  const num = scaled >= 1000
    ? formatExact(Math.round(scaled))
    : (Number.isInteger(scaled) ? String(scaled) : scaled.toFixed(1));
  return sign + num + (u.space ? ' ' : '') + u.suffix;
}

// Welche Werte gerade exakt angezeigt werden (nach Schlüssel).
const expanded = new Set();
let installed = false;

function escAttr(s) {
  return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function onTap(e) {
  const el = e.target && e.target.closest ? e.target.closest('[data-num-key]') : null;
  if (!el) return;
  const key = el.dataset.numKey;
  const show = !expanded.has(key);
  if (show) expanded.add(key); else expanded.delete(key);
  const compact = el.dataset.numCompact;
  const exact = el.dataset.numExact;
  el.textContent = show ? exact : compact;
  el.classList.toggle('is-exact', show);
  el.classList.toggle('is-long', show && exact.length > 7);
  el.setAttribute('aria-pressed', String(show));
}

export function installCompactNumbers(root = globalThis.document) {
  if (installed || !root || !root.addEventListener) return;
  installed = true;
  root.addEventListener('click', onTap);
}

// HTML für einen antippbaren Statistikwert. `key` muss pro Anzeige eindeutig sein.
export function compactNumberHtml(value, { key, className = '', style = '', label = '' } = {}) {
  installCompactNumbers();
  const compact = formatCompact(value);
  const exact = formatExact(value);
  if (compact === exact) {
    return `<span class="${escAttr(className)}"${style ? ` style="${escAttr(style)}"` : ''}>${escAttr(exact)}</span>`;
  }
  const open = expanded.has(key);
  const cls = ['num-tap', className, open ? 'is-exact' : '', open && exact.length > 7 ? 'is-long' : ''].filter(Boolean).join(' ');
  const aria = `${label ? `${label}: ` : ''}${exact}. Antippen wechselt zwischen kurzer und exakter Zahl.`;
  return `<button type="button" class="${escAttr(cls)}"${style ? ` style="${escAttr(style)}"` : ''} data-num-key="${escAttr(key)}" data-num-compact="${escAttr(compact)}" data-num-exact="${escAttr(exact)}" aria-pressed="${open}" aria-label="${escAttr(aria)}" title="${escAttr(exact)}">${escAttr(open ? exact : compact)}</button>`;
}

// Nur für Tests.
export function _resetCompactNumbers() { expanded.clear(); }
