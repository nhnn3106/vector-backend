import { MigrationInterface, QueryRunner } from 'typeorm';

export class ArrivalExceptionRequest1760000000001 implements MigrationInterface {
  name = 'ArrivalExceptionRequest1760000000001';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "arrival_exception_requests" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "manifest_id" uuid NOT NULL,
        "stop_id" uuid NOT NULL,
        "driver_id" uuid NOT NULL,
        "reason_code" character varying NOT NULL,
        "reason_note" text,
        "request_latitude" double precision NOT NULL,
        "request_longitude" double precision NOT NULL,
        "request_distance_meters" double precision NOT NULL,
        "requested_at" TIMESTAMP WITH TIME ZONE NOT NULL,
        "status" character varying NOT NULL DEFAULT 'PENDING',
        "decision_by" character varying,
        "decision_at" TIMESTAMP WITH TIME ZONE,
        "decision_note" text,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_arrival_exception_requests" PRIMARY KEY ("id")
      )`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "arrival_exception_requests"`);
  }
}
