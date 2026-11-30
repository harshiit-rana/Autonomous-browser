import * as crypto from 'node:crypto';
import type { AegisDb } from '../db.js';

// ---- memories -----------------------------------------------------------------------------------------------

export interface MemoryRow {
  id: string;
  kind: string;
  content: string;
  source?: string;
  missionId?: string;
  confidence: number;
  tainted: boolean;
  domain?: string;
  createdAt: number;
  updatedAt?: number;
}

export interface MemoryChunkRow {
  memoryId: string;
  chunkIndex: number;
  text: string;
  embedding?: number[];
  embeddingModelId?: string;
  embeddingVec?: Float32Array;
}

const toMemory = (r: any): MemoryRow => ({
  id: r.id,
  kind: r.kind,
  content: r.content,
  source: r.source ?? undefined,
  missionId: r.mission_id ?? undefined,
  confidence: typeof r.confidence === 'number' ? r.confidence : 1.0,
  tainted: Boolean(r.tainted),
  domain: r.domain ?? undefined,
  createdAt: r.created_at,
  updatedAt: r.updated_at ?? undefined
});

function toBlob(vec?: number[] | Float32Array): Buffer | null {
  if (!vec || vec.length === 0) return null;
  const f32 = vec instanceof Float32Array ? vec : new Float32Array(vec);
  return Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength);
}

function fromBlob(buf: Buffer | null | undefined, legacyJson?: string | null): Float32Array | undefined {
  if (buf && buf.byteLength >= 4 && buf.byteLength % 4 === 0) {
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    return new Float32Array(ab);
  }
  if (legacyJson) {
    try { return new Float32Array(JSON.parse(legacyJson)); } catch {}
  }
  return undefined;
}

/** Long-term memories and their chunks (#240 [PST-02]). */
export class MemoriesRepo {
  constructor(private readonly db: AegisDb) {}

  add(m: {
    kind: string;
    content: string;
    source?: string;
    missionId?: string;
    confidence?: number;
    tainted?: boolean;
    domain?: string;
    chunks?: Array<{ text: string; embedding?: number[] | Float32Array; embeddingModelId?: string }>;
  }): string {
    const id = `mem_${crypto.randomUUID()}`;
    const now = Date.now();
    this.db.tx(() => {
      this.db.handle
        .prepare(
          'INSERT INTO memories (id, kind, content, source, mission_id, confidence, tainted, domain, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )
        .run(
          id,
          m.kind,
          m.content,
          m.source ?? null,
          m.missionId ?? null,
          m.confidence ?? 1.0,
          m.tainted ? 1 : 0,
          m.domain ?? null,
          now,
          now
        );
      (m.chunks ?? []).forEach((c, i) => {
        this.db.handle
          .prepare(
            'INSERT INTO memory_chunks (memory_id, chunk_index, text, embedding, embedding_model_id, embedding_blob) VALUES (?, ?, ?, ?, ?, ?)'
          )
          .run(id, i, c.text, null, c.embeddingModelId ?? null, toBlob(c.embedding));
        this.db.handle
          .prepare('INSERT INTO memory_chunks_fts (memory_id, chunk_index, text) VALUES (?, ?, ?)')
          .run(id, i, c.text);
      });
    });
    return id;
  }

  get(id: string): MemoryRow | undefined {
    return this.db.guard(() => {
      const r = this.db.handle.prepare('SELECT * FROM memories WHERE id = ?').get(id);
      return r ? toMemory(r) : undefined;
    });
  }

  list(limit = 100): MemoryRow[] {
    return this.db.guard(() =>
      this.db.handle.prepare('SELECT * FROM memories ORDER BY created_at DESC, id DESC LIMIT ?').all(limit).map(toMemory)
    );
  }

  chunks(memoryId: string): MemoryChunkRow[] {
    return this.db.guard(() =>
      (this.db.handle.prepare('SELECT * FROM memory_chunks WHERE memory_id = ? ORDER BY chunk_index').all(memoryId) as any[]).map(r => {
        const vec = fromBlob(r.embedding_blob, r.embedding);
        return {
          memoryId: r.memory_id,
          chunkIndex: r.chunk_index,
          text: r.text,
          embeddingModelId: r.embedding_model_id ?? undefined,
          embeddingVec: vec,
          embedding: vec ? Array.from(vec) : undefined
        };
      })
    );
  }

  allChunksWithMemory(): Array<{ memory: MemoryRow; chunk: MemoryChunkRow }> {
    return this.db.guard(() => {
      const rows = this.db.handle
        .prepare(
          `SELECT m.*, c.chunk_index, c.text, c.embedding, c.embedding_model_id, c.embedding_blob
           FROM memory_chunks c
           JOIN memories m ON m.id = c.memory_id`
        )
        .all() as any[];
      return rows.map(r => {
        const vec = fromBlob(r.embedding_blob, r.embedding);
        return {
          memory: toMemory(r),
          chunk: {
            memoryId: r.id,
            chunkIndex: r.chunk_index,
            text: r.text,
            embeddingModelId: r.embedding_model_id ?? undefined,
            embeddingVec: vec
          }
        };
      });
    });
  }

  searchFts(query: string, limit = 20): Array<{ memoryId: string; chunkIndex: number; text: string; bm25: number }> {
    const tokens = query
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 12);
    if (tokens.length === 0) return [];
    const matchExpr = tokens.map(t => `"${t}"`).join(' OR ');
    return this.db.guard(() => {
      try {
        const rows = this.db.handle
          .prepare(
            `SELECT memory_id, chunk_index, text, bm25(memory_chunks_fts) AS score
             FROM memory_chunks_fts
             WHERE memory_chunks_fts MATCH ?
             ORDER BY score ASC
             LIMIT ?`
          )
          .all(matchExpr, limit) as any[];
        return rows.map(r => ({
          memoryId: r.memory_id,
          chunkIndex: r.chunk_index,
          text: r.text,
          bm25: r.score
        }));
      } catch {
        return [];
      }
    });
  }

  updateChunkEmbedding(memoryId: string, chunkIndex: number, modelId: string, vec: Float32Array): void {
    this.db.guard(() => {
      this.db.handle
        .prepare('UPDATE memory_chunks SET embedding_model_id = ?, embedding_blob = ? WHERE memory_id = ? AND chunk_index = ?')
        .run(modelId, toBlob(vec), memoryId, chunkIndex);
    });
  }

  updateContent(
    id: string,
    content: string,
    chunks: Array<{ text: string; embedding?: number[] | Float32Array; embeddingModelId?: string }>
  ): boolean {
    return this.db.tx(() => {
      const res = this.db.handle
        .prepare('UPDATE memories SET content = ?, updated_at = ? WHERE id = ?')
        .run(content, Date.now(), id);
      if (res.changes === 0) return false;
      this.db.handle.prepare('DELETE FROM memory_chunks WHERE memory_id = ?').run(id);
      this.db.handle.prepare('DELETE FROM memory_chunks_fts WHERE memory_id = ?').run(id);
      chunks.forEach((c, i) => {
        this.db.handle
          .prepare(
            'INSERT INTO memory_chunks (memory_id, chunk_index, text, embedding, embedding_model_id, embedding_blob) VALUES (?, ?, ?, ?, ?, ?)'
          )
          .run(id, i, c.text, null, c.embeddingModelId ?? null, toBlob(c.embedding));
        this.db.handle
          .prepare('INSERT INTO memory_chunks_fts (memory_id, chunk_index, text) VALUES (?, ?, ?)')
          .run(id, i, c.text);
      });
      return true;
    });
  }

  delete(id: string): boolean {
    return this.db.tx(() => {
      this.db.handle.prepare('DELETE FROM memory_chunks_fts WHERE memory_id = ?').run(id);
      return this.db.handle.prepare('DELETE FROM memories WHERE id = ?').run(id).changes > 0;
    });
  }
}

// ---- approvals ----------------------------------------------------------------------------------------------

export type ApprovalStatus = 'pending' | 'approved' | 'denied' | 'expired';

export interface ApprovalRow {
  id: string;
  missionId?: string;
  action: unknown;
  status: ApprovalStatus;
  reason?: string;
  requestedAt: number;
  decidedAt?: number;
}

const toApproval = (r: any): ApprovalRow => ({
  id: r.id,
  missionId: r.mission_id ?? undefined,
  action: JSON.parse(r.action),
  status: r.status,
  reason: r.reason ?? undefined,
  requestedAt: r.requested_at,
  decidedAt: r.decided_at ?? undefined
});

/** Approval requests for gated actions (inbox + screenshots in #238). */
export class ApprovalsRepo {
  constructor(private readonly db: AegisDb) {}

  request(missionId: string | null, action: unknown): string {
    const id = `ap_${crypto.randomUUID()}`;
    this.db.guard(() =>
      this.db.handle.prepare('INSERT INTO approvals (id, mission_id, action, status, requested_at) VALUES (?, ?, ?, ?, ?)').run(id, missionId, JSON.stringify(action), 'pending', Date.now())
    );
    return id;
  }

  decide(id: string, status: Exclude<ApprovalStatus, 'pending'>, reason?: string): boolean {
    return this.db.guard(
      () => this.db.handle.prepare("UPDATE approvals SET status = ?, reason = ?, decided_at = ? WHERE id = ? AND status = 'pending'").run(status, reason ?? null, Date.now(), id).changes > 0
    );
  }

  listPending(): ApprovalRow[] {
    return this.db.guard(() => this.db.handle.prepare("SELECT * FROM approvals WHERE status = 'pending' ORDER BY requested_at").all().map(toApproval));
  }

  get(id: string): ApprovalRow | undefined {
    return this.db.guard(() => {
      const r = this.db.handle.prepare('SELECT * FROM approvals WHERE id = ?').get(id);
      return r ? toApproval(r) : undefined;
    });
  }
}

// ---- action ledger ------------------------------------------------------------------------------------------

export interface LedgerRow {
  missionId: string;
  seq: number;
  action: string;
  reversible: boolean;
  undone: boolean;
  ts: number;
  data: unknown;
}

/** Durable mirror of the agent action ledger (undo state survives restart). */
export class ActionLedgerRepo {
  constructor(private readonly db: AegisDb) {}

  append(missionId: string, action: string, data: unknown, reversible: boolean): number {
    return this.db.tx(() => {
      const next = (this.db.handle.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM action_ledger WHERE mission_id = ?').get(missionId) as { n: number }).n;
      this.db.handle
        .prepare('INSERT INTO action_ledger (mission_id, seq, action, reversible, undone, ts, json) VALUES (?, ?, ?, ?, 0, ?, ?)')
        .run(missionId, next, action, reversible ? 1 : 0, Date.now(), JSON.stringify(data ?? null));
      return next;
    });
  }

  markUndone(missionId: string, seq: number): boolean {
    return this.db.guard(() => this.db.handle.prepare('UPDATE action_ledger SET undone = 1 WHERE mission_id = ? AND seq = ?').run(missionId, seq).changes > 0);
  }

  list(missionId: string): LedgerRow[] {
    return this.db.guard(() =>
      (this.db.handle.prepare('SELECT * FROM action_ledger WHERE mission_id = ? ORDER BY seq').all(missionId) as any[]).map(r => ({
        missionId: r.mission_id,
        seq: r.seq,
        action: r.action,
        reversible: r.reversible === 1,
        undone: r.undone === 1,
        ts: r.ts,
        data: JSON.parse(r.json)
      }))
    );
  }
}
