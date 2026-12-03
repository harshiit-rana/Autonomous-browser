/**
 * Project Aegis - Typed IPC Channel Contract & Schemas
 * Single source of truth for all main <-> renderer communications.
 */

export interface TabState {
  id: string;
  url: string;
  title: string;
  favicon?: string;
  isLoading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  isAudible?: boolean;
  isCrashed?: boolean;
  owner: 'user' | string; // 'user' or 'agent:<workerId>'
}

export interface TabsSnapshot {
  tabs: TabState[];
  activeTabId: string | null;
}

export interface TabPatch {
  id: string;
  patch: Partial<TabState>;
}

export interface IPCResult<T = void> {
  ok: boolean;
  data?: T;
  error?: string;
}

export interface TabCreateRequest {
  url?: string;
  isBackground?: boolean;
}

export interface TabNavigateRequest {
  tabId?: string;
  url: string;
}

export interface TabSwitchRequest {
  id: string;
}

export interface TabCloseRequest {
  id: string;
}

export interface DrawerToggleRequest {
  open: boolean;
  width?: number;
}

export interface MissionStartRequest {
  prompt: string;
  model?: string;
  options?: Record<string, any>;
  disableCustomInstructions?: boolean;
}

/**
 * Typed error code (#224): no usable model for the selected provider. It is a normal, expected first-run state, not a
 * failure: the renderer opens Settings on the provider section with `message` and no mission is started.
 */
export const MODEL_NOT_CONFIGURED = 'MODEL_NOT_CONFIGURED' as const;

/** Resolved model provider behind a model name + saved settings. */
export type ModelProviderId = 'gemini' | 'anthropic' | 'openai' | 'ollama';

/** `startMission` refused because a mission is already running (single-mission rule; a queue is #244). */
export const MISSION_ACTIVE = 'MISSION_ACTIVE' as const;

export interface MissionStartResponse {
  started: boolean;
  missionId?: string;
  reason?: 'agent-runtime-not-available' | 'no-api-key' | 'invalid-request' | 'error';
  /** Set when the mission was refused: no usable model, or another mission is still active. */
  code?: typeof MODEL_NOT_CONFIGURED | typeof MISSION_ACTIVE;
  provider?: ModelProviderId;
  message?: string;
}

export interface ModelStatusRequest {
  model?: string;
}

export interface ModelStatusResponse {
  configured: boolean;
  provider: ModelProviderId;
  model: string;
  code?: typeof MODEL_NOT_CONFIGURED;
  /** Actionable text shown in Settings when `configured` is false. */
  message?: string;
  /** Ollama only: the base URL that was tried. */
  baseUrl?: string;
  /** Rough cost of one agent step; `costUSD` is null when the model has no pricing entry. */
  estimate: { costUSD: number | null; promptTokens: number; completionTokens: number };
}

/** Where mission output came from. `demo` = recorded transcript replay, no model ran. */
export type MissionSource = 'live' | 'demo';

export interface DemoStartResponse {
  started: boolean;
  message?: string;
}

export interface WorkerEventPayload {
  id: string;
  name?: string;
  /** Stable per-worker identity (#229): CSS colour and glyph shown next to the name everywhere. */
  color?: string;
  glyph?: string;
  task: string;
  progress: number;
  status: 'running' | 'paused' | 'takeover' | 'stalled' | 'stopped' | 'done' | 'idle' | 'failed';
  /** Swarm workers (#227): same value as `id`, the loop step number and the tool call the worker ran last. */
  workerId?: string;
  step?: number;
  lastAction?: string;
  /** Time of the event (ms since epoch); the e2e uses it to prove workers ran at the same time. */
  at?: number;
}

export interface WorkerControlRequest {
  workerId: string;
}

export interface WorkerControlResponse {
  ok: boolean;
  workerId: string;
  status?: string;
  error?: string;
}

export interface GovernanceMetricsPayload {
  recommendedConcurrency: number;
  limitReason: 'memory' | 'cpu' | 'event_loop' | null;
  limitDescription: string | null;
  cpuPercent: number;
  freeSystemMemMb: number;
  totalSystemMemMb: number;
  appWorkingSetMb: number;
  eventLoopLagMs: number;
  activeWebContentsCount: number;
  isThrottled: boolean;
  metricsAvailable: boolean;
}

export interface EvidenceEventPayload {
  text: string;
  timestamp: string;
  source?: string;
}

export interface MissionStatusPayload {
  missionId?: string;
  status: 'idle' | 'planning' | 'running' | 'paused' | 'waiting_user' | 'waiting_approval' | 'takeover' | 'completed' | 'completed_unverified' | 'failed' | 'cancelled';
  message?: string;
  /** Why the state changed (machine-readable, e.g. `user_pause`, `tab_crashed`, `loop_error`). One event per transition (#226). */
  reason?: string;
  /** Epoch ms of the transition; never decreases within a mission. */
  ts?: number;
  /** 1, 2, 3... per mission; a gap or a repeat means a lost or duplicated event. */
  seq?: number;
  /** `demo` while a recorded replay is playing: the renderer shows the DEMO banner. Absent means a live mission. */
  source?: MissionSource;
}

/** The agent asks the user something and waits (ask_user, a policy approval, a stuck escalation) (#225). */
export interface MissionQuestionPayload {
  missionId: string;
  id: string;
  text: string;
  options?: string[];
  kind: 'question' | 'approval' | 'stuck' | 'handoff' | 'crash';
}

/** A mission that was still running when the app last exited and can be resumed (#226 step 6). */
export interface InterruptedMission {
  missionId: string;
  prompt: string;
  url?: string;
  stepCount: number;
  savedAt: number;
  /** Side-effecting actions already performed (shown to the user before resuming). */
  performed: string[];
  /** An action that was running when the app exited; its outcome is unknown. */
  unknownOutcome?: string;
}

export interface ResumeInterruptedRequest {
  missionId: string;
  /** true: forget the checkpoint instead of resuming. */
  discard?: boolean;
}

export interface MissionAnswerRequest {
  missionId: string;
  questionId: string;
  answer: string;
}

export interface TelemetryEventPayload {
  tokensTotal: number;
  costTotal: number;
  stepTokens?: number;
  stepCost?: number;
}

/** What the agent is doing, drawn by the presence layer (ADR 0011). */
export type PresenceKind = 'move' | 'click' | 'type' | 'scroll' | 'think' | 'needs_you' | 'target';

/**
 * One presence event. x/y are CSS px, viewport-relative, in the top-level frame's space and PRE-zoom; the overlay
 * position is `viewRect.origin + (x * zoom, y * zoom)` (ADR 0011, no DPR term).
 */
export interface PresenceEvent {
  workerId: string;
  seq: number;
  ts: number;
  kind: PresenceKind;
  x: number;
  y: number;
  zoom: number;
  /** The mouse path the executor really dispatched, CSS px, ms since dispatch started. */
  path?: Array<{ x: number; y: number; t: number }>;
  quadRect?: { x: number; y: number; w: number; h: number };
  label?: string;
  /** Typed text so far; already masked (bullets) when the focused field is secret. */
  textPreview?: string;
  /** Worker identity for the cursor chip. */
  name?: string;
  color?: string;
  glyph?: string;
}

/** Main -> presence overlay window, on `presence:event`. */
export type PresenceMessage =
  | { op: 'event'; event: PresenceEvent }
  /** Where a worker's page view is (DIP, relative to the content area); null = the view is hidden. */
  | { op: 'rect'; workerId: string; rect: LayoutRect | null }
  | { op: 'remove'; workerId: string };

// ---------------------------------------------------------------------------------------------------------
// Live Swarm Grid (#232, ADR 0010 frames, ADR 0012 layout)
// ---------------------------------------------------------------------------------------------------------

/** DIP, relative to the window content area (ADR 0012). */
export interface LayoutRect { x: number; y: number; width: number; height: number }

/** `layout:report` renderer -> main. In Grid, `tiles` carries the rect of every tile frame that is fully on screen. */
export interface LayoutReport {
  seq: number;
  dpr: number;
  mode: 'stage' | 'grid' | 'theatre' | 'compact';
  viewport: LayoutRect;
  tiles?: { workerId: string; rect: LayoutRect }[];
}

/** How a grid source is shown right now (ADR 0010): visible = live native view at its tile, parked = hidden and frozen. */
export type WorkerPresentation = 'visible' | 'parked' | 'minimised';

/** One entry of the Grid: a user/agent tab or a swarm worker. `id` is the key used on the frames port. */
export interface GridSource {
  id: string;
  kind: 'tab' | 'worker';
  title: string;
  url: string;
  owner?: string;
  /** Worker identity (#229). */
  name?: string;
  color?: string;
  glyph?: string;
  presentation: WorkerPresentation;
  crashed: boolean;
  loading: boolean;
  isActive: boolean;
  /** Stage currently shows this source. */
  staged: boolean;
}

export interface GridSourcesPayload { sources: GridSource[] }

/** Messages on the dedicated frames MessagePort (posted once per chrome load as `frames:port`). */
export interface FramePortFrame {
  type: 'frame';
  workerId: string;
  seq: number;
  ts: number;
  width: number;
  height: number;
  jpeg: ArrayBuffer;
  source: 'screencast' | 'capturePage' | 'cached';
}
export type FramePortToMain =
  | { type: 'ack'; workerId: string; seq: number }
  | { type: 'subscribe'; workerId: string; maxFps: number; maxWidth?: number; quality?: number }
  | { type: 'unsubscribe'; workerId: string };

export interface RuntimeFlags { testMode: boolean }

export interface PlanPreviewRequest {
  prompt: string;
  model?: string;
}

export interface PlanPreviewResponse {
  ok?: boolean;
  error?: string;
  goal: string;
  mode: 'single' | 'swarm';
  justification: string;
  stages: Array<{
    stageName: string;
    parallelism: number;
    tasks: Array<{
      id: string;
      name: string;
      role: string;
      url?: string;
      instruction: string;
      effectClass: string;
      dependencies: string[];
      requiresApproval?: boolean;
    }>;
  }>;
  steps: Array<{ stepNumber: number; title: string; description: string; toolHint: string }>;
  estimatedCostUSD: number | null;
  estimatedDurationSec: number;
  warnings?: string[];
  skipPreview?: boolean;
}

export interface MissionHistoryItem {
  id: string;
  prompt: string;
  model: string;
  state: string;
  stepCount: number;
  result?: string;
  error?: string;
  createdAt: number;
  updatedAt: number;
}

export interface MissionEventsRequest {
  missionId: string;
  afterSeq?: number;
  limit?: number;
}

export interface MissionEventItem {
  seq: number;
  ts: number;
  kind: string;
  data: unknown;
}

export interface MissionEventsResponse {
  events: MissionEventItem[];
  nextAfterSeq: number | null;
  total: number;
}

export const MISSION_EVENT_KINDS = [
  'step_started',
  'observation',
  'thought',
  'tool_call',
  'tool_result',
  'policy_decision',
  'approval_request',
  'question',
  'evidence',
  'conflict',
  'status',
  'cost',
  'error'
] as const;

export type MissionEventKind = (typeof MISSION_EVENT_KINDS)[number];

export interface MissionEvent {
  seq: number;
  ts: number;
  missionId: string;
  workerId?: string;
  kind: MissionEventKind;
  stepId?: string;
  data: Record<string, any>;
}

const VALID_KINDS = new Set<string>(MISSION_EVENT_KINDS);

export function isMissionEvent(v: unknown): v is MissionEvent {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  if (typeof o.seq !== 'number' || !Number.isFinite(o.seq) || o.seq < 0) return false;
  if (typeof o.ts !== 'number' || !Number.isFinite(o.ts)) return false;
  if (typeof o.missionId !== 'string' || !o.missionId) return false;
  if (typeof o.kind !== 'string' || !VALID_KINDS.has(o.kind)) return false;
  if (o.workerId !== undefined && typeof o.workerId !== 'string') return false;
  if (o.stepId !== undefined && typeof o.stepId !== 'string') return false;
  if (!o.data || typeof o.data !== 'object' || Array.isArray(o.data)) return false;
  return true;
}

export interface LedgerSummaryPayload {
  totalActions: number;
  localReversible: number;
  remoteCompensable: number;
  irreversible: number;
  lastReversibility?: string;
}

export interface ApprovalItemPayload {
  id: string;
  missionId: string;
  step: number;
  tool: string;
  targetLabel?: string;
  targetRef?: string;
  origin: string;
  url: string;
  riskClass: string;
  reason: string;
  screenshotDataUrl?: string;
  createdAt: string;
  status: string;
  staleReason?: string;
}

export interface DataTransferResult {
  cancelled?: boolean;
  path?: string;
  message: string;
}

export const IPC_CHANNELS = {
  // Window & Layout (Issue #138)
  WINDOW_MINIMIZE: 'window:minimize',
  WINDOW_MAXIMIZE: 'window:maximize',
  WINDOW_CLOSE: 'window:close',
  LAYOUT_SET: 'layout:set',
  OVERLAY_SET_ACTIVE: 'overlay:set_active',

  // Tabs & Swarm Grid (Issue #135, #168)
  TAB_CREATE: 'tab:create',
  TAB_NAVIGATE: 'tab:navigate',
  TAB_SWITCH: 'tab:switch',
  TAB_CLOSE: 'tab:close',
  TAB_SYNC_REQUEST: 'tab:sync_request',
  TAB_GO_BACK: 'tab:go_back',
  TAB_GO_FORWARD: 'tab:go_forward',
  TAB_RELOAD: 'tab:reload',
  TAB_REOPEN: 'tab:reopen',
  TAB_DUPLICATE: 'tab:duplicate',
  TAB_PIN: 'tab:pin',
  TAB_MUTE: 'tab:mute',
  // Live Swarm Grid (#232): frames travel on the `frames:port` MessagePort, not on IPC
  FRAMES_PORT: 'frames:port',
  LAYOUT_REPORT: 'layout:report',
  GRID_SOURCES_GET: 'grid:sources_get',
  GRID_PROMOTE: 'grid:promote',
  RUNTIME_FLAGS_GET: 'runtime:flags_get',
  TEST_SPAWN_WORKERS: 'test:spawn_workers',
  TEST_WORKER_ACTION: 'test:worker_action',

  // Standard Browser UX & Fundamentals (Issues #169, #174, #175)
  ZOOM_SET: 'zoom:set',
  ZOOM_IN: 'zoom:in',
  ZOOM_OUT: 'zoom:out',
  ZOOM_RESET: 'zoom:reset',
  FIND_IN_PAGE: 'find:start',
  FIND_STOP: 'find:stop',
  BOOKMARKS_GET: 'bookmarks:get',
  BOOKMARK_ADD: 'bookmark:add',
  HISTORY_GET: 'history:get',
  HISTORY_CLEAR: 'history:clear',
  CONTENT_BLOCKER_GET_STATS: 'content_blocker:get_stats',
  CONTENT_BLOCKER_ALLOW_ORIGIN: 'content_blocker:allow_origin',

  // UI
  DRAWER_TOGGLE: 'drawer:toggle',

  // Mission Lifecycle & Plan Preview (Issue #140)
  MISSION_START: 'mission:start',
  MISSION_PLAN_PREVIEW: 'mission:plan_preview',
  MISSION_PAUSE: 'mission:pause',
  MISSION_RESUME: 'mission:resume',
  MISSION_STEP_ONCE: 'mission:step_once',
  MISSION_CANCEL: 'mission:cancel',
  MISSION_TAKEOVER: 'mission:takeover',
  MISSION_HANDBACK: 'mission:handback',
  MISSION_STEER: 'mission:steer',
  MISSION_UNDO: 'mission:undo',
  MISSION_ANSWER: 'mission:answer',
  APPROVAL_LIST: 'approval:list',
  APPROVAL_RESOLVE: 'approval:resolve',
  EVENT_APPROVAL_UPDATE: 'event:approval_update',
  EVENT_LEDGER_UPDATE: 'event:ledger_update',
  MISSION_INTERRUPTED: 'mission:interrupted',
  MISSION_RESUME_INTERRUPTED: 'mission:resume_interrupted',

  // Persistence: mission history and backup/restore (Issue #239)
  MISSIONS_LIST: 'missions:list',
  MISSION_EVENTS_GET: 'mission:events_get',
  REPLAY_LOAD: 'replay:load',
  REPLAY_EXPORT: 'replay:export',
  MEMORY_LIST: 'memory:list',
  MEMORY_SEARCH: 'memory:search',
  MEMORY_ADD: 'memory:add',
  MEMORY_UPDATE: 'memory:update',
  MEMORY_DELETE: 'memory:delete',
  MEMORY_EXPORT: 'memory:export',
  TEMPLATES_LIST: 'templates:list',
  TEMPLATES_SAVE: 'templates:save',
  TEMPLATES_VERSIONS: 'templates:versions',
  TEMPLATES_RESTORE: 'templates:restore',
  TEMPLATES_IMPORT: 'templates:import',
  TEMPLATES_EXPORT: 'templates:export',
  TEMPLATES_BATCH_RUN: 'templates:batch_run',
  INSTRUCTIONS_LIST: 'instructions:list',
  INSTRUCTIONS_ADD: 'instructions:add',
  INSTRUCTIONS_TOGGLE: 'instructions:toggle',
  INSTRUCTIONS_REMOVE: 'instructions:remove',
  INSTRUCTIONS_APPROVE: 'instructions:approve',
  INSTRUCTIONS_COMPILE_PREVIEW: 'instructions:compile_preview',
  THREADS_LIST: 'threads:list',
  THREADS_CREATE: 'threads:create',
  THREADS_GET: 'threads:get',
  THREADS_RENAME: 'threads:rename',
  THREADS_PIN: 'threads:pin',
  THREADS_DELETE: 'threads:delete',
  THREADS_FORK: 'threads:fork',
  THREADS_COMPARE: 'threads:compare',
  THREADS_EXPORT: 'threads:export',
  THREADS_CARRYOVER: 'threads:carryover',
  THREADS_FOLLOWUP: 'threads:followup',
  THREADS_STEER: 'threads:steer',
  THREADS_QUEUE_LIST: 'threads:queue_list',
  PROMPTS_LIST: 'prompts:list',
  PROMPTS_SET_OVERLAY: 'prompts:set_overlay',
  PROMPTS_REVERT_OVERLAY: 'prompts:revert_overlay',
  PROMPTS_TRY_FIXTURES: 'prompts:try_fixtures',
  PROMPTS_EDIT_LOCKED_ATTEMPT: 'prompts:edit_locked_attempt',
  ASSISTANT_LIST_WATCHES: 'assistant:list_watches',
  ASSISTANT_REGISTER_WATCH: 'assistant:register_watch',
  ASSISTANT_TOGGLE_WATCH: 'assistant:toggle_watch',
  ASSISTANT_DELETE_WATCH: 'assistant:delete_watch',
  ASSISTANT_RUN_WATCH_NOW: 'assistant:run_watch_now',
  ASSISTANT_LIST_INBOX: 'assistant:list_inbox',
  ASSISTANT_INBOX_ACTION: 'assistant:inbox_action',
  ASSISTANT_AWAY_DIGEST: 'assistant:away_digest',
  ASSISTANT_PAUSE_ALL: 'assistant:pause_all',
  ASSISTANT_RESUME_ALL: 'assistant:resume_all',
  ASSISTANT_NOTIFICATIONS_GET: 'assistant:notifications_get',
  EVENT_INBOX_UPDATE: 'event:inbox_update',
  DATA_EXPORT: 'data:export',
  DATA_IMPORT: 'data:import',
  WORKSPACE_DRAFT_GET: 'workspace:draft:get',
  WORKSPACE_DRAFT_SAVE: 'workspace:draft:save',
  WORKSPACE_BRIEF_VALIDATE: 'workspace:brief:validate',
  WORKSPACE_MISSION_START: 'workspace:mission:start',
  WORKSPACE_ATTACHMENT_ADD: 'workspace:attachment:add',

  // Settings & Credentials
  SETTINGS_GET: 'settings:get',
  SETTINGS_UPDATE: 'settings:update',
  CREDENTIALS_TEST: 'credentials:test',
  CREDENTIALS_SET: 'credentials:set',
  CREDENTIALS_GET_STATUS: 'credentials:get_status',
  MODEL_STATUS: 'model:status',
  DEMO_START: 'demo:start',
  DEMO_STOP: 'demo:stop',

  // Security & Audit (Issues #160, #164)
  KILL_SWITCH_TRIGGER: 'security:kill_switch_trigger',
  KILL_SWITCH_RESET: 'security:kill_switch_reset',
  KILL_SWITCH_GET_STATUS: 'security:kill_switch_get_status',
  AUDIT_LOG_GET: 'security:audit_log_get',
  AUDIT_LOG_VERIFY: 'security:audit_log_verify',

  // Per-worker controls & Resource Governance (Issue #231 [SWX-05])
  WORKER_PAUSE: 'worker:pause',
  WORKER_RESUME: 'worker:resume',
  WORKER_STOP: 'worker:stop',
  WORKER_TAKEOVER: 'worker:takeover',
  GOVERNANCE_GET_METRICS: 'governance:get_metrics',

  // Push Events from Main to Renderer
  EVENT_TABS_SYNC: 'tabs:sync',
  EVENT_TAB_PATCH: 'tab:patch',
  EVENT_WORKER: 'worker:event',
  EVENT_GOVERNANCE: 'governance:metrics',
  EVENT_EVIDENCE: 'evidence:event',
  EVENT_MISSION_EVENT: 'mission:event',
  EVENT_MISSION_STATUS: 'mission:status',
  EVENT_TELEMETRY: 'telemetry:event',
  EVENT_PRESENCE: 'presence:event',
  EVENT_GRID_SOURCES: 'grid:sources',
  EVENT_MISSION_QUESTION: 'mission:question'
} as const;

export type IPCChannelName = typeof IPC_CHANNELS[keyof typeof IPC_CHANNELS];
