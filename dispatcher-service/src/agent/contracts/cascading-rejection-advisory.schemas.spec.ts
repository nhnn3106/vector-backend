import { parseAgentConfig } from '../agent-config';
import { CascadingRejectionAdvisorySchema } from './cascading-rejection-advisory.schemas';
import { OfflineDecisionResultSchema } from './offline-decision.schemas';

const warningId = '11111111-1111-4111-8111-111111111111';
const orderId = '22222222-2222-4222-8222-222222222222';
const unitId = '33333333-3333-4333-8333-333333333333';
const outcomeA = '44444444-4444-4444-8444-444444444444';
const outcomeB = '55555555-5555-4555-8555-555555555555';

const cascadingAdvisoryFixture = () => ({
  warningId,
  parentOrderId: orderId,
  shipmentUnitIds: [unitId],
  evidenceSnapshotAt: '2026-10-25T00:00:01.000Z',
  countedOutcomeIds: [outcomeA, outcomeB],
  rejectionCount: 2,
  distinctDriverCount: 2,
  timeoutCount: 0,
  reportedReasonCounts: { UNSPECIFIED: 2 },
  diagnoses: [
    {
      code: 'REJECTION_CAUSE_UNKNOWN' as const,
      basis: 'UNKNOWN' as const,
      reasonCode: null,
      evidenceRefs: [`outcome:${outcomeA}`, `outcome:${outcomeB}`],
    },
  ],
  verifiedFacts: [],
  unknownFields: ['WALLET_BALANCE' as const],
  suggestions: [
    {
      code: 'MANUAL_DISPATCH_REVIEW' as const,
      basis: 'UNKNOWN' as const,
      evidenceRefs: [`warning:${warningId}`],
    },
  ],
  lifecycleAtCompletion: {
    lifecycle: 'ACTIVE' as const,
    verified: true,
    observedAt: '2026-10-25T00:00:01.000Z',
  },
});

const envelope = (
  cascadingRejection: unknown = cascadingAdvisoryFixture(),
) => ({
  schemaVersion: 1,
  caseRef: 'case_one',
  kind: 'ADVISORY',
  actionable: false,
  reasoningMode: 'DETERMINISTIC',
  executionAuthority: false,
  persistent: false,
  requiresHumanApproval: true,
  liveInferenceGate: 'BLOCKED_LIVE_INFERENCE',
  preparedAt: '2026-10-25T00:00:02.000Z',
  evidenceRefs: [],
  missingFields: [],
  unknownMandatoryConstraints: [],
  reason: 'CASCADING_REJECTION_REVIEW',
  cascadingRejection,
});

describe('cascading rejection advisory contract', () => {
  it('accepts a deterministic advisory inside the ADVISORY envelope', () => {
    expect(OfflineDecisionResultSchema.parse(envelope())).toMatchObject({
      reason: 'CASCADING_REJECTION_REVIEW',
      executionAuthority: false,
      actionable: false,
    });
  });

  it('requires MANUAL_DISPATCH_REVIEW and ledger-bound evidence', () => {
    const noManual = cascadingAdvisoryFixture();
    noManual.suggestions[0].code =
      'ASK_DRIVER_FOR_REASON' as unknown as 'MANUAL_DISPATCH_REVIEW';
    expect(CascadingRejectionAdvisorySchema.safeParse(noManual).success).toBe(
      false,
    );
    const foreign = cascadingAdvisoryFixture();
    foreign.suggestions[0].evidenceRefs = [
      'outcome:66666666-6666-4666-8666-666666666666',
    ];
    expect(CascadingRejectionAdvisorySchema.safeParse(foreign).success).toBe(
      false,
    );
  });

  it('never accepts a SYSTEM_VERIFIED diagnosis or a driver note', () => {
    const verified = cascadingAdvisoryFixture() as Record<string, unknown>;
    verified.diagnoses = [
      { ...cascadingAdvisoryFixture().diagnoses[0], basis: 'SYSTEM_VERIFIED' },
    ];
    expect(CascadingRejectionAdvisorySchema.safeParse(verified).success).toBe(
      false,
    );
    expect(
      CascadingRejectionAdvisorySchema.safeParse({
        ...cascadingAdvisoryFixture(),
        reasonNote: 'free text',
      }).success,
    ).toBe(false);
  });

  it('rejects counts that disagree with the counted outcomes', () => {
    expect(
      CascadingRejectionAdvisorySchema.safeParse({
        ...cascadingAdvisoryFixture(),
        reportedReasonCounts: { UNSPECIFIED: 3 },
      }).success,
    ).toBe(false);
  });

  it('binds the reason, forbids VRP/model output and envelope evidence rows', () => {
    expect(
      OfflineDecisionResultSchema.safeParse({
        ...envelope(),
        reason: 'VRP_UNAVAILABLE',
      }).success,
    ).toBe(false);
    expect(
      OfflineDecisionResultSchema.safeParse({
        ...envelope(),
        cascadingRejection: undefined,
      }).success,
    ).toBe(false);
    expect(
      OfflineDecisionResultSchema.safeParse({
        ...envelope(),
        evidenceRefs: ['evidence_one'],
      }).success,
    ).toBe(false);
    expect(
      OfflineDecisionResultSchema.safeParse({
        ...envelope(),
        liveInferenceGate: 'OPERATOR_APPROVED',
      }).success,
    ).toBe(false);
  });
});

describe('AGENT_CASCADING_REJECTION_ENABLED child flag', () => {
  it('defaults off and requires the global agent flag', () => {
    expect(parseAgentConfig({}).cascadingRejectionEnabled).toBe(false);
    expect(() =>
      parseAgentConfig({ AGENT_CASCADING_REJECTION_ENABLED: 'true' }),
    ).toThrow('AGENT_CONFIG_INVALID');
    expect(
      parseAgentConfig({
        AGENT_ENABLED: 'true',
        AGENT_CASCADING_REJECTION_ENABLED: 'true',
      }).cascadingRejectionEnabled,
    ).toBe(true);
    expect(() =>
      parseAgentConfig({ AGENT_CASCADING_REJECTION_ENABLED: 'yes' }),
    ).toThrow('AGENT_CASCADING_REJECTION_ENABLED');
  });
});
