import { z } from 'zod';
import {
  FingerprintSchema,
  UtcTimestampSchema,
  UuidSchema,
} from '../../agent/contracts/agent.schemas';

const NormalizedUuidSchema = UuidSchema.transform((value) =>
  value.toLowerCase(),
);
const ApprovalReasonSchema = z.string().trim().min(1).max(500);

/** Client supplies references only. The server loads the immutable Decision. */
export const AgentProposalApprovalRequestSchema = z.strictObject({
  decisionId: NormalizedUuidSchema,
  action: z.enum(['APPROVE', 'REJECT']),
  reason: ApprovalReasonSchema.optional(),
});

export const AgentProposalApprovalIdentitySchema = z.strictObject({
  proposalId: FingerprintSchema,
  idempotencyKey: NormalizedUuidSchema,
});

const receiptFields = {
  schemaVersion: z.literal(1),
  receiptId: NormalizedUuidSchema,
  idempotencyKey: NormalizedUuidSchema,
  caseId: NormalizedUuidSchema,
  decisionId: NormalizedUuidSchema,
  proposalId: FingerprintSchema,
  decisionFingerprint: FingerprintSchema,
  requestFingerprint: FingerprintSchema,
  // Matches the authenticated JWT subject; no client-supplied actor is accepted.
  actorId: z.string().min(1).max(200),
  reason: ApprovalReasonSchema.nullable(),
  createdAt: UtcTimestampSchema,
};

/** A human approval creates an offer. Driver acceptance remains a separate action. */
export const AgentProposalApprovalReceiptSchema = z.discriminatedUnion(
  'action',
  [
    z.strictObject({
      ...receiptFields,
      action: z.literal('APPROVE'),
      status: z.literal('OFFERED'),
      manifestId: NormalizedUuidSchema,
    }),
    z.strictObject({
      ...receiptFields,
      action: z.literal('REJECT'),
      status: z.literal('REJECTED'),
      manifestId: z.null(),
    }),
  ],
);

export type AgentProposalApprovalRequest = z.infer<
  typeof AgentProposalApprovalRequestSchema
>;
export type AgentProposalApprovalReceipt = z.infer<
  typeof AgentProposalApprovalReceiptSchema
>;
