import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DispatcherOrder } from '../entities/dispatcher-order.entity';
import { DemandService } from './demand.service';

describe('DemandService.refreshDemand window', () => {
  const FIVE_HOURS_MS = 5 * 60 * 60_000;

  it('filters orders to the last 5 hours only', async () => {
    let cutoff: Date | null = null;
    const queryBuilder: any = {
      select: () => queryBuilder,
      where: () => queryBuilder,
      andWhere: (_sql: string, params: { cutoff: Date }) => {
        cutoff = params.cutoff;
        return queryBuilder;
      },
      getMany: async () => [],
    };
    const redis = { get: jest.fn().mockResolvedValue(null), set: jest.fn() };

    const moduleRef = await Test.createTestingModule({
      providers: [
        DemandService,
        {
          provide: getRepositoryToken(DispatcherOrder),
          useValue: { createQueryBuilder: () => queryBuilder },
        },
        { provide: 'REDIS_CLIENT', useValue: redis },
      ],
    }).compile();
    const service = moduleRef.get(DemandService);

    const before = Date.now();
    await service.refreshDemand();
    const after = Date.now();

    expect(cutoff).not.toBeNull();
    const cutoffMs = (cutoff as unknown as Date).getTime();
    expect(before - cutoffMs).toBeGreaterThanOrEqual(FIVE_HOURS_MS - 1_000);
    expect(after - cutoffMs).toBeLessThanOrEqual(FIVE_HOURS_MS + 1_000);
  });
});
