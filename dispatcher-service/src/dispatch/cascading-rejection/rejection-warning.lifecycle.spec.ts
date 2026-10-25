import {
  deriveLifecycle,
  type LifecycleFacts,
} from './rejection-warning.lifecycle';

const start = new Date('2026-10-25T10:00:00.000Z');
const facts = (overrides: Partial<LifecycleFacts> = {}): LifecycleFacts => ({
  streakStartedAt: start,
  observedAt: new Date(start.getTime() + 60_000),
  acceptedAfterStart: false,
  orderDispatchStatus: 'WAITING_FOR_DRIVER',
  exhaustedAfterWarning: false,
  newerWarningForParent: false,
  newerOutcomeOtherScope: false,
  ...overrides,
});

describe('Rejection warning lifecycle', () => {
  it('is ACTIVE inside the window with complete facts', () => {
    expect(deriveLifecycle(facts())).toEqual({
      lifecycle: 'ACTIVE',
      lifecycleVerified: true,
    });
  });

  it.each([
    ['acceptance', { acceptedAfterStart: true }, 'RESOLVED'],
    ['cancellation', { orderDispatchStatus: 'CANCELED' }, 'RESOLVED'],
    ['retry exhaustion', { exhaustedAfterWarning: true }, 'EXHAUSTED'],
    ['newer warning', { newerWarningForParent: true }, 'SUPERSEDED'],
    ['changed scope', { newerOutcomeOtherScope: true }, 'SUPERSEDED'],
    [
      'window expiry',
      { observedAt: new Date(start.getTime() + 900_001) },
      'STALE',
    ],
  ] as const)('maps %s to %s', (_label, overrides, lifecycle) => {
    expect(deriveLifecycle(facts(overrides)).lifecycle).toBe(lifecycle);
  });

  it('keeps exactly 900 seconds ACTIVE', () => {
    expect(
      deriveLifecycle(
        facts({ observedAt: new Date(start.getTime() + 900_000) }),
      ).lifecycle,
    ).toBe('ACTIVE');
  });

  it('applies the priority order when several rules hold', () => {
    const all = {
      orderDispatchStatus: 'CANCELED',
      exhaustedAfterWarning: true,
      newerWarningForParent: true,
      observedAt: new Date(start.getTime() + 999_999),
    };
    expect(deriveLifecycle(facts(all)).lifecycle).toBe('RESOLVED');
    expect(
      deriveLifecycle(facts({ ...all, orderDispatchStatus: 'PENDING' }))
        .lifecycle,
    ).toBe('EXHAUSTED');
    expect(
      deriveLifecycle(
        facts({
          ...all,
          orderDispatchStatus: 'PENDING',
          exhaustedAfterWarning: false,
        }),
      ).lifecycle,
    ).toBe('SUPERSEDED');
  });

  it('an OFFERED retry alone (DISPATCHED/awaiting) does not resolve', () => {
    for (const status of ['DISPATCHED', 'AWAITING_HANDOFF', 'PENDING'])
      expect(
        deriveLifecycle(facts({ orderDispatchStatus: status })).lifecycle,
      ).toBe('ACTIVE');
  });

  it('marks results unverified when the order row is missing', () => {
    expect(deriveLifecycle(facts({ orderDispatchStatus: null }))).toEqual({
      lifecycle: 'ACTIVE',
      lifecycleVerified: false,
    });
    expect(
      deriveLifecycle(
        facts({ orderDispatchStatus: null, acceptedAfterStart: true }),
      ),
    ).toEqual({ lifecycle: 'RESOLVED', lifecycleVerified: true });
  });
});
