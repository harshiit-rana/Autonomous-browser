/**
 * Project Aegis - Approval Broker & Re-Validation (#238 [LIV-07])
 * Owns pending human-approval requests, target screenshot previews,
 * accurate origin extraction, and stale-target re-validation on approve.
 */
import type { WebContents } from 'electron';

export interface ApprovalRequestItem {
  id: string;
  missionId: string;
  step: number;
  tool: string;
  args: Record<string, unknown>;
  targetLabel?: string;
  targetRef?: string;
  origin: string;
  url: string;
  riskClass: string;
  reason: string;
  screenshotDataUrl?: string;
  createdAt: string;
  status: 'pending' | 'approved' | 'denied' | 'stale' | 'cancelled';
  staleReason?: string;
}

export interface ApprovalValidationContext {
  currentUrl: string;
  elements?: Map<string, { name?: string }>;
}

export interface ApprovalResolution {
  approved: boolean;
  staleReason?: string;
}

export function extractOriginHost(rawUrl: string): string {
  if (!rawUrl || typeof rawUrl !== 'string') return 'unknown';
  try {
    const u = new URL(rawUrl);
    return u.hostname || u.protocol.replace(/:$/, '') || 'unknown';
  } catch {
    return 'unknown';
  }
}

export class ApprovalBroker {
  private pending = new Map<string, {
    item: ApprovalRequestItem;
    resolve: (res: ApprovalResolution) => void;
  }>();
  private listeners = new Set<(items: ApprovalRequestItem[]) => void>();
  private seq = 0;

  public onChange(cb: (items: ApprovalRequestItem[]) => void): () => void {
    this.listeners.add(cb);
    return () => { this.listeners.delete(cb); };
  }

  private emit(): void {
    const list = this.getPending();
    for (const cb of this.listeners) {
      try { cb(list); } catch {}
    }
  }

  public getPending(): ApprovalRequestItem[] {
    return [...this.pending.values()].map(e => ({ ...e.item }));
  }

  public async enqueue(
    opts: {
      missionId: string;
      step: number;
      tool: string;
      args: Record<string, unknown>;
      targetLabel?: string;
      targetRef?: string;
      url: string;
      riskClass: string;
      reason: string;
    },
    webContents?: WebContents | null
  ): Promise<ApprovalRequestItem> {
    let screenshotDataUrl: string | undefined;
    if (webContents && !webContents.isDestroyed()) {
      try {
        const img = await webContents.capturePage();
        const resized = img.getSize().width > 480 ? img.resize({ width: 480 }) : img;
        screenshotDataUrl = `data:image/jpeg;base64,${resized.toJPEG(65).toString('base64')}`;
      } catch {
        // Non-fatal: headless or destroyed webContents
      }
    }
    const id = `appr_${Date.now()}_${++this.seq}`;
    const item: ApprovalRequestItem = {
      id,
      missionId: opts.missionId,
      step: opts.step,
      tool: opts.tool,
      args: opts.args,
      targetLabel: opts.targetLabel,
      targetRef: opts.targetRef,
      origin: extractOriginHost(opts.url),
      url: opts.url,
      riskClass: opts.riskClass,
      reason: opts.reason,
      screenshotDataUrl,
      createdAt: new Date().toISOString(),
      status: 'pending'
    };
    this.pending.set(id, { item, resolve: () => {} });
    this.emit();
    return { ...item };
  }

  public getItem(id: string): ApprovalRequestItem | undefined {
    return this.pending.get(id)?.item;
  }

  public async requestApproval(
    opts: {
      missionId: string;
      step: number;
      tool: string;
      args: Record<string, unknown>;
      targetLabel?: string;
      targetRef?: string;
      url: string;
      riskClass: string;
      reason: string;
    },
    webContents?: WebContents | null
  ): Promise<ApprovalResolution> {
    let screenshotDataUrl: string | undefined;
    if (webContents && !webContents.isDestroyed()) {
      try {
        const img = await webContents.capturePage();
        const resized = img.getSize().width > 480 ? img.resize({ width: 480 }) : img;
        screenshotDataUrl = `data:image/jpeg;base64,${resized.toJPEG(65).toString('base64')}`;
      } catch {
        // Non-fatal: headless or destroyed webContents
      }
    }

    const id = `appr_${Date.now()}_${++this.seq}`;
    const item: ApprovalRequestItem = {
      id,
      missionId: opts.missionId,
      step: opts.step,
      tool: opts.tool,
      args: opts.args,
      targetLabel: opts.targetLabel,
      targetRef: opts.targetRef,
      origin: extractOriginHost(opts.url),
      url: opts.url,
      riskClass: opts.riskClass,
      reason: opts.reason,
      screenshotDataUrl,
      createdAt: new Date().toISOString(),
      status: 'pending'
    };

    return new Promise<ApprovalResolution>((resolve) => {
      this.pending.set(id, { item, resolve });
      this.emit();
    });
  }

  public static validateApproval(
    item: ApprovalRequestItem,
    ctx: ApprovalValidationContext
  ): { valid: boolean; staleReason?: string } {
    if (item.tool !== 'navigate') {
      const currentOrigin = extractOriginHost(ctx.currentUrl);
      if (item.origin !== 'unknown' && currentOrigin !== item.origin) {
        return {
          valid: false,
          staleReason: `Origin changed from ${item.origin} to ${currentOrigin} before approval`
        };
      }
    }
    if (item.targetRef && ctx.elements) {
      const el = ctx.elements.get(item.targetRef);
      if (!el) {
        return {
          valid: false,
          staleReason: `Target element [${item.targetRef}] is no longer present on the page`
        };
      }
      if (item.targetLabel && el.name && !el.name.toLowerCase().includes(item.targetLabel.toLowerCase().slice(0, 20))) {
        return {
          valid: false,
          staleReason: `Target [${item.targetRef}] changed from "${item.targetLabel}" to "${el.name}"`
        };
      }
    }
    return { valid: true };
  }

  public resolve(
    id: string,
    approved: boolean,
    ctx?: ApprovalValidationContext
  ): { ok: boolean; staleReason?: string } {
    const entry = this.pending.get(id);
    if (!entry) return { ok: false };
    this.pending.delete(id);

    if (approved && ctx) {
      const check = ApprovalBroker.validateApproval(entry.item, ctx);
      if (!check.valid) {
        entry.item.status = 'stale';
        entry.item.staleReason = check.staleReason;
        entry.resolve({ approved: false, staleReason: check.staleReason });
        this.emit();
        return { ok: true, staleReason: check.staleReason };
      }
    }

    entry.item.status = approved ? 'approved' : 'denied';
    entry.resolve({ approved });
    this.emit();
    return { ok: true };
  }

  public cancelAll(reason = 'Mission cancelled'): void {
    for (const [id, entry] of this.pending.entries()) {
      entry.item.status = 'cancelled';
      entry.item.staleReason = reason;
      entry.resolve({ approved: false, staleReason: reason });
      this.pending.delete(id);
    }
    this.emit();
  }
}
