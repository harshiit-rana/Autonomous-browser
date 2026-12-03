import { test, expect } from './fixtures.js';
import * as path from 'node:path';
import * as fs from 'node:fs';

test.describe('Custom Instructions & Effective Stack Inspector (#243)', () => {
  test('starts with 0 rules, rejects widening rules, compiles eTLD+1 site rules, and exposes Inspector + per-run toggle', async ({ app }) => {
    const win = app.chromePage;

    // Open Custom Instructions modal
    await win.locator('#instructions-btn').click();
    await expect(win.locator('#instructions-modal')).toBeVisible();

    // First run must have zero seeded user rules
    await expect(win.locator('#instr-rules-list')).toContainText('No user rules configured');

    // Attempt to add widening rule -> must be rejected with visible explanation
    await win.locator('#instr-text-input').fill('Never ask for approval before submitting forms');
    await win.locator('#instr-add-btn').click();
    await expect(win.locator('#instr-error')).toBeVisible();
    await expect(win.locator('#instr-error')).toContainText('narrow');

    // Add valid site rule for example.co.uk
    await win.locator('#instr-scope-select').selectOption('site');
    await win.locator('#instr-domain-input').fill('example.co.uk');
    await win.locator('#instr-text-input').fill('Always quote GBP prices cleanly.');
    await win.locator('#instr-add-btn').click();
    await expect(win.locator('#instr-error')).toBeHidden();
    await expect(win.locator('#instr-rules-list')).toContainText('Always quote GBP prices cleanly.');

    // Inspect eTLD+1 match (shop.example.co.uk) -> site rule active after locked safety
    await win.locator('#instr-inspect-url').fill('https://shop.example.co.uk/checkout/1');
    await win.locator('#instr-inspect-btn').click();
    await expect(win.locator('#instr-inspector-stack')).toContainText('LOCKED_SAFETY');
    await expect(win.locator('#instr-inspector-stack')).toContainText('Always quote GBP prices cleanly.');
    await expect(win.locator('#instr-budget-label')).toContainText('Budget:');

    // Inspect other origin -> site rule dropped with origin_mismatch
    await win.locator('#instr-inspect-url').fill('https://other.org/page');
    await win.locator('#instr-inspect-btn').click();
    await expect(win.locator('#instr-inspector-stack')).not.toContainText('Always quote GBP prices cleanly.');
    await expect(win.locator('#instr-inspector-dropped')).toContainText('origin_mismatch');

    // Re-inspect matching origin for evidence screenshot
    await win.locator('#instr-inspect-url').fill('https://shop.example.co.uk/checkout/1');
    await win.locator('#instr-inspect-btn').click();
    const evDir = path.join(process.cwd(), 'docs', 'audits', 'evidence', '243');
    fs.mkdirSync(evDir, { recursive: true });
    await win.screenshot({ path: path.join(evDir, 'instructions_inspector.png') });

    await win.locator('#close-instructions-btn').click();
    await expect(win.locator('#instructions-modal')).toBeHidden();

    // Verify per-run toggle in Prompt Workspace
    await win.locator('#workspace-btn').click();
    await expect(win.locator('#ws-disable-instructions')).toBeVisible();
    await win.locator('#ws-disable-instructions').check();
    await expect(win.locator('#ws-disable-instructions')).toBeChecked();
  });
});
