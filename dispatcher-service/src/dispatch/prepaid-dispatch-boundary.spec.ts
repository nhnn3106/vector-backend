jest.mock('uuid', () => ({
  v4: () => jest.requireActual<typeof import('crypto')>('crypto').randomUUID(),
}));

import { ConflictException } from '@nestjs/common';
import { DispatchService } from './dispatch.service';

describe('prepaid dispatch boundary', () => {
  const service = Object.create(DispatchService.prototype) as any;
  const pending = { status: 'PAYMENT_PENDING', shipmentUnits: [{ id: 'unit', status: 'CREATED' }] };

  it('rejects manual assignment even though shipment units are CREATED', () => {
    expect(() => service.resolveManualAssignUnits(pending, ['unit'])).toThrow(ConflictException);
  });

  it('rejects insertion into an existing route', () => {
    expect(() => service.buildUnitOrderInputs(pending, ['unit'])).toThrow(ConflictException);
  });
});
