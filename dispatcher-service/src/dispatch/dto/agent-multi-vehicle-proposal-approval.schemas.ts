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

export const AgentMultiVehicleApprovalRequestSchema = z.strictObject({
  decisionId: NormalizedUuidSchema,
  action: z.enum(['APPROVE', 'REJECT']),
  reason: ApprovalReasonSchema.optional(),
});

export const AgentMultiVehicleApprovalIdentitySchema = z.strictObject({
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
  actorId: z.string().min(1).max(200),
  reason: ApprovalReasonSchema.nullable(),
  createdAt: UtcTimestampSchema,
};

export const AgentMultiVehicleApprovalReceiptSchema = z.discriminatedUnion(
  'action',
  [
    z.strictObject({
      ...receiptFields,
      action: z.literal('APPROVE'),
      status: z.literal('OFFERED'),
      manifestIds: z.array(NormalizedUuidSchema).min(2).max(3),
    }),
    z.strictObject({
      ...receiptFields,
      action: z.literal('REJECT'),
      status: z.literal('REJECTED'),
      manifestIds: z.null(),
    }),
  ],
);

export type AgentMultiVehicleApprovalRequest = z.infer<
  typeof AgentMultiVehicleApprovalRequestSchema
>;
export type AgentMultiVehicleApprovalReceipt = z.infer<
  typeof AgentMultiVehicleApprovalReceiptSchema
>;
