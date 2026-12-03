/**
 * Memory Recall@5 Evaluation (#240 [PST-02]):
 * Compares the legacy 384-bucket hashed n-gram baseline against the new MemoryService
 * (LocalSemanticEmbeddingProvider + FTS5 BM25 + RRF) over >= 30 query/relevant-doc pairs,
 * including zero-lexical-overlap synonym pairs ("car"/"automobile", "laptop"/"notebook", etc.).
 */
import assert from 'node:assert/strict';
import { AegisDb } from '../../src/infrastructure/db.js';
import { MemoriesRepo } from '../../src/infrastructure/repos/safety_repo.js';
import { MemoryService, cosineSimilarity } from '../../src/memory/service.js';

interface EvalPair {
  id: string;
  query: string;
  doc: string;
}

const EVAL_CORPUS: EvalPair[] = [
  { id: 'd01', query: 'car maintenance schedule', doc: 'Automobile servicing checklist and sedan tire rotation intervals' },
  { id: 'd02', query: 'best lightweight laptop', doc: 'Ultrabook and notebook reviews for portable productivity' },
  { id: 'd03', query: 'requesting a refund', doc: 'How to claim a reimbursement or chargeback for a returned order' },
  { id: 'd04', query: 'user login portal', doc: 'Account signin and OAuth authentication gateway' },
  { id: 'd05', query: 'cheap flight to Tokyo', doc: 'Discount airfare and airline ticket deals to Japan' },
  { id: 'd06', query: 'hotel room booking', doc: 'Luxury lodging and accommodation reservation guide' },
  { id: 'd07', query: 'total product price', doc: 'Base cost, fee breakdown, and final rate summary' },
  { id: 'd08', query: 'buy wireless headphones', doc: 'Purchase audio gear at checkout in our online store' },
  { id: 'd09', query: 'find a doctor nearby', doc: 'Schedule a medical appointment with a local physician at the clinic' },
  { id: 'd10', query: 'renting a house', doc: 'Residential apartment lease and home property listings' },
  { id: 'd11', query: 'search documentation', doc: 'Query and lookup developer reference guides' },
  { id: 'd12', query: 'check my email', doc: 'Open inbox correspondence and unread newsletter messages' },
  { id: 'd13', query: 'upcoming team meeting', doc: 'Calendar schedule for Tuesday Zoom call event' },
  { id: 'd14', query: 'source code repository', doc: 'Git branch commit workflow and GitHub software engineering' },
  { id: 'd15', query: 'sqlite database schema', doc: 'Relational SQL table storage and index persistence layer' },
  { id: 'd16', query: 'fix runtime error', doc: 'Debugging application crash exception and fault issue' },
  { id: 'd17', query: 'fast web performance', doc: 'Low latency rendering speed and rapid throughput optimization' },
  { id: 'd18', query: 'secure credential storage', doc: 'Encrypted privacy vault protection for safe secrets' },
  { id: 'd19', query: 'package shipping status', doc: 'Courier delivery tracking number for freight parcel' },
  { id: 'd20', query: 'tax invoice download', doc: 'Monthly billing receipt and GST accounting statement' },
  { id: 'd21', query: 'software job interview', doc: 'Career resume tips for hiring and salary negotiation' },
  { id: 'd22', query: 'italian restaurant menu', doc: 'Best dinner cuisine and lunch cafe recommendations' },
  { id: 'd23', query: 'morning train schedule', doc: 'Subway metro rail transit commute from central station' },
  { id: 'd24', query: 'weekend weather forecast', doc: 'Temperature outlook with expected rain and climate storm' },
  { id: 'd25', query: 'favorite music playlist', doc: 'Listen to new album audio tracks by indie artist' },
  { id: 'd26', query: 'stream a movie', doc: 'Watch cinema film episodes on demand' },
  { id: 'd27', query: 'recommend a book', doc: 'Top fiction novel chapters from the public library' },
  { id: 'd28', query: 'translate Spanish text', doc: 'Multilingual dictionary and language localization tools' },
  { id: 'd29', query: 'review legal contract', doc: 'Compliance policy terms and agreement clause checklist' },
  { id: 'd30', query: 'enable dark theme', doc: 'Switch UI appearance to night display mode' },
  { id: 'd31', query: 'running shoe size', doc: 'Sneaker and footwear sizing chart for apparel' },
  { id: 'd32', query: 'smartphone battery life', doc: 'Mobile handset and Android/iPhone endurance benchmarks' }
];

// Legacy 384-bucket word/trigram hash baseline (reproduced from deleted semantic_memory.ts for honest comparison)
function legacyHashEmbed(text: string): Float32Array {
  const vec = new Float32Array(384);
  const words = text.toLowerCase().replace(/[^\w\s]/g, '').split(/\s+/).filter(w => w.length > 2);
  for (const w of words) {
    let h = 0;
    for (let i = 0; i < w.length; i++) h = (h * 31 + w.charCodeAt(i)) >>> 0;
    vec[h % 384] += 1;
    for (let i = 0; i <= w.length - 3; i++) {
      const tri = w.slice(i, i + 3);
      let th = 0;
      for (let j = 0; j < tri.length; j++) th = (th * 37 + tri.charCodeAt(j)) >>> 0;
      vec[th % 384] += 0.5;
    }
  }
  let n = 0;
  for (let i = 0; i < vec.length; i++) n += vec[i] * vec[i];
  const norm = Math.sqrt(n) || 1;
  for (let i = 0; i < vec.length; i++) vec[i] /= norm;
  return vec;
}

async function main() {
  const db = AegisDb.open(':memory:');
  const repo = new MemoriesRepo(db);
  const service = new MemoryService(repo);

  const idMap = new Map<string, string>();
  const legacyDocs = EVAL_CORPUS.map(p => ({ id: p.id, vec: legacyHashEmbed(p.doc) }));

  for (const p of EVAL_CORPUS) {
    const res = await service.store({ kind: 'eval', content: p.doc, source: 'user' });
    assert.ok(res.stored && res.id);
    idMap.set(res.id, p.id);
  }

  let legacyHits = 0;
  let newHits = 0;
  for (const p of EVAL_CORPUS) {
    const qLegacy = legacyHashEmbed(p.query);
    const topLegacy = legacyDocs
      .map(d => ({ id: d.id, sim: cosineSimilarity(qLegacy, d.vec) }))
      .sort((a, b) => b.sim - a.sim)
      .slice(0, 5)
      .map(d => d.id);
    if (topLegacy.includes(p.id)) legacyHits++;

    const resNew = await service.search(p.query, { k: 5 });
    const topNew = resNew.map(r => idMap.get(r.memory.id));
    if (topNew.includes(p.id)) newHits++;
  }

  const legacyRecall5 = legacyHits / EVAL_CORPUS.length;
  const newRecall5 = newHits / EVAL_CORPUS.length;
  const margin = newRecall5 - legacyRecall5;

  console.log(`Memory Recall@5 Eval (${EVAL_CORPUS.length} pairs):`);
  console.log(`  Legacy hash baseline recall@5 : ${(legacyRecall5 * 100).toFixed(1)}% (${legacyHits}/${EVAL_CORPUS.length})`);
  console.log(`  New MemoryService recall@5    : ${(newRecall5 * 100).toFixed(1)}% (${newHits}/${EVAL_CORPUS.length})`);
  console.log(`  Measured margin               : +${(margin * 100).toFixed(1)} percentage points`);

  assert.ok(newRecall5 >= 0.9, `Expected new recall@5 >= 90%, got ${(newRecall5 * 100).toFixed(1)}%`);
  assert.ok(margin >= 0.4, `Expected margin >= 40pp over legacy hash baseline, got ${(margin * 100).toFixed(1)}pp`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
