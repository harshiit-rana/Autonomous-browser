/**
 * Real-App E2E (#237 [LIV-06]):
 * - Native WebContentsView bounds match measured #webview-viewport at 100% and 150% DPI scaling
 * - DOM modals (`#settings-modal`, role="dialog") hide native views (`getVisible() === false`), and Escape restores them
 * - Narrow viewport (< 900 px) activates compact bottom-sheet layout (`body.compact-layout`)
 * - Keyboard `#pane-resizer` (`ArrowLeft`) resizes drawer and persists `drawerWidth`
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test, expect } from './fixtures';

const EVIDENCE_DIR = path.join(process.cwd(), 'docs', 'audits', 'evidence', '237');

async function assertBoundsAndModalBehavior(app: any, screenshotName: string) {
  await expect.poll(async () => {
    const vp = await app.chromePage.evaluate(() => {
      const r = document.getElementById('webview-viewport')!.getBoundingClientRect();
      return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
    });
    const native = await app.electronApp.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && w.webContents.getURL().includes('index.html'));
      const views = win?.contentView.children ?? [];
      const vis = views.find((v: any) => v.__aegisVisible === true);
      return vis ? vis.getBounds() : null;
    });
    if (!native) return 999;
    return Math.max(
      Math.abs(native.x - vp.x),
      Math.abs(native.y - vp.y),
      Math.abs(native.width - vp.width),
      Math.abs(native.height - vp.height)
    );
  }, { timeout: 10_000 }).toBeLessThanOrEqual(2);

  // Open Settings modal -> native views MUST hide (zero occlusion)
  await app.chromePage.locator('#settings-btn').click();
  await expect(app.chromePage.locator('#settings-modal')).not.toHaveClass(/hidden/);
  await expect(app.chromePage.locator('#settings-modal')).toHaveAttribute('role', 'dialog');

  await expect.poll(async () => {
    return app.electronApp.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && w.webContents.getURL().includes('index.html'));
      const views = win?.contentView.children ?? [];
      return views.filter((v: any) => v.__aegisVisible === true).length;
    });
  }, { timeout: 5_000 }).toBe(0);

  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  await app.chromePage.screenshot({ path: path.join(EVIDENCE_DIR, screenshotName) });

  // Escape closes modal and restores native view
  await app.chromePage.keyboard.press('Escape');
  await expect(app.chromePage.locator('#settings-modal')).toHaveClass(/hidden/);
  await expect.poll(async () => {
    return app.electronApp.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && w.webContents.getURL().includes('index.html'));
      const views = win?.contentView.children ?? [];
      return views.filter((v: any) => v.__aegisVisible === true).length;
    });
  }, { timeout: 5_000 }).toBeGreaterThanOrEqual(1);
}

test.describe('Chrome layout, modals, resize & DPI (#237)', () => {
  test('matches measured viewport at 100% scale, hides views for modals, activates compact mode <900px, and persists drawer resize', async ({ app }) => {
    await assertBoundsAndModalBehavior(app, 'layout_100_modal.png');

    // Keyboard resize via #pane-resizer persists drawerWidth
    await app.chromePage.locator('#pane-resizer').focus();
    await app.chromePage.keyboard.press('ArrowLeft');
    await expect.poll(async () => {
      const res = await app.chromePage.evaluate(() => (window as any).aegis.getSettings());
      return (res?.data || res)?.drawerWidth;
    }, { timeout: 5_000 }).toBe(356);

    // Resize window below 900px -> compact bottom-sheet mode activates
    await app.electronApp.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && w.webContents.getURL().includes('index.html'));
      win?.setSize(820, 700);
    });
    await expect(app.chromePage.locator('body')).toHaveClass(/compact-layout/, { timeout: 5_000 });
  });

  test.describe('150% DPI scaling', () => {
    test.use({ extraArgs: ['--force-device-scale-factor=1.5'] });

    test('positions native WebContentsView within <=2px of measured #webview-viewport at 1.5x DPR', async ({ app }) => {
      const dpr = await app.chromePage.evaluate(() => window.devicePixelRatio);
      expect(dpr).toBeCloseTo(1.5, 1);
      await assertBoundsAndModalBehavior(app, 'layout_150_modal.png');
    });
  });
});
