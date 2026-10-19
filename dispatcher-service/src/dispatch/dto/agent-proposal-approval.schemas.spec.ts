import {
  AgentProposalApprovalIdentitySchema,
  AgentProposalApprovalReceiptSchema,
  AgentProposalApprovalRequestSchema,
} from './agent-proposal-approval.schemas';

const id = '00000000-0000-4000-8000-000000000001';
const fingerprint = 'a'.repeat(64);
const request = { decisionId: id, action: 'APPROVE' };
const receipt = {
  schemaVersion: 1,
  receiptId: id,
  idempotencyKey: id,
  caseId: id,
  decisionId: id,
  proposalId: fingerprint,
  decisionFingerprint: fingerprint,
  requestFingerprint: fingerprint,
  actorId: 'authenticated-operator',
  reason: null,
  createdAt: '2026-10-18T10:00:00.000Z',
};

describe('Agent proposal human approval contracts', () => {
  it.each(['APPROVE', 'REJECT'])(
    'accepts reference-only %s requests',
    (action) => {
      expect(
        AgentProposalApprovalRequestSchema.parse({ ...request, action }),
      ).toEqual({ ...request, action });
    },
  );

  it.each([
    'driverId',
    'vehicleId',
    'shipmentUnitIds',
    'stops',
    'actorId',
    'executionAuthority',
    'expiresAt',
    'status',
  ])('rejects caller-owned %s', (key) => {
    expect(
      AgentProposalApprovalRequestSchema.safeParse({ ...request, [key]: id })
        .success,
    ).toBe(false);
  });

  it.each([
    { decisionId: 'invalid' },
    { action: 'EXECUTE' },
    { reason: '   ' },
    { reason: 'x'.repeat(501) },
  ])('rejects invalid request fields: %j', (fields) => {
    expect(
      AgentProposalApprovalRequestSchema.safeParse({ ...request, ...fields })
        .success,
    ).toBe(false);
  });

  it('normalizes UUID casing and optional reason before fingerprinting', () => {
    const parsed = AgentProposalApprovalRequestSchema.parse({
      ...request,
      decisionId: 'ABCDEFAB-1234-4123-8123-ABCDEFABCDEF',
      reason: '  Reviewed route  ',
    });
    expect(parsed.decisionId).toBe('abcdefab-1234-4123-8123-abcdefabcdef');
    expect(parsed.reason).toBe('Reviewed route');
  });

  it('requires the proposal fingerprint and a UUID idempotency key', () => {
    expect(
      AgentProposalApprovalIdentitySchema.safeParse({
        proposalId: fingerprint,
        idempotencyKey: id,
      }).success,
    ).toBe(true);
    expect(
      AgentProposalApprovalIdentitySchema.safeParse({
        proposalId: id,
        idempotencyKey: id,
      }).success,
    ).toBe(false);
    expect(
      AgentProposalApprovalIdentitySchema.safeParse({
        proposalId: fingerprint,
        idempotencyKey: '',
      }).success,
    ).toBe(false);
  });

  it('allows APPROVE only with an OFFERED manifest reference', () => {
    expect(
      AgentProposalApprovalReceiptSchema.safeParse({
        ...receipt,
        action: 'APPROVE',
        status: 'OFFERED',
        manifestId: id,
      }).success,
    ).toBe(true);
    expect(
      AgentProposalApprovalReceiptSchema.safeParse({
        ...receipt,
        action: 'APPROVE',
        status: 'OFFERED',
        manifestId: null,
      }).success,
    ).toBe(false);
  });

  it('allows REJECT only without a manifest', () => {
    expect(
      AgentProposalApprovalReceiptSchema.safeParse({
        ...receipt,
        action: 'REJECT',
        status: 'REJECTED',
        manifestId: null,
      }).success,
    ).toBe(true);
    expect(
      AgentProposalApprovalReceiptSchema.safeParse({
        ...receipt,
        action: 'REJECT',
        status: 'REJECTED',
        manifestId: id,
      }).success,
    ).toBe(false);
  });

  it.each(['ASSIGNED', 'COMPLETED', 'EXECUTED'])(
    'never reports %s from human approval',
    (status) => {
      expect(
        AgentProposalApprovalReceiptSchema.safeParse({
          ...receipt,
          action: 'APPROVE',
          status,
          manifestId: id,
        }).success,
      ).toBe(false);
    },
  );
});
