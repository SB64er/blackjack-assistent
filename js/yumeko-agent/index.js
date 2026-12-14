// Yumeko AI Agent (Phase 1 + Phase 2 Kartenlernen) – öffentliche Schnittstelle.
export { YumekoAgent, getYumeko, emptySnapshot, resultsFrom, EMPTY_RESULTS } from './agent-core.js';
export { IDENTITY, AGENT_VERSION } from './identity.js';
export { YumekoMemory, CATEGORIES, VERIFICATION, ORIGIN_TYPES, RECORD_SCHEMA, MEMORY_SCHEMA_VERSION, MEMORY_MIGRATIONS, validateRecord } from './memory.js';
export { StateManager, STATES, STATE_INFO, WORK_STATES, restoreState, canTransition } from './state-manager.js';
export { TaskManager, TASK_STATUS } from './task-manager.js';
export { LearningInterface, LEARNING_AREAS, validateModule } from './learning-interface.js';
export { ActivityLog, LOG_TYPES } from './activity-log.js';
export { StrategyStorage, PROFILE_SCHEMA, validateProfileContent, isActivatable } from './strategy-storage.js';
export { WorkerBridge } from './worker-bridge.js';
export { MemoryBackend, openYumekoBackend, YUMEKO_DB_NAME, YUMEKO_DB_VERSION, YUMEKO_STORES } from './storage.js';
export { CardLearning, installCardLearning, TASK_LEARN, TASK_REVIEW, SPEEDS, SPEED_LABELS } from './karten/card-learning.js';
export { curriculum, compute, verify, learnUnit, analyzeCards, ENGINE_ID, ENGINE_NAME, ENGINE_VERSION, STAGES, TABS } from './karten/curriculum.js';
