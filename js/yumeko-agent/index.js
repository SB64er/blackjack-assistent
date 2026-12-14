// Yumeko AI Agent (Phase 1 Agent Core, Phase 2 Kartenlernen, Phase 3 Study-Lernen) – öffentliche Schnittstelle.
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
// Phase 3: Study Learning Engine
export { StudyLearning, installStudyLearning, makeChunks, hashId } from './study/study-learning.js';
export { STUDY_CATEGORIES, STUDY_ENGINE_ID, STUDY_ENGINE_NAME, STUDY_ENGINE_VERSION, TASK_STUDY, SOURCE_STATUS, SOURCE_TYPES, STEPS, BASIS, KINDS, VIDEO_CAPABILITIES } from './study/study-model.js';
export { analyzeSegments, parseClaim, compareClaims, isInstruction } from './study/knowledge-extractor.js';
export { verifyClaim } from './study/study-verifier.js';
