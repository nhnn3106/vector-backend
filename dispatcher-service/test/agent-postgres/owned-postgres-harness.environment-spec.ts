import { runOwnedPostgresSmoke } from './owned-postgres-harness';

// Separate exact-file config only. Two invocations, each with a fresh externally
// signed challenge and exactly one target; failure runs after verified happy cleanup.
function failureSummary(
  result: Awaited<ReturnType<typeof runOwnedPostgresSmoke>>,
) {
  if (result.ok) return;
  console.info(
    JSON.stringify({
      primaryFailureStage: result.primaryFailureStage ?? 'UNKNOWN',
      primaryFailureCode: result.primaryFailureCode ?? 'UNKNOWN',
      sqlFailureSubstage: result.sqlFailureSubstage ?? 'UNKNOWN',
      sqlFailureKind: result.sqlFailureKind ?? 'UNKNOWN',
      createDispatchState: result.createDispatchState ?? 'UNKNOWN',
      cleanup: {
        status: result.cleanup?.status ?? 'UNKNOWN',
        code: result.cleanup?.code ?? 'UNKNOWN',
        container: result.cleanup?.container ?? 'UNKNOWN',
        network: result.cleanup?.network ?? 'UNKNOWN',
      },
    }),
  );
}
describe('owned PostgreSQL environment smoke', () => {
  it('B5_HAPPY_PATH', async () => {
    const happy = await runOwnedPostgresSmoke();
    failureSummary(happy);
    expect(happy).toMatchObject({
      ok: true,
      code: 'PASS',
      smokeCase: 'HAPPY_PATH',
      sqlVerification: 'SQL_VERIFIED',
      connectionAuthorized: false,
      migrationAuthorized: false,
      cleanup: {
        status: 'COMPLETE',
        container: 'ABSENT_VERIFIED',
        network: 'ABSENT_VERIFIED',
      },
    });
    console.info(JSON.stringify({ happy }));
  }, 420000);

  it('B5_SQL_ADMISSION_FAILURE', async () => {
    const failedProbe = await runOwnedPostgresSmoke();
    failureSummary(failedProbe);
    expect(failedProbe).toMatchObject({
      ok: true,
      code: 'PASS',
      smokeCase: 'SQL_ADMISSION_FAILURE',
      sqlVerification: 'SQL_ADMISSION_REJECTED',
      cleanup: {
        status: 'COMPLETE',
        container: 'ABSENT_VERIFIED',
        network: 'ABSENT_VERIFIED',
      },
    });
    console.info(JSON.stringify({ failedProbe }));
  }, 420000);
});
