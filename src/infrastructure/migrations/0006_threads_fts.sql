-- 0006_threads_fts: Conversation threads pinning, status filtering, rich message metadata & FTS5 search (#244 [WSP-04])

ALTER TABLE threads ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
ALTER TABLE threads ADD COLUMN status TEXT NOT NULL DEFAULT 'idle';

ALTER TABLE messages ADD COLUMN id TEXT;
ALTER TABLE messages ADD COLUMN kind TEXT NOT NULL DEFAULT 'user';
ALTER TABLE messages ADD COLUMN provenance TEXT;
ALTER TABLE messages ADD COLUMN event_range TEXT;

CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
  thread_id UNINDEXED,
  content,
  tokenize='porter unicode61'
);

INSERT INTO messages_fts(thread_id, content)
SELECT thread_id, content FROM messages;

CREATE TRIGGER IF NOT EXISTS messages_fts_ai AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts(thread_id, content) VALUES (new.thread_id, new.content);
END;

CREATE TRIGGER IF NOT EXISTS messages_fts_ad AFTER DELETE ON messages BEGIN
  DELETE FROM messages_fts WHERE thread_id = old.thread_id AND content = old.content;
END;
