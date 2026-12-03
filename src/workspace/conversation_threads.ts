/**
 * Project Aegis - Mission Conversation Threads & Branching
 * Implements: Issue #244 [WSP-04] Persistent threads, messages, FTS5 search,
 * compact carry-over, evidence reuse, forking & comparison, scope-widening detection,
 * and secret-redacted export.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { getAppPaths } from '../infrastructure/paths.js';
import { rootLogger } from '../infrastructure/logger.js';
import { getDb, hasDb } from '../infrastructure/db.js';
import {
  ThreadsRepo,
  type ThreadRow,
  type ThreadMessageRow,
  type ThreadStatus,
  type ThreadMessageKind,
} from '../infrastructure/repos/threads_repo.js';

const logger = rootLogger.child('conversation-threads');

export type { ThreadStatus, ThreadMessageKind, ThreadMessageRow, ThreadRow };

export interface ThreadMissionItem {
  missionId: string;
  prompt: string;
  result?: string;
  status: string;
  timestamp: string;
  evidence?: string[];
  allowedDomains?: string[];
  budgetUSD?: number;
  autonomy?: 'ask_always' | 'ask_risky' | 'unattended';
}

export interface ConversationThread {
  id: string;
  title: string;
  parentThreadId?: string;
  pinned: boolean;
  status: ThreadStatus;
  missions: ThreadMissionItem[];
  messages: ThreadMessageRow[];
  createdAt: string;
  updatedAt: string;
}

export interface CarryOverBundle {
  threadId: string;
  summaryText: string;
  evidenceItems: Array<{ text: string; retrievedAt: string; stale: boolean }>;
  lastUrl?: string;
  editableText: string;
  previousScope: {
    allowedDomains: string[];
    budgetUSD?: number;
    autonomy: 'ask_always' | 'ask_risky' | 'unattended';
  };
}

export interface ScopeWideningResult {
  widened: boolean;
  reasons: string[];
  requiresFreshApproval: boolean;
}

export interface BranchComparison {
  threadA: { id: string; title: string; status: ThreadStatus; messageCount: number; latestSummary: string; evidenceCount: number };
  threadB: { id: string; title: string; status: ThreadStatus; messageCount: number; latestSummary: string; evidenceCount: number };
  divergedAtSeq: number;
}

const STALE_EVIDENCE_MS = 7 * 24 * 60 * 60 * 1000;

function redactSecretsForExport(text: string): string {
  return text
    .replace(/\b(sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g, '[REDACTED_SECRET]')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]{12,}/gi, '$1[REDACTED_TOKEN]')
    .replace(/([a-zA-Z0-9._-]*(?:api_key|token|password|secret)[a-zA-Z0-9._-]*\s*[:=]\s*)[^\s,;]+/gi, '$1[REDACTED]');
}

const AUTONOMY_RANK: Record<'ask_always' | 'ask_risky' | 'unattended', number> = {
  ask_always: 1,
  ask_risky: 2,
  unattended: 3,
};

export class ThreadManager {
  private static instance: ThreadManager | null = null;
  private threadsDir: string | null = null;
  private inMemoryThreads: Map<string, ConversationThread> = new Map();

  private constructor() {
    try {
      const paths = getAppPaths();
      this.threadsDir = path.join(paths.userData, 'threads');
      if (!fs.existsSync(this.threadsDir)) {
        fs.mkdirSync(this.threadsDir, { recursive: true });
      }
    } catch {
      this.threadsDir = null;
    }
  }

  public static getInstance(): ThreadManager {
    if (!ThreadManager.instance) {
      ThreadManager.instance = new ThreadManager();
    }
    return ThreadManager.instance;
  }

  public resetForTests(): void {
    this.inMemoryThreads.clear();
  }

  private getRepo(): ThreadsRepo | null {
    return hasDb() ? new ThreadsRepo(getDb()) : null;
  }

  private hydrateFromRow(row: ThreadRow, repo: ThreadsRepo): ConversationThread {
    const messages = repo.getMessages(row.id);
    const missions: ThreadMissionItem[] = [];
    for (const m of messages) {
      if (m.missionId && (m.kind === 'agent_summary' || m.kind === 'user')) {
        const existing = missions.find((x) => x.missionId === m.missionId);
        if (!existing) {
          missions.push({
            missionId: m.missionId,
            prompt: m.kind === 'user' ? m.content : String(m.meta?.prompt || ''),
            result: m.kind === 'agent_summary' ? m.content : undefined,
            status: String(m.meta?.status || row.status || 'finished'),
            timestamp: new Date(m.ts).toISOString(),
            evidence: Array.isArray(m.meta?.evidence) ? (m.meta!.evidence as string[]) : undefined,
            allowedDomains: Array.isArray(m.meta?.allowedDomains) ? (m.meta!.allowedDomains as string[]) : undefined,
            budgetUSD: typeof m.meta?.budgetUSD === 'number' ? m.meta!.budgetUSD : undefined,
            autonomy: m.meta?.autonomy as any,
          });
        } else if (m.kind === 'agent_summary') {
          existing.result = m.content;
          existing.status = String(m.meta?.status || existing.status);
          if (Array.isArray(m.meta?.evidence)) existing.evidence = m.meta!.evidence as string[];
        }
      }
    }
    return {
      id: row.id,
      title: row.title,
      parentThreadId: row.parentId,
      pinned: row.pinned,
      status: row.status,
      missions,
      messages,
      createdAt: new Date(row.createdAt).toISOString(),
      updatedAt: new Date(row.updatedAt).toISOString(),
    };
  }

  public createThread(title: string, parentThreadId?: string): ConversationThread {
    const repo = this.getRepo();
    if (repo) {
      const row = repo.create(title, parentThreadId);
      const t = this.hydrateFromRow(row, repo);
      logger.info('Conversation thread created', { id: t.id, title });
      return t;
    }

    const now = new Date().toISOString();
    const thread: ConversationThread = {
      id: `th_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      title,
      parentThreadId,
      pinned: false,
      status: 'idle',
      missions: [],
      messages: [],
      createdAt: now,
      updatedAt: now,
    };
    this.inMemoryThreads.set(thread.id, thread);
    this.saveThread(thread);
    logger.info('Conversation thread created', { id: thread.id, title });
    return thread;
  }

  public renameThread(id: string, title: string): boolean {
    const repo = this.getRepo();
    if (repo) return repo.rename(id, title);
    const t = this.getThread(id);
    if (!t) return false;
    t.title = title;
    t.updatedAt = new Date().toISOString();
    this.saveThread(t);
    return true;
  }

  public pinThread(id: string, pinned: boolean): boolean {
    const repo = this.getRepo();
    if (repo) return repo.setPinned(id, pinned);
    const t = this.getThread(id);
    if (!t) return false;
    t.pinned = pinned;
    t.updatedAt = new Date().toISOString();
    this.saveThread(t);
    return true;
  }

  public setThreadStatus(id: string, status: ThreadStatus): boolean {
    const repo = this.getRepo();
    if (repo) return repo.setStatus(id, status);
    const t = this.getThread(id);
    if (!t) return false;
    t.status = status;
    t.updatedAt = new Date().toISOString();
    this.saveThread(t);
    return true;
  }

  public addMessage(
    threadId: string,
    msg: {
      kind: ThreadMessageKind;
      role: string;
      content: string;
      provenance?: string;
      missionId?: string;
      eventRange?: string;
      meta?: Record<string, unknown>;
    },
  ): ThreadMessageRow | undefined {
    const repo = this.getRepo();
    if (repo) {
      return repo.addMessage(threadId, msg);
    }
    const t = this.getThread(threadId);
    if (!t) return undefined;
    const seq = t.messages.length + 1;
    const row: ThreadMessageRow = {
      id: `msg_${Date.now()}_${seq}`,
      threadId,
      seq,
      kind: msg.kind,
      role: msg.role,
      content: msg.content,
      provenance: msg.provenance,
      missionId: msg.missionId,
      eventRange: msg.eventRange,
      ts: Date.now(),
      meta: msg.meta,
    };
    t.messages.push(row);
    t.updatedAt = new Date().toISOString();
    this.saveThread(t);
    return row;
  }

  public forkThread(sourceThreadId: string, title?: string, upToSeq?: number): ConversationThread | undefined {
    const repo = this.getRepo();
    if (repo) {
      const forkedRow = repo.fork(sourceThreadId, title, upToSeq);
      if (!forkedRow) return undefined;
      logger.info('Forked conversation thread', { from: sourceThreadId, to: forkedRow.id, upToSeq });
      return this.hydrateFromRow(forkedRow, repo);
    }

    const source = this.getThread(sourceThreadId);
    if (!source) return undefined;

    const forked = this.createThread(title || `Fork of ${source.title}`, source.id);
    forked.missions = [...source.missions];
    forked.messages = (upToSeq !== undefined ? source.messages.filter((m) => m.seq <= upToSeq) : source.messages).map(
      (m) => ({ ...m, threadId: forked.id }),
    );
    this.saveThread(forked);
    logger.info('Forked conversation thread', { from: source.id, to: forked.id });
    return forked;
  }

  public addMissionToThread(threadId: string, item: ThreadMissionItem): void {
    const repo = this.getRepo();
    if (repo) {
      repo.addMessage(threadId, {
        kind: item.result ? 'agent_summary' : 'user',
        role: item.result ? 'assistant' : 'user',
        content: item.result || item.prompt,
        missionId: item.missionId,
        meta: {
          prompt: item.prompt,
          status: item.status,
          evidence: item.evidence,
          allowedDomains: item.allowedDomains,
          budgetUSD: item.budgetUSD,
          autonomy: item.autonomy,
        },
      });
      const st: ThreadStatus =
        item.status === 'failed'
          ? 'failed'
          : item.status === 'waiting_user' || item.status === 'waiting_approval'
            ? 'needs_you'
            : item.status === 'running'
              ? 'running'
              : 'finished';
      repo.setStatus(threadId, st);
      return;
    }

    const thread = this.getThread(threadId);
    if (!thread) return;
    thread.missions.push(item);
    this.addMessage(threadId, {
      kind: item.result ? 'agent_summary' : 'user',
      role: item.result ? 'assistant' : 'user',
      content: item.result || item.prompt,
      missionId: item.missionId,
      meta: {
        prompt: item.prompt,
        status: item.status,
        evidence: item.evidence,
        allowedDomains: item.allowedDomains,
        budgetUSD: item.budgetUSD,
        autonomy: item.autonomy,
      },
    });
    thread.updatedAt = new Date().toISOString();
    this.saveThread(thread);
  }

  public getThread(id: string): ConversationThread | undefined {
    const repo = this.getRepo();
    if (repo) {
      const row = repo.get(id);
      return row ? this.hydrateFromRow(row, repo) : undefined;
    }

    if (this.inMemoryThreads.has(id)) {
      return this.inMemoryThreads.get(id);
    }

    if (this.threadsDir) {
      const filePath = path.join(this.threadsDir, `${id}.json`);
      if (fs.existsSync(filePath)) {
        try {
          const raw = fs.readFileSync(filePath, 'utf-8');
          const t = JSON.parse(raw) as ConversationThread;
          t.pinned = t.pinned ?? false;
          t.status = t.status ?? 'idle';
          t.messages = t.messages ?? [];
          this.inMemoryThreads.set(id, t);
          return t;
        } catch {
          return undefined;
        }
      }
    }
    return undefined;
  }

  public listThreads(query?: string, statusFilter?: string): ConversationThread[] {
    const repo = this.getRepo();
    if (repo) {
      return repo.list({ query, status: statusFilter }).map((r) => this.hydrateFromRow(r, repo));
    }

    if (this.threadsDir && fs.existsSync(this.threadsDir)) {
      const files = fs.readdirSync(this.threadsDir).filter((f) => f.endsWith('.json'));
      for (const file of files) {
        const id = file.replace('.json', '');
        if (!this.inMemoryThreads.has(id)) {
          this.getThread(id);
        }
      }
    }

    let list = Array.from(this.inMemoryThreads.values());
    if (statusFilter && statusFilter !== 'all') {
      list = list.filter((t) => t.status === statusFilter);
    }
    if (query && query.trim()) {
      const q = query.trim().toLowerCase();
      list = list.filter(
        (t) =>
          t.title.toLowerCase().includes(q) ||
          t.messages.some((m) => m.content.toLowerCase().includes(q)) ||
          t.missions.some((m) => m.prompt.toLowerCase().includes(q) || (m.result || '').toLowerCase().includes(q)),
      );
    }
    return list.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    });
  }

  /**
   * Real deletion: removes thread + messages + FTS entries + mission frame/event directories.
   */
  public deleteThread(id: string): boolean {
    const repo = this.getRepo();
    let missionIds: string[] = [];
    let deleted = false;

    if (repo) {
      const res = repo.delete(id);
      deleted = res.deleted;
      missionIds = res.missionIds;
    } else {
      const t = this.getThread(id);
      if (t) {
        missionIds = t.missions.map((m) => m.missionId).filter(Boolean);
        deleted = this.inMemoryThreads.delete(id);
        if (this.threadsDir) {
          const p = path.join(this.threadsDir, `${id}.json`);
          if (fs.existsSync(p)) fs.unlinkSync(p);
        }
      }
    }

    if (deleted && missionIds.length > 0) {
      try {
        const paths = getAppPaths();
        for (const mid of missionIds) {
          const mDir = path.join(paths.userData, 'missions', mid);
          if (fs.existsSync(mDir)) {
            fs.rmSync(mDir, { recursive: true, force: true });
          }
        }
      } catch {
        // Ignore if app paths unavailable in unit test
      }
    }
    return deleted;
  }

  /**
   * Builds a compact carry-over summary + stored evidence for follow-up or refinement missions.
   */
  public buildCarryOver(threadId: string, reuseEvidence = true): CarryOverBundle | null {
    const thread = this.getThread(threadId);
    if (!thread) return null;

    const now = Date.now();
    const summaries = thread.messages
      .filter((m) => m.kind === 'agent_summary')
      .slice(-3);
    const latestSummary = summaries[summaries.length - 1];
    const evidenceItems: Array<{ text: string; retrievedAt: string; stale: boolean }> = [];
    let lastUrl: string | undefined;

    for (const m of thread.messages) {
      if (Array.isArray(m.meta?.evidence)) {
        const retrievedAt = new Date(m.ts).toISOString();
        const stale = now - m.ts > STALE_EVIDENCE_MS;
        for (const ev of m.meta!.evidence as string[]) {
          evidenceItems.push({ text: ev, retrievedAt, stale });
        }
      }
      if (typeof m.meta?.lastUrl === 'string') {
        lastUrl = m.meta.lastUrl;
      }
    }

    const lastMission = thread.missions[thread.missions.length - 1];
    const previousScope = {
      allowedDomains: lastMission?.allowedDomains ?? [],
      budgetUSD: lastMission?.budgetUSD,
      autonomy: lastMission?.autonomy ?? ('ask_risky' as const),
    };

    const summaryLines = summaries.map((s) => `- ${s.content.slice(0, 400)}`);
    const evLines = reuseEvidence
      ? evidenceItems.slice(-12).map((e) => `- [${e.retrievedAt}${e.stale ? ' STALE' : ''}] ${e.text}`)
      : [];

    const parts: string[] = [];
    if (summaryLines.length > 0) {
      parts.push(`Previous Thread Summary:\n${summaryLines.join('\n')}`);
    }
    if (evLines.length > 0) {
      parts.push(`Stored Evidence (reuse without re-crawling unless new data is requested):\n${evLines.join('\n')}`);
    }
    if (!latestSummary && thread.missions.length > 0) {
      parts.push(`Last Mission: ${lastMission.prompt} (${lastMission.status})`);
    }

    return {
      threadId,
      summaryText: latestSummary?.content || '',
      evidenceItems,
      lastUrl,
      editableText: parts.join('\n\n'),
      previousScope,
    };
  }

  /**
   * Scope rule: a follow-up that widens origins, spend cap, or autonomy must re-run policy & request fresh approval.
   */
  public static detectScopeWidening(
    previous: { allowedDomains?: string[]; budgetUSD?: number; autonomy?: 'ask_always' | 'ask_risky' | 'unattended' },
    next: { allowedDomains?: string[]; budgetUSD?: number; autonomy?: 'ask_always' | 'ask_risky' | 'unattended' },
  ): ScopeWideningResult {
    const reasons: string[] = [];
    const prevDomains = new Set((previous.allowedDomains || []).map((d) => d.toLowerCase().trim()).filter(Boolean));
    const nextDomains = (next.allowedDomains || []).map((d) => d.toLowerCase().trim()).filter(Boolean);

    if (prevDomains.size > 0) {
      if (nextDomains.length === 0) {
        reasons.push('Allowed domains widened from restricted list to unrestricted.');
      } else {
        const added = nextDomains.filter((d) => !prevDomains.has(d));
        if (added.length > 0) {
          reasons.push(`Added new allowed domain(s): ${added.join(', ')}`);
        }
      }
    }

    if (typeof previous.budgetUSD === 'number') {
      if (next.budgetUSD === undefined || next.budgetUSD > previous.budgetUSD) {
        reasons.push(`Spend cap widened from $${previous.budgetUSD} to ${next.budgetUSD !== undefined ? `$${next.budgetUSD}` : 'unlimited'}.`);
      }
    }

    const prevRank = AUTONOMY_RANK[previous.autonomy ?? 'ask_risky'];
    const nextRank = AUTONOMY_RANK[next.autonomy ?? 'ask_risky'];
    if (nextRank > prevRank) {
      reasons.push(`Autonomy elevated from ${previous.autonomy ?? 'ask_risky'} to ${next.autonomy}.`);
    }

    return {
      widened: reasons.length > 0,
      reasons,
      requiresFreshApproval: reasons.length > 0,
    };
  }

  public compareBranches(threadIdA: string, threadIdB: string): BranchComparison | null {
    const a = this.getThread(threadIdA);
    const b = this.getThread(threadIdB);
    if (!a || !b) return null;

    let divergedAtSeq = 0;
    const minLen = Math.min(a.messages.length, b.messages.length);
    for (let i = 0; i < minLen; i++) {
      if (a.messages[i].content === b.messages[i].content && a.messages[i].kind === b.messages[i].kind) {
        divergedAtSeq = a.messages[i].seq;
      } else {
        break;
      }
    }

    const latestA = [...a.messages].reverse().find((m) => m.kind === 'agent_summary')?.content || '(no result yet)';
    const latestB = [...b.messages].reverse().find((m) => m.kind === 'agent_summary')?.content || '(no result yet)';
    const evA = a.messages.reduce((n, m) => n + (Array.isArray(m.meta?.evidence) ? m.meta!.evidence.length : 0), 0);
    const evB = b.messages.reduce((n, m) => n + (Array.isArray(m.meta?.evidence) ? m.meta!.evidence.length : 0), 0);

    return {
      threadA: { id: a.id, title: a.title, status: a.status, messageCount: a.messages.length, latestSummary: latestA, evidenceCount: evA },
      threadB: { id: b.id, title: b.title, status: b.status, messageCount: b.messages.length, latestSummary: latestB, evidenceCount: evB },
      divergedAtSeq,
    };
  }

  public searchThreads(query: string): ConversationThread[] {
    return this.listThreads(query);
  }

  public exportThreadMarkdown(id: string): string {
    return this.exportThread(id, 'markdown');
  }

  public exportThread(id: string, format: 'markdown' | 'json' = 'markdown'): string {
    const thread = this.getThread(id);
    if (!thread) return '';

    if (format === 'json') {
      return redactSecretsForExport(JSON.stringify(thread, null, 2));
    }

    const lines: string[] = [
      `# Conversation Thread: ${thread.title}`,
      `ID: ${thread.id} | Status: ${thread.status}${thread.pinned ? ' | Pinned' : ''}`,
      thread.parentThreadId ? `Branched from: ${thread.parentThreadId}` : '',
      `Created: ${thread.createdAt}`,
      '',
    ].filter((l) => l !== undefined);

    if (thread.messages.length > 0) {
      for (const m of thread.messages) {
        lines.push(`### [${m.seq}] ${m.kind.toUpperCase()} (${m.role}) — ${new Date(m.ts).toISOString()}`);
        lines.push(m.content);
        if (m.provenance) lines.push(`> Provenance: ${m.provenance}`);
        lines.push('');
      }
    } else {
      for (const [i, m] of thread.missions.entries()) {
        lines.push(`## Mission ${i + 1} (${m.status}) - ${m.timestamp}`);
        lines.push(`**Prompt:** ${m.prompt}`);
        if (m.result) lines.push(`**Result:**\n${m.result}`);
        lines.push('');
      }
    }

    return redactSecretsForExport(lines.join('\n'));
  }

  private saveThread(thread: ConversationThread): void {
    if (!this.threadsDir) return;
    try {
      const filePath = path.join(this.threadsDir, `${thread.id}.json`);
      fs.writeFileSync(filePath, JSON.stringify(thread, null, 2), 'utf-8');
    } catch (err: any) {
      logger.warn('Failed to save conversation thread', { id: thread.id, error: err.message });
    }
  }
}
