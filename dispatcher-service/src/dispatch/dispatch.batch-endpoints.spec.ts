jest.mock('uuid', () => ({
  v4: () => jest.requireActual<typeof import('crypto')>('crypto').randomUUID(),
}));

import {
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { DispatchController } from './dispatch.controller';
import { DispatcherAuthGuard } from './dispatcher-auth.guard';

describe('peak-hour-batch-dispatch batch endpoints', () => {
  const batch = {
    triggerManual: jest.fn(),
    getStatus: jest.fn(),
  };
  const controller = new DispatchController(
    {} as any,
    {} as any,
    undefined,
    batch as any,
  );

  beforeEach(() => jest.resetAllMocks());

  it.each(['triggerBatch', 'batchStatus'])(
    '%s is guarded by DispatcherAuthGuard',
    (method) => {
      const guards = Reflect.getMetadata(
        GUARDS_METADATA,
        (DispatchController.prototype as any)[method],
      );
      expect(guards).toContain(DispatcherAuthGuard);
    },
  );

  it('POST trigger validates the body and returns the batch result', async () => {
    const result = { batchId: 'b', strategy: 'GLOBAL_VRP' };
    batch.triggerManual.mockResolvedValue(result);
    await expect(
      controller.triggerBatch({
        reason: 'manual_peak_override',
        maxOrders: 50,
      }),
    ).resolves.toBe(result);
    expect(batch.triggerManual).toHaveBeenCalledWith({
      reason: 'manual_peak_override',
      maxOrders: 50,
    });
  });

  it.each([
    [{}],
    [{ reason: '' }],
    [{ reason: 'x', maxOrders: 0 }],
    [{ reason: 'x', maxOrders: 1.5 }],
    [null],
  ])('POST trigger rejects %j with 400', async (body) => {
    await expect(controller.triggerBatch(body)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(batch.triggerManual).not.toHaveBeenCalled();
  });

  it('POST trigger surfaces 409 from the service', async () => {
    batch.triggerManual.mockRejectedValue(
      new ConflictException('A batch dispatch is already running.'),
    );
    await expect(
      controller.triggerBatch({ reason: 'x' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('GET status returns the service status', async () => {
    const status = {
      mode: 'PEAK_BATCH',
      isPeakHour: true,
      currentBatch: null,
      lastBatch: null,
    };
    batch.getStatus.mockResolvedValue(status);
    await expect(controller.batchStatus()).resolves.toBe(status);
  });

  it('returns 503 when the batch service is not wired', async () => {
    const bare = new DispatchController({} as any, {} as any);
    await expect(bare.batchStatus()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    await expect(bare.triggerBatch({ reason: 'x' })).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});
