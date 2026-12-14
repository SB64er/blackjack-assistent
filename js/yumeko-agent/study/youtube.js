// Yumeko › Study Learning Engine › YouTube (Phase 3).
//
// Was im Browser ohne eigenen Server wirklich möglich ist:
//   - Link prüfen und Video-ID ermitteln (lokal).
//   - Videoinformationen (Titel, Kanal) über die öffentliche oEmbed-Schnittstelle von YouTube
//     abfragen – nur wenn der Browser das erlaubt; sonst ehrlich "nicht abrufbar".
//   - Transkripte/Untertitel kann eine Web-App aus Sicherheitsgründen (CORS) NICHT direkt bei
//     YouTube abrufen. Der Benutzer fügt das Transkript ein (YouTube: "Transkript anzeigen" →
//     kopieren) oder lädt eine Untertiteldatei (.srt/.vtt/.txt) hoch.
// Ohne Transkript wird ein Video NICHT als analysiert dargestellt.

const HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be', 'www.youtu.be', 'youtube-nocookie.com', 'www.youtube-nocookie.com']);
export const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

/** @returns {{ ok: true, videoId, url, start } | { ok: false, code, error }} */
export function parseYouTubeUrl(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return { ok: false, code: 'empty', error: 'Bitte einen YouTube-Link einfügen.' };
  if (raw.length > 2000) return { ok: false, code: 'too-long', error: 'Der Link ist zu lang.' };
  let u;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { return { ok: false, code: 'invalid', error: 'Das ist kein gültiger Link.' }; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { ok: false, code: 'protocol', error: 'Nur http(s)-Links werden angenommen.' };
  const host = u.hostname.toLowerCase();
  if (!HOSTS.has(host)) return { ok: false, code: 'not-youtube', error: 'Das ist kein YouTube-Link.' };
  const parts = u.pathname.split('/').filter(Boolean);
  let id = null;
  if (host.endsWith('youtu.be')) id = parts[0] || null;
  else if (u.pathname === '/watch') id = u.searchParams.get('v');
  else if (['shorts', 'embed', 'live', 'v', 'e'].includes(parts[0])) id = parts[1] || null;
  if (!id) {
    if (parts[0] === 'playlist' || u.searchParams.get('list')) return { ok: false, code: 'playlist', error: 'Playlists werden nicht unterstützt – bitte den Link eines einzelnen Videos einfügen.' };
    if (['channel', 'c', 'user'].includes(parts[0]) || (parts[0] || '').startsWith('@')) return { ok: false, code: 'channel', error: 'Das ist ein Kanal-Link – bitte den Link eines einzelnen Videos einfügen.' };
    return { ok: false, code: 'no-id', error: 'Im Link wurde keine Video-ID gefunden.' };
  }
  if (!VIDEO_ID_RE.test(id)) return { ok: false, code: 'bad-id', error: 'Die Video-ID im Link ist ungültig.' };
  const t = u.searchParams.get('t') || u.searchParams.get('start');
  let start = null;
  if (t && /^\d+$/.test(t)) start = Number(t);
  return { ok: true, videoId: id, url: `https://www.youtube.com/watch?v=${id}`, start };
}

/** Link zu einer Stelle im Video. */
export function videoLink(videoId, seconds = null) {
  if (!VIDEO_ID_RE.test(videoId || '')) return null;
  return `https://www.youtube.com/watch?v=${videoId}${Number.isFinite(seconds) && seconds > 0 ? `&t=${Math.floor(seconds)}s` : ''}`;
}

/**
 * Videoinformationen über oEmbed (ohne API-Key). Gibt bei jedem Problem { ok:false, error } zurück.
 * @returns {Promise<{ ok: true, title, author } | { ok: false, error }>}
 */
export async function fetchVideoInfo(url, { fetchImpl = globalThis.fetch, timeoutMs = 6000 } = {}) {
  if (typeof fetchImpl !== 'function') return { ok: false, error: 'Keine Netzwerkfunktion verfügbar.' };
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetchImpl(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`, { signal: ctrl ? ctrl.signal : undefined, credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!res.ok) return { ok: false, error: res.status === 404 || res.status === 401 ? 'Video nicht gefunden, privat oder nicht einbettbar.' : `YouTube antwortet mit Fehler ${res.status}.` };
    const j = await res.json();
    const title = typeof j.title === 'string' ? j.title.slice(0, 300) : null;
    if (!title) return { ok: false, error: 'YouTube lieferte keinen Titel.' };
    return { ok: true, title, author: typeof j.author_name === 'string' ? j.author_name.slice(0, 120) : null };
  } catch (err) {
    return { ok: false, error: navigator && navigator.onLine === false ? 'Offline – Videoinformationen nicht abrufbar.' : 'Videoinformationen nicht abrufbar (vom Browser blockiert oder keine Verbindung).' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
