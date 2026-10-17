import { DispatchReasoningInputSchema } from '../contracts/dispatch-reasoning.schemas';
import { VERIFIED_VRP_CONSTRAINTS } from '../contracts/vrp-proposal.schemas';

/** Deliberately synthetic metrics/checks, never production feasibility evidence. */
export function syntheticReasoningInput(now: string) {
  const examples = [
    { ref: 'FAST', distance: 15, minutes: 25 },
    { ref: 'BALANCED', distance: 12, minutes: 30 },
    { ref: 'SHORT', distance: 8, minutes: 35 },
  ];
  return DispatchReasoningInputSchema.parse({
    schemaVersion: 1,
    caseRef: 'case_SMOKERETRYEXHAUSTED',
    incidentSummary:
      'RETRY_EXHAUSTED: no accepted offer after bounded dispatch retries',
    snapshotAt: now,
    expiresAt: new Date(Date.parse(now) + 120000).toISOString(),
    evidenceRefs: ['evidence_SMOKECONSTRAINTS'],
    options: examples.map((e) => ({
      optionRef: `option_SMOKE${e.ref}`,
      candidateRef: `candidate_SMOKE${e.ref}`,
      kind: 'NEW_MANIFEST',
      feasible: true,
      quality: 'VERIFIED',
      metrics: {
        totalDistanceKm: e.distance,
        estimatedMinutes: e.minutes,
        additionalDistanceKm: null,
        additionalMinutes: null,
        maxOldDeliveryDelayMin: null,
        weightKg: null,
        volumeCbm: null,
      },
      checks: VERIFIED_VRP_CONSTRAINTS.map((code) => ({
        code,
        mandatory: true,
        result: 'PASS',
        evidenceRefs: ['evidence_SMOKECONSTRAINTS'],
      })),
    })),
  });
}
