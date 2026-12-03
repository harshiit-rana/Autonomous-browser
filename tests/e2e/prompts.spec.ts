import * as fs from 'node:fs';
import * as path from 'node:path';
import { test, expect } from './fixtures.js';

const EVIDENCE_DIR = path.join(process.cwd(), 'docs', 'audits', 'evidence', '245');

test.describe('System-Prompt Registry in Settings (#245)', () => {
  test('displays versioned roles, locked sections, cache boundary, evaluates overlay on fixtures, saves & reverts', async ({ app }) => {
    const win = app.chromePage;

    // Open Settings modal
    await win.locator('#settings-btn').click();
    await expect(win.locator('#settings-modal')).not.toHaveClass(/hidden/);

    // Verify Agent Prompts section renders roles, locked badge, version & cache boundary
    await expect(win.locator('#prompt-role-select')).toContainText('actor');
    await expect(win.locator('#prompt-version-badge')).toContainText('v1.0.0');
    await expect(win.locator('#prompt-cache-boundary')).toContainText('Stable prefix');
    await expect(win.locator('#prompt-sections-list')).toContainText('[LOCKED]');

    // Try overlay on fixtures
    await win.locator('#prompt-overlay-input').fill('Always prefer concise bullet points.');
    await win.locator('#prompt-try-fixtures-btn').scrollIntoViewIfNeeded();
    await win.locator('#prompt-try-fixtures-btn').click();
    await expect(win.locator('#prompt-overlay-status')).toContainText('passRate 100% -> 100%');

    // Save overlay
    await win.locator('#prompt-save-overlay-btn').click();
    await expect(win.locator('#prompt-overlay-status')).toContainText('Saved overlay for actor');

    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
    await win.screenshot({ path: path.join(EVIDENCE_DIR, 'agent_prompts_settings.png') });

    // Revert overlay
    await win.locator('#prompt-revert-overlay-btn').click();
    await expect(win.locator('#prompt-overlay-status')).toContainText('Reverted overlay for actor');
    await expect(win.locator('#prompt-overlay-input')).toHaveValue('');
  });
});
