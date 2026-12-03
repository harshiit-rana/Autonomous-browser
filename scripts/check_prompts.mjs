#!/usr/bin/env node
/**
 * CI Prompt Registry Guard (#245 [WSP-05])
 * Verifies every prompts/*.md file has valid front-matter (id, version, models, changelog)
 * and <!-- locked:start -->...<!-- locked:end --> blocks, and verifies evals/results/*.json exists.
 * If prompts/*.md changed in git diff without a version/changelog change, exits non-zero.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execSync } from 'node:child_process';

const root = process.cwd();
const promptsDir = path.join(root, 'prompts');
const evalsDir = path.join(root, 'evals', 'results');

if (!fs.existsSync(promptsDir)) {
  console.error('prompts/ directory is missing');
  process.exit(1);
}

const files = fs.readdirSync(promptsDir).filter((f) => f.endsWith('.md'));
if (files.length < 5) {
  console.error(`Expected at least 5 role prompts in prompts/, found ${files.length}`);
  process.exit(1);
}

for (const file of files) {
  const full = path.join(promptsDir, file);
  const raw = fs.readFileSync(full, 'utf-8');
  const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!fmMatch) {
    console.error(`Missing YAML front-matter in ${file}`);
    process.exit(1);
  }
  const fm = fmMatch[1];
  for (const key of ['id:', 'version:', 'models:', 'changelog:']) {
    if (!fm.includes(key)) {
      console.error(`Missing front-matter key "${key}" in ${file}`);
      process.exit(1);
    }
  }
  const lockedStarts = (raw.match(/<!--\s*locked:start/g) || []).length;
  const lockedEnds = (raw.match(/<!--\s*locked:end\s*-->/g) || []).length;
  if (lockedStarts === 0 || lockedStarts !== lockedEnds) {
    console.error(`Invalid locked section markers in ${file} (starts=${lockedStarts}, ends=${lockedEnds})`);
    process.exit(1);
  }
}

if (!fs.existsSync(evalsDir) || fs.readdirSync(evalsDir).filter((f) => f.endsWith('.json')).length === 0) {
  console.error('Missing eval record in evals/results/<date>.json');
  process.exit(1);
}

// Check git diff if available: any modified prompt in working tree/HEAD must include a changelog/version line in diff
try {
  const diffFiles = execSync('git diff --name-only HEAD -- prompts/', { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] })
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const df of diffFiles) {
    const patch = execSync(`git diff HEAD -- "${df}"`, { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] });
    if (patch && !patch.includes('changelog:') && !patch.includes('version:')) {
      console.error(`Prompt ${df} changed without a version or changelog bump!`);
      process.exit(1);
    }
  }
} catch {
  // Ignore if not in a git repo or HEAD unavailable
}

console.log(`✓ check_prompts: ${files.length} role prompts verified with locked sections and eval records.`);
