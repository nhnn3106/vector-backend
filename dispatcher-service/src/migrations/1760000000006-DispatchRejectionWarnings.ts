import type { MigrationInterface, QueryRunner } from 'typeorm';
import { REJECTION_WARNING_CHECKS } from '../entities/dispatch-rejection-warning.entity';

export class DispatchRejectionWarnings1760000000006 implements MigrationInterface {
  name = 'DispatchRejectionWarnings1760000000006';
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`CREATE TABLE public.dispatch_rejection_warnings (
      id uuid CONSTRAINT pk_dispatch_rejection_warnings PRIMARY KEY,
      source_manifest_id uuid NOT NULL, parent_order_id uuid NOT NULL,
      shipment_unit_ids uuid[] NOT NULL, scope_fingerprint char(64) NOT NULL,
      streak_start_outcome_id uuid NOT NULL, threshold_outcome_ids uuid[] NOT NULL,
      threshold_snapshot jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT uq_rejection_warning_episode UNIQUE(scope_fingerprint, streak_start_outcome_id),
      CONSTRAINT fk_rejection_warning_manifest FOREIGN KEY(source_manifest_id) REFERENCES public.manifests(id) ON DELETE RESTRICT,
      CONSTRAINT fk_rejection_warning_streak FOREIGN KEY(streak_start_outcome_id) REFERENCES public.dispatch_offer_outcomes(id) ON DELETE RESTRICT,
      ${Object.entries(REJECTION_WARNING_CHECKS)
        .map(([name, sql]) => `CONSTRAINT ${name} CHECK (${sql})`)
        .join(',\n')}
    )`);
    await runner.query(`CREATE INDEX idx_rejection_warning_parent_created
      ON public.dispatch_rejection_warnings (parent_order_id, created_at)`);
    await runner.query(`CREATE INDEX idx_rejection_warning_created
      ON public.dispatch_rejection_warnings (created_at)`);
    await runner.query(`CREATE TRIGGER trg_dispatch_rejection_warnings_immutable
      BEFORE UPDATE OR DELETE ON public.dispatch_rejection_warnings
      FOR EACH ROW EXECUTE FUNCTION public.dispatch_ledger_immutable()`);
  }
  async down(runner: QueryRunner): Promise<void> {
    await runner.query(
      'DROP TABLE public.dispatch_rejection_warnings RESTRICT',
    );
  }
}
