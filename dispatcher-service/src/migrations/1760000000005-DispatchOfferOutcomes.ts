import type { MigrationInterface, QueryRunner } from 'typeorm';
import { OFFER_OUTCOME_CHECKS } from '../entities/dispatch-offer-outcome.entity';

export class DispatchOfferOutcomes1760000000005 implements MigrationInterface {
  name = 'DispatchOfferOutcomes1760000000005';
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`CREATE TABLE public.dispatch_offer_outcomes (
      id uuid CONSTRAINT pk_dispatch_offer_outcomes PRIMARY KEY,
      seq bigserial NOT NULL, manifest_id uuid NOT NULL, parent_order_id uuid NOT NULL,
      shipment_unit_ids uuid[] NOT NULL, scope_status varchar(24) NOT NULL,
      scope_fingerprint char(64), driver_id uuid, vehicle_id uuid,
      outcome varchar(20) NOT NULL, reason_code varchar(32), reason_note varchar(500),
      offer_attempt integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT uq_offer_outcome_manifest_parent UNIQUE(manifest_id, parent_order_id),
      CONSTRAINT uq_offer_outcome_seq UNIQUE(seq),
      CONSTRAINT fk_offer_outcome_manifest FOREIGN KEY(manifest_id) REFERENCES public.manifests(id) ON DELETE RESTRICT,
      ${Object.entries(OFFER_OUTCOME_CHECKS)
        .map(([name, sql]) => `CONSTRAINT ${name} CHECK (${sql})`)
        .join(',\n')}
    )`);
    await runner.query(`CREATE INDEX idx_offer_outcome_scope_seq
      ON public.dispatch_offer_outcomes (scope_fingerprint, seq)`);
    await runner.query(`CREATE INDEX idx_offer_outcome_parent_seq
      ON public.dispatch_offer_outcomes (parent_order_id, seq)`);
    // Shared by both ledger tables: evidence rows are append-only.
    await runner.query(`CREATE FUNCTION public.dispatch_ledger_immutable() RETURNS trigger
      LANGUAGE plpgsql SET search_path = pg_catalog AS $guard$
      BEGIN
        RAISE EXCEPTION '% rows are immutable', TG_TABLE_NAME USING ERRCODE='23514';
      END $guard$`);
    await runner.query(`CREATE TRIGGER trg_dispatch_offer_outcomes_immutable
      BEFORE UPDATE OR DELETE ON public.dispatch_offer_outcomes
      FOR EACH ROW EXECUTE FUNCTION public.dispatch_ledger_immutable()`);
  }
  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP TABLE public.dispatch_offer_outcomes RESTRICT');
    await runner.query(
      'DROP FUNCTION public.dispatch_ledger_immutable() RESTRICT',
    );
  }
}
