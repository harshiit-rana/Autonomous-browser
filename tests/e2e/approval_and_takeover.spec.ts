/**
 * Real-App E2E (#238 [LIV-07]):
 * - Idle Pause/Takeover buttons stay disabled
 * - Cross-origin navigation opens #approval-inbox with accurate origin ('localhost', never '0.1')
 * - Approving executes the action, records into ActionLedger, updates #undo-btn & #reversibility-badge
 * - Clicking #undo-btn reverses the last local action
 * - Ctrl+Shift+X triggers Kill Switch cleanly
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test, expect } from './fixtures.js';
import { openUrl, startMission, waitForStatus, verifierPasses } from './helpers.js';

const EVIDENCE_DIR = path.join(process.cwd(), 'docs', 'audits', 'evidence', '238');

test.describe('Approval Inbox, Reversibility & Kill Switch (#238)', () => {
  test.use({
    script: {
      build: ({ arenaUrl }) => {
        const port = new URL(arenaUrl).port;
        return [
          {
            expectPageContains: ['Web Arena'],
            respond: { tool: 'navigate', args: { url: `http://localhost:${port}/shop` } }
          },
          {
            expectPageContains: ['Hardware Shop - Web Arena'],
            respond: { tool: 'done', args: { result: 'Cross-origin navigation approved and completed.', evidence: ['Hardware Express'] } }
          }
        ];
      }
    },
    verifierScript: { build: () => [verifierPasses('Cross-origin navigation approved and completed.')] }
  });

  test('renders approval card with accurate origin, records reversible actions, undoes, and handles Ctrl+Shift+X', async ({ app }) => {
    // Idle state: Pause & Takeover must be disabled (fixes D8)
    await expect(app.chromePage.locator('#pause-agent-btn')).toBeDisabled();
    await expect(app.chromePage.locator('#takeover-btn')).toBeDisabled();

    await openUrl(app, `${app.arena.baseUrl}/`);
    await startMission(app, 'open the shop on localhost');

    // Wait for Approval Inbox card for localhost (out-of-scope navigation from 127.0.0.1)
    const inbox = app.chromePage.locator('#approval-inbox');
    await expect(inbox).not.toHaveClass(/hidden/, { timeout: 15_000 });
    const card = inbox.locator('.approval-card').first();
    await expect(card.locator('.approval-origin')).toHaveText('localhost');

    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
    await app.chromePage.screenshot({ path: path.join(EVIDENCE_DIR, 'approval_inbox.png') });

    // Approve the cross-origin navigation
    await card.locator('button[data-action="approve"]').click();
    await expect(inbox).toHaveClass(/hidden/, { timeout: 10_000 });

    const done = await waitForStatus(app, ['completed', 'failed', 'cancelled']);
    expect(done.status, done.message).toBe('completed');

    // ActionLedger badge & Undo button update
    await expect.poll(async () => {
      return app.chromePage.locator('#undo-btn').textContent();
    }, { timeout: 10_000 }).toMatch(/Undo \(\d+\)/);

    await expect(app.chromePage.locator('#reversibility-badge')).not.toHaveClass(/hidden/);

    // Undo last reversible action
    await app.chromePage.locator('#undo-btn').click();
    await expect.poll(async () => {
      return app.chromePage.locator('#evidence-feed').textContent();
    }, { timeout: 5_000 }).toContain('[Undo]');

    // Ctrl+Shift+X Kill Switch shortcut works cleanly
    await app.chromePage.keyboard.press('Control+Shift+X');
    await expect.poll(async () => {
      return app.chromePage.locator('#evidence-feed').textContent();
    }, { timeout: 5_000 }).toContain('Ctrl+Shift+X');
  });
});
