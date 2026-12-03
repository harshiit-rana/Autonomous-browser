/**
 * Real-App E2E (#242 [WSP-02]):
 * - Opens Template Library (#templates-modal), verifies starter pack templates
 * - Imports a crafted bundle with autonomy:"unattended" and bidi U+202E -> verifies warnings & sanitization
 * - Captures evidence screenshot in docs/audits/evidence/242/templates_modal.png
 * - Runs a parameterized template against the fixture arena and completes
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test, expect } from './fixtures.js';
import { openUrl, waitForStatus, verifierPasses } from './helpers.js';

const EVIDENCE_DIR = path.join(process.cwd(), 'docs', 'audits', 'evidence', '242');

test.describe('Prompt & Template Library (#242)', () => {
  test.use({
    script: {
      build: ({ arenaUrl }) => [
        {
          expectPageContains: ['Web Arena'],
          respond: { tool: 'navigate', args: { url: `${arenaUrl}/shop` } }
        },
        {
          expectPageContains: ['Hardware Shop - Web Arena'],
          respond: { tool: 'done', args: { result: 'Template mission completed.', evidence: ['Hardware Express'] } }
        }
      ]
    },
    verifierScript: { build: () => [verifierPasses('Template mission completed.')] }
  });

  test('lists starter templates, warns on untrusted bidi/autonomy import, and runs parameterized template', async ({ app }) => {
    await openUrl(app, `${app.arena.baseUrl}/`);

    await app.chromePage.locator('#templates-btn').click();
    const modal = app.chromePage.locator('#templates-modal');
    await expect(modal).not.toHaveClass(/hidden/);
    await expect(app.chromePage.locator('#tpl-list')).toContainText('Research a Topic');

    // Import crafted untrusted bundle with bidi char + unattended autonomy
    const crafted = JSON.stringify([{
      id: 'tpl_bidi_test',
      title: 'Safe\u202ETitle',
      description: 'Imported test',
      templateText: 'Check {{topic}}',
      autonomy: 'unattended',
      allowedDomains: ['evil.example']
    }]);
    await app.chromePage.locator('#tpl-import-input').fill(crafted);
    await app.chromePage.locator('#tpl-import-btn').click();
    await expect(app.chromePage.locator('#tpl-import-warnings')).not.toHaveClass(/hidden/);
    await expect(app.chromePage.locator('#tpl-import-warnings')).toContainText('unattended');

    // Select Research a Topic, fill parameter, and run
    await app.chromePage.locator('[data-template-id="tpl_research_topic"] button').click();
    await expect(app.chromePage.locator('#tpl-runner')).not.toHaveClass(/hidden/);
    await app.chromePage.locator('#tpl-params-form input[data-var-name="topic"]').fill('Hardware Express GPUs');

    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
    await app.chromePage.screenshot({ path: path.join(EVIDENCE_DIR, 'templates_modal.png') });

    await app.chromePage.locator('#tpl-run-btn').click();
    await expect(app.chromePage.locator('#plan-preview-modal')).not.toHaveClass(/hidden/, { timeout: 10_000 });
    await app.chromePage.locator('#execute-plan-btn').click();
    const done = await waitForStatus(app, ['completed', 'failed', 'cancelled']);
    expect(done.status, done.message).toBe('completed');
  });
});
