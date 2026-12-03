import * as fs from 'node:fs';
import * as path from 'node:path';
import { test, expect } from './fixtures.js';

const EVIDENCE_DIR = path.join(process.cwd(), 'docs', 'audits', 'evidence', '246');

test.describe('Continuous Assistant, Standing Watches & Activity Inbox (#246)', () => {
  test('registers a watch, runs it now, fires notification spy, updates Away Digest & inbox', async ({ app }) => {
    const win = app.chromePage;

    // Open Assistant & Inbox modal
    await win.locator('#assistant-btn').click();
    await expect(win.locator('#assistant-modal')).not.toHaveClass(/hidden/);
    await expect(win.locator('#watches-list')).toContainText('No standing watches configured');

    // Register a standing watch
    await win.locator('#watch-name-input').fill('Daily GPU Monitor');
    await win.locator('#watch-goal-input').fill('Check GPU prices on Hardware Express');
    await win.locator('#watch-domains-input').fill('127.0.0.1');
    await win.locator('#watch-add-btn').click();
    await expect(win.locator('#watches-list')).toContainText('Daily GPU Monitor');

    // Run watch now -> posts to inbox, fires notification spy, updates Away Digest
    await win.locator('#watches-list button:has-text("Run Now")').click();
    await expect(win.locator('#inbox-items-list')).toContainText('Daily GPU Monitor');
    await expect(win.locator('#assistant-digest-box')).toContainText('runs completed');

    // Verify notification spy recorded the fired notification
    const notifs = await win.evaluate(() => (window as any).aegis.getFiredNotifications());
    const arr = Array.isArray(notifs?.data) ? notifs.data : notifs;
    expect(arr.length).toBeGreaterThanOrEqual(1);
    expect(arr[0].title).toContain('Daily GPU Monitor');

    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
    await win.screenshot({ path: path.join(EVIDENCE_DIR, 'assistant_inbox.png') });

    // Mark Read + Pause All
    await win.locator('#inbox-items-list button:has-text("Mark Read")').click();
    await expect(win.locator('#inbox-items-list')).toContainText('[READ]');
    await win.locator('#watch-pause-all-btn').click();
    await expect(win.locator('#watch-pause-all-btn')).toContainText('Resume All Watches');
  });
});
