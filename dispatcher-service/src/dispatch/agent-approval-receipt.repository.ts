import { ConflictException } from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import type { EntityManager } from 'typeorm';
import { z } from 'zod';
import {
  FingerprintSchema,
  UuidSchema,
} from '../agent/contracts/agent.schemas';
import {
  AgentProposalApprovalIdentitySchema,
  AgentProposalApprovalReceiptSchema,
  AgentProposalApprovalRequestSchema,
  type AgentProposalApprovalReceipt,
} from './dto/agent-proposal-approval.schemas';
import {
  AgentMultiVehicleApprovalReceiptSchema,
  type AgentMultiVehicleApprovalReceipt,
} from './dto/agent-multi-vehicle-proposal-approval.schemas';

export type ApprovalReceiptCommand = {
  identity: unknown;
  request: unknown;
  // Supplied by the authenticated server after loading the persisted Decision.
  caseId: string;
  decisionFingerprint: string;
  actorId: string;
};

export function normalizeApprovalReceiptCommand(
  command: ApprovalReceiptCommand,
) {
  const identity = AgentProposalApprovalIdentitySchema.parse(command.identity);
  const request = AgentProposalApprovalRequestSchema.parse(command.request);
  const normalized = {
    schemaVersion: 1 as const,
    ...identity,
    caseId: UuidSchema.parse(command.caseId).toLowerCase(),
    decisionId: request.decisionId,
    proposalId: identity.proposalId,
    decisionFingerprint: FingerprintSchema.parse(command.decisionFingerprint),
    actorId: z.string().min(1).max(200).parse(command.actorId),
    action: request.action,
    reason: request.reason ?? null,
  };
  // The key identifies a request; it is not part of its semantic payload hash.
  const { idempotencyKey: _key, ...payload } = normalized;
  const requestFingerprint = createHash('sha256')
    .update(JSON.stringify(payload))
    .digest('hex');
  return { ...normalized, requestFingerprint };
}

function projection(row: Record<string, any>): AgentProposalApprovalReceipt {
  return AgentProposalApprovalReceiptSchema.parse({
    schemaVersion: row.schema_version,
    receiptId: row.receipt_id,
    idempotencyKey: row.idempotency_key,
    caseId: row.case_id,
    decisionId: row.decision_id,
    proposalId: row.proposal_id,
    decisionFingerprint: row.decision_fingerprint,
    requestFingerprint: row.request_fingerprint,
    actorId: row.actor_id,
    action: row.action,
    status: row.status,
    reason: row.reason,
    manifestId: row.manifest_id,
    createdAt: new Date(row.created_at).toISOString(),
  });
}

type ReceiptRow = Record<string, unknown> & {
  receipt_id: string;
  case_id: string;
  decision_fingerprint: string;
  request_fingerprint: string;
  action: string;
};

async function partManifestIds(
  manager: EntityManager,
  row: ReceiptRow,
): Promise<string[] | null> {
  if (row.action !== 'APPROVE') return null;
  const parts: { manifest_id: string }[] = await manager.query(
    'SELECT manifest_id FROM public.agent_approval_receipt_parts WHERE receipt_id=$1 ORDER BY part_index',
    [row.receipt_id],
  );
  // A single-vehicle receipt reusing this key is not a multi-vehicle outcome.
  if (parts.length < 2)
    throw new ConflictException('APPROVAL_IDEMPOTENCY_CONFLICT');
  return parts.map((part) => part.manifest_id);
}

function multiProjection(
  row: ReceiptRow,
  manifestIds: string[] | null,
): AgentMultiVehicleApprovalReceipt {
  const base = Object.fromEntries(
    Object.entries(projection(row)).filter(([key]) => key !== 'manifestId'),
  );
  return AgentMultiVehicleApprovalReceiptSchema.parse({ ...base, manifestIds });
}

/** No HTTP/DI/runtime activation here. The callback must only do local DB writes. */
export class AgentApprovalReceiptRepository {
  constructor(private readonly manager: EntityManager) {}

  /** Only the authenticated actor can read their own durable outcome. */
  async read(proposalId: string, decisionId: string, actorId: string) {
    const [row] = await this.manager.query(
      `SELECT r.*, m.status AS offer_status, m.updated_at AS offer_updated_at
       FROM public.agent_approval_receipts r
       LEFT JOIN public.manifests m ON m.id=r.manifest_id
       WHERE r.proposal_id=$1 AND r.decision_id=$2 AND r.actor_id=$3`,
      [proposalId, decisionId, actorId],
    );
    return row
      ? {
          receipt: projection(row),
          offerStatus: row.offer_status ?? null,
          offerUpdatedAt: row.offer_updated_at
            ? new Date(row.offer_updated_at).toISOString()
            : null,
        }
      : null;
  }

  /** Authenticated retry before TTL/remote preflight: return an already committed outcome. */
  async replay(
    identityInput: unknown,
    requestInput: unknown,
    actorId: string,
  ): Promise<AgentProposalApprovalReceipt | null> {
    const identity = AgentProposalApprovalIdentitySchema.parse(identityInput);
    const request = AgentProposalApprovalRequestSchema.parse(requestInput);
    const [row] = await this.manager.query(
      'SELECT * FROM public.agent_approval_receipts WHERE idempotency_key=$1',
      [identity.idempotencyKey],
    );
    if (!row) return null;
    const normalized = normalizeApprovalReceiptCommand({
      identity,
      request,
      actorId,
      caseId: row.case_id,
      decisionFingerprint: row.decision_fingerprint,
    });
    if (row.request_fingerprint !== normalized.requestFingerprint)
      throw new ConflictException('APPROVAL_IDEMPOTENCY_CONFLICT');
    return projection(row);
  }

  async decide(
    command: ApprovalReceiptCommand,
    createOffer: (manager: EntityManager) => Promise<string>,
    validateNew?: (manager: EntityManager) => Promise<void>,
  ): Promise<AgentProposalApprovalReceipt> {
    const { row } = await this.arbitrate(
      command,
      async (manager) => [await createOffer(manager)],
      validateNew,
      false,
    );
    return projection(row);
  }

  async replayMultiVehicle(
    identityInput: unknown,
    requestInput: unknown,
    actorId: string,
  ): Promise<AgentMultiVehicleApprovalReceipt | null> {
    const identity = AgentProposalApprovalIdentitySchema.parse(identityInput);
    const request = AgentProposalApprovalRequestSchema.parse(requestInput);
    const [row] = await this.manager.query<(ReceiptRow | undefined)[]>(
      'SELECT * FROM public.agent_approval_receipts WHERE idempotency_key=$1',
      [identity.idempotencyKey],
    );
    if (!row) return null;
    const normalized = normalizeApprovalReceiptCommand({
      identity,
      request,
      actorId,
      caseId: row.case_id,
      decisionFingerprint: row.decision_fingerprint,
    });
    if (row.request_fingerprint !== normalized.requestFingerprint)
      throw new ConflictException('APPROVAL_IDEMPOTENCY_CONFLICT');
    return multiProjection(row, await partManifestIds(this.manager, row));
  }

  /** createOffers returns one manifest id per split part, in part order. */
  async decideMultiVehicle(
    command: ApprovalReceiptCommand,
    createOffers: (manager: EntityManager) => Promise<string[]>,
    validateNew?: (manager: EntityManager) => Promise<void>,
  ): Promise<AgentMultiVehicleApprovalReceipt> {
    const { row, manifestIds } = await this.arbitrate(
      command,
      createOffers,
      validateNew,
      true,
    );
    return multiProjection(row, manifestIds);
  }

  private async arbitrate(
    command: ApprovalReceiptCommand,
    createOffers: (manager: EntityManager) => Promise<string[]>,
    validateNew: ((manager: EntityManager) => Promise<void>) | undefined,
    withParts: boolean,
  ): Promise<{ row: ReceiptRow; manifestIds: string[] | null }> {
    if (this.manager.queryRunner?.isTransactionActive)
      throw new ConflictException('APPROVAL_ROOT_TRANSACTION_REQUIRED');
    const input = normalizeApprovalReceiptCommand(command);
    try {
      return await this.manager.transaction(
        'READ COMMITTED',
        async (manager) => {
          await manager.query("SET LOCAL lock_timeout = '3s'");
          // No provisional receipt lies about an OFFERED result. Transaction-level
          // arbitration is released on commit, rollback or connection/process loss.
          for (const key of [
            `approval:key:${input.idempotencyKey}`,
            `approval:proposal:${input.proposalId}`,
          ].sort())
            await manager.query(
              'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
              [key],
            );
          const [existing] = await manager.query(
            'SELECT * FROM public.agent_approval_receipts WHERE idempotency_key=$1',
            [input.idempotencyKey],
          );
          if (existing) {
            if (existing.request_fingerprint !== input.requestFingerprint)
              throw new ConflictException('APPROVAL_IDEMPOTENCY_CONFLICT');
            const stored = existing as ReceiptRow;
            return {
              row: stored,
              manifestIds: withParts
                ? await partManifestIds(manager, stored)
                : null,
            };
          }
          const [decided] = await manager.query(
            'SELECT receipt_id FROM public.agent_approval_receipts WHERE proposal_id=$1',
            [input.proposalId],
          );
          if (decided) throw new ConflictException('PROPOSAL_ALREADY_DECIDED');
          if (validateNew) await validateNew(manager);
          const manifestIds =
            input.action === 'APPROVE'
              ? (await createOffers(manager)).map((id) =>
                  UuidSchema.parse(id).toLowerCase(),
                )
              : null;
          if (
            manifestIds &&
            (withParts ? manifestIds.length < 2 : manifestIds.length !== 1)
          )
            throw new ConflictException('APPROVAL_MANIFEST_COUNT_INVALID');
          const manifestId = manifestIds?.[0] ?? null;
          const [row] = await manager.query(
            `INSERT INTO public.agent_approval_receipts
          (receipt_id,schema_version,idempotency_key,case_id,decision_id,proposal_id,
           decision_fingerprint,request_fingerprint,actor_id,action,status,reason,manifest_id)
          VALUES($1,1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
            [
              randomUUID(),
              input.idempotencyKey,
              input.caseId,
              input.decisionId,
              input.proposalId,
              input.decisionFingerprint,
              input.requestFingerprint,
              input.actorId,
              input.action,
              input.action === 'APPROVE' ? 'OFFERED' : 'REJECTED',
              input.reason,
              manifestId,
            ],
          );
          const created = row as ReceiptRow;
          if (withParts && manifestIds)
            for (const [index, id] of manifestIds.entries())
              await manager.query(
                'INSERT INTO public.agent_approval_receipt_parts (receipt_id,part_index,manifest_id) VALUES($1,$2,$3)',
                [created.receipt_id, index, id],
              );
          return { row: created, manifestIds };
        },
      );
    } catch (error) {
      if (
        ['23505', '55P03', '40P01', '40001'].includes(
          (error as { code?: string })?.code ?? '',
        )
      )
        throw new ConflictException('APPROVAL_CONCURRENT_CONFLICT');
      throw error;
    }
  }
}
