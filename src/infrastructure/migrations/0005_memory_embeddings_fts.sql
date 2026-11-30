-- #240 [PST-02] Real embeddings (Float32Array BLOB + model id), provenance, and FTS5 hybrid search
ALTER TABLE memories ADD COLUMN confidence REAL NOT NULL DEFAULT 1.0;
ALTER TABLE memories ADD COLUMN tainted INTEGER NOT NULL DEFAULT 0;
ALTER TABLE memories ADD COLUMN domain TEXT;
ALTER TABLE memories ADD COLUMN updated_at INTEGER;

ALTER TABLE memory_chunks ADD COLUMN embedding_model_id TEXT;
ALTER TABLE memory_chunks ADD COLUMN embedding_blob BLOB;

CREATE VIRTUAL TABLE IF NOT EXISTS memory_chunks_fts USING fts5(
  memory_id UNINDEXED,
  chunk_index UNINDEXED,
  text,
  tokenize = 'porter unicode61'
);

INSERT INTO memory_chunks_fts(memory_id, chunk_index, text)
  SELECT memory_id, chunk_index, text FROM memory_chunks;
