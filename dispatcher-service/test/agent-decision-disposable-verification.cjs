// Operator-approved on 2026-10-13. Creates only the fixed disposable test target.
require('ts-node/register');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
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
const {
  AgentFoundationSchema1791763200000: Schema,
} = require('../src/agent/migrations/1791763200000-AgentFoundationSchema');
const {
  AgentFoundationIntegrity1791763200001: Integrity,
} = require('../src/agent/migrations/1791763200001-AgentFoundationIntegrity');
const {
  AgentDecisionStorage1791763200002: DecisionStorage,
} = require('../src/agent/migrations/1791763200002-AgentDecisionStorage');
const { AgentCase } = require('../src/agent/entities/agent-case.entity');
const { AgentRun } = require('../src/agent/entities/agent-run.entity');
const {
  agentRunFromSnapshot,
  agentRunToSnapshot,
} = require('../src/agent/persistence/agent-persistence-mappers');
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
const target = {
  container: 'dispatcher-agent-decision-test-20261013',
  network: 'dispatcher-agent-decision-test-net-20261013',
  port: 55438,
  database: 'agent_decision_test',
  username: 'agent_decision_test_owner',
  image:
    'postgres@sha256:b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24',
};
const session = randomUUID(),
  password = randomBytes(32).toString('hex');
const report = {
  session,
  mode: 'DDL and repository verification; synthetic storage fixtures, not runtime E2E',
  stages: [],
  cleanup: {},
};
let stage = 'preflight',
  containerId,
  networkId,
  source,
  runner;
const docker = (...args) =>
  execFileSync('docker', args, {
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();
const inspect = (type, id) => JSON.parse(docker(type, 'inspect', id))[0];
function owned(value) {
  const labels = value.Config?.Labels ?? value.Labels;
  assert.equal(labels?.['codex.owner'], 'dispatcher-agent-mvp');
  assert.equal(labels?.['codex.scope'], 'decision-disposable-20261013');
  assert.equal(
    value.Config?.Labels?.['codex.session'] ?? value.Labels?.['codex.session'],
    session,
  );
}
function validateDocker() {
  const c = inspect('container', containerId),
    n = inspect('network', networkId);
  owned(c);
  owned(n);
  assert.equal(c.Name, '/' + target.container);
  assert.equal(n.Name, target.network);
  assert.equal(c.Config.Image, target.image);
  assert.equal(c.Image, report.imageMetadata.id);
  assert.deepEqual(Object.keys(c.NetworkSettings.Networks), [target.network]);
  assert.equal(c.NetworkSettings.Networks[target.network].NetworkID, networkId);
  assert.deepEqual(c.NetworkSettings.Ports['5432/tcp'], [
    { HostIp: '127.0.0.1', HostPort: String(target.port) },
  ]);
  assert.ok(c.Mounts.every((m) => m.Type === 'tmpfs'));
}
async function rejectSql(sql, parameters, code) {
  await runner.query('SAVEPOINT decision_probe');
  let actual;
  try {
    await runner.query(sql, parameters);
  } catch (e) {
    actual = e.driverError?.code ?? e.code;
  } finally {
    await runner.query('ROLLBACK TO SAVEPOINT decision_probe');
    await runner.query('RELEASE SAVEPOINT decision_probe');
  }
  assert.equal(actual, code);
}
async function main() {
  try {
    assert.ok(
      !docker('ps', '-a', '--format', '{{.Names}}')
        .split('\n')
        .includes(target.container),
    );
    assert.ok(
      !docker('network', 'ls', '--format', '{{.Name}}')
        .split('\n')
        .includes(target.network),
    );
    await new Promise((resolve, reject) => {
      const socket = require('node:net').createServer();
      socket.once('error', reject);
      socket.listen(target.port, '127.0.0.1', () => socket.close(resolve));
    });
    stage = 'image-preflight';
    const image = inspect('image', target.image);
    assert.ok(image.RepoDigests.includes(target.image));
    assert.equal(image.Architecture, 'amd64');
    assert.equal(image.Os, 'linux');
    const engine = JSON.parse(docker('info', '--format', '{{json .}}'));
    assert.ok(['x86_64', 'amd64'].includes(engine.Architecture));
    assert.equal(engine.OSType, 'linux');
    report.image = image.RepoDigests;
    report.imageMetadata = {
      id: image.Id,
      architecture: image.Architecture,
      os: image.Os,
      engineArchitecture: engine.Architecture,
    };
    const labels = [
      '--label',
      'codex.owner=dispatcher-agent-mvp',
      '--label',
      'codex.scope=decision-disposable-20261013',
      '--label',
      `codex.session=${session}`,
    ];
    stage = 'create-network';
    networkId = docker('network', 'create', ...labels, target.network);
    stage = 'create-container';
    containerId = execFileSync(
      'docker',
      [
        'run',
        '-d',
        '--name',
        target.container,
        ...labels,
        '--network',
        target.network,
        '-p',
        `127.0.0.1:${target.port}:5432`,
        '--tmpfs',
        '/var/lib/postgresql/data:rw',
        '-e',
        'POSTGRES_PASSWORD',
        '-e',
        `POSTGRES_DB=${target.database}`,
        '-e',
        `POSTGRES_USER=${target.username}`,
        target.image,
      ],
      {
        encoding: 'utf8',
        env: { ...process.env, POSTGRES_PASSWORD: password },
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    ).trim();
    stage = 'docker-identity';
    validateDocker();
    stage = 'postgres-ready';
    let ready = false;
    for (let attempt = 0; attempt < 60; attempt++) {
      try {
        docker(
          'exec',
          containerId,
          'pg_isready',
          '-h',
          '127.0.0.1',
          '-U',
          target.username,
          '-d',
          target.database,
        );
        ready = true;
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
    if (!ready) throw new Error('AGENT_POSTGRES_NOT_READY');
    stage = 'database-connect';
    source = new DataSource({
      type: 'postgres',
      host: '127.0.0.1',
      port: target.port,
      database: target.database,
      username: target.username,
      password,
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
      ssl: false,
    });
    await source.initialize();
    runner = source.createQueryRunner();
    await runner.connect();
    stage = 'database-identity';
    const [identity] = await runner.query(
      `SELECT current_database() AS db,current_user AS usr,session_user AS session_usr,current_setting('server_version_num')::int AS version,pg_catalog.pg_get_userbyid(datdba) AS owner FROM pg_catalog.pg_database WHERE datname=current_database()`,
    );
    assert.equal(identity.db, target.database);
    assert.equal(identity.usr, target.username);
    assert.equal(identity.session_usr, target.username);
    assert.equal(identity.owner, target.username);
    assert.equal(identity.version, 170011);
    report.identity = identity;
    assert.equal(
      (
        await runner.query(
          "SELECT count(*)::int AS n FROM pg_catalog.pg_tables WHERE schemaname='public'",
        )
      )[0].n,
      0,
    );
    report.stages.push('IDENTITY_PASS');
    stage = 'ddl-rollback';
    await runner.startTransaction();
    await new Schema().up(runner);
    await new Integrity().up(runner);
    await new DecisionStorage().up(runner);
    await runner.rollbackTransaction();
    assert.equal(
      (
        await runner.query(
          "SELECT count(*)::int AS n FROM pg_catalog.pg_tables WHERE schemaname='public'",
        )
      )[0].n,
      0,
    );
    report.stages.push('DDL_ROLLBACK_PASS');
    stage = 'migration-up';
    validateDocker();
    await runner.startTransaction();
    await new Schema().up(runner);
    await new Integrity().up(runner);
    await new DecisionStorage().up(runner);
    await runner.commitTransaction();
    stage = 'decision-catalog';
    const [catalog] =
      await runner.query(`SELECT (SELECT count(*)::int FROM pg_catalog.pg_constraint WHERE conrelid='public.agent_decisions'::regclass AND contype='c') AS checks,
    (SELECT count(*)::int FROM pg_catalog.pg_constraint WHERE conrelid='public.agent_decisions'::regclass AND contype='f') AS fks,
    (SELECT count(*)::int FROM pg_catalog.pg_indexes WHERE schemaname='public' AND tablename='agent_decisions') AS indexes,
    (SELECT count(*)::int FROM pg_catalog.pg_trigger WHERE tgrelid='public.agent_decisions'::regclass AND NOT tgisinternal AND tgenabled='O') AS triggers`);
    assert.deepEqual(catalog, { checks: 6, fks: 2, indexes: 2, triggers: 2 });
    report.catalog = catalog;
    report.stages.push('CATALOG_PASS');
    stage = 'repository-and-integrity';
    await runner.startTransaction();
    const scoped = {
      options: source.options,
      getRepository: (entity) => runner.manager.getRepository(entity),
      transaction: (operation) => runner.manager.transaction(operation),
    };
    const runs = new AgentRunRepository(
        scoped,
        parseAgentConfig({ AGENT_ENABLED: 'true' }),
      ),
      decisions = new AgentDecisionRepository(scoped);
    const fixtureEvent = () => ({
      eventId: randomUUID(),
      eventVersion: 1,
      eventType: 'dispatch.redispatch_exhausted.v1',
      aggregateType: 'Manifest',
      manifestId: randomUUID(),
      parentOrderIds: [randomUUID()],
      offerAttempt: 4,
      maxRedispatchAttempts: 3,
      finalCloseReason: 'DRIVER_REJECTED',
      occurredAt: new Date().toISOString(),
      correlationId: randomUUID(),
      causationId: null,
    });
    const event = fixtureEvent(),
      owner = randomUUID();
    stage = 'repository-admission';
    const admitted = await runs.admit(event);
    stage = 'repository-admission-replay';
    const duplicate = await runs.admit(event);
    assert.equal(duplicate.replayed, true);
    assert.equal(duplicate.run.runId, admitted.run.runId);
    stage = 'repository-claim';
    const historicalStart = new Date(Date.now() - 240000);
    await runner.query(
      "INSERT INTO public.agent_worker_control (slot_id,fence_version,created_at,updated_at,attempts_per_minute) VALUES ('model-worker-v1',0,$1,$1,10)",
      [historicalStart],
    );
    const claimed = await runs.claimNext(owner);
    assert.ok(claimed);
    assert.equal(await runs.claimNext(randomUUID()), null);
    const context = createAgentExecutionContext(
      {
        run: claimed.run,
        references: {
          caseRef: 'case_storageprobe',
          orderRefs: [],
          candidateRefs: [],
          optionRefs: [],
          feasibleOptionRefs: [],
          evidenceRefs: [],
        },
      },
      new Date().toISOString(),
    );
    const snapshot = {
      schemaVersion: 1,
      caseRef: 'case_storageprobe',
      reasoningMode: 'DETERMINISTIC',
      executionAuthority: false,
      persistent: false,
      requiresHumanApproval: true,
      liveInferenceGate: 'BLOCKED_LIVE_INFERENCE',
      preparedAt: new Date().toISOString(),
      evidenceRefs: [],
      missingFields: [],
      unknownMandatoryConstraints: [],
      kind: 'ADVISORY',
      actionable: false,
      reason: 'EVIDENCE_MISSING',
    };
    stage = 'repository-atomic-failure';
    const faulted = new AgentDecisionRepository({
      ...scoped,
      transaction: (operation) =>
        runner.manager.transaction((manager) =>
          operation(
            new Proxy(manager, {
              get(target, property) {
                if (property === 'getRepository')
                  return (entity) => {
                    const repository = target.getRepository(entity);
                    if (entity !== AgentAuditLog) return repository;
                    return new Proxy(repository, {
                      get(repo, key) {
                        if (key === 'save')
                          return async () => {
                            throw new Error('SYNTHETIC_AUDIT_FAILURE');
                          };
                        const value = Reflect.get(repo, key);
                        return typeof value === 'function'
                          ? value.bind(repo)
                          : value;
                      },
                    });
                  };
                const value = Reflect.get(target, property);
                return typeof value === 'function' ? value.bind(target) : value;
              },
            }),
          ),
        ),
    });
    await assert.rejects(faulted.completeWithDecision(context, snapshot), {
      message: 'SYNTHETIC_AUDIT_FAILURE',
    });
    assert.equal(
      (
        await runner.query(
          'SELECT count(*)::int AS n FROM public.agent_decisions',
        )
      )[0].n,
      0,
    );
    assert.equal(
      (
        await runner.query('SELECT status FROM public.agent_runs WHERE id=$1', [
          claimed.run.runId,
        ])
      )[0].status,
      'RUNNING',
    );
    assert.equal(
      (
        await runner.query(
          "SELECT active_run_id FROM public.agent_worker_control WHERE slot_id='model-worker-v1'",
        )
      )[0].active_run_id,
      claimed.run.runId,
    );
    stage = 'repository-stale-fence';
    await runner.query('SAVEPOINT stale_fence');
    await runner.query(
      "UPDATE public.agent_worker_control SET fence_version=fence_version+1 WHERE slot_id='model-worker-v1'",
    );
    await assert.rejects(decisions.completeWithDecision(context, snapshot), {
      message: 'DECISION_WORKER_FENCE_LOST',
    });
    await runner.query('ROLLBACK TO SAVEPOINT stale_fence');
    await runner.query('RELEASE SAVEPOINT stale_fence');
    report.stages.push('ATOMIC_FAILURE_ROLLBACK_STALE_FENCE_PASS');
    stage = 'repository-completion';
    const stored = await decisions.completeWithDecision(context, snapshot);
    assert.equal(stored.replayed, false);
    assert.equal(stored.decision.durable, true);
    assert.equal(stored.decision.snapshot.persistent, false);
    stage = 'repository-completion-replay';
    const replay = await decisions.completeWithDecision(context, snapshot);
    assert.equal(replay.replayed, true);
    stage = 'repository-completion-conflict';
    let conflict;
    try {
      await decisions.completeWithDecision(context, {
        ...snapshot,
        reason: 'SOURCE_INCOMPLETE',
      });
    } catch (e) {
      conflict = e.message;
    }
    assert.equal(conflict, 'DECISION_REPLAY_CONFLICT');
    stage = 'repository-read';
    assert.deepEqual(
      (await decisions.readByRun(claimed.run.caseId, claimed.run.runId))
        .snapshot,
      snapshot,
    );
    stage = 'integrity-probes';
    await rejectSql(
      'UPDATE public.agent_decisions SET snapshot_text=snapshot_text',
      [],
      '23514',
    );
    await rejectSql('DELETE FROM public.agent_decisions', [], '23514');
    await rejectSql('TRUNCATE public.agent_decisions', [], '23514');
    const copy = `INSERT INTO public.agent_decisions (id,schema_version,case_id,run_id,case_ref,kind,snapshot_text,payload_fingerprint,created_at,history_expires_at) SELECT $1,schema_version,$2,$3,case_ref,kind,snapshot_text,payload_fingerprint,created_at,history_expires_at FROM public.agent_decisions LIMIT 1`;
    await rejectSql(
      copy,
      [randomUUID(), claimed.run.caseId, claimed.run.runId],
      '23505',
    );
    const another = await runs.admit(fixtureEvent());
    await rejectSql(
      copy,
      [randomUUID(), claimed.run.caseId, another.run.runId],
      '23503',
    );
    stage = 'durable-expired-worker-recovery';
    const expiredId = randomUUID(),
      expiredOwner = randomUUID();
    const expiredRun = agentRunFromSnapshot(
      {
        ...claimed.run,
        runId: expiredId,
        caseId: claimed.run.caseId,
        generation: 1,
        leaseOwner: expiredOwner,
        createdAt: historicalStart.toISOString(),
        executionStartedAt: historicalStart.toISOString(),
        heartbeatAt: historicalStart.toISOString(),
        runDeadlineAt: new Date(
          historicalStart.getTime() + 90000,
        ).toISOString(),
        leaseExpiresAt: new Date(
          historicalStart.getTime() + 120000,
        ).toISOString(),
      },
      {
        configSnapshot: parseAgentConfig({ AGENT_ENABLED: 'true' }),
        workerFenceVersion: '2',
        updatedAt: historicalStart.toISOString(),
      },
    );
    stage = 'recovery-fixture-insert';
    await runner.manager.getRepository(AgentRun).insert(expiredRun);
    stage = 'recovery-fixture-slot';
    await runner.query(
      "UPDATE public.agent_worker_control SET fence_version=2,active_run_id=$1,lease_owner=$2,heartbeat_at=$3,lease_expires_at=$4 WHERE slot_id='model-worker-v1'",
      [
        expiredId,
        expiredOwner,
        historicalStart,
        new Date(historicalStart.getTime() + 120000),
      ],
    );
    const recoveredOwner = randomUUID();
    stage = 'recovery-claim';
    const recovered = await runs.claimNext(recoveredOwner);
    assert.equal(recovered.run.runId, another.run.runId);
    const expired = await runner.manager
      .getRepository(AgentRun)
      .createQueryBuilder('r')
      .addSelect('r.configSnapshot')
      .where('r.id=:id', { id: expiredId })
      .getOneOrFail();
    assert.equal(agentRunToSnapshot(expired).status, 'TIMED_OUT');
    assert.equal(
      expired.runDeadlineAt.toISOString(),
      expiredRun.runDeadlineAt.toISOString(),
    );
    assert.equal(
      expired.executionStartedAt.toISOString(),
      expiredRun.executionStartedAt.toISOString(),
    );
    await runs.failClaim(
      recovered.run.runId,
      recoveredOwner,
      recovered.run.leaseToken,
    );
    assert.equal(
      (
        await runner.query(
          "SELECT active_run_id FROM public.agent_worker_control WHERE slot_id='model-worker-v1'",
        )
      )[0].active_run_id,
      null,
    );
    report.stages.push('DURABLE_EXPIRED_WORKER_RECOVERY_PASS');
    stage = 'integrity-check-and-guarded-down';
    await rejectSql(
      `INSERT INTO public.agent_decisions (id,schema_version,case_id,run_id,case_ref,kind,snapshot_text,payload_fingerprint,created_at,history_expires_at) SELECT $1,schema_version,case_id,$2,case_ref,kind,replace(snapshot_text,'"persistent":false','"persistent":true'),payload_fingerprint,created_at,history_expires_at FROM public.agent_decisions LIMIT 1`,
      [randomUUID(), randomUUID()],
      '23514',
    );
    let guarded;
    try {
      await new DecisionStorage().down(runner);
    } catch (e) {
      guarded = e.message;
    }
    assert.equal(guarded, 'AGENT_DECISION_DOWN_NONEMPTY');
    await runner.rollbackTransaction();
    report.stages.push(
      'REPOSITORY_REPLAY_FENCE_FK_UNIQUE_CHECK_IMMUTABILITY_PASS',
    );
    stage = 'guarded-down';
    validateDocker();
    await runner.startTransaction();
    await new DecisionStorage().down(runner);
    await new Integrity().down(runner);
    await new Schema().down(runner);
    await runner.commitTransaction();
    assert.equal(
      (
        await runner.query(
          "SELECT count(*)::int AS n FROM pg_catalog.pg_tables WHERE schemaname='public'",
        )
      )[0].n,
      0,
    );
    assert.equal(
      (
        await runner.query(
          "SELECT count(*)::int AS n FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN ('agent_decision_immutable_v1','agent_foundation_update_guard_v1')",
        )
      )[0].n,
      0,
    );
    report.stages.push('GUARDED_DOWN_ABSENCE_PASS');
    report.status = 'PASS';
  } catch (e) {
    report.status = 'FAIL';
    report.failure = {
      stage,
      code: e.driverError?.code ?? e.code ?? e.name,
      reason:
        e.message?.startsWith('AGENT_') || e.message?.startsWith('DECISION_')
          ? e.message
          : 'Operation failed; credentials omitted',
    };
    if (
      e.driverError?.constraint &&
      /^(pk_|uq_|fk_|ck_)/i.test(e.driverError.constraint)
    )
      report.failure.constraint = e.driverError.constraint;
    if (Array.isArray(e.issues))
      report.failure.validation = e.issues.map((issue) => ({
        path: issue.path,
        code: issue.code,
      }));
    if (e.actual instanceof Error) {
      report.failure.actualCode =
        e.actual.driverError?.code ?? e.actual.code ?? e.actual.name;
      if (/^(AGENT_|DECISION_|PERSISTENCE_)/.test(e.actual.message))
        report.failure.actualReason = e.actual.message;
      if (Array.isArray(e.actual.issues))
        report.failure.validation = e.actual.issues.map((issue) => ({
          path: issue.path,
          code: issue.code,
        }));
    }
  } finally {
    if (runner?.isTransactionActive) await runner.rollbackTransaction();
    if (runner) await runner.release();
    if (source?.isInitialized) await source.destroy();
    try {
      if (containerId) {
        owned(inspect('container', containerId));
        docker('rm', '-f', containerId);
      }
      if (networkId) {
        owned(inspect('network', networkId));
        docker('network', 'rm', networkId);
      }
      report.cleanup.containerAbsent = !docker(
        'ps',
        '-a',
        '--format',
        '{{.Names}}',
      )
        .split('\n')
        .includes(target.container);
      report.cleanup.networkAbsent = !docker(
        'network',
        'ls',
        '--format',
        '{{.Name}}',
      )
        .split('\n')
        .includes(target.network);
    } catch {
      report.cleanup.error = 'Ownership-safe cleanup failed';
      report.status = 'FAIL';
    }
    fs.mkdirSync('../../acceptance-evidence', { recursive: true });
    fs.writeFileSync(
      '../../acceptance-evidence/agent-decision-postgres-20261013.json',
      JSON.stringify(report, null, 2),
    );
    console.log(JSON.stringify(report, null, 2));
    if (report.status !== 'PASS') process.exitCode = 1;
  }
}
main().catch(() => {
  console.error('Verification finalization failed; credentials omitted');
  process.exitCode = 1;
});
