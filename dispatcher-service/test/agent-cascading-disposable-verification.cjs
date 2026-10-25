// agent-cascading-rejection spec tests 11/15 (agent part) on real PostgreSQL.
// Run only against a disposable, empty database you own, for example:
//   docker run -d --rm --name agent-cascading-test -p 127.0.0.1:55441:5432 \
//     -e POSTGRES_PASSWORD=test postgres:16-alpine
//   AGENT_CASCADING_TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55441/postgres \
//     node test/agent-cascading-disposable-verification.cjs
require('ts-node/register');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { DataSource } = require('typeorm');
const { parseAgentConfig } = require('../src/agent/agent-config');
const {
  createAgentExecutionContext,
} = require('../src/agent/contracts/agent-context');
const {
  AgentRunRepository,
} = require('../src/agent/persistence/agent-run.repository');
const {
  AgentDecisionRepository,
} = require('../src/agent/persistence/agent-decision.repository');
const { AgentCaseReader } = require('../src/agent/host/agent-case.reader');
const {
  buildCascadingRejectionAdvisory,
} = require('../src/agent/decision/cascading-rejection.advisory');
const {
  AgentFoundationSchema1791763200000: Schema,
} = require('../src/agent/migrations/1791763200000-AgentFoundationSchema');
const {
  AgentFoundationIntegrity1791763200001: Integrity,
} = require('../src/agent/migrations/1791763200001-AgentFoundationIntegrity');
const {
  AgentDecisionStorage1791763200002: DecisionStorage,
} = require('../src/agent/migrations/1791763200002-AgentDecisionStorage');
const {
  CascadingRejectionCase1791763200003: Cascading,
} = require('../src/agent/migrations/1791763200003-CascadingRejectionCase');
const { AgentCase } = require('../src/agent/entities/agent-case.entity');
const { AgentRun } = require('../src/agent/entities/agent-run.entity');
const {
  AgentEvidence,
} = require('../src/agent/entities/agent-evidence.entity');
const {
  AgentBudgetDay,
  AgentBudgetReservation,
  AgentModelAttempt,
} = require('../src/agent/entities/agent-budget.entity');
const {
  AgentWorkerControl,
} = require('../src/agent/entities/agent-worker-control.entity');
const {
  AgentAdmissionReceipt,
} = require('../src/agent/entities/agent-admission-receipt.entity');
const {
  AgentRetentionHold,
} = require('../src/agent/entities/agent-retention-hold.entity');
const {
  AgentAuditLog,
} = require('../src/agent/entities/agent-audit-log.entity');
const {
  AgentDecision,
} = require('../src/agent/entities/agent-decision.entity');

const url = process.env.AGENT_CASCADING_TEST_DATABASE_URL;
if (!url) {
  console.error('AGENT_CASCADING_TEST_DATABASE_URL is required');
  process.exit(2);
}
const owner = randomUUID();
const config = parseAgentConfig({
  AGENT_ENABLED: 'true',
  AGENT_CASCADING_REJECTION_ENABLED: 'true',
});
const exhaustedEvent = (manifestId) => ({
  eventId: randomUUID(),
  eventVersion: 1,
  eventType: 'dispatch.redispatch_exhausted.v1',
  aggregateType: 'Manifest',
  manifestId,
  parentOrderIds: [randomUUID()],
  offerAttempt: 4,
  maxRedispatchAttempts: 3,
  finalCloseReason: 'DRIVER_REJECTED',
  occurredAt: new Date().toISOString(),
  correlationId: randomUUID(),
  causationId: null,
});
const cascadingEvent = () => {
  const outcomes = [randomUUID(), randomUUID()];
  return {
    eventId: randomUUID(),
    eventVersion: 1,
    eventType: 'dispatch.cascading_rejection.v1',
    aggregateType: 'RejectionWarning',
    warningId: randomUUID(),
    manifestId: randomUUID(),
    parentOrderId: randomUUID(),
    shipmentUnitIds: [randomUUID()],
    scopeFingerprint: 'a'.repeat(64),
    streakStartOutcomeId: outcomes[0],
    thresholdOutcomeIds: outcomes,
    rejectionCount: 2,
    distinctDriverCount: 2,
    windowSeconds: 900,
    offerAttempt: 2,
    maxRedispatchAttempts: 3,
    occurredAt: new Date().toISOString(),
    correlationId: randomUUID(),
    causationId: null,
  };
};

async function rejectSql(runner, sql, parameters, code) {
  await runner.startTransaction();
  let actual;
  try {
    await runner.query(sql, parameters);
  } catch (e) {
    actual = e.driverError?.code ?? e.code;
  } finally {
    await runner.rollbackTransaction();
  }
  assert.equal(actual, code, sql);
}
async function migrate(runner, migrations, direction = 'up') {
  await runner.startTransaction();
  try {
    for (const migration of migrations) await migration[direction](runner);
    await runner.commitTransaction();
  } catch (error) {
    await runner.rollbackTransaction();
    throw error;
  }
}

async function main() {
  const source = new DataSource({
    type: 'postgres',
    url,
    entities: [
      AgentCase,
      AgentRun,
      AgentEvidence,
      AgentBudgetDay,
      AgentBudgetReservation,
      AgentModelAttempt,
      AgentWorkerControl,
      AgentAdmissionReceipt,
      AgentRetentionHold,
      AgentAuditLog,
      AgentDecision,
    ],
    migrations: [],
    synchronize: false,
    migrationsRun: false,
    dropSchema: false,
    installExtensions: false,
    logging: false,
  });
  await source.initialize();
  const runner = source.createQueryRunner();
  await runner.connect();
  const passed = [];
  try {
    const [{ n }] = await runner.query(
      "SELECT count(*)::int AS n FROM pg_catalog.pg_tables WHERE schemaname='public'",
    );
    assert.equal(n, 0, 'database must be empty and disposable');
    await migrate(runner, [new Schema(), new Integrity(), new DecisionStorage()]);
    const runs = new AgentRunRepository(source, config);
    const decisions = new AgentDecisionRepository(source);

    // Legacy data written before the migration must stay valid (T15).
    // Written with the pre-migration column list, as the old code did.
    const legacyManifest = randomUUID();
    await runner.query(
      `INSERT INTO public.agent_cases (id,case_kind,source_manifest_id,episode_key,state,next_generation,created_at,updated_at)
       VALUES ($1,'REDISPATCH_EXHAUSTED',$2::uuid,'redispatch-exhausted:' || $2::text,'OPEN',0,statement_timestamp(),statement_timestamp())`,
      [randomUUID(), legacyManifest],
    );
    const synthetic = randomUUID();
    await runner.query(
      `INSERT INTO public.agent_cases (id,case_kind,episode_key,state,next_generation,created_at,updated_at)
       VALUES ($1::uuid,'SYNTHETIC','synthetic:' || $1::text,'OPEN',0,statement_timestamp(),statement_timestamp())`,
      [synthetic],
    );
    await migrate(runner, [new Cascading()]);
    // Down then up with only legacy rows keeps the legacy data intact.
    await migrate(runner, [new Cascading()], 'down');
    await migrate(runner, [new Cascading()]);
    const [{ legacy }] = await runner.query(
      "SELECT count(*)::int AS legacy FROM public.agent_cases WHERE case_kind IN ('REDISPATCH_EXHAUSTED','SYNTHETIC') AND source_warning_id IS NULL",
    );
    assert.equal(legacy, 2);
    // The unchanged exhausted admission still works after the migration.
    const exhaustedManifest = randomUUID();
    await runs.admit(exhaustedEvent(exhaustedManifest));
    passed.push('LEGACY_DATA_PRESERVED');

    const insert = `INSERT INTO public.agent_cases (id,case_kind,source_manifest_id,source_warning_id,episode_key,state,next_generation,created_at,updated_at)
      VALUES ($1,$2,$3,$4,$5,'OPEN',0,statement_timestamp(),statement_timestamp())`;
    const w = randomUUID();
    await rejectSql(runner, insert, [randomUUID(), 'CASCADING_REJECTION', randomUUID(), null, `cascading-rejection:${w}`], '23514');
    await rejectSql(runner, insert, [randomUUID(), 'CASCADING_REJECTION', null, w, `cascading-rejection:${w}`], '23514');
    await rejectSql(runner, insert, [randomUUID(), 'CASCADING_REJECTION', randomUUID(), w, `cascading-rejection:${randomUUID()}`], '23514');
    const m = randomUUID();
    await rejectSql(runner, insert, [randomUUID(), 'REDISPATCH_EXHAUSTED', m, w, `redispatch-exhausted:${m}`], '23514');
    await rejectSql(runner, insert, [randomUUID(), 'UNKNOWN_KIND', m, null, `redispatch-exhausted:${m}`], '23514');
    passed.push('CHECKS_ENFORCED');

    // Redelivery / ACK-then-restart: one case, one run (T11).
    const event = cascadingEvent();
    const first = await runs.admitCascading(event);
    const second = await runs.admitCascading({ ...event, eventId: event.eventId });
    assert.equal(first.replayed, false);
    assert.equal(second.replayed, true);
    assert.equal(second.run.runId, first.run.runId);
    const [counts] = await runner.query(
      `SELECT (SELECT count(*)::int FROM public.agent_cases WHERE source_warning_id=$1) AS cases,
              (SELECT count(*)::int FROM public.agent_runs r JOIN public.agent_cases c ON c.id=r.case_id WHERE c.source_warning_id=$1) AS runs,
              (SELECT count(*)::int FROM public.agent_audit_log a JOIN public.agent_cases c ON c.id=a.case_id
                 WHERE c.source_warning_id=$1 AND a.event_code='CASE_REGISTERED' AND a.details->>'caseKind'='CASCADING_REJECTION') AS registered`,
      [event.warningId],
    );
    assert.deepEqual(counts, { cases: 1, runs: 1, registered: 1 });
    await rejectSql(runner, insert, [randomUUID(), 'CASCADING_REJECTION', randomUUID(), event.warningId, `cascading-rejection:${event.warningId}`], '23505');
    passed.push('ADMISSION_IDEMPOTENT');

    // The legacy exhausted run is first in the queue; fail it to reach ours.
    const legacyClaim = await runs.claimNext(owner);
    assert.equal(legacyClaim.caseKind, 'REDISPATCH_EXHAUSTED');
    assert.equal(legacyClaim.sourceWarningId, null);
    await runs.failClaim(legacyClaim.run.runId, owner, legacyClaim.run.leaseToken);

    const claimed = await runs.claimNext(owner);
    assert.equal(claimed.caseKind, 'CASCADING_REJECTION');
    assert.equal(claimed.sourceWarningId, event.warningId);
    assert.equal(claimed.run.policyVersion, 'cascading-rejection-mvp.v1');
    const now = new Date().toISOString();
    const advisory = buildCascadingRejectionAdvisory({
      warning: {
        id: event.warningId,
        parentOrderId: event.parentOrderId,
        shipmentUnitIds: event.shipmentUnitIds,
      },
      rejections: event.thresholdOutcomeIds.map((id, i) => ({
        id,
        driverId: randomUUID(),
        reasonCode: i ? 'INSUFFICIENT_ESCROW' : 'UNSPECIFIED',
      })),
      timeoutCount: 0,
      evidenceSnapshotAt: now,
      order: null,
      lifecycle: { lifecycle: 'ACTIVE', observedAt: now },
    });
    const caseRef = 'case_cascadingtest';
    const decision = {
      schemaVersion: 1,
      caseRef,
      kind: 'ADVISORY',
      actionable: false,
      reasoningMode: 'DETERMINISTIC',
      executionAuthority: false,
      persistent: false,
      requiresHumanApproval: true,
      liveInferenceGate: 'BLOCKED_LIVE_INFERENCE',
      preparedAt: now,
      evidenceRefs: [],
      missingFields: [],
      unknownMandatoryConstraints: [],
      reason: 'CASCADING_REJECTION_REVIEW',
      cascadingRejection: advisory,
    };
    const context = () =>
      createAgentExecutionContext(
        {
          run: claimed.run,
          references: {
            caseRef,
            orderRefs: [],
            candidateRefs: [],
            optionRefs: [],
            feasibleOptionRefs: [],
            evidenceRefs: [],
          },
        },
        new Date().toISOString(),
      );
    // Another worker taking the singleton fence must block completion (T15).
    await runner.query(
      "UPDATE public.agent_worker_control SET fence_version=fence_version+1 WHERE slot_id='model-worker-v1'",
    );
    await assert.rejects(
      decisions.completeWithDecision(context(), decision, []),
      /DECISION_WORKER_FENCE_LOST/,
    );
    passed.push('FENCING_ENFORCED');
    // Restore the fence this worker holds, then complete normally.
    const [{ fence }] = await runner.query(
      "SELECT fence_version::text AS fence FROM public.agent_worker_control WHERE slot_id='model-worker-v1'",
    );
    // Test-only rebinding: the fence cannot move backwards, so the run follows it.
    await runner.query(
      'UPDATE public.agent_runs SET worker_fence_version=$2 WHERE id=$1',
      [claimed.run.runId, fence],
    );
    {
      const stored = await decisions.completeWithDecision(context(), decision, []);
      assert.equal(stored.decision.snapshot.reason, 'CASCADING_REJECTION_REVIEW');
      const [run] = await runner.query(
        'SELECT status,outcome FROM public.agent_runs WHERE id=$1',
        [claimed.run.runId],
      );
      assert.deepEqual(run, { status: 'SUCCEEDED', outcome: 'ADVISORY' });
      const reader = new AgentCaseReader(source, runs, decisions);
      const view = await reader.byEpisode(`cascading-rejection:${event.warningId}`);
      assert.equal(view.caseKind, 'CASCADING_REJECTION');
      assert.equal(view.decision.snapshot.cascadingRejection.warningId, event.warningId);
      assert.equal(await reader.byManifest(event.manifestId), null);
      const legacyView = await reader.byManifest(exhaustedManifest);
      assert.ok(legacyView && !('caseKind' in legacyView));
      passed.push('ADVISORY_STORED_AND_READ');
    }

    // down refuses while a cascading case exists.
    await assert.rejects(
      migrate(runner, [new Cascading()], 'down'),
      /AGENT_CASCADING_DOWN_NONEMPTY/,
    );
    passed.push('DOWN_GUARDED');
    console.log(JSON.stringify({ result: 'PASS', passed }, null, 2));
  } finally {
    await runner.release();
    await source.destroy();
  }
}
main().catch((error) => {
  console.error('FAIL', error);
  process.exit(1);
});
