import { MigrationInterface, QueryRunner } from 'typeorm';

export class StopStatusEventOutbox1760000000000 implements MigrationInterface {
  name = 'StopStatusEventOutbox1760000000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS stop_status_event_outbox (
        id uuid PRIMARY KEY,
        aggregate_type varchar(40) NOT NULL,
        aggregate_id uuid NOT NULL,
        event_type varchar(80) NOT NULL,
        payload jsonb NOT NULL,
        operation_key uuid UNIQUE,
        request_fingerprint varchar(64),
        status varchar(20) NOT NULL DEFAULT 'PENDING',
        attempt_count integer NOT NULL DEFAULT 0,
        next_attempt_at timestamptz NOT NULL DEFAULT now(),
        lease_token uuid,
        lease_until timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        published_at timestamptz,
        last_error text,
        CONSTRAINT stop_status_event_outbox_status_check
          CHECK (status IN ('PENDING', 'PROCESSING', 'RETRY_WAIT', 'PUBLISHED'))
      )
    `);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS stop_status_event_outbox_due_idx
      ON stop_status_event_outbox (next_attempt_at, created_at)
      WHERE status <> 'PUBLISHED'`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS stop_status_event_outbox');
  }
}
