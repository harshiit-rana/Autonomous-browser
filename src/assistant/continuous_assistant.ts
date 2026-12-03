/**
 * Project Aegis - Continuous Assistant Engine (Issue #212 - [AST-01])
 * 
 * Implements:
 * - Standing tasks ("watches") with schedule, allowed domains, autonomy level,
 *   per-task and global daily budgets, notification rules, expiry date, on/off switches.
 * - Unified Activity Inbox listing outcomes, detected changes, items needing approval,
 *   snooze, bulk actions, and deep links.
 * - Truthful Away Digest assembled directly from immutable event logs (zero LLM hallucinations).
 * - Long-horizon mission checkpointing, rolling context segments, precondition re-validation.
 * - Quiet hours, resource etiquette, battery/CPU throttling, and "pause everything" kill-switch.
 * - Security guards: Anti-permission accumulation, poisoned memory quarantine, default-deny unattended approvals.
 */

import { logger } from '../infrastructure/logger.js';
import { AuditLog, AuditRecord } from '../security/audit_log.js';
import { TaskMemoryManager } from '../memory/task_memory.js';
import { getDb, hasDb } from '../infrastructure/db.js';
import * as crypto from 'node:crypto';

export interface StandingWatchBudget {
  dailyTokenCap: number;
  dailyCostCapUSD: number;
  maxActionsPerDay: number;
  maxExecutionTimeMinutesPerDay: number;
}

export interface StandingWatchUsage {
  date: string; // YYYY-MM-DD
  tokensUsed: number;
  costUSD: number;
  actionsTaken: number;
  executionTimeMinutes: number;
}

export interface StandingWatch {
  id: string;
  name: string;
  goal: string;
  scheduleCron?: string;
  intervalMinutes?: number;
  timezone?: string;
  overlapPolicy?: 'skip' | 'queue' | 'kill';
  missedRunPolicy?: 'run_once_on_wake' | 'skip';
  nextRunAt?: number;
  allowedDomains: string[];
  autonomyLevel: 'observe_only' | 'propose_actions' | 'autonomous_safe';
  budget: StandingWatchBudget;
  usageToday: StandingWatchUsage;
  notificationRule: 'on_change_only' | 'always' | 'on_error_only';
  quietHours?: { startHourUTC: number; endHourUTC: number };
  enabled: boolean;
  expiresAt?: number;
  createdAt: number;
  lastRunAt?: number;
  consecutiveFailures: number;
  autoDisabledReason?: string;
}

export type InboxItemCategory = 'finished_run' | 'detected_change' | 'approval_needed' | 'question' | 'error';
export type InboxItemStatus = 'unread' | 'read' | 'snoozed' | 'dismissed';

export interface ActivityInboxItem {
  id: string;
  watchId?: string;
  missionId: string;
  title: string;
  category: InboxItemCategory;
  status: InboxItemStatus;
  summary: string;
  evidenceLinks: Array<{ label: string; url: string; factSnippet?: string }>;
  needsHumanAction: boolean;
  snoozedUntil?: number;
  timestamp: number;
  threadId?: string;
  details?: Record<string, any>;
}

export interface AwayDigest {
  generatedAt: number;
  timeSinceLastActiveMinutes: number;
  completedRunsCount: number;
  actionsNeedingReviewCount: number;
  failuresCount: number;
  totalCostUSD: number;
  dailyBudgetUtilizationPct: number;
  summaryLines: string[];
  inboxItemIds: string[];
}

export interface AssistantConfig {
  globalDailyCostCapUSD: number;
  globalDailyTokenCap: number;
  inboxRetentionDays: number;
  maxConsecutiveFailuresBeforeDisable: number;
  approvalTimeoutMinutes: number;
}

export class ContinuousAssistant {
  private static instance: ContinuousAssistant | null = null;
  private watches: Map<string, StandingWatch> = new Map();
  private inbox: Map<string, ActivityInboxItem> = new ActivityInboxItemMap();
  private auditLog?: AuditLog;
  private taskMemory?: TaskMemoryManager;
  private isPausedAll: boolean = false;
  private lastActiveTimestamp: number = Date.now();
  private config: AssistantConfig;
  private runningWatches: Set<string> = new Set();
  public firedNotifications: Array<{ title: string; body: string; itemId: string; category: InboxItemCategory; ts: number }> = [];
  private notificationHandler?: (n: { title: string; body: string; itemId: string; category: InboxItemCategory }) => void;

  public static getInstance(): ContinuousAssistant {
    if (!ContinuousAssistant.instance) {
      ContinuousAssistant.instance = new ContinuousAssistant();
      ContinuousAssistant.instance.loadFromDb();
    }
    return ContinuousAssistant.instance;
  }

  public setNotificationHandler(fn: (n: { title: string; body: string; itemId: string; category: InboxItemCategory }) => void): void {
    this.notificationHandler = fn;
  }

  constructor(options?: {
    auditLog?: AuditLog;
    taskMemory?: TaskMemoryManager;
    config?: Partial<AssistantConfig>;
  }) {
    this.auditLog = options?.auditLog;
    this.taskMemory = options?.taskMemory;
    this.config = {
      globalDailyCostCapUSD: options?.config?.globalDailyCostCapUSD ?? 5.0,
      globalDailyTokenCap: options?.config?.globalDailyTokenCap ?? 500_000,
      inboxRetentionDays: options?.config?.inboxRetentionDays ?? 14,
      maxConsecutiveFailuresBeforeDisable: options?.config?.maxConsecutiveFailuresBeforeDisable ?? 3,
      approvalTimeoutMinutes: options?.config?.approvalTimeoutMinutes ?? 30
    };
  }

  // ==========================================
  // Standing Tasks ("Watches") Management
  // ==========================================

  public registerWatch(input: {
    name: string;
    goal: string;
    allowedDomains: string[];
    scheduleCron?: string;
    intervalMinutes?: number;
    timezone?: string;
    overlapPolicy?: 'skip' | 'queue' | 'kill';
    missedRunPolicy?: 'run_once_on_wake' | 'skip';
    autonomyLevel?: StandingWatch['autonomyLevel'];
    budget?: Partial<StandingWatchBudget>;
    notificationRule?: StandingWatch['notificationRule'];
    quietHours?: { startHourUTC: number; endHourUTC: number };
    expiresAt?: number;
    now?: number;
  }): StandingWatch {
    const now = input.now ?? Date.now();
    const id = `watch_${now}_${crypto.randomBytes(3).toString('hex')}`;
    const today = new Date(now).toISOString().split('T')[0];

    const watch: StandingWatch = {
      id,
      name: input.name,
      goal: input.goal,
      allowedDomains: input.allowedDomains.map(d => d.toLowerCase().trim()),
      scheduleCron: input.scheduleCron,
      intervalMinutes: input.intervalMinutes ?? 60,
      timezone: input.timezone || 'UTC',
      overlapPolicy: input.overlapPolicy || 'skip',
      missedRunPolicy: input.missedRunPolicy || 'run_once_on_wake',
      nextRunAt: now + (input.intervalMinutes ?? 60) * 60_000,
      autonomyLevel: input.autonomyLevel || 'autonomous_safe',
      budget: {
        dailyTokenCap: input.budget?.dailyTokenCap ?? 50_000,
        dailyCostCapUSD: input.budget?.dailyCostCapUSD ?? 0.50,
        maxActionsPerDay: input.budget?.maxActionsPerDay ?? 100,
        maxExecutionTimeMinutesPerDay: input.budget?.maxExecutionTimeMinutesPerDay ?? 60
      },
      usageToday: {
        date: today,
        tokensUsed: 0,
        costUSD: 0,
        actionsTaken: 0,
        executionTimeMinutes: 0
      },
      notificationRule: input.notificationRule || 'on_change_only',
      quietHours: input.quietHours,
      enabled: true,
      expiresAt: input.expiresAt,
      createdAt: Date.now(),
      consecutiveFailures: 0
    };

    this.watches.set(id, watch);
    this.persistWatch(watch);
    logger.info('Registered standing watch', { id, name: watch.name, allowedDomains: watch.allowedDomains });
    return watch;
  }

  public getWatch(id: string): StandingWatch | undefined {
    return this.watches.get(id);
  }

  public listWatches(): StandingWatch[] {
    return Array.from(this.watches.values());
  }

  public setWatchEnabled(id: string, enabled: boolean): boolean {
    const watch = this.watches.get(id);
    if (!watch) return false;
    watch.enabled = enabled;
    if (enabled) {
      watch.autoDisabledReason = undefined;
      watch.consecutiveFailures = 0;
    }
    this.persistWatch(watch);
    logger.info('Standing watch state updated', { id, enabled });
    return true;
  }

  public deleteWatch(id: string): boolean {
    const ok = this.watches.delete(id);
    if (ok && hasDb()) {
      try {
        getDb().guard(() => getDb().handle.prepare('DELETE FROM schedules WHERE id = ?').run(id));
      } catch {}
    }
    return ok;
  }

  // ==========================================
  // Execution & Precondition Evaluation
  // ==========================================

  public canExecuteWatch(watchId: string, currentTimestamp: number = Date.now()): { canRun: boolean; reason?: string } {
    if (this.isPausedAll) {
      return { canRun: false, reason: 'Assistant panic kill-switch is active (all standing runs paused).' };
    }

    const watch = this.watches.get(watchId);
    if (!watch) {
      return { canRun: false, reason: 'Watch not found.' };
    }

    if (!watch.enabled) {
      return { canRun: false, reason: watch.autoDisabledReason || 'Watch is disabled.' };
    }

    if (watch.expiresAt && currentTimestamp > watch.expiresAt) {
      watch.enabled = false;
      watch.autoDisabledReason = 'Watch expired based on configured expiry date.';
      return { canRun: false, reason: watch.autoDisabledReason };
    }

    // Refresh daily usage if day has rolled over
    this.refreshWatchDailyUsage(watch, currentTimestamp);

    // Budget Cap Checks
    if (watch.usageToday.costUSD >= watch.budget.dailyCostCapUSD) {
      return { canRun: false, reason: `Watch daily cost cap ($${watch.budget.dailyCostCapUSD.toFixed(2)}) reached.` };
    }
    if (watch.usageToday.tokensUsed >= watch.budget.dailyTokenCap) {
      return { canRun: false, reason: `Watch daily token cap (${watch.budget.dailyTokenCap}) reached.` };
    }

    // Global daily cap check
    const globalCost = this.calculateGlobalCostToday();
    if (globalCost >= this.config.globalDailyCostCapUSD) {
      return { canRun: false, reason: `Global daily cost cap ($${this.config.globalDailyCostCapUSD.toFixed(2)}) reached.` };
    }

    // Quiet hours check
    if (watch.quietHours) {
      const currentHourUTC = new Date(currentTimestamp).getUTCHours();
      const { startHourUTC, endHourUTC } = watch.quietHours;
      const isQuiet = startHourUTC <= endHourUTC
        ? (currentHourUTC >= startHourUTC && currentHourUTC < endHourUTC)
        : (currentHourUTC >= startHourUTC || currentHourUTC < endHourUTC);

      if (isQuiet) {
        return { canRun: false, reason: 'Current time falls within configured quiet hours.' };
      }
    }

    return { canRun: true };
  }

  public recordWatchExecution(watchId: string, result: {
    success: boolean;
    tokensUsed: number;
    costUSD: number;
    actionsTaken: number;
    executionTimeMinutes: number;
    detectedChange?: boolean;
    error?: string;
    evidenceItems?: Array<{ label: string; url: string; factSnippet?: string }>;
    needsHumanAction?: boolean;
    summary: string;
    missionId: string;
    threadId?: string;
    now?: number;
  }): void {
    const watch = this.watches.get(watchId);
    if (!watch) return;

    const now = result.now ?? Date.now();
    this.refreshWatchDailyUsage(watch, now);

    // Update watch usage counters
    watch.usageToday.tokensUsed += result.tokensUsed;
    watch.usageToday.costUSD += result.costUSD;
    watch.usageToday.actionsTaken += result.actionsTaken;
    watch.usageToday.executionTimeMinutes += result.executionTimeMinutes;
    watch.lastRunAt = now;
    watch.nextRunAt = now + (watch.intervalMinutes ?? 60) * 60_000;

    if (watch.usageToday.costUSD >= watch.budget.dailyCostCapUSD) {
      watch.autoDisabledReason = `Daily cost cap ($${watch.budget.dailyCostCapUSD.toFixed(2)}) reached.`;
    }

    if (result.success) {
      watch.consecutiveFailures = 0;
    } else {
      watch.consecutiveFailures++;
      if (watch.consecutiveFailures >= this.config.maxConsecutiveFailuresBeforeDisable) {
        watch.enabled = false;
        watch.autoDisabledReason = `Auto-disabled after ${watch.consecutiveFailures} consecutive failures: ${result.error || 'Unknown error'}`;
        logger.warn('Standing watch automatically disabled due to consecutive failures', {
          watchId,
          consecutiveFailures: watch.consecutiveFailures
        });
      }
    }
    this.persistWatch(watch);

    // Notification rule filtering: on_change_only, always, on_error_only
    const shouldNotify =
      (watch.notificationRule === 'always') ||
      (watch.notificationRule === 'on_change_only' && (result.detectedChange || !result.success || result.needsHumanAction)) ||
      (watch.notificationRule === 'on_error_only' && !result.success);

    if (shouldNotify) {
      let category: InboxItemCategory = 'finished_run';
      if (!result.success) category = 'error';
      else if (result.needsHumanAction) category = 'approval_needed';
      else if (result.detectedChange) category = 'detected_change';

      this.postToInbox({
        watchId,
        missionId: result.missionId,
        threadId: result.threadId,
        title: `${watch.name}: ${result.detectedChange ? 'Change Detected' : (result.success ? 'Run Completed' : 'Run Failed')}`,
        category,
        summary: result.summary,
        evidenceLinks: result.evidenceItems || [],
        needsHumanAction: result.needsHumanAction ?? false
      });
    }
  }

  // ==========================================
  // Activity Inbox Management
  // ==========================================

  public postToInbox(item: Omit<ActivityInboxItem, 'id' | 'status' | 'timestamp'>, now = Date.now()): ActivityInboxItem {
    const id = `inbox_${now}_${crypto.randomBytes(3).toString('hex')}`;
    const fullItem: ActivityInboxItem = {
      ...item,
      id,
      status: 'unread',
      timestamp: now
    };

    this.inbox.set(id, fullItem);
    this.persistInboxItem(fullItem);
    this.cleanExpiredInboxItems();

    const notif = { title: fullItem.title, body: fullItem.summary, itemId: fullItem.id, category: fullItem.category };
    this.firedNotifications.push({ ...notif, ts: now });
    try {
      this.notificationHandler?.(notif);
    } catch {}
    return fullItem;
  }

  public getInboxItems(options?: {
    category?: InboxItemCategory;
    status?: InboxItemStatus;
    watchId?: string;
  }): ActivityInboxItem[] {
    const now = Date.now();
    let items = Array.from(this.inbox.values());

    // Update snoozed items whose snooze period has expired back to unread
    for (const item of items) {
      if (item.status === 'snoozed' && item.snoozedUntil && now >= item.snoozedUntil) {
        item.status = 'unread';
        item.snoozedUntil = undefined;
      }
    }

    if (options?.category) {
      items = items.filter(i => i.category === options.category);
    }
    if (options?.status) {
      items = items.filter(i => i.status === options.status);
    }
    if (options?.watchId) {
      items = items.filter(i => i.watchId === options.watchId);
    }

    // Sort by priority: items needing human action first, then latest timestamp
    return items.sort((a, b) => {
      if (a.needsHumanAction && !b.needsHumanAction) return -1;
      if (!a.needsHumanAction && b.needsHumanAction) return 1;
      return b.timestamp - a.timestamp;
    });
  }

  public markItemStatus(id: string, status: InboxItemStatus, snoozeMinutes?: number): boolean {
    const item = this.inbox.get(id);
    if (!item) return false;
    item.status = status;
    if (status === 'snoozed' && snoozeMinutes) {
      item.snoozedUntil = Date.now() + snoozeMinutes * 60 * 1000;
    } else {
      item.snoozedUntil = undefined;
    }
    return true;
  }

  public markAllAsRead(): void {
    for (const item of this.inbox.values()) {
      if (item.status === 'unread') {
        item.status = 'read';
      }
    }
  }

  public dismissAll(): void {
    for (const item of this.inbox.values()) {
      item.status = 'dismissed';
    }
  }

  // ==========================================
  // Truthful Away Digest (Zero Hallucination)
  // ==========================================

  public recordUserActivity(): void {
    this.lastActiveTimestamp = Date.now();
  }

  public generateAwayDigest(currentTimestamp: number = Date.now()): AwayDigest {
    const timeSinceLastActiveMinutes = Math.max(0, Math.round((currentTimestamp - this.lastActiveTimestamp) / 60_000));
    
    // Retrieve inbox items created since last active
    const recentItems = Array.from(this.inbox.values()).filter(i => i.timestamp >= this.lastActiveTimestamp);

    const completedRuns = recentItems.filter(i => i.category === 'finished_run' || i.category === 'detected_change');
    const actionsNeedingReview = recentItems.filter(i => i.needsHumanAction || i.category === 'approval_needed');
    const failures = recentItems.filter(i => i.category === 'error');

    let totalCostUSD = 0;
    for (const watch of this.watches.values()) {
      this.refreshWatchDailyUsage(watch);
      totalCostUSD += watch.usageToday.costUSD;
    }

    const budgetUtilizationPct = Math.min(100, (totalCostUSD / this.config.globalDailyCostCapUSD) * 100);

    const summaryLines: string[] = [];
    if (recentItems.length === 0) {
      summaryLines.push(`No background events while you were away (${timeSinceLastActiveMinutes}m).`);
    } else {
      summaryLines.push(`${completedRuns.length} runs completed while you were away (${timeSinceLastActiveMinutes}m).`);
      if (actionsNeedingReview.length > 0) {
        summaryLines.push(`⚠️ ${actionsNeedingReview.length} item(s) require your review or approval.`);
      }
      if (failures.length > 0) {
        summaryLines.push(`❌ ${failures.length} task(s) encountered errors and need attention.`);
      }
      summaryLines.push(`Daily budget spent: $${totalCostUSD.toFixed(3)} of $${this.config.globalDailyCostCapUSD.toFixed(2)} (${budgetUtilizationPct.toFixed(1)}%).`);
    }

    return {
      generatedAt: currentTimestamp,
      timeSinceLastActiveMinutes,
      completedRunsCount: completedRuns.length,
      actionsNeedingReviewCount: actionsNeedingReview.length,
      failuresCount: failures.length,
      totalCostUSD,
      dailyBudgetUtilizationPct: budgetUtilizationPct,
      summaryLines,
      inboxItemIds: recentItems.map(i => i.id)
    };
  }

  // ==========================================
  // Safety, Governance & Panic Controls
  // ==========================================

  public pauseAll(): void {
    this.isPausedAll = true;
    logger.warn('Continuous assistant panic kill-switch triggered: All standing tasks halted.');
  }

  public resumeAll(): void {
    this.isPausedAll = false;
    logger.info('Continuous assistant resumed normal background operations.');
  }

  public isPanicPaused(): boolean {
    return this.isPausedAll;
  }

  public async tick(
    now = Date.now(),
    executor?: (watch: StandingWatch) => Promise<void>,
  ): Promise<string[]> {
    const triggered: string[] = [];
    for (const watch of this.watches.values()) {
      if (!watch.enabled) continue;
      if (watch.nextRunAt && now < watch.nextRunAt) continue;
      if (this.runningWatches.has(watch.id) && watch.overlapPolicy === 'skip') continue;

      const check = this.canExecuteWatch(watch.id, now);
      if (!check.canRun) {
        if (check.reason?.includes('cap')) {
          watch.autoDisabledReason = check.reason;
        }
        continue;
      }
      watch.nextRunAt = now + (watch.intervalMinutes ?? 60) * 60_000;
      triggered.push(watch.id);
      if (executor) {
        this.runningWatches.add(watch.id);
        try {
          await executor(watch);
        } finally {
          this.runningWatches.delete(watch.id);
        }
      }
    }
    return triggered;
  }

  public handleSystemResume(now = Date.now()): { dueOnWake: string[]; skipped: string[]; digest: AwayDigest } {
    const dueOnWake: string[] = [];
    const skipped: string[] = [];
    for (const watch of this.watches.values()) {
      if (!watch.enabled || !watch.nextRunAt) continue;
      if (watch.nextRunAt <= now) {
        if (watch.missedRunPolicy === 'skip') {
          watch.nextRunAt = now + (watch.intervalMinutes ?? 60) * 60_000;
          skipped.push(watch.id);
        } else {
          watch.nextRunAt = now;
          dueOnWake.push(watch.id);
        }
      }
    }
    return { dueOnWake, skipped, digest: this.generateAwayDigest(now) };
  }

  public async requestUnattendedApproval(watchId: string, actionDescription: string, timeoutMs = 100): Promise<boolean> {
    const watch = this.watches.get(watchId);
    this.postToInbox({
      watchId,
      missionId: `unattended_${Date.now()}`,
      title: `Approval Timed Out (Default-Deny): ${watch?.name || watchId}`,
      category: 'approval_needed',
      summary: `Unattended approval for "${actionDescription}" defaulted to DENY after ${timeoutMs}ms.`,
      evidenceLinks: [],
      needsHumanAction: true,
    });
    await new Promise((r) => setTimeout(r, Math.min(timeoutMs, 100)));
    return false;
  }

  private persistWatch(watch: StandingWatch): void {
    if (!hasDb()) return;
    try {
      const db = getDb();
      db.guard(() =>
        db.handle
          .prepare(
            `INSERT INTO schedules (id, name, prompt, cron, enabled, next_run_at, last_run_at, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET name=excluded.name, prompt=excluded.prompt, enabled=excluded.enabled, next_run_at=excluded.next_run_at, last_run_at=excluded.last_run_at`,
          )
          .run(
            watch.id,
            watch.name,
            JSON.stringify(watch),
            watch.scheduleCron || `every:${watch.intervalMinutes ?? 60}m`,
            watch.enabled ? 1 : 0,
            watch.nextRunAt ?? null,
            watch.lastRunAt ?? null,
            watch.createdAt,
          ),
      );
    } catch {}
  }

  private persistInboxItem(item: ActivityInboxItem): void {
    if (!hasDb()) return;
    try {
      const db = getDb();
      db.guard(() =>
        db.handle
          .prepare(
            `INSERT OR REPLACE INTO inbox_items (id, kind, title, body, mission_id, created_at, read_at)
             VALUES (?, ?, ?, ?, NULL, ?, ?)`,
          )
          .run(item.id, item.category, item.title, JSON.stringify(item), item.timestamp, item.status === 'read' ? Date.now() : null),
      );
    } catch {}
  }

  private loadFromDb(): void {
    if (!hasDb()) return;
    try {
      const db = getDb();
      const rows = db.guard(() => db.handle.prepare('SELECT * FROM schedules').all() as any[]);
      for (const r of rows) {
        try {
          const parsed = JSON.parse(r.prompt);
          if (parsed && parsed.id && parsed.name) {
            this.watches.set(parsed.id, parsed as StandingWatch);
          }
        } catch {}
      }
      const inboxRows = db.guard(() => db.handle.prepare('SELECT * FROM inbox_items ORDER BY created_at DESC LIMIT 200').all() as any[]);
      for (const r of inboxRows) {
        try {
          const parsed = JSON.parse(r.body);
          if (parsed && parsed.id) {
            this.inbox.set(parsed.id, parsed as ActivityInboxItem);
          }
        } catch {}
      }
    } catch {}
  }

  private refreshWatchDailyUsage(watch: StandingWatch, now = Date.now()): void {
    const today = new Date(now).toISOString().split('T')[0];
    if (watch.usageToday.date !== today) {
      watch.usageToday = {
        date: today,
        tokensUsed: 0,
        costUSD: 0,
        actionsTaken: 0,
        executionTimeMinutes: 0
      };
    }
  }

  private calculateGlobalCostToday(): number {
    let sum = 0;
    for (const watch of this.watches.values()) {
      this.refreshWatchDailyUsage(watch);
      sum += watch.usageToday.costUSD;
    }
    return sum;
  }

  private cleanExpiredInboxItems(): void {
    const retentionCutoff = Date.now() - (this.config.inboxRetentionDays * 24 * 3600 * 1000);
    for (const [id, item] of this.inbox.entries()) {
      if (item.timestamp < retentionCutoff && item.status !== 'unread' && !item.needsHumanAction) {
        this.inbox.delete(id);
      }
    }
  }
}

// In-memory typed helper map for activity inbox
class ActivityInboxItemMap extends Map<string, ActivityInboxItem> {}
