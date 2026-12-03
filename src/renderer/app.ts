/**
 * Project Aegis - Mission Control & Chrome UX Controller
 * Implements: Issues #134, #135, #136, #137, #138, #139, #140, #141, #142, #143, #211, #214
 */

import { OmnibarParser, type OmnibarMode } from '../ui/omnibar_parser.js';
import { ChoreographyEngine, FrameBudgetMonitor, type MotionInputEvent, type MotionMode } from '../ui/motion_engine.js';
import { HistoryPanel } from './history_panel.js';
import { MissionTimeline, type TimelineFilter } from './timeline.js';
import { SwarmGrid, nextLayoutSeq } from './swarm_grid.js';
import { PromptWorkspacePane } from './workspace_pane.js';
import {
  TabState,
  TabsSnapshot,
  TabPatch,
  WorkerEventPayload,
  EvidenceEventPayload,
  GridSourcesPayload,
  MissionStatusPayload,
  MissionQuestionPayload,
  MODEL_NOT_CONFIGURED,
  MISSION_ACTIVE
} from '../ipc/contract.js';

function sanitizeText(str: string): string {
  if (!str) return '';
  return str.replace(/[\u0000-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E]/g, '').trim();
}

type TimelineCategory = 'all' | 'actions' | 'thoughts' | 'evidence' | 'errors';

export class BrowserApp {
  // Omnibar & Navigation
  private omnibarInput: HTMLInputElement;
  private swarmRunBtn: HTMLButtonElement;
  private drawerToggleBtn: HTMLButtonElement;
  private swarmDrawer: HTMLElement;
  private tabsContainer: HTMLElement;
  private newTabBtn: HTMLButtonElement;
  private modelSelect: HTMLSelectElement;

  // Real Controls (Issue #139, #231)
  private pauseBtn: HTMLButtonElement;
  private stepOnceBtn: HTMLButtonElement;
  private takeoverBtn: HTMLButtonElement;
  private undoBtn: HTMLButtonElement;
  private reversibilityBadge: HTMLElement;
  private approvalInbox: HTMLElement;
  private approvalInboxCount: HTMLElement;
  private approvalInboxList: HTMLElement;
  private cancelMissionBtn: HTMLButtonElement;
  private killSwitchBtn: HTMLButtonElement;

  // Layout Switcher (Issue #138)
  private layoutStageBtn: HTMLButtonElement;
  private layoutGridBtn: HTMLButtonElement;
  private layoutTheatreBtn: HTMLButtonElement;
  private currentLayout: 'stage' | 'grid' | 'theatre' = 'stage';

  // Draggable Pane Resizer (Issue #138)
  private paneResizer: HTMLElement;
  private isResizing = false;
  private drawerWidth = 340;

  // Swarm Grid & Presence Overlay (Issues #135, #136)
  private swarmGridContainer: HTMLElement;
  private swarmGrid: SwarmGrid;

  // Live Timeline & Steering (Issues #137, #211)
  private evidenceFeed: HTMLElement;
  private steeringInput: HTMLInputElement;
  private steeringSendBtn: HTMLButtonElement;
  private currentFilter: TimelineCategory = 'all';

  // Telemetry Stats (Issue #141)
  private workerCardsContainer: HTMLElement;
  private workerCountStat: HTMLElement;
  private tokensStat: HTMLElement;
  private costStat: HTMLElement;

  // Plan Preview Modal (Issues #140, #228)
  private planPreviewModal: HTMLElement;
  private planGoalText: HTMLElement;
  private planModeBadge: HTMLElement;
  private planJustificationText: HTMLElement;
  private switchSinglePlanBtn: HTMLButtonElement;
  private planStepsContainer: HTMLElement;
  private planEstDuration: HTMLElement;
  private planEstCost: HTMLElement;
  private closePlanBtn: HTMLButtonElement;
  private cancelPlanBtn: HTMLButtonElement;
  private executePlanBtn: HTMLButtonElement;
  private pendingPlanPrompt: string | null = null;
  private pendingPreviewPlan: any | null = null;

  // Settings Modal (Issues #129, #133)
  private settingsBtn: HTMLButtonElement;
  private settingsModal: HTMLElement;
  private closeSettingsBtn: HTMLButtonElement;
  private cancelSettingsBtn: HTMLButtonElement;
  private saveSettingsBtn: HTMLButtonElement;
  private settingsProvider: HTMLSelectElement;
  private settingsGeminiKey: HTMLInputElement;
  private settingsAnthropicKey: HTMLInputElement;
  private settingsOpenaiKey: HTMLInputElement;
  private settingsOllamaUrl: HTMLInputElement;
  private settingsSkipLowRiskPreview: HTMLInputElement;
  private settingsNotice: HTMLElement;
  private demoBanner: HTMLElement;
  private groupGeminiKey: HTMLElement;
  private groupAnthropicKey: HTMLElement;
  private groupOpenaiKey: HTMLElement;
  private groupOllamaUrl: HTMLElement;
  private settingsStatusMsg: HTMLElement;
  private settingsMotionMode!: HTMLSelectElement;

  // State
  private isPaused = false;
  private isTakeover = false;
  private currentTabs: TabState[] = [];
  private activeTabId: string | null = null;
  private activeWorkers: Map<string, WorkerEventPayload> = new Map();
  private motionEngine = new ChoreographyEngine();
  private frameBudget = new FrameBudgetMonitor({ budgetMs: 20, sustainMs: 3000 });
  private configuredMotionMode: MotionMode = 'full';
  private motionSeq = 0;
  private governanceLimitDesc: string | null = null;
  private timeline!: MissionTimeline;

  constructor() {
    if (window.location.search.includes('lab=1')) {
      window.location.replace('./lab.html');
    }
    this.omnibarInput = document.getElementById('omnibar-input') as HTMLInputElement;
    this.swarmRunBtn = document.getElementById('swarm-run-btn') as HTMLButtonElement;
    this.drawerToggleBtn = document.getElementById('toggle-drawer-btn') as HTMLButtonElement;
    this.swarmDrawer = document.getElementById('swarm-drawer') as HTMLElement;
    this.tabsContainer = document.getElementById('tabs-container') as HTMLElement;
    this.newTabBtn = document.getElementById('new-tab-btn') as HTMLButtonElement;
    this.modelSelect = document.getElementById('model-select') as HTMLSelectElement;

    // Controls
    this.pauseBtn = document.getElementById('pause-agent-btn') as HTMLButtonElement;
    this.stepOnceBtn = document.getElementById('step-once-btn') as HTMLButtonElement;
    this.takeoverBtn = document.getElementById('takeover-btn') as HTMLButtonElement;
    this.undoBtn = document.getElementById('undo-btn') as HTMLButtonElement;
    this.reversibilityBadge = document.getElementById('reversibility-badge') as HTMLElement;
    this.approvalInbox = document.getElementById('approval-inbox') as HTMLElement;
    this.approvalInboxCount = document.getElementById('approval-inbox-count') as HTMLElement;
    this.approvalInboxList = document.getElementById('approval-inbox-list') as HTMLElement;
    this.cancelMissionBtn = document.getElementById('cancel-mission-btn') as HTMLButtonElement;
    this.killSwitchBtn = document.getElementById('kill-switch-btn') as HTMLButtonElement;

    // Layout
    this.layoutStageBtn = document.getElementById('layout-stage-btn') as HTMLButtonElement;
    this.layoutGridBtn = document.getElementById('layout-grid-btn') as HTMLButtonElement;
    this.layoutTheatreBtn = document.getElementById('layout-theatre-btn') as HTMLButtonElement;
    this.paneResizer = document.getElementById('pane-resizer') as HTMLElement;
    this.swarmGridContainer = document.getElementById('swarm-grid-container') as HTMLElement;

    // Timeline & Steering
    this.evidenceFeed = document.getElementById('evidence-feed') as HTMLElement;
    this.steeringInput = document.getElementById('steering-input') as HTMLInputElement;
    this.steeringSendBtn = document.getElementById('steering-send-btn') as HTMLButtonElement;

    // Telemetry
    this.workerCardsContainer = document.getElementById('worker-cards-container') as HTMLElement;
    this.workerCountStat = document.getElementById('worker-count-stat') as HTMLElement;
    this.tokensStat = document.getElementById('tokens-stat') as HTMLElement;
    this.costStat = document.getElementById('cost-stat') as HTMLElement;

    // Plan Preview
    this.planPreviewModal = document.getElementById('plan-preview-modal') as HTMLElement;
    this.planGoalText = document.getElementById('plan-goal-text') as HTMLElement;
    this.planModeBadge = document.getElementById('plan-mode-badge') as HTMLElement;
    this.planJustificationText = document.getElementById('plan-justification-text') as HTMLElement;
    this.switchSinglePlanBtn = document.getElementById('switch-single-plan-btn') as HTMLButtonElement;
    this.planStepsContainer = document.getElementById('plan-steps-container') as HTMLElement;
    this.planEstDuration = document.getElementById('plan-est-duration') as HTMLElement;
    this.planEstCost = document.getElementById('plan-est-cost') as HTMLElement;
    this.closePlanBtn = document.getElementById('close-plan-btn') as HTMLButtonElement;
    this.cancelPlanBtn = document.getElementById('cancel-plan-btn') as HTMLButtonElement;
    this.executePlanBtn = document.getElementById('execute-plan-btn') as HTMLButtonElement;

    // Settings
    this.settingsBtn = document.getElementById('settings-btn') as HTMLButtonElement;
    this.settingsModal = document.getElementById('settings-modal') as HTMLElement;
    this.closeSettingsBtn = document.getElementById('close-settings-btn') as HTMLButtonElement;
    this.cancelSettingsBtn = document.getElementById('cancel-settings-btn') as HTMLButtonElement;
    this.saveSettingsBtn = document.getElementById('save-settings-btn') as HTMLButtonElement;
    this.settingsProvider = document.getElementById('settings-provider') as HTMLSelectElement;
    this.settingsGeminiKey = document.getElementById('settings-gemini-key') as HTMLInputElement;
    this.settingsAnthropicKey = document.getElementById('settings-anthropic-key') as HTMLInputElement;
    this.settingsOpenaiKey = document.getElementById('settings-openai-key') as HTMLInputElement;
    this.settingsOllamaUrl = document.getElementById('settings-ollama-url') as HTMLInputElement;
    this.settingsSkipLowRiskPreview = document.getElementById('settings-skip-low-risk-preview') as HTMLInputElement;
    this.settingsNotice = document.getElementById('settings-notice') as HTMLElement;
    this.demoBanner = document.getElementById('demo-banner') as HTMLElement;
    this.groupGeminiKey = document.getElementById('group-gemini-key') as HTMLElement;
    this.groupAnthropicKey = document.getElementById('group-anthropic-key') as HTMLElement;
    this.groupOpenaiKey = document.getElementById('group-openai-key') as HTMLElement;
    this.groupOllamaUrl = document.getElementById('group-ollama-url') as HTMLElement;
    this.settingsStatusMsg = document.getElementById('settings-status-msg') as HTMLElement;
    this.settingsMotionMode = document.getElementById('settings-motion-mode') as HTMLSelectElement;

    // Live Swarm Grid (#232). The frames port is handed over by the preload with window.postMessage.
    this.swarmGrid = new SwarmGrid(this.swarmGridContainer, (window as any).aegis || {}, {
      testMode: false,
      onPromote: () => this.setLayout('stage')
    });
    window.addEventListener('message', (ev: MessageEvent) => {
      if (ev.source === window && ev.data?.type === 'aegis:frames-port' && ev.ports?.[0]) this.swarmGrid.attachPort(ev.ports[0]);
    });

    this.bindEvents();
    this.bindLayoutEvents();
    this.bindControls();
    this.bindSettingsEvents();
    this.timeline = new MissionTimeline(this.evidenceFeed);
    new HistoryPanel();
    this.initMotion();
    this.registerBridgeListeners();

    // Initial snapshot request
    const aegis = (window as any).aegis;
    if (aegis?.requestTabsSync) {
      aegis.requestTabsSync();
    }
  }

  private registerBridgeListeners(): void {
    const aegis = (window as any).aegis;
    if (!aegis) return;

    // Tab synchronization
    aegis.onTabsSync((snapshot: TabsSnapshot) => {
      this.currentTabs = snapshot.tabs;
      this.activeTabId = snapshot.activeTabId;
      this.renderTabs();
    });

    // Live Grid sources (tabs + workers, with their presentation) pushed by the main process (#232)
    aegis.onGridSources?.((data: GridSourcesPayload) => {
      this.swarmGrid.setSources(data.sources || []);
    });
    aegis.getRuntimeFlags?.().then((res: any) => {
      if (res?.data?.testMode) this.swarmGrid.enableTestStats();
    }).catch(() => {});

    aegis.onTabPatch((patchData: TabPatch) => {
      const tab = this.currentTabs.find(t => t.id === patchData.id);
      if (tab) {
        Object.assign(tab, patchData.patch);
        this.updateTabElement(tab);
      }
    });

    // Worker status updates
    aegis.onWorkerEvent((data: WorkerEventPayload) => {
      const isNew = !this.activeWorkers.has(data.id);
      this.activeWorkers.set(data.id, data);
      this.renderWorkerCards(isNew ? data.id : undefined, data.status === 'failed' ? data.id : undefined);
      this.swarmGrid.onWorkerEvent(data);
    });

    // Replay demo banner (#224): shown while a demo transcript plays, and for its final result
    aegis.onMissionStatus?.((data: MissionStatusPayload) => {
      if (data.source === 'demo') {
        this.demoBanner.classList.toggle('hidden', data.status !== 'running' && data.status !== 'completed' && data.status !== 'planning');
        this.addTimelineItem(`[DEMO] ${data.message || data.status}`, undefined, 'actions');
      } else if (data.status === 'running' || data.status === 'planning') {
        this.demoBanner.classList.add('hidden');
      }
    });

    // Agent question / approval card (#225, #238): the loop waits (no model calls) until this is answered.
    aegis.onMissionQuestion?.((q: MissionQuestionPayload) => this.showQuestion(q));
    aegis.onApprovalUpdate?.((items: any[]) => this.renderApprovalInbox(items));
    aegis.onLedgerUpdate?.((summary: any) => this.updateLedgerBadge(summary));
    void aegis.getPendingApprovals?.().then((res: any) => {
      const items = Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []);
      if (items.length > 0) this.renderApprovalInbox(items);
    }).catch(() => {});
    aegis.onMissionStatus?.((data: MissionStatusPayload) => {
      this.applyMissionStatus(data);
      // The crash banner is a question on a PAUSED mission: it stays until answered.
      const keep = data.status === 'waiting_user' || data.status === 'waiting_approval' || (data.status === 'paused' && data.reason === 'tab_crashed');
      if (!keep) this.hideQuestion();
      if (!document.getElementById('threads-modal')?.classList.contains('hidden')) {
        void this.refreshThreadsModal();
      }
    });
    void this.checkInterruptedMission();

    // Structured MissionEvent stream (#235 [LIV-04]) + legacy fallback for local UI messages
    aegis.onMissionEvent?.((ev: any) => {
      this.timeline.pushEvent(ev);
      if (ev?.kind === 'evidence') {
        const intent = this.triggerMotion({ type: 'evidence', workerId: ev.workerId, text: ev.data?.text });
        const firstItem = this.evidenceFeed.querySelector('.tl-card') as HTMLElement | null;
        if (firstItem && intent) {
          this.animateMotionElement(
            firstItem,
            intent.usesTransform
              ? [{ opacity: 0.25, transform: 'translateX(-8px)' }, { opacity: 1, transform: 'translateX(0)' }]
              : [{ opacity: 0.45 }, { opacity: 1 }],
            intent.durationMs,
            intent.easing,
            intent.usesTransform
          );
        }
      }
    });

    // Evidence & Activity Timeline feed (legacy / demo fallback when onMissionEvent not emitted)
    aegis.onEvidenceEvent((data: EvidenceEventPayload) => {
      if (!aegis.onMissionEvent) {
        this.addTimelineItem(data.text, data.timestamp);
      }
    });

    // Telemetry stats & Resource Governance (#141, #231)
    aegis.onGovernanceMetrics?.((g: any) => {
      this.governanceLimitDesc = g?.limitDescription || null;
      this.updateWorkerCountLabel();
    });
    aegis.onTelemetry((data: { tokensTotal: number; costTotal: number }) => {
      if (this.tokensStat) {
        this.tokensStat.textContent = data.tokensTotal.toLocaleString();
      }
      if (this.costStat) {
        this.costStat.textContent = `$${data.costTotal.toFixed(4)}`;
      }
    });
  }

  // ==========================================
  // Layout & Resizing (#138)
  // ==========================================
  private bindLayoutEvents(): void {
    const aegis = (window as any).aegis;

    this.layoutStageBtn.addEventListener('click', () => {
      this.setLayout('stage');
    });

    this.layoutGridBtn.addEventListener('click', () => {
      this.setLayout('grid');
    });

    this.layoutTheatreBtn.addEventListener('click', () => {
      this.setLayout('theatre');
    });

    const viewportEl = document.getElementById('webview-viewport');
    const reportViewport = () => {
      const compact = window.innerWidth < 900;
      document.body.classList.toggle('compact-layout', compact);
      if (!viewportEl || this.currentLayout === 'grid') return;
      const r = viewportEl.getBoundingClientRect();
      void aegis?.reportLayout?.({
        seq: nextLayoutSeq(),
        dpr: window.devicePixelRatio || 1,
        mode: compact ? 'compact' : this.currentLayout,
        viewport: { x: r.left, y: r.top, width: r.width, height: r.height },
        tiles: []
      });
    };

    if (viewportEl && typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(() => reportViewport()).observe(viewportEl);
    }
    window.addEventListener('resize', () => reportViewport());
    window.addEventListener('load', () => reportViewport());
    requestAnimationFrame(() => reportViewport());
    reportViewport();

    void aegis?.getSettings?.().then((res: any) => {
      const s = res?.data || res;
      if (typeof s?.drawerWidth === 'number' && s.drawerWidth >= 260 && s.drawerWidth <= 600) {
        this.drawerWidth = s.drawerWidth;
        this.swarmDrawer.style.width = `${s.drawerWidth}px`;
      }
      if (s?.layoutMode && ['stage', 'grid', 'theatre'].includes(s.layoutMode) && s.layoutMode !== this.currentLayout) {
        this.setLayout(s.layoutMode, false);
      }
      reportViewport();
    }).catch(() => {});

    // Draggable & keyboard-accessible Resizer (#138, #237)
    this.paneResizer.addEventListener('mousedown', () => {
      this.isResizing = true;
      this.paneResizer.classList.add('active');
    });

    this.paneResizer.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const delta = e.key === 'ArrowLeft' ? 16 : -16;
      this.drawerWidth = Math.max(260, Math.min(600, this.drawerWidth + delta));
      this.swarmDrawer.style.width = `${this.drawerWidth}px`;
      aegis?.toggleDrawer(true, this.drawerWidth);
      void aegis?.updateSettings?.({ drawerWidth: this.drawerWidth });
      reportViewport();
    });

    window.addEventListener('mousemove', (e: MouseEvent) => {
      if (!this.isResizing) return;
      const newWidth = Math.max(260, Math.min(600, window.innerWidth - e.clientX));
      this.drawerWidth = newWidth;
      this.swarmDrawer.style.width = `${newWidth}px`;
      aegis?.toggleDrawer(true, newWidth);
      reportViewport();
    });

    window.addEventListener('mouseup', () => {
      if (this.isResizing) {
        this.isResizing = false;
        this.paneResizer.classList.remove('active');
        void aegis?.updateSettings?.({ drawerWidth: this.drawerWidth });
      }
    });
  }

  private setLayout(mode: 'stage' | 'grid' | 'theatre', persist = true): void {
    this.currentLayout = mode;
    this.layoutStageBtn.classList.toggle('active', mode === 'stage');
    this.layoutGridBtn.classList.toggle('active', mode === 'grid');
    this.layoutTheatreBtn.classList.toggle('active', mode === 'theatre');

    const aegis = (window as any).aegis;
    aegis?.setLayoutMode?.(mode);
    if (persist) {
      void aegis?.updateSettings?.({ layoutMode: mode });
    }

    this.swarmGridContainer.classList.toggle('hidden', mode !== 'grid');
    this.swarmGrid.setActive(mode === 'grid');
    if (mode !== 'grid') {
      const viewportEl = document.getElementById('webview-viewport');
      if (viewportEl) {
        const r = viewportEl.getBoundingClientRect();
        void aegis?.reportLayout?.({
          seq: nextLayoutSeq(),
          dpr: window.devicePixelRatio || 1,
          mode: window.innerWidth < 900 ? 'compact' : mode,
          viewport: { x: r.left, y: r.top, width: r.width, height: r.height },
          tiles: []
        });
      }
    }
  }

  // ==========================================
  // Real Controls & Steering (#139, #211, #214)
  // ==========================================
  private bindControls(): void {
    const aegis = (window as any).aegis;

    // Pause / Resume: the label follows the mission:status events from the main process (#226), never a local toggle,
    // so it cannot disagree with the real state (it used to flip even when nothing was running).
    this.pauseBtn.addEventListener('click', () => {
      if (this.missionStatus === 'paused') aegis?.resumeMission?.();
      else if (this.missionStatus === 'running') aegis?.pauseMission?.();
    });

    this.stepOnceBtn?.addEventListener('click', () => {
      if (this.missionStatus === 'paused' || this.missionStatus === 'running') {
        aegis?.stepOnceMission?.();
      }
    });

    // Manual Takeover / Hand Back, same rule
    this.takeoverBtn.addEventListener('click', () => {
      if (this.missionStatus === 'takeover') aegis?.handBackMission?.();
      else if (this.missionStatus === 'running' || this.missionStatus === 'paused') aegis?.takeoverMission?.();
    });

    // Undo Last Action (Issue #214)
    this.undoBtn.addEventListener('click', async () => {
      if (aegis?.undoAction) {
        const res = await aegis.undoAction();
        const msg = res?.data?.message || (res?.ok ? 'Last action undone' : 'Nothing to undo');
        this.addTimelineItem(`[Undo] ${msg}`, undefined, 'actions');
      }
    });

    // Cancel Running Mission
    this.cancelMissionBtn.addEventListener('click', () => {
      aegis?.cancelMission?.();
      this.addTimelineItem('[Mission] Cancelled by user', undefined, 'errors');
    });

    // Global Kill Switch (#231, #238)
    this.killSwitchBtn?.addEventListener('click', () => {
      aegis?.triggerKillSwitch?.('Emergency Kill Switch clicked');
      this.addTimelineItem('[Kill Switch] Halted all agents and closed agent tabs', undefined, 'errors');
    });
    window.addEventListener('keydown', (e) => {
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'x') {
        e.preventDefault();
        aegis?.triggerKillSwitch?.('Keyboard shortcut Ctrl+Shift+X');
        this.addTimelineItem('[Kill Switch] Halted all agents (Ctrl+Shift+X)', undefined, 'errors');
      }
    });

    // Mid-Run Steering (Issue #211)
    const sendSteering = () => {
      const text = this.steeringInput.value.trim();
      if (!text) return;
      this.steeringInput.value = '';
      aegis?.steerMission?.(text, 'steering');
      this.addTimelineItem(`[Steer] "${text}"`, undefined, 'thoughts');
    };

    this.steeringSendBtn.addEventListener('click', sendSteering);
    this.steeringInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') sendSteering();
    });

    // Timeline Filter Chips (Issues #137, #235)
    document.querySelectorAll('.filter-chip[data-filter]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        document.querySelectorAll('.filter-chip[data-filter]').forEach(b => b.classList.remove('active'));
        const target = e.currentTarget as HTMLElement;
        target.classList.add('active');
        this.currentFilter = (target.dataset.filter || 'all') as TimelineCategory;
        this.timeline.setCategoryFilter((target.dataset.filter || 'all') as TimelineFilter);
      });
    });
  }

  private openQuestion: MissionQuestionPayload | null = null;
  private missionStatus: MissionStatusPayload['status'] = 'idle';
  private omnibarMode: OmnibarMode = 'auto';
  private workspacePane: PromptWorkspacePane | null = null;

  /** Pause/Takeover buttons and their labels are a pure function of the mission status (#226). */
  private applyMissionStatus(data: MissionStatusPayload): void {
    if (data.source === 'demo') return;
    this.missionStatus = data.status;
    this.workspacePane?.setMissionActive(data.status === 'running' || data.status === 'planning' || data.status === 'paused' || data.status === 'takeover' || data.status === 'waiting_user' || data.status === 'waiting_approval');
    this.isPaused = data.status === 'paused';
    this.isTakeover = data.status === 'takeover';
    this.pauseBtn.textContent = this.isPaused ? 'Resume' : 'Pause';
    this.pauseBtn.className = this.isPaused ? 'badge-btn' : 'badge-btn warning';
    this.pauseBtn.disabled = !(data.status === 'running' || data.status === 'paused') || (data.status === 'paused' && data.reason === 'tab_crashed');
    if (this.stepOnceBtn) {
      this.stepOnceBtn.disabled = !(data.status === 'running' || data.status === 'paused') || (data.status === 'paused' && data.reason === 'tab_crashed');
    }
    this.takeoverBtn.textContent = this.isTakeover ? 'Hand Back' : 'Takeover';
    this.takeoverBtn.className = this.isTakeover ? 'badge-btn warning' : 'badge-btn danger';
    this.takeoverBtn.disabled = !(data.status === 'running' || data.status === 'paused' || data.status === 'takeover');
    this.addTimelineItem(`[Status] ${data.status}${data.reason ? ` (${data.reason})` : ''}`, undefined, 'actions');
  }

  private updateLedgerBadge(summary: { totalActions?: number; localReversible?: number; remoteCompensable?: number; irreversible?: number; lastReversibility?: string } | null | undefined): void {
    if (!summary || !this.undoBtn || !this.reversibilityBadge) return;
    const revCount = summary.localReversible ?? 0;
    this.undoBtn.textContent = revCount > 0 ? `Undo (${revCount})` : 'Undo';
    const last = summary.lastReversibility;
    if (!last) {
      this.reversibilityBadge.classList.add('hidden');
      this.reversibilityBadge.textContent = '';
      return;
    }
    const labelMap: Record<string, { text: string; cls: string }> = {
      read_only: { text: 'Read-Only', cls: 'rev-read' },
      local_reversible: { text: 'Reversible', cls: 'rev-local' },
      remote_reversible_with_compensation: { text: 'Compensatable', cls: 'rev-remote' },
      irreversible: { text: 'Irreversible', cls: 'rev-irrev' }
    };
    const info = labelMap[last] || { text: last, cls: 'rev-read' };
    this.reversibilityBadge.className = `reversibility-badge ${info.cls}`;
    this.reversibilityBadge.textContent = info.text;
  }

  private renderApprovalInbox(items: any[]): void {
    if (!this.approvalInbox || !this.approvalInboxList || !this.approvalInboxCount) return;
    const list = Array.isArray(items) ? items : [];
    this.approvalInboxCount.textContent = String(list.length);
    this.approvalInboxList.replaceChildren();
    if (list.length === 0) {
      this.approvalInbox.classList.add('hidden');
      return;
    }
    this.approvalInbox.classList.remove('hidden');
    const aegis = (window as any).aegis;
    for (const item of list) {
      const card = document.createElement('div');
      card.className = 'approval-card';
      card.dataset.approvalId = String(item.id || '');

      const head = document.createElement('div');
      head.className = 'approval-card-head';
      const risk = document.createElement('span');
      risk.className = 'approval-risk';
      risk.textContent = String(item.riskClass || 'approval');
      const origin = document.createElement('span');
      origin.className = 'approval-origin';
      origin.textContent = String(item.origin || 'unknown');
      head.append(risk, origin);

      const desc = document.createElement('div');
      desc.className = 'approval-desc';
      desc.textContent = `${item.tool}${item.targetLabel ? ` "${item.targetLabel}"` : ''}: ${item.reason || ''}`;

      card.append(head, desc);

      if (typeof item.screenshotDataUrl === 'string' && item.screenshotDataUrl.startsWith('data:image/')) {
        const img = document.createElement('img');
        img.className = 'approval-preview';
        img.src = item.screenshotDataUrl;
        img.alt = 'Target preview';
        card.appendChild(img);
      }

      const actions = document.createElement('div');
      actions.className = 'approval-actions';
      const approveBtn = document.createElement('button');
      approveBtn.type = 'button';
      approveBtn.className = 'badge-btn';
      approveBtn.dataset.action = 'approve';
      approveBtn.textContent = 'Approve';
      approveBtn.addEventListener('click', async () => {
        approveBtn.disabled = true;
        denyBtn.disabled = true;
        const res = await aegis?.resolveApproval?.(item.id, true);
        const stale = res?.data?.staleReason || res?.staleReason;
        if (stale) this.showToast(`Approval stale: ${stale}`);
      });

      const denyBtn = document.createElement('button');
      denyBtn.type = 'button';
      denyBtn.className = 'badge-btn danger';
      denyBtn.dataset.action = 'deny';
      denyBtn.textContent = 'Deny';
      denyBtn.addEventListener('click', async () => {
        approveBtn.disabled = true;
        denyBtn.disabled = true;
        await aegis?.resolveApproval?.(item.id, false);
      });

      actions.append(approveBtn, denyBtn);
      card.appendChild(actions);
      this.approvalInboxList.appendChild(card);
    }
  }

  /** A short-lived message at the bottom of the window (e.g. MISSION_ACTIVE). */
  private showToast(message: string): void {
    const t = document.createElement('div');
    t.className = 'aegis-toast';
    t.setAttribute('role', 'status');
    t.textContent = sanitizeText(message);
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 5000);
  }

  /** "Resume interrupted mission" banner: shown at launch when the last run left a mission unfinished (#226 step 6). */
  private async checkInterruptedMission(): Promise<void> {
    const aegis = (window as any).aegis;
    if (!aegis?.getInterruptedMission) return;
    const res = await aegis.getInterruptedMission();
    const m = res?.data;
    if (!m?.missionId) return;
    const bar = document.createElement('div');
    bar.id = 'interrupted-banner';
    bar.className = 'interrupted-banner';
    const text = document.createElement('span');
    const unknown = m.unknownOutcome ? ` One action was running when the app closed and its outcome is unknown (${sanitizeText(m.unknownOutcome)}); the agent will check the page first.` : '';
    text.textContent = `Interrupted mission: "${sanitizeText(String(m.prompt)).slice(0, 80)}" (${m.stepCount} step(s) done${m.performed?.length ? `, ${m.performed.length} with side effects that will NOT be repeated` : ''}).${unknown}`;
    const resume = document.createElement('button');
    resume.id = 'interrupted-resume-btn';
    resume.className = 'badge-btn';
    resume.textContent = 'Resume interrupted mission';
    const discard = document.createElement('button');
    discard.id = 'interrupted-discard-btn';
    discard.className = 'badge-btn danger';
    discard.textContent = 'Discard';
    resume.addEventListener('click', async () => {
      bar.remove();
      const r = await aegis.resumeInterruptedMission(m.missionId);
      if (!r?.data?.started) this.showToast(r?.data?.message || r?.error || 'Could not resume the mission');
      else this.addTimelineItem(`[Mission] Resumed interrupted mission "${sanitizeText(String(m.prompt)).slice(0, 60)}"`, undefined, 'actions');
    });
    discard.addEventListener('click', () => { bar.remove(); void aegis.resumeInterruptedMission(m.missionId, true); });
    bar.append(text, resume, discard);
    document.body.appendChild(bar);
  }

  private showQuestion(q: MissionQuestionPayload): void {
    const card = document.getElementById('question-card');
    const text = document.getElementById('question-text');
    const kind = document.getElementById('question-kind');
    const opts = document.getElementById('question-options');
    const input = document.getElementById('question-input') as HTMLInputElement | null;
    const send = document.getElementById('question-send-btn') as HTMLButtonElement | null;
    if (!card || !text || !kind || !opts || !input || !send) return;
    this.openQuestion = q;
    kind.textContent = q.kind === 'crash' ? 'Page crashed' : q.kind === 'approval' ? 'Approval needed' : q.kind === 'stuck' ? 'The agent is stuck' : q.kind === 'handoff' ? 'Your help is needed in the page' : 'The agent is asking';
    text.textContent = sanitizeText(q.text);
    opts.textContent = '';
    for (const o of q.options || []) {
      const b = document.createElement('button');
      b.className = 'badge-btn question-option';
      b.textContent = sanitizeText(o);
      b.addEventListener('click', () => void this.sendAnswer(o));
      opts.appendChild(b);
    }
    input.value = '';
    send.onclick = () => { if (input.value.trim()) void this.sendAnswer(input.value.trim()); };
    input.onkeydown = (e) => { if (e.key === 'Enter' && input.value.trim()) void this.sendAnswer(input.value.trim()); };
    card.classList.remove('hidden');
    this.addTimelineItem(`[Question] ${q.text}`, undefined, 'actions');
  }

  private hideQuestion(): void {
    this.openQuestion = null;
    document.getElementById('question-card')?.classList.add('hidden');
  }

  private async sendAnswer(answer: string): Promise<void> {
    const q = this.openQuestion;
    if (!q) return;
    const res = await (window as any).aegis.answerQuestion(q.missionId, q.id, answer);
    const ok = res?.data?.ok ?? res?.ok;
    if (ok) this.hideQuestion();
    else this.addTimelineItem(`[Error] Answer not accepted: ${res?.data?.error || res?.error || 'unknown'}`);
  }

  private addTimelineItem(text: string, _timestamp?: string, _forcedCategory?: TimelineCategory): void {
    this.timeline?.pushLegacyText(sanitizeText(text));
  }

  private applyTimelineFilter(): void {
    this.timeline?.setCategoryFilter((this.currentFilter || 'all') as TimelineFilter);
  }

  // ==========================================
  // Plan Preview & Composer (#140)
  // ==========================================
  private async promptPlanPreview(goal: string): Promise<void> {
    const aegis = (window as any).aegis;
    if (!aegis?.previewPlan) return;

    this.pendingPlanPrompt = goal;
    this.pendingPreviewPlan = null;
    aegis.setOverlayActive?.(true); // Occlusion protection (Issue #138)

    const model = this.modelSelect?.value || 'gemini-2.0-flash';
    const status = (await aegis.getModelStatus?.(model))?.data;
    if (status && !status.configured) {
      this.pendingPlanPrompt = '';
      this.openSettings({ provider: status.provider, notice: status.message });
      return;
    }
    const res = await aegis.previewPlan(goal, model);
    const plan = res?.data || res;

    if (plan?.ok === false || (!plan?.stages && plan?.error)) {
      this.pendingPlanPrompt = null;
      this.pendingPreviewPlan = null;
      aegis?.setOverlayActive?.(false);
      const errMsg = plan?.error || 'Failed to plan mission.';
      this.showToast(errMsg);
      this.addTimelineItem(`[Plan Error] ${errMsg}`, undefined, 'errors');
      return;
    }

    this.pendingPreviewPlan = {
      goal: plan.goal || goal,
      mode: plan.mode === 'swarm' ? 'swarm' : 'single',
      justification: plan.justification || '',
      stages: Array.isArray(plan.stages)
        ? plan.stages.map((s: any) => ({
            ...s,
            tasks: Array.isArray(s.tasks) ? s.tasks.map((t: any) => ({ ...t })) : []
          }))
        : [],
      estimatedDurationSec: plan.estimatedDurationSec ?? 0,
      estimatedCostUSD: plan.estimatedCostUSD ?? null
    };

    if (plan?.skipPreview) {
      await this.executeConfirmedPlan();
      return;
    }

    this.planGoalText.textContent = sanitizeText(goal);
    this.renderPlanPreviewBody();
    this.planPreviewModal.classList.remove('hidden');
  }

  private renderPlanPreviewBody(): void {
    const plan = this.pendingPreviewPlan;
    if (!plan) return;

    if (this.planModeBadge) {
      const isSwarm = plan.mode === 'swarm';
      this.planModeBadge.textContent = isSwarm ? 'SWARM' : 'SINGLE AGENT';
      this.planModeBadge.classList.toggle('swarm', isSwarm);
      this.planModeBadge.classList.toggle('single', !isSwarm);
    }
    if (this.planJustificationText) {
      this.planJustificationText.textContent = sanitizeText(plan.justification || 'No justification provided.');
    }
    if (this.switchSinglePlanBtn) {
      this.switchSinglePlanBtn.classList.toggle('hidden', plan.mode !== 'swarm');
    }

    this.planStepsContainer.replaceChildren();
    const totalTasks = plan.stages.reduce((acc: number, s: any) => acc + (s.tasks?.length || 0), 0);
    let stepNum = 0;

    for (let sIdx = 0; sIdx < plan.stages.length; sIdx++) {
      const stage = plan.stages[sIdx];
      for (let tIdx = 0; tIdx < (stage.tasks?.length || 0); tIdx++) {
        const task = stage.tasks[tIdx];
        stepNum++;
        const stepEl = document.createElement('div');
        stepEl.className = 'plan-step-item';

        const badge = document.createElement('div');
        badge.className = 'step-num-badge';
        badge.textContent = String(stepNum);
        stepEl.appendChild(badge);

        const content = document.createElement('div');
        content.className = 'step-content';

        const titleRow = document.createElement('div');
        titleRow.className = 'step-title';
        titleRow.textContent = sanitizeText(`[${stage.stageName}] ${task.name} (${task.role} · ${task.effectClass})`);
        content.appendChild(titleRow);

        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'form-input plan-task-input';
        input.value = String(task.instruction || '');
        input.setAttribute('aria-label', `Edit instruction for ${task.name}`);
        input.addEventListener('input', () => {
          task.instruction = input.value;
        });
        content.appendChild(input);

        if (task.url) {
          const desc = document.createElement('div');
          desc.className = 'step-desc';
          desc.textContent = sanitizeText(task.url);
          content.appendChild(desc);
        }

        stepEl.appendChild(content);

        if (totalTasks > 1) {
          const removeBtn = document.createElement('button');
          removeBtn.type = 'button';
          removeBtn.className = 'btn-secondary plan-remove-task-btn';
          removeBtn.textContent = 'Remove';
          removeBtn.addEventListener('click', () => {
            const removedId = task.id;
            stage.tasks.splice(tIdx, 1);
            for (const remStage of plan.stages) {
              for (const remTask of remStage.tasks) {
                if (Array.isArray(remTask.dependencies)) {
                  remTask.dependencies = remTask.dependencies.filter((d: string) => d !== removedId);
                }
              }
            }
            plan.stages = plan.stages.filter((s: any) => s.tasks.length > 0);
            for (const remStage of plan.stages) {
              remStage.parallelism = Math.max(1, Math.min(remStage.parallelism, remStage.tasks.length));
            }
            this.renderPlanPreviewBody();
          });
          stepEl.appendChild(removeBtn);
        }

        this.planStepsContainer.appendChild(stepEl);
      }
    }

    this.planEstDuration.textContent = plan.estimatedDurationSec ? `~${plan.estimatedDurationSec}s` : '—';
    if (plan.estimatedCostUSD === null || plan.estimatedCostUSD === undefined) {
      this.planEstCost.textContent = 'no pricing data';
    } else {
      this.planEstCost.textContent = `~$${Number(plan.estimatedCostUSD).toFixed(4)}`;
    }
  }

  private switchPlanToSingleAgent(): void {
    const plan = this.pendingPreviewPlan;
    if (!plan) return;
    const goal = this.pendingPlanPrompt || plan.goal;
    const allTasks = plan.stages.flatMap((s: any) => s.tasks || []);
    const hasApproval = allTasks.some((t: any) => t.requiresApproval);
    const nonRead = allTasks.find((t: any) => t.effectClass && t.effectClass !== 'read');
    const firstUrl = allTasks.find((t: any) => t.url)?.url;
    plan.mode = 'single';
    plan.justification = 'User switched plan to single-agent execution.';
    plan.stages = [
      {
        stageName: 'execute',
        parallelism: 1,
        tasks: [
          {
            id: 'task_single',
            name: 'Single-Agent Execution',
            role: nonRead ? 'actor' : 'researcher',
            ...(firstUrl ? { url: firstUrl } : {}),
            instruction: goal,
            effectClass: nonRead ? nonRead.effectClass : 'read',
            dependencies: [],
            ...(hasApproval ? { requiresApproval: true } : {})
          }
        ]
      }
    ];
    this.renderPlanPreviewBody();
  }

  private closePlanPreview(): void {
    this.planPreviewModal.classList.add('hidden');
    this.pendingPreviewPlan = null;
    (window as any).aegis?.setOverlayActive?.(false);
  }

  private async executeConfirmedPlan(): Promise<void> {
    const goal = this.pendingPlanPrompt;
    const editedPlan = this.pendingPreviewPlan;
    this.closePlanPreview();
    if (!goal) return;

    const aegis = (window as any).aegis;
    this.swarmDrawer.classList.remove('closed');
    this.drawerToggleBtn.classList.add('active');
    aegis?.toggleDrawer(true, this.drawerWidth);

    const model = this.modelSelect?.value || 'gemini-2.0-flash';
    this.addTimelineItem(`[Mission Plan Confirmed] "${goal}"`, undefined, 'actions');

    const startOptions = editedPlan
      ? {
          approvedMode: editedPlan.mode,
          approvedPlan: {
            missionId: `preview_${Date.now()}`,
            goal,
            justification: editedPlan.justification,
            stages: editedPlan.stages
          }
        }
      : undefined;

    const res = await aegis.startMission(goal, model, startOptions);
    if (!res?.data?.started) {
      const reason = res?.data?.message || res?.error || 'Agent runtime not configured.';
      if (res?.data?.code === MISSION_ACTIVE) {
        this.showToast(reason);
      } else if (res?.data?.code === MODEL_NOT_CONFIGURED) {
        // Typed first-run error (#224): open Settings on the provider with the message, no mission started
        this.openSettings({ provider: res.data.provider, notice: reason });
      } else {
        this.addTimelineItem(`[Notice] ${reason}`, undefined, 'errors');
      }
    }
  }

  // ==========================================
  // Settings & Credentials (#129, #133)
  // ==========================================
  private bindSettingsEvents(): void {
    this.settingsBtn.addEventListener('click', () => this.openSettings());
    document.getElementById('memory-btn')?.addEventListener('click', () => this.openMemoryModal());
    document.getElementById('templates-btn')?.addEventListener('click', () => this.openTemplatesModal());
    document.getElementById('close-templates-btn')?.addEventListener('click', () => this.closeTemplatesModal());
    document.getElementById('instructions-btn')?.addEventListener('click', () => void this.openInstructionsModal());
    document.getElementById('close-instructions-btn')?.addEventListener('click', () => this.closeInstructionsModal());
    document.getElementById('instr-add-btn')?.addEventListener('click', () => void this.addInstructionFromUi());
    document.getElementById('instr-inspect-btn')?.addEventListener('click', () => void this.refreshInstructionInspector());
    document.getElementById('threads-btn')?.addEventListener('click', () => void this.openThreadsModal());
    document.getElementById('close-threads-btn')?.addEventListener('click', () => this.closeThreadsModal());
    document.getElementById('threads-search-input')?.addEventListener('input', () => void this.refreshThreadsModal());
    document.getElementById('threads-status-filter')?.addEventListener('change', () => void this.refreshThreadsModal());
    document.getElementById('threads-create-btn')?.addEventListener('click', () => void this.createThreadFromUi());
    document.getElementById('thread-pin-btn')?.addEventListener('click', () => void this.togglePinThreadFromUi());
    document.getElementById('thread-fork-btn')?.addEventListener('click', () => void this.forkThreadFromUi());
    document.getElementById('thread-compare-btn')?.addEventListener('click', () => void this.compareThreadFromUi());
    document.getElementById('thread-export-md-btn')?.addEventListener('click', () => void this.exportThreadFromUi());
    document.getElementById('thread-delete-btn')?.addEventListener('click', () => void this.deleteThreadFromUi());
    document.getElementById('thread-followup-btn')?.addEventListener('click', () => void this.sendThreadFollowupFromUi(false));
    document.getElementById('thread-widening-approve-btn')?.addEventListener('click', () => void this.sendThreadFollowupFromUi(true));
    document.getElementById('thread-steer-btn')?.addEventListener('click', () => void this.steerThreadFromUi());
    document.getElementById('assistant-btn')?.addEventListener('click', () => void this.openAssistantModal());
    document.getElementById('close-assistant-btn')?.addEventListener('click', () => this.closeAssistantModal());
    document.getElementById('watch-add-btn')?.addEventListener('click', () => void this.addWatchFromUi());
    document.getElementById('watch-pause-all-btn')?.addEventListener('click', () => void this.togglePauseAllAssistant());
    document.getElementById('inbox-mark-all-btn')?.addEventListener('click', () => void this.bulkInboxAction('mark_all_read'));
    document.getElementById('inbox-dismiss-all-btn')?.addEventListener('click', () => void this.bulkInboxAction('dismiss_all'));
    (window as any).aegis?.onInboxUpdate?.((payload: any) => {
      if (payload?.openInbox) void this.openAssistantModal();
      else if (!document.getElementById('assistant-modal')?.classList.contains('hidden')) void this.refreshAssistantModal();
    });
    document.getElementById('tpl-search-input')?.addEventListener('input', () => void this.refreshTemplatesList());
    document.getElementById('tpl-import-btn')?.addEventListener('click', () => void this.importTemplatesFromUi());
    document.getElementById('tpl-export-btn')?.addEventListener('click', () => void this.exportTemplatesFromUi());
    document.getElementById('close-memory-btn')?.addEventListener('click', () => this.closeMemoryModal());
    document.getElementById('memory-add-btn')?.addEventListener('click', () => void this.addMemoryFromUi());
    document.getElementById('memory-search-input')?.addEventListener('input', () => void this.refreshMemoryList());
    document.getElementById('memory-export-btn')?.addEventListener('click', () => void this.exportMemoriesFromUi());
    this.closeSettingsBtn.addEventListener('click', () => this.closeSettings());
    this.cancelSettingsBtn.addEventListener('click', () => this.closeSettings());
    this.saveSettingsBtn.addEventListener('click', () => this.saveSettings());
    this.settingsProvider.addEventListener('change', () => this.updateProviderVisibility());
    document.getElementById('prompt-role-select')?.addEventListener('change', () => this.renderSelectedAgentPrompt());
    document.getElementById('prompt-save-overlay-btn')?.addEventListener('click', () => void this.savePromptOverlayFromUi());
    document.getElementById('prompt-revert-overlay-btn')?.addEventListener('click', () => void this.revertPromptOverlayFromUi());
    document.getElementById('prompt-try-fixtures-btn')?.addEventListener('click', () => void this.tryPromptOverlayFromUi());
    document.getElementById('replay-demo-btn')?.addEventListener('click', () => this.startReplayDemo());
    document.getElementById('settings-replay-demo-btn')?.addEventListener('click', () => {
      this.closeSettings();
      void this.startReplayDemo();
    });

    // Plan Preview buttons
    this.closePlanBtn.addEventListener('click', () => this.closePlanPreview());
    this.cancelPlanBtn.addEventListener('click', () => this.closePlanPreview());
    this.executePlanBtn.addEventListener('click', () => this.executeConfirmedPlan());
    this.switchSinglePlanBtn?.addEventListener('click', () => this.switchPlanToSingleAgent());

    // Credential test probes
    document.getElementById('test-gemini-btn')?.addEventListener('click', () => this.testKey('gemini'));
    document.getElementById('test-anthropic-btn')?.addEventListener('click', () => this.testKey('anthropic'));
    document.getElementById('test-openai-btn')?.addEventListener('click', () => this.testKey('openai'));
    document.getElementById('test-ollama-btn')?.addEventListener('click', () => this.testKey('ollama'));
  }

  private async openMemoryModal(): Promise<void> {
    const modal = document.getElementById('memory-modal');
    if (!modal) return;
    modal.classList.remove('hidden');
    (window as any).aegis?.setOverlayActive?.(true);
    await this.refreshMemoryList();
  }

  private closeMemoryModal(): void {
    const modal = document.getElementById('memory-modal');
    if (!modal) return;
    modal.classList.add('hidden');
    (window as any).aegis?.setOverlayActive?.(false);
  }

  private async openTemplatesModal(): Promise<void> {
    const modal = document.getElementById('templates-modal');
    if (!modal) return;
    modal.classList.remove('hidden');
    (window as any).aegis?.setOverlayActive?.(true);
    await this.refreshTemplatesList();
  }

  private closeTemplatesModal(): void {
    const modal = document.getElementById('templates-modal');
    if (!modal) return;
    modal.classList.add('hidden');
    (window as any).aegis?.setOverlayActive?.(false);
  }

  private async openInstructionsModal(): Promise<void> {
    const modal = document.getElementById('instructions-modal');
    if (!modal) return;
    modal.classList.remove('hidden');
    (window as any).aegis?.setOverlayActive?.(true);
    await this.refreshInstructionsModal();
  }

  private activeThreadId: string | null = null;
  private activeThreadPinned = false;
  private activeThreadParentId: string | null = null;

  private closeInstructionsModal(): void {
    const modal = document.getElementById('instructions-modal');
    if (!modal) return;
    modal.classList.add('hidden');
    (window as any).aegis?.setOverlayActive?.(false);
  }

  private async openThreadsModal(): Promise<void> {
    const modal = document.getElementById('threads-modal');
    if (!modal) return;
    modal.classList.remove('hidden');
    (window as any).aegis?.setOverlayActive?.(true);
    await this.refreshThreadsModal();
  }

  private closeThreadsModal(): void {
    const modal = document.getElementById('threads-modal');
    if (!modal) return;
    modal.classList.add('hidden');
    (window as any).aegis?.setOverlayActive?.(false);
  }

  private async refreshThreadsModal(): Promise<void> {
    const searchEl = document.getElementById('threads-search-input') as HTMLInputElement | null;
    const statusEl = document.getElementById('threads-status-filter') as HTMLSelectElement | null;
    const listEl = document.getElementById('threads-list');
    const q = searchEl?.value.trim() || undefined;
    const st = statusEl?.value || 'all';

    const res = await (window as any).aegis?.listThreads?.(q, st);
    const threads: any[] = Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []);
    if (listEl) {
      listEl.innerHTML = '';
      if (threads.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty-state-text';
        empty.textContent = 'No threads yet. Create one above.';
        listEl.appendChild(empty);
      } else {
        for (const t of threads) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = `history-mission${t.id === this.activeThreadId ? ' selected' : ''}`;
          btn.innerHTML = `<span class="history-mission-prompt"></span><span class="history-mission-meta"></span>`;
          (btn.querySelector('.history-mission-prompt') as HTMLElement).textContent = `${t.pinned ? '📌 ' : ''}${t.title}`;
          (btn.querySelector('.history-mission-meta') as HTMLElement).textContent = `${t.status} · ${t.messages?.length ?? 0} msgs`;
          btn.addEventListener('click', () => void this.selectThreadInUi(t.id));
          listEl.appendChild(btn);
        }
      }
    }

    if (!this.activeThreadId && threads.length > 0) {
      await this.selectThreadInUi(threads[0].id);
    } else if (this.activeThreadId) {
      await this.selectThreadInUi(this.activeThreadId);
    }

    const qRes = await (window as any).aegis?.getMissionQueue?.();
    const queueItems: any[] = Array.isArray(qRes?.data) ? qRes.data : (Array.isArray(qRes) ? qRes : []);
    const qEl = document.getElementById('thread-queue-status');
    if (qEl) {
      qEl.textContent = `Queue: ${queueItems.length} active/queued`;
    }
  }

  private async selectThreadInUi(threadId: string): Promise<void> {
    this.activeThreadId = threadId;
    const res = await (window as any).aegis?.getThread?.(threadId);
    const thread = res?.data || res;
    if (!thread) return;

    this.activeThreadPinned = Boolean(thread.pinned);
    this.activeThreadParentId = thread.parentThreadId || null;

    const titleEl = document.getElementById('thread-active-title');
    if (titleEl) titleEl.textContent = `${thread.title} (${thread.status})`;
    const pinBtn = document.getElementById('thread-pin-btn');
    if (pinBtn) pinBtn.textContent = thread.pinned ? 'Unpin' : 'Pin';

    const msgList = document.getElementById('thread-messages-list');
    if (msgList) {
      msgList.innerHTML = '';
      for (const m of (thread.messages || [])) {
        const row = document.createElement('div');
        row.className = 'memory-row';
        const head = document.createElement('div');
        head.className = 'memory-row-head';
        head.textContent = `[#${m.seq}] ${String(m.kind).toUpperCase()} (${m.role})`;
        const body = document.createElement('div');
        body.className = 'memory-row-body';
        body.textContent = m.content;
        const actions = document.createElement('div');
        actions.className = 'memory-row-actions';
        const forkHereBtn = document.createElement('button');
        forkHereBtn.type = 'button';
        forkHereBtn.className = 'btn-secondary';
        forkHereBtn.textContent = 'Fork here';
        forkHereBtn.addEventListener('click', () => void this.forkThreadFromUi(m.seq));
        actions.appendChild(forkHereBtn);
        row.append(head, body, actions);
        msgList.appendChild(row);
      }
    }

    const reuseChk = document.getElementById('thread-reuse-evidence') as HTMLInputElement | null;
    const carryRes = await (window as any).aegis?.getThreadCarryOver?.(threadId, reuseChk ? reuseChk.checked : true);
    const carry = carryRes?.data || carryRes;
    const carryInput = document.getElementById('thread-carryover-input') as HTMLTextAreaElement | null;
    if (carryInput && carry) {
      carryInput.value = carry.editableText || '';
    }
  }

  private async createThreadFromUi(): Promise<void> {
    const input = document.getElementById('threads-new-title') as HTMLInputElement | null;
    const title = input?.value.trim() || `Research Thread ${new Date().toLocaleTimeString()}`;
    const res = await (window as any).aegis?.createThread?.(title);
    const created = res?.data || res;
    if (input) input.value = '';
    if (created?.id) this.activeThreadId = created.id;
    await this.refreshThreadsModal();
  }

  private async togglePinThreadFromUi(): Promise<void> {
    if (!this.activeThreadId) return;
    await (window as any).aegis?.pinThread?.(this.activeThreadId, !this.activeThreadPinned);
    await this.refreshThreadsModal();
  }

  private async forkThreadFromUi(upToSeq?: number): Promise<void> {
    if (!this.activeThreadId) return;
    const res = await (window as any).aegis?.forkThread?.(this.activeThreadId, undefined, upToSeq);
    const forked = res?.data || res;
    if (forked?.id) this.activeThreadId = forked.id;
    await this.refreshThreadsModal();
  }

  private async compareThreadFromUi(): Promise<void> {
    if (!this.activeThreadId) return;
    const otherId = this.activeThreadParentId;
    const box = document.getElementById('thread-compare-box');
    if (!otherId || !box) {
      if (box) {
        box.textContent = 'Select a forked branch to compare against its parent branch.';
        box.classList.remove('hidden');
      }
      return;
    }
    const res = await (window as any).aegis?.compareThreads?.(otherId, this.activeThreadId);
    const cmp = res?.data || res;
    if (!cmp) return;
    box.textContent =
      `Branch A (${cmp.threadA.title}): ${cmp.threadA.status}, ${cmp.threadA.evidenceCount} evidence\n` +
      `Result A: ${cmp.threadA.latestSummary}\n\n` +
      `Branch B (${cmp.threadB.title}): ${cmp.threadB.status}, ${cmp.threadB.evidenceCount} evidence\n` +
      `Result B: ${cmp.threadB.latestSummary}\n\nDiverged after seq #${cmp.divergedAtSeq}`;
    box.classList.remove('hidden');
  }

  private async exportThreadFromUi(): Promise<void> {
    if (!this.activeThreadId) return;
    const res = await (window as any).aegis?.exportThread?.(this.activeThreadId, 'markdown');
    const md = typeof res?.data === 'string' ? res.data : (typeof res === 'string' ? res : '');
    const blob = new Blob([md], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${this.activeThreadId}.md`;
    a.click();
    URL.revokeObjectURL(url);
  }

  private async deleteThreadFromUi(): Promise<void> {
    if (!this.activeThreadId) return;
    await (window as any).aegis?.deleteThread?.(this.activeThreadId);
    this.activeThreadId = null;
    await this.refreshThreadsModal();
  }

  private async sendThreadFollowupFromUi(confirmedWidening: boolean): Promise<void> {
    if (!this.activeThreadId) return;
    const promptEl = document.getElementById('thread-followup-input') as HTMLInputElement | null;
    const carryEl = document.getElementById('thread-carryover-input') as HTMLTextAreaElement | null;
    const reuseChk = document.getElementById('thread-reuse-evidence') as HTMLInputElement | null;
    const domainsEl = document.getElementById('thread-scope-domains') as HTMLInputElement | null;
    const budgetEl = document.getElementById('thread-scope-budget') as HTMLInputElement | null;
    const widenBanner = document.getElementById('thread-widening-banner');
    const widenText = document.getElementById('thread-widening-text');

    const prompt = promptEl?.value.trim() || '';
    if (!prompt) return;

    const allowedDomains = (domainsEl?.value || '').split(',').map((s) => s.trim()).filter(Boolean);
    const budgetVal = budgetEl?.value.trim() ? Number(budgetEl.value) : undefined;

    const res = await (window as any).aegis?.sendThreadFollowup?.({
      threadId: this.activeThreadId,
      prompt,
      carryOverText: carryEl?.value || undefined,
      reuseEvidence: reuseChk ? reuseChk.checked : true,
      allowedDomains: allowedDomains.length > 0 ? allowedDomains : undefined,
      budgetUSD: Number.isFinite(budgetVal as number) ? budgetVal : undefined,
      model: this.modelSelect?.value,
      confirmedWidening,
    });
    const data = res?.data || res;
    if (data?.requiresFreshApproval) {
      if (widenText) widenText.textContent = `Scope widened (fresh approval required): ${(data.reasons || []).join(' ')}`;
      widenBanner?.classList.remove('hidden');
      return;
    }
    widenBanner?.classList.add('hidden');
    if (promptEl) promptEl.value = '';
    await this.refreshThreadsModal();
  }

  private assistantPausedAll = false;

  private async openAssistantModal(): Promise<void> {
    const modal = document.getElementById('assistant-modal');
    if (!modal) return;
    modal.classList.remove('hidden');
    (window as any).aegis?.setOverlayActive?.(true);
    await this.refreshAssistantModal();
  }

  private closeAssistantModal(): void {
    const modal = document.getElementById('assistant-modal');
    if (!modal) return;
    modal.classList.add('hidden');
    (window as any).aegis?.setOverlayActive?.(false);
  }

  private async refreshAssistantModal(): Promise<void> {
    const aegis = (window as any).aegis;
    const digestRes = await aegis?.getAwayDigest?.();
    const digest = digestRes?.data || digestRes;
    const digestBox = document.getElementById('assistant-digest-box');
    if (digestBox && digest) {
      // Plain text rendering (never innerHTML) so untrusted page strings cannot execute HTML/XSS
      digestBox.textContent = (digest.summaryLines || []).join('\n');
    }

    const wRes = await aegis?.listWatches?.();
    const wData = wRes?.data || wRes;
    const watches: any[] = wData?.watches || [];
    this.assistantPausedAll = Boolean(wData?.pausedAll);
    const pauseAllBtn = document.getElementById('watch-pause-all-btn');
    if (pauseAllBtn) pauseAllBtn.textContent = this.assistantPausedAll ? 'Resume All Watches' : 'Pause All Watches';

    const watchesEl = document.getElementById('watches-list');
    if (watchesEl) {
      watchesEl.innerHTML = '';
      if (watches.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty-state-text';
        empty.textContent = 'No standing watches configured.';
        watchesEl.appendChild(empty);
      } else {
        for (const w of watches) {
          const row = document.createElement('div');
          row.className = 'memory-row';
          const head = document.createElement('div');
          head.className = 'memory-row-head';
          head.textContent = `${w.name} (${w.enabled ? 'active' : 'paused'}) · $${(w.usageToday?.costUSD ?? 0).toFixed(3)}/$${(w.budget?.dailyCostCapUSD ?? 0.5).toFixed(2)}`;
          const body = document.createElement('div');
          body.className = 'memory-row-body';
          body.textContent = w.autoDisabledReason ? `${w.goal} — ${w.autoDisabledReason}` : w.goal;
          const actions = document.createElement('div');
          actions.className = 'memory-row-actions';
          const runBtn = document.createElement('button');
          runBtn.type = 'button';
          runBtn.className = 'btn-primary';
          runBtn.textContent = 'Run Now';
          runBtn.addEventListener('click', async () => {
            await aegis?.runWatchNow?.(w.id);
            await this.refreshAssistantModal();
          });
          const toggleBtn = document.createElement('button');
          toggleBtn.type = 'button';
          toggleBtn.className = 'btn-secondary';
          toggleBtn.textContent = w.enabled ? 'Pause' : 'Enable';
          toggleBtn.addEventListener('click', async () => {
            await aegis?.toggleWatch?.(w.id, !w.enabled);
            await this.refreshAssistantModal();
          });
          const delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.className = 'btn-secondary';
          delBtn.textContent = 'Delete';
          delBtn.addEventListener('click', async () => {
            await aegis?.deleteWatch?.(w.id);
            await this.refreshAssistantModal();
          });
          actions.append(runBtn, toggleBtn, delBtn);
          row.append(head, body, actions);
          watchesEl.appendChild(row);
        }
      }
    }

    const iRes = await aegis?.listInbox?.('all');
    const items: any[] = Array.isArray(iRes?.data) ? iRes.data : (Array.isArray(iRes) ? iRes : []);
    const inboxEl = document.getElementById('inbox-items-list');
    if (inboxEl) {
      inboxEl.innerHTML = '';
      if (items.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty-state-text';
        empty.textContent = 'Inbox is empty.';
        inboxEl.appendChild(empty);
      } else {
        for (const item of items) {
          const row = document.createElement('div');
          row.className = 'memory-row';
          const head = document.createElement('div');
          head.className = 'memory-row-head';
          head.textContent = `[${item.status.toUpperCase()}] ${item.title}`;
          const body = document.createElement('div');
          body.className = 'memory-row-body';
          body.textContent = item.summary;
          const actions = document.createElement('div');
          actions.className = 'memory-row-actions';
          const readBtn = document.createElement('button');
          readBtn.type = 'button';
          readBtn.className = 'btn-secondary';
          readBtn.textContent = 'Mark Read';
          readBtn.addEventListener('click', async () => {
            await aegis?.inboxAction?.('read', item.id);
            await this.refreshAssistantModal();
          });
          const snoozeBtn = document.createElement('button');
          snoozeBtn.type = 'button';
          snoozeBtn.className = 'btn-secondary';
          snoozeBtn.textContent = 'Snooze 30m';
          snoozeBtn.addEventListener('click', async () => {
            await aegis?.inboxAction?.('snoozed', item.id, 30);
            await this.refreshAssistantModal();
          });
          actions.append(readBtn, snoozeBtn);
          row.append(head, body, actions);
          inboxEl.appendChild(row);
        }
      }
    }
  }

  private async addWatchFromUi(): Promise<void> {
    const nameEl = document.getElementById('watch-name-input') as HTMLInputElement | null;
    const goalEl = document.getElementById('watch-goal-input') as HTMLInputElement | null;
    const domEl = document.getElementById('watch-domains-input') as HTMLInputElement | null;
    const intEl = document.getElementById('watch-interval-input') as HTMLInputElement | null;
    const capEl = document.getElementById('watch-cap-input') as HTMLInputElement | null;
    const missEl = document.getElementById('watch-missed-policy') as HTMLSelectElement | null;

    const name = nameEl?.value.trim() || '';
    const goal = goalEl?.value.trim() || '';
    if (!name || !goal) return;

    await (window as any).aegis?.registerWatch?.({
      name,
      goal,
      allowedDomains: (domEl?.value || '').split(',').map((s) => s.trim()).filter(Boolean),
      intervalMinutes: Number(intEl?.value || 60),
      dailyCostCapUSD: Number(capEl?.value || 0.5),
      missedRunPolicy: missEl?.value || 'run_once_on_wake',
      notificationRule: 'always',
    });
    if (nameEl) nameEl.value = '';
    if (goalEl) goalEl.value = '';
    await this.refreshAssistantModal();
  }

  private async togglePauseAllAssistant(): Promise<void> {
    const aegis = (window as any).aegis;
    if (this.assistantPausedAll) await aegis?.resumeAllAssistant?.();
    else await aegis?.pauseAllAssistant?.();
    await this.refreshAssistantModal();
  }

  private async bulkInboxAction(action: string): Promise<void> {
    await (window as any).aegis?.inboxAction?.(action);
    await this.refreshAssistantModal();
  }

  private async steerThreadFromUi(): Promise<void> {
    const classEl = document.getElementById('thread-steer-class') as HTMLSelectElement | null;
    const inputEl = document.getElementById('thread-steer-input') as HTMLInputElement | null;
    const ackEl = document.getElementById('thread-steer-ack');
    const msg = inputEl?.value.trim() || '';
    if (!msg) return;
    const res = await (window as any).aegis?.steerThreadMission?.(msg, classEl?.value || 'info');
    const data = res?.data || res;
    if (ackEl) {
      ackEl.textContent = data?.requiresApproval
        ? `queued (widen requires approval) - applies after step ${data.queuedForAfterStep ?? 1}`
        : `queued - applies after step ${data?.queuedForAfterStep ?? 1}`;
    }
    if (inputEl) inputEl.value = '';
  }

  private async refreshInstructionsModal(): Promise<void> {
    const res = await (window as any).aegis?.listInstructions?.();
    const rules: any[] = Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []);
    const pendingBox = document.getElementById('instr-pending-box');
    const pendingList = document.getElementById('instr-pending-list');
    const rulesList = document.getElementById('instr-rules-list');

    const pending = rules.filter((r) => r.status === 'pending');
    const active = rules.filter((r) => r.status !== 'pending');

    if (pendingBox && pendingList) {
      pendingList.innerHTML = '';
      if (pending.length === 0) {
        pendingBox.classList.add('hidden');
      } else {
        pendingBox.classList.remove('hidden');
        for (const r of pending) {
          const row = document.createElement('div');
          row.className = 'memory-row';
          row.innerHTML = `<div class="memory-row-head"><span class="badge">[${r.author}] ${r.scope}${r.targetDomain ? `:${r.targetDomain}` : ''}</span></div><div class="memory-row-body"></div>`;
          (row.querySelector('.memory-row-body') as HTMLElement).textContent = r.ruleText;
          const actions = document.createElement('div');
          actions.className = 'memory-row-actions';
          const approveBtn = document.createElement('button');
          approveBtn.type = 'button';
          approveBtn.className = 'btn-primary';
          approveBtn.textContent = 'Approve';
          approveBtn.addEventListener('click', async () => {
            await (window as any).aegis?.approveInstruction?.(r.id);
            await this.refreshInstructionsModal();
          });
          const rejectBtn = document.createElement('button');
          rejectBtn.type = 'button';
          rejectBtn.className = 'btn-secondary';
          rejectBtn.textContent = 'Reject';
          rejectBtn.addEventListener('click', async () => {
            await (window as any).aegis?.removeInstruction?.(r.id);
            await this.refreshInstructionsModal();
          });
          actions.append(approveBtn, rejectBtn);
          row.appendChild(actions);
          pendingList.appendChild(row);
        }
      }
    }

    if (rulesList) {
      rulesList.innerHTML = '';
      if (active.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty-state-text';
        empty.textContent = 'No user rules configured. Only the locked safety layer is active.';
        rulesList.appendChild(empty);
      } else {
        for (const r of active) {
          const row = document.createElement('div');
          row.className = 'memory-row';
          const head = document.createElement('div');
          head.className = 'memory-row-head';
          head.textContent = `[${r.scope}] ${r.targetDomain || ''}${r.pathGlob ? r.pathGlob : ''} (p=${r.priority})`;
          const body = document.createElement('div');
          body.className = 'memory-row-body';
          body.textContent = r.ruleText;
          const actions = document.createElement('div');
          actions.className = 'memory-row-actions';
          const toggleBtn = document.createElement('button');
          toggleBtn.type = 'button';
          toggleBtn.className = 'btn-secondary';
          toggleBtn.textContent = r.enabled ? 'Disable' : 'Enable';
          toggleBtn.addEventListener('click', async () => {
            await (window as any).aegis?.toggleInstruction?.(r.id, !r.enabled);
            await this.refreshInstructionsModal();
          });
          const delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.className = 'btn-secondary';
          delBtn.textContent = 'Delete';
          delBtn.addEventListener('click', async () => {
            await (window as any).aegis?.removeInstruction?.(r.id);
            await this.refreshInstructionsModal();
          });
          actions.append(toggleBtn, delBtn);
          row.append(head, body, actions);
          rulesList.appendChild(row);
        }
      }
    }

    await this.refreshInstructionInspector();
  }

  private async addInstructionFromUi(): Promise<void> {
    const scopeEl = document.getElementById('instr-scope-select') as HTMLSelectElement | null;
    const domainEl = document.getElementById('instr-domain-input') as HTMLInputElement | null;
    const globEl = document.getElementById('instr-glob-input') as HTMLInputElement | null;
    const prioEl = document.getElementById('instr-priority-input') as HTMLInputElement | null;
    const textEl = document.getElementById('instr-text-input') as HTMLInputElement | null;
    const errEl = document.getElementById('instr-error');
    const ruleText = textEl?.value.trim() || '';
    if (!ruleText) return;

    const res = await (window as any).aegis?.addInstruction?.({
      scope: (scopeEl?.value as any) || 'global',
      targetDomain: domainEl?.value.trim() || undefined,
      pathGlob: globEl?.value.trim() || undefined,
      priority: Number(prioEl?.value || 10),
      ruleText,
      enabled: true,
    });
    const data = res?.data || res;
    if (errEl) {
      if (!data?.ok) {
        errEl.textContent = data?.error || 'Rule rejected.';
        errEl.classList.remove('hidden');
      } else {
        errEl.classList.add('hidden');
        if (textEl) textEl.value = '';
      }
    }
    await this.refreshInstructionsModal();
  }

  private async refreshInstructionInspector(): Promise<void> {
    const urlInput = document.getElementById('instr-inspect-url') as HTMLInputElement | null;
    const stackEl = document.getElementById('instr-inspector-stack');
    const droppedEl = document.getElementById('instr-inspector-dropped');
    const budgetLabel = document.getElementById('instr-budget-label');
    const budgetFill = document.getElementById('instr-budget-fill') as HTMLElement | null;
    const disableChk = document.getElementById('ws-disable-instructions') as HTMLInputElement | null;

    const res = await (window as any).aegis?.compileInstructionsPreview?.(
      urlInput?.value.trim() || undefined,
      undefined,
      Boolean(disableChk?.checked),
    );
    const compiled = res?.data || res;
    if (!compiled) return;

    const usedChars = (compiled.text || '').length;
    const maxChars = compiled.budgetChars || 4000;
    const pct = Math.min(100, Math.round((usedChars / maxChars) * 100));
    if (budgetLabel) {
      budgetLabel.textContent = `Budget: ${usedChars} / ${maxChars} chars (~${compiled.tokenEstimate ?? 0} tokens)`;
    }
    if (budgetFill) {
      budgetFill.style.width = `${pct}%`;
    }
    if (stackEl) {
      stackEl.textContent = compiled.text || '';
    }
    if (droppedEl) {
      const drops: any[] = compiled.dropped || [];
      droppedEl.textContent = drops.length > 0
        ? `Dropped: ${drops.map((d) => `${d.ruleId} (${d.reason})`).join(', ')}`
        : 'Dropped: none';
    }
  }

  private async importTemplatesFromUi(): Promise<void> {
    const input = document.getElementById('tpl-import-input') as HTMLInputElement | null;
    const warnEl = document.getElementById('tpl-import-warnings');
    const json = input?.value.trim() || '';
    if (!json) return;
    const res = await (window as any).aegis?.importTemplates?.(json);
    const data = res?.data || res;
    if (warnEl) {
      const msgs = [...(data?.warnings || []), ...(data?.errors || [])];
      if (msgs.length > 0) {
        warnEl.textContent = msgs.join(' | ');
        warnEl.classList.remove('hidden');
      } else {
        warnEl.classList.add('hidden');
      }
    }
    if (input) input.value = '';
    await this.refreshTemplatesList();
  }

  private async exportTemplatesFromUi(): Promise<void> {
    const res = await (window as any).aegis?.exportTemplates?.();
    const json = typeof res?.data === 'string' ? res.data : (typeof res === 'string' ? res : '[]');
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'aegis-templates.json';
    a.click();
    URL.revokeObjectURL(url);
  }

  private async refreshTemplatesList(): Promise<void> {
    const listEl = document.getElementById('tpl-list');
    if (!listEl) return;
    const q = ((document.getElementById('tpl-search-input') as HTMLInputElement | null)?.value || '').toLowerCase().trim();
    const res = await (window as any).aegis?.listTemplates?.();
    const all = Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []);
    const filtered = q ? all.filter((t: any) => `${t.title} ${t.description} ${t.category}`.toLowerCase().includes(q)) : all;
    listEl.replaceChildren();
    for (const t of filtered) {
      const row = document.createElement('div');
      row.className = 'memory-row';
      row.dataset.templateId = String(t.id);
      const meta = document.createElement('div');
      meta.className = 'memory-row-meta';
      const title = document.createElement('strong');
      title.textContent = `${t.title} (${t.folder || t.category})`;
      const useBtn = document.createElement('button');
      useBtn.type = 'button';
      useBtn.className = 'badge-btn';
      useBtn.textContent = 'Use';
      useBtn.addEventListener('click', () => this.openTemplateRunner(t));
      meta.append(title, useBtn);
      const desc = document.createElement('div');
      desc.className = 'memory-row-content';
      desc.textContent = String(t.description || '');
      row.append(meta, desc);
      listEl.appendChild(row);
    }
  }

  private openTemplateRunner(t: any): void {
    const runner = document.getElementById('tpl-runner');
    const titleEl = document.getElementById('tpl-runner-title');
    const formEl = document.getElementById('tpl-params-form');
    const previewEl = document.getElementById('tpl-preview');
    const runBtn = document.getElementById('tpl-run-btn') as HTMLButtonElement | null;
    if (!runner || !titleEl || !formEl || !previewEl || !runBtn) return;

    runner.classList.remove('hidden');
    titleEl.textContent = String(t.title || '');
    formEl.replaceChildren();
    const values: Record<string, string> = {};
    const vars: string[] = Array.isArray(t.variables) ? t.variables : [];
    const updatePreview = () => {
      previewEl.textContent = String(t.templateText || '').replace(/\{\{([a-zA-Z0-9_-]+)\}\}/g, (_m, k) =>
        values[k] ? String(values[k]).replace(/\{\{/g, '\\{\\{').replace(/\}\}/g, '\\}\\}') : `{{${k}}}`
      );
    };
    for (const v of vars) {
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.className = 'input-dark';
      inp.dataset.varName = v;
      inp.placeholder = v;
      inp.addEventListener('input', () => {
        values[v] = inp.value;
        updatePreview();
      });
      formEl.appendChild(inp);
    }
    updatePreview();
    runBtn.onclick = async () => {
      const compiled = previewEl.textContent || '';
      this.closeTemplatesModal();
      await this.promptPlanPreview(compiled);
    };
  }

  private async addMemoryFromUi(): Promise<void> {
    const input = document.getElementById('memory-add-input') as HTMLInputElement | null;
    const text = input?.value.trim() || '';
    if (!text) return;
    const aegis = (window as any).aegis;
    await aegis?.addMemory?.(text, 'fact', 'user');
    if (input) input.value = '';
    await this.refreshMemoryList();
  }

  private async exportMemoriesFromUi(): Promise<void> {
    const aegis = (window as any).aegis;
    const res = await aegis?.exportMemories?.();
    const json = typeof res?.data === 'string' ? res.data : (typeof res === 'string' ? res : '[]');
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'aegis-memories.json';
    a.click();
    URL.revokeObjectURL(url);
  }

  private async refreshMemoryList(): Promise<void> {
    const listEl = document.getElementById('memory-list');
    if (!listEl) return;
    const query = (document.getElementById('memory-search-input') as HTMLInputElement | null)?.value.trim() || '';
    const aegis = (window as any).aegis;
    let items: any[] = [];
    if (query) {
      const res = await aegis?.searchMemories?.(query, 20);
      const hits = Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []);
      items = hits.map((h: any) => h.memory || h);
    } else {
      const res = await aegis?.listMemories?.(100);
      items = Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []);
    }
    listEl.replaceChildren();
    if (items.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state-text';
      empty.textContent = query ? 'No matching memories.' : 'No memories stored yet.';
      listEl.appendChild(empty);
      return;
    }
    for (const m of items) {
      const row = document.createElement('div');
      row.className = 'memory-row';
      row.dataset.memoryId = String(m.id || '');
      const meta = document.createElement('div');
      meta.className = 'memory-row-meta';
      const badge = document.createElement('span');
      const src = String(m.source || 'user');
      badge.className = `memory-source-badge src-${src}${m.tainted ? ' tainted' : ''}`;
      badge.textContent = m.tainted ? `${src} (tainted)` : src;
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'badge-btn danger';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', async () => {
        await aegis?.deleteMemory?.(m.id);
        await this.refreshMemoryList();
      });
      meta.append(badge, delBtn);

      const content = document.createElement('div');
      content.className = 'memory-row-content';
      content.textContent = String(m.content || '');
      row.append(meta, content);
      listEl.appendChild(row);
    }
  }

  private unverifiedKeyArmed = '';

  /** Rough per-step cost from the main-process pricing table; states its assumptions, never guesses a missing price. */
  private estimateText(data: any): string {
    const e = data?.estimate;
    if (!e) return '';
    const basis = `assumes ~${e.promptTokens} prompt + ${e.completionTokens} completion tokens per step`;
    if (e.costUSD === null) return ` | no pricing data for ${data.model}`;
    return ` | ~${e.costUSD.toFixed(4)} per step on ${data.model} (${basis})`;
  }

  private showEstimate(data: any): void {
    this.settingsStatusMsg.textContent = `✓ ${data.message}${this.estimateText(data)}`;
    this.settingsStatusMsg.style.color = 'var(--success)';
  }

  /** The model picker decides the model per mission, so keep it on a model of the provider just saved. */
  private syncModelPickerToProvider(provider: string): void {
    const wanted: Record<string, string> = { gemini: 'gemini-2.0-flash', anthropic: 'claude-3-7-sonnet-latest', openai: 'gpt-4o', ollama: 'deepseek-r1:8b' };
    if (this.modelSelect && wanted[provider]) this.modelSelect.value = wanted[provider];
  }

  private async testKey(provider: string): Promise<void> {
    const aegis = (window as any).aegis;
    if (!aegis?.testCredentials) return;

    let key = '';
    let baseUrl: string | undefined = undefined;

    if (provider === 'gemini') key = this.settingsGeminiKey.value;
    else if (provider === 'anthropic') key = this.settingsAnthropicKey.value;
    else if (provider === 'openai') key = this.settingsOpenaiKey.value;
    else if (provider === 'ollama') {
      key = 'ollama';
      baseUrl = this.settingsOllamaUrl.value;
    }

    this.settingsStatusMsg.textContent = `Testing connection to ${provider}...`;
    this.settingsStatusMsg.style.color = 'var(--text-muted)';
    this.settingsStatusMsg.style.display = 'block';

    const res = await aegis.testCredentials(provider, key, baseUrl);
    const data = res?.data || res;

    if (data?.valid) {
      this.settingsStatusMsg.textContent = `✓ ${data.message}${this.estimateText(data)}`;
      this.settingsStatusMsg.style.color = 'var(--success)';
    } else {
      this.settingsStatusMsg.textContent = `✗ ${data?.message || 'Verification failed'}`;
      this.settingsStatusMsg.style.color = 'var(--danger)';
    }
  }

  private async startReplayDemo(): Promise<void> {
    const aegis = (window as any).aegis;
    const welcome = document.querySelector('.welcome-screen') as HTMLElement;
    if (welcome) welcome.style.display = 'none';
    this.swarmDrawer.classList.remove('closed');
    this.drawerToggleBtn.classList.add('active');
    aegis?.toggleDrawer(true, this.drawerWidth);
    const res = await aegis?.startDemo?.();
    if (!res?.data?.started) {
      this.addTimelineItem(`[Notice] ${res?.data?.message || res?.error || 'Replay demo could not start.'}`, undefined, 'errors');
    }
  }

  private agentPromptsCache: any[] = [];

  private async refreshAgentPromptsInSettings(): Promise<void> {
    const res = await (window as any).aegis?.listRolePrompts?.();
    const list: any[] = Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []);
    this.agentPromptsCache = list;
    const sel = document.getElementById('prompt-role-select') as HTMLSelectElement | null;
    if (sel) {
      const prev = sel.value;
      sel.innerHTML = '';
      for (const item of list) {
        const opt = document.createElement('option');
        opt.value = item.role;
        opt.textContent = `${item.role} (v${item.version})`;
        sel.appendChild(opt);
      }
      if (prev && list.some((i) => i.role === prev)) sel.value = prev;
    }
    this.renderSelectedAgentPrompt();
  }

  private renderSelectedAgentPrompt(): void {
    const sel = document.getElementById('prompt-role-select') as HTMLSelectElement | null;
    const role = sel?.value || 'actor';
    const item = this.agentPromptsCache.find((p) => p.role === role);
    if (!item) return;

    const verEl = document.getElementById('prompt-version-badge');
    if (verEl) verEl.textContent = `v${item.version} · ~${item.estimatedTokens} tokens`;
    const cacheEl = document.getElementById('prompt-cache-boundary');
    if (cacheEl) cacheEl.textContent = item.cachePrefixBoundary || '';
    const overlayEl = document.getElementById('prompt-overlay-input') as HTMLTextAreaElement | null;
    if (overlayEl) overlayEl.value = item.overlay || '';

    const listEl = document.getElementById('prompt-sections-list');
    if (listEl) {
      listEl.innerHTML = '';
      for (const s of (item.sections || [])) {
        const row = document.createElement('div');
        row.className = 'memory-row';
        const head = document.createElement('div');
        head.className = 'memory-row-head';
        head.textContent = `${s.isLocked ? '[LOCKED]' : '[EDITABLE]'} ${s.title} (~${s.tokenCount} tok)`;
        const body = document.createElement('div');
        body.className = 'memory-row-body';
        body.textContent = s.content;
        row.append(head, body);
        listEl.appendChild(row);
      }
    }
  }

  private async savePromptOverlayFromUi(): Promise<void> {
    const sel = document.getElementById('prompt-role-select') as HTMLSelectElement | null;
    const overlayEl = document.getElementById('prompt-overlay-input') as HTMLTextAreaElement | null;
    const statusEl = document.getElementById('prompt-overlay-status');
    const role = sel?.value || 'actor';
    const res = await (window as any).aegis?.setPromptOverlay?.(role, overlayEl?.value || '');
    const data = res?.data || res;
    if (statusEl) {
      statusEl.textContent = data?.ok ? `Saved overlay for ${role}.` : (data?.error || 'Overlay rejected.');
    }
    await this.refreshAgentPromptsInSettings();
  }

  private async revertPromptOverlayFromUi(): Promise<void> {
    const sel = document.getElementById('prompt-role-select') as HTMLSelectElement | null;
    const statusEl = document.getElementById('prompt-overlay-status');
    const role = sel?.value || 'actor';
    await (window as any).aegis?.revertPromptOverlay?.(role);
    if (statusEl) statusEl.textContent = `Reverted overlay for ${role}.`;
    await this.refreshAgentPromptsInSettings();
  }

  private async tryPromptOverlayFromUi(): Promise<void> {
    const sel = document.getElementById('prompt-role-select') as HTMLSelectElement | null;
    const overlayEl = document.getElementById('prompt-overlay-input') as HTMLTextAreaElement | null;
    const statusEl = document.getElementById('prompt-overlay-status');
    const role = sel?.value || 'actor';
    const res = await (window as any).aegis?.tryPromptOverlayOnFixtures?.(role, overlayEl?.value || '');
    const d = res?.data || res;
    if (statusEl && d) {
      statusEl.textContent = d.ok
        ? `Fixtures: passRate ${Math.round(d.passRateBefore * 100)}% -> ${Math.round(d.passRateAfter * 100)}%, +${d.tokenDelta} tokens (~+$${d.costDeltaUSD})${d.warnings?.length ? ` | ${d.warnings.join('; ')}` : ''}`
        : `Rejected: ${d.error}`;
    }
  }

  private async openSettings(opts?: { provider?: string; notice?: string }): Promise<void> {
    const aegis = (window as any).aegis;
    if (!aegis?.getSettings) return;

    aegis.setOverlayActive?.(true); // Occlusion protection (Issue #138)

    try {
      const res = await aegis.getSettings();
      const settings = res.data || res;

      if (settings) {
        this.settingsProvider.value = settings.modelProvider || 'gemini';
        this.settingsGeminiKey.value = settings.apiKeys?.gemini || '';
        this.settingsAnthropicKey.value = settings.apiKeys?.anthropic || '';
        this.settingsOpenaiKey.value = settings.apiKeys?.openai || '';
        this.settingsOllamaUrl.value = settings.ollamaBaseUrl || 'http://localhost:11434';
        if (this.settingsSkipLowRiskPreview) {
          this.settingsSkipLowRiskPreview.checked = Boolean(settings.skipLowRiskPlanPreview);
        }
        if (this.settingsMotionMode && settings.motionMode) {
          this.settingsMotionMode.value = settings.motionMode;
        }
      }
      await this.refreshAgentPromptsInSettings();
    } catch (err) {
      console.error('Failed to load settings', err);
    }

    // The provider the failed mission needed wins over the saved one, and the message must survive the load above
    if (opts?.provider) this.settingsProvider.value = opts.provider === 'ollama' ? 'ollama' : opts.provider;
    this.updateProviderVisibility();
    this.settingsNotice.textContent = opts?.notice || '';
    this.settingsNotice.classList.toggle('hidden', !opts?.notice);
    this.settingsStatusMsg.style.display = 'none';
    this.settingsModal.classList.remove('hidden');
  }

  private closeSettings(): void {
    this.settingsModal.classList.add('hidden');
    (window as any).aegis?.setOverlayActive?.(false);
  }

  private updateProviderVisibility(): void {
    const provider = this.settingsProvider.value;
    this.groupGeminiKey.style.display = provider === 'gemini' ? 'flex' : 'none';
    this.groupAnthropicKey.style.display = provider === 'anthropic' ? 'flex' : 'none';
    this.groupOpenaiKey.style.display = provider === 'openai' ? 'flex' : 'none';
    this.groupOllamaUrl.style.display = provider === 'ollama' ? 'flex' : 'none';
  }

  private async saveSettings(): Promise<void> {
    const aegis = (window as any).aegis;
    if (!aegis?.updateSettings) return;

    const provider = this.settingsProvider.value as any;
    const motionMode = (this.settingsMotionMode?.value as MotionMode) || 'full';
    const patch = {
      modelProvider: provider,
      apiKeys: {
        gemini: this.settingsGeminiKey.value.trim(),
        anthropic: this.settingsAnthropicKey.value.trim(),
        openai: this.settingsOpenaiKey.value.trim()
      },
      ollamaBaseUrl: this.settingsOllamaUrl.value.trim() || 'http://localhost:11434',
      skipLowRiskPlanPreview: Boolean(this.settingsSkipLowRiskPreview?.checked),
      motionMode
    };

    // Validate the selected provider's key before saving (CREDENTIALS_TEST). A second Save on the same
    // unchanged, unverified key stores it anyway (offline, or a provider the probe cannot reach).
    const typedKey = provider === 'gemini' ? patch.apiKeys.gemini : provider === 'anthropic' ? patch.apiKeys.anthropic : provider === 'openai' ? patch.apiKeys.openai : '';
    if (typedKey && aegis.testCredentials && this.unverifiedKeyArmed !== typedKey) {
      this.settingsStatusMsg.textContent = `Validating ${provider} key...`;
      this.settingsStatusMsg.style.color = 'var(--text-muted)';
      this.settingsStatusMsg.style.display = 'block';
      const test = await aegis.testCredentials(provider, typedKey);
      const data = test?.data || test;
      if (!data?.valid) {
        this.unverifiedKeyArmed = typedKey;
        this.settingsStatusMsg.textContent = `\u2717 ${data?.message || 'Key could not be verified'}. Press Save again to store it unverified.`;
        this.settingsStatusMsg.style.color = 'var(--danger)';
        return;
      }
      this.showEstimate(data);
    }
    this.unverifiedKeyArmed = '';
    this.syncModelPickerToProvider(provider);

    try {
      await aegis.updateSettings(patch);
      this.applyMotionMode(motionMode);
      this.settingsStatusMsg.textContent = 'Settings saved successfully!';
      this.settingsStatusMsg.style.color = 'var(--success)';
      this.settingsStatusMsg.style.display = 'block';

      setTimeout(() => {
        this.closeSettings();
      }, 700);
    } catch (err: any) {
      this.settingsStatusMsg.textContent = `Error saving settings: ${err.message}`;
      this.settingsStatusMsg.style.color = 'var(--danger)';
      this.settingsStatusMsg.style.display = 'block';
    }
  }

  // ==========================================
  // Omnibar & Navigation
  // ==========================================
  private bindEvents(): void {
    const aegis = (window as any).aegis;

    // Window Controls
    document.getElementById('min-btn')?.addEventListener('click', () => aegis?.minimize());
    document.getElementById('max-btn')?.addEventListener('click', () => aegis?.maximize());
    document.getElementById('close-btn')?.addEventListener('click', () => aegis?.close());

    // Navigation
    document.getElementById('back-btn')?.addEventListener('click', () => aegis?.goBack());
    document.getElementById('forward-btn')?.addEventListener('click', () => aegis?.goForward());
    document.getElementById('reload-btn')?.addEventListener('click', () => aegis?.reload());

    // Omnibar
    this.swarmRunBtn.addEventListener('click', () => this.handleOmnibarSubmit());
    this.omnibarInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.handleOmnibarSubmit();
    });

    // Keyboard shortcuts (Issue #145: Accessibility & speed)
    window.addEventListener('keydown', (e: KeyboardEvent) => {
      const isCtrl = e.ctrlKey || e.metaKey;
      if (isCtrl && (e.key.toLowerCase() === 'k' || e.key.toLowerCase() === 'l')) {
        e.preventDefault();
        this.omnibarInput.focus();
        this.omnibarInput.select();
      } else if (isCtrl && e.key.toLowerCase() === 't') {
        e.preventDefault();
        aegis?.createTab('https://duckduckgo.com');
      } else if (isCtrl && e.key.toLowerCase() === 'w') {
        e.preventDefault();
        if (this.activeTabId) aegis?.closeTab(this.activeTabId);
      } else if (isCtrl && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        const isClosed = this.swarmDrawer.classList.toggle('closed');
        this.drawerToggleBtn.classList.toggle('active');
        aegis?.toggleDrawer(!isClosed, this.drawerWidth);
      } else if (e.key === 'Escape') {
        this.closeSettings();
        this.closePlanPreview();
      }
    });

    // Drawer toggle
    this.drawerToggleBtn.addEventListener('click', () => {
      const isClosed = this.swarmDrawer.classList.toggle('closed');
      this.drawerToggleBtn.classList.toggle('active');
      aegis?.toggleDrawer(!isClosed, this.drawerWidth);
    });

    // Quick prompts
    document.querySelectorAll('.pill').forEach(pill => {
      pill.addEventListener('click', (e) => {
        const target = e.currentTarget as HTMLElement;
        const prompt = target.getAttribute('data-prompt');
        if (prompt) {
          this.omnibarInput.value = prompt;
          this.handleOmnibarSubmit();
        }
      });
    });

    // New Tab
    this.newTabBtn.addEventListener('click', () => {
      aegis?.createTab('https://duckduckgo.com');
    });

    // Omnibar mode toggle & Prompt Workspace (#241 [WSP-01])
    const modeBtn = document.getElementById('omnibar-mode-btn');
    modeBtn?.addEventListener('click', () => {
      const order: OmnibarMode[] = ['auto', 'browse', 'do'];
      const next = order[(order.indexOf(this.omnibarMode) + 1) % order.length];
      this.omnibarMode = next;
      modeBtn.textContent = next.charAt(0).toUpperCase() + next.slice(1);
    });

    if (document.getElementById('workspace-pane')) {
      this.workspacePane = new PromptWorkspacePane({
        getModel: () => this.modelSelect?.value || 'gemini-2.0-flash',
        onDryRun: (compiled) => void this.promptPlanPreview(compiled),
        onReportLayout: () => window.dispatchEvent(new Event('resize'))
      });
    }
  }

  private async handleOmnibarSubmit(): Promise<void> {
    const raw = this.omnibarInput.value.trim();
    if (!raw) return;

    const aegis = (window as any).aegis;
    const intent = OmnibarParser.parse(raw, undefined, this.omnibarMode);

    const welcome = document.querySelector('.welcome-screen') as HTMLElement;
    if (welcome) welcome.style.display = 'none';

    if (intent.type === 'agent_command' || intent.ambiguous) {
      const promptText =
        intent.command === 'swarm'
          ? (intent.prompt ? `/swarm ${intent.prompt}` : '/swarm')
          : (intent.prompt || raw);
      // Show plan preview modal for approval before execution (Issue #140, #241)
      await this.promptPlanPreview(promptText);
    } else if (intent.type === 'url' || intent.type === 'search') {
      const target = intent.targetUrl || raw;
      if (aegis?.navigateTab) {
        await aegis.navigateTab(target);
      }
    }
  }

  private renderTabs(): void {
    this.tabsContainer.replaceChildren();

    for (const tab of this.currentTabs) {
      const tabEl = document.createElement('div');
      tabEl.className = `tab ${tab.id === this.activeTabId ? 'active' : ''}`;
      tabEl.dataset.tabId = tab.id;

      const badge = document.createElement('span');
      if (tab.owner && tab.owner.startsWith('agent:')) {
        badge.className = 'profile-badge incognito';
        badge.textContent = 'Agent';
      } else {
        badge.className = 'profile-badge work';
        badge.textContent = 'Work';
      }
      tabEl.appendChild(badge);

      const titleSpan = document.createElement('span');
      titleSpan.className = 'tab-title';
      titleSpan.textContent = sanitizeText(tab.title || 'New Tab');
      tabEl.appendChild(titleSpan);

      const closeBtn = document.createElement('button');
      closeBtn.className = 'tab-close-btn';
      closeBtn.textContent = '×';
      closeBtn.title = 'Close tab';
      closeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        (window as any).aegis?.closeTab(tab.id);
      });
      tabEl.appendChild(closeBtn);

      tabEl.addEventListener('click', () => {
        (window as any).aegis?.switchTab(tab.id);
      });

      this.tabsContainer.appendChild(tabEl);
    }

    const activeTab = this.currentTabs.find(t => t.id === this.activeTabId);
    if (activeTab && activeTab.url && !this.omnibarInput.value.startsWith('/')) {
      this.omnibarInput.value = activeTab.url;
    }
  }

  private updateTabElement(tab: TabState): void {
    const tabEl = this.tabsContainer.querySelector(`[data-tab-id="${tab.id}"]`);
    if (!tabEl) return;

    const titleSpan = tabEl.querySelector('.tab-title');
    if (titleSpan) {
      titleSpan.textContent = sanitizeText(tab.title || 'New Tab');
    }

    if (tab.id === this.activeTabId && tab.url && !this.omnibarInput.value.startsWith('/')) {
      this.omnibarInput.value = tab.url;
    }
  }

  private initMotion(): void {
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    mq?.addEventListener?.('change', () => this.applyMotionMode(this.configuredMotionMode));
    const aegis = (window as any).aegis;
    void aegis?.getSettings?.().then((res: any) => {
      const s = res?.data || res;
      this.applyMotionMode((s?.motionMode as MotionMode) || 'full');
    }).catch(() => this.applyMotionMode('full'));
    this.applyMotionMode('full');

    let lastRaf = performance.now();
    const tick = (now: number) => {
      const sample = this.frameBudget.recordFrame(now - lastRaf, now);
      lastRaf = now;
      if (sample.degraded && this.motionEngine.getMotionMode() === 'full') {
        this.applyMotionMode('reduced', true);
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  private effectiveMotionMode(configured: MotionMode): MotionMode {
    if (configured === 'off') return 'off';
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return 'reduced';
    return configured;
  }

  private applyMotionMode(mode: MotionMode, degraded = false): void {
    if (!degraded) this.configuredMotionMode = mode;
    const active = this.effectiveMotionMode(degraded ? 'reduced' : mode);
    this.motionEngine.setMotionMode(active);
    document.documentElement.dataset.motion = active;
  }

  private triggerMotion(event: Omit<MotionInputEvent, 'seq'>) {
    this.motionSeq += 1;
    return this.motionEngine.enqueue({ ...event, seq: this.motionSeq });
  }

  private animateMotionElement(
    el: HTMLElement,
    keyframes: Keyframe[],
    durationMs: number,
    easing: string,
    usesTransform: boolean
  ): void {
    const mode = this.effectiveMotionMode(this.motionEngine.getMotionMode());
    if (mode === 'off' || durationMs <= 0) return;
    if (mode === 'reduced' && usesTransform) {
      el.animate([{ opacity: 0.5 }, { opacity: 1 }], { duration: Math.min(durationMs, 100), easing: 'linear' });
      return;
    }
    el.animate(keyframes, { duration: durationMs, easing });
  }

  private updateWorkerCountLabel(): void {
    if (!this.workerCountStat) return;
    const count = this.activeWorkers.size;
    this.workerCountStat.textContent = this.governanceLimitDesc
      ? `${count} workers (${this.governanceLimitDesc})`
      : String(count);
  }

  private renderWorkerCards(spawnedWorkerId?: string, failedWorkerId?: string): void {
    const cards = Array.from(this.activeWorkers.values());
    this.updateWorkerCountLabel();

    this.workerCardsContainer.replaceChildren();

    if (cards.length === 0) {
      const emptyMsg = document.createElement('div');
      emptyMsg.className = 'empty-state-text';
      emptyMsg.textContent = 'No active agent workers';
      this.workerCardsContainer.appendChild(emptyMsg);
      return;
    }

    const aegis = (window as any).aegis;
    for (const worker of cards) {
      const card = document.createElement('div');
      card.className = `worker-card ${worker.status}`;
      card.id = sanitizeText(worker.id);
      card.dataset.workerId = worker.id;

      const top = document.createElement('div');
      top.className = 'card-top';

      const name = document.createElement('span');
      name.className = 'w-name';
      name.textContent = sanitizeText(worker.name || worker.id);
      top.appendChild(name);

      const dot = document.createElement('span');
      dot.className = `status-dot ${worker.status === 'done' || worker.status === 'running' ? 'green' : 'gray'}`;
      top.appendChild(dot);
      card.appendChild(top);

      const task = document.createElement('div');
      task.className = 'w-task';
      task.textContent = sanitizeText(worker.task);
      card.appendChild(task);

      const progressBar = document.createElement('div');
      progressBar.className = 'progress-bar';
      const fill = document.createElement('div');
      fill.className = 'fill';
      fill.style.width = `${Math.min(100, Math.max(0, worker.progress))}%`;
      progressBar.appendChild(fill);
      card.appendChild(progressBar);

      if (worker.status === 'running' || worker.status === 'paused' || worker.status === 'takeover') {
        const actions = document.createElement('div');
        actions.className = 'card-actions';

        const pauseBtn = document.createElement('button');
        pauseBtn.type = 'button';
        pauseBtn.className = 'worker-ctrl-btn';
        pauseBtn.dataset.action = worker.status === 'paused' ? 'resume' : 'pause';
        pauseBtn.textContent = worker.status === 'paused' ? 'Resume' : 'Pause';
        pauseBtn.addEventListener('click', () => {
          if (worker.status === 'paused') aegis?.resumeWorker?.(worker.id);
          else aegis?.pauseWorker?.(worker.id);
        });
        actions.appendChild(pauseBtn);

        const takeoverBtn = document.createElement('button');
        takeoverBtn.type = 'button';
        takeoverBtn.className = 'worker-ctrl-btn';
        takeoverBtn.dataset.action = 'takeover';
        takeoverBtn.textContent = worker.status === 'takeover' ? 'Hand Back' : 'Takeover';
        takeoverBtn.addEventListener('click', () => {
          aegis?.takeoverWorker?.(worker.id);
        });
        actions.appendChild(takeoverBtn);

        const stopBtn = document.createElement('button');
        stopBtn.type = 'button';
        stopBtn.className = 'worker-ctrl-btn danger';
        stopBtn.dataset.action = 'stop';
        stopBtn.textContent = 'Stop';
        stopBtn.addEventListener('click', () => {
          aegis?.stopWorker?.(worker.id);
        });
        actions.appendChild(stopBtn);

        card.appendChild(actions);
      }

      this.workerCardsContainer.appendChild(card);

      if (worker.id === spawnedWorkerId) {
        const intent = this.triggerMotion({ type: 'worker_spawn', workerId: worker.id, targetId: worker.id });
        if (intent) {
          this.animateMotionElement(
            card,
            intent.usesTransform
              ? [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'translateY(0)' }]
              : [{ opacity: 0.4 }, { opacity: 1 }],
            intent.durationMs,
            intent.easing,
            intent.usesTransform
          );
        }
      } else if (worker.id === failedWorkerId) {
        const intent = this.triggerMotion({ type: 'error', workerId: worker.id });
        if (intent) {
          this.animateMotionElement(
            card,
            intent.usesTransform
              ? [{ transform: 'translateX(-4px)' }, { transform: 'translateX(4px)' }, { transform: 'translateX(0)' }]
              : [{ opacity: 0.5 }, { opacity: 1 }],
            intent.durationMs,
            intent.easing,
            intent.usesTransform
          );
        }
      }
    }
  }
}

document.addEventListener('DOMContentLoaded', () => {
  new BrowserApp();
});
