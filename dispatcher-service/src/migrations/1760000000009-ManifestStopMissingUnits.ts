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
    await runner.query(
      'ALTER TABLE public.manifest_stops ADD COLUMN IF NOT EXISTS package_cod_values jsonb NULL',
    );
    // Điểm giao chưa xong: điền tiền hàng từng kiện từ dispatcher_orders.
    await runner.query(`
      UPDATE public.manifest_stops s
      SET package_cod_values = (
        SELECT jsonb_agg((o.unit_cod_values ->> u.id)::numeric ORDER BY u.ord)
        FROM jsonb_array_elements_text(s.shipment_unit_ids) WITH ORDINALITY AS u(id, ord)
      )
      FROM public.dispatcher_orders o
      WHERE o.order_id = s.order_id
        AND s.stop_type = 'DELIVERY'
        AND s.status NOT IN ('SUCCESS', 'COMPLETED', 'FAILED', 'CANCELED')
        AND o.unit_cod_values IS NOT NULL
        AND jsonb_typeof(s.shipment_unit_ids) = 'array'
        AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements_text(s.shipment_unit_ids) AS x(id)
          WHERE NOT (o.unit_cod_values ? x.id)
        )`);
  }
  async down(runner: QueryRunner): Promise<void> {
    await runner.query('ALTER TABLE public.manifest_stops DROP COLUMN IF EXISTS package_cod_values');
    await runner.query('ALTER TABLE public.manifest_stops DROP COLUMN IF EXISTS missing_reason');
    await runner.query('ALTER TABLE public.manifest_stops DROP COLUMN IF EXISTS missing_unit_ids');
  }
}
