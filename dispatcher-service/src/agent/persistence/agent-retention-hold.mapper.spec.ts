import { AGENT_RETENTION_HOLDER_TYPES } from '../entities/agent-retention-hold.entity';
import {
  AgentRetentionHoldSnapshotSchema,
  RETENTION_HOLD_HISTORY_MS,
  agentRetentionHoldFromSnapshot,
  agentRetentionHoldToSnapshot,
  releasedAgentRetentionHoldCandidate,
  validateAgentRetentionHoldTransition,
} from './agent-retention-hold.mapper';

const active = () => ({
  id: '11111111-1111-4111-8111-111111111111',
  schemaVersion: 1,
  runId: '22222222-2222-4222-8222-222222222222',
  holderType: 'WORKFLOW',
  holderId: '33333333-3333-4333-8333-333333333333',
  state: 'ACTIVE',
  createdAt: '2026-10-10T00:00:00.000Z',
  reviewDeadline: null,
  releasedAt: null,
  historyExpiresAt: null,
});
const released = () => ({
  ...active(),
  state: 'RELEASED',
  releasedAt: '2026-10-11T00:00:00.000Z',
  historyExpiresAt: '2027-01-09T00:00:00.000Z',
});
describe('AgentRetentionHold pure lifecycle mapping', () => {
  it.each([active(), released()])(
    'round trips strict ACTIVE/RELEASED lifecycle snapshots',
    (input) => {
      expect(
        agentRetentionHoldToSnapshot(agentRetentionHoldFromSnapshot(input)),
      ).toEqual(input);
    },
  );
  it.each(AGENT_RETENTION_HOLDER_TYPES)(
    'accepts allowlisted holder %s',
    (holderType) => {
      expect(
        agentRetentionHoldFromSnapshot({ ...active(), holderType }).holderType,
      ).toBe(holderType);
    },
  );
  it.each(['PROPOSAL', 'OTHER', '', null])(
    'rejects unknown holder type %s',
    (holderType) => {
      expect(() =>
        agentRetentionHoldFromSnapshot({ ...active(), holderType }),
      ).toThrow();
    },
  );
  it.each(['EXPIRED', 'PENDING', '', null])(
    'rejects unknown lifecycle %s',
    (state) => {
      expect(() =>
        agentRetentionHoldFromSnapshot({ ...active(), state }),
      ).toThrow();
    },
  );
  it.each(['id', 'runId', 'holderId'])(
    'rejects missing/malformed UUID identity %s',
    (key) => {
      expect(() =>
        agentRetentionHoldFromSnapshot({ ...active(), [key]: null }),
      ).toThrow();
      expect(() =>
        agentRetentionHoldFromSnapshot({ ...active(), [key]: 'invalid' }),
      ).toThrow();
    },
  );
  it('rejects unsupported schema version and unrecognized content', () => {
    expect(() =>
      agentRetentionHoldFromSnapshot({ ...active(), schemaVersion: 2 }),
    ).toThrow();
    expect(() =>
      agentRetentionHoldFromSnapshot({ ...active(), prompt: 'not permitted' }),
    ).toThrow();
  });
  it.each(['releasedAt', 'historyExpiresAt'])(
    'rejects partially NULL RELEASED lifecycle: %s',
    (key) => {
      expect(() =>
        agentRetentionHoldFromSnapshot({ ...released(), [key]: null }),
      ).toThrow();
    },
  );
  it.each(['releasedAt', 'historyExpiresAt'])(
    'rejects ACTIVE with terminal timestamp %s',
    (key) => {
      expect(() =>
        agentRetentionHoldFromSnapshot({
          ...active(),
          [key]: released().releasedAt,
        }),
      ).toThrow();
    },
  );
  it('requires explicit NULL fields rather than silently defaulting missing values', () => {
    const { releasedAt: omitted, ...partial } = active();
    expect(omitted).toBeNull();
    expect(() => agentRetentionHoldFromSnapshot(partial)).toThrow();
  });
  it('rejects release before creation', () => {
    expect(() =>
      agentRetentionHoldFromSnapshot({
        ...released(),
        releasedAt: '2026-10-09T00:00:00.000Z',
        historyExpiresAt: '2027-01-07T00:00:00.000Z',
      }),
    ).toThrow();
  });
  it('permits release at creation with exactly 90 UTC days history', () => {
    const row = releasedAgentRetentionHoldCandidate(
      agentRetentionHoldFromSnapshot(active()),
      active().createdAt,
    );
    expect(row.releasedAt?.getTime()).toBe(row.createdAt.getTime());
    expect(row.historyExpiresAt!.getTime() - row.releasedAt!.getTime()).toBe(
      RETENTION_HOLD_HISTORY_MS,
    );
  });
  it.each([-1, 1, -86400000, 86400000])(
    'rejects incorrectly anchored history deadline (%s ms)',
    (offset) => {
      expect(() =>
        agentRetentionHoldFromSnapshot({
          ...released(),
          historyExpiresAt: new Date(
            Date.parse(released().historyExpiresAt) + offset,
          ).toISOString(),
        }),
      ).toThrow();
    },
  );
  it.each([
    '2026-10-10T00:00:00.000Z',
    '2026-10-10T01:00:00.000Z',
    '2027-10-10T00:00:00.000Z',
  ])('keeps ACTIVE regardless of review deadline %s', (reviewDeadline) => {
    const row = agentRetentionHoldFromSnapshot({ ...active(), reviewDeadline });
    expect(agentRetentionHoldToSnapshot(row)).toMatchObject({
      state: 'ACTIVE',
      releasedAt: null,
      historyExpiresAt: null,
      reviewDeadline,
    });
  });
  it('does not release a hold merely because review deadline has elapsed', () => {
    const row = agentRetentionHoldFromSnapshot({
      ...active(),
      reviewDeadline: '2026-10-10T01:00:00.000Z',
    });
    expect(Date.parse('2026-10-12T00:00:00.000Z')).toBeGreaterThan(
      row.reviewDeadline!.getTime(),
    );
    expect(agentRetentionHoldToSnapshot(row).state).toBe('ACTIVE');
  });
  it('rejects review deadline before creation', () => {
    expect(() =>
      agentRetentionHoldFromSnapshot({
        ...active(),
        reviewDeadline: '2026-10-09T23:59:59.999Z',
      }),
    ).toThrow();
  });
  it.each(['2026-10-10T01:00:00.000Z', '2027-10-10T00:00:00.000Z'])(
    'allows review before/after explicit release, without changing retention',
    (reviewDeadline) => {
      const row = agentRetentionHoldFromSnapshot({
        ...released(),
        reviewDeadline,
      });
      expect(agentRetentionHoldToSnapshot(row).historyExpiresAt).toBe(
        released().historyExpiresAt,
      );
    },
  );
  it.each(['createdAt', 'releasedAt', 'reviewDeadline', 'historyExpiresAt'])(
    'rejects lossy precision in %s',
    (key) => {
      expect(() =>
        agentRetentionHoldFromSnapshot({
          ...released(),
          [key]: '2026-10-11T00:00:00.0001Z',
        }),
      ).toThrow();
    },
  );
  it.each(['2026-10-10T07:00:00+07:00', 'not-a-date'])(
    'rejects non-UTC/invalid timestamp %s',
    (createdAt) => {
      expect(() =>
        agentRetentionHoldFromSnapshot({ ...active(), createdAt }),
      ).toThrow();
    },
  );
  it.each([undefined, '2026-10-10T00:00:00.000Z', new Date(NaN)])(
    'rejects invalid entity Date values',
    (reviewDeadline) => {
      const row = agentRetentionHoldFromSnapshot(active());
      Object.assign(row, { reviewDeadline });
      expect(() => agentRetentionHoldToSnapshot(row)).toThrow(
        'PERSISTENCE_TIMESTAMP_INVALID',
      );
    },
  );
  it('builds a release candidate without mutating or persisting the original hold', () => {
    const row = agentRetentionHoldFromSnapshot(active());
    const result = releasedAgentRetentionHoldCandidate(
      row,
      released().releasedAt,
    );
    expect(agentRetentionHoldToSnapshot(row)).toEqual(active());
    expect(result).not.toBe(row);
    expect(agentRetentionHoldToSnapshot(result)).toEqual(released());
  });
  it.each([active(), released()])(
    'permits identical pure transition replay',
    (input) => {
      expect(() =>
        validateAgentRetentionHoldTransition(
          agentRetentionHoldFromSnapshot(input),
          agentRetentionHoldFromSnapshot(input),
        ),
      ).not.toThrow();
    },
  );
  it('permits idempotent release replay with the same immutable timestamp', () => {
    expect(
      agentRetentionHoldToSnapshot(
        releasedAgentRetentionHoldCandidate(
          agentRetentionHoldFromSnapshot(released()),
          released().releasedAt,
        ),
      ),
    ).toEqual(released());
  });
  it('forbids reacquiring a RELEASED holder identity', () => {
    expect(() =>
      validateAgentRetentionHoldTransition(
        agentRetentionHoldFromSnapshot(released()),
        agentRetentionHoldFromSnapshot(active()),
      ),
    ).toThrow('RETENTION_HOLDER_REUSE_FORBIDDEN');
  });
  it('forbids retimestamping release to extend history on replay', () => {
    expect(() =>
      releasedAgentRetentionHoldCandidate(
        agentRetentionHoldFromSnapshot(released()),
        '2026-10-12T00:00:00.000Z',
      ),
    ).toThrow('RETENTION_HOLD_RELEASE_IMMUTABLE');
  });
  it.each([
    'id',
    'runId',
    'holderId',
    'holderType',
    'createdAt',
    'reviewDeadline',
  ])('forbids changing immutable %s', (key) => {
    const values: Record<string, string> = {
      id: '44444444-4444-4444-8444-444444444444',
      runId: '44444444-4444-4444-8444-444444444444',
      holderId: '44444444-4444-4444-8444-444444444444',
      holderType: 'RECOVERY',
      createdAt: '2026-10-10T00:00:00.001Z',
      reviewDeadline: '2026-10-10T01:00:00.000Z',
    };
    expect(() =>
      validateAgentRetentionHoldTransition(
        agentRetentionHoldFromSnapshot(active()),
        agentRetentionHoldFromSnapshot({ ...active(), [key]: values[key] }),
      ),
    ).toThrow('RETENTION_HOLD_IDENTITY_IMMUTABLE');
  });
  it('represents another owner lifecycle with a new holder UUID rather than reactivation', () => {
    const old = agentRetentionHoldFromSnapshot(released());
    const next = agentRetentionHoldFromSnapshot({
      ...active(),
      id: '55555555-5555-4555-8555-555555555555',
      holderId: '66666666-6666-4666-8666-666666666666',
    });
    expect(next.holderId).not.toBe(old.holderId);
    expect(next.state).toBe('ACTIVE');
    expect(old.state).toBe('RELEASED');
  });
  it('does not serialize a loaded run or infer lifecycle from its terminal status', () => {
    const row = agentRetentionHoldFromSnapshot(active());
    Object.assign(row, {
      run: { status: 'SUCCEEDED', privateData: 'excluded' },
    });
    expect(agentRetentionHoldToSnapshot(row)).toEqual(active());
  });
  it('fresh imports neither initialize a database nor load dotenv configuration', () => {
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
          typeof import('./agent-retention-hold.mapper')
        >('./agent-retention-hold.mapper');
        expect(
          mapper.AgentRetentionHoldSnapshotSchema.safeParse(active()).success,
        ).toBe(true);
        expect(config).not.toHaveBeenCalled();
        expect(initialize).not.toHaveBeenCalled();
      } finally {
        config.mockRestore();
        initialize.mockRestore();
      }
    });
  });
  it('uses discriminated lifecycle validation rather than defaulting unknown state', () => {
    expect(
      AgentRetentionHoldSnapshotSchema.safeParse({
        ...active(),
        state: 'EXPIRED',
      }).success,
    ).toBe(false);
  });
});
