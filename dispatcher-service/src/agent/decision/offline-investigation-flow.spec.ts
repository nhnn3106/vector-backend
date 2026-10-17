import { createHash } from 'node:crypto';
import {
  InvestigationReadBundleSchema,
  type InvestigationReadBundle,
  type InvestigationSelection,
} from '../adapters/investigation-read.contracts';
import { createTrustedInvestigationAdapter } from '../adapters/trusted-investigation.adapter';
import {
  createAgentExecutionContext,
  type AgentExecutionContext,
} from '../contracts/agent-context';
import { ToolResultSchema } from '../contracts/agent.schemas';
import {
  OfflineDecisionInputSchema,
  OfflineEvidenceEntrySchema,
  type OfflineDecisionSnapshot,
} from '../contracts/offline-decision.schemas';
import {
  decideOfflineDispatch,
  offlineSnapshotFingerprint,
} from './offline-decision';
import { z } from 'zod';

const id = (number: number) =>
  `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const time = (seconds: number) =>
  new Date(Date.UTC(2026, 9, 12) + seconds * 1000).toISOString();

const selection: InvestigationSelection = {
  caseRef: 'case_flow',
  orderRef: 'order_flow',
  candidateRef: 'candidate_flow',
  manifestId: id(1),
  parentOrderId: id(2),
  shipmentUnitId: id(3),
  driverId: id(4),
  vehicleId: id(5),
  caseEvidenceRef: 'evidence_case',
  orderEvidenceRef: 'evidence_order',
  fleetEvidenceRef: 'evidence_fleet',
  caseToolCallId: id(6),
  orderToolCallId: id(7),
};

function context(): AgentExecutionContext {
  return createAgentExecutionContext(
    {
      run: {
        schemaVersion: 1,
        policyVersion: '1',
        runId: id(10),
        caseId: id(11),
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
        leaseOwner: id(12),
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
        caseRef: selection.caseRef,
        orderRefs: [selection.orderRef],
        candidateRefs: [selection.candidateRef],
        optionRefs: [],
        feasibleOptionRefs: [],
        evidenceRefs: [
          selection.caseEvidenceRef,
          selection.orderEvidenceRef,
          selection.fleetEvidenceRef,
        ],
      },
    },
    time(30),
  );
}

function rawReads(historicalEvidence: boolean): InvestigationReadBundle {
  const row = (number: number, data: unknown) => ({
    availability: 'AVAILABLE',
    readId: id(number),
    observedAt: time(29),
    sourceUpdatedAt: time(0),
    complete: true,
    data,
  });
  return InvestigationReadBundleSchema.parse({
    manifest: row(20, {
      id: selection.manifestId,
      status: 'REJECTED',
      serviceType: 'STANDARD',
      offerResolution: 'RETRY_EXHAUSTED',
      offerAttempt: 4,
      driverId: id(8),
      vehicleId: id(9),
      excludedDriverIds: [],
      excludedVehicleIds: [],
      stops: [
        {
          parentOrderId: selection.parentOrderId,
          shipmentUnitIds: [selection.shipmentUnitId],
          stopType: 'PICKUP',
          status: 'CANCELED',
        },
      ],
    }),
    order: row(21, {
      id: selection.parentOrderId,
      status: 'CREATED',
      serviceType: 'STANDARD',
      paymentStatus: null,
      shipmentUnits: [
        {
          id: selection.shipmentUnitId,
          status: 'CREATED',
          pickupProgress: 'NOT_STARTED',
          driverId: null,
          updatedAt: time(0),
        },
      ],
    }),
    localOrder: row(22, {
      orderId: selection.parentOrderId,
      dispatchStatus: 'WAITING_FOR_DRIVER',
      handoffLat: null,
      handoffLng: null,
    }),
    reservations: row(23, { manifests: [], addons: [] }),
    driver: {
      ...row(24, {
        id: selection.driverId,
        status: 'AVAILABLE',
        verifyStatus: 'APPROVED',
        accountLocked: false,
        currentVehicleId: selection.vehicleId,
      }),
      sourceUpdatedAt: null,
    },
    vehicle: {
      ...row(25, {
        id: selection.vehicleId,
        status: 'ACTIVE',
        currentDriverId: selection.driverId,
      }),
      sourceUpdatedAt: null,
    },
    exhaustion: historicalEvidence
      ? row(26, {
          eventId: id(27),
          eventVersion: 1,
          eventType: 'dispatch.redispatch_exhausted.v1',
          aggregateType: 'Manifest',
          manifestId: selection.manifestId,
          parentOrderIds: [selection.parentOrderId],
          offerAttempt: 4,
          maxRedispatchAttempts: 3,
          finalCloseReason: 'DRIVER_REJECTED',
          occurredAt: time(0),
          correlationId: id(28),
          causationId: null,
        })
      : {
          availability: 'UNKNOWN',
          readId: id(26),
          observedAt: time(29),
          sourceUpdatedAt: null,
          complete: false,
          data: null,
        },
  });
}

/** Synthetic C1 envelope for this test only, not a production provenance factory.
 * observedAt denotes adapter bundle completion; per-read times remain in receipts.
 * Case sourceUpdatedAt is the observed manifest timestamp, not a missing event date.
 * Both scenarios use unchanged known manifest/Order versions in this synthetic bundle.
 */
function syntheticEvidence(
  snapshot: OfflineDecisionSnapshot,
  result: z.infer<typeof ToolResultSchema>,
  evidenceRef: string,
  evidenceId: string,
  sourceUpdatedAt: string | null,
  executionContext: AgentExecutionContext,
  durationMs: number,
) {
  const projection = ToolResultSchema.parse(result);
  return OfflineEvidenceEntrySchema.parse({
    evidenceRef,
    evidence: {
      schemaVersion: 1,
      evidenceId,
      runId: executionContext.run.runId,
      toolCallId: projection.toolCallId,
      toolName:
        projection.status === 'ERROR'
          ? projection.toolName
          : projection.data.toolName,
      leaseToken: executionContext.run.leaseToken,
      observedAt: snapshot.observedAt,
      sourceUpdatedAt,
      inputFingerprint: offlineSnapshotFingerprint(snapshot),
      outputFingerprint: createHash('sha256')
        .update(JSON.stringify(projection))
        .digest('hex'),
      redactionVersion: 1,
      durationMs,
      projection,
    },
  });
}

describe('offline investigation to decision business flow', () => {
  it.each([
    { historicalEvidence: false, reason: 'SOURCE_INCOMPLETE' },
    { historicalEvidence: true, reason: 'SIMULATION_MISSING' },
  ] as const)(
    'historical evidence=$historicalEvidence returns ADVISORY/$reason',
    async ({ historicalEvidence, reason }) => {
      const bundle = rawReads(historicalEvidence);
      const executionContext = context();
      const read = jest.fn(() => Promise.resolve(bundle));
      const adapterClock = jest
        .fn()
        .mockReturnValueOnce(time(30))
        .mockReturnValueOnce(time(31));
      const investigation = await createTrustedInvestigationAdapter(
        { read },
        adapterClock,
      )(executionContext, selection);
      expect(read).toHaveBeenCalledTimes(1);
      expect(read).toHaveBeenCalledWith(selection);
      expect(adapterClock).toHaveBeenCalledTimes(2);
      expect(investigation.snapshot.observedAt).toBe(time(31));
      expect(investigation.snapshot.source.maxRedispatchAttempts).toBe(
        historicalEvidence ? 3 : null,
      );
      expect(investigation.caseResult.status).toBe(
        historicalEvidence ? 'OK' : 'ERROR',
      );
      expect(investigation.orderResult.status).toBe('OK');
      expect(
        investigation.projection.checks.find(
          (check) => check.code === 'SOURCE_EXHAUSTED',
        )?.result,
      ).toBe(historicalEvidence ? 'PASS' : 'UNKNOWN');
      expect(investigation.projection.receipts).toEqual(
        Object.entries(bundle).map(([source, row]) => ({
          source,
          availability: row.availability,
          observedAt: row.observedAt,
          sourceUpdatedAt: row.sourceUpdatedAt,
          complete: row.complete,
          fresh: true,
        })),
      );
      const input = OfflineDecisionInputSchema.parse({
        snapshot: investigation.snapshot,
        investigation: [
          syntheticEvidence(
            investigation.snapshot,
            investigation.caseResult,
            selection.caseEvidenceRef,
            id(80),
            bundle.manifest.sourceUpdatedAt,
            executionContext,
            1000,
          ),
          syntheticEvidence(
            investigation.snapshot,
            investigation.orderResult,
            selection.orderEvidenceRef,
            id(81),
            bundle.order.sourceUpdatedAt,
            executionContext,
            1000,
          ),
        ],
        simulation: null,
      });
      expect(input.investigation[0].evidence.projection).toEqual(
        investigation.caseResult,
      );
      expect(input.investigation[1].evidence.projection).toEqual(
        investigation.orderResult,
      );
      expect(input.investigation[0].evidence.sourceUpdatedAt).toBe(
        bundle.manifest.sourceUpdatedAt,
      );
      expect(input.investigation[1].evidence.sourceUpdatedAt).toBe(
        bundle.order.sourceUpdatedAt,
      );
      const decisionClock = { now: jest.fn(() => time(32)) };
      const output = decideOfflineDispatch(
        input,
        executionContext,
        decisionClock,
      );
      expect(output).toMatchObject({
        kind: 'ADVISORY',
        reason,
        actionable: false,
        executionAuthority: false,
        persistent: false,
        requiresHumanApproval: true,
        liveInferenceGate: 'BLOCKED_LIVE_INFERENCE',
        preparedAt: time(32),
      });
      expect(output.evidenceRefs).toEqual(
        historicalEvidence
          ? [selection.caseEvidenceRef, selection.orderEvidenceRef]
          : [],
      );
      expect(decisionClock.now).toHaveBeenCalledTimes(1);
      expect(input.simulation).toBeNull();
      expect(output).not.toHaveProperty('option');
      expect(output).not.toHaveProperty('recommendation');
    },
  );
});
