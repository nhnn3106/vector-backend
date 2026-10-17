import {
  runSignedPostgresSmoke,
  runSignedAgentMigrationSession,
} from './docker-engine-adapter';

// Explicit opt-in only. This file is excluded from ordinary Jest discovery.
describe('owned Agent PostgreSQL migration environment', () => {
  it('B5 then C3.2/C3.3 on a separately signed owned session', async () => {
    const smoke = await runSignedPostgresSmoke();
    console.info(
      JSON.stringify({
        stage: 'B5_HAPPY_PATH',
        ok: smoke.ok,
        code: smoke.code,
        primaryFailureStage: smoke.primaryFailureStage ?? null,
        primaryFailureCode: smoke.primaryFailureCode ?? null,
        sqlFailureSubstage: smoke.sqlFailureSubstage ?? null,
        sqlFailureKind: smoke.sqlFailureKind ?? null,
        createDispatchState: smoke.createDispatchState ?? null,
        sqlVerification: smoke.sqlVerification ?? null,
        cleanup: smoke.cleanup ?? null,
      }),
    );
    expect(smoke).toMatchObject({
      ok: true,
      code: 'PASS',
      smokeCase: 'HAPPY_PATH',
      sqlVerification: 'SQL_VERIFIED',
      cleanup: {
        status: 'COMPLETE',
        container: 'ABSENT_VERIFIED',
        network: 'ABSENT_VERIFIED',
      },
    });
    const migration = await runSignedAgentMigrationSession();
    console.info(JSON.stringify({ stage: 'AGENT_C3_PG_EXECUTION', ...migration }));
    expect(migration).toMatchObject({
      ok: true,
      code: 'PASS',
      sqlVerified: true,
      migrationVerified: true,
      cleanup: {
        status: 'COMPLETE',
        container: 'ABSENT_VERIFIED',
        network: 'ABSENT_VERIFIED',
      },
    });
  }, 420000);
});
