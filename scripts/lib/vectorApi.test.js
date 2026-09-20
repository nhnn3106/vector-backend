const test = require('node:test');
const assert = require('node:assert/strict');

const {
  buildSepayWebhookPayload,
  validateSepayWebhookPayload,
  assertSepayWebhookProcessed,
} = require('./vectorApi');

test('local Sepay fixture uses the provider inbound transfer contract', () => {
  const payload = buildSepayWebhookPayload('VEC NAP ABC123', 125000, 'E2E-REF-1');

  assert.equal(payload.id, 'E2E-REF-1');
  assert.equal(payload.content, 'VEC NAP ABC123');
  assert.equal(payload.transferAmount, 125000);
  assert.equal(payload.transferType, 'in');
  assert.equal(validateSepayWebhookPayload(payload), payload);
});

test('local Sepay fixture rejects the obsolete numeric transfer type', () => {
  const payload = buildSepayWebhookPayload('VEC NAP ABC123', 125000, 'E2E-REF-2');
  payload.transferType = 1;

  assert.throws(() => validateSepayWebhookPayload(payload), /transferType="in"/);
});

test('local Sepay fixture fails when the webhook returns an ignored result', () => {
  assert.equal(assertSepayWebhookProcessed('Deposit Processed'), 'Deposit Processed');
  assert.throws(() => assertSepayWebhookProcessed('Received'), /was not processed/);
});
