import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class StopStatusUpdateDto {
  @ApiProperty({
    enum: ['IN_PROGRESS', 'ARRIVED', 'COMPLETED', 'FAILED'],
    example: 'COMPLETED',
  })
  status: 'IN_PROGRESS' | 'ARRIVED' | 'COMPLETED' | 'FAILED';

  @ApiPropertyOptional({ example: 'Recipient confirmed handover.' })
  notes?: string;

  @ApiPropertyOptional({
    example:
      'https://example-bucket.s3.ap-southeast-1.amazonaws.com/evidences/delivery/00000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000002.jpg',
  })
  evidenceImageUrl?: string;
}
