import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Kiện "Đã thanh toán": tiền hàng tài xế thu tách khỏi giá khai. Cột nullable,
 * stop cũ để null thì app tính như trước. IF NOT EXISTS vì synchronize có thể
 * đã tạo cột từ entity.
 */
export class ManifestStopCodAmount1760000000008 implements MigrationInterface {
  name = 'ManifestStopCodAmount1760000000008';
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(
      'ALTER TABLE public.manifest_stops ADD COLUMN IF NOT EXISTS cod_amount numeric(15,2) NULL',
    );
    await runner.query(
      'ALTER TABLE public.dispatcher_orders ADD COLUMN IF NOT EXISTS unit_cod_values jsonb NULL',
    );
  }
  async down(runner: QueryRunner): Promise<void> {
    await runner.query('ALTER TABLE public.manifest_stops DROP COLUMN IF EXISTS cod_amount');
    await runner.query('ALTER TABLE public.dispatcher_orders DROP COLUMN IF EXISTS unit_cod_values');
  }
}
