// Yumeko › Gesamtsystem (ab Agent 1.0.0): alle Komponenten am EINEN Agent anmelden.
//
//   Karten und Study liefern Wissen  ->  Brain speichert, verbindet, prüft
//   AI Table liefert Spielerfahrungen ->  Learning Engine wertet aus, prüft unabhängig
//   Strategy Engine entwickelt und testet Strategien -> Yumeko Profil (Versionen, Aktivierung)
//   Der Agent Core koordiniert alles über den Task Manager (immer nur eine Aufgabe gleichzeitig).
import { installCardLearning } from './karten/card-learning.js';
import { installStudyLearning } from './study/study-learning.js';
import { installBrain } from './brain/brain.js';
import { installLearningEngine } from './learning/learning-engine.js';
import { installAdaptiveLearning } from './learning/adaptive-engine.js';
import { installAiTable } from './table/ai-table.js';
import { installStrategyEngine } from './strategy-engine/strategy-engine.js';

export function installYumekoSystem(agent, { doc = globalThis.document, strategy = undefined } = {}) {
  installCardLearning(agent, { doc });
  installStudyLearning(agent, { doc });
  installBrain(agent);
  installLearningEngine(agent);
  installAdaptiveLearning(agent);
  installAiTable(agent);
  installStrategyEngine(agent, strategy);
  agent.watchVisibility(doc);
  // Nach abgeschlossenem Study-Lernen: neues Wissen im Brain verbinden und auf Widersprüche prüfen.
  if (agent.tasks) attachFollowUps(agent);
  else agent.init().then(() => attachFollowUps(agent)).catch(() => {});
  return agent;
}

function attachFollowUps(agent) {
  if (!agent.tasks || agent._followUps) return;
  agent._followUps = true;
  const seen = new Set();
  agent.tasks.onChange((t) => {
    if (!t || t.status !== 'done' || seen.has(t.id)) return;
    seen.add(t.id);
    if (/^(study\.|lernen\.pruefen|strategie\.)/.test(t.type) && agent.brain) {
      setTimeout(() => { agent.brain.analyze().catch((err) => console.warn('[yumeko] Brain-Analyse', err)); }, 0);
    }
  });
}
