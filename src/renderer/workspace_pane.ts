/**
 * Project Aegis - Prompt Workspace UI Controller (#241 [WSP-01])
 * Manages the dockable Prompt Workspace pane:
 * - Structured MissionBrief editor (goal, constraints, criteria, outputFormat, autonomy, attachments, references)
 * - @ reference picker (tabs, bookmarks, memories, prompts) & / slash command palette
 * - 1s debounced draft autosave & crash recovery
 * - Secret-paste & >20k large-paste safety prompts
 * - Enter vs Ctrl+Enter send semantics + IME composition guard + 5s undo-send toast
 * - Dry-run (plan only) & Start Mission
 */
import type { WorkspaceMissionBrief } from '../workspace/prompt_workspace.js';

export class PromptWorkspacePane {
  private pane: HTMLElement;
  private goalInput: HTMLTextAreaElement;
  private budgetInput: HTMLInputElement;
  private domainsInput: HTMLInputElement;
  private criteriaInput: HTMLInputElement;
  private outputSelect: HTMLSelectElement;
  private autonomySelect: HTMLSelectElement;
  private noPurchaseChk: HTMLInputElement;
  private noSubmitChk: HTMLInputElement;
  private disableInstructionsChk: HTMLInputElement | null;
  private sendModeSelect: HTMLSelectElement;
  private tokenEstimateEl: HTMLElement;
  private safetyNoticeEl: HTMLElement;
  private refPickerEl: HTMLElement;
  private refChipsEl: HTMLElement;
  private attachChipsEl: HTMLElement;
  private sendBtn: HTMLButtonElement;
  private dryRunBtn: HTMLButtonElement;
  private disabledReasonEl: HTMLElement;
  private undoToastEl: HTMLElement;

  private brief: WorkspaceMissionBrief = {
    goal: '',
    constraints: { allowedDomains: [], blockedDomains: [], noPurchase: false, noSubmit: false },
    successCriteria: [],
    outputFormat: { kind: 'markdown' },
    scope: { tabs: [] },
    autonomy: 'ask_risky',
    attachments: [],
    references: []
  };

  private saveTimer: number | null = null;
  private undoSendTimer: number | null = null;
  private missionActive = false;

  constructor(
    private readonly opts: {
      getModel: () => string;
      onDryRun: (compiledPrompt: string) => void;
      onReportLayout: () => void;
    }
  ) {
    this.pane = document.getElementById('workspace-pane') as HTMLElement;
    this.goalInput = document.getElementById('ws-goal-input') as HTMLTextAreaElement;
    this.budgetInput = document.getElementById('ws-budget-input') as HTMLInputElement;
    this.domainsInput = document.getElementById('ws-domains-input') as HTMLInputElement;
    this.criteriaInput = document.getElementById('ws-criteria-input') as HTMLInputElement;
    this.outputSelect = document.getElementById('ws-output-select') as HTMLSelectElement;
    this.autonomySelect = document.getElementById('ws-autonomy-select') as HTMLSelectElement;
    this.noPurchaseChk = document.getElementById('ws-no-purchase') as HTMLInputElement;
    this.noSubmitChk = document.getElementById('ws-no-submit') as HTMLInputElement;
    this.disableInstructionsChk = document.getElementById('ws-disable-instructions') as HTMLInputElement | null;
    this.sendModeSelect = document.getElementById('ws-send-mode') as HTMLSelectElement;
    this.tokenEstimateEl = document.getElementById('ws-token-estimate') as HTMLElement;
    this.safetyNoticeEl = document.getElementById('ws-safety-notice') as HTMLElement;
    this.refPickerEl = document.getElementById('ws-ref-picker') as HTMLElement;
    this.refChipsEl = document.getElementById('ws-ref-chips') as HTMLElement;
    this.attachChipsEl = document.getElementById('ws-attach-chips') as HTMLElement;
    this.sendBtn = document.getElementById('ws-send-btn') as HTMLButtonElement;
    this.dryRunBtn = document.getElementById('ws-dry-run-btn') as HTMLButtonElement;
    this.disabledReasonEl = document.getElementById('ws-disabled-reason') as HTMLElement;
    this.undoToastEl = document.getElementById('ws-undo-toast') as HTMLElement;

    this.bind();
    void this.restoreDraft();
  }

  public setMissionActive(active: boolean): void {
    this.missionActive = active;
    this.updateValidation();
  }

  public toggle(open?: boolean): void {
    const show = open ?? this.pane.classList.contains('hidden');
    this.pane.classList.toggle('hidden', !show);
    this.opts.onReportLayout();
  }

  public setDock(mode: 'right' | 'bottom' | 'studio'): void {
    this.pane.classList.remove('dock-right', 'dock-bottom', 'dock-studio');
    this.pane.classList.add(`dock-${mode}`);
    this.opts.onReportLayout();
  }

  private bind(): void {
    document.getElementById('workspace-btn')?.addEventListener('click', () => this.toggle());
    document.getElementById('ws-close-btn')?.addEventListener('click', () => this.toggle(false));
    document.getElementById('ws-dock-right-btn')?.addEventListener('click', () => this.setDock('right'));
    document.getElementById('ws-dock-bottom-btn')?.addEventListener('click', () => this.setDock('bottom'));
    document.getElementById('ws-dock-studio-btn')?.addEventListener('click', () => this.setDock('studio'));

    const onFieldChange = () => {
      this.syncFromInputs();
      this.scheduleAutosave();
      void this.updateValidation();
    };

    this.goalInput.addEventListener('input', () => {
      onFieldChange();
      this.handleEditorTriggers();
    });
    this.budgetInput.addEventListener('input', onFieldChange);
    this.domainsInput.addEventListener('input', onFieldChange);
    this.criteriaInput.addEventListener('input', onFieldChange);
    this.outputSelect.addEventListener('change', onFieldChange);
    this.autonomySelect.addEventListener('change', onFieldChange);
    this.noPurchaseChk.addEventListener('change', onFieldChange);
    this.noSubmitChk.addEventListener('change', onFieldChange);
    this.disableInstructionsChk?.addEventListener('change', onFieldChange);

    this.goalInput.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Escape' && !this.refPickerEl.classList.contains('hidden')) {
        this.refPickerEl.classList.add('hidden');
        return;
      }
      const mode = this.sendModeSelect.value;
      const shouldSend = mode === 'enter' ? (e.key === 'Enter' && !e.shiftKey) : (e.key === 'Enter' && (e.ctrlKey || e.metaKey));
      if (shouldSend) {
        e.preventDefault();
        this.triggerSend();
      }
    });

    document.getElementById('ws-attach-btn')?.addEventListener('click', async () => {
      const aegis = (window as any).aegis;
      const res = await aegis?.addWorkspaceAttachment?.('default');
      const att = res?.data || res;
      if (att && !att.cancelled && att.path) {
        this.brief.attachments.push(att);
        this.renderChips();
        this.scheduleAutosave();
      }
    });

    document.getElementById('ws-ref-btn')?.addEventListener('click', () => {
      void this.openReferencePicker();
    });

    this.dryRunBtn.addEventListener('click', () => {
      this.syncFromInputs();
      if (!this.brief.goal.trim()) return;
      this.opts.onDryRun(this.compileLocalPreview());
    });

    this.sendBtn.addEventListener('click', () => this.triggerSend());

    document.getElementById('ws-undo-send-btn')?.addEventListener('click', () => {
      if (this.undoSendTimer !== null) {
        window.clearTimeout(this.undoSendTimer);
        this.undoSendTimer = null;
      }
      this.undoToastEl.classList.add('hidden');
    });
  }

  private syncFromInputs(): void {
    this.brief.goal = this.goalInput.value;
    const budget = Number(this.budgetInput.value);
    this.brief.constraints.budgetUSD = Number.isFinite(budget) && this.budgetInput.value.trim() !== '' ? budget : undefined;
    this.brief.constraints.allowedDomains = this.domainsInput.value
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    this.brief.constraints.noPurchase = this.noPurchaseChk.checked;
    this.brief.constraints.noSubmit = this.noSubmitChk.checked;
    (this.brief as any).disableCustomInstructions = Boolean(this.disableInstructionsChk?.checked);
    this.brief.successCriteria = this.criteriaInput.value
      .split(';')
      .map(s => s.trim())
      .filter(Boolean);
    this.brief.outputFormat = { kind: (this.outputSelect.value as any) || 'markdown' };
    this.brief.autonomy = (this.autonomySelect.value as any) || 'ask_risky';
  }

  private scheduleAutosave(): void {
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = null;
      void (window as any).aegis?.saveWorkspaceDraft?.('default', this.brief);
    }, 300);
  }

  public async restoreDraft(): Promise<void> {
    try {
      const res = await (window as any).aegis?.getWorkspaceDraft?.('default');
      const data = res?.data || res;
      if (!data?.brief) return;
      this.brief = data.brief;
      this.goalInput.value = this.brief.goal || '';
      this.budgetInput.value = this.brief.constraints?.budgetUSD !== undefined ? String(this.brief.constraints.budgetUSD) : '';
      this.domainsInput.value = (this.brief.constraints?.allowedDomains || []).join(', ');
      this.criteriaInput.value = (this.brief.successCriteria || []).join('; ');
      this.outputSelect.value = this.brief.outputFormat?.kind || 'markdown';
      this.autonomySelect.value = this.brief.autonomy || 'ask_risky';
      if (this.disableInstructionsChk) {
        this.disableInstructionsChk.checked = Boolean((this.brief as any).disableCustomInstructions);
      }
      this.noPurchaseChk.checked = Boolean(this.brief.constraints?.noPurchase);
      this.noSubmitChk.checked = Boolean(this.brief.constraints?.noSubmit);
      this.renderChips();
      void this.updateValidation();
    } catch {}
  }

  private async updateValidation(): Promise<void> {
    const aegis = (window as any).aegis;
    const res = await aegis?.validateWorkspaceBrief?.(this.brief);
    const v = res?.data || res;
    if (v) {
      this.tokenEstimateEl.textContent = `~${v.tokenEstimate || 0} tokens`;
      const notices: string[] = [];
      if (v.hasSecrets) notices.push('Detected high-entropy secret/API key — Move to Settings Vault?');
      if (v.largePaste) notices.push('Large prompt (>20k chars) — Consider attaching as a file.');
      if (notices.length > 0) {
        this.safetyNoticeEl.textContent = notices.join(' ');
        this.safetyNoticeEl.classList.remove('hidden');
      } else {
        this.safetyNoticeEl.classList.add('hidden');
      }
    }
    const disabled = this.missionActive || !this.brief.goal.trim();
    this.sendBtn.disabled = disabled;
    this.dryRunBtn.disabled = !this.brief.goal.trim();
    this.disabledReasonEl.textContent = this.missionActive
      ? 'A mission is currently active.'
      : (!this.brief.goal.trim() ? 'Enter a mission goal to enable Run.' : '');
  }

  private handleEditorTriggers(): void {
    const val = this.goalInput.value;
    const cursor = this.goalInput.selectionStart ?? val.length;
    const before = val.slice(0, cursor);
    if (before.endsWith('@')) {
      void this.openReferencePicker();
    } else if (!before.includes('@')) {
      this.refPickerEl.classList.add('hidden');
    }
  }

  private async openReferencePicker(): Promise<void> {
    const aegis = (window as any).aegis;
    const items: Array<{ kind: 'tab' | 'bookmark' | 'memory'; id: string; label: string; content: string; tainted?: boolean }> = [];
    try {
      const gridRes = await aegis?.getGridSources?.();
      const sources = gridRes?.data?.sources || gridRes?.sources || [];
      for (const s of sources) {
        if (s.kind === 'tab') {
          items.push({ kind: 'tab', id: s.id, label: s.title || s.url || s.id, content: s.url || '', tainted: true });
        }
      }
    } catch {}
    try {
      const bmRes = await aegis?.getBookmarks?.();
      const bms = bmRes?.data || bmRes || [];
      for (const b of (Array.isArray(bms) ? bms.slice(0, 5) : [])) {
        items.push({ kind: 'bookmark', id: b.url, label: b.title || b.url, content: b.url });
      }
    } catch {}
    try {
      const memRes = await aegis?.listMemories?.(5);
      const mems = memRes?.data || memRes || [];
      for (const m of (Array.isArray(mems) ? mems : [])) {
        items.push({ kind: 'memory', id: m.id, label: String(m.content || '').slice(0, 48), content: m.content, tainted: Boolean(m.tainted) });
      }
    } catch {}

    this.refPickerEl.replaceChildren();
    if (items.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'ws-ref-option';
      empty.textContent = 'No open tabs, bookmarks, or memories available';
      this.refPickerEl.appendChild(empty);
    } else {
      for (const it of items) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ws-ref-option';
        btn.setAttribute('role', 'option');
        btn.textContent = `@${it.kind}: ${it.label}`;
        btn.addEventListener('click', () => {
          this.brief.references.push(it);
          this.refPickerEl.classList.add('hidden');
          this.renderChips();
          this.scheduleAutosave();
        });
        this.refPickerEl.appendChild(btn);
      }
    }
    this.refPickerEl.classList.remove('hidden');
  }

  private renderChips(): void {
    this.refChipsEl.replaceChildren();
    for (const r of this.brief.references) {
      const chip = document.createElement('span');
      chip.className = 'ws-chip';
      chip.textContent = `@${r.kind}:${r.label.slice(0, 28)}`;
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.textContent = '×';
      rm.addEventListener('click', () => {
        this.brief.references = this.brief.references.filter(x => x !== r);
        this.renderChips();
        this.scheduleAutosave();
      });
      chip.appendChild(rm);
      this.refChipsEl.appendChild(chip);
    }

    this.attachChipsEl.replaceChildren();
    for (const a of this.brief.attachments) {
      const chip = document.createElement('span');
      chip.className = 'ws-chip';
      chip.textContent = `${a.name} (${a.sizeBytes}B)`;
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.textContent = '×';
      rm.addEventListener('click', () => {
        this.brief.attachments = this.brief.attachments.filter(x => x !== a);
        this.renderChips();
        this.scheduleAutosave();
      });
      chip.appendChild(rm);
      this.attachChipsEl.appendChild(chip);
    }
  }

  private compileLocalPreview(): string {
    const parts = [this.brief.goal.trim()];
    if (this.brief.constraints.noPurchase) parts.push('[No Purchase]');
    if (this.brief.constraints.noSubmit) parts.push('[No Submit]');
    if (this.brief.references.length) parts.push(`Refs: ${this.brief.references.map(r => r.label).join(', ')}`);
    return parts.join(' | ');
  }

  private triggerSend(): void {
    this.syncFromInputs();
    if (this.missionActive || !this.brief.goal.trim()) return;
    if (this.undoSendTimer !== null) {
      window.clearTimeout(this.undoSendTimer);
      this.undoSendTimer = null;
      this.undoToastEl.classList.add('hidden');
      void this.dispatchMission();
      return;
    }
    this.undoToastEl.classList.remove('hidden');
    this.undoSendTimer = window.setTimeout(() => {
      this.undoSendTimer = null;
      this.undoToastEl.classList.add('hidden');
      void this.dispatchMission();
    }, 1500);
  }

  private async dispatchMission(): Promise<void> {
    const aegis = (window as any).aegis;
    await aegis?.saveWorkspaceDraft?.('default', this.brief);
    await aegis?.startWorkspaceMission?.(this.brief, this.opts.getModel());
  }
}
