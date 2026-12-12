import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { StopStatus } from '../../entities/statuses';

/**
 * Lý do giao không thành công tài xế được chọn. OTHER bắt buộc kèm ghi chú.
 * Phải khớp app tài xế (FailedDeliveryScreen) và order-service
 * (FleetEventListener#failureReasonLabel).
 */
export const DELIVERY_FAILURE_REASONS = [
  'RECIPIENT_UNREACHABLE',
  'RECIPIENT_RESCHEDULED',
  'WRONG_ADDRESS',
  'RECIPIENT_REFUSED',
  'OTHER',
] as const;

export type DeliveryFailureReason = (typeof DELIVERY_FAILURE_REASONS)[number];

/** Lý do kiện thiếu. NOT_HANDED_OVER = lúc lấy hàng; MISSING_ON_ARRIVAL = lúc giao. */
export const MISSING_UNIT_REASONS = ['NOT_HANDED_OVER', 'MISSING_ON_ARRIVAL'] as const;
export type MissingUnitReason = (typeof MISSING_UNIT_REASONS)[number];

export class StopStatusUpdateDto {
  @ApiProperty({
    enum: ['IN_PROGRESS', 'ARRIVED', 'COMPLETED', 'FAILED'], // status-literal-ok: metadata Swagger
    example: 'COMPLETED', // status-literal-ok: metadata Swagger
  })
  status: Extract<
    StopStatus,
    'IN_PROGRESS' | 'ARRIVED' | 'COMPLETED' | 'FAILED' // status-literal-ok: metadata Swagger
  >;

  @ApiPropertyOptional({ example: 'Recipient confirmed handover.' })
  notes?: string;

  @ApiPropertyOptional({
    example:
      'https://example-bucket.s3.ap-southeast-1.amazonaws.com/evidences/delivery/00000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000002.jpg',
  })
  evidenceImageUrl?: string;

  @ApiPropertyOptional({
    enum: DELIVERY_FAILURE_REASONS,
    description: 'Required with status FAILED on a DELIVERY stop (together with evidenceImageUrl). The stop must have been ARRIVED for at least FAILED_DELIVERY_MIN_WAIT_SECONDS (default 300, otherwise 422 FAILED_DELIVERY_TOO_EARLY); a RETURN stop back to the pickup address is appended automatically.',
  })
  failureReason?: DeliveryFailureReason;

  @ApiPropertyOptional({
    type: [String],
    description:
      'Only with status COMPLETED. Shipment units of this stop the driver did NOT tick. PICKUP: the shop did not hand them over (units are canceled and removed from their delivery stop). DELIVERY: missing at handover (units become LOST and a claim is opened).',
  })
  missingUnitIds?: string[];

  @ApiPropertyOptional({ enum: MISSING_UNIT_REASONS })
  missingReason?: MissingUnitReason;
}
