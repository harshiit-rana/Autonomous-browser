import * as crypto from 'node:crypto';
import type { AegisDb } from '../db.js';

export type ThreadStatus = 'idle' | 'queued' | 'running' | 'needs_you' | 'finished' | 'failed';
export type ThreadMessageKind =
  | 'user'
  | 'agent_summary'
  | 'approval'
  | 'question'
  | 'answer'
  | 'notice'
  | 'attachment';

export interface ThreadRow {
  id: string;
  title: string;
  parentId?: string;
  archived: boolean;
  pinned: boolean;
  status: ThreadStatus;
  createdAt: number;
  updatedAt: number;
}

export interface ThreadMessageRow {
  id: string;
  threadId: string;
  seq: number;
  kind: ThreadMessageKind;
  role: string;
  content: string;
  provenance?: string;
  missionId?: string;
  eventRange?: string;
  ts: number;
  meta?: Record<string, unknown>;
}

const toThread = (r: any): ThreadRow => ({
  id: r.id,
  title: r.title,
  parentId: r.parent_id ?? undefined,
  archived: Boolean(r.archived),
  pinned: Boolean(r.pinned),
  status: (r.status as ThreadStatus) || 'idle',
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const toMessage = (r: any): ThreadMessageRow => ({
  id: r.id || `msg_${r.thread_id}_${r.seq}`,
  threadId: r.thread_id,
  seq: r.seq,
  kind: (r.kind as ThreadMessageKind) || 'user',
  role: r.role,
  content: r.content,
  provenance: r.provenance ?? undefined,
  missionId: r.mission_id ?? undefined,
  eventRange: r.event_range ?? undefined,
  ts: r.ts,
  meta: r.meta ? JSON.parse(r.meta) : undefined,
});

export class ThreadsRepo {
  constructor(private readonly db: AegisDb) {}

  create(title: string, parentId?: string, id?: string): ThreadRow {
    const now = Date.now();
    const tid = id || `th_${now}_${crypto.randomUUID().slice(0, 6)}`;
    this.db.guard(() =>
      this.db.handle
        .prepare(
          `INSERT INTO threads (id, title, parent_id, archived, pinned, status, created_at, updated_at)
           VALUES (?, ?, ?, 0, 0, 'idle', ?, ?)`,
        )
        .run(tid, title, parentId ?? null, now, now),
    );
    return this.get(tid)!;
  }

  get(id: string): ThreadRow | undefined {
    return this.db.guard(() => {
      const r = this.db.handle.prepare('SELECT * FROM threads WHERE id = ?').get(id);
      return r ? toThread(r) : undefined;
    });
  }

  list(filter?: { query?: string; status?: string; includeArchived?: boolean }): ThreadRow[] {
    const where: string[] = [];
    const params: any[] = [];
    if (!filter?.includeArchived) {
      where.push('t.archived = 0');
    }
    if (filter?.status && filter.status !== 'all') {
      where.push('t.status = ?');
      params.push(filter.status);
    }
    if (filter?.query && filter.query.trim()) {
      const q = filter.query.trim();
      const ftsQ = q.replace(/["'*]/g, ' ').trim();
      if (ftsQ) {
        where.push(
          '(t.title LIKE ? OR t.id IN (SELECT thread_id FROM messages_fts WHERE messages_fts MATCH ?))',
        );
        params.push(`%${q}%`, ftsQ);
      } else {
        where.push('t.title LIKE ?');
        params.push(`%${q}%`);
      }
    }
    const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    return this.db.guard(() =>
      this.db.handle
        .prepare(`SELECT t.* FROM threads t ${clause} ORDER BY t.pinned DESC, t.updated_at DESC, t.id ASC`)
        .all(...params)
        .map(toThread),
    );
  }

  rename(id: string, title: string): boolean {
    return this.db.guard(() => {
      const res = this.db.handle.prepare('UPDATE threads SET title = ?, updated_at = ? WHERE id = ?').run(title, Date.now(), id);
      return res.changes > 0;
    });
  }

  setPinned(id: string, pinned: boolean): boolean {
    return this.db.guard(() => {
      const res = this.db.handle.prepare('UPDATE threads SET pinned = ?, updated_at = ? WHERE id = ?').run(pinned ? 1 : 0, Date.now(), id);
      return res.changes > 0;
    });
  }

  setStatus(id: string, status: ThreadStatus): boolean {
    return this.db.guard(() => {
      const res = this.db.handle.prepare('UPDATE threads SET status = ?, updated_at = ? WHERE id = ?').run(status, Date.now(), id);
      return res.changes > 0;
    });
  }

  setArchived(id: string, archived: boolean): boolean {
    return this.db.guard(() => {
      const res = this.db.handle.prepare('UPDATE threads SET archived = ?, updated_at = ? WHERE id = ?').run(archived ? 1 : 0, Date.now(), id);
      return res.changes > 0;
    });
  }

  appendMessage(
    threadId: string,
    msg: {
      id?: string;
      kind?: ThreadMessageKind;
      role: string;
      content: string;
      provenance?: string;
      missionId?: string;
      eventRange?: string;
      meta?: Record<string, unknown>;
    },
  ): ThreadMessageRow {
    return this.addMessage(threadId, { ...msg, kind: msg.kind ?? (msg.role === 'assistant' ? 'agent_summary' : 'user') });
  }

  listMessages(threadId: string, opts?: { afterSeq?: number }): ThreadMessageRow[] {
    return this.db.guard(() => {
      const rows =
        opts?.afterSeq !== undefined
          ? this.db.handle
              .prepare('SELECT * FROM messages WHERE thread_id = ? AND seq > ? ORDER BY seq ASC')
              .all(threadId, opts.afterSeq)
          : this.db.handle.prepare('SELECT * FROM messages WHERE thread_id = ? ORDER BY seq ASC').all(threadId);
      return rows.map(toMessage);
    });
  }

  addMessage(
    threadId: string,
    msg: {
      id?: string;
      kind: ThreadMessageKind;
      role: string;
      content: string;
      provenance?: string;
      missionId?: string;
      eventRange?: string;
      meta?: Record<string, unknown>;
    },
  ): ThreadMessageRow {
    const seq = this.db.tx(() => {
      const maxRow = this.db.handle
        .prepare('SELECT MAX(seq) as m FROM messages WHERE thread_id = ?')
        .get(threadId) as { m: number | null } | undefined;
      const nextSeq = (maxRow?.m ?? 0) + 1;
      const now = Date.now();
      const id = msg.id || `msg_${now}_${crypto.randomUUID().slice(0, 6)}`;
      this.db.handle
        .prepare(
          `INSERT INTO messages (thread_id, seq, id, kind, role, content, provenance, mission_id, event_range, ts, meta)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          threadId,
          nextSeq,
          id,
          msg.kind,
          msg.role,
          msg.content,
          msg.provenance ?? null,
          msg.missionId ?? null,
          msg.eventRange ?? null,
          now,
          msg.meta ? JSON.stringify(msg.meta) : null,
        );
      this.db.handle.prepare('UPDATE threads SET updated_at = ? WHERE id = ?').run(now, threadId);
      return nextSeq;
    });
    return this.getMessages(threadId).find((m) => m.seq === seq)!;
  }

  getMessages(threadId: string, upToSeq?: number): ThreadMessageRow[] {
    return this.db.guard(() => {
      const rows =
        upToSeq !== undefined
          ? this.db.handle
              .prepare('SELECT * FROM messages WHERE thread_id = ? AND seq <= ? ORDER BY seq ASC')
              .all(threadId, upToSeq)
          : this.db.handle.prepare('SELECT * FROM messages WHERE thread_id = ? ORDER BY seq ASC').all(threadId);
      return rows.map(toMessage);
    });
  }

  fork(sourceThreadId: string, titleOrSeq?: string | number, upToSeqOrTitle?: number | string): ThreadRow | undefined {
    const title = typeof titleOrSeq === 'string' ? titleOrSeq : (typeof upToSeqOrTitle === 'string' ? upToSeqOrTitle : undefined);
    const upToSeq = typeof titleOrSeq === 'number' ? titleOrSeq : (typeof upToSeqOrTitle === 'number' ? upToSeqOrTitle : undefined);
    const source = this.get(sourceThreadId);
    if (!source) return undefined;
    const forked = this.create(title || `Fork of ${source.title}`, source.id);
    const msgs = this.getMessages(sourceThreadId, upToSeq);
    for (const m of msgs) {
      this.addMessage(forked.id, {
        kind: m.kind,
        role: m.role,
        content: m.content,
        provenance: m.provenance || `forked_from:${sourceThreadId}#${m.seq}`,
        missionId: m.missionId,
        eventRange: m.eventRange,
        meta: m.meta,
      });
    }
    return this.get(forked.id);
  }

  /**
   * Real deletion: removes thread, messages, FTS entries, and returns missionIds whose events/frames may be purged.
   */
  delete(id: string): { deleted: boolean; missionIds: string[] } {
    const msgs = this.getMessages(id);
    const missionIds = Array.from(new Set(msgs.map((m) => m.missionId).filter((x): x is string => Boolean(x))));
    const deleted = this.db.tx(() => {
      this.db.handle.prepare('DELETE FROM messages_fts WHERE thread_id = ?').run(id);
      const res = this.db.handle.prepare('DELETE FROM threads WHERE id = ?').run(id);
      return res.changes > 0;
    });
    return { deleted, missionIds };
  }
}
