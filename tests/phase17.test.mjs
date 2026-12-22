// Tests für Version 0.15.2: AI Table – Rundenauswahl bis 1'000'000.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { YumekoAgent, MemoryBackend, installYumekoSystem, TASK_STATUS } from '../js/yumeko-agent/index.js';
import { ROUND_OPTIONS, MAX_ROUNDS_PER_TASK } from '../js/yumeko-agent/table/ai-table.js';

async function system() {
  const a = new YumekoAgent({ openBackend: async () => new MemoryBackend({}), WorkerClass: null });
  installYumekoSystem(a, { doc: null, strategy: { testRounds: 4000, chunk: 2000, compareRounds: 2000 } });
  await a.init();
  await a.aiTable.load();
  await a.brain.load();
  a.aiTable.speeds = { Max: { batch: 50, delay: 5 }, '5×': { batch: 1, delay: 0 } };
  return a;
}

test('AI Table: neue Rundenstufen 250\'000, 500\'000 und 1\'000\'000, bisherige bleiben', () => {
  assert.deepEqual([...ROUND_OPTIONS], [100, 500, 1000, 5000, 10000, 50000, 100000, 250000, 500000, 1000000]);
  assert.ok(MAX_ROUNDS_PER_TASK >= 1000000);
});

test('AI Table: Antippen läuft durch alle Stufen und springt nach 1\'000\'000 zurück auf 100', async () => {
  const a = await system();
  await a.aiTable.setSetting('rounds', 100000);
  const seen = [];
  for (let i = 0; i < 4; i++) { assert.equal(await a.aiTable.cycle('rounds'), true); seen.push(a.aiTable.meta.settings.rounds); }
  assert.deepEqual(seen, [250000, 500000, 1000000, 100]);
  assert.equal(await a.aiTable.setSetting('rounds', 750000), true, 'ab 0.17.0 frei einstellbar');
});

test('AI Table: 1\'000\'000 Runden werden als Ziel übernommen (nicht gekürzt) und laufen in Paketen', async () => {
  const a = await system();
  await a.aiTable.setSetting('speed', 'Max');
  await a.aiTable.setSetting('rounds', 1000000);
  await a.aiTable.start();
  const open = await a.aiTable.openTask();
  assert.equal(open.input.rounds, 1000000);
  // Event-Loop bleibt frei: Timer laufen während des Trainings weiter
  let ticks = 0;
  const iv = setInterval(() => { ticks += 1; }, 1);
  for (let i = 0; i < 400 && !(a.aiTable.meta.session && a.aiTable.meta.session.rounds >= 200); i++) await new Promise((r) => setTimeout(r, 5));
  clearInterval(iv);
  assert.ok(a.aiTable.meta.session.rounds >= 200 && a.aiTable.meta.session.rounds < 1000000);
  assert.equal(a.aiTable.meta.session.target, 1000000);
  assert.ok(ticks > 5, `Timer liefen ${ticks}-mal`);
  await a.aiTable.stop();
  for (let i = 0; i < 200; i++) { await a.tasks.idle(); if (!(await a.tasks.open()).some((t) => t.status !== TASK_STATUS.PAUSED)) break; await new Promise((r) => setTimeout(r, 2)); }
});

test('Version 0.15.2', () => {
  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  assert.ok(sw.includes('bj-assistent-v0.17.0'));
});
