import { MigrationInterface, QueryRunner } from 'typeorm';
export class AssignmentEventOutbox1760000000003 implements MigrationInterface {
  name = 'AssignmentEventOutbox1760000000003';
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE assignment_event_outbox (
      id uuid PRIMARY KEY, operation_id uuid NOT NULL REFERENCES escrow_acceptance_operations(id),
      manifest_id uuid NOT NULL REFERENCES manifests(id), event_key varchar(120) NOT NULL,
      routing_key varchar(80) NOT NULL CHECK (routing_key IN ('driver.assigned', 'manifest.created')),
      payload jsonb NOT NULL, status varchar(20) NOT NULL DEFAULT 'PENDING'
        CHECK (status IN ('PENDING', 'PROCESSING', 'RETRY_WAIT', 'PUBLISHED')),
      attempt_count integer NOT NULL DEFAULT 0, next_attempt_at timestamptz NOT NULL DEFAULT now(),
      lease_token uuid, lease_until timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
      published_at timestamptz, last_error text, UNIQUE(operation_id, event_key)
    )`);
    await queryRunner.query(`CREATE INDEX assignment_event_outbox_due_idx ON assignment_event_outbox
      (next_attempt_at, created_at) WHERE status <> 'PUBLISHED'`);
  }
  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE assignment_event_outbox');
  }
}
