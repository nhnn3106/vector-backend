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

describe('multi-vehicle approval receipt persistence', () => {
  const m = (n: number) =>
    `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const receiptRow = (overrides: Record<string, unknown> = {}) => ({
    receipt_id: m(90),
    schema_version: 1,
    idempotency_key: id,
    case_id: id,
    decision_id: id,
    proposal_id: hash,
    decision_fingerprint: hash,
    request_fingerprint:
      normalizeApprovalReceiptCommand(command()).requestFingerprint,
    actor_id: 'operator',
    action: 'APPROVE',
    status: 'OFFERED',
    reason: 'Review',
    manifest_id: m(50),
    created_at: new Date(0),
    ...overrides,
  });

  const inTransaction = (manager: unknown) =>
    jest.fn((_isolation: string, work: (m: unknown) => Promise<unknown>) =>
      work(manager),
    );

  it('stores part 0 on the receipt and every manifest as an ordered part', async () => {
    const queries: [string, unknown[]][] = [];
    const manager = {
      query: jest.fn((sql: string, params: unknown[] = []) => {
        queries.push([sql, params]);
        return Promise.resolve(
          sql.startsWith('INSERT INTO public.agent_approval_receipts')
            ? [receiptRow()]
            : [],
        );
      }),
    };
    const transaction = inTransaction(manager);
    const receipt = await new AgentApprovalReceiptRepository({
      transaction,
    } as any).decideMultiVehicle(command(), () =>
      Promise.resolve([m(50), m(51)]),
    );
    expect(receipt.manifestIds).toEqual([m(50), m(51)]);
    const receiptInsert = queries.find(([sql]) =>
      sql.startsWith('INSERT INTO public.agent_approval_receipts'),
    )!;
    expect(receiptInsert[1].at(-1)).toBe(m(50));
    expect(
      queries
        .filter(([sql]) => sql.includes('agent_approval_receipt_parts'))
        .map(([, p]) => p),
    ).toEqual([
      [m(90), 0, m(50)],
      [m(90), 1, m(51)],
    ]);
  });

  it('refuses a multi-vehicle approval that produced a single manifest', async () => {
    const manager = {
      query: jest.fn<Promise<unknown[]>, [string, unknown[]?]>(() =>
        Promise.resolve([]),
      ),
    };
    const transaction = inTransaction(manager);
    await expect(
      new AgentApprovalReceiptRepository({
        transaction,
      } as any).decideMultiVehicle(command(), () => Promise.resolve([m(50)])),
    ).rejects.toThrow('APPROVAL_MANIFEST_COUNT_INVALID');
    expect(
      manager.query.mock.calls.some(([sql]) => sql.startsWith('INSERT')),
    ).toBe(false);
  });

  it('replays a committed REJECT without parts', async () => {
    const manager = {
      query: jest.fn(() =>
        Promise.resolve([
          receiptRow({
            action: 'REJECT',
            status: 'REJECTED',
            manifest_id: null,
            request_fingerprint: normalizeApprovalReceiptCommand({
              ...command(),
              request: { ...command().request, action: 'REJECT' },
            }).requestFingerprint,
          }),
        ]),
      ),
    };
    const replay = await new AgentApprovalReceiptRepository(
      manager as any,
    ).replayMultiVehicle(
      command().identity,
      { ...command().request, action: 'REJECT' },
      'operator',
    );
    expect(replay).toMatchObject({ status: 'REJECTED', manifestIds: null });
  });

  it('does not replay a single-vehicle receipt as a multi-vehicle outcome', async () => {
    const manager = {
      query: jest.fn((sql: string) =>
        Promise.resolve(
          sql.includes('agent_approval_receipt_parts') ? [] : [receiptRow()],
        ),
      ),
    };
    await expect(
      new AgentApprovalReceiptRepository(manager as any).replayMultiVehicle(
        command().identity,
        command().request,
        'operator',
      ),
    ).rejects.toThrow('APPROVAL_IDEMPOTENCY_CONFLICT');
  });
});
