import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import type { DataSource } from 'typeorm';
import { DispatcherAuthGuard } from '../dispatcher-auth.guard';
import { RejectionWarningController } from './rejection-warning.controller';
import { RejectionWarningReader } from './rejection-warning.reader';

describe('agent-cascading-rejection admin warning endpoint', () => {
  const controller = new RejectionWarningController({} as DataSource);
  let list: jest.SpyInstance;

  beforeEach(() => {
    list = jest
      .spyOn(RejectionWarningReader.prototype, 'list')
      .mockResolvedValue([]);
  });
  afterEach(() => jest.restoreAllMocks());

  it('is guarded by DispatcherAuthGuard and never cached', () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, RejectionWarningController),
    ).toContain(DispatcherAuthGuard);
    expect(
      Reflect.getMetadata(
        '__headers__',
        Object.getOwnPropertyDescriptor(
          RejectionWarningController.prototype,
          'list',
        )?.value,
      ),
    ).toEqual([{ name: 'Cache-Control', value: 'no-store' }]);
  });

  it('defaults limit to 20 and normalizes parentOrderId', async () => {
    await expect(controller.list({})).resolves.toEqual({ data: [] });
    expect(list).toHaveBeenLastCalledWith({ limit: 20 });
    const parent = '00000000-0000-4000-8000-00000000000A';
    await controller.list({ limit: '50', parentOrderId: parent });
    expect(list).toHaveBeenLastCalledWith({
      limit: 50,
      parentOrderId: parent.toLowerCase(),
    });
  });

  it.each([
    { limit: '0' },
    { limit: '51' },
    { limit: 'abc' },
    { limit: '1.5' },
    { limit: '-1' },
    { parentOrderId: 'not-a-uuid' },
    { other: '1' },
  ])('returns 400 for %j without reading', async (query) => {
    await expect(controller.list(query)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(list).not.toHaveBeenCalled();
  });

  it('returns a sanitized 503 when storage fails', async () => {
    list.mockRejectedValue(
      Object.assign(new Error('relation "x" secret note'), { code: '57P01' }),
    );
    const error = await controller.list({}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect(
      JSON.stringify((error as ServiceUnavailableException).getResponse()),
    ).not.toContain('secret');
  });
});
