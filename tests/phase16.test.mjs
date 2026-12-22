// Tests für Version 0.15.1: kompakte Statistikzahlen (nur Darstellung).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { formatCompact, formatExact, compactNumberHtml, _resetCompactNumbers } from '../js/core/number-format.js';

test('formatCompact: Beispiele aus dem Auftrag', () => {
  const cases = [
    [0, '0'], [7, '7'], [950, '950'], [999, '999'],
    [1000, '1K'], [1500, '1.5K'], [25400, '25.4K'], [150000, '150K'],
    [2500000, '2.5 Mio'], [1500000000, '1.5 Mrd'], [1e12, '1 Bio'], [3.25e12, '3.3 Bio']
  ];
  for (const [n, s] of cases) assert.equal(formatCompact(n), s, String(n));
});

test('formatCompact: höchstens eine Nachkommastelle, keine unnötigen Nullen', () => {
  assert.equal(formatCompact(1049), '1K');
  assert.equal(formatCompact(1050), '1.1K');
  assert.equal(formatCompact(12340), '12.3K');
  assert.equal(formatCompact(2000000), '2 Mio');
});

test('formatCompact: Rundungsgrenzen springen in die nächste Einheit', () => {
  assert.equal(formatCompact(999949), '999.9K');
  assert.equal(formatCompact(999950), '1 Mio');
  assert.equal(formatCompact(999999), '1 Mio');
  assert.equal(formatCompact(999950000), '1 Mrd');
  assert.equal(formatCompact(999999999999), '1 Bio');
  assert.equal(formatCompact(1999), '2K');
});

test('formatCompact: sehr grosse, negative und ungültige Werte', () => {
  assert.match(formatCompact(1.5e15), /^1['’]500 Bio$/);
  assert.equal(formatCompact(-2500), '-2.5K');
  assert.equal(formatCompact(null), '');
  assert.equal(formatCompact('—'), '—');
});

test('formatExact: vollständiger Wert in Schweizer Schreibweise', () => {
  assert.equal(formatExact(950), '950');
  assert.match(formatExact(1234567), /^1['’]234['’]567$/);
  assert.match(formatExact(1500000000), /^1['’]500['’]000['’]000$/);
});

test('compactNumberHtml: Antippbarer Wert, exakte Zahl im Element, Eingabewert unverändert', () => {
  _resetCompactNumbers();
  const v = 2500123;
  const h = compactNumberHtml(v, { key: 'x', className: 'lz-stat-value', label: 'Wins' });
  assert.match(h, /^<button type="button" class="num-tap lz-stat-value"/);
  assert.match(h, /data-num-exact="2['’]500['’]123"/);
  assert.match(h, />2.5 Mio<\/button>$/);
  assert.equal(v, 2500123);
  assert.equal(compactNumberHtml(950, { key: 'y', className: 'lzs-num' }), '<span class="lzs-num">950</span>');
});

test('Statistikanzeigen nutzen die zentrale Funktion, Version 0.15.1', () => {
  const lz = readFileSync(new URL('../js/views/lernzentrum-view.js', import.meta.url), 'utf8');
  const table = readFileSync(new URL('../js/views/lz-table-view.js', import.meta.url), 'utf8');
  assert.match(lz, /compactNumberHtml\(x\.value/);
  assert.match(table, /compactNumberHtml\(v,/);
  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  assert.ok(sw.includes("'./js/core/number-format.js'"));
  assert.ok(sw.includes("bj-assistent-v0.17.0"));
});
