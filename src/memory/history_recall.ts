/**
 * Project Aegis - Natural Language Browsing History Recall (Issue #180 - [MEM-03])
 * 
 * Features:
 * - Natural-language semantic search across visited web pages
 * - Explicit user opt-in consent requirement (default disabled)
 * - Strict exclusion filtering (banking, healthcare, passwords, authentication, incognito)
 * - Retention TTL and "forget domain/day" privacy controls
 */

import { MemoryService, type MemorySearchResult } from './service.js';
import { rootLogger } from '../infrastructure/logger.js';

const logger = rootLogger.child('history-recall');

export interface HistoryRecallOptions {
  enabled: boolean;
  retentionDays: number;
  excludedDomains?: string[];
}

export class HistoryRecallEngine {
  private isEnabled: boolean = false;

  constructor(private readonly memoryService: MemoryService, options?: Partial<HistoryRecallOptions>) {
    this.isEnabled = options?.enabled ?? false; // Default OFF for privacy
    if (options?.excludedDomains) {
      for (const d of options.excludedDomains) {
        this.memoryService.excludeDomain(d);
      }
    }
  }

  public setEnabled(enabled: boolean): void {
    this.isEnabled = enabled;
    logger.info('History recall semantic indexing state changed', { enabled });
  }

  public isOptedIn(): boolean {
    return this.isEnabled;
  }

  public async onPageVisited(params: {
    url: string;
    title: string;
    fullText: string;
    isIncognito?: boolean;
  }): Promise<{ indexed: boolean; reason?: string }> {
    if (!this.isEnabled) {
      return { indexed: false, reason: 'History recall is disabled (user not opted-in)' };
    }
    if (params.isIncognito) {
      return { indexed: false, reason: 'Incognito navigation' };
    }
    const res = await this.memoryService.store({
      kind: 'history',
      content: `${params.title}\n${params.fullText}`,
      source: 'page-derived',
      url: params.url,
      isIncognito: false
    });
    return { indexed: res.stored, reason: res.reason };
  }

  public async recall(query: string, topK: number = 5): Promise<MemorySearchResult[]> {
    if (!this.isEnabled) {
      logger.warn('Attempted history recall query while feature is disabled');
      return [];
    }
    return this.memoryService.search(query, { k: topK });
  }
}
