import { MigrationInterface, QueryRunner } from 'typeorm';

export class EscrowAcceptanceOperations1760000000002 implements MigrationInterface {
  name = 'EscrowAcceptanceOperations1760000000002';
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`CREATE TABLE IF NOT EXISTS "escrow_acceptance_operations" (
      "id" uuid PRIMARY KEY, "manifest_id" uuid NOT NULL, "offer_id" uuid NOT NULL,
      "kind" varchar NOT NULL, "driver_id" uuid NOT NULL, "state" varchar NOT NULL,
      "holds" jsonb NOT NULL, "receipt" jsonb, "lease_until" timestamptz NOT NULL,
      "last_error" text, "created_at" timestamptz NOT NULL DEFAULT now(),
      "updated_at" timestamptz NOT NULL DEFAULT now())`);
    await runner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_escrow_active_manifest" ON "escrow_acceptance_operations" ("manifest_id") WHERE "state" IN ('HOLDING', 'COMPENSATING')`,
    );
    await runner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_escrow_completed_offer" ON "escrow_acceptance_operations" ("kind", "offer_id") WHERE "state" = 'COMPLETED'`,
    );
    await runner.query(
      `CREATE INDEX IF NOT EXISTS "idx_escrow_recovery" ON "escrow_acceptance_operations" ("state", "lease_until")`,
    );
  }
  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP TABLE "escrow_acceptance_operations"');
  }
}
