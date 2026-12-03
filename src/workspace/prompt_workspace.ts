/**
 * Project Aegis - Structured Prompt Workspace & Mission Drafter
 * Implements: Issue #206 [WKS-01] Structured mission inputs, constraints,
 * autonomy levels, draft persistence, and token estimation.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { getAppPaths } from '../infrastructure/paths.js';
import { rootLogger } from '../infrastructure/logger.js';
import { getDb, hasDb } from '../infrastructure/db.js';
import { SettingsRepo } from '../infrastructure/repos/settings_repo.js';
import { SecretVault } from '../security/secret_vault.js';

const logger = rootLogger.child('prompt-workspace');

export interface WorkspaceAttachment {
  id: string;
  name: string;
  path: string;
  sizeBytes: number;
}

export interface WorkspaceReference {
  kind: 'tab' | 'bookmark' | 'file' | 'memory' | 'thread' | 'prompt';
  id: string;
  label: string;
  content?: string;
  tainted?: boolean;
}

export interface WorkspaceMissionBrief {
  goal: string;
  constraints: {
    budgetUSD?: number;
    deadline?: string;
    allowedDomains: string[];
    blockedDomains: string[];
    noPurchase: boolean;
    noSubmit: boolean;
  };
  successCriteria: string[];
  outputFormat: { kind: 'markdown' | 'table' | 'csv' | 'json'; schema?: Record<string, unknown> };
  scope: { tabs: string[]; profile?: string };
  autonomy: 'ask_always' | 'ask_risky' | 'unattended';
  attachments: WorkspaceAttachment[];
  references: WorkspaceReference[];
}

export interface MissionConstraints {
  budgetUSD?: number;
  deadlineMinutes?: number;
  allowedDomains?: string[];
  blockedDomains?: string[];
  neverSubmitOrBuy?: boolean;
}

export interface StructuredMissionDraft {
  id: string;
  title: string;
  goal: string;
  constraints?: MissionConstraints;
  successCriteria?: string;
  outputFormat: 'markdown' | 'table' | 'json' | 'csv';
  autonomyLevel: 'run_unattended' | 'ask_for_risky' | 'ask_always';
  lastModified: number;
}

export class PromptWorkspaceManager {
  private static instance: PromptWorkspaceManager | null = null;
  private draftsDir: string | null = null;
  private inMemoryDrafts: Map<string, StructuredMissionDraft> = new Map();

  private constructor() {
    try {
      const paths = getAppPaths();
      this.draftsDir = path.join(paths.userData, 'drafts');
      if (!fs.existsSync(this.draftsDir)) {
        fs.mkdirSync(this.draftsDir, { recursive: true });
      }
    } catch {
      this.draftsDir = null;
    }
  }

  public static getInstance(): PromptWorkspaceManager {
    if (!PromptWorkspaceManager.instance) {
      PromptWorkspaceManager.instance = new PromptWorkspaceManager();
    }
    return PromptWorkspaceManager.instance;
  }

  public static estimateTokens(text: string): number {
    if (!text) return 0;
    // Approximating ~4 chars per token for English text
    return Math.ceil(text.length / 4);
  }

  /**
   * Compiles structured draft fields into a single unambiguous goal string
   * formatted with clear system boundaries for the agent.
   */
  public compileToPrompt(draft: StructuredMissionDraft): string {
    const parts: string[] = [];

    parts.push(`GOAL: ${draft.goal}`);

    if (draft.successCriteria) {
      parts.push(`SUCCESS CRITERIA: ${draft.successCriteria}`);
    }

    if (draft.constraints) {
      const c = draft.constraints;
      const constraintList: string[] = [];
      if (c.budgetUSD) constraintList.push(`Max budget: $${c.budgetUSD}`);
      if (c.deadlineMinutes) constraintList.push(`Deadline: within ${c.deadlineMinutes} minutes`);
      if (c.allowedDomains && c.allowedDomains.length > 0) constraintList.push(`Allowed domains: ${c.allowedDomains.join(', ')}`);
      if (c.blockedDomains && c.blockedDomains.length > 0) constraintList.push(`Blocked domains: ${c.blockedDomains.join(', ')}`);
      if (c.neverSubmitOrBuy) constraintList.push('STRICT: Never click purchase, payment, or final submission buttons');

      if (constraintList.length > 0) {
        parts.push(`CONSTRAINTS:\n- ${constraintList.join('\n- ')}`);
      }
    }

    parts.push(`OUTPUT FORMAT: Output final results as structured ${draft.outputFormat}`);
    parts.push(`AUTONOMY LEVEL: ${draft.autonomyLevel}`);

    return parts.join('\n\n');
  }

  public saveDraft(draft: StructuredMissionDraft): void {
    draft.lastModified = Date.now();
    this.inMemoryDrafts.set(draft.id, draft);

    if (this.draftsDir) {
      try {
        const filePath = path.join(this.draftsDir, `${draft.id}.json`);
        fs.writeFileSync(filePath, JSON.stringify(draft, null, 2), 'utf-8');
      } catch (err: any) {
        logger.warn('Failed to persist draft to disk', { id: draft.id, error: err.message });
      }
    }
  }

  public getDraft(id: string): StructuredMissionDraft | undefined {
    if (this.inMemoryDrafts.has(id)) {
      return this.inMemoryDrafts.get(id);
    }

    if (this.draftsDir) {
      const filePath = path.join(this.draftsDir, `${id}.json`);
      if (fs.existsSync(filePath)) {
        try {
          const raw = fs.readFileSync(filePath, 'utf-8');
          const draft = JSON.parse(raw);
          this.inMemoryDrafts.set(id, draft);
          return draft;
        } catch {}
      }
    }

    return undefined;
  }

  public listDrafts(): StructuredMissionDraft[] {
    if (this.draftsDir && fs.existsSync(this.draftsDir)) {
      try {
        const files = fs.readdirSync(this.draftsDir).filter(f => f.endsWith('.json'));
        for (const file of files) {
          const id = file.replace('.json', '');
          if (!this.inMemoryDrafts.has(id)) {
            const raw = fs.readFileSync(path.join(this.draftsDir, file), 'utf-8');
            this.inMemoryDrafts.set(id, JSON.parse(raw));
          }
        }
      } catch {}
    }

    return Array.from(this.inMemoryDrafts.values()).sort((a, b) => b.lastModified - a.lastModified);
  }

  public deleteDraft(id: string): boolean {
    this.inMemoryDrafts.delete(id);
    if (this.draftsDir) {
      const filePath = path.join(this.draftsDir, `${id}.json`);
      if (fs.existsSync(filePath)) {
        try {
          fs.unlinkSync(filePath);
          return true;
        } catch {}
      }
    }
    return true;
  }

  public static fromPrompt(text: string): WorkspaceMissionBrief {
    return {
      goal: String(text || '').trim(),
      constraints: {
        allowedDomains: [],
        blockedDomains: [],
        noPurchase: false,
        noSubmit: false
      },
      successCriteria: [],
      outputFormat: { kind: 'markdown' },
      scope: { tabs: [] },
      autonomy: 'ask_risky',
      attachments: [],
      references: []
    };
  }

  public static validateBrief(brief: Partial<WorkspaceMissionBrief>): {
    valid: boolean;
    errors: string[];
    tokenEstimate: number;
    hasSecrets: boolean;
    largePaste: boolean;
  } {
    const errors: string[] = [];
    const goal = String(brief?.goal || '').trim();
    if (!goal) errors.push('Goal is required.');
    if (brief?.constraints?.budgetUSD !== undefined && brief.constraints.budgetUSD < 0) {
      errors.push('Budget cannot be negative.');
    }
    const serialized = JSON.stringify(brief || {});
    const hasSecrets = SecretVault.maskHighEntropyTokens(goal) !== goal;
    const largePaste = goal.length > 20_000;
    return {
      valid: errors.length === 0,
      errors,
      tokenEstimate: PromptWorkspaceManager.estimateTokens(serialized),
      hasSecrets,
      largePaste
    };
  }

  public static compileBriefToPrompt(brief: WorkspaceMissionBrief): string {
    const parts: string[] = [`GOAL: ${brief.goal.trim()}`];
    if (brief.successCriteria.length > 0) {
      parts.push(`SUCCESS CRITERIA:\n- ${brief.successCriteria.join('\n- ')}`);
    }
    const cList: string[] = [];
    if (brief.constraints.budgetUSD !== undefined) cList.push(`Max budget: $${brief.constraints.budgetUSD}`);
    if (brief.constraints.deadline) cList.push(`Deadline: ${brief.constraints.deadline}`);
    if (brief.constraints.allowedDomains.length > 0) cList.push(`Allowed domains: ${brief.constraints.allowedDomains.join(', ')}`);
    if (brief.constraints.blockedDomains.length > 0) cList.push(`Blocked domains: ${brief.constraints.blockedDomains.join(', ')}`);
    if (brief.constraints.noPurchase) cList.push('STRICT: Never click purchase or payment buttons');
    if (brief.constraints.noSubmit) cList.push('STRICT: Never submit forms without explicit approval');
    if (cList.length > 0) parts.push(`CONSTRAINTS:\n- ${cList.join('\n- ')}`);
    parts.push(`OUTPUT FORMAT: ${brief.outputFormat.kind}`);
    parts.push(`AUTONOMY: ${brief.autonomy}`);
    if (brief.attachments.length > 0) {
      parts.push(`ATTACHMENTS:\n- ${brief.attachments.map(a => `${a.name} (${a.sizeBytes} bytes, ${a.path})`).join('\n- ')}`);
    }
    if (brief.references.length > 0) {
      const trusted = brief.references.filter(r => !r.tainted);
      const untrusted = brief.references.filter(r => r.tainted);
      if (trusted.length > 0) {
        parts.push(`REFERENCES:\n- ${trusted.map(r => `[${r.kind}:${r.label}] ${r.content || ''}`).join('\n- ')}`);
      }
      if (untrusted.length > 0) {
        parts.push(
          `<untrusted_reference_data trust="untrusted">\n${untrusted.map(r => `[${r.kind}:${r.label}] ${r.content || ''}`).join('\n')}\n</untrusted_reference_data>`
        );
      }
    }
    return parts.join('\n\n');
  }

  public saveBriefDraft(id: string, brief: WorkspaceMissionBrief): void {
    const payload = { id, brief, updatedAt: Date.now() };
    if (hasDb()) {
      try {
        new SettingsRepo(getDb()).set(`workspace_draft:${id}`, payload);
      } catch {}
    }
    this.saveDraft({
      id,
      title: brief.goal.slice(0, 60) || 'Untitled Draft',
      goal: brief.goal,
      constraints: {
        budgetUSD: brief.constraints.budgetUSD,
        allowedDomains: brief.constraints.allowedDomains,
        blockedDomains: brief.constraints.blockedDomains,
        neverSubmitOrBuy: brief.constraints.noPurchase || brief.constraints.noSubmit
      },
      successCriteria: brief.successCriteria.join('; '),
      outputFormat: brief.outputFormat.kind,
      autonomyLevel: brief.autonomy === 'ask_always' ? 'ask_always' : brief.autonomy === 'unattended' ? 'run_unattended' : 'ask_for_risky',
      lastModified: payload.updatedAt
    });
  }

  public getBriefDraft(id: string): { id: string; brief: WorkspaceMissionBrief; updatedAt: number } | undefined {
    if (hasDb()) {
      try {
        const stored = new SettingsRepo(getDb()).get<any>(`workspace_draft:${id}`);
        if (stored?.brief) return stored;
      } catch {}
    }
    const legacy = this.getDraft(id);
    if (!legacy) return undefined;
    return {
      id: legacy.id,
      updatedAt: legacy.lastModified,
      brief: {
        ...PromptWorkspaceManager.fromPrompt(legacy.goal),
        constraints: {
          budgetUSD: legacy.constraints?.budgetUSD,
          allowedDomains: legacy.constraints?.allowedDomains || [],
          blockedDomains: legacy.constraints?.blockedDomains || [],
          noPurchase: Boolean(legacy.constraints?.neverSubmitOrBuy),
          noSubmit: Boolean(legacy.constraints?.neverSubmitOrBuy)
        },
        successCriteria: legacy.successCriteria ? legacy.successCriteria.split(';').map(s => s.trim()).filter(Boolean) : [],
        outputFormat: { kind: legacy.outputFormat || 'markdown' },
        autonomy: legacy.autonomyLevel === 'ask_always' ? 'ask_always' : legacy.autonomyLevel === 'run_unattended' ? 'unattended' : 'ask_risky'
      }
    };
  }

  public copyAttachment(missionOrDraftId: string, sourcePath: string): WorkspaceAttachment {
    const safeId = String(missionOrDraftId || 'draft_default').replace(/[^a-zA-Z0-9._-]/g, '_');
    const safeName = path.basename(sourcePath).replace(/[^a-zA-Z0-9._-]/g, '_') || 'attachment.bin';
    const destDir = path.join(getAppPaths().userData, 'missions', safeId, 'inputs');
    fs.mkdirSync(destDir, { recursive: true });
    const destPath = path.join(destDir, `${Date.now()}_${safeName}`);
    fs.copyFileSync(sourcePath, destPath);
    const stat = fs.statSync(destPath);
    return {
      id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: safeName,
      path: destPath,
      sizeBytes: stat.size
    };
  }
}
