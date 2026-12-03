import * as assert from 'node:assert';
import { AegisDb } from '../src/infrastructure/db.js';
import { MemoriesRepo } from '../src/infrastructure/repos/safety_repo.js';
import { MemoryService, LocalSemanticEmbeddingProvider, cosineSimilarity } from '../src/memory/service.js';
import { SecretVault } from '../src/security/secret_vault.js';

async function runTests() {
  console.log('--- Testing MemoryService & Hybrid Search (#240 [PST-02]) ---');
  const db = AegisDb.open(':memory:');
  const repo = new MemoriesRepo(db);
  const service = new MemoryService(repo);
  const embedder = new LocalSemanticEmbeddingProvider();

  await service.store({
    kind: 'page',
    content: 'Hacker News: Show HN: Project Aegis, an autonomous multi-agent browser with MCTS planning and prompt injection defenses.',
    source: 'page-derived',
    url: 'https://news.ycombinator.com'
  });
  await service.store({
    kind: 'page',
    content: 'GitHub Actions - Automated CI/CD Pipelines: Build, test, and deploy code with world-class CI/CD.',
    source: 'page-derived',
    url: 'https://github.com/features/actions'
  });
  await service.store({
    kind: 'page',
    content: 'Claude 3.5 Sonnet - Next-Gen Intelligence with enhanced tool use and multi-modal understanding.',
    source: 'page-derived',
    url: 'https://anthropic.com/claude'
  });

  // 1. Test FTS + Hybrid Search
  const ftsResults = await service.search('Aegis multi-agent', { k: 5 });
  assert.strictEqual(ftsResults.length >= 1, true);
  assert.strictEqual(ftsResults[0].memory.domain, 'news.ycombinator.com');

  // 2. Test Vector Embedding & Cosine Similarity
  const [v1, v2, v3] = await embedder.embed([
    'Autonomous AI agent browser planning',
    'Autonomous agent browsing web tool',
    'Cooking delicious Italian pasta recipes'
  ]);
  const simRelated = cosineSimilarity(v1, v2);
  const simUnrelated = cosineSimilarity(v1, v3);
  assert.strictEqual(simRelated > simUnrelated, true);

  // 3. Test Hybrid Search
  const hybridResults = await service.search('CI/CD developer workflow', { k: 5 });
  assert.strictEqual(hybridResults.length >= 1, true);
  assert.strictEqual(hybridResults[0].memory.domain, 'github.com');

  db.close();
  console.log('✓ MemoryService tests passed!\n');

  console.log('--- Testing SecretVault Masking & Placeholder Substitution ---');
  const masked = SecretVault.maskHighEntropyTokens('key=sk-proj-test1234567890abcdef');
  assert.ok(masked.includes('[MASKED_API_KEY]'));
  console.log('✓ SecretVault tests passed!');
}

runTests().catch(err => {
  console.error(err);
  process.exit(1);
});
