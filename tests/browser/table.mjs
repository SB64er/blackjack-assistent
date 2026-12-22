// Browser-Test Phase 11 (0.17.0): AI Table – freie Eingaben, Farben, Survival, Mission, Auswertung
// in iPad- und iPhone-Grössen. Aufruf: npm run test:browser (läuft nach smoke.mjs)
// LZ_SHOTS=<Ordner> speichert Bildschirmfotos.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)('playwright');
const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = createServer(async (req, res) => {
  const file = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^([/\\])+/, '') || 'index.html';
  try { const body = await readFile(join(ROOT, file)); res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' }); res.end(body); } catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://localhost:${server.address().port}/`;
const results = [];
const check = (name, ok, info = '') => { results.push(ok); console.log(`${ok ? '✓' : '✗'} ${name}${info ? ` – ${info}` : ''}`); };
const SIZES = { 'iPad quer': [1180, 820], 'iPad Pro quer': [1366, 1024], 'iPad hoch': [820, 1180], iPhone: [390, 844], 'iPhone quer': [844, 390] };
const browser = await chromium.launch();

async function openTable(size) {
  const ctx = await browser.newContext({ viewport: { width: size[0], height: size[1] }, hasTouch: true, deviceScaleFactor: process.env.LZ_SHOTS ? 2 : 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE);
  await page.waitForFunction(() => window.__bj && window.__bj.yumeko.ready && window.__bj.yumeko.aiTable && window.__bj.yumeko.aiTable.loaded);
  await page.click('[data-nav="lernzentrum"]');
  await page.click('.lz-tile[data-id="table"]');
  await page.waitForSelector('[data-lzs="start"]:not([disabled])');
  return { ctx, page, errors };
}
const tile = (id) => `[data-lzs="setting"][data-id="${id}"]`;
const val = async (page, id) => (await page.textContent(`${tile(id)} .lzs-setting-val`)).trim().replace(/['’]/g, "'");
const closed = async (page) => { await page.waitForSelector('.lzs-dialog', { state: 'detached' }); await page.waitForTimeout(60); };
async function enter(page, id, value) {
  await page.click(tile(id));
  await page.fill('.lzs-dialog input', String(value));
  await page.click('.lzs-dialog button[type="submit"]');
}
async function mode(page, id) { await page.click(tile('mode')); await page.click(`[data-lzs="mode-value"][data-id="${id}"]`); await closed(page); }
const layout = (page) => page.evaluate(() => {
  const clip = [...document.querySelectorAll('.lzs-panel.lzs-felt, .lzs-controls, .lzs-setting, .lzs-setting-val, .lzs-dialog')].filter((e) => e.scrollWidth > e.clientWidth + 1 || (!e.matches('.lzs-dialog') && e.scrollHeight > e.clientHeight + 1)).map((e) => `${e.className}:${e.textContent.trim().slice(0, 30)}`);
  return { over: document.documentElement.scrollWidth > innerWidth + 1, tall: document.documentElement.scrollHeight > innerHeight + 1, clip };
});
const checkLayout = async (page, name, fits) => { const l = await layout(page); check(`${name}: Layout ohne Überlauf`, !l.over && !l.clip.length && (!fits || !l.tall), JSON.stringify(l)); };
const done = async (page) => { // Bedingung mit await -> selbst abfragen (waitForFunction wartet nicht auf Promises)
  for (let i = 0; i < 900; i++) {
    if (await page.evaluate(async () => { const t = window.__bj.yumeko.aiTable; return !(await t.openTask()) && !!(t.meta.session && t.meta.session.endedAt); })) return;
    await page.waitForTimeout(100);
  }
  throw new Error('Einheit endet nicht');
};
const table = (page, f) => page.evaluate(f);

try {
  for (const [name, size] of Object.entries(SIZES)) {
    const { ctx, page, errors } = await openTable(size);
    const main = name === 'iPad quer', fits = /quer/.test(name) && /iPad/.test(name);
    const shot = async (n) => { if (process.env.LZ_SHOTS) await page.screenshot({ path: `${process.env.LZ_SHOTS}/${n}-${name.replace(/ /g, '-')}.png` }); };
    await checkLayout(page, `${name} Grundzustand`, fits);
    // Freie Eingaben
    await enter(page, 'rounds', "1'234"); await closed(page);
    check(`${name}: eigene Rundenzahl`, await val(page, 'rounds') === "1'234", await val(page, 'rounds'));
    await enter(page, 'bet', 999999999);
    check(`${name}: zu hoher Einsatz wird mit Hinweis abgelehnt`, /nicht höher/.test(await page.textContent('[data-slot="field-error"]')));
    await shot('eingabe');
    await page.fill('.lzs-dialog input', '-5'); await page.click('.lzs-dialog button[type="submit"]');
    check(`${name}: negativer Einsatz abgelehnt`, /ganze Zahl/.test(await page.textContent('[data-slot="field-error"]')));
    await table(page, () => window.__bj.yumeko.aiTable.emit('change')); await page.waitForTimeout(60);
    check(`${name}: Eingabe übersteht Aktualisierungen`, await page.inputValue('.lzs-dialog input') === '-5');
    await page.fill('.lzs-dialog input', '50'); await page.press('.lzs-dialog input', 'Enter'); await closed(page);
    check(`${name}: Einsatz 50 übernommen`, await val(page, 'bet') === '50');
    await enter(page, 'capital', 1e12); await closed(page);
    check(`${name}: grosse Beträge kompakt`, await val(page, 'capital') === '1 Bio', await val(page, 'capital'));
    await checkLayout(page, `${name} grosse Zahlen`, fits);
    await page.click(tile('mode')); await checkLayout(page, `${name} Modusauswahl`, false); await shot('modus');
    check(`${name}: 11 Modi wählbar`, (await page.$$('[data-lzs="mode-value"]')).length === 11);
    await page.click('[data-lzs="dlg-close"]'); await closed(page);
    // Mission
    await mode(page, 'mission');
    await enter(page, 'capital', 1000); await closed(page);
    await enter(page, 'target', 900);
    check(`${name}: Ziel unter Startkapital abgelehnt`, /höher sein als das Startkapital/.test(await page.textContent('[data-slot="field-error"]')));
    await page.fill('.lzs-dialog input', '1500'); await page.press('.lzs-dialog input', 'Enter'); await closed(page);
    await enter(page, 'rounds', 200); await closed(page);
    await page.click('[data-lzs="speed"][data-id="Max"]');
    await page.click('[data-lzs="start"]'); await done(page); await page.waitForTimeout(200);
    const m = await table(page, () => window.__bj.yumeko.aiTable.meta.session);
    check(`${name}: Mission endet mit gültigem Grund`, ['target', 'broke', 'min-bet', 'limit'].includes(m.endReason) && m.rounds <= 200, `${m.endReason} nach ${m.rounds}`);
    check(`${name}: Ergebnis am Tisch angezeigt`, (await page.textContent('[data-lzs="report"]')).includes(m.endReason === 'target' ? 'Mission erfolgreich' : 'Mission fehlgeschlagen'));
    const want = m.credit > 1000 ? 'up' : m.credit < 1000 ? 'down' : 'flat';
    check(`${name}: Farbe der Geldentwicklung (${want})`, await page.getAttribute('[data-slot="table-money"]', 'data-tone') === want);
    await checkLayout(page, `${name} nach Mission`, fits);
    await shot('mission');
    await page.click('[data-lzs="report"]');
    const rep = await page.textContent('.lzs-dialog');
    check(`${name}: Auswertung Mission vollständig`, ['Ergebnis', 'Benötigte Runden', 'Startkapital', 'Zielkapital', 'Zielfortschritt', 'Endkapital', 'Durchschnittlicher Einsatz', 'Grund für das Ende', 'kein Nachweis'].every((x) => rep.includes(x)));
    await checkLayout(page, `${name} Auswertung`, false); await shot('auswertung-mission');
    await page.click('[data-lzs="dlg-close"]'); await closed(page);
    // Survival mit Pause, Fortsetzen und (iPad quer) bis zum Ende
    await mode(page, 'survival');
    check(`${name}: Survival – Yumeko wählt den Einsatz`, /Yumeko wählt/.test(await page.textContent('.lzs-settings')) && !(await page.$(tile('bet'))));
    await enter(page, 'capital', main ? 5000 : 1000000); await closed(page);
    await page.click('[data-lzs="speed"][data-id="20×"]');
    await page.waitForFunction(() => window.__bj.yumeko.snapshot.state.state === 'idle', null, { timeout: 90000 });
    await page.click('[data-lzs="start"]');
    await page.waitForFunction(() => { const s = window.__bj.yumeko.aiTable.meta.session; return s && s.mode === 'survival' && s.rounds >= 8; }, null, { timeout: 60000 });
    await page.waitForTimeout(150);
    check(`${name}: laufende Runde sichtbar`, /Runde \d+ · unbegrenzt/.test(await page.textContent('[data-slot="table-run"]')), await page.textContent('[data-slot="table-run"]'));
    await checkLayout(page, `${name} Survival läuft`, fits); await shot('survival');
    await page.click('[data-lzs="pause"]');
    await page.waitForFunction(() => window.__bj.yumeko.snapshot.state.state === 'paused');
    const p = await table(page, () => window.__bj.yumeko.aiTable.meta.session.rounds);
    await page.waitForTimeout(500);
    check(`${name}: Pause hält an`, await table(page, () => window.__bj.yumeko.aiTable.meta.session.rounds) === p);
    // längste Statuszeile und lange Beträge (nur Anzeige, danach zurückgestellt)
    await table(page, () => { const t = window.__bj.yumeko.aiTable; const x = t.meta.session; window.__keep = { rounds: x.rounds, target: x.target, credit: x.credit }; Object.assign(x, { rounds: 765432, target: 1000000, credit: 9876543.5 }); t.emit('change'); });
    await page.waitForTimeout(80);
    check(`${name}: verbleibende Runden sichtbar`, /Runde 765.432 \/ 1 Mio · noch 234\.6K/.test(await page.textContent('[data-slot="table-run"]')), await page.textContent('[data-slot="table-run"]'));
    await checkLayout(page, `${name} grosse Rundenzahl`, fits); await shot('gross');
    await table(page, () => { const t = window.__bj.yumeko.aiTable; Object.assign(t.meta.session, window.__keep); t.emit('change'); });
    if (main) await page.click('[data-lzs="speed"][data-id="Max"]');
    await page.click('[data-lzs="start"]');
    await page.waitForFunction((n) => window.__bj.yumeko.aiTable.meta.session.rounds > n, p, { timeout: 30000 });
    if (!main) await page.click('[data-lzs="stop"]');
    await done(page); await page.waitForTimeout(150);
    const s = await table(page, () => window.__bj.yumeko.aiTable.meta.session);
    check(`${name}: Survival beendet`, main ? s.credit < 10 && s.credit >= 0 && /broke|min-bet/.test(s.endReason) : s.endReason === 'stopped', `${s.endReason}, ${s.rounds} Runden, Rest ${s.credit}`);
    await page.click('[data-lzs="report"]');
    const rs = await page.textContent('.lzs-dialog');
    check(`${name}: Auswertung Survival vollständig`, ['Gespielte Runden', 'Startkapital', 'Endkapital', 'Höchster Stand', 'Niedrigster Stand', 'Durchschnittlicher Einsatz', 'Grund für das Ende'].every((x) => rs.includes(x)));
    if (main) {
      await shot('auswertung-survival');
      check('Kurve: Linie unter dem Startkapital rot', await page.evaluate(() => [...document.querySelectorAll('.lzs-felt ~ *, .lzs-spark-wrap polyline')].some((l) => l.dataset.tone === 'down' && l.getAttribute('stroke') === '#F87171')));
    }
    await page.keyboard.press('Escape'); await closed(page);
    check(`${name}: Rundencheck ohne Fehler`, await table(page, () => window.__bj.yumeko.aiTable.meta.totals.checkFailed) === 0);
    if (main) {
      // Unbegrenzt mit eigenem Einsatz, Neustart, danach Brain
      await mode(page, 'learning');
      await page.click(tile('rounds')); await page.click('[data-id="unlimited"]'); await closed(page);
      check('Unbegrenzt wählbar', await val(page, 'rounds') === 'Unbegrenzt');
      await page.waitForFunction(() => window.__bj.yumeko.snapshot.state.state === 'idle', null, { timeout: 90000 });
      await page.reload();
      await page.waitForFunction(() => window.__bj && window.__bj.yumeko.ready && window.__bj.yumeko.aiTable && window.__bj.yumeko.aiTable.loaded);
      check('Einstellungen nach Neustart erhalten', await table(page, () => { const x = window.__bj.yumeko.aiTable.meta.settings; return x.rounds === null && x.mode === 'learning' && x.capital === 5000; }));
      await page.click('[data-nav="lernzentrum"]'); await page.click('.lz-tile[data-id="brain"]');
      await page.waitForSelector('.lzs-brain'); await page.click('.lzs-area[data-id="experience"]'); await page.waitForTimeout(300);
      check('Brain zeigt Erfahrungen mit Trainingsmodus', /Survival/.test(await page.textContent('[aria-label="Wissenseinträge"]')));
    }
    check(`${name}: keine JavaScript-Fehler`, errors.length === 0, errors.join(' | '));
    await ctx.close();
  }
} catch (err) { check('Unerwarteter Abbruch', false, err.stack); } finally { await browser.close(); server.close(); }
const ok = results.filter(Boolean).length;
console.log(`\n${ok}/${results.length} Prüfungen bestanden`);
process.exit(ok === results.length ? 0 : 1);
