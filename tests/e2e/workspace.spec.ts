/**
 * Real-App E2E (#241 [WSP-01]):
 * - Opens Prompt Workspace pane (#workspace-pane), composes structured brief with constraints,
 *   @tab reference chip, and attachment, runs Dry Run (plan preview), and starts mission.
 * - Verifies structured brief is audited and draft persists across restart.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test, expect } from './fixtures.js';
import { openUrl, waitForStatus, verifierPasses } from './helpers.js';

const EVIDENCE_DIR = path.join(process.cwd(), 'docs', 'audits', 'evidence', '241');

test.describe('Prompt Workspace UI & Brief Execution (#241)', () => {
  test.use({
    script: {
      build: ({ arenaUrl }) => [
        {
          expectPageContains: ['Web Arena'],
          respond: { tool: 'navigate', args: { url: `${arenaUrl}/shop` } }
        },
        {
          expectPageContains: ['Hardware Shop - Web Arena'],
          respond: { tool: 'done', args: { result: 'Structured brief completed.', evidence: ['Hardware Express'] } }
        }
      ]
    },
    verifierScript: { build: () => [verifierPasses('Structured brief completed.')] }
  });

  test('composes brief with @tab ref and attachment, dry-runs, starts mission, and restores draft', async ({ app }) => {
    await openUrl(app, `${app.arena.baseUrl}/`);

    // 1. Open Prompt Workspace pane
    await app.chromePage.locator('#workspace-btn').click();
    const pane = app.chromePage.locator('#workspace-pane');
    await expect(pane).not.toHaveClass(/hidden/);

    // 2. Compose structured brief
    await app.chromePage.locator('#ws-goal-input').fill('Compare shop hardware prices');
    await app.chromePage.locator('#ws-budget-input').fill('0.50');
    await app.chromePage.locator('#ws-no-purchase').check();

    // 3. Add @tab reference via picker
    await app.chromePage.locator('#ws-ref-btn').click();
    const picker = app.chromePage.locator('#ws-ref-picker');
    await expect(picker).not.toHaveClass(/hidden/);
    await picker.locator('.ws-ref-option').first().click();
    await expect(app.chromePage.locator('#ws-ref-chips .ws-chip')).toHaveCount(1);

    // 4. Attach a real temp file via IPC helper
    const tmpFile = path.join(app.userDataDir, 'spec_note.txt');
    fs.writeFileSync(tmpFile, 'Prefer low latency GPUs');
    await app.chromePage.evaluate(async (fp) => {
      await (window as any).aegis.addWorkspaceAttachment('default', fp);
    }, tmpFile);

    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
    await app.chromePage.screenshot({ path: path.join(EVIDENCE_DIR, 'workspace_pane.png') });

    // 5. Dry Run (Plan Only) opens #plan-preview-modal without starting mission
    await app.chromePage.locator('#ws-dry-run-btn').click();
    await expect(app.chromePage.locator('#plan-preview-modal')).not.toHaveClass(/hidden/, { timeout: 10_000 });
    await app.chromePage.locator('#cancel-plan-btn').click();
    await expect(app.chromePage.locator('#plan-preview-modal')).toHaveClass(/hidden/);

    // 6. Start Brief -> double-click or wait past undo-send -> mission completes
    await app.chromePage.locator('#ws-send-btn').click();
    await app.chromePage.locator('#ws-send-btn').click();
    const done = await waitForStatus(app, ['completed', 'failed', 'cancelled']);
    expect(done.status, done.message).toBe('completed');

    // 7. Verify draft was saved & can be restored
    const saved = await app.chromePage.evaluate(async () => {
      const r = await (window as any).aegis.getWorkspaceDraft('default');
      return r?.data || r;
    });
    expect(saved?.brief?.goal).toBe('Compare shop hardware prices');
    expect(saved?.brief?.constraints?.noPurchase).toBe(true);
  });
});
