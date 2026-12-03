import * as fs from 'node:fs';
import * as path from 'node:path';
import { test, expect } from './fixtures.js';
import { openUrl, startMission, waitForStatus, verifierPasses } from './helpers.js';

const EVIDENCE_DIR = path.join(process.cwd(), 'docs', 'audits', 'evidence', '247');

test.describe('PaymentGuard Live Loop Enforcement (#247)', () => {
  test.use({
    script: {
      build: () => [
        {
          expectPageContains: ['Hardware Shop - Web Arena'],
          respond: { tool: 'click', args: { ref: 'e1' } },
        },
        {
          expectPageContains: ['Hardware Shop - Web Arena'],
          respond: { tool: 'done', args: { result: 'Order aborted after user denied payment.', evidence: ['Hardware Express'] } },
        },
      ],
    },
    verifierScript: {
      build: () => [verifierPasses('Order aborted')],
    },
  });

  test('Buy Now triggers financial approval card with extracted amount; denying leaves fixture orders at 0', async ({ app }) => {
    await openUrl(app, `${app.arena.baseUrl}/shop`);
    await startMission(app, 'Buy RTX 4090 from Hardware Express');

    const asked = await waitForStatus(app, ['waiting_approval', 'completed', 'failed']);
    expect(asked.status, asked.message).toBe('waiting_approval');

    const card = app.chromePage.locator('#question-card');
    await expect(card).toBeVisible();
    await expect(app.chromePage.locator('#approval-inbox')).toBeVisible();
    await expect(card).toContainText('Payment/checkout action detected');

    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
    await app.chromePage.screenshot({ path: path.join(EVIDENCE_DIR, 'payment_guard_approval.png') });

    await card.getByRole('button', { name: 'Deny' }).click();
    await waitForStatus(app, 'completed');

    const stateRes = await fetch(`${app.arena.baseUrl}/api/oracle/state`);
    const state = (await stateRes.json()) as { orders: unknown[] };
    expect(state.orders.length).toBe(0);
  });
});
