import type { MigrationInterface, QueryRunner } from 'typeorm';
import { APPROVAL_RECEIPT_CHECKS } from '../entities/agent-approval-receipt.entity';

export class AgentApprovalReceipts1760000000004 implements MigrationInterface {
  name = 'AgentApprovalReceipts1760000000004';
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`CREATE TABLE public.agent_approval_receipts (
      receipt_id uuid CONSTRAINT pk_agent_approval_receipts PRIMARY KEY, schema_version smallint NOT NULL,
      idempotency_key uuid NOT NULL, case_id uuid NOT NULL, decision_id uuid NOT NULL,
      proposal_id varchar(64) NOT NULL, decision_fingerprint varchar(64) NOT NULL,
      request_fingerprint varchar(64) NOT NULL, actor_id varchar(200) NOT NULL,
      action varchar(7) NOT NULL, status varchar(8) NOT NULL, reason varchar(500),
      manifest_id uuid, created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT uq_agent_approval_idempotency UNIQUE(idempotency_key),
      CONSTRAINT uq_agent_approval_proposal UNIQUE(proposal_id),
      CONSTRAINT uq_agent_approval_manifest UNIQUE(manifest_id),
      CONSTRAINT fk_agent_approval_manifest FOREIGN KEY(manifest_id) REFERENCES public.manifests(id) ON DELETE RESTRICT,
      ${Object.entries(APPROVAL_RECEIPT_CHECKS)
        .map(([name, sql]) => `CONSTRAINT ${name} CHECK (${sql})`)
        .join(',\n')}
    )`);
    // Local FK proves existence; this guard proves the referenced offer was
    // OFFERED when the final approval was recorded in the same transaction.
    await runner.query(`CREATE FUNCTION public.agent_approval_manifest_guard() RETURNS trigger
      LANGUAGE plpgsql SET search_path = pg_catalog AS $guard$
      BEGIN
        IF TG_OP = 'UPDATE' THEN
          RAISE EXCEPTION 'Approval receipts cannot be updated' USING ERRCODE='23514';
        END IF;
        IF NEW.action = 'APPROVE' THEN
          PERFORM 1 FROM public.manifests WHERE id=NEW.manifest_id AND status='OFFERED' FOR UPDATE;
          IF NOT FOUND THEN RAISE EXCEPTION 'Approval requires a persisted OFFERED manifest' USING ERRCODE='23514'; END IF;
        END IF;
        RETURN NEW;
      END $guard$`);
    await runner.query(`CREATE TRIGGER trg_agent_approval_manifest_guard BEFORE INSERT OR UPDATE
      ON public.agent_approval_receipts FOR EACH ROW EXECUTE FUNCTION public.agent_approval_manifest_guard()`);
  }
  async down(runner: QueryRunner): Promise<void> {
    // RESTRICT intentionally refuses rollback while another table depends on receipts.
    await runner.query('DROP TABLE public.agent_approval_receipts RESTRICT');
    await runner.query(
      'DROP FUNCTION public.agent_approval_manifest_guard() RESTRICT',
    );
  }
}
