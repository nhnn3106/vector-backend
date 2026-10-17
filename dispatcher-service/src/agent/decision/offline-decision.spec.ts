import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { createAgentExecutionContext } from '../contracts/agent-context';
import {
  OFFLINE_ORDER_CHECKS,
  OFFLINE_SIMULATION_CHECKS,
  OFFLINE_SOURCE_CHECKS,
  OfflineDecisionInputSchema,
  OfflineDecisionResultSchema,
  type OfflineDecisionInput,
  type OfflineEvidenceEntry,
} from '../contracts/offline-decision.schemas';
import { ToolResultSchema } from '../contracts/agent.schemas';
import { z } from 'zod';
import {
  decideOfflineDispatch,
  offlineSnapshotFingerprint,
} from './offline-decision';

const id = (number: number) =>
  `00000000-0000-4000-8000-${number.toString().padStart(12, '0')}`;
const time = (seconds: number) =>
  new Date(Date.UTC(2026, 9, 12) + seconds * 1000).toISOString();
const hash = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
const checks = (codes: readonly string[], evidenceRef: string) =>
  codes.map((code) => ({
    code,
    result: 'PASS' as const,
    mandatory: true,
    evidenceRefs: [evidenceRef],
  }));

function fixture(): OfflineDecisionInput {
  const snapshot = {
    schemaVersion: 1 as const,
    caseRef: 'case_one',
    orderRef: 'order_one',
    parentOrderId: id(1),
    observedAt: time(0),
    source: {
      manifestId: id(2),
      status: 'REJECTED' as const,
      offerResolution: 'RETRY_EXHAUSTED' as const,
      offerAttempt: 4,
      maxRedispatchAttempts: 3,
      driverId: id(3),
      vehicleId: id(4),
      excludedDriverIds: [],
      excludedVehicleIds: [],
    },
    selectedUnits: [
      { parentOrderId: id(1), shipmentUnitId: id(5), legacyWholeOrder: false },
    ],
    taskKind: 'OUTBOUND' as const,
    candidate: {
      candidateRef: 'candidate_one',
      kind: 'NEW_MANIFEST' as const,
      driverId: id(6),
      vehicleId: id(7),
    },
  };
  const entry = (
    number: number,
    evidenceRef: string,
    projection: z.infer<typeof ToolResultSchema>,
    observedAt = time(0),
  ): OfflineEvidenceEntry => ({
    evidenceRef,
    evidence: {
      schemaVersion: 1,
      evidenceId: id(number + 20),
      runId: id(10),
      toolCallId: projection.toolCallId,
      toolName:
        projection.status === 'ERROR'
          ? projection.toolName
          : projection.data.toolName,
      leaseToken: '1',
      observedAt,
      sourceUpdatedAt: time(0),
      inputFingerprint: offlineSnapshotFingerprint(snapshot),
      outputFingerprint: hash(ToolResultSchema.parse(projection)),
      redactionVersion: 1,
      durationMs: 0,
      projection: ToolResultSchema.parse(projection),
    },
  });
  return OfflineDecisionInputSchema.parse({
    snapshot,
    investigation: [
      entry(1, 'evidence_case', {
        schemaVersion: 1,
        toolCallId: id(11),
        status: 'OK',
        evidenceRefs: ['evidence_case'],
        data: {
          toolName: 'get_redispatch_case',
          caseRef: 'case_one',
          offerAttempt: 4,
          maxRedispatchAttempts: 3,
          orderRefs: ['order_one'],
          checks: checks(OFFLINE_SOURCE_CHECKS, 'evidence_case'),
        },
      }),
      entry(2, 'evidence_order', {
        schemaVersion: 1,
        toolCallId: id(12),
        status: 'OK',
        evidenceRefs: ['evidence_order'],
        data: {
          toolName: 'get_order_context',
          caseRef: 'case_one',
          orders: [
            {
              orderRef: 'order_one',
              serviceType: 'STANDARD',
              eligible: 'YES',
              checks: checks(OFFLINE_ORDER_CHECKS, 'evidence_order'),
            },
          ],
          checks: [],
        },
      }),
    ],
    simulation: {
      snapshotFingerprint: offlineSnapshotFingerprint(snapshot),
      candidate: snapshot.candidate,
      coveredUnits: snapshot.selectedUnits,
      remainingUnits: [],
      offerCount: 1,
      simulationStartedAt: time(0),
      simulationCompletedAt: time(1),
      result: entry(
        3,
        'evidence_simulation',
        {
          schemaVersion: 1,
          toolCallId: id(13),
          status: 'OK',
          evidenceRefs: ['evidence_simulation'],
          data: {
            toolName: 'simulate_dispatch_options',
            caseRef: 'case_one',
            options: [
              {
                optionRef: 'option_one',
                candidateRef: 'candidate_one',
                kind: 'NEW_MANIFEST',
                feasible: true,
                metrics: {
                  totalDistanceKm: 12,
                  estimatedMinutes: 25,
                  additionalDistanceKm: null,
                  additionalMinutes: null,
                  maxOldDeliveryDelayMin: null,
                  weightKg: 10,
                  volumeCbm: 0.5,
                },
                quality: 'VERIFIED',
                checks: checks(
                  OFFLINE_SIMULATION_CHECKS,
                  'evidence_simulation',
                ),
              },
            ],
            checks: [],
          },
        },
        time(1),
      ),
    },
  });
}

function context(now = time(30)) {
  return createAgentExecutionContext(
    {
      run: {
        schemaVersion: 1,
        policyVersion: '1',
        runId: id(10),
        caseId: id(9),
        generation: 0,
        trigger: 'REACTIVE',
        status: 'RUNNING',
        phase: 'INVESTIGATING',
        outcome: 'NONE',
        reasoningMode: 'DETERMINISTIC',
        infrastructureAttempts: 1,
        modelHttpAttempts: 0,
        toolExecutions: 0,
        leaseVersion: '1',
        leaseOwner: id(8),
        leaseToken: '1',
        createdAt: time(20),
        executionStartedAt: time(20),
        runDeadlineAt: time(110),
        heartbeatAt: time(20),
        leaseExpiresAt: time(140),
        nextAttemptAt: null,
        finishedAt: null,
        errorCode: null,
      },
      references: {
        caseRef: 'case_one',
        orderRefs: ['order_one'],
        candidateRefs: ['candidate_one', 'candidate_other'],
        optionRefs: ['option_one', 'option_other'],
        feasibleOptionRefs: ['option_one'],
        evidenceRefs: [
          'evidence_case',
          'evidence_order',
          'evidence_simulation',
          'evidence_other',
        ],
      },
    },
    now,
  );
}

function refresh(input: OfflineDecisionInput) {
  const fingerprint = offlineSnapshotFingerprint(input.snapshot);
  for (const entry of [
    ...input.investigation,
    ...(input.simulation ? [input.simulation.result] : []),
  ]) {
    entry.evidence.inputFingerprint = fingerprint;
    entry.evidence.projection = ToolResultSchema.parse(
      entry.evidence.projection,
    );
    entry.evidence.outputFingerprint = hash(entry.evidence.projection);
  }
  if (input.simulation) input.simulation.snapshotFingerprint = fingerprint;
  return input;
}
const run = (input: unknown, seconds = 30) =>
  decideOfflineDispatch(input, context(), { now: () => time(seconds) });
const orderData = (input: OfflineDecisionInput) => {
  const result = input.investigation[1].evidence.projection;
  if (result.status === 'ERROR' || result.data.toolName !== 'get_order_context')
    throw new Error('Fixture error');
  return result.data;
};
const caseData = (input: OfflineDecisionInput) => {
  const result = input.investigation[0].evidence.projection;
  if (
    result.status === 'ERROR' ||
    result.data.toolName !== 'get_redispatch_case'
  )
    throw new Error('Fixture error');
  return result.data;
};
const optionData = (input: OfflineDecisionInput) => {
  const result = input.simulation!.result.evidence.projection;
  if (
    result.status === 'ERROR' ||
    result.data.toolName !== 'simulate_dispatch_options'
  )
    throw new Error('Fixture error');
  return result.data;
};

describe('deterministic offline dispatch policy', () => {
  it('returns one sanitized draft, keeps supplied metrics and grants no execution authority', () => {
    const input = refresh(fixture());
    const before = JSON.stringify(input);
    const result = run(input);
    expect(result).toMatchObject({
      kind: 'PROPOSAL_DRAFT',
      actionable: true,
      executionAuthority: false,
      persistent: false,
      requiresHumanApproval: true,
      liveInferenceGate: 'BLOCKED_LIVE_INFERENCE',
      expiresAt: time(121),
      evidenceRefs: ['evidence_case', 'evidence_order', 'evidence_simulation'],
    });
    if (result.kind !== 'PROPOSAL_DRAFT') throw new Error('Expected draft');
    expect(result.option.metrics).toEqual(optionData(input).options[0].metrics);
    expect(result.recommendation.recommendedOptionRef).toBe('option_one');
    expect(JSON.stringify(result)).not.toContain(id(1));
    expect(JSON.stringify(result)).not.toContain(id(6));
    expect(JSON.stringify(input)).toBe(before);
    expect(run(input)).toEqual(result);
  });
  it.each(OFFLINE_ORDER_CHECKS)('skips proven %s failure', (code) => {
    const input = fixture();
    orderData(input).orders[0].checks.find(
      (check) => check.code === code,
    )!.result = 'FAIL';
    expect(run(refresh(input))).toMatchObject({
      kind: 'SKIPPED',
      reason: `${code}_FAILED`,
      actionable: false,
    });
  });
  it('skips proven parent ineligibility', () => {
    const input = fixture();
    orderData(input).orders[0].eligible = 'NO';
    expect(run(refresh(input))).toMatchObject({
      kind: 'SKIPPED',
      reason: 'ORDER_INELIGIBLE',
    });
  });
  it.each(['driverId', 'vehicleId'] as const)(
    'enforces final source %s with empty excluded arrays and UUID case normalization',
    (field) => {
      const input = fixture();
      input.snapshot.source[field] = 'abcdefab-abcd-4abc-8abc-abcdefabcdef';
      input.snapshot.candidate[field] =
        input.snapshot.source[field].toUpperCase();
      expect(run(refresh(input))).toMatchObject({
        kind: 'SKIPPED',
        reason: 'SOURCE_TARGET_EXCLUDED',
      });
    },
  );
  it.each(['excludedDriverIds', 'excludedVehicleIds'] as const)(
    'enforces explicit %s',
    (field) => {
      const input = fixture();
      input.snapshot.source[field] = [
        input.snapshot.candidate[
          field === 'excludedDriverIds' ? 'driverId' : 'vehicleId'
        ]!,
      ];
      expect(run(refresh(input))).toMatchObject({
        kind: 'SKIPPED',
        reason: 'SOURCE_TARGET_EXCLUDED',
      });
    },
  );
  it.each([
    'status',
    'offerResolution',
    'offerAttempt',
    'maxRedispatchAttempts',
    'driverId',
    'vehicleId',
    'excludedDriverIds',
    'excludedVehicleIds',
  ] as const)('preserves missing source %s as advisory', (field) => {
    const input = fixture();
    input.snapshot.source[field] = null;
    expect(run(refresh(input))).toMatchObject({
      kind: 'ADVISORY',
      reason: 'SOURCE_INCOMPLETE',
    });
  });
  it('does not substitute default retry configuration or fabricate exhaustion', () => {
    const input = fixture();
    input.snapshot.source.offerAttempt = 3;
    caseData(input).offerAttempt = 3;
    expect(run(refresh(input))).toMatchObject({
      kind: 'ADVISORY',
      reason: 'EVIDENCE_INCONSISTENT',
    });
    input.snapshot.source.offerAttempt = 5;
    input.snapshot.source.maxRedispatchAttempts = 4;
    caseData(input).offerAttempt = 5;
    caseData(input).maxRedispatchAttempts = 4;
    expect(run(refresh(input)).kind).toBe('PROPOSAL_DRAFT');
  });
  it.each(['RETURN', 'HANDOFF', 'UNKNOWN'] as const)(
    'excludes %s task scope',
    (taskKind) => {
      const input = fixture();
      input.snapshot.taskKind = taskKind;
      expect(run(refresh(input))).toMatchObject({
        kind: 'ADVISORY',
        reason: 'OUT_OF_SCOPE',
      });
    },
  );
  it('excludes EXPRESS, ADDON, legacy and multiple units without declaring ineligibility', () => {
    const inputs = [fixture(), fixture(), fixture(), fixture()];
    orderData(inputs[0]).orders[0].serviceType = 'EXPRESS';
    inputs[1].snapshot.candidate.kind = 'ADDON';
    inputs[2].snapshot.selectedUnits[0] = {
      parentOrderId: id(1),
      shipmentUnitId: null,
      legacyWholeOrder: true,
    };
    inputs[3].snapshot.selectedUnits.push({
      parentOrderId: id(1),
      shipmentUnitId: id(14),
      legacyWholeOrder: false,
    });
    for (const input of inputs)
      expect(run(refresh(input))).toMatchObject({
        kind: 'ADVISORY',
        reason: 'OUT_OF_SCOPE',
      });
  });
  it('requires evidence presence instead of trusting ineligible declarations', () => {
    const input = fixture();
    orderData(input).orders[0].eligible = 'NO';
    input.investigation = [];
    expect(run(refresh(input))).toMatchObject({
      kind: 'ADVISORY',
      reason: 'EVIDENCE_MISSING',
    });
  });
  it('retains UNKNOWN parent eligibility and mandatory facts', () => {
    const input = fixture();
    orderData(input).orders[0].eligible = 'UNKNOWN';
    const result = input.investigation[1].evidence.projection;
    if (result.status === 'ERROR') throw new Error('Fixture error');
    input.investigation[1].evidence.projection = {
      ...result,
      status: 'PARTIAL',
      missingFields: ['ORDER_STATE'],
      unknownMandatoryConstraints: [],
    };
    expect(run(refresh(input))).toMatchObject({
      kind: 'ADVISORY',
      reason: 'MANDATORY_CHECK_UNKNOWN',
    });
    orderData(input).orders[0].checks[0].result = 'UNKNOWN';
    const partial = input.investigation[1].evidence.projection;
    if (partial.status !== 'PARTIAL') throw new Error('Fixture error');
    partial.unknownMandatoryConstraints = ['PAYMENT_CLEAR'];
    expect(run(refresh(input))).toMatchObject({
      kind: 'ADVISORY',
      reason: 'MANDATORY_CHECK_UNKNOWN',
      missingFields: ['ORDER_STATE'],
      unknownMandatoryConstraints: ['PAYMENT_CLEAR'],
    });
  });
  it.each([
    ...OFFLINE_SOURCE_CHECKS,
    ...OFFLINE_ORDER_CHECKS,
    ...OFFLINE_SIMULATION_CHECKS,
  ])('requires the specific mandatory %s check', (code) => {
    const input = fixture();
    caseData(input).checks = caseData(input).checks.filter(
      (check) => check.code !== code,
    );
    orderData(input).orders[0].checks = orderData(
      input,
    ).orders[0].checks.filter((check) => check.code !== code);
    optionData(input).options[0].checks = optionData(
      input,
    ).options[0].checks.filter((check) => check.code !== code);
    expect(run(refresh(input))).toMatchObject({
      kind: 'ADVISORY',
      reason: 'MANDATORY_CHECK_MISSING',
    });
  });
  it('rejects duplicate, downgraded, unsupported or unbacked checks', () => {
    const inputs = [fixture(), fixture(), fixture(), fixture()];
    orderData(inputs[0]).orders[0].checks.push(
      orderData(inputs[0]).orders[0].checks[0],
    );
    orderData(inputs[1]).orders[0].checks[0].mandatory = false;
    orderData(inputs[2]).orders[0].checks[0].code = 'PRIVATE_NOTE';
    orderData(inputs[3]).orders[0].checks[0].evidenceRefs = ['evidence_other'];
    for (const input of inputs)
      expect(run(refresh(input))).toMatchObject({
        kind: 'ADVISORY',
        reason: 'EVIDENCE_INCONSISTENT',
      });
  });
  it('returns advisory for absent simulation', () => {
    const input = fixture();
    input.simulation = null;
    expect(run(input)).toMatchObject({
      kind: 'ADVISORY',
      reason: 'SIMULATION_MISSING',
    });
  });
  it.each(['STALE', 'DEGRADED', 'UNKNOWN'] as const)(
    'never acts on %s routing quality',
    (quality) => {
      const input = fixture();
      const option = optionData(input).options[0];
      option.quality = quality;
      option.feasible = false;
      if (quality === 'UNKNOWN') {
        const result = input.simulation!.result.evidence.projection;
        if (result.status === 'ERROR') throw new Error('Fixture error');
        input.simulation!.result.evidence.projection = {
          ...result,
          status: 'PARTIAL',
          missingFields: ['ROUTING_METADATA'],
          unknownMandatoryConstraints: [],
        };
      }
      expect(run(refresh(input))).toMatchObject({
        kind: 'ADVISORY',
        reason: 'SIMULATION_UNVERIFIED',
      });
    },
  );
  it('rejects infeasible simulation and missing capacity metrics', () => {
    const input = fixture();
    optionData(input).options[0].feasible = false;
    expect(run(refresh(input))).toMatchObject({
      kind: 'ADVISORY',
      reason: 'SIMULATION_INFEASIBLE',
    });
    optionData(input).options[0].feasible = true;
    optionData(input).options[0].metrics.weightKg = null;
    expect(run(refresh(input))).toMatchObject({
      kind: 'ADVISORY',
      reason: 'SIMULATION_INCOMPLETE',
    });
  });
  it('does not accept a fabricated feasible result with missing route metrics', () => {
    const input = fixture();
    optionData(input).options[0].metrics.totalDistanceKm = null;
    expect(() => run(refresh(input))).toThrow();
  });
  it('retains missing route metrics as a nonactionable partial result', () => {
    const input = fixture();
    const option = optionData(input).options[0];
    option.feasible = false;
    option.metrics.totalDistanceKm = null;
    const result = input.simulation!.result.evidence.projection;
    if (result.status === 'ERROR') throw new Error('Fixture error');
    input.simulation!.result.evidence.projection = {
      ...result,
      status: 'PARTIAL',
      missingFields: ['METRICS'],
      unknownMandatoryConstraints: [],
    };
    expect(run(refresh(input))).toMatchObject({
      kind: 'ADVISORY',
      actionable: false,
      missingFields: ['METRICS'],
    });
  });
  it('does not treat an UNKNOWN routing check as proven ineligibility', () => {
    const input = fixture();
    const option = optionData(input).options[0];
    option.feasible = false;
    option.checks.find((check) => check.code === 'ROUTING_VERIFIED')!.result =
      'UNKNOWN';
    const result = input.simulation!.result.evidence.projection;
    if (result.status === 'ERROR') throw new Error('Fixture error');
    input.simulation!.result.evidence.projection = {
      ...result,
      status: 'PARTIAL',
      missingFields: ['ROUTING_METADATA'],
      unknownMandatoryConstraints: ['ROUTING_VERIFIED'],
    };
    expect(run(refresh(input))).toMatchObject({
      kind: 'ADVISORY',
      reason: 'MANDATORY_CHECK_UNKNOWN',
      unknownMandatoryConstraints: ['ROUTING_VERIFIED'],
    });
  });
  it('requires supplied envelope references, unique evidence identities and matching counts', () => {
    const inputs = [fixture(), fixture(), fixture(), fixture()];
    inputs[0].investigation[0].evidence.projection.evidenceRefs.push(
      'evidence_other',
    );
    inputs[1].investigation[1].evidence.evidenceId =
      inputs[1].investigation[0].evidence.evidenceId;
    caseData(inputs[2]).offerAttempt = 5;
    inputs[3].investigation[0].evidence.durationMs = 3001;
    for (const input of inputs)
      expect(run(refresh(input))).toMatchObject({
        kind: 'ADVISORY',
        reason: 'EVIDENCE_INCONSISTENT',
      });
  });
  it('returns advisory for a tool error without treating it as absence of candidates', () => {
    const input = fixture();
    input.investigation[1].evidence.projection = {
      schemaVersion: 1,
      toolCallId: id(12),
      status: 'ERROR',
      evidenceRefs: ['evidence_order'],
      toolName: 'get_order_context',
      error: { code: 'READ_TIMEOUT', retryable: true },
    };
    expect(run(refresh(input))).toMatchObject({
      kind: 'ADVISORY',
      reason: 'EVIDENCE_MISSING',
    });
  });
  it.each([
    'coverage',
    'remaining',
    'multiOffer',
    'multiOption',
    'candidate',
    'unit',
    'parent',
    'kind',
  ] as const)('fails closed on simulation %s scope', (field) => {
    const input = fixture();
    const simulation = input.simulation!;
    switch (field) {
      case 'coverage':
        simulation.coveredUnits = [];
        break;
      case 'remaining':
        simulation.remainingUnits = input.snapshot.selectedUnits;
        break;
      case 'multiOffer':
        simulation.offerCount = 2;
        break;
      case 'multiOption':
        optionData(input).options.push({
          ...optionData(input).options[0],
          optionRef: 'option_other',
        });
        break;
      case 'candidate':
        simulation.candidate.driverId = id(99);
        break;
      case 'unit':
        simulation.coveredUnits[0].shipmentUnitId = id(99);
        break;
      case 'parent':
        simulation.coveredUnits[0].parentOrderId = id(99);
        break;
      case 'kind':
        optionData(input).options[0].kind = 'ADDON';
        break;
    }
    expect(run(refresh(input))).toMatchObject({
      kind: 'ADVISORY',
      reason: 'SIMULATION_SCOPE_MISMATCH',
    });
  });
  it.each([90.999, 91, 91.001])(
    'uses original completion TTL at t=%s',
    (seconds) => {
      const result = run(fixture(), seconds);
      if (seconds <= 91)
        expect(result).toMatchObject({
          kind: 'PROPOSAL_DRAFT',
          expiresAt: time(121),
        });
      else
        expect(result).toMatchObject({
          kind: 'ADVISORY',
          reason: 'INSUFFICIENT_TTL',
        });
    },
  );
  it('rejects stale, future and malformed observation times', () => {
    const input = fixture();
    input.snapshot.observedAt = time(-100);
    expect(run(refresh(input))).toMatchObject({
      kind: 'ADVISORY',
      reason: 'EVIDENCE_STALE',
    });
    input.snapshot.observedAt = time(0);
    refresh(input);
    input.investigation[0].evidence.sourceUpdatedAt = time(31);
    expect(run(input)).toMatchObject({
      kind: 'ADVISORY',
      reason: 'EVIDENCE_INCONSISTENT',
    });
    expect(() =>
      run({
        ...fixture(),
        snapshot: { ...fixture().snapshot, observedAt: 'not-time' },
      }),
    ).toThrow();
  });
  it('treats freshness equality as stale', () => {
    const input = fixture();
    input.snapshot.observedAt = time(-90);
    expect(run(refresh(input))).toMatchObject({
      kind: 'ADVISORY',
      reason: 'EVIDENCE_STALE',
    });
  });
  it('does not confuse an unchanged source update timestamp with stale observation', () => {
    const input = fixture();
    for (const entry of [...input.investigation, input.simulation!.result])
      entry.evidence.sourceUpdatedAt = time(-3600);
    expect(run(input).kind).toBe('PROPOSAL_DRAFT');
  });
  it('also validates the public draft TTL, scope and mandatory checks at the result boundary', () => {
    const result = run(fixture());
    if (result.kind !== 'PROPOSAL_DRAFT') throw new Error('Expected draft');
    expect(
      OfflineDecisionResultSchema.safeParse({ ...result, expiresAt: time(300) })
        .success,
    ).toBe(false);
    expect(
      OfflineDecisionResultSchema.safeParse({
        ...result,
        option: { ...result.option, kind: 'ADDON' },
      }).success,
    ).toBe(false);
    expect(
      OfflineDecisionResultSchema.safeParse({
        ...result,
        option: { ...result.option, checks: result.option.checks.slice(1) },
      }).success,
    ).toBe(false);
    expect(
      OfflineDecisionResultSchema.safeParse({
        ...result,
        kind: 'SKIPPED',
        actionable: false,
        reason: 'EVIDENCE_MISSING',
      }).success,
    ).toBe(false);
  });
  it('samples trusted time again at output preparation and never extends TTL', () => {
    const clock = jest
      .fn()
      .mockReturnValueOnce(time(90))
      .mockReturnValueOnce(time(91.001));
    expect(
      decideOfflineDispatch(fixture(), context(), { now: clock }),
    ).toMatchObject({
      kind: 'ADVISORY',
      reason: 'INSUFFICIENT_TTL',
      preparedAt: time(91.001),
    });
    expect(clock).toHaveBeenCalledTimes(2);
  });
  it('rejects clock rollback and a deadline lost during output preparation', () => {
    for (const [second, error] of [
      [29, 'INVALID_EXECUTION_CLOCK'],
      [110, 'RUN_DEADLINE_EXCEEDED'],
    ] as const) {
      const clock = jest
        .fn()
        .mockReturnValueOnce(time(30))
        .mockReturnValueOnce(time(second));
      expect(() =>
        decideOfflineDispatch(fixture(), context(), { now: clock }),
      ).toThrow(error);
    }
  });
  it('checks simulation operation clocks and canonical target binding', () => {
    const inputs = [fixture(), fixture(), fixture(), fixture(), fixture()];
    inputs[0].simulation!.simulationStartedAt = time(2);
    inputs[1].simulation!.simulationStartedAt = time(-1);
    inputs[2].simulation!.simulationCompletedAt = time(11);
    inputs[2].simulation!.result.evidence.observedAt = time(11);
    inputs[3].simulation!.snapshotFingerprint = 'f'.repeat(64);
    optionData(inputs[4]).options[0].candidateRef = 'candidate_other';
    for (const input of inputs.slice(0, 3))
      expect(run(input)).toMatchObject({
        kind: 'ADVISORY',
        reason: 'EVIDENCE_INCONSISTENT',
      });
    for (const input of inputs.slice(3)) {
      // Preserve the deliberately mismatched envelope fingerprint.
      input.simulation!.result.evidence.outputFingerprint = hash(
        input.simulation!.result.evidence.projection,
      );
      expect(run(input)).toMatchObject({
        kind: 'ADVISORY',
        reason: 'SIMULATION_SCOPE_MISMATCH',
      });
    }
  });
  it.each([NaN, Infinity, -1])(
    'rejects malformed supplied metrics %s',
    (metric) => {
      const input = fixture();
      optionData(input).options[0].metrics.totalDistanceKm = metric;
      expect(() => run(input)).toThrow();
    },
  );
  it('rejects missing timestamp, mismatched fingerprints and changed facts', () => {
    const input = fixture();
    input.investigation[0].evidence.sourceUpdatedAt = null;
    expect(run(input)).toMatchObject({
      kind: 'ADVISORY',
      reason: 'EVIDENCE_MISSING',
    });
    const changed = fixture();
    changed.snapshot.source.offerAttempt = 5;
    expect(run(changed)).toMatchObject({
      kind: 'ADVISORY',
      reason: 'EVIDENCE_INCONSISTENT',
    });
    const projection = fixture();
    orderData(projection).orders[0].eligible = 'NO';
    expect(run(projection)).toMatchObject({
      kind: 'ADVISORY',
      reason: 'EVIDENCE_INCONSISTENT',
    });
  });
  it.each(['case', 'order', 'candidate', 'evidence', 'run', 'lease'] as const)(
    'rejects cross-scope %s references',
    (field) => {
      const input = fixture();
      switch (field) {
        case 'case':
          input.snapshot.caseRef = 'case_other';
          break;
        case 'order':
          input.snapshot.orderRef = 'order_other';
          break;
        case 'candidate':
          input.snapshot.candidate.candidateRef = 'candidate_unknown';
          break;
        case 'evidence':
          input.investigation[0].evidenceRef = 'evidence_unknown';
          break;
        case 'run':
          input.investigation[0].evidence.runId = id(99);
          break;
        case 'lease':
          input.investigation[0].evidence.leaseToken = '2';
          break;
      }
      expect(() => run(refresh(input))).toThrow(
        /SCOPE_MISMATCH|UNKNOWN_REFERENCE/,
      );
    },
  );
  it('rejects a recommendation outside server-issued feasible options', () => {
    const input = fixture();
    optionData(input).options[0].optionRef = 'option_other';
    expect(() => run(refresh(input))).toThrow('OPTION_NOT_FEASIBLE');
  });
  it('does not mint authority from a copied context or ignore the run deadline', () => {
    expect(() =>
      decideOfflineDispatch(
        fixture(),
        { ...context() },
        { now: () => time(30) },
      ),
    ).toThrow('UNTRUSTED_EXECUTION_CONTEXT');
    expect(() => run(fixture(), 110)).toThrow('RUN_DEADLINE_EXCEEDED');
  });
  it.each(['phone', 'contact', 'gps', 'address'])(
    'rejects raw %s in supplied sanitized projection',
    (field) => {
      const input = fixture();
      const result = input.simulation!.result.evidence.projection;
      expect(() =>
        run({
          ...input,
          simulation: {
            ...input.simulation,
            result: {
              ...input.simulation!.result,
              evidence: {
                ...input.simulation!.result.evidence,
                projection: { ...result, [field]: 'private' },
              },
            },
          },
        }),
      ).toThrow();
    },
  );
});

describe('offline decision import isolation', () => {
  it('keeps the complete production import graph restricted to pure contracts and crypto', () => {
    const visited = new Set<string>();
    const walk = (file: string) => {
      if (visited.has(file)) return;
      visited.add(file);
      const source = ts.createSourceFile(
        file,
        readFileSync(file, 'utf8'),
        ts.ScriptTarget.Latest,
        true,
      );
      const visit = (node: ts.Node) => {
        if (
          ts.isImportDeclaration(node) &&
          ts.isStringLiteral(node.moduleSpecifier)
        ) {
          const name = node.moduleSpecifier.text;
          if (name.startsWith('.')) {
            const path = resolve(file, '..', `${name}.ts`);
            expect(path.replace(/\\/g, '/')).toMatch(
              /\/agent\/(contracts|decision)\//,
            );
            walk(path);
          } else expect(['zod', 'node:crypto']).toContain(name);
        }
        if (ts.isCallExpression(node)) {
          expect(node.expression.getText(source)).not.toMatch(
            /^(require|import|fetch|setInterval|setTimeout)$/,
          );
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    };
    walk(resolve(__dirname, 'offline-decision.ts'));
    expect(visited.size).toBeGreaterThan(2);
  });
});
