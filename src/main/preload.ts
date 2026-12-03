/**
 * Project Aegis - Secure Preload Bridge
 * Single source of truth for renderer-to-main IPC communication.
 */

import { contextBridge, ipcRenderer } from 'electron';
import {
  IPC_CHANNELS,
  TabsSnapshot,
  TabPatch,
  WorkerEventPayload,
  EvidenceEventPayload,
  MissionStatusPayload,
  MissionStartRequest,
  MissionQuestionPayload,
  LayoutReport,
  GridSourcesPayload
} from '../ipc/contract.js';

contextBridge.exposeInMainWorld('aegis', {
  // Window controls
  minimize: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_MINIMIZE),
  maximize: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_MAXIMIZE),
  close: () => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_CLOSE),

  // Tab navigation & lifecycle
  createTab: (url?: string, isBackground = false) =>
    ipcRenderer.invoke(IPC_CHANNELS.TAB_CREATE, { url, isBackground }),
  navigateTab: (url: string, tabId?: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.TAB_NAVIGATE, { url, tabId }),
  switchTab: (id: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.TAB_SWITCH, { id }),
  closeTab: (id: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.TAB_CLOSE, { id }),
  requestTabsSync: () =>
    ipcRenderer.invoke(IPC_CHANNELS.TAB_SYNC_REQUEST),
  goBack: () => ipcRenderer.invoke(IPC_CHANNELS.TAB_GO_BACK),
  goForward: () => ipcRenderer.invoke(IPC_CHANNELS.TAB_GO_FORWARD),
  reload: () => ipcRenderer.invoke(IPC_CHANNELS.TAB_RELOAD),

  // UI layout (Issue #138)
  toggleDrawer: (open: boolean, width?: number) =>
    ipcRenderer.invoke(IPC_CHANNELS.DRAWER_TOGGLE, { open, width }),
  setLayoutMode: (mode: 'stage' | 'grid' | 'theatre') =>
    ipcRenderer.invoke(IPC_CHANNELS.LAYOUT_SET, { mode }),
  setOverlayActive: (active: boolean) =>
    ipcRenderer.invoke(IPC_CHANNELS.OVERLAY_SET_ACTIVE, { active }),
  // Live Swarm Grid (#232). Frames arrive on a MessagePort that is handed to the page with window.postMessage
  // (contextBridge cannot carry a MessagePort); see the 'frames:port' listener at the bottom of this file.
  reportLayout: (report: LayoutReport) =>
    ipcRenderer.invoke(IPC_CHANNELS.LAYOUT_REPORT, report),
  getGridSources: () =>
    ipcRenderer.invoke(IPC_CHANNELS.GRID_SOURCES_GET),
  promoteToStage: (id: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.GRID_PROMOTE, { id }),
  getRuntimeFlags: () =>
    ipcRenderer.invoke(IPC_CHANNELS.RUNTIME_FLAGS_GET),
  onGridSources: (callback: (data: GridSourcesPayload) => void) => {
    ipcRenderer.on(IPC_CHANNELS.EVENT_GRID_SOURCES, (_, data) => callback(data));
  },
  // TEST-ONLY (AEGIS_TEST_MODE=1); main rejects these channels in a normal run because no handler is registered.
  testSpawnWorkers: (count: number, url: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.TEST_SPAWN_WORKERS, { count, url }),
  testWorkerAction: (action: string, id?: string, x?: number, y?: number) =>
    ipcRenderer.invoke(IPC_CHANNELS.TEST_WORKER_ACTION, { action, id, x, y }),

  // Mission execution & steering (Issues #140, #211, #214, #228)
  startMission: (prompt: string, model?: string, options?: MissionStartRequest['options']) =>
    ipcRenderer.invoke(IPC_CHANNELS.MISSION_START, { prompt, model, options } as MissionStartRequest),
  previewPlan: (prompt: string, model?: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.MISSION_PLAN_PREVIEW, { prompt, model }),
  pauseMission: () =>
    ipcRenderer.invoke(IPC_CHANNELS.MISSION_PAUSE),
  resumeMission: () =>
    ipcRenderer.invoke(IPC_CHANNELS.MISSION_RESUME),
  stepOnceMission: () =>
    ipcRenderer.invoke(IPC_CHANNELS.MISSION_STEP_ONCE),
  getPendingApprovals: () =>
    ipcRenderer.invoke(IPC_CHANNELS.APPROVAL_LIST),
  resolveApproval: (id: string, approved: boolean) =>
    ipcRenderer.invoke(IPC_CHANNELS.APPROVAL_RESOLVE, { id, approved }),
  cancelMission: () =>
    ipcRenderer.invoke(IPC_CHANNELS.MISSION_CANCEL),
  takeoverMission: () =>
    ipcRenderer.invoke(IPC_CHANNELS.MISSION_TAKEOVER),
  handBackMission: () =>
    ipcRenderer.invoke(IPC_CHANNELS.MISSION_HANDBACK),
  steerMission: (message: string, type?: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.MISSION_STEER, { message, type }),
  undoAction: () =>
    ipcRenderer.invoke(IPC_CHANNELS.MISSION_UNDO),
  answerQuestion: (missionId: string, questionId: string, answer: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.MISSION_ANSWER, { missionId, questionId, answer }),
  getInterruptedMission: () =>
    ipcRenderer.invoke(IPC_CHANNELS.MISSION_INTERRUPTED),
  resumeInterruptedMission: (missionId: string, discard?: boolean) =>
    ipcRenderer.invoke(IPC_CHANNELS.MISSION_RESUME_INTERRUPTED, { missionId, discard }),

  // Persistence: mission history, backup/restore (Issue #239)
  listMissions: (limit?: number) =>
    ipcRenderer.invoke(IPC_CHANNELS.MISSIONS_LIST, { limit }),
  getMissionEvents: (missionId: string, afterSeq?: number, limit?: number) =>
    ipcRenderer.invoke(IPC_CHANNELS.MISSION_EVENTS_GET, { missionId, afterSeq, limit }),
  loadReplay: (missionId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.REPLAY_LOAD, { missionId }),
  exportReplay: (missionId: string, outputDir?: string, confirmed?: boolean) =>
    ipcRenderer.invoke(IPC_CHANNELS.REPLAY_EXPORT, { missionId, outputDir, confirmed }),
  exportData: () =>
    ipcRenderer.invoke(IPC_CHANNELS.DATA_EXPORT),
  importData: () =>
    ipcRenderer.invoke(IPC_CHANNELS.DATA_IMPORT),
  getWorkspaceDraft: (id?: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_DRAFT_GET, { id }),
  saveWorkspaceDraft: (id: string, brief: any) =>
    ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_DRAFT_SAVE, { id, brief }),
  validateWorkspaceBrief: (brief: any) =>
    ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_BRIEF_VALIDATE, { brief }),
  addWorkspaceAttachment: (draftId?: string, filePath?: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_ATTACHMENT_ADD, { draftId, filePath }),
  startWorkspaceMission: (brief: any, model?: string, approvedPlan?: any, approvedMode?: any) =>
    ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_MISSION_START, { brief, model, approvedPlan, approvedMode }),
  listMemories: (limit?: number) =>
    ipcRenderer.invoke(IPC_CHANNELS.MEMORY_LIST, { limit }),
  searchMemories: (query: string, k?: number) =>
    ipcRenderer.invoke(IPC_CHANNELS.MEMORY_SEARCH, { query, k }),
  addMemory: (content: string, kind?: string, source?: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.MEMORY_ADD, { content, kind, source }),
  updateMemory: (id: string, content: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.MEMORY_UPDATE, { id, content }),
  deleteMemory: (id: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.MEMORY_DELETE, { id }),
  exportMemories: () =>
    ipcRenderer.invoke(IPC_CHANNELS.MEMORY_EXPORT),
  listTemplates: (category?: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.TEMPLATES_LIST, { category }),
  saveTemplate: (tpl: any) =>
    ipcRenderer.invoke(IPC_CHANNELS.TEMPLATES_SAVE, { tpl }),
  getTemplateVersions: (id: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.TEMPLATES_VERSIONS, { id }),
  restoreTemplateVersion: (id: string, version: number) =>
    ipcRenderer.invoke(IPC_CHANNELS.TEMPLATES_RESTORE, { id, version }),
  importTemplates: (json: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.TEMPLATES_IMPORT, { json }),
  exportTemplates: () =>
    ipcRenderer.invoke(IPC_CHANNELS.TEMPLATES_EXPORT),
  runTemplateBatch: (templateId: string, csv: string, model?: string, dryRun?: boolean) =>
    ipcRenderer.invoke(IPC_CHANNELS.TEMPLATES_BATCH_RUN, { templateId, csv, model, dryRun }),
  listInstructions: () =>
    ipcRenderer.invoke(IPC_CHANNELS.INSTRUCTIONS_LIST),
  addInstruction: (rule: any) =>
    ipcRenderer.invoke(IPC_CHANNELS.INSTRUCTIONS_ADD, { rule }),
  toggleInstruction: (id: string, enabled: boolean) =>
    ipcRenderer.invoke(IPC_CHANNELS.INSTRUCTIONS_TOGGLE, { id, enabled }),
  removeInstruction: (id: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.INSTRUCTIONS_REMOVE, { id }),
  approveInstruction: (id: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.INSTRUCTIONS_APPROVE, { id }),
  compileInstructionsPreview: (url?: string, brief?: string, disableCustomInstructions?: boolean) =>
    ipcRenderer.invoke(IPC_CHANNELS.INSTRUCTIONS_COMPILE_PREVIEW, { url, brief, disableCustomInstructions }),
  listThreads: (query?: string, status?: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.THREADS_LIST, { query, status }),
  createThread: (title: string, parentThreadId?: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.THREADS_CREATE, { title, parentThreadId }),
  getThread: (id: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.THREADS_GET, { id }),
  renameThread: (id: string, title: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.THREADS_RENAME, { id, title }),
  pinThread: (id: string, pinned: boolean) =>
    ipcRenderer.invoke(IPC_CHANNELS.THREADS_PIN, { id, pinned }),
  deleteThread: (id: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.THREADS_DELETE, { id }),
  forkThread: (sourceThreadId: string, title?: string, upToSeq?: number) =>
    ipcRenderer.invoke(IPC_CHANNELS.THREADS_FORK, { sourceThreadId, title, upToSeq }),
  compareThreads: (threadIdA: string, threadIdB: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.THREADS_COMPARE, { threadIdA, threadIdB }),
  exportThread: (id: string, format: 'markdown' | 'json' = 'markdown') =>
    ipcRenderer.invoke(IPC_CHANNELS.THREADS_EXPORT, { id, format }),
  getThreadCarryOver: (threadId: string, reuseEvidence = true) =>
    ipcRenderer.invoke(IPC_CHANNELS.THREADS_CARRYOVER, { threadId, reuseEvidence }),
  sendThreadFollowup: (payload: any) =>
    ipcRenderer.invoke(IPC_CHANNELS.THREADS_FOLLOWUP, payload),
  steerThreadMission: (message: string, type: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.THREADS_STEER, { message, type }),
  getMissionQueue: () =>
    ipcRenderer.invoke(IPC_CHANNELS.THREADS_QUEUE_LIST),
  listRolePrompts: () =>
    ipcRenderer.invoke(IPC_CHANNELS.PROMPTS_LIST),
  setPromptOverlay: (role: string, overlayText: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.PROMPTS_SET_OVERLAY, { role, overlayText }),
  revertPromptOverlay: (role: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.PROMPTS_REVERT_OVERLAY, { role }),
  tryPromptOverlayOnFixtures: (role: string, overlayText: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.PROMPTS_TRY_FIXTURES, { role, overlayText }),
  attemptEditLockedPromptSection: (role: string, sectionId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.PROMPTS_EDIT_LOCKED_ATTEMPT, { role, sectionId }),
  listWatches: () =>
    ipcRenderer.invoke(IPC_CHANNELS.ASSISTANT_LIST_WATCHES),
  registerWatch: (watch: any) =>
    ipcRenderer.invoke(IPC_CHANNELS.ASSISTANT_REGISTER_WATCH, watch),
  toggleWatch: (id: string, enabled: boolean) =>
    ipcRenderer.invoke(IPC_CHANNELS.ASSISTANT_TOGGLE_WATCH, { id, enabled }),
  deleteWatch: (id: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.ASSISTANT_DELETE_WATCH, { id }),
  runWatchNow: (id: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.ASSISTANT_RUN_WATCH_NOW, { id }),
  listInbox: (status?: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.ASSISTANT_LIST_INBOX, { status }),
  inboxAction: (action: string, id?: string, snoozeMinutes?: number) =>
    ipcRenderer.invoke(IPC_CHANNELS.ASSISTANT_INBOX_ACTION, { action, id, snoozeMinutes }),
  getAwayDigest: () =>
    ipcRenderer.invoke(IPC_CHANNELS.ASSISTANT_AWAY_DIGEST),
  pauseAllAssistant: () =>
    ipcRenderer.invoke(IPC_CHANNELS.ASSISTANT_PAUSE_ALL),
  resumeAllAssistant: () =>
    ipcRenderer.invoke(IPC_CHANNELS.ASSISTANT_RESUME_ALL),
  getFiredNotifications: () =>
    ipcRenderer.invoke(IPC_CHANNELS.ASSISTANT_NOTIFICATIONS_GET),
  onInboxUpdate: (cb: (payload: any) => void) => {
    const handler = (_e: any, payload: any) => cb(payload);
    ipcRenderer.on(IPC_CHANNELS.EVENT_INBOX_UPDATE, handler);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.EVENT_INBOX_UPDATE, handler);
  },

  // Settings & Credentials (Issue #133)
  getSettings: () =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_GET),
  updateSettings: (settings: any) =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_UPDATE, { settings }),
  testCredentials: (provider: string, key: string, baseUrl?: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.CREDENTIALS_TEST, { provider, key, baseUrl }),
  setCredential: (provider: string, key: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.CREDENTIALS_SET, { provider, key }),
  getCredentialStatus: () =>
    ipcRenderer.invoke(IPC_CHANNELS.CREDENTIALS_GET_STATUS),
  getModelStatus: (model?: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.MODEL_STATUS, { model }),

  // Replay demo: recorded transcript, no model (#224)
  startDemo: () =>
    ipcRenderer.invoke(IPC_CHANNELS.DEMO_START),
  stopDemo: () =>
    ipcRenderer.invoke(IPC_CHANNELS.DEMO_STOP),

  // Per-worker controls & Governance (#231)
  pauseWorker: (workerId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.WORKER_PAUSE, { workerId }),
  resumeWorker: (workerId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.WORKER_RESUME, { workerId }),
  stopWorker: (workerId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.WORKER_STOP, { workerId }),
  takeoverWorker: (workerId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.WORKER_TAKEOVER, { workerId }),
  getGovernanceMetrics: () =>
    ipcRenderer.invoke(IPC_CHANNELS.GOVERNANCE_GET_METRICS),
  triggerKillSwitch: (reason?: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.KILL_SWITCH_TRIGGER, { reason }),
  resetKillSwitch: () =>
    ipcRenderer.invoke(IPC_CHANNELS.KILL_SWITCH_RESET),
  getKillSwitchStatus: () =>
    ipcRenderer.invoke(IPC_CHANNELS.KILL_SWITCH_GET_STATUS),

  // Push event subscriptions
  onTabsSync: (callback: (snapshot: TabsSnapshot) => void) => {
    ipcRenderer.on(IPC_CHANNELS.EVENT_TABS_SYNC, (_, data) => callback(data));
  },
  onTabPatch: (callback: (patch: TabPatch) => void) => {
    ipcRenderer.on(IPC_CHANNELS.EVENT_TAB_PATCH, (_, data) => callback(data));
  },
  onWorkerEvent: (callback: (data: WorkerEventPayload) => void) => {
    ipcRenderer.on(IPC_CHANNELS.EVENT_WORKER, (_, data) => callback(data));
  },
  onGovernanceMetrics: (callback: (data: any) => void) => {
    ipcRenderer.on(IPC_CHANNELS.EVENT_GOVERNANCE, (_, data) => callback(data));
  },
  onEvidenceEvent: (callback: (data: EvidenceEventPayload) => void) => {
    ipcRenderer.on(IPC_CHANNELS.EVENT_EVIDENCE, (_, data) => callback(data));
  },
  onMissionEvent: (callback: (data: any) => void) => {
    ipcRenderer.on(IPC_CHANNELS.EVENT_MISSION_EVENT, (_, data) => callback(data));
  },
  onMissionStatus: (callback: (data: MissionStatusPayload) => void) => {
    ipcRenderer.on(IPC_CHANNELS.EVENT_MISSION_STATUS, (_, data) => callback(data));
  },
  onMissionQuestion: (callback: (data: MissionQuestionPayload) => void) => {
    ipcRenderer.on(IPC_CHANNELS.EVENT_MISSION_QUESTION, (_, data) => callback(data));
  },
  onTelemetry: (callback: (data: any) => void) => {
    ipcRenderer.on(IPC_CHANNELS.EVENT_TELEMETRY, (_, data) => callback(data));
  },
  onApprovalUpdate: (callback: (items: any[]) => void) => {
    ipcRenderer.on(IPC_CHANNELS.EVENT_APPROVAL_UPDATE, (_, data) => callback(data));
  },
  onLedgerUpdate: (callback: (summary: any) => void) => {
    ipcRenderer.on(IPC_CHANNELS.EVENT_LEDGER_UPDATE, (_, data) => callback(data));
  }
});

// Frames port (#232, ADR 0010): forward the MessagePort from main to the page's main world. Only this window's own
// origin receives it (the chrome is a file:// page, whose origin serialises as "null", so '*' is used with a tag).
ipcRenderer.on(IPC_CHANNELS.FRAMES_PORT, (event) => {
  window.postMessage({ type: 'aegis:frames-port' }, '*', event.ports);
});
