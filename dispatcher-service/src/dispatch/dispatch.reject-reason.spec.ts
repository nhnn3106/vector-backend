jest.mock('uuid', () => ({
  v4: () => jest.requireActual<typeof import('crypto')>('crypto').randomUUID(),
}));

import { BadRequestException } from '@nestjs/common';
import type { AuthenticatedDriverRequest } from './driver-auth.guard';
import type { DispatchService } from './dispatch.service';
import type { ManifestEtaService } from './manifest-eta.service';
import { DispatchController } from './dispatch.controller';

describe('agent-cascading-rejection reject endpoint', () => {
  const service = {
    assertManifestOwner: jest.fn(),
    rejectManifest: jest.fn(),
  };
  const controller = new DispatchController(
    service as unknown as DispatchService,
    {} as ManifestEtaService,
  );
  const request = {
    driver: { id: 'driver-1' },
  } as unknown as AuthenticatedDriverRequest;

  beforeEach(() => {
    jest.resetAllMocks();
    service.rejectManifest.mockResolvedValue({ id: 'm-1' });
  });

  it.each([undefined, {}])(
    'keeps a missing body (%p) compatible as UNSPECIFIED',
    async (body) => {
      await expect(
        controller.rejectManifest('m-1', request, body),
      ).resolves.toEqual({ success: true, data: { id: 'm-1' } });
      expect(service.assertManifestOwner).toHaveBeenCalledWith(
        'm-1',
        'driver-1',
      );
      expect(service.rejectManifest).toHaveBeenCalledWith('m-1', {
        reasonCode: 'UNSPECIFIED',
        reasonNote: null,
      });
    },
  );

  it('passes a valid reported reason to the service', async () => {
    await controller.rejectManifest('m-1', request, {
      reasonCode: 'OTHER',
      reasonNote: ' kẹt xe ',
    });
    expect(service.rejectManifest).toHaveBeenCalledWith('m-1', {
      reasonCode: 'OTHER',
      reasonNote: 'kẹt xe',
    });
  });

  it.each([
    { reasonCode: 'OTHER' },
    { reasonCode: 'NOPE' },
    { reasonNote: 'x'.repeat(501) },
    { reasonCode: 'UNSPECIFIED', extra: true },
  ])('returns 400 for %j before ownership or close', async (body) => {
    await expect(
      controller.rejectManifest('m-1', request, body),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(service.assertManifestOwner).not.toHaveBeenCalled();
    expect(service.rejectManifest).not.toHaveBeenCalled();
  });

  it('records nothing when ownership fails', async () => {
    service.assertManifestOwner.mockRejectedValue(new Error('forbidden'));
    await expect(controller.rejectManifest('m-1', request, {})).rejects.toThrow(
      'forbidden',
    );
    expect(service.rejectManifest).not.toHaveBeenCalled();
  });
});
