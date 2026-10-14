import { randomUUID } from 'crypto';
import { EntityManager } from 'typeorm';
import { Manifest } from '../entities/manifest.entity';
import { ManifestStop } from '../entities/manifest-stop.entity';
import { ManifestAddonOffer } from '../entities/manifest-addon-offer.entity';
import { EscrowAcceptanceOperation } from '../entities/escrow-acceptance-operation.entity';

/** Offline transactional double. It exercises interleavings, not PostgreSQL lock/constraint behavior. */
export function offlineEscrowStore(
  manifests: any[],
  offers: any[] = [],
  stops: any[] = [],
) {
  let tables = new Map<any, Map<string, any>>([
    [Manifest, new Map(manifests.map((row) => [row.id, structuredClone(row)]))],
    [
      ManifestAddonOffer,
      new Map(offers.map((row) => [row.id, structuredClone(row)])),
    ],
    [ManifestStop, new Map(stops.map((row) => [row.id, structuredClone(row)]))],
    [EscrowAcceptanceOperation, new Map()],
    ['assignment_event_outbox', new Map()],
  ]);
  let queue = Promise.resolve();
  let transactionCount = 0;
  const control = {
    failTransaction: 0,
    loseCommitResponse: 0,
    affected: 1,
    inTransaction: false,
  };
  const matches = (row: any, where: any) =>
    Object.entries(where || {}).every(([key, value]: any) => {
      if (value && typeof value === 'object' && '_type' in value) {
        return value._type === 'in'
          ? value._value.includes(row[key])
          : row[key] <= value._value;
      }
      return row[key] === value;
    });
  const repo = (entity: any): any => {
    const rows = () => [...tables.get(entity)!.values()];
    const repository: any = {
      create: (row: any) => ({ ...row }),
      find: async ({ where = {}, take }: any = {}) =>
        structuredClone(
          rows()
            .filter((row) => matches(row, where))
            .slice(0, take),
        ),
      findOne: async ({ where }: any) =>
        structuredClone(rows().find((row) => matches(row, where)) || null),
      findOneOrFail: async (options: any) => {
        const row = await repository.findOne(options);
        if (!row) throw new Error('not found');
        return row;
      },
      save: async (input: any) => {
        if (Array.isArray(input))
          return Promise.all(input.map(repository.save));
        const row = { ...input, id: input.id || randomUUID() };
        if (entity === Manifest) row.version = (row.version || 0) + 1;
        tables.get(entity)!.set(row.id, structuredClone(row));
        return structuredClone(row);
      },
      delete: async (where: any) => {
        for (const row of rows())
          if (matches(row, where)) tables.get(entity)!.delete(row.id);
      },
      createQueryBuilder: () => {
        let params: any = {};
        let patch: any = {};
        const selected = () =>
          rows().filter((row) =>
            params.id
              ? row.id === params.id
              : entity === Manifest
                ? row.id === params.manifestId
                : row.manifestId === params.manifestId,
          );
        const builder: any = {
          setLock: () => builder,
          where: (_: any, p: any) => {
            params = p;
            return builder;
          },
          update: () => builder,
          set: (p: any) => {
            patch = p;
            return builder;
          },
          getOne: async () => structuredClone(selected()[0] || null),
          getOneOrFail: async () => {
            const row = selected()[0];
            if (!row) throw new Error('not found');
            return structuredClone(row);
          },
          getMany: async () => structuredClone(selected()),
          execute: async () => {
            if (!control.affected) return { affected: 0 };
            const row = selected()[0];
            if (!row || (params.offered && row.status !== params.offered))
              return { affected: 0 };
            tables
              .get(entity)!
              .set(row.id, {
                ...row,
                ...patch,
                version: (row.version || 0) + 1,
              });
            return { affected: 1 };
          },
        };
        return builder;
      },
    };
    return repository;
  };
  const manager: any = {
    query: async (sql: string, params: any[]) => {
      if (!control.inTransaction || !sql.includes('INSERT INTO assignment_event_outbox')) throw new Error('Unexpected outbox query');
      const [id, operationId, manifestId, key, routingKey, payload] = params;
      const rows = tables.get('assignment_event_outbox')!;
      if (![...rows.values()].some(row => row.operationId === operationId && row.key === key))
        rows.set(id, { id, operationId, manifestId, key, routingKey, payload: JSON.parse(payload), status: 'PENDING' });
      return [];
    },
    getRepository: repo,
    transaction: async (callback: any) => {
      const before = queue;
      let unlock!: () => void;
      queue = new Promise<void>((resolve) => {
        unlock = resolve;
      });
      await before;
      const number = ++transactionCount;
      const snapshot = new Map(
        [...tables].map(([entity, rows]) => [entity, structuredClone(rows)]),
      );
      control.inTransaction = true;
      try {
        if (control.failTransaction === number)
          throw new Error('transaction reached');
        const value = await callback(manager);
        control.inTransaction = false;
        if (control.loseCommitResponse === number)
          throw Object.assign(new Error('lost commit response'), {
            committed: true,
          });
        return value;
      } catch (error: any) {
        if (!error.committed) tables = snapshot;
        throw error;
      } finally {
        control.inTransaction = false;
        unlock();
      }
    },
  };
  return {
    manager: manager as EntityManager,
    repo,
    control,
    rows: (entity: any) => structuredClone([...tables.get(entity)!.values()]),
  };
}
