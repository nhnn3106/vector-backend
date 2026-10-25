import {
  buildCascadingRejectionAdvisory,
  type CascadingEvidence,
} from './cascading-rejection.advisory';

const warningId = '11111111-1111-4111-8111-111111111111';
const orderId = '22222222-2222-4222-8222-222222222222';
const unitId = '33333333-3333-4333-8333-333333333333';
const ids = [
  '44444444-4444-4444-8444-444444444444',
  '55555555-5555-4555-8555-555555555555',
  '66666666-6666-4666-8666-666666666666',
];
const drivers = [
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
];

function evidence(
  codes: CascadingEvidence['rejections'][number]['reasonCode'][],
  overrides: Partial<CascadingEvidence> = {},
): CascadingEvidence {
  return {
    warning: {
      id: warningId,
      parentOrderId: orderId,
      shipmentUnitIds: [unitId],
    },
    rejections: codes.map((reasonCode, i) => ({
      id: ids[i],
      driverId: drivers[i],
      reasonCode,
    })),
    timeoutCount: 0,
    evidenceSnapshotAt: '2026-10-25T00:00:01.000Z',
    order: {
      ORDER_STATUS: 'PENDING',
      PAYMENT_STATUS: 'PAID',
      SERVICE_TYPE: 'STANDARD',
      DECLARED_VALUE_TOTAL: '5000000',
    },
    lifecycle: { lifecycle: 'ACTIVE', observedAt: '2026-10-25T00:00:01.000Z' },
    ...overrides,
  };
}

describe('buildCascadingRejectionAdvisory (spec T10)', () => {
  it('reports two INSUFFICIENT_ESCROW as a driver-reported pattern only', () => {
    const advisory = buildCascadingRejectionAdvisory(
      evidence(['INSUFFICIENT_ESCROW', 'INSUFFICIENT_ESCROW']),
    );
    expect(advisory.diagnoses).toEqual([
      {
        code: 'REPEATED_REPORTED_REASON',
        basis: 'DRIVER_REPORTED',
        reasonCode: 'INSUFFICIENT_ESCROW',
        evidenceRefs: [`outcome:${ids[0]}`, `outcome:${ids[1]}`],
      },
    ]);
    expect(advisory.suggestions.map((s) => [s.code, s.basis])).toEqual([
      ['REVIEW_ESCROW_REQUIREMENT', 'DRIVER_REPORTED'],
      ['MANUAL_DISPATCH_REVIEW', 'SYSTEM_VERIFIED'],
    ]);
    // A wallet shortfall is never assumed from the reports.
    expect(advisory.unknownFields).toEqual(
      expect.arrayContaining(['WALLET_BALANCE', 'ESCROW_SUFFICIENCY']),
    );
    const text = JSON.stringify(advisory);
    expect(text).not.toMatch(/REDUCE|DECLARED_VALUE_REDUC|BYPASS|LOWER/i);
    expect(advisory.reportedReasonCounts).toEqual({ INSUFFICIENT_ESCROW: 2 });
  });

  it('maps unspecified reasons to REJECTION_CAUSE_UNKNOWN and ASK_DRIVER_FOR_REASON', () => {
    const advisory = buildCascadingRejectionAdvisory(
      evidence(['UNSPECIFIED', 'UNSPECIFIED']),
    );
    expect(advisory.diagnoses[0]).toMatchObject({
      code: 'REJECTION_CAUSE_UNKNOWN',
      basis: 'UNKNOWN',
      reasonCode: null,
    });
    expect(advisory.suggestions.map((s) => s.code)).toEqual([
      'ASK_DRIVER_FOR_REASON',
      'MANUAL_DISPATCH_REVIEW',
    ]);
  });

  it('marks different codes as MIXED_REPORTED_REASONS with one suggestion per code', () => {
    const advisory = buildCascadingRejectionAdvisory(
      evidence(['PICKUP_TOO_FAR', 'SCHEDULE_CONFLICT', 'OTHER']),
    );
    expect(advisory.diagnoses[0].code).toBe('MIXED_REPORTED_REASONS');
    expect(advisory.suggestions.map((s) => s.code)).toEqual([
      'REVIEW_PICKUP_DISTANCE',
      'REVIEW_SCHEDULE',
      'ASK_DRIVER_FOR_REASON',
      'MANUAL_DISPATCH_REVIEW',
    ]);
    expect(advisory.rejectionCount).toBe(3);
    expect(advisory.distinctDriverCount).toBe(3);
  });

  it('does not treat one code beside an unspecified report as repeated', () => {
    expect(
      buildCascadingRejectionAdvisory(
        evidence(['VEHICLE_CARGO_MISMATCH', 'UNSPECIFIED']),
      ).diagnoses[0].code,
    ).toBe('MIXED_REPORTED_REASONS');
  });

  it.each([
    ['PICKUP_ACCESS_DIFFICULT', 'VERIFY_PICKUP_ACCESS'],
    ['PICKUP_TOO_FAR', 'REVIEW_PICKUP_DISTANCE'],
    ['DELIVERY_TOO_FAR', 'REVIEW_DELIVERY_DISTANCE'],
    ['INSUFFICIENT_ESCROW', 'REVIEW_ESCROW_REQUIREMENT'],
    ['SCHEDULE_CONFLICT', 'REVIEW_SCHEDULE'],
    ['VEHICLE_CARGO_MISMATCH', 'VERIFY_VEHICLE_CARGO'],
    ['OTHER', 'ASK_DRIVER_FOR_REASON'],
  ] as const)('maps %s to %s', (code, suggestion) => {
    const advisory = buildCascadingRejectionAdvisory(evidence([code, code]));
    expect(advisory.suggestions[0]).toMatchObject({
      code: suggestion,
      evidenceRefs: [`outcome:${ids[0]}`, `outcome:${ids[1]}`],
    });
  });

  it('keeps Order facts verified only when read, otherwise unknown', () => {
    const read = buildCascadingRejectionAdvisory(
      evidence(['UNSPECIFIED', 'OTHER']),
    );
    expect(read.verifiedFacts).toContainEqual({
      field: 'DECLARED_VALUE_TOTAL',
      value: '5000000',
      basis: 'SYSTEM_VERIFIED',
      evidenceRef: `order:${orderId}`,
    });
    const failed = buildCascadingRejectionAdvisory(
      evidence(['UNSPECIFIED', 'OTHER'], { order: null }),
    );
    expect(failed.verifiedFacts).toEqual([]);
    expect(failed.unknownFields).toEqual([
      'ORDER_STATUS',
      'PAYMENT_STATUS',
      'SERVICE_TYPE',
      'DECLARED_VALUE_TOTAL',
      'WALLET_BALANCE',
      'ESCROW_SUFFICIENCY',
      'CUSTOMER_RATING',
      'PICKUP_ACCESSIBILITY',
    ]);
  });

  it('does not count a null source driver toward distinct drivers', () => {
    const input = evidence(['UNSPECIFIED', 'UNSPECIFIED', 'UNSPECIFIED']);
    input.rejections[2].driverId = null;
    expect(buildCascadingRejectionAdvisory(input).distinctDriverCount).toBe(2);
  });

  it('records an unverified lifecycle as null', () => {
    const advisory = buildCascadingRejectionAdvisory(
      evidence(['UNSPECIFIED', 'UNSPECIFIED'], {
        lifecycle: { lifecycle: null, observedAt: '2026-10-25T00:00:01.000Z' },
      }),
    );
    expect(advisory.lifecycleAtCompletion).toEqual({
      lifecycle: null,
      verified: false,
      observedAt: '2026-10-25T00:00:01.000Z',
    });
  });
});
