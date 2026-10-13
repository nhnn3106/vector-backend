import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { transpileModule, ModuleKind, ScriptTarget } from 'typescript';
import {
  isApprovedAgentMigrationRequest,
  isOwnedAgentDataSourceTarget,
  runSignedAgentMigrationSession,
} from './docker-engine-adapter';
import { executeApprovedAgentMigrations } from './agent-migration-executor';

function signedChallenge() {
  const pair = generateKeyPairSync('ed25519');
  const der = pair.publicKey.export({ format: 'der', type: 'spki' });
  const fingerprint = createHash('sha256').update(der).digest('hex');
  const filename = join(__dirname, 'docker-engine-adapter.ts');
  const source = readFileSync(filename, 'utf8')
    .replace(
      /const APPROVED_SMOKE_PUBLIC_KEY_DER_HEX: string =\s*'[^']*';/,
      `const APPROVED_SMOKE_PUBLIC_KEY_DER_HEX: string = '${der.toString('hex')}';`,
    )
    .replace(
      /const APPROVED_SMOKE_PUBLIC_KEY_SHA256: string =\s*'[^']*';/,
      `const APPROVED_SMOKE_PUBLIC_KEY_SHA256: string = '${fingerprint}';`,
    )
    .concat('\nexports.PgChallengeForTest = PgExecutionChallenge;');
  const exports: object = {};
  let now = 1800000000000;
  runInNewContext(
    transpileModule(source, {
      compilerOptions: {
        module: ModuleKind.CommonJS,
        target: ScriptTarget.ES2022,
      },
    }).outputText,
    {
      exports,
      __dirname,
      require: createRequire(filename),
      process,
      Buffer,
      Date: { now: () => now },
      setTimeout,
      clearTimeout,
      TextDecoder,
    },
    { timeout: 1000 },
  );
  const module = exports as {
    PgChallengeForTest: new (targetFingerprint: string) => {
      payload: Record<string, unknown>;
      consume(envelope: unknown): boolean;
    };
  };
  const signPayload = (payload: unknown) => {
    const bytes = Buffer.from(JSON.stringify(payload));
    return {
      payloadBase64: bytes.toString('base64'),
      signatureHex: sign(null, bytes, pair.privateKey).toString('hex'),
    };
  };
  return { module, signPayload, advance: (ms: number) => (now += ms) };
}

describe('Agent migration admission offline', () => {
  it('refuses migration setup until a verified B5 HAPPY_PATH has completed', async () => {
    expect(await runSignedAgentMigrationSession()).toMatchObject({
      ok: false,
      code: 'B5_SETUP_REQUIRED',
      sqlVerified: false,
      migrationVerified: false,
    });
  });

  it('rejects caller-created DataSource targets and migration requests', () => {
    expect(isOwnedAgentDataSourceTarget({}, {})).toBe(false);
    expect(isApprovedAgentMigrationRequest({ approved: true })).toBe(false);
    expect(isApprovedAgentMigrationRequest(null)).toBe(false);
  });

  it('does not initialize a DataSource for an unapproved migration request', async () => {
    await expect(
      executeApprovedAgentMigrations({ approved: true }),
    ).rejects.toThrow('AGENT_MIGRATION_NOT_AUTHORIZED');
  });

  it('requires a distinct signed PG operation bound to target and source inventory', () => {
    const fixture = signedChallenge();
    const target = 'a'.repeat(64);
    const valid = new fixture.module.PgChallengeForTest(target);
    expect(valid.payload).toMatchObject({
      purpose: 'AGENT_C3_PG_EXECUTION',
      operation: 'FOUNDATION_UP_VERIFY_DOWN',
      targetFingerprint: target,
      scope: 'ONE_VERIFIED_SESSION_ONE_OPERATION',
    });
    expect(valid.payload.sources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'src/agent/migrations/1791763200000-AgentFoundationSchema.ts',
        }),
        expect.objectContaining({
          path: 'src/agent/migrations/1791763200001-AgentFoundationIntegrity.ts',
        }),
        expect.objectContaining({
          path: 'test/agent-postgres/agent-migration-executor.ts',
        }),
      ]),
    );
    expect(valid.consume(fixture.signPayload(valid.payload))).toBe(true);
    expect(valid.consume(fixture.signPayload(valid.payload))).toBe(false);

    const wrongTarget = new fixture.module.PgChallengeForTest(target);
    expect(
      wrongTarget.consume(
        fixture.signPayload({
          ...wrongTarget.payload,
          targetFingerprint: 'b'.repeat(64),
        }),
      ),
    ).toBe(false);
    const stale = new fixture.module.PgChallengeForTest(target);
    fixture.advance(60000);
    expect(stale.consume(fixture.signPayload(stale.payload))).toBe(false);
  });
});
