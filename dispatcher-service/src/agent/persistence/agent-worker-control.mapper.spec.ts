import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentWorkerControl } from '../entities/agent-worker-control.entity';
import {
  AgentWorkerControlSnapshotSchema,
  agentWorkerControlFromSnapshot,
  agentWorkerControlToSnapshot,
} from './agent-worker-control.mapper';

const idle = () => ({
  slotId: 'model-worker-v1',
  fenceVersion: '0',
  leaseOwner: null,
  activeRunId: null,
  leaseExpiresAt: null,
  heartbeatAt: null,
  createdAt: '2026-10-10T00:00:00.000Z',
  updatedAt: '2026-10-10T00:00:00.000Z',
  attemptsPerMinute: 10,
  lastModelAdmittedAt: null,
  nextModelAdmissionAt: null,
});
const owned = () => ({
  ...idle(),
  fenceVersion: '9223372036854775807',
  leaseOwner: '11111111-1111-4111-8111-111111111111',
  activeRunId: '22222222-2222-4222-8222-222222222222',
  heartbeatAt: '2026-10-10T00:00:00.000Z',
  leaseExpiresAt: '2026-10-10T00:02:00.000Z',
});
describe('AgentWorkerControl pure persistence mapper', () => {
  it('fresh module imports never initialize TypeORM or load dotenv configuration', () => {
    jest.isolateModules(() => {
      const dotenv = jest.requireActual<typeof import('dotenv')>('dotenv');
      const typeorm = jest.requireActual<typeof import('typeorm')>('typeorm');
      const config = jest.spyOn(dotenv, 'config').mockImplementation(() => {
        throw new Error('Configuration loading forbidden');
      });
      const initialize = jest
        .spyOn(typeorm.DataSource.prototype, 'initialize')
        .mockImplementation(() => {
          throw new Error('Database startup forbidden');
        });
      try {
        const mapper = jest.requireActual<
          typeof import('./agent-worker-control.mapper')
        >('./agent-worker-control.mapper');
        expect(
          mapper.AgentWorkerControlSnapshotSchema.safeParse(idle()).success,
        ).toBe(true);
        expect(config).not.toHaveBeenCalled();
        expect(initialize).not.toHaveBeenCalled();
      } finally {
        config.mockRestore();
        initialize.mockRestore();
      }
    });
  });
  it.each([idle(), owned(), { ...idle(), fenceVersion: '9007199254740993' }])(
    'round trips idle/owned state without bigint precision loss',
    (input) => {
      const row = agentWorkerControlFromSnapshot(input);
      expect(row).toBeInstanceOf(AgentWorkerControl);
      expect(typeof row.fenceVersion).toBe('string');
      expect(agentWorkerControlToSnapshot(row)).toEqual(input);
    },
  );
  it.each([-1, 1, '-1', '01', '+1', '1.0', '', '9223372036854775808'])(
    'rejects invalid fence %s',
    (fenceVersion) => {
      expect(() =>
        agentWorkerControlFromSnapshot({ ...idle(), fenceVersion }),
      ).toThrow();
    },
  );
  it.each(['other-worker', '', 'model-worker-v2'])(
    'rejects extra logical slot %s',
    (slotId) => {
      expect(() =>
        agentWorkerControlFromSnapshot({ ...idle(), slotId }),
      ).toThrow();
    },
  );
  it.each(['leaseOwner', 'activeRunId', 'leaseExpiresAt', 'heartbeatAt'])(
    'rejects partially NULL ownership: %s',
    (key) => {
      expect(() =>
        agentWorkerControlFromSnapshot({ ...owned(), [key]: null }),
      ).toThrow();
    },
  );
  it('rejects owned state with zero fence', () => {
    expect(() =>
      agentWorkerControlFromSnapshot({ ...owned(), fenceVersion: '0' }),
    ).toThrow();
  });
  it.each(['leaseOwner', 'activeRunId'])('rejects malformed UUID %s', (key) => {
    expect(() =>
      agentWorkerControlFromSnapshot({ ...owned(), [key]: 'not-a-uuid' }),
    ).toThrow();
  });
  it.each([
    '2026-10-10T00:02:00.001Z',
    '2026-10-10T00:00:00.000Z',
    '2026-10-09T23:59:59.999Z',
  ])('rejects invalid lease expiry %s', (leaseExpiresAt) => {
    expect(() =>
      agentWorkerControlFromSnapshot({ ...owned(), leaseExpiresAt }),
    ).toThrow();
  });
  it.each(['2026-10-09T23:59:59.999Z', '2026-10-10T00:00:00.001Z'])(
    'rejects heartbeat outside persisted clock: %s',
    (heartbeatAt) => {
      expect(() =>
        agentWorkerControlFromSnapshot({ ...owned(), heartbeatAt }),
      ).toThrow();
    },
  );
  it('rejects backwards update clock', () => {
    expect(() =>
      agentWorkerControlFromSnapshot({
        ...idle(),
        updatedAt: '2026-10-09T23:59:59.999Z',
      }),
    ).toThrow();
  });
  it.each([
    '2026-10-10T00:00:00.0001Z',
    '2026-10-10T07:00:00+07:00',
    'invalid',
  ])('rejects lossy/non-UTC timestamp %s', (createdAt) => {
    expect(() =>
      agentWorkerControlFromSnapshot({ ...idle(), createdAt }),
    ).toThrow();
  });
  it.each([0, 11, -1, 1.5, '10'])(
    'rejects invalid pacing hard cap %s',
    (attemptsPerMinute) => {
      expect(() =>
        agentWorkerControlFromSnapshot({ ...idle(), attemptsPerMinute }),
      ).toThrow();
    },
  );
  it.each([1, 7, 10])(
    'validates persisted pacing for %s attempts/minute',
    (attemptsPerMinute) => {
      const input = {
        ...idle(),
        attemptsPerMinute,
        lastModelAdmittedAt: idle().createdAt,
        nextModelAdmissionAt: new Date(
          Date.parse(idle().createdAt) + Math.ceil(60000 / attemptsPerMinute),
        ).toISOString(),
      };
      expect(
        agentWorkerControlToSnapshot(agentWorkerControlFromSnapshot(input)),
      ).toEqual(input);
      expect(() =>
        agentWorkerControlFromSnapshot({
          ...input,
          nextModelAdmissionAt: new Date(
            Date.parse(input.nextModelAdmissionAt) - 1,
          ).toISOString(),
        }),
      ).toThrow();
    },
  );
  it.each(['lastModelAdmittedAt', 'nextModelAdmissionAt'])(
    'rejects incomplete pacing pair %s',
    (key) => {
      expect(() =>
        agentWorkerControlFromSnapshot({ ...idle(), [key]: idle().createdAt }),
      ).toThrow();
    },
  );
  it('retains admission state when ownership is NULL', () => {
    const input = {
      ...idle(),
      fenceVersion: '17',
      lastModelAdmittedAt: idle().createdAt,
      nextModelAdmissionAt: '2026-10-10T00:00:06.000Z',
    };
    expect(
      agentWorkerControlToSnapshot(agentWorkerControlFromSnapshot(input)),
    ).toEqual(input);
  });
  it('rejects unknown fields including an attempted run deadline reset', () => {
    expect(() =>
      agentWorkerControlFromSnapshot({
        ...owned(),
        runDeadlineAt: '2026-10-10T00:04:00.000Z',
      }),
    ).toThrow();
  });
  it.each([undefined, '2026-10-10T00:00:00.000Z', new Date(NaN)])(
    'rejects unmapped/invalid Date values %s',
    (updatedAt) => {
      const row = agentWorkerControlFromSnapshot(idle());
      Object.assign(row, { updatedAt });
      expect(() => agentWorkerControlToSnapshot(row)).toThrow(
        'PERSISTENCE_TIMESTAMP_INVALID',
      );
    },
  );
  it('does not serialize a loaded run relation into control state', () => {
    const row = agentWorkerControlFromSnapshot(owned());
    Object.assign(row, { activeRun: { privateData: 'not serialized' } });
    expect(agentWorkerControlToSnapshot(row)).toEqual(owned());
  });
  it('imports and validates without dotenv, application or database startup', () => {
    for (const file of [
      join(__dirname, 'agent-worker-control.mapper.ts'),
      join(__dirname, '../entities/agent-worker-control.entity.ts'),
    ]) {
      const text = readFileSync(file, 'utf8');
      expect(text).not.toMatch(
        /AppModule|process\.env|dotenv|\.initialize\(|\.connect\(|ConfigService|amqplib/,
      );
    }
    expect(AgentWorkerControlSnapshotSchema.safeParse(idle()).success).toBe(
      true,
    );
  });
});
