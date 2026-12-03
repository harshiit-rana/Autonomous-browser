import * as fs from 'node:fs';
import * as path from 'node:path';
import { test, expect } from './fixtures.js';
import { openUrl, verifierPasses } from './helpers.js';

const EVIDENCE_DIR = path.join(process.cwd(), 'docs', 'audits', 'evidence', '244');

test.describe('Conversation Threads, Carry-Over, Fork, Compare & Queue (#244)', () => {
  test.use({
    script: {
      build: ({ arenaUrl }) => [
        // Cold mission: 1 navigate -> done
        {
          expectPageContains: ['Web Arena'],
          respond: { tool: 'navigate', args: { url: `${arenaUrl}/shop` } },
        },
        {
          expectPageContains: ['Hardware Shop - Web Arena'],
          respond: {
            tool: 'done',
            args: {
              result: 'Found GPU RX-9000 at $799.',
              evidence: ['Hardware Express: GPU RX-9000 = $799'],
            },
          },
        },
        // Follow-up refinement: reuses stored evidence, 0 navigates -> done
        {
          expectPageContains: ['Hardware Shop - Web Arena'],
          respond: {
            tool: 'done',
            args: {
              result: 'product,price\nGPU RX-9000,$799',
              evidence: ['Hardware Express: GPU RX-9000 = $799'],
            },
          },
        },
      ],
    },
    verifierScript: {
      build: () => [
        verifierPasses('Find GPU price on Hardware Shop'),
        verifierPasses('Change the output to CSV'),
      ],
    },
  });

  test('runs research mission in thread, reuses evidence on follow-up, detects widening, forks & compares', async ({ app }) => {
    await openUrl(app, `${app.arena.baseUrl}/`);
    const win = app.chromePage;

    // Open Threads modal & create thread
    await win.locator('#threads-btn').click();
    await expect(win.locator('#threads-modal')).not.toHaveClass(/hidden/);
    await win.locator('#threads-new-title').fill('GPU Price Thread');
    await win.locator('#threads-create-btn').click();
    await expect(win.locator('#threads-list')).toContainText('GPU Price Thread');

    // Run cold mission with budget $1.00
    await win.locator('#thread-scope-budget').fill('1.00');
    await win.locator('#thread-followup-input').fill('Find GPU price on Hardware Shop');
    await win.locator('#thread-followup-btn').click();

    await expect(win.locator('#thread-messages-list')).toContainText('Found GPU RX-9000 at $799.', { timeout: 15000 });
    await expect(win.locator('#thread-carryover-input')).toHaveValue(/Found GPU RX-9000/);

    // Widening follow-up (budget $5.00 > $1.00) must trigger fresh approval banner
    await win.locator('#thread-scope-budget').fill('5.00');
    await win.locator('#thread-followup-input').fill('Change the output to CSV');
    await win.locator('#thread-followup-btn').click();
    await expect(win.locator('#thread-widening-banner')).not.toHaveClass(/hidden/);
    await expect(win.locator('#thread-widening-text')).toContainText('Spend cap widened');

    // Approve widened scope -> follow-up runs and completes with 0 extra page loads
    await win.locator('#thread-widening-approve-btn').click();
    await expect(win.locator('#thread-messages-list')).toContainText('product,price', { timeout: 15000 });

    // Fork & Compare Branches side-by-side
    await win.locator('#thread-fork-btn').click();
    await expect(win.locator('#threads-list')).toContainText('Fork of GPU Price Thread');
    await win.locator('#thread-compare-btn').click();
    await expect(win.locator('#thread-compare-box')).not.toHaveClass(/hidden/);
    await expect(win.locator('#thread-compare-box')).toContainText('Branch A');
    await expect(win.locator('#thread-compare-box')).toContainText('Branch B');

    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
    await win.screenshot({ path: path.join(EVIDENCE_DIR, 'threads_panel.png') });
  });
});
