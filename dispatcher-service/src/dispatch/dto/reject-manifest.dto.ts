import { z } from 'zod';

export const REJECTION_REASON_CODES = [
  'UNSPECIFIED',
  'PICKUP_ACCESS_DIFFICULT',
  'PICKUP_TOO_FAR',
  'DELIVERY_TOO_FAR',
  'INSUFFICIENT_ESCROW',
  'SCHEDULE_CONFLICT',
  'VEHICLE_CARGO_MISMATCH',
  'OTHER',
] as const;
export type RejectionReasonCode = (typeof REJECTION_REASON_CODES)[number];

/** A driver's self-report. It is evidence of what was said, not a diagnosis. */
export type RejectionReport = {
  reasonCode: RejectionReasonCode;
  reasonNote: string | null;
};

export const UNSPECIFIED_REJECTION: RejectionReport = Object.freeze({
  reasonCode: 'UNSPECIFIED',
  reasonNote: null,
});

/**
 * Body of POST /manifests/:id/reject. Missing body and `{}` stay valid so old
 * driver-app builds keep working; a note alone is UNSPECIFIED commentary.
 */
export const RejectManifestBodySchema = z
  .strictObject({
    reasonCode: z.enum(REJECTION_REASON_CODES).optional(),
    reasonNote: z.string().trim().min(1).max(500).optional(),
  })
  .superRefine((body, ctx) => {
    if (body.reasonCode === 'OTHER' && !body.reasonNote)
      ctx.addIssue({
        code: 'custom',
        path: ['reasonNote'],
        message: 'OTHER requires a reasonNote',
      });
  })
  .transform((body): RejectionReport => ({
    reasonCode: body.reasonCode ?? 'UNSPECIFIED',
    reasonNote: body.reasonNote ?? null,
  }));

export function parseRejectManifestBody(body: unknown): RejectionReport {
  return RejectManifestBodySchema.parse(body ?? {});
}
