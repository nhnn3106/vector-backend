import { ConflictException } from '@nestjs/common';
import { EntityManager, In, LessThanOrEqual } from 'typeorm';
import { randomUUID } from 'crypto';
import { Manifest } from '../entities/manifest.entity';
import {
  EscrowAcceptanceOperation as Operation,
  EscrowHold,
  EscrowReceipt,
} from '../entities/escrow-acceptance-operation.entity';

/** C3 only: durable claim, bounded RPC, atomic local acceptance, attempt-owned compensation. */
export class EscrowAcceptance {
  constructor(
    private readonly manager: EntityManager,
    private readonly hold: (op: Operation) => Promise<EscrowReceipt>,
    private readonly release: (op: Operation) => Promise<void>,
  ) {}

  async claim(
    manifestId: string,
    offerId: string,
    kind: Operation['kind'],
    driverId: string,
    prepare: (
      manager: EntityManager,
      manifest: Manifest,
    ) => Promise<EscrowHold[]>,
  ): Promise<{ operation: Operation; replay: boolean }> {
    return this.manager.transaction(async (manager) => {
      const manifest = await manager
        .getRepository(Manifest)
        .createQueryBuilder('manifest')
        .setLock('pessimistic_write')
        .where('manifest.id = :id', { id: manifestId })
        .getOne();
      if (!manifest)
        throw new ConflictException('Manifest is no longer available');
      const repo = manager.getRepository(Operation);
      const completed = await repo.findOne({
        where: { offerId, kind, state: 'COMPLETED' },
      });
      if (completed) {
        if (completed.driverId !== driverId)
          throw new ConflictException('Acceptance belongs to another driver');
        return { operation: completed, replay: true };
      }
      const active = await repo.findOne({
        where: { manifestId, state: In(['HOLDING', 'COMPENSATING']) },
      });
      if (active)
        throw new ConflictException(
          'Escrow acceptance or compensation is still pending; retry later',
        );
      const holds = await prepare(manager, manifest);
      const operation = await repo.save(
        repo.create({
          id: randomUUID(),
          manifestId,
          offerId,
          kind,
          driverId,
          holds,
          state: 'HOLDING',
          receipt: null,
          lastError: null,
          leaseUntil: new Date(Date.now() + 60_000),
        }),
      );
      return { operation, replay: false };
    });
  }

  async execute<T>(
    operation: Operation,
    apply: (manager: EntityManager) => Promise<T>,
    accepted: (result: T) => boolean = () => true,
    revalidate: () => Promise<void> = async () => undefined,
  ): Promise<T | null> {
    let receipt: EscrowReceipt | null = null;
    try {
      const response = await this.hold(operation);
      this.validateReceipt(operation, response);
      receipt = response; // Invalid receipts must not poison durable compensation/recovery.
      await revalidate(); // HTTP eligibility checks must not hold database locks.
      const result = await this.manager.transaction(async (manager) => {
        const repo = manager.getRepository(Operation);
        const locked = await this.lock(manager, operation.id);
        if (
          locked.state !== 'HOLDING' ||
          locked.leaseUntil.getTime() <= Date.now()
        ) {
          throw new ConflictException('Escrow acceptance lease has expired');
        }
        const result = await apply(manager);
        locked.receipt = receipt;
        locked.state = accepted(result) ? 'COMPLETED' : 'COMPENSATING';
        await repo.save(locked);
        return result;
      });
      if (!accepted(result)) {
        const pending = await this.beginCompensation(
          operation.id,
          receipt,
          'Offer was not accepted',
        );
        if (pending) await this.compensate(pending).catch(() => undefined);
      }
      return result;
    } catch (error) {
      // Re-read under lock: even a lost COMMIT response must never compensate a committed acceptance.
      const pending = await this.beginCompensation(
        operation.id,
        receipt,
        String(error),
      );
      if (!pending) return null;
      await this.compensate(pending).catch(() => undefined); // State remains durable and blocks a new attempt.
      throw error;
    }
  }

  private validateReceipt(operation: Operation, receipt: EscrowReceipt) {
    if (
      !receipt ||
      receipt.operationId !== operation.id ||
      !Array.isArray(receipt.reservations) ||
      receipt.reservations.length !== operation.holds.length
    )
      throw new ConflictException('Invalid escrow receipt');
    const keys = new Set<string>();
    for (const hold of operation.holds) {
      const row = receipt.reservations.find((r) => r.holdKey === hold.holdKey);
      if (
        !row ||
        !Number.isSafeInteger(row.reservationId) ||
        row.reservationId <= 0 ||
        keys.has(row.holdKey) ||
        row.ownerOperationId !== operation.id
      )
        throw new ConflictException('Escrow is not owned by this acceptance');
      keys.add(row.holdKey);
    }
  }

  private lock(manager: EntityManager, id: string) {
    return manager
      .getRepository(Operation)
      .createQueryBuilder('op')
      .setLock('pessimistic_write')
      .where('op.id = :id', { id })
      .getOneOrFail();
  }

  private beginCompensation(
    id: string,
    receipt: EscrowReceipt | null,
    error: string,
  ): Promise<Operation | null> {
    return this.manager.transaction(async (manager) => {
      const op = await this.lock(manager, id);
      if (op.state === 'COMPLETED') return null;
      if (op.state === 'CANCELLED') return op;
      op.state = 'COMPENSATING';
      op.receipt = receipt || op.receipt;
      op.lastError = error;
      op.leaseUntil = new Date(Date.now() + 30_000);
      return manager.getRepository(Operation).save(op);
    });
  }

  private async compensate(op: Operation): Promise<void> {
    if (op.state === 'CANCELLED') return;
    try {
      await this.release(op);
      await this.manager.transaction(async (manager) => {
        const locked = await this.lock(manager, op.id);
        if (locked.state === 'COMPENSATING') {
          locked.state = 'CANCELLED';
          locked.lastError = null;
          await manager.getRepository(Operation).save(locked);
        }
      });
    } catch (error) {
      await this.beginCompensation(op.id, op.receipt, String(error));
      throw error;
    }
  }

  async recover(): Promise<void> {
    const stale = await this.manager.getRepository(Operation).find({
      where: {
        state: In(['HOLDING', 'COMPENSATING']),
        leaseUntil: LessThanOrEqual(new Date()),
      },
      order: { leaseUntil: 'ASC' },
      take: 20,
    });
    for (const op of stale) {
      const pending = await this.beginCompensation(
        op.id,
        null,
        'Recovering interrupted acceptance',
      );
      if (pending) await this.compensate(pending).catch(() => undefined);
    }
  }
}
