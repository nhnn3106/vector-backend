import type { MigrationInterface, QueryRunner } from 'typeorm';

/** One row per manifest of a multi-vehicle approval; part 0 is also the receipt's manifest_id. */
export class AgentApprovalReceiptParts1760000000007 implements MigrationInterface {
  name = 'AgentApprovalReceiptParts1760000000007';
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`CREATE TABLE public.agent_approval_receipt_parts (
      receipt_id uuid NOT NULL, part_index smallint NOT NULL, manifest_id uuid NOT NULL,
      CONSTRAINT pk_agent_approval_receipt_parts PRIMARY KEY(receipt_id, part_index),
      CONSTRAINT uq_agent_approval_receipt_parts_manifest UNIQUE(manifest_id),
      CONSTRAINT fk_agent_approval_receipt_parts_receipt FOREIGN KEY(receipt_id) REFERENCES public.agent_approval_receipts(receipt_id) ON DELETE RESTRICT,
      CONSTRAINT fk_agent_approval_receipt_parts_manifest FOREIGN KEY(manifest_id) REFERENCES public.manifests(id) ON DELETE RESTRICT,
      CONSTRAINT ck_agent_approval_receipt_parts_index CHECK (part_index BETWEEN 0 AND 2)
    )`);
  }
  async down(runner: QueryRunner): Promise<void> {
    await runner.query(
      'DROP TABLE public.agent_approval_receipt_parts RESTRICT',
    );
  }
}
