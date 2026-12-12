import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Báo thiếu kiện: kiện tài xế không tick khi hoàn tất điểm dừng. IF NOT EXISTS
 * vì synchronize có thể đã tạo cột từ entity.
 */
export class ManifestStopMissingUnits1760000000009 implements MigrationInterface {
  name = 'ManifestStopMissingUnits1760000000009';
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(
      'ALTER TABLE public.manifest_stops ADD COLUMN IF NOT EXISTS missing_unit_ids jsonb NULL',
    );
    await runner.query(
      'ALTER TABLE public.manifest_stops ADD COLUMN IF NOT EXISTS missing_reason varchar(30) NULL',
    );
  }
  async down(runner: QueryRunner): Promise<void> {
    await runner.query('ALTER TABLE public.manifest_stops DROP COLUMN IF EXISTS missing_reason');
    await runner.query('ALTER TABLE public.manifest_stops DROP COLUMN IF EXISTS missing_unit_ids');
  }
}
