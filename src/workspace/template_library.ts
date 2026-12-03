/**
 * Project Aegis - Prompt & Template Library
 * Implements: Issue #207 [WKS-02] Saved prompts, variable interpolation,
 * categorized template folders, versions, and import/export.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { getAppPaths } from '../infrastructure/paths.js';
import { rootLogger } from '../infrastructure/logger.js';
import { getDb, hasDb } from '../infrastructure/db.js';
import { PromptsRepo, type PromptVersionRow } from '../infrastructure/repos/prompts_repo.js';

const logger = rootLogger.child('template-library');

export type TemplateVarType = 'text' | 'number' | 'choice' | 'url' | 'file' | 'date';

export interface TemplateVariableDef {
  name: string;
  type: TemplateVarType;
  default?: string;
  required?: boolean;
  help?: string;
  choices?: string[];
}

export interface PromptTemplate {
  id: string;
  title: string;
  category: 'E-Commerce' | 'Research' | 'News' | 'Automation' | 'General';
  description: string;
  templateText: string;
  variables: string[]; // e.g. ['product', 'store_a', 'store_b']
  variableDefs?: TemplateVariableDef[];
  folder?: string;
  tags?: string[];
  pinned?: boolean;
  usageCount?: number;
  autonomy?: 'ask_always' | 'ask_risky' | 'unattended';
  allowedDomains?: string[];
  version: string;
  isBuiltIn: boolean;
}

const BIDI_INVISIBLE_RE = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g;

export function stripBidiAndInvisible(text: string): { cleaned: string; found: boolean } {
  const cleaned = text.replace(BIDI_INVISIBLE_RE, '');
  return { cleaned, found: cleaned !== text };
}

export class TemplateLibrary {
  private static instance: TemplateLibrary | null = null;
  private templates: Map<string, PromptTemplate> = new Map();
  private storePath: string | null = null;

  private constructor() {
    try {
      const paths = getAppPaths();
      this.storePath = path.join(paths.userData, 'templates.json');
      this.load();
    } catch {
      this.storePath = null;
      this.seedStarterPack();
    }
  }

  public static getInstance(): TemplateLibrary {
    if (!TemplateLibrary.instance) {
      TemplateLibrary.instance = new TemplateLibrary();
    }
    return TemplateLibrary.instance;
  }

  private seedStarterPack(): void {
    const starterPack: PromptTemplate[] = [
      {
        id: 'tpl_price_comp',
        title: 'Price Comparison',
        category: 'E-Commerce',
        description: 'Compare product price and availability across two e-commerce retailers',
        templateText: 'Navigate to {{store_a}} and {{store_b}}, search for {{product}}, and produce a table comparing item name, price, rating, and stock status.',
        variables: ['store_a', 'store_b', 'product'],
        version: '1.0.0',
        isBuiltIn: true
      },
      {
        id: 'tpl_news_extractor',
        title: 'News & Article Digest',
        category: 'News',
        description: 'Extract top stories and key takeaways from a publication',
        templateText: 'Open {{news_site}}, locate the top {{story_count}} trending articles, and extract headlines, points/scores, and 2-sentence summaries.',
        variables: ['news_site', 'story_count'],
        version: '1.0.0',
        isBuiltIn: true
      },
      {
        id: 'tpl_research_sota',
        title: 'SOTA Academic Research',
        category: 'Research',
        description: 'Extract recent benchmark results and methodology for a given topic',
        templateText: 'Search for recent papers on {{topic}}, identify the benchmark leaderboard scores, and list state-of-the-art results with citations.',
        variables: ['topic'],
        version: '1.0.0',
        isBuiltIn: true
      }
    ];

    for (const tpl of starterPack) {
      this.templates.set(tpl.id, tpl);
    }

    // Load tested starter pack fixtures from fixtures/starter_prompts/*.json (#242)
    const starterDir = path.resolve(process.cwd(), 'fixtures', 'starter_prompts');
    if (fs.existsSync(starterDir)) {
      try {
        for (const f of fs.readdirSync(starterDir).filter(x => x.endsWith('.json'))) {
          const raw = fs.readFileSync(path.join(starterDir, f), 'utf-8');
          const tpl = JSON.parse(raw) as PromptTemplate;
          if (tpl.id && tpl.templateText) {
            this.templates.set(tpl.id, { ...tpl, isBuiltIn: true });
          }
        }
      } catch {}
    }
  }

  public static extractVariables(text: string): string[] {
    const matches = text.match(/\{\{([a-zA-Z0-9_-]+)\}\}/g);
    if (!matches) return [];
    const unique = new Set(matches.map(m => m.replace(/^\{\{|\}\}$/g, '').trim()));
    return Array.from(unique);
  }

  public static interpolate(templateText: string, values: Record<string, string>): string {
    return templateText.replace(/\{\{([a-zA-Z0-9_-]+)\}\}/g, (_, key) => {
      return values[key] !== undefined ? values[key] : `{{${key}}}`;
    });
  }

  /** Safe interpolation: escapes nested {{ }} inside user values so injected values cannot re-expand. */
  public static interpolateSafe(
    templateText: string,
    values: Record<string, string>,
    defs?: TemplateVariableDef[]
  ): { text: string; errors: string[] } {
    const errors: string[] = [];
    const vars: TemplateVariableDef[] = defs && defs.length > 0
      ? defs
      : TemplateLibrary.extractVariables(templateText).map(name => ({ name, type: 'text', required: true }));

    for (const d of vars) {
      const val = (values[d.name] ?? d.default ?? '').trim();
      if (d.required && !val) errors.push(`Variable "${d.name}" is required.`);
      if (val && d.type === 'number' && !Number.isFinite(Number(val))) errors.push(`Variable "${d.name}" must be a number.`);
      if (val && d.type === 'url' && !/^https?:\/\//i.test(val)) errors.push(`Variable "${d.name}" must be an http(s) URL.`);
    }

    const text = templateText.replace(/\{\{([a-zA-Z0-9_-]+)\}\}/g, (_, key) => {
      const def = vars.find(v => v.name === key);
      const raw = values[key] !== undefined ? values[key] : (def?.default ?? `{{${key}}}`);
      return String(raw).replace(/\{\{/g, '\\{\\{').replace(/\}\}/g, '\\}\\}');
    });
    return { text, errors };
  }

  public static parseCsvBatch(csvText: string): Record<string, string>[] {
    const lines = csvText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (lines.length < 2) return [];
    const splitRow = (line: string): string[] => {
      const out: string[] = [];
      let cur = '';
      let inQ = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') {
          if (inQ && line[i + 1] === '"') { cur += '"'; i++; }
          else inQ = !inQ;
        } else if (ch === ',' && !inQ) {
          out.push(cur.trim());
          cur = '';
        } else {
          cur += ch;
        }
      }
      out.push(cur.trim());
      return out;
    };
    const headers = splitRow(lines[0]);
    return lines.slice(1).map(line => {
      const cells = splitRow(line);
      const row: Record<string, string> = {};
      headers.forEach((h, idx) => { row[h] = cells[idx] ?? ''; });
      return row;
    });
  }

  public getTemplates(category?: string): PromptTemplate[] {
    const all = Array.from(this.templates.values());
    if (category) {
      return all.filter(t => t.category.toLowerCase() === category.toLowerCase());
    }
    return all;
  }

  public getTemplate(id: string): PromptTemplate | undefined {
    return this.templates.get(id);
  }

  public saveTemplate(tpl: Omit<PromptTemplate, 'isBuiltIn' | 'variables'>): PromptTemplate {
    const variables = TemplateLibrary.extractVariables(tpl.templateText);
    const complete: PromptTemplate = {
      ...tpl,
      variables,
      isBuiltIn: false
    };
    this.templates.set(complete.id, complete);
    this.save();
    if (hasDb()) {
      try {
        const repo = new PromptsRepo(getDb());
        const existing = repo.getByName(complete.id) ?? repo.create(complete.id, 'template');
        repo.addVersion(existing.id, complete.templateText, variables);
      } catch {}
    }
    logger.info('Saved custom template', { id: complete.id, title: complete.title });
    return complete;
  }

  public getVersions(id: string): PromptVersionRow[] {
    if (!hasDb()) return [];
    try {
      const repo = new PromptsRepo(getDb());
      const p = repo.getByName(id);
      return p ? repo.listVersions(p.id) : [];
    } catch {
      return [];
    }
  }

  public restoreVersion(id: string, version: number): PromptTemplate | undefined {
    const tpl = this.templates.get(id);
    if (!tpl || !hasDb()) return undefined;
    try {
      const repo = new PromptsRepo(getDb());
      const p = repo.getByName(id);
      const v = p ? repo.getVersion(p.id, version) : undefined;
      if (!v) return undefined;
      return this.saveTemplate({ ...tpl, templateText: v.body, version: `${v.version}.0.0` });
    } catch {
      return undefined;
    }
  }

  public deleteTemplate(id: string): boolean {
    const tpl = this.templates.get(id);
    if (!tpl || tpl.isBuiltIn) return false;
    const deleted = this.templates.delete(id);
    if (deleted) this.save();
    return deleted;
  }

  public exportBundle(): string {
    return JSON.stringify(Array.from(this.templates.values()), null, 2);
  }

  public importBundle(jsonContent: string): { importedCount: number; errors: string[]; warnings: string[] } {
    const errors: string[] = [];
    const warnings: string[] = [];
    let count = 0;
    try {
      const list = JSON.parse(jsonContent);
      if (Array.isArray(list)) {
        for (const item of list) {
          if (item.id && item.templateText && item.title) {
            const cleanTitle = stripBidiAndInvisible(String(item.title));
            const cleanBody = stripBidiAndInvisible(String(item.templateText));
            if (cleanTitle.found || cleanBody.found) {
              warnings.push(`Stripped invisible/bidi characters from imported template "${cleanTitle.cleaned}".`);
            }
            if (item.autonomy === 'unattended') {
              warnings.push(`Downgraded untrusted autonomy "unattended" to "ask_risky" on "${cleanTitle.cleaned}".`);
            }
            if (Array.isArray(item.allowedDomains) && item.allowedDomains.length > 0) {
              warnings.push(`Dropped allowedDomains from untrusted import "${cleanTitle.cleaned}".`);
            }
            this.saveTemplate({
              id: String(item.id),
              title: cleanTitle.cleaned,
              category: item.category || 'General',
              description: stripBidiAndInvisible(String(item.description || '')).cleaned,
              templateText: cleanBody.cleaned,
              variableDefs: Array.isArray(item.variableDefs) ? item.variableDefs : undefined,
              folder: item.folder,
              tags: Array.isArray(item.tags) ? item.tags : undefined,
              autonomy: 'ask_risky',
              version: String(item.version || '1.0.0')
            });
            count++;
          } else {
            errors.push(`Invalid template format for item: ${JSON.stringify(item).slice(0, 50)}`);
          }
        }
        this.save();
      }
    } catch (err: any) {
      errors.push(`JSON parse error: ${err.message}`);
    }
    return { importedCount: count, errors, warnings };
  }

  private save(): void {
    if (!this.storePath) return;
    try {
      const customOnly = Array.from(this.templates.values()).filter(t => !t.isBuiltIn);
      fs.writeFileSync(this.storePath, JSON.stringify(customOnly, null, 2), 'utf-8');
    } catch {}
  }

  private load(): void {
    this.seedStarterPack();
    if (!this.storePath || !fs.existsSync(this.storePath)) return;
    try {
      const raw = fs.readFileSync(this.storePath, 'utf-8');
      const list = JSON.parse(raw) as PromptTemplate[];
      for (const t of list) {
        this.templates.set(t.id, t);
      }
    } catch {}
  }
}
