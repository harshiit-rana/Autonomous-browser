# ADR 0013: Memory Embeddings, Hybrid Retrieval & Safety (#240 [PST-02])

## Status
Accepted

## Context
The legacy memory implementations (`semantic_memory.ts` 384-bucket word/trigram hash and `memory_store.ts` 64-dim hash) were orphaned, relied on `node:sqlite`, and produced bag-of-hashed-features vectors with zero synonym recall (e.g. "car" vs "automobile").

## Decision
1. **Single `MemoryService` (`src/memory/service.ts`)** backed by `better-sqlite3` (`MemoriesRepo` in `src/infrastructure/repos/safety_repo.ts`, schema migration `0005_memory_embeddings_fts.sql`).
2. **Pluggable `EmbeddingProvider`**:
   - **Remote / Local-daemon providers**: `GeminiEmbeddingProvider` (`text-embedding-004`), `OpenAIEmbeddingProvider` (`text-embedding-3-small`), and `OllamaEmbeddingProvider` (`nomic-embed-text` / `/api/embeddings`).
   - **Offline deterministic default**: `LocalSemanticEmbeddingProvider` (384-dim dense `Float32Array` combining concept-cluster semantic projection with subword features), guaranteeing zero-network, zero-native-binary-bloat operation in air-gapped environments and CI, while allowing seamless upgrade to any remote or ONNX provider.
   - Each chunk records `embedding_model_id` and `embedding_blob` (`Float32Array` BLOB). When the active `embedding_model_id` changes, `reembedStale()` re-embeds outdated chunks.
3. **Hybrid Retrieval with Reciprocal Rank Fusion (RRF)**:
   - Combines SQLite **FTS5 BM25** (`memory_chunks_fts`), **brute-force cosine similarity** over `Float32Array` BLOBs, and **recency**, fused with `score = sum(1 / (60 + rank))`.
4. **Content Hygiene & Poisoning Defence**:
   - Strips HTML to readable text, redacts PII via `PrivacyGovernor.redactPII`, enforces domain exclusions (banking/auth/gov + user list), and never records from incognito, demo, or replay missions.
   - Every memory carries `source: 'user' | 'agent' | 'page-derived'`, `missionId`, `confidence`, and `tainted` (`source === 'page-derived'`).
   - `page-derived` memories are strictly wrapped in `<untrusted_memory_data trust="untrusted">` when passed to `AgentLoop` and never placed in the system prompt.
