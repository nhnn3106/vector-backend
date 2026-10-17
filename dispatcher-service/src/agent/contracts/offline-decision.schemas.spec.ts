import {
  OfflineDecisionInputSchema,
  OfflineDecisionResultSchema,
  OfflineDecisionSnapshotSchema,
  OfflineSuppliedSimulationSchema,
} from './offline-decision.schemas';

const uuid = '11111111-1111-4111-8111-111111111111';
const snapshot = () => ({
  schemaVersion: 1,
  caseRef: 'case_one',
  orderRef: 'order_one',
  parentOrderId: uuid,
  observedAt: '2026-10-12T00:00:00.000Z',
  source: {
    manifestId: uuid,
    status: 'REJECTED',
    offerResolution: 'RETRY_EXHAUSTED',
    offerAttempt: 4,
    maxRedispatchAttempts: 3,
    driverId: uuid,
    vehicleId: uuid,
    excludedDriverIds: [],
    excludedVehicleIds: [],
  },
  selectedUnits: [
    { parentOrderId: uuid, shipmentUnitId: uuid, legacyWholeOrder: false },
  ],
  taskKind: 'OUTBOUND',
  candidate: {
    candidateRef: 'candidate_one',
    kind: 'NEW_MANIFEST',
    driverId: uuid,
    vehicleId: uuid,
  },
});

describe('offline decision strict contracts', () => {
  it('preserves explicit missing source facts without defaults', () => {
    const value = snapshot();
    const parsed = OfflineDecisionSnapshotSchema.parse({
      ...value,
      source: {
        ...value.source,
        offerAttempt: null,
        driverId: null,
        excludedDriverIds: null,
      },
    });
    expect(parsed.source.offerAttempt).toBeNull();
    expect(parsed.source.driverId).toBeNull();
    expect(parsed.source.excludedDriverIds).toBeNull();
  });
  it.each([
    'phone',
    'address',
    'gps',
    'contact',
    'email',
    'rawResponse',
    'notes',
  ])('rejects unknown/PII field %s', (field) => {
    expect(
      OfflineDecisionSnapshotSchema.safeParse({
        ...snapshot(),
        [field]: 'private',
      }).success,
    ).toBe(false);
    expect(
      OfflineDecisionSnapshotSchema.safeParse({
        ...snapshot(),
        candidate: { ...snapshot().candidate, [field]: 'private' },
      }).success,
    ).toBe(false);
    expect(
      OfflineDecisionSnapshotSchema.safeParse({
        ...snapshot(),
        source: { ...snapshot().source, [field]: 'private' },
      }).success,
    ).toBe(false);
  });
  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER, Infinity])(
    'reuses C1 exhausted counter bound for %s',
    (offerAttempt) => {
      expect(
        OfflineDecisionSnapshotSchema.safeParse({
          ...snapshot(),
          source: { ...snapshot().source, offerAttempt },
        }).success,
      ).toBe(false);
    },
  );
  it('reuses UnitRef legacy invariant instead of interpreting unknown identity as legacy', () => {
    expect(
      OfflineDecisionSnapshotSchema.safeParse({
        ...snapshot(),
        selectedUnits: [
          {
            parentOrderId: uuid,
            shipmentUnitId: null,
            legacyWholeOrder: false,
          },
        ],
      }).success,
    ).toBe(false);
  });
  it('accepts unsupported scope structurally for a nonactionable policy decision', () => {
    expect(
      OfflineDecisionSnapshotSchema.safeParse({
        ...snapshot(),
        taskKind: 'RETURN',
        candidate: { ...snapshot().candidate, kind: 'ADDON' },
      }).success,
    ).toBe(true);
  });
  it('requires explicit simulation absence and strict envelopes', () => {
    expect(
      OfflineDecisionInputSchema.safeParse({
        snapshot: snapshot(),
        investigation: [],
        simulation: null,
      }).success,
    ).toBe(true);
    expect(
      OfflineDecisionInputSchema.safeParse({
        snapshot: snapshot(),
        investigation: [],
      }).success,
    ).toBe(false);
    expect(
      OfflineDecisionInputSchema.safeParse({
        snapshot: snapshot(),
        investigation: [],
        simulation: null,
        approve: true,
      }).success,
    ).toBe(false);
    expect(
      OfflineSuppliedSimulationSchema.safeParse({ snapshotFingerprint: 'x' })
        .success,
    ).toBe(false);
  });
  it('does not allow public output to gain execution authority or raw identity', () => {
    const advisory = {
      schemaVersion: 1,
      caseRef: 'case_one',
      reasoningMode: 'DETERMINISTIC',
      executionAuthority: false,
      persistent: false,
      requiresHumanApproval: true,
      liveInferenceGate: 'BLOCKED_LIVE_INFERENCE',
      preparedAt: snapshot().observedAt,
      evidenceRefs: [],
      missingFields: [],
      unknownMandatoryConstraints: [],
      kind: 'ADVISORY',
      actionable: false,
      reason: 'EVIDENCE_MISSING',
    };
    expect(OfflineDecisionResultSchema.safeParse(advisory).success).toBe(true);
    for (const change of [
      { executionAuthority: true },
      { persistent: true },
      { requiresHumanApproval: false },
      { actionable: true },
      { liveInferenceGate: 'ENABLED' },
      { parentOrderId: uuid },
      { summary: 'private' },
    ])
      expect(
        OfflineDecisionResultSchema.safeParse({ ...advisory, ...change })
          .success,
      ).toBe(false);
  });
});
