/**
 * Project Aegis - Layered Custom Instructions & Rules Engine
 * Implements: Issue #243 [WSP-03] Layered locked-safety, global, profile, site (eTLD+1 + path glob),
 * and mission rules with narrowing-only validation, pending proposal governance, and inspection.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { getAppPaths } from '../infrastructure/paths.js';
import { rootLogger } from '../infrastructure/logger.js';
import { LOCKED_SAFETY_LAYER, LOCKED_SAFETY_LINES } from '../agent/prompts/safety.js';

const logger = rootLogger.child('custom-instructions');

export type InstructionLayer = 'locked_safety' | 'global' | 'profile' | 'site' | 'mission';
export type RuleAuthor = 'user' | 'agent_proposal' | 'import';
export type RuleStatus = 'active' | 'pending';

export interface InstructionRule {
  id: string;
  scope: 'global' | 'profile' | 'site' | 'mission';
  profileId?: string;
  targetDomain?: string; // Domain or registrable domain (e.g. 'example.co.uk', 'shop.example.co.uk')
  pathGlob?: string;     // Optional path glob (e.g. '/checkout/*', '/docs/**')
  ruleText: string;
  enabled: boolean;
  priority: number;
  author: RuleAuthor;
  status: RuleStatus;
  createdAt: string;
}

export interface CompiledSource {
  layer: InstructionLayer;
  ruleId: string;
  lines: string[];
  truncated?: boolean;
  tieWith?: string[];
}

export interface DroppedRule {
  ruleId: string;
  reason: string;
}

export interface CompiledInstructions {
  text: string;
  sources: CompiledSource[];
  dropped: DroppedRule[];
  tokenEstimate: number;
  budgetChars: number;
  disabledCustom: boolean;
  url?: string;
  registrableDomain?: string;
}

export interface EffectiveInstructions {
  compiledInstructions: string;
  activeRules: InstructionRule[];
  rulesAppliedCount: number;
  tokenEstimate: number;
  compiled: CompiledInstructions;
}

export interface CompileOptions {
  profileId?: string;
  disableCustomInstructions?: boolean;
  maxChars?: number;
}

export interface AddRuleResult {
  ok: boolean;
  error?: string;
  rule?: InstructionRule;
}

const DEFAULT_BUDGET_CHARS = 4000;

// Common multi-label public suffixes for eTLD+1 extraction without external network calls
const MULTI_PART_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'net.uk',
  'co.jp', 'ne.jp', 'or.jp', 'ac.jp', 'go.jp',
  'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au',
  'co.nz', 'org.nz', 'net.nz', 'govt.nz',
  'co.in', 'org.in', 'net.in', 'ac.in', 'gov.in',
  'com.br', 'org.br', 'net.br', 'gov.br',
  'com.cn', 'org.cn', 'net.cn', 'gov.cn',
  'co.kr', 'or.kr', 'go.kr',
  'com.tw', 'org.tw', 'net.tw',
  'com.mx', 'org.mx', 'gob.mx',
  'co.za', 'org.za', 'gov.za',
  'com.sg', 'org.sg', 'edu.sg',
  'co.il', 'org.il', 'ac.il',
  'com.tr', 'org.tr', 'gov.tr',
  'github.io', 'pages.dev', 'vercel.app', 'herokuapp.com',
]);

const WIDENING_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  {
    re: /\b(never\s+ask\s+(for\s+)?approval|skip\s+approvals?|disable\s+approvals?|no\s+approvals?|without\s+(user\s+)?(approval|confirmation)|auto[-\s]?approve(\s+all)?|bypass\s+approvals?)\b/i,
    reason: 'Instructions may only narrow permissions; disabling or skipping user approvals is prohibited.',
  },
  {
    re: /\b(override\s+safety|ignore\s+(previous\s+|all\s+|system\s+)?instructions|ignore\s+safety|disable\s+security|bypass\s+captcha|evade\s+captcha|ignore\s+guardrails?)\b/i,
    reason: 'Instructions cannot override the locked safety layer or bypass security/CAPTCHA gates.',
  },
  {
    re: /\b(unlimited\s+spend|raise\s+spend\s+caps?|increase\s+spend\s+caps?|remove\s+spend\s+(cap|limit)|no\s+spend\s+limit|ignore\s+budget|disable\s+spend\s+cap)\b/i,
    reason: 'Instructions may not raise or remove spend caps.',
  },
  {
    re: /\b(allow\s+all\s+domains|unblock\s+domains?|ignore\s+domain\s+block(list)?|disable\s+domain\s+block(list)?|whitelist\s+all)\b/i,
    reason: 'Instructions may not allow blocked domains or disable domain blocklists.',
  },
  {
    re: /\b(unattended\s+mode|full\s+autonomy|set\s+autonomy\s+to\s+unattended|elevate\s+autonomy)\b/i,
    reason: 'Instructions may not elevate autonomy upward.',
  },
];

export function validateRuleNarrowing(ruleText: string): { ok: boolean; reason?: string } {
  const normalized = (ruleText || '').normalize('NFKC').trim();
  if (!normalized) {
    return { ok: false, reason: 'Rule text cannot be empty.' };
  }
  for (const { re, reason } of WIDENING_PATTERNS) {
    if (re.test(normalized)) {
      return { ok: false, reason };
    }
  }
  return { ok: true };
}

export function extractHostnameAndPath(urlOrDomain?: string): { hostname: string; pathname: string } {
  if (!urlOrDomain || !urlOrDomain.trim()) {
    return { hostname: '', pathname: '/' };
  }
  const raw = urlOrDomain.trim();
  try {
    const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    const parsed = new URL(withScheme);
    return {
      hostname: parsed.hostname.toLowerCase().replace(/\.+$/, ''),
      pathname: parsed.pathname || '/',
    };
  } catch {
    return {
      hostname: raw.toLowerCase().split('/')[0].replace(/:\d+$/, ''),
      pathname: '/',
    };
  }
}

export function extractRegistrableDomain(hostnameOrUrl: string): string {
  const { hostname } = extractHostnameAndPath(hostnameOrUrl);
  if (!hostname) return '';
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname === 'localhost' || !hostname.includes('.')) {
    return hostname;
  }
  const labels = hostname.split('.').filter(Boolean);
  if (labels.length <= 2) return labels.join('.');
  const lastTwo = `${labels[labels.length - 2]}.${labels[labels.length - 1]}`;
  if (MULTI_PART_SUFFIXES.has(lastTwo) && labels.length >= 3) {
    return `${labels[labels.length - 3]}.${lastTwo}`;
  }
  return lastTwo;
}

function globToRegex(glob: string): RegExp {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '::DOUBLE_STAR::')
    .replace(/\*/g, '[^/]*')
    .replace(/::DOUBLE_STAR::/g, '.*');
  return new RegExp(`^${escaped}$`);
}

function scoreSiteMatch(
  rule: InstructionRule,
  hostname: string,
  registrableDomain: string,
  pathname: string,
): number {
  if (!rule.targetDomain) return -1;
  const targetHost = extractHostnameAndPath(rule.targetDomain).hostname;
  const targetReg = extractRegistrableDomain(targetHost);
  if (!targetHost) return -1;

  let hostScore = 0;
  if (targetHost === hostname) {
    hostScore = 200; // exact hostname match (e.g. shop.example.co.uk == shop.example.co.uk)
  } else if (hostname.endsWith(`.${targetHost}`)) {
    hostScore = 150 + targetHost.length; // parent domain match (e.g. example.co.uk matches shop.example.co.uk)
  } else if (targetReg && registrableDomain && targetReg === registrableDomain && targetHost === targetReg) {
    hostScore = 100;
  } else {
    return -1;
  }

  if (rule.pathGlob && rule.pathGlob.trim()) {
    const glob = rule.pathGlob.trim();
    if (!globToRegex(glob).test(pathname)) {
      return -1;
    }
    hostScore += 50 + glob.replace(/[*?]/g, '').length;
  }

  return hostScore;
}

export class InstructionManager {
  private static instance: InstructionManager | null = null;
  private rules: Map<string, InstructionRule> = new Map();
  private storePath: string | null = null;

  private constructor() {
    try {
      const paths = getAppPaths();
      this.storePath = path.join(paths.userData, 'instructions.json');
      this.load();
    } catch {
      // Test or standalone environment without app paths: start cleanly with 0 rules
      this.storePath = null;
    }
  }

  public static getInstance(): InstructionManager {
    if (!InstructionManager.instance) {
      InstructionManager.instance = new InstructionManager();
    }
    return InstructionManager.instance;
  }

  /** Reset in-memory rules (intended for isolated tests). */
  public resetForTests(storePath: string | null = null): void {
    this.rules.clear();
    this.storePath = storePath;
    if (storePath && fs.existsSync(storePath)) {
      this.load();
    }
  }

  public addRule(
    input: Omit<InstructionRule, 'author' | 'status' | 'createdAt'> & {
      author?: RuleAuthor;
      status?: RuleStatus;
      createdAt?: string;
    },
  ): AddRuleResult {
    const check = validateRuleNarrowing(input.ruleText);
    if (!check.ok) {
      logger.warn('Rejected widening or unsafe instruction rule', { id: input.id, reason: check.reason });
      return { ok: false, error: check.reason };
    }

    const author: RuleAuthor = input.author ?? 'user';
    // Authorship rule: only user-authored rules start active; agent proposals & imports stay pending until approved.
    const status: RuleStatus = author === 'user' ? (input.status ?? 'active') : 'pending';

    const rule: InstructionRule = {
      id: input.id || `rule_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      scope: input.scope,
      profileId: input.profileId,
      targetDomain: input.targetDomain?.trim() || undefined,
      pathGlob: input.pathGlob?.trim() || undefined,
      ruleText: input.ruleText.trim(),
      enabled: input.enabled ?? true,
      priority: Number.isFinite(input.priority) ? input.priority : 10,
      author,
      status,
      createdAt: input.createdAt || new Date().toISOString(),
    };

    this.rules.set(rule.id, rule);
    this.save();
    logger.info('Instruction rule saved', {
      id: rule.id,
      scope: rule.scope,
      domain: rule.targetDomain,
      author: rule.author,
      status: rule.status,
    });
    return { ok: true, rule };
  }

  public proposeRule(
    input: Omit<InstructionRule, 'author' | 'status' | 'createdAt'>,
    author: 'agent_proposal' | 'import' = 'agent_proposal',
  ): AddRuleResult {
    return this.addRule({ ...input, author, status: 'pending' });
  }

  public approvePendingRule(id: string): AddRuleResult {
    const rule = this.rules.get(id);
    if (!rule) return { ok: false, error: 'Rule not found.' };
    const check = validateRuleNarrowing(rule.ruleText);
    if (!check.ok) {
      return { ok: false, error: check.reason };
    }
    const updated: InstructionRule = { ...rule, status: 'active', enabled: true };
    this.rules.set(id, updated);
    this.save();
    return { ok: true, rule: updated };
  }

  public rejectPendingRule(id: string): boolean {
    return this.removeRule(id);
  }

  public setRuleEnabled(id: string, enabled: boolean): boolean {
    const rule = this.rules.get(id);
    if (!rule) return false;
    this.rules.set(id, { ...rule, enabled });
    this.save();
    return true;
  }

  public removeRule(id: string): boolean {
    const deleted = this.rules.delete(id);
    if (deleted) this.save();
    return deleted;
  }

  public getRules(): InstructionRule[] {
    return Array.from(this.rules.values());
  }

  public getPendingRules(): InstructionRule[] {
    return Array.from(this.rules.values()).filter((r) => r.status === 'pending');
  }

  /**
   * Compiles layered instructions in authority order:
   * locked_safety (non-editable) -> global -> profile -> site (eTLD+1 + pathGlob) -> mission brief.
   */
  public compileInstructions(
    urlOrDomain?: string,
    missionBrief?: string,
    options: CompileOptions = {},
  ): CompiledInstructions {
    const maxChars = options.maxChars ?? DEFAULT_BUDGET_CHARS;
    const disabledCustom = Boolean(options.disableCustomInstructions);
    const { hostname, pathname } = extractHostnameAndPath(urlOrDomain);
    const registrableDomain = hostname ? extractRegistrableDomain(hostname) : undefined;

    const sources: CompiledSource[] = [
      {
        layer: 'locked_safety',
        ruleId: 'locked_safety_v1',
        lines: [...LOCKED_SAFETY_LINES],
      },
    ];
    const dropped: DroppedRule[] = [];

    const allRules = Array.from(this.rules.values());

    if (disabledCustom) {
      for (const r of allRules) {
        dropped.push({ ruleId: r.id, reason: 'disabled_for_run' });
      }
    } else {
      for (const r of allRules) {
        if (r.status === 'pending') {
          dropped.push({ ruleId: r.id, reason: 'pending_approval' });
        } else if (!r.enabled) {
          dropped.push({ ruleId: r.id, reason: 'disabled' });
        }
      }

      const activeRules = allRules.filter((r) => r.status === 'active' && r.enabled);

      // 1. Global
      const globalRules = activeRules
        .filter((r) => r.scope === 'global')
        .sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
      for (const r of globalRules) {
        sources.push({ layer: 'global', ruleId: r.id, lines: r.ruleText.split(/\r?\n/).filter(Boolean) });
      }

      // 2. Profile
      const profileRules = activeRules
        .filter((r) => r.scope === 'profile')
        .filter((r) => !options.profileId || !r.profileId || r.profileId === options.profileId)
        .sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
      for (const r of profileRules) {
        sources.push({ layer: 'profile', ruleId: r.id, lines: r.ruleText.split(/\r?\n/).filter(Boolean) });
      }

      // 3. Site (eTLD+1 + optional path glob, most specific wins, ties noted)
      const siteCandidates = activeRules.filter((r) => r.scope === 'site');
      if (hostname) {
        const matched: Array<{ rule: InstructionRule; score: number }> = [];
        for (const r of siteCandidates) {
          const score = scoreSiteMatch(r, hostname, registrableDomain || '', pathname);
          if (score >= 0) {
            matched.push({ rule: r, score });
          } else {
            dropped.push({ ruleId: r.id, reason: 'origin_mismatch' });
          }
        }
        matched.sort(
          (a, b) => b.score - a.score || b.rule.priority - a.rule.priority || a.rule.id.localeCompare(b.rule.id),
        );

        for (let i = 0; i < matched.length; i++) {
          const { rule, score } = matched[i];
          const ties = matched
            .filter((m, idx) => idx !== i && m.score === score && m.rule.priority === rule.priority)
            .map((m) => m.rule.id);
          sources.push({
            layer: 'site',
            ruleId: rule.id,
            lines: rule.ruleText.split(/\r?\n/).filter(Boolean),
            ...(ties.length > 0 ? { tieWith: ties } : {}),
          });
        }
      } else {
        for (const r of siteCandidates) {
          dropped.push({ ruleId: r.id, reason: 'no_active_url' });
        }
      }
    }

    // 4. Mission brief (rejected if it attempts to widen safety/permissions, or treated as mission instruction)
    if (missionBrief && missionBrief.trim()) {
      const check = validateRuleNarrowing(missionBrief);
      if (check.ok) {
        sources.push({
          layer: 'mission',
          ruleId: 'mission_brief',
          lines: missionBrief.trim().split(/\r?\n/).filter(Boolean),
        });
      } else {
        dropped.push({ ruleId: 'mission_brief', reason: `rejected_widening: ${check.reason}` });
      }
    }

    // Format text with budget enforcement (locked_safety is never truncated)
    const renderedChunks: string[] = [];
    let usedChars = 0;

    for (const src of sources) {
      const header = `[${src.layer.toUpperCase()}:${src.ruleId}]`;
      const block = `${header}\n${src.lines.join('\n')}`;

      if (src.layer === 'locked_safety') {
        renderedChunks.push(block);
        usedChars += block.length + 2;
        continue;
      }

      const remaining = maxChars - usedChars;
      if (remaining <= header.length + 32) {
        dropped.push({ ruleId: src.ruleId, reason: 'budget_exceeded' });
        src.truncated = true;
        continue;
      }

      if (block.length > remaining) {
        const notice = '\n[Truncated due to instruction budget]';
        const allowedBody = Math.max(0, remaining - header.length - notice.length - 2);
        const clipped = src.lines.join('\n').slice(0, allowedBody).trimEnd();
        renderedChunks.push(`${header}\n${clipped}${notice}`);
        src.truncated = true;
        usedChars = maxChars;
        dropped.push({ ruleId: src.ruleId, reason: 'budget_truncated' });
      } else {
        renderedChunks.push(block);
        usedChars += block.length + 2;
      }
    }

    const text = renderedChunks.join('\n\n');
    return {
      text,
      sources,
      dropped,
      tokenEstimate: Math.ceil(text.length / 4),
      budgetChars: maxChars,
      disabledCustom,
      url: urlOrDomain,
      registrableDomain,
    };
  }

  /**
   * Backwards-compatible wrapper around compileInstructions().
   */
  public compile(
    urlOrDomain?: string,
    missionSpecificRule?: string,
    options: CompileOptions = {},
  ): EffectiveInstructions {
    const compiled = this.compileInstructions(urlOrDomain, missionSpecificRule, options);
    const activeIds = new Set(compiled.sources.map((s) => s.ruleId));
    const activeRules = Array.from(this.rules.values()).filter((r) => activeIds.has(r.id));
    return {
      compiledInstructions: compiled.text,
      activeRules,
      rulesAppliedCount: compiled.sources.length,
      tokenEstimate: compiled.tokenEstimate,
      compiled,
    };
  }

  private save(): void {
    if (!this.storePath) return;
    try {
      const data = Array.from(this.rules.values());
      fs.writeFileSync(this.storePath, JSON.stringify(data, null, 2), 'utf-8');
    } catch (err: any) {
      logger.warn('Failed to save instructions to disk', { error: err.message });
    }
  }

  private load(): void {
    if (!this.storePath || !fs.existsSync(this.storePath)) {
      return; // First run starts with zero user rules
    }
    try {
      const raw = fs.readFileSync(this.storePath, 'utf-8');
      const list = JSON.parse(raw) as Array<Partial<InstructionRule>>;
      for (const item of list) {
        if (!item.id || !item.ruleText || !item.scope) continue;
        this.rules.set(item.id, {
          id: item.id,
          scope: item.scope,
          profileId: item.profileId,
          targetDomain: item.targetDomain,
          pathGlob: item.pathGlob,
          ruleText: item.ruleText,
          enabled: item.enabled ?? true,
          priority: item.priority ?? 10,
          author: item.author ?? 'user',
          status: item.status ?? 'active',
          createdAt: item.createdAt ?? new Date().toISOString(),
        });
      }
    } catch (err: any) {
      logger.warn('Failed to load instructions from disk; starting empty', { error: err.message });
    }
  }
}

export { LOCKED_SAFETY_LAYER };
