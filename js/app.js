// Einstiegspunkt: verbindet Einstellungen, Kamera, Kalibrierung, Erkennung und Ansichten.
import { settings } from './core/settings.js';
import { requestPersistentStorage } from './core/store.js';
import { display } from './core/display.js';
import { updates } from './core/updates.js';
import { ICONS } from './core/dom.js';
import { CameraService } from './camera/camera-service.js';
import { CalibrationModel } from './calibration/calibration-model.js';
import { TemplateStore } from './recognition/template-store.js';
import { RecognitionService } from './recognition/recognition-service.js';
import { TestTracker } from './test/test-tracker.js';
import { MainView } from './views/main-view.js';
import { SettingsView } from './views/settings-view.js';
import { CameraView } from './views/camera-view.js';
import { TestView } from './views/test-view.js';
import { LearnView } from './views/learn-view.js';
import { ProfileStore } from './strategy/profiles.js';
import { StrategyView } from './views/strategy-view.js';
import { ProfileView } from './views/profile-view.js';
import { Emitter } from './core/events.js';
import { sharedDatabase } from './core/idb.js';
import { ArchiveStore } from './archive/archive-store.js';
import { decide } from './strategy/engine.js';
import { ArchiveView } from './views/archive-view.js';
import { RoundView } from './views/round-view.js';
import { BankrollStore } from './risk/bankroll.js';
import { SimulationStore } from './strategy/sim-store.js';
import { LabView } from './views/lab-view.js';
import { RiskView } from './views/risk-view.js';
import { LegacyAiMemory } from './core/legacy-ai.js';
import { LernzentrumView } from './views/lernzentrum-view.js';
import { KartenView } from './views/lz-karten-view.js';
import { TableView } from './views/lz-table-view.js';
import { StudyView } from './views/lz-study-view.js';
import { BrainView } from './views/lz-brain-view.js';
import { getYumeko } from './yumeko-agent/agent-core.js';
import { installCardLearning } from './yumeko-agent/karten/card-learning.js';
import { installStudyLearning } from './yumeko-agent/study/study-learning.js';

const camera = new CameraService({
  fps: settings.get('camera.fps'),
  keepAwake: settings.get('camera.keepAwake')
});
const calibration = new CalibrationModel();
const templates = new TemplateStore();
const recognition = new RecognitionService({ camera, calibration, settings, templates });
const test = new TestTracker({ camera, calibration });
const profiles = new ProfileStore({ settings });
// Zustand zwischen Ansichten (ohne URL-Änderung)
class UiState extends Emitter {
  constructor() { super(); this.editProfileId = null; this.openRoundId = null; this.pendingRound = null; }
  set(key, value) { this[key] = value; this.emit('change', { key }); }
}
const ui = new UiState();

// Spielarchiv (lokal, IndexedDB)
const db = sharedDatabase();
const archive = new ArchiveStore({ db });
// Echtgeld & Risiko (optional) und Simulationen – getrennt von echten Runden gespeichert.
const bankroll = new BankrollStore({ db });
const simulations = new SimulationStore({ db });
// 0.9.0: Die frühere YUMEKO-KI, ihr Lernzentrum und die Academy sind entfernt.
// Ihr gespeichertes KI-Gedächtnis bleibt unangetastet, bis es in den Einstellungen
// gesichert und danach ausdrücklich gelöscht wird.
const legacyAi = new LegacyAiMemory({ db });
// 0.12.0: Yumeko AI Agent (Phase 1). Genau EINE Instanz für alle Lernbereiche; sie startet
// im Hintergrund (eigene IndexedDB "bjassist-yumeko") und blockiert den App-Start nicht.
const yumeko = getYumeko();
// Phase 2: Kartenlernen als Lernmodul am selben Agent anmelden (kein zweiter Agent/Speicher).
installCardLearning(yumeko);
// Phase 3: Study-Lernen (Lernmaterial, Wissensextraktion) am selben Agent und Gedächtnis.
installStudyLearning(yumeko);

// Empfehlung des aktiven Profils für die Rundenprotokolle.
recognition.advise = (cards, up, afterSplit) => {
  const st = profiles.strategyFor();
  const d = decide(cards, up, { rules: settings.get('rules'), strategyRules: st.strategyRules, overrides: st.overrides, afterSplit });
  return d.action ? d : null;
};

// Abgeschlossene Runden automatisch archivieren (nur Kartenwerte, keine Bilder).
recognition.on('round-end', ({ round }) => {
  if (settings.get('demo')) return;
  const p = profiles.active;
  const record = round.toRecord({
    rules: settings.get('rules'),
    profile: { id: p.id, name: p.name, type: p.type }
  });
  archive.add(record).then((saved) => {
    if (saved.status === 'incomplete') ui.set('pendingRound', saved.id);
  }).catch((err) => console.warn('[archiv] Runde nicht gespeichert', err));
});

const ctx = { settings, camera, calibration, templates, recognition, test, display, updates, profiles, ui, navigate, archive, bankroll, simulations, legacyAi, yumeko };

const ROUTES = {
  haupt: MainView,
  einstellungen: SettingsView,
  kamera: CameraView,
  test: TestView,
  anlernen: LearnView,
  strategie: StrategyView,
  profil: ProfileView,
  archiv: ArchiveView,
  runde: RoundView,
  labor: LabView,
  risiko: RiskView,
  lernzentrum: LernzentrumView,
  // 0.11.0: Unterseiten des Lernzentrums
  'lz-karten': KartenView,
  'lz-table': TableView,
  'lz-study': StudyView,
  'lz-brain': BrainView
};

const root = document.getElementById('app');
let current = null;
let currentName = null;

// Navigation OHNE URL-/Hash-Änderung: In Home-Bildschirm-Apps stoppt
// iOS/iPadOS sonst bei jedem Wechsel die Kamera (WebKit-Bug 215884).
function navigate(name) {
  const ViewClass = ROUTES[name] || MainView;
  // Video zuerst in Sicherheit bringen – es bleibt immer im Dokument.
  camera.dock();
  if (current) current.destroy();
  if (ViewClass !== CameraView && calibration.editing) calibration.cancelEdit();
  root.textContent = '';
  current = new ViewClass(ctx);
  currentName = name in ROUTES ? name : 'haupt';
  root.appendChild(current.el);
  current.mount();
  if (!current.hostsCamera) camera.dock();
  window.scrollTo(0, 0);
}

// Zentrale Klicks: Navigation und Kamera (Start direkt im Tipp!).
document.addEventListener('click', (e) => {
  // Blockierte Wiedergabe (schwarzes Bild ohne Fehlermeldung): jeder Tipp gibt sie frei.
  if (camera.playBlocked) camera.unblockPlayback();
  const cam = e.target.closest('[data-camera]');
  if (cam && !cam.disabled) {
    const a = cam.dataset.camera;
    if (a === 'start') camera.start();
    else if (a === 'retry') camera.start({ force: true });
    else if (a === 'restart') camera.restart();
    else if (a === 'stop') camera.stop();
    else if (a === 'play') camera.unblockPlayback();
    return;
  }
  const app = e.target.closest('[data-app]');
  if (app && !app.disabled) {
    const a = app.dataset.app;
    if (a === 'fullscreen') display.toggleFullscreen();
    else if (a === 'update-apply') updates.apply();
    else if (a === 'update-check') updates.check();
    else if (a === 'update-later') { updateDismissed = true; renderUpdateBar(); }
    return;
  }
  const nav = e.target.closest('[data-nav]');
  if (nav) {
    e.preventDefault();
    if (nav.dataset.nav !== currentName) navigate(nav.dataset.nav);
  }
});

// Alte Adressen aus Phase 2 (#/kamera …) einmalig übernehmen, dann URL säubern –
// bevor die Kamera läuft.
const legacy = location.hash.replace(/^#\/?/, '').split('?')[0];
if (location.hash) {
  try { history.replaceState(null, '', location.pathname + location.search); } catch { /* egal */ }
}
navigate(legacy && ROUTES[legacy] ? legacy : 'haupt');

// Kamera-Dock nur zeigen, wenn keine Ansicht das Bild selbst einbindet.
camera.on('state', () => {
  if (current && !current.hostsCamera) camera.dock();
});

requestPersistentStorage();

// :active-Rückmeldung beim Tippen auf iOS aktivieren.
document.addEventListener('touchstart', () => {}, { passive: true });

// Hinweisleiste für neue Versionen (liegt über allen Ansichten).
const updateBar = document.createElement('div');
updateBar.className = 'update-bar';
updateBar.setAttribute('role', 'status');
updateBar.hidden = true;
document.body.appendChild(updateBar);
let updateDismissed = false;
function renderUpdateBar() {
  const show = updates.available && !updateDismissed;
  updateBar.hidden = !show;
  if (!show) return;
  updateBar.innerHTML = `
    <span class="update-bar-text">${ICONS.check}<span><b>Neue Version verfügbar.</b> Kalibrierung und angelernte Karten bleiben erhalten.</span></span>
    <span class="update-bar-actions">
      <button type="button" class="btn btn--ghost btn--compact" data-app="update-later">Später</button>
      <button type="button" class="btn btn--primary btn--compact" data-app="update-apply">Aktualisieren</button>
    </span>`;
}
updates.on('change', renderUpdateBar);

if (updates.supported) {
  if (document.readyState === 'complete') updates.register();
  else window.addEventListener('load', () => updates.register());
}

// Für Fehlersuche in der Konsole
window.__bj = ctx;
