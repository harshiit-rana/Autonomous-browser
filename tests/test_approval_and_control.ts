import assert from 'node:assert/strict';
import { ApprovalBroker, extractOriginHost } from '../src/agent/approval_broker.js';
import { ActionLedger } from '../src/agent/steering_and_reversibility.js';

async function main() {
  // 1. Origin extraction (fixes D4: never '0.1')
  assert.equal(extractOriginHost('http://127.0.0.1:8080/checkout'), '127.0.0.1');
  assert.equal(extractOriginHost('https://shop.example.com/cart'), 'shop.example.com');
  assert.equal(extractOriginHost('not-a-url'), 'unknown');

  // 2. ApprovalBroker queueing + approve
  const broker = new ApprovalBroker();
  let updates = 0;
  broker.onChange(() => { updates++; });

  const p1 = broker.requestApproval({
    missionId: 'm1',
    step: 2,
    tool: 'click',
    args: { ref: 'e5' },
    targetLabel: 'Place Order',
    targetRef: 'e5',
    url: 'https://shop.example.com/checkout',
    riskClass: 'payment',
    reason: 'Financial purchase requires explicit human confirmation.'
  });

  const pending = broker.getPending();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].origin, 'shop.example.com');
  assert.equal(updates >= 1, true);

  const res1 = broker.resolve(pending[0].id, true, {
    currentUrl: 'https://shop.example.com/checkout',
    elements: new Map([['e5', { name: 'Place Order' }]])
  });
  assert.equal(res1.ok, true);
  assert.equal(res1.staleReason, undefined);
  assert.deepEqual(await p1, { approved: true });
  assert.equal(broker.getPending().length, 0);

  // 3. Stale-target re-validation on approve (origin changed)
  const p2 = broker.requestApproval({
    missionId: 'm1',
    step: 3,
    tool: 'click',
    args: { ref: 'e2' },
    targetLabel: 'Submit',
    targetRef: 'e2',
    url: 'https://shop.example.com/form',
    riskClass: 'form-submit',
    reason: 'Form submit'
  });
  const pending2 = broker.getPending();
  const res2 = broker.resolve(pending2[0].id, true, {
    currentUrl: 'https://evil.example.net/phish',
    elements: new Map([['e2', { name: 'Submit' }]])
  });
  assert.equal(res2.ok, true);
  assert.ok(res2.staleReason?.includes('Origin changed'));
  const out2 = await p2;
  assert.equal(out2.approved, false);
  assert.ok(out2.staleReason?.includes('Origin changed'));

  // 4. Stale-ref re-validation (element disappeared)
  const p3 = broker.requestApproval({
    missionId: 'm1',
    step: 4,
    tool: 'click',
    args: { ref: 'e9' },
    targetLabel: 'Confirm',
    targetRef: 'e9',
    url: 'https://shop.example.com/form',
    riskClass: 'form-submit',
    reason: 'Confirm'
  });
  const pending3 = broker.getPending();
  const res3 = broker.resolve(pending3[0].id, true, {
    currentUrl: 'https://shop.example.com/form',
    elements: new Map()
  });
  assert.ok(res3.staleReason?.includes('no longer present'));
  const out3 = await p3;
  assert.equal(out3.approved, false);

  // 5. ActionLedger summary & clear
  const ledger = new ActionLedger();
  ledger.record(1, 'navigate', { url: 'https://shop.example.com' }, 't1');
  ledger.record(2, 'type', { ref: 'e1', text: 'hello' }, 't1');
  assert.equal(ledger.getSummary().localReversible, 2);
  assert.equal(ledger.getSummary().lastReversibility, 'local_reversible');
  const undoRes = await ledger.undoLast();
  assert.equal(undoRes.ok, true);
  assert.equal(ledger.getSummary().localReversible, 1);
  ledger.clear();
  assert.equal(ledger.getSummary().totalActions, 0);

  console.log('✓ ApprovalBroker & ActionLedger tests passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
