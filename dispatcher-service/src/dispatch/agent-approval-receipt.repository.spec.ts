import {
  AgentApprovalReceiptRepository,
  normalizeApprovalReceiptCommand,
} from './agent-approval-receipt.repository';
const id = '00000000-0000-4000-8000-000000000001';
const hash = 'a'.repeat(64);
const command = () => ({
  identity: { idempotencyKey: id, proposalId: hash },
  request: { decisionId: id, action: 'APPROVE', reason: ' Review ' },
  caseId: id,
  decisionFingerprint: hash,
  actorId: 'operator',
});

describe('approval receipt persistence contract', () => {
  it('normalizes requests before hashing and ignores object key order', () => {
    const input = command();
    expect(normalizeApprovalReceiptCommand(input).requestFingerprint).toBe(
      normalizeApprovalReceiptCommand({
        ...input,
        request: { reason: 'Review', action: 'APPROVE', decisionId: id },
      }).requestFingerprint,
    );
  });
  it('does not include the idempotency key in the semantic request hash', () => {
    expect(normalizeApprovalReceiptCommand(command()).requestFingerprint).toBe(
      normalizeApprovalReceiptCommand({
        ...command(),
        identity: {
          proposalId: hash,
          idempotencyKey: '00000000-0000-4000-8000-000000000002',
        },
      }).requestFingerprint,
    );
  });
  it.each(['actorId', 'decisionFingerprint', 'caseId'] as const)(
    'binds %s into the request fingerprint',
    (key) => {
      const changed =
        key === 'decisionFingerprint'
          ? 'b'.repeat(64)
          : key === 'caseId'
            ? '00000000-0000-4000-8000-000000000002'
            : 'other-operator';
      expect(
        normalizeApprovalReceiptCommand({ ...command(), [key]: changed })
          .requestFingerprint,
      ).not.toBe(normalizeApprovalReceiptCommand(command()).requestFingerprint);
    },
  );
  it('rejects client-owned route fields before persistence', () => {
    expect(() =>
      normalizeApprovalReceiptCommand({
        ...command(),
        request: { ...command().request, vehicleId: id },
      }),
    ).toThrow();
  });
  it('does not report success from a nested transaction before the root commits', async () => {
    const callback = jest.fn();
    const repo = new AgentApprovalReceiptRepository({
      queryRunner: { isTransactionActive: true },
    } as any);
    await expect(repo.decide(command(), callback)).rejects.toThrow(
      'ROOT_TRANSACTION_REQUIRED',
    );
    expect(callback).not.toHaveBeenCalled();
  });
  it('rejects reuse of a key with another normalized payload before creating an offer', async () => {
    const callback = jest.fn();
    const manager = {
      query: jest.fn(async (sql: string) =>
        sql.includes('WHERE idempotency_key')
          ? [{ request_fingerprint: 'b'.repeat(64) }]
          : [],
      ),
    };
    const transaction = jest.fn(async (_isolation, work) => work(manager));
    await expect(
      new AgentApprovalReceiptRepository({ transaction } as any).decide(
        command(),
        callback,
      ),
    ).rejects.toThrow('IDEMPOTENCY_CONFLICT');
    expect(callback).not.toHaveBeenCalled();
  });
  it('rejects another key on an already decided proposal before any offer writes', async () => {
    const callback = jest.fn();
    const manager = {
      query: jest.fn(async (sql: string) =>
        sql.includes('WHERE proposal_id') ? [{ receipt_id: id }] : [],
      ),
    };
    const transaction = jest.fn(async (_isolation, work) => work(manager));
    await expect(
      new AgentApprovalReceiptRepository({ transaction } as any).decide(
        command(),
        callback,
      ),
    ).rejects.toThrow('PROPOSAL_ALREADY_DECIDED');
    expect(callback).not.toHaveBeenCalled();
  });
});
