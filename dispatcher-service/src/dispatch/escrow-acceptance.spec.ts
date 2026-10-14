import { EscrowAcceptance } from './escrow-acceptance';
import { offlineEscrowStore } from './escrow-acceptance.fixture';
import {
  EscrowAcceptanceOperation as Operation,
  EscrowReceipt,
} from '../entities/escrow-acceptance-operation.entity';
import { Manifest } from '../entities/manifest.entity';
import { ManifestAddonOffer } from '../entities/manifest-addon-offer.entity';

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

// Payment contract double has an explicit wallet ledger. Java tests exercise the real Payment methods separately.
function fixture(kind: Operation['kind'] = 'INITIAL') {
  const store = offlineEscrowStore(
    [
      {
        id: 'manifest',
        driverId: 'driver',
        status: kind === 'INITIAL' ? 'OFFERED' : 'IN_PROGRESS',
        version: 1,
      },
    ],
    [{ id: 'offer', manifestId: 'manifest', status: 'PENDING' }],
  );
  let balance = 1_000;
  let escrow = 0;
  let refunds = 0;
  let sequence = 0;
  const cancelled = new Set<string>();
  const holds = new Map<
    string,
    { id: number; owner: string; amount: number }
  >();
  const hold = jest.fn(async (op: Operation): Promise<EscrowReceipt> => {
    expect(store.control.inTransaction).toBe(false);
    if (cancelled.has(op.id)) throw new Error('cancelled operation');
    for (const row of op.holds)
      if (!holds.has(row.holdKey)) {
        balance -= row.amount;
        escrow += row.amount;
        holds.set(row.holdKey, {
          id: ++sequence,
          owner: op.id,
          amount: row.amount,
        });
      }
    return {
      operationId: op.id,
      reservations: op.holds.map((row) => {
        const held = holds.get(row.holdKey)!;
        return {
          holdKey: row.holdKey,
          reservationId: held.id,
          ownerOperationId: held.owner,
        };
      }),
    };
  });
  const release = jest.fn(async (op: Operation) => {
    expect(store.control.inTransaction).toBe(false);
    cancelled.add(op.id);
    for (const [key, held] of holds)
      if (held.owner === op.id) {
        balance += held.amount;
        escrow -= held.amount;
        refunds++;
        holds.delete(key);
      }
  });
  const coordinator = () => new EscrowAcceptance(store.manager, hold, release);
  const claim = () =>
    coordinator().claim(
      'manifest',
      kind === 'INITIAL' ? 'manifest' : 'offer',
      kind,
      'driver',
      async () => [
        {
          orderId: 'order',
          holdKey: 'ESCROW-HOLD:manifest:order',
          amount: 200,
        },
      ],
    );
  const apply = jest.fn(async (manager) => {
    if (kind === 'INITIAL') {
      const repo = manager.getRepository(Manifest);
      const manifest = await repo.findOne({ where: { id: 'manifest' } });
      manifest.status = 'ASSIGNED';
      await repo.save(manifest);
    } else {
      const repo = manager.getRepository(ManifestAddonOffer);
      const offer = await repo.findOne({ where: { id: 'offer' } });
      offer.status = 'ACCEPTED';
      await repo.save(offer);
    }
    return 'accepted';
  });
  return {
    store,
    hold,
    release,
    coordinator,
    claim,
    apply,
    holds,
    ledger: () => ({ balance, escrow, refunds }),
    state: () => store.rows(Operation)[0].state,
  };
}

describe.each(['INITIAL', 'ADDON'] as const)(
  'C3 %s deterministic offline interleavings',
  (kind) => {
    it('claims one winner before Payment; the concurrent loser has no compensation rights', async () => {
      const f = fixture(kind);
      const started = deferred();
      const resume = deferred();
      const original = f.hold.getMockImplementation()!;
      f.hold.mockImplementation(async (op) => {
        const receipt = await original(op);
        started.resolve();
        await resume.promise;
        return receipt;
      });
      const first = await f.claim();
      const winner = f.coordinator().execute(first.operation, f.apply);
      await started.promise;
      await expect(f.claim()).rejects.toThrow('still pending');
      expect(f.release).not.toHaveBeenCalled();
      resume.resolve();
      await expect(winner).resolves.toBe('accepted');
      expect(f.state()).toBe('COMPLETED');
      expect(f.ledger()).toEqual({ balance: 800, escrow: 200, refunds: 0 });
      expect(
        f.store.rows(kind === 'INITIAL' ? Manifest : ManifestAddonOffer)[0]
          .status,
      ).toBe(kind === 'INITIAL' ? 'ASSIGNED' : 'ACCEPTED');
      const retry = await f.claim();
      expect(retry.replay).toBe(true);
      expect(f.hold).toHaveBeenCalledTimes(1);
      expect(f.apply).toHaveBeenCalledTimes(1);
    });

    it('persists failed compensation, blocks a retry, and recovers once after restart', async () => {
      const f = fixture(kind);
      const { operation } = await f.claim();
      f.release.mockRejectedValueOnce(new Error('Payment unavailable'));
      await expect(
        f.coordinator().execute(operation, async () => {
          throw new Error('acceptance conflict');
        }),
      ).rejects.toThrow('acceptance conflict');
      expect(f.state()).toBe('COMPENSATING');
      expect(f.ledger()).toEqual({ balance: 800, escrow: 200, refunds: 0 });
      await expect(f.claim()).rejects.toThrow('still pending');
      const repo = f.store.repo(Operation);
      const durable = f.store.rows(Operation)[0];
      durable.leaseUntil = new Date(0);
      await repo.save(durable);
      await f.coordinator().recover(); // new coordinator, no in-memory ownership required
      await f.coordinator().recover();
      expect(f.state()).toBe('CANCELLED');
      expect(f.ledger()).toEqual({ balance: 1000, escrow: 0, refunds: 1 });
      const retry = await f.claim();
      await f.coordinator().execute(retry.operation, f.apply);
      await f.release(operation); // delayed compensation from the old attempt
      expect(f.ledger()).toEqual({ balance: 800, escrow: 200, refunds: 1 });
    });

    it('recovery fences a delayed hold response; stale worker cannot finalize the new attempt', async () => {
      const f = fixture(kind);
      const started = deferred();
      const resume = deferred();
      const original = f.hold.getMockImplementation()!;
      f.hold.mockImplementationOnce(async (op) => {
        const receipt = await original(op);
        started.resolve();
        await resume.promise;
        return receipt;
      });
      const { operation } = await f.claim();
      const old = f.coordinator().execute(operation, f.apply);
      const failure = expect(old).rejects.toThrow('lease has expired');
      await started.promise;
      const durable = f.store.rows(Operation)[0];
      durable.leaseUntil = new Date(0);
      await f.store.repo(Operation).save(durable);
      await f.coordinator().recover();
      const next = await f.claim();
      await f.coordinator().execute(next.operation, f.apply);
      resume.resolve();
      await failure;
      expect(f.apply).toHaveBeenCalledTimes(1);
      expect(f.ledger()).toEqual({ balance: 800, escrow: 200, refunds: 1 });
    });

    it('recovers a crash before hold by cancelling the attempt; a late hold is rejected', async () => {
      const f = fixture(kind);
      const { operation } = await f.claim();
      operation.leaseUntil = new Date(0);
      await f.store.repo(Operation).save(operation);
      await f.coordinator().recover();
      await expect(f.hold(operation)).rejects.toThrow('cancelled operation');
      expect(f.state()).toBe('CANCELLED');
      expect(f.ledger()).toEqual({ balance: 1000, escrow: 0, refunds: 0 });
    });

    it('a lost hold response compensates the owned reservation without a receipt', async () => {
      const f = fixture(kind);
      const original = f.hold.getMockImplementation()!;
      f.hold.mockImplementationOnce(async (op) => {
        await original(op);
        throw new Error('timeout');
      });
      const { operation } = await f.claim();
      await expect(f.coordinator().execute(operation, f.apply)).rejects.toThrow(
        'timeout',
      );
      expect(f.state()).toBe('CANCELLED');
      expect(f.apply).not.toHaveBeenCalled();
      expect(f.ledger()).toEqual({ balance: 1000, escrow: 0, refunds: 1 });
    });

    it('a lost release response remains durable; restart retry refunds exactly once', async () => {
      const f = fixture(kind);
      const original = f.release.getMockImplementation()!;
      f.release.mockImplementationOnce(async (op) => {
        await original(op);
        throw new Error('lost release response');
      });
      const { operation } = await f.claim();
      await expect(
        f.coordinator().execute(operation, async () => {
          throw new Error('local rollback');
        }),
      ).rejects.toThrow('local rollback');
      expect(f.state()).toBe('COMPENSATING');
      expect(f.ledger()).toEqual({ balance: 1000, escrow: 0, refunds: 1 });
      const durable = f.store.rows(Operation)[0];
      durable.leaseUntil = new Date(0);
      await f.store.repo(Operation).save(durable);
      await f.coordinator().recover();
      expect(f.state()).toBe('CANCELLED');
      expect(f.ledger()).toEqual({ balance: 1000, escrow: 0, refunds: 1 });
    });

    it('post-hold eligibility failure compensates and never assigns', async () => {
      const f = fixture(kind);
      const { operation } = await f.claim();
      await expect(
        f.coordinator().execute(
          operation,
          f.apply,
          () => true,
          async () => {
            expect(f.store.control.inTransaction).toBe(false);
            throw new Error('eligibility changed');
          },
        ),
      ).rejects.toThrow('eligibility changed');
      expect(f.apply).not.toHaveBeenCalled();
      expect(f.state()).toBe('CANCELLED');
      expect(f.ledger()).toEqual({ balance: 1000, escrow: 0, refunds: 1 });
    });

    it('a lost commit response never releases escrow of the committed acceptance', async () => {
      const f = fixture(kind);
      const { operation } = await f.claim();
      f.store.control.loseCommitResponse = 2;
      await expect(
        f.coordinator().execute(operation, f.apply),
      ).resolves.toBeNull();
      expect(f.state()).toBe('COMPLETED');
      expect(f.release).not.toHaveBeenCalled();
      expect((await f.claim()).replay).toBe(true);
      expect(f.ledger()).toEqual({ balance: 800, escrow: 200, refunds: 0 });
    });

    it('refuses a receipt owned by another operation without releasing that owner', async () => {
      const f = fixture(kind);
      const { operation } = await f.claim();
      await f.hold({ ...operation, id: 'another-operation' });
      await expect(f.coordinator().execute(operation, f.apply)).rejects.toThrow(
        'not owned',
      );
      expect(f.apply).not.toHaveBeenCalled();
      expect(f.state()).toBe('CANCELLED');
      expect(f.ledger()).toEqual({ balance: 800, escrow: 200, refunds: 0 });
    });
  },
);
