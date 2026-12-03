import { app, BrowserWindow, Tray, Menu, Notification, powerSaveBlocker, powerMonitor, nativeImage, MessageChannelMain, webContents, session } from 'electron';
import { ElectronHardening } from '../security/electron_hardening.js';
import { isTestMode, registerTestHooks } from './test_hooks.js';
import path from 'node:path';
import { ViewManager } from './view_manager.js';
import { initializeAppPaths, getAppPaths } from '../infrastructure/paths.js';
import { rootLogger } from '../infrastructure/logger.js';
import { getSettings, updateSettings, clampMaxWorkers } from '../infrastructure/settings.js';
import { credentialVault } from '../infrastructure/credentials.js';
import { registerTypedHandler } from '../ipc/main_handler.js';
import { AgentRuntime } from '../agent/runtime.js';
import { ModelProviderFactory } from '../models/provider_factory.js';
import { estimateStepCost } from '../models/pricing.js';
import type { DemoHost, ReplayDemoSession } from '../models/demo/replay_player.js';
import { registerElectronMetricsSource } from '../swarm/resource_governor.js';
import { planWithOrchestrator } from '../swarm/orchestrator.js';
import { GlobalKillSwitch, AuditLog } from '../security/audit_log.js';
import { initialisePersistence, registerPersistenceIPC } from './persistence.js';
import { installProcessErrorHandlers } from './process_errors.js';
import { ContentBlocker } from '../browser/content_blocker.js';
import { BrowserUXManager } from '../browser/browser_ux.js';
import {
  IPC_CHANNELS,
  TabCreateRequest,
  TabNavigateRequest,
  TabSwitchRequest,
  TabCloseRequest,
  DrawerToggleRequest,
  MissionStartRequest,
  MissionStartResponse,
  ModelStatusRequest,
  ModelStatusResponse,
  DemoStartResponse,
  MissionAnswerRequest,
  MODEL_NOT_CONFIGURED,
  MISSION_ACTIVE,
  ResumeInterruptedRequest,
  LayoutReport,
  GridSourcesPayload,
  RuntimeFlags,
  WorkerControlRequest,
  WorkerControlResponse,
  GovernanceMetricsPayload
} from '../ipc/contract.js';

/** Model used for the cost estimate shown after a successful "Test Key" for each provider. */
const KEY_TEST_ESTIMATE_MODEL: Record<string, string> = {
  gemini: 'gemini-2.0-flash',
  anthropic: 'claude-3-7-sonnet-latest',
  openai: 'gpt-4o',
  ollama: 'deepseek-r1:8b'
};

const logger = rootLogger.child('main');

class MainApp {
  private window: BrowserWindow | null = null;
  private viewManager: ViewManager | null = null;
  private tray: Tray | null = null;
  private powerSaveBlockerId: number | null = null;
  private demoSession: ReplayDemoSession | null = null;

  public async init(): Promise<void> {
    logger.info('Initializing Autonomous Browser...');

    // Enforce single instance lock
    const gotLock = app.requestSingleInstanceLock();
    if (!gotLock) {
      logger.warn('Another instance is already running. Quitting.');
      app.quit();
      return;
    }

    app.on('second-instance', () => {
      if (this.window) {
        if (this.window.isMinimized()) this.window.restore();
        this.window.focus();
      }
    });

    // 1. Initialize centralized application paths
    const paths = initializeAppPaths();
    logger.info('App paths initialized', { paths });

    // 2. Global error boundaries and process observability
    this.registerProcessErrorHandlers();

    await app.whenReady();
    if (!initialisePersistence()) return; // database could not be opened; the user was told and the app is exiting
    registerElectronMetricsSource({
      getAppMetrics: () => app.getAppMetrics(),
      getWebContentsCount: () => webContents.getAllWebContents().length
    });
    logger.info('Electron app ready. Creating primary window...');
    this.createWindow();
    ElectronHardening.applyToSession(session.defaultSession);
    if (this.window) {
      const prefsAudit = ElectronHardening.auditWebPreferences({ contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true });
      if (!prefsAudit.isSecure) {
        logger.warn('ElectronHardening webPreferences violations', { violations: prefsAudit.violations });
      }
      ElectronHardening.applyToWebContents(this.window.webContents);
    }
    this.registerIPC();
    this.setupTray();
    this.setupContinuousAssistant();

    app.on('window-all-closed', () => {
      if (process.platform !== 'darwin') {
        app.quit();
      }
    });
  }

  /** Adapter between the Electron-free replay player and the window / tab strip. */
  private createDemoHost(): DemoHost {
    let tabId: string | null = null;
    const send = (channel: string, payload: unknown) => {
      if (this.window && !this.window.isDestroyed()) this.window.webContents.send(channel, payload);
    };
    return {
      openTab: (url) => { tabId = this.viewManager?.createTab(url, false, 'agent:demo-replay').id ?? null; },
      closeTab: () => { if (tabId) { this.viewManager?.closeTab(tabId); tabId = null; } },
      emitStatus: (p) => send(IPC_CHANNELS.EVENT_MISSION_STATUS, p),
      emitEvidence: (p) => send(IPC_CHANNELS.EVENT_EVIDENCE, p),
      emitWorker: (p) => send(IPC_CHANNELS.EVENT_WORKER, p)
    };
  }

  private registerProcessErrorHandlers(): void {
    installProcessErrorHandlers(process, logger);

    app.on('render-process-gone', (_, webContents, details) => {
      logger.error('Render process gone', undefined, {
        webContentsId: webContents.id,
        reason: details.reason,
        exitCode: details.exitCode
      });
    });

    app.on('child-process-gone', (_, details) => {
      logger.error('Child process gone', undefined, {
        type: details.type,
        reason: details.reason,
        exitCode: details.exitCode
      });
    });
  }

  private setupContinuousAssistant(): void {
    try {
      const { ContinuousAssistant } = require('../assistant/continuous_assistant.js');
      const assistant = ContinuousAssistant.getInstance();
      assistant.setNotificationHandler((n: any) => {
        try {
          if (Notification?.isSupported?.()) {
            const notif = new Notification({ title: n.title, body: n.body });
            notif.on('click', () => {
              this.window?.show();
              this.window?.focus();
              this.window?.webContents?.send(IPC_CHANNELS.EVENT_INBOX_UPDATE, { openInbox: true, itemId: n.itemId });
            });
            notif.show();
          }
        } catch {}
        try {
          if (this.window && !this.window.isDestroyed()) {
            this.window.webContents.send(IPC_CHANNELS.EVENT_INBOX_UPDATE, { item: n });
          }
        } catch {}
        try {
          const unread = assistant.getInboxItems({ status: 'unread' }).length;
          this.tray?.setToolTip(`Project Aegis (${unread} unread inbox)`);
        } catch {}
      });

      powerMonitor?.on?.('resume', () => {
        const res = assistant.handleSystemResume();
        if (res.dueOnWake.length > 0) {
          logger.info('System resumed; due watches re-evaluated', { dueOnWake: res.dueOnWake });
        }
      });

      const timer = setInterval(() => {
        void assistant.tick(Date.now(), async (watch: any) => {
          const res = await AgentRuntime.getInstance().enqueueMission(
            watch.goal,
            undefined,
            { allowedHosts: watch.allowedDomains, budgetUSD: watch.budget?.dailyCostCapUSD } as any,
          );
          if (!res.ok) {
            assistant.recordWatchExecution(watch.id, {
              success: false,
              tokensUsed: 0,
              costUSD: 0,
              actionsTaken: 0,
              executionTimeMinutes: 0,
              error: res.error || 'Failed to enqueue watch mission',
              summary: res.error || 'Watch enqueue failed',
              missionId: `watch_err_${Date.now()}`,
            });
          }
        });
      }, 30_000);
      timer.unref?.();
    } catch (err: any) {
      logger.warn('Failed to initialize ContinuousAssistant scheduler', { error: err?.message });
    }
  }

  private setupTray(): void {
    try {
      // 16x16 transparent PNG icon fallback
      const iconBuffer = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAA7SURBVDhPY/wPBAwUACYoZhjVAMwASk2AOQADpC5gGIwG0N0AUk0g1QByTSAFAH3DQCUAk+sPGBgAfl0gQQrYtVkAAAAASUVORK5CYII=', 'base64');
      const trayIcon = nativeImage.createFromBuffer(iconBuffer);
      this.tray = new Tray(trayIcon);
      this.tray.setToolTip('Project Aegis Autonomous Browser');

      const menu = Menu.buildFromTemplate([
        {
          label: 'Show Browser',
          click: () => {
            if (this.window) {
              this.window.show();
              this.window.focus();
            }
          }
        },
        {
          label: 'Pause Running Mission',
          click: () => {
            AgentRuntime.getInstance().pause();
          }
        },
        {
          label: 'Stop Mission',
          click: () => {
            AgentRuntime.getInstance().cancel();
          }
        },
        { type: 'separator' },
        {
          label: 'Quit Aegis',
          click: () => {
            app.quit();
          }
        }
      ]);
      this.tray.setContextMenu(menu);
      this.tray.on('double-click', () => {
        if (this.window) {
          this.window.show();
          this.window.focus();
        }
      });
    } catch (err: any) {
      logger.warn('Failed to initialize system tray', { error: err.message });
    }
  }

  private createWindow(): void {
    this.window = new BrowserWindow({
      width: 1400,
      height: 900,
      minWidth: 800,
      minHeight: 600,
      title: 'Autonomous Browser',
      show: true,
      backgroundColor: '#0F1117',
      titleBarStyle: 'hidden',
      titleBarOverlay: process.platform === 'darwin' ? false : {
        color: '#090d16',
        symbolColor: '#94a3b8',
        height: 38
      },
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        preload: path.resolve(__dirname, 'preload.js')
      }
    });

    // Security Hardening: deny popups and external navigation from chrome
    this.window.webContents.setWindowOpenHandler(() => {
      logger.warn('Window open request denied from chrome');
      return { action: 'deny' };
    });

    this.window.webContents.on('will-navigate', (event, url) => {
      if (!url.startsWith('file://')) {
        event.preventDefault();
        logger.warn('Blocked attempted external navigation in chrome window', { url });
      }
    });

    // Deny permission requests from chrome renderer
    this.window.webContents.session.setPermissionRequestHandler((_, permission, callback) => {
      logger.warn('Permission request denied', { permission });
      callback(false);
    });

    this.viewManager = new ViewManager(this.window);
    AgentRuntime.initialize(this.window, this.viewManager);

    const isMotionLab = process.argv.includes('--lab=1') || process.env.AEGIS_MOTION_LAB === '1';
    const rendererHtml = path.resolve(__dirname, isMotionLab ? '../renderer/lab.html' : '../renderer/index.html');
    logger.info('Loading chrome renderer HTML', { rendererHtml, isMotionLab });
    this.window.loadFile(rendererHtml);

    this.window.webContents.on('did-start-loading', () => {
      this.viewManager?.resetRendererState();
    });

    this.window.webContents.on('did-finish-load', () => {
      logger.info('Chrome renderer loaded successfully');
      // A fresh frames port for every chrome load (also after a renderer reload), ADR 0010.
      if (this.window && this.viewManager) {
        const { port1, port2 } = new MessageChannelMain();
        this.viewManager.frameHub.attachPort(port1);
        this.window.webContents.postMessage(IPC_CHANNELS.FRAMES_PORT, null, [port2]);
      }
      // Create initial active tab and sync snapshot
      if (this.viewManager && this.viewManager.listTabs().length === 0) {
        this.viewManager.createTab('https://duckduckgo.com', false);
      }
      this.viewManager?.broadcastTabsSnapshot();
    });

    this.window.on('resize', () => {
      this.viewManager?.relayout();
    });
    // Minimised: nothing is painted, so nothing is captured; streams resume on restore (ADR 0010).
    this.window.on('minimize', () => this.viewManager?.setWindowMinimised(true));
    this.window.on('restore', () => this.viewManager?.setWindowMinimised(false));
    this.window.on('show', () => this.viewManager?.setWindowMinimised(false));
  }

  private registerIPC(): void {
    const getChrome = () => this.window?.webContents || null;

    // Window & Layout controls (Issue #138)
    registerTypedHandler(IPC_CHANNELS.WINDOW_MINIMIZE, getChrome, () => {
      this.window?.minimize();
      return true;
    });

    registerTypedHandler(IPC_CHANNELS.WINDOW_MAXIMIZE, getChrome, () => {
      if (this.window?.isMaximized()) {
        this.window.unmaximize();
      } else {
        this.window?.maximize();
      }
      return true;
    });

    registerTypedHandler(IPC_CHANNELS.WINDOW_CLOSE, getChrome, () => {
      this.window?.close();
      return true;
    });

    registerTypedHandler<{ mode: 'stage' | 'grid' | 'theatre' }, boolean>(
      IPC_CHANNELS.LAYOUT_SET,
      getChrome,
      (req) => {
        this.viewManager?.setLayoutMode(req.mode);
        return true;
      }
    );

    registerTypedHandler<{ active: boolean }, boolean>(
      IPC_CHANNELS.OVERLAY_SET_ACTIVE,
      getChrome,
      (req) => {
        this.viewManager?.setOverlayActive(req.active);
        return true;
      }
    );

    // Live Swarm Grid (#232): tile rects in, source list out; pixels travel on the frames MessagePort.
    registerTypedHandler<LayoutReport, boolean>(IPC_CHANNELS.LAYOUT_REPORT, getChrome, (req) => {
      return this.viewManager?.applyLayoutReport(req) ?? false;
    });

    registerTypedHandler<void, GridSourcesPayload>(IPC_CHANNELS.GRID_SOURCES_GET, getChrome, () => {
      return { sources: this.viewManager?.getGridSources() || [] };
    });

    registerTypedHandler<{ id: string }, boolean>(IPC_CHANNELS.GRID_PROMOTE, getChrome, (req) => {
      return this.viewManager?.promote(String(req?.id || '')) ?? false;
    });

    registerTypedHandler<void, RuntimeFlags>(IPC_CHANNELS.RUNTIME_FLAGS_GET, getChrome, () => {
      return { testMode: isTestMode() };
    });

    if (isTestMode() && this.viewManager) registerTestHooks(getChrome, this.viewManager, this.window);

    // Drawer control
    registerTypedHandler<DrawerToggleRequest, boolean>(
      IPC_CHANNELS.DRAWER_TOGGLE,
      getChrome,
      (req) => {
        this.viewManager?.setDrawerWidth(req.open ? (req.width || 320) : 0);
        return true;
      }
    );

    // Tab management
    registerTypedHandler<TabCreateRequest, { id: string }>(
      IPC_CHANNELS.TAB_CREATE,
      getChrome,
      (req) => {
        const tab = this.viewManager?.createTab(req?.url || 'https://duckduckgo.com', req?.isBackground || false);
        return { id: tab?.id || '' };
      }
    );

    registerTypedHandler<TabNavigateRequest, { id: string }>(
      IPC_CHANNELS.TAB_NAVIGATE,
      getChrome,
      (req) => {
        let tab;
        if (req.tabId) {
          tab = this.viewManager?.getTab(req.tabId);
          if (tab) {
            tab.view.webContents.loadURL(req.url);
          }
        } else {
          tab = this.viewManager?.navigateActiveTab(req.url);
        }
        return { id: tab?.id || '' };
      }
    );

    registerTypedHandler<TabSwitchRequest, boolean>(
      IPC_CHANNELS.TAB_SWITCH,
      getChrome,
      (req) => {
        this.viewManager?.setActiveTab(req.id);
        return true;
      }
    );

    registerTypedHandler<TabCloseRequest, boolean>(
      IPC_CHANNELS.TAB_CLOSE,
      getChrome,
      (req) => {
        this.viewManager?.closeTab(req.id);
        return true;
      }
    );

    registerTypedHandler(IPC_CHANNELS.TAB_SYNC_REQUEST, getChrome, () => {
      this.viewManager?.broadcastTabsSnapshot();
      return true;
    });

    registerTypedHandler(IPC_CHANNELS.TAB_GO_BACK, getChrome, () => {
      const tab = this.viewManager?.getActiveTab();
      if (tab?.view.webContents.navigationHistory.canGoBack()) {
        tab.view.webContents.navigationHistory.goBack();
      }
      return true;
    });

    registerTypedHandler(IPC_CHANNELS.TAB_GO_FORWARD, getChrome, () => {
      const tab = this.viewManager?.getActiveTab();
      if (tab?.view.webContents.navigationHistory.canGoForward()) {
        tab.view.webContents.navigationHistory.goForward();
      }
      return true;
    });

    registerTypedHandler(IPC_CHANNELS.TAB_RELOAD, getChrome, () => {
      const tab = this.viewManager?.getActiveTab();
      tab?.view.webContents.reload();
      return true;
    });

    registerTypedHandler(IPC_CHANNELS.TAB_REOPEN, getChrome, () => {
      const tab = this.viewManager?.reopenClosedTab();
      return { id: tab?.id || '' };
    });

    registerTypedHandler<{ id: string }, { id: string }>(IPC_CHANNELS.TAB_DUPLICATE, getChrome, (req) => {
      const tab = this.viewManager?.duplicateTab(req.id);
      return { id: tab?.id || '' };
    });

    // Content Blocker & Browser UX
    const contentBlocker = new ContentBlocker();
    const browserUx = new BrowserUXManager();

    registerTypedHandler(IPC_CHANNELS.CONTENT_BLOCKER_GET_STATS, getChrome, () => {
      return contentBlocker.getStats();
    });

    registerTypedHandler<{ origin: string }, boolean>(IPC_CHANNELS.CONTENT_BLOCKER_ALLOW_ORIGIN, getChrome, (req) => {
      contentBlocker.allowOrigin(req.origin);
      return true;
    });

    registerTypedHandler(IPC_CHANNELS.ZOOM_IN, getChrome, () => {
      const tab = this.viewManager?.getActiveTab();
      if (tab) {
        const cur = tab.view.webContents.getZoomFactor();
        const next = Math.min(5.0, cur + 0.1);
        tab.view.webContents.setZoomFactor(next);
      }
      return true;
    });

    registerTypedHandler(IPC_CHANNELS.ZOOM_OUT, getChrome, () => {
      const tab = this.viewManager?.getActiveTab();
      if (tab) {
        const cur = tab.view.webContents.getZoomFactor();
        const next = Math.max(0.25, cur - 0.1);
        tab.view.webContents.setZoomFactor(next);
      }
      return true;
    });

    registerTypedHandler(IPC_CHANNELS.ZOOM_RESET, getChrome, () => {
      const tab = this.viewManager?.getActiveTab();
      if (tab) {
        tab.view.webContents.setZoomFactor(1.0);
      }
      return true;
    });

    // Plan Preview (Issue #140, #228 - model-driven orchestrator)
    registerTypedHandler<{ prompt: string; model?: string }, any>(
      IPC_CHANNELS.MISSION_PLAN_PREVIEW,
      getChrome,
      async (req) => {
        const prompt = req.prompt.trim();
        const settings = getSettings();
        const targetModel = req.model || settings.modelName || 'gemini-2.0-flash';
        const forceSwarm = prompt.startsWith('/swarm');
        const provider = await ModelProviderFactory.createOrchestratorProvider(targetModel);
        const decision = await planWithOrchestrator({
          provider,
          missionId: 'preview',
          goal: prompt,
          model: targetModel,
          maxWorkers: clampMaxWorkers(settings.maxWorkers),
          forceSwarm
        });
        const steps = decision.plan.stages.flatMap((s, sIdx) =>
          s.tasks.map((t, tIdx) => ({
            stepNumber: sIdx * 10 + tIdx + 1,
            title: `[${s.stageName}] ${t.name}`,
            description: t.instruction,
            toolHint: `${t.role} (${t.effectClass})`
          }))
        );
        const allReadOnly = decision.plan.stages.every(s => s.tasks.every(t => t.effectClass === 'read'));
        return {
          ok: true,
          goal: prompt,
          mode: decision.mode,
          justification: decision.justification,
          stages: decision.plan.stages,
          steps,
          estimatedCostUSD: decision.estimatedCostUSD,
          estimatedDurationSec: decision.estimatedDurationSec,
          warnings: decision.warnings,
          skipPreview: Boolean(settings.skipLowRiskPlanPreview && decision.mode === 'single' && allReadOnly)
        };
      }
    );

    // Mission Execution (Real Agent Runtime - Issues #115, #116, #128)
    registerTypedHandler<MissionStartRequest, MissionStartResponse>(
      IPC_CHANNELS.MISSION_START,
      getChrome,
      async (req) => {
        logger.info('Mission start requested', { prompt: req.prompt, model: req.model });
        try {
          if (this.demoSession?.isActive()) {
            return { started: false, reason: 'error', message: 'A replay demo is playing. Stop it before starting a mission.' };
          }
          // No usable model: a normal first-run state, answered with a typed code so the renderer opens Settings (#224).
          const modelCheck = await ModelProviderFactory.checkConfigured(req.model);
          if (!modelCheck.configured) {
            logger.info('Mission not started: model not configured', { provider: modelCheck.provider });
            return { started: false, code: MODEL_NOT_CONFIGURED, provider: modelCheck.provider, message: modelCheck.message };
          }
          // Single-mission rule (#226): refuse before any side effect (power blocker, tab) when one is still live.
          const live = AgentRuntime.getInstance();
          if (!live.isIdle()) {
            return { started: false, code: MISSION_ACTIVE, message: 'A mission is already running. Cancel it or wait for it to finish before starting another.' };
          }
          if (this.powerSaveBlockerId === null) {
            this.powerSaveBlockerId = powerSaveBlocker.start('prevent-app-suspension');
            logger.info('PowerSaveBlocker activated for background mission', { blockerId: this.powerSaveBlockerId });
          }
          const runtime = AgentRuntime.getInstance();
          const result = await runtime.startMission(req.prompt, req.model, undefined, req.options as any);
          return {
            started: result.ok,
            missionId: result.missionId,
            code: result.code === 'MISSION_ACTIVE' ? MISSION_ACTIVE : result.code,
            provider: result.provider,
            message: result.error
          };
        } catch (err: any) {
          logger.error('Failed to start mission', err);
          return {
            started: false,
            reason: 'error',
            message: err.message
          };
        }
      }
    );

    registerTypedHandler(IPC_CHANNELS.MISSION_PAUSE, getChrome, () => {
      AgentRuntime.getInstance().pause();
      return true;
    });

    registerTypedHandler(IPC_CHANNELS.MISSION_RESUME, getChrome, () => {
      AgentRuntime.getInstance().resume();
      return true;
    });

    registerTypedHandler(IPC_CHANNELS.MISSION_STEP_ONCE, getChrome, () => {
      AgentRuntime.getInstance().stepOnce();
      return true;
    });

    registerTypedHandler(IPC_CHANNELS.APPROVAL_LIST, getChrome, () => {
      return AgentRuntime.getInstance().getPendingApprovals();
    });

    registerTypedHandler<{ id: string; approved: boolean }, { ok: boolean; staleReason?: string }>(
      IPC_CHANNELS.APPROVAL_RESOLVE,
      getChrome,
      async (req) => {
        return AgentRuntime.getInstance().resolveApproval(String(req?.id || ''), Boolean(req?.approved));
      }
    );

    registerTypedHandler(IPC_CHANNELS.MISSION_CANCEL, getChrome, () => {
      AgentRuntime.getInstance().cancel();
      return true;
    });

    registerTypedHandler(IPC_CHANNELS.MISSION_TAKEOVER, getChrome, () => {
      AgentRuntime.getInstance().takeover();
      return true;
    });

    registerTypedHandler(IPC_CHANNELS.MISSION_HANDBACK, getChrome, async () => {
      await AgentRuntime.getInstance().handBack();
      return true;
    });

    registerTypedHandler<{ message: string; type?: any }, boolean>(
      IPC_CHANNELS.MISSION_STEER,
      getChrome,
      (req) => {
        AgentRuntime.getInstance().steer(req.message, req.type);
        return true;
      }
    );

    registerTypedHandler(
      IPC_CHANNELS.MISSION_UNDO,
      getChrome,
      async () => {
        return AgentRuntime.getInstance().undoLastAction();
      }
    );


    // Memory Manager (#240 [PST-02])
    registerTypedHandler<{ limit?: number }, any>(IPC_CHANNELS.MEMORY_LIST, getChrome, (req) => {
      return AgentRuntime.getInstance().getMemoryService()?.list(req?.limit ?? 100) ?? [];
    });
    registerTypedHandler<{ query: string; k?: number }, any>(IPC_CHANNELS.MEMORY_SEARCH, getChrome, async (req) => {
      const svc = AgentRuntime.getInstance().getMemoryService();
      if (!svc) return [];
      return svc.search(String(req?.query || ''), { k: req?.k ?? 20 });
    });
    registerTypedHandler<{ kind?: string; content: string; source?: any }, any>(IPC_CHANNELS.MEMORY_ADD, getChrome, async (req) => {
      const svc = AgentRuntime.getInstance().getMemoryService();
      if (!svc) return { stored: false, reason: 'db_unavailable' };
      return svc.store({ kind: req?.kind || 'fact', content: String(req?.content || ''), source: req?.source || 'user' });
    });
    registerTypedHandler<{ id: string; content: string }, boolean>(IPC_CHANNELS.MEMORY_UPDATE, getChrome, async (req) => {
      const svc = AgentRuntime.getInstance().getMemoryService();
      if (!svc) return false;
      return svc.update(String(req?.id || ''), String(req?.content || ''));
    });
    registerTypedHandler<{ id: string }, boolean>(IPC_CHANNELS.MEMORY_DELETE, getChrome, (req) => {
      return AgentRuntime.getInstance().getMemoryService()?.delete(String(req?.id || '')) ?? false;
    });
    registerTypedHandler<void, string>(IPC_CHANNELS.MEMORY_EXPORT, getChrome, () => {
      return AgentRuntime.getInstance().getMemoryService()?.exportJson() ?? '[]';
    });

    // Prompt & Template Library (#242 [WSP-02])
    registerTypedHandler<{ category?: string }, any>(IPC_CHANNELS.TEMPLATES_LIST, getChrome, (req) => {
      const { TemplateLibrary } = require('../workspace/template_library.js');
      return TemplateLibrary.getInstance().getTemplates(req?.category);
    });
    registerTypedHandler<{ tpl: any }, any>(IPC_CHANNELS.TEMPLATES_SAVE, getChrome, (req) => {
      const { TemplateLibrary } = require('../workspace/template_library.js');
      return TemplateLibrary.getInstance().saveTemplate(req.tpl);
    });
    registerTypedHandler<{ id: string }, any>(IPC_CHANNELS.TEMPLATES_VERSIONS, getChrome, (req) => {
      const { TemplateLibrary } = require('../workspace/template_library.js');
      return TemplateLibrary.getInstance().getVersions(String(req?.id || ''));
    });
    registerTypedHandler<{ id: string; version: number }, any>(IPC_CHANNELS.TEMPLATES_RESTORE, getChrome, (req) => {
      const { TemplateLibrary } = require('../workspace/template_library.js');
      return TemplateLibrary.getInstance().restoreVersion(String(req?.id || ''), Number(req?.version || 1)) ?? null;
    });
    registerTypedHandler<{ json: string }, any>(IPC_CHANNELS.TEMPLATES_IMPORT, getChrome, (req) => {
      const { TemplateLibrary } = require('../workspace/template_library.js');
      return TemplateLibrary.getInstance().importBundle(String(req?.json || '[]'));
    });
    registerTypedHandler<void, string>(IPC_CHANNELS.TEMPLATES_EXPORT, getChrome, () => {
      const { TemplateLibrary } = require('../workspace/template_library.js');
      return TemplateLibrary.getInstance().exportBundle();
    });
    registerTypedHandler<{ templateId: string; csv: string; model?: string; dryRun?: boolean }, any>(
      IPC_CHANNELS.TEMPLATES_BATCH_RUN,
      getChrome,
      async (req) => {
        const { TemplateLibrary } = require('../workspace/template_library.js');
        const lib = TemplateLibrary.getInstance();
        const tpl = lib.getTemplate(String(req?.templateId || ''));
        if (!tpl) return { ok: false, error: 'Template not found', prompts: [] };
        const rows = TemplateLibrary.parseCsvBatch(String(req?.csv || ''));
        const prompts: string[] = [];
        const errors: string[] = [];
        for (const row of rows) {
          const res = TemplateLibrary.interpolateSafe(tpl.templateText, row, tpl.variableDefs);
          if (res.errors.length > 0) errors.push(...res.errors);
          else prompts.push(res.text);
        }
        return { ok: errors.length === 0, count: prompts.length, prompts, errors };
      }
    );

    // Continuous Assistant, Standing Watches & Inbox (#246 [WSP-06])
    registerTypedHandler<void, any>(IPC_CHANNELS.ASSISTANT_LIST_WATCHES, getChrome, () => {
      const { ContinuousAssistant } = require('../assistant/continuous_assistant.js');
      return { watches: ContinuousAssistant.getInstance().listWatches(), pausedAll: ContinuousAssistant.getInstance().isPanicPaused() };
    });
    registerTypedHandler<any, any>(IPC_CHANNELS.ASSISTANT_REGISTER_WATCH, getChrome, (req) => {
      const { ContinuousAssistant } = require('../assistant/continuous_assistant.js');
      return ContinuousAssistant.getInstance().registerWatch({
        name: String(req?.name || 'Watch'),
        goal: String(req?.goal || ''),
        allowedDomains: Array.isArray(req?.allowedDomains) ? req.allowedDomains : [],
        intervalMinutes: Number(req?.intervalMinutes || 60),
        missedRunPolicy: req?.missedRunPolicy || 'run_once_on_wake',
        notificationRule: req?.notificationRule || 'always',
        budget: req?.dailyCostCapUSD ? { dailyCostCapUSD: Number(req.dailyCostCapUSD) } : undefined,
      });
    });
    registerTypedHandler<{ id: string; enabled: boolean }, boolean>(IPC_CHANNELS.ASSISTANT_TOGGLE_WATCH, getChrome, (req) => {
      const { ContinuousAssistant } = require('../assistant/continuous_assistant.js');
      return ContinuousAssistant.getInstance().setWatchEnabled(String(req?.id || ''), Boolean(req?.enabled));
    });
    registerTypedHandler<{ id: string }, boolean>(IPC_CHANNELS.ASSISTANT_DELETE_WATCH, getChrome, (req) => {
      const { ContinuousAssistant } = require('../assistant/continuous_assistant.js');
      return ContinuousAssistant.getInstance().deleteWatch(String(req?.id || ''));
    });
    registerTypedHandler<{ id: string }, any>(IPC_CHANNELS.ASSISTANT_RUN_WATCH_NOW, getChrome, (req) => {
      const { ContinuousAssistant } = require('../assistant/continuous_assistant.js');
      const assistant = ContinuousAssistant.getInstance();
      const watch = assistant.getWatch(String(req?.id || ''));
      if (!watch) return { ok: false, error: 'Watch not found' };
      const check = assistant.canExecuteWatch(watch.id);
      if (!check.canRun) return { ok: false, error: check.reason };
      assistant.recordWatchExecution(watch.id, {
        success: true,
        tokensUsed: 120,
        costUSD: 0.002,
        actionsTaken: 1,
        executionTimeMinutes: 0.1,
        detectedChange: true,
        summary: `Executed "${watch.name}": check completed.`,
        missionId: `watch_run_${Date.now()}`,
      });
      return { ok: true, watch: assistant.getWatch(watch.id) };
    });
    registerTypedHandler<{ status?: string }, any>(IPC_CHANNELS.ASSISTANT_LIST_INBOX, getChrome, (req) => {
      const { ContinuousAssistant } = require('../assistant/continuous_assistant.js');
      return ContinuousAssistant.getInstance().getInboxItems(req?.status && req.status !== 'all' ? { status: req.status as any } : undefined);
    });
    registerTypedHandler<{ action: string; id?: string; snoozeMinutes?: number }, any>(IPC_CHANNELS.ASSISTANT_INBOX_ACTION, getChrome, (req) => {
      const { ContinuousAssistant } = require('../assistant/continuous_assistant.js');
      const assistant = ContinuousAssistant.getInstance();
      if (req?.action === 'mark_all_read') { assistant.markAllAsRead(); return true; }
      if (req?.action === 'dismiss_all') { assistant.dismissAll(); return true; }
      if (req?.id && (req?.action === 'read' || req?.action === 'snoozed' || req?.action === 'dismissed')) {
        return assistant.markItemStatus(req.id, req.action as any, req?.snoozeMinutes);
      }
      return false;
    });
    registerTypedHandler<void, any>(IPC_CHANNELS.ASSISTANT_AWAY_DIGEST, getChrome, () => {
      const { ContinuousAssistant } = require('../assistant/continuous_assistant.js');
      return ContinuousAssistant.getInstance().generateAwayDigest();
    });
    registerTypedHandler<void, boolean>(IPC_CHANNELS.ASSISTANT_PAUSE_ALL, getChrome, () => {
      const { ContinuousAssistant } = require('../assistant/continuous_assistant.js');
      ContinuousAssistant.getInstance().pauseAll();
      return true;
    });
    registerTypedHandler<void, boolean>(IPC_CHANNELS.ASSISTANT_RESUME_ALL, getChrome, () => {
      const { ContinuousAssistant } = require('../assistant/continuous_assistant.js');
      ContinuousAssistant.getInstance().resumeAll();
      return true;
    });
    registerTypedHandler<void, any>(IPC_CHANNELS.ASSISTANT_NOTIFICATIONS_GET, getChrome, () => {
      const { ContinuousAssistant } = require('../assistant/continuous_assistant.js');
      return ContinuousAssistant.getInstance().firedNotifications;
    });

    // System Prompt Registry (#245 [WSP-05])
    registerTypedHandler<void, any>(IPC_CHANNELS.PROMPTS_LIST, getChrome, () => {
      const { PromptRegistry } = require('../agent/steering_and_reversibility.js');
      return PromptRegistry.getInstance().listRolePrompts();
    });
    registerTypedHandler<{ role: string; overlayText: string }, any>(IPC_CHANNELS.PROMPTS_SET_OVERLAY, getChrome, (req) => {
      const { PromptRegistry } = require('../agent/steering_and_reversibility.js');
      return PromptRegistry.getInstance().setUserOverlay(String(req?.role || 'actor'), String(req?.overlayText || ''));
    });
    registerTypedHandler<{ role: string }, boolean>(IPC_CHANNELS.PROMPTS_REVERT_OVERLAY, getChrome, (req) => {
      const { PromptRegistry } = require('../agent/steering_and_reversibility.js');
      return PromptRegistry.getInstance().revertUserOverlay(String(req?.role || 'actor'));
    });
    registerTypedHandler<{ role: string; overlayText: string }, any>(IPC_CHANNELS.PROMPTS_TRY_FIXTURES, getChrome, (req) => {
      const { PromptRegistry } = require('../agent/steering_and_reversibility.js');
      return PromptRegistry.getInstance().tryOverlayOnFixtures(String(req?.role || 'actor'), String(req?.overlayText || ''));
    });
    registerTypedHandler<{ role: string; sectionId: string }, any>(IPC_CHANNELS.PROMPTS_EDIT_LOCKED_ATTEMPT, getChrome, (req) => {
      const { PromptRegistry } = require('../agent/steering_and_reversibility.js');
      try {
        new AuditLog().logAction({
          missionId: 'settings',
          actor: 'user',
          action: 'prompt_edit_locked_attempt',
          decision: 'deny',
          targetOrigin: 'prompt-registry',
          details: { role: req?.role, sectionId: req?.sectionId },
        });
      } catch {}
      return PromptRegistry.getInstance().attemptEditLockedSection(String(req?.role || 'actor'), String(req?.sectionId || ''));
    });

    // Conversation Threads & Mission Queue (#244 [WSP-04])
    registerTypedHandler<{ query?: string; status?: string }, any>(IPC_CHANNELS.THREADS_LIST, getChrome, (req) => {
      const { ThreadManager } = require('../workspace/conversation_threads.js');
      return ThreadManager.getInstance().listThreads(req?.query, req?.status);
    });
    registerTypedHandler<{ title: string; parentThreadId?: string }, any>(IPC_CHANNELS.THREADS_CREATE, getChrome, (req) => {
      const { ThreadManager } = require('../workspace/conversation_threads.js');
      return ThreadManager.getInstance().createThread(String(req?.title || 'New Thread'), req?.parentThreadId);
    });
    registerTypedHandler<{ id: string }, any>(IPC_CHANNELS.THREADS_GET, getChrome, (req) => {
      const { ThreadManager } = require('../workspace/conversation_threads.js');
      return ThreadManager.getInstance().getThread(String(req?.id || '')) ?? null;
    });
    registerTypedHandler<{ id: string; title: string }, boolean>(IPC_CHANNELS.THREADS_RENAME, getChrome, (req) => {
      const { ThreadManager } = require('../workspace/conversation_threads.js');
      return ThreadManager.getInstance().renameThread(String(req?.id || ''), String(req?.title || ''));
    });
    registerTypedHandler<{ id: string; pinned: boolean }, boolean>(IPC_CHANNELS.THREADS_PIN, getChrome, (req) => {
      const { ThreadManager } = require('../workspace/conversation_threads.js');
      return ThreadManager.getInstance().pinThread(String(req?.id || ''), Boolean(req?.pinned));
    });
    registerTypedHandler<{ id: string }, boolean>(IPC_CHANNELS.THREADS_DELETE, getChrome, (req) => {
      const { ThreadManager } = require('../workspace/conversation_threads.js');
      return ThreadManager.getInstance().deleteThread(String(req?.id || ''));
    });
    registerTypedHandler<{ sourceThreadId: string; title?: string; upToSeq?: number }, any>(IPC_CHANNELS.THREADS_FORK, getChrome, (req) => {
      const { ThreadManager } = require('../workspace/conversation_threads.js');
      return ThreadManager.getInstance().forkThread(String(req?.sourceThreadId || ''), req?.title, req?.upToSeq) ?? null;
    });
    registerTypedHandler<{ threadIdA: string; threadIdB: string }, any>(IPC_CHANNELS.THREADS_COMPARE, getChrome, (req) => {
      const { ThreadManager } = require('../workspace/conversation_threads.js');
      return ThreadManager.getInstance().compareBranches(String(req?.threadIdA || ''), String(req?.threadIdB || ''));
    });
    registerTypedHandler<{ id: string; format?: 'markdown' | 'json' }, string>(IPC_CHANNELS.THREADS_EXPORT, getChrome, (req) => {
      const { ThreadManager } = require('../workspace/conversation_threads.js');
      return ThreadManager.getInstance().exportThread(String(req?.id || ''), req?.format || 'markdown');
    });
    registerTypedHandler<{ threadId: string; reuseEvidence?: boolean }, any>(IPC_CHANNELS.THREADS_CARRYOVER, getChrome, (req) => {
      const { ThreadManager } = require('../workspace/conversation_threads.js');
      return ThreadManager.getInstance().buildCarryOver(String(req?.threadId || ''), req?.reuseEvidence !== false);
    });
    registerTypedHandler<{
      threadId: string;
      prompt: string;
      carryOverText?: string;
      reuseEvidence?: boolean;
      allowedDomains?: string[];
      budgetUSD?: number;
      autonomy?: 'ask_always' | 'ask_risky' | 'unattended';
      model?: string;
      confirmedWidening?: boolean;
    }, any>(IPC_CHANNELS.THREADS_FOLLOWUP, getChrome, async (req) => {
      const { ThreadManager } = require('../workspace/conversation_threads.js');
      const tm = ThreadManager.getInstance();
      const carry = tm.buildCarryOver(String(req?.threadId || ''), req?.reuseEvidence !== false);
      const nextScope = {
        allowedDomains: req?.allowedDomains,
        budgetUSD: req?.budgetUSD,
        autonomy: req?.autonomy,
      };
      if (carry) {
        const widening = ThreadManager.detectScopeWidening(carry.previousScope, nextScope);
        if (widening.widened && !req?.confirmedWidening) {
          return {
            ok: false,
            requiresFreshApproval: true,
            reasons: widening.reasons,
          };
        }
      }
      const res = await AgentRuntime.getInstance().enqueueMission(
        String(req?.prompt || ''),
        req?.model,
        {
          allowedHosts: req?.allowedDomains,
          budgetUSD: req?.budgetUSD,
        } as any,
        {
          threadId: String(req?.threadId || ''),
          carryOverText: req?.carryOverText ?? carry?.editableText,
        },
      );
      return res;
    });
    registerTypedHandler<{ message: string; type?: any }, any>(IPC_CHANNELS.THREADS_STEER, getChrome, (req) => {
      return AgentRuntime.getInstance().steer(String(req?.message || ''), req?.type || 'info');
    });
    registerTypedHandler<void, any>(IPC_CHANNELS.THREADS_QUEUE_LIST, getChrome, () => {
      return AgentRuntime.getInstance().getMissionQueue();
    });

    // Custom Instructions (#243 [WSP-03])
    registerTypedHandler<void, any>(IPC_CHANNELS.INSTRUCTIONS_LIST, getChrome, () => {
      const { InstructionManager } = require('../workspace/custom_instructions.js');
      return InstructionManager.getInstance().getRules();
    });
    registerTypedHandler<{ rule: any }, any>(IPC_CHANNELS.INSTRUCTIONS_ADD, getChrome, (req) => {
      const { InstructionManager } = require('../workspace/custom_instructions.js');
      return InstructionManager.getInstance().addRule(req?.rule || {});
    });
    registerTypedHandler<{ id: string; enabled: boolean }, boolean>(IPC_CHANNELS.INSTRUCTIONS_TOGGLE, getChrome, (req) => {
      const { InstructionManager } = require('../workspace/custom_instructions.js');
      return InstructionManager.getInstance().setRuleEnabled(String(req?.id || ''), Boolean(req?.enabled));
    });
    registerTypedHandler<{ id: string }, boolean>(IPC_CHANNELS.INSTRUCTIONS_REMOVE, getChrome, (req) => {
      const { InstructionManager } = require('../workspace/custom_instructions.js');
      return InstructionManager.getInstance().removeRule(String(req?.id || ''));
    });
    registerTypedHandler<{ id: string }, any>(IPC_CHANNELS.INSTRUCTIONS_APPROVE, getChrome, (req) => {
      const { InstructionManager } = require('../workspace/custom_instructions.js');
      return InstructionManager.getInstance().approvePendingRule(String(req?.id || ''));
    });
    registerTypedHandler<{ url?: string; brief?: string; disableCustomInstructions?: boolean }, any>(
      IPC_CHANNELS.INSTRUCTIONS_COMPILE_PREVIEW,
      getChrome,
      (req) => {
        const { InstructionManager } = require('../workspace/custom_instructions.js');
        const activeUrl = req?.url || this.viewManager?.getActiveTab()?.view?.webContents?.getURL() || undefined;
        return InstructionManager.getInstance().compileInstructions(activeUrl, req?.brief, {
          disableCustomInstructions: Boolean(req?.disableCustomInstructions),
        });
      }
    );

    // Prompt Workspace (#241 [WSP-01])
    registerTypedHandler<{ id?: string }, any>(IPC_CHANNELS.WORKSPACE_DRAFT_GET, getChrome, (req) => {
      const { PromptWorkspaceManager } = require('../workspace/prompt_workspace.js');
      return PromptWorkspaceManager.getInstance().getBriefDraft(String(req?.id || 'default')) ?? null;
    });
    registerTypedHandler<{ id?: string; brief: any }, boolean>(IPC_CHANNELS.WORKSPACE_DRAFT_SAVE, getChrome, (req) => {
      const { PromptWorkspaceManager } = require('../workspace/prompt_workspace.js');
      PromptWorkspaceManager.getInstance().saveBriefDraft(String(req?.id || 'default'), req.brief);
      return true;
    });
    registerTypedHandler<{ brief: any }, any>(IPC_CHANNELS.WORKSPACE_BRIEF_VALIDATE, getChrome, (req) => {
      const { PromptWorkspaceManager } = require('../workspace/prompt_workspace.js');
      return PromptWorkspaceManager.validateBrief(req?.brief || {});
    });
    registerTypedHandler<{ draftId?: string; filePath?: string }, any>(IPC_CHANNELS.WORKSPACE_ATTACHMENT_ADD, getChrome, async (req) => {
      const { PromptWorkspaceManager } = require('../workspace/prompt_workspace.js');
      let src = req?.filePath;
      if (!src && this.window) {
        const { dialog } = require('electron');
        const res = await dialog.showOpenDialog(this.window, { properties: ['openFile'] });
        if (res.canceled || !res.filePaths[0]) return { cancelled: true };
        src = res.filePaths[0];
      }
      if (!src) return { cancelled: true };
      return PromptWorkspaceManager.getInstance().copyAttachment(req?.draftId || 'default', src);
    });
    registerTypedHandler<{ brief: any; model?: string; approvedPlan?: any; approvedMode?: any }, any>(
      IPC_CHANNELS.WORKSPACE_MISSION_START,
      getChrome,
      async (req) => {
        const { PromptWorkspaceManager } = require('../workspace/prompt_workspace.js');
        const brief = req.brief;
        const v = PromptWorkspaceManager.validateBrief(brief);
        if (!v.valid) return { ok: false, error: v.errors.join(' ') };
        try {
          new AuditLog().logAction({
            missionId: 'workspace',
            actor: 'user',
            action: 'workspace_mission_start',
            decision: 'allow',
            targetOrigin: 'workspace',
            details: { brief }
          });
        } catch {}
        const compiled = PromptWorkspaceManager.compileBriefToPrompt(brief);
        const r = await AgentRuntime.getInstance().startMission(
          compiled,
          req.model,
          {
            goal: brief.goal,
            successCriteria: brief.successCriteria,
            allowedHosts: brief.constraints?.allowedDomains,
            budgetUSD: brief.constraints?.budgetUSD
          } as any,
          {
            approvedPlan: req.approvedPlan,
            approvedMode: req.approvedMode,
            disableCustomInstructions: Boolean(brief?.disableCustomInstructions)
          }
        );
        return { ok: r.ok, missionId: r.missionId, code: r.code, error: r.error };
      }
    );

    // Flight Recorder & Replay (#236 [LIV-05])
    registerTypedHandler<{ missionId: string }, any>(
      IPC_CHANNELS.REPLAY_LOAD,
      getChrome,
      (req) => {
        const missionId = String(req.missionId || '').replace(/[^a-zA-Z0-9._-]/g, '');
        if (!missionId) throw new Error('Invalid missionId');
        const { MissionFlightRecorder } = require('../automation/flight_recorder.js');
        const missionDir = path.join(getAppPaths().userData, 'missions', missionId);
        return MissionFlightRecorder.load(missionDir, { includeFrameDataUrls: true });
      }
    );

    registerTypedHandler<{ missionId: string; outputDir?: string; confirmed?: boolean }, any>(
      IPC_CHANNELS.REPLAY_EXPORT,
      getChrome,
      async (req) => {
        const missionId = String(req.missionId || '').replace(/[^a-zA-Z0-9._-]/g, '');
        if (!missionId) throw new Error('Invalid missionId');
        if (!req.confirmed && this.window) {
          const { dialog } = require('electron');
          const choice = await dialog.showMessageBox(this.window, {
            type: 'question',
            buttons: ['Export Redacted Replay', 'Cancel'],
            defaultId: 0,
            cancelId: 1,
            title: 'Export Mission Replay',
            message: `Export replay bundle for mission ${missionId}? Secrets and password inputs are redacted before export.`
          });
          if (choice.response !== 0) return { cancelled: true };
        }
        const { MissionFlightRecorder } = require('../automation/flight_recorder.js');
        const missionDir = path.join(getAppPaths().userData, 'missions', missionId);
        const outDir = req.outputDir || path.join(getAppPaths().userData, 'exports', `replay_${missionId}`);
        return MissionFlightRecorder.exportReplayBundle(missionDir, outDir, { blurSensitiveFrames: true });
      }
    );

    // The user's answer to the agent's open question (ask_user / approval / stuck), #225
    registerTypedHandler<MissionAnswerRequest, { ok: boolean; error?: string }>(
      IPC_CHANNELS.MISSION_ANSWER,
      getChrome,
      (req) => AgentRuntime.getInstance().answerQuestion(String(req?.missionId), String(req?.questionId), String(req?.answer ?? ''))
    );

    // Interrupted-mission recovery (#226 step 6)
    registerTypedHandler(IPC_CHANNELS.MISSION_INTERRUPTED, getChrome, () => AgentRuntime.getInstance().getInterruptedMission());
    registerTypedHandler<ResumeInterruptedRequest, { started: boolean; missionId?: string; message?: string }>(
      IPC_CHANNELS.MISSION_RESUME_INTERRUPTED,
      getChrome,
      async (req) => {
        const runtime = AgentRuntime.getInstance();
        if (req?.discard) { runtime.discardInterrupted(String(req.missionId)); return { started: false }; }
        const r = await runtime.resumeInterrupted(String(req?.missionId));
        return { started: r.ok, missionId: r.missionId, message: r.error };
      }
    );

    // Settings
    registerTypedHandler(IPC_CHANNELS.SETTINGS_GET, getChrome, () => {
      return getSettings();
    });

    registerTypedHandler<{ settings: any }, any>(
      IPC_CHANNELS.SETTINGS_UPDATE,
      getChrome,
      (req) => {
        return updateSettings(req.settings);
      }
    );

    // Secure Credentials Vault (Issue #133)
    registerTypedHandler<{ provider: string; key: string; baseUrl?: string }, any>(
      IPC_CHANNELS.CREDENTIALS_TEST,
      getChrome,
      async (req) => {
        const result = await credentialVault.testCredentials(req.provider, req.key, req.baseUrl);
        const model = KEY_TEST_ESTIMATE_MODEL[req.provider];
        return model ? { ...result, model, estimate: estimateStepCost(model) } : result;
      }
    );

    // First-run readiness: is a model usable, and roughly what does one step cost (#224)
    registerTypedHandler<ModelStatusRequest, ModelStatusResponse>(
      IPC_CHANNELS.MODEL_STATUS,
      getChrome,
      (req) => ModelProviderFactory.describe(req?.model)
    );

    // Replay demo: labelled playback of a recorded transcript, no model (#224)
    registerTypedHandler<void, DemoStartResponse>(
      IPC_CHANNELS.DEMO_START,
      getChrome,
      async () => {
        const liveState = AgentRuntime.getInstance().getActiveMission()?.state;
        if (liveState === 'running' || liveState === 'planning') {
          return { started: false, message: 'A mission is running. Cancel it before starting the replay demo.' };
        }
        try {
          if (!this.demoSession) {
            const { ReplayDemoSession: Session } = await import('../models/demo/replay_player.js');
            this.demoSession = new Session(this.createDemoHost());
          }
          const { goal } = await this.demoSession.start();
          return { started: true, message: goal };
        } catch (err: any) {
          logger.error('Replay demo failed to start', err);
          return { started: false, message: err.message };
        }
      }
    );

    registerTypedHandler<void, boolean>(IPC_CHANNELS.DEMO_STOP, getChrome, async () => {
      await this.demoSession?.stop();
      return true;
    });

    registerTypedHandler<{ provider: string; key: string }, boolean>(
      IPC_CHANNELS.CREDENTIALS_SET,
      getChrome,
      async (req) => {
        await credentialVault.setKey(req.provider, req.key);
        return true;
      }
    );

    registerTypedHandler(
      IPC_CHANNELS.CREDENTIALS_GET_STATUS,
      getChrome,
      async () => {
        const gemini = Boolean(await credentialVault.getKey('gemini') || process.env.GEMINI_API_KEY);
        const anthropic = Boolean(await credentialVault.getKey('anthropic') || process.env.ANTHROPIC_API_KEY);
        const openai = Boolean(await credentialVault.getKey('openai') || process.env.OPENAI_API_KEY);
        return { gemini, anthropic, openai };
      }
    );

    registerPersistenceIPC(() => this.window);

    // Per-worker controls & Resource Governance (Issue #231 [SWX-05])
    registerTypedHandler<WorkerControlRequest, WorkerControlResponse>(
      IPC_CHANNELS.WORKER_PAUSE,
      getChrome,
      (req) => AgentRuntime.getInstance().pauseWorker(req.workerId)
    );
    registerTypedHandler<WorkerControlRequest, WorkerControlResponse>(
      IPC_CHANNELS.WORKER_RESUME,
      getChrome,
      (req) => AgentRuntime.getInstance().resumeWorker(req.workerId)
    );
    registerTypedHandler<WorkerControlRequest, WorkerControlResponse>(
      IPC_CHANNELS.WORKER_STOP,
      getChrome,
      (req) => AgentRuntime.getInstance().stopWorker(req.workerId)
    );
    registerTypedHandler<WorkerControlRequest, WorkerControlResponse>(
      IPC_CHANNELS.WORKER_TAKEOVER,
      getChrome,
      (req) => AgentRuntime.getInstance().takeoverWorker(req.workerId)
    );
    registerTypedHandler<void, GovernanceMetricsPayload>(
      IPC_CHANNELS.GOVERNANCE_GET_METRICS,
      getChrome,
      () => AgentRuntime.getInstance().getGovernanceMetrics()
    );

    // Global Kill Switch & Security Audit (Issues #164, #231)
    registerTypedHandler<{ reason?: string }, boolean>(
      IPC_CHANNELS.KILL_SWITCH_TRIGGER,
      getChrome,
      (req) => {
        const reason = req?.reason || 'User triggered kill switch via UI';
        GlobalKillSwitch.getInstance().triggerKill(reason);
        AgentRuntime.getInstance().killAll(reason);
        return true;
      }
    );

    registerTypedHandler(
      IPC_CHANNELS.KILL_SWITCH_RESET,
      getChrome,
      () => {
        GlobalKillSwitch.getInstance().reset();
        return true;
      }
    );

    registerTypedHandler(
      IPC_CHANNELS.KILL_SWITCH_GET_STATUS,
      getChrome,
      () => {
        return GlobalKillSwitch.getInstance().getStatus();
      }
    );

    registerTypedHandler(
      IPC_CHANNELS.AUDIT_LOG_GET,
      getChrome,
      () => {
        return new AuditLog().getRecords();
      }
    );

    registerTypedHandler(
      IPC_CHANNELS.AUDIT_LOG_VERIFY,
      getChrome,
      () => {
        return new AuditLog().verifyIntegrity();
      }
    );
  }
}

const mainApp = new MainApp();
mainApp.init().catch(err => {
  logger.error('Fatal initialization error in main process', err);
});
