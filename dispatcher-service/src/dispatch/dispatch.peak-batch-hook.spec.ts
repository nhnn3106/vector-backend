jest.mock('uuid', () => ({
  v4: () => jest.requireActual<typeof import('crypto')>('crypto').randomUUID(),
}));

import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DispatchService } from './dispatch.service';
import { PeakHourBatchService } from './peak-hour-batch.service';
import { DispatchGateway } from './dispatch.gateway';
import { ArrivalGeofenceService } from './arrival-geofence.service';
import { StopStatusEventOutboxService } from './stop-status-event-outbox.service';
import { DemandService } from '../demand/demand.service';
import { Manifest } from '../entities/manifest.entity';
import { ManifestStop } from '../entities/manifest-stop.entity';
import { DispatcherOrder } from '../entities/dispatcher-order.entity';
import { ManifestAddonOffer } from '../entities/manifest-addon-offer.entity';
import { ArrivalExceptionRequest } from '../entities/arrival-exception-request.entity';

const order = (id: string, serviceType = 'STANDARD') =>
  ({ orderId: id, serviceType }) as any;

describe('peak-hour-batch-dispatch recoverUnassignedOrders hook', () => {
  const build = (peakHourBatch?: any) => {
    const deps = Array(8).fill({}) as [any, any, any, any, any, any, any, any];
    const service = new DispatchService(...deps, undefined, peakHourBatch);
    const calls: string[] = [];
    jest
      .spyOn(service as any, 'gatherCandidateOrders')
      .mockResolvedValue([order('s1'), order('e1', 'EXPRESS')]);
    const plan = jest
      .spyOn(service, 'planAutoDispatch')
      .mockImplementation(() => {
        calls.push('planAutoDispatch');
        return Promise.resolve({} as never);
      });
    if (peakHourBatch) {
      peakHourBatch.dispatchDueBatch = jest.fn(() => {
        calls.push('dispatchDueBatch');
        return Promise.resolve(null);
      });
    }
    return { service, plan, calls };
  };

  it('without the batch service, dispatches every order greedily (backward compat)', async () => {
    const { service, plan } = build();
    await service.recoverUnassignedOrders();
    expect(plan).toHaveBeenCalledWith({
      orders: [order('s1'), order('e1', 'EXPRESS')],
    });
  });

  it('feature off: intercept passes everything through, no batch run', async () => {
    const batch: any = {
      intercept: jest.fn((orders: unknown[]) =>
        Promise.resolve({ dispatchNow: orders, batchDue: false }),
      ),
    };
    const { service, plan } = build(batch);
    await service.recoverUnassignedOrders();
    expect(plan).toHaveBeenCalledWith({
      orders: [order('s1'), order('e1', 'EXPRESS')],
    });
    expect(batch.dispatchDueBatch).not.toHaveBeenCalled();
  });

  it('dispatches EXPRESS first, then the due batch, in the same tick', async () => {
    const batch: any = {
      intercept: jest.fn(() =>
        Promise.resolve({
          dispatchNow: [order('e1', 'EXPRESS')],
          batchDue: true,
        }),
      ),
    };
    const { service, plan, calls } = build(batch);
    await service.recoverUnassignedOrders();
    expect(plan).toHaveBeenCalledWith({ orders: [order('e1', 'EXPRESS')] });
    expect(calls).toEqual(['planAutoDispatch', 'dispatchDueBatch']);
  });

  it('accumulating with nothing to release skips planAutoDispatch', async () => {
    const batch: any = {
      intercept: jest.fn(() =>
        Promise.resolve({ dispatchNow: [], batchDue: false }),
      ),
    };
    const { service, plan } = build(batch);
    await service.recoverUnassignedOrders();
    expect(plan).not.toHaveBeenCalled();
    expect(batch.dispatchDueBatch).not.toHaveBeenCalled();
  });

  it('falls back to greedy when the batch service throws (e.g. Redis down)', async () => {
    const batch: any = {
      intercept: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')),
    };
    const { service, plan } = build(batch);
    await service.recoverUnassignedOrders();
    expect(plan).toHaveBeenCalledWith({
      orders: [order('s1'), order('e1', 'EXPRESS')],
    });
  });

  it('Nest resolves the DispatchService <-> PeakHourBatchService cycle', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        DispatchService,
        PeakHourBatchService,
        ...[
          Manifest,
          ManifestStop,
          DispatcherOrder,
          ManifestAddonOffer,
          ArrivalExceptionRequest,
        ].map((entity) => ({
          provide: getRepositoryToken(entity),
          useValue: {},
        })),
        { provide: DispatchGateway, useValue: {} },
        { provide: ArrivalGeofenceService, useValue: {} },
        { provide: StopStatusEventOutboxService, useValue: {} },
        { provide: DemandService, useValue: {} },
        { provide: 'REDIS_CLIENT', useValue: {} },
      ],
    }).compile();
    const dispatch = moduleRef.get(DispatchService);
    expect((dispatch as any).peakHourBatch).toBe(
      moduleRef.get(PeakHourBatchService),
    );
    expect((moduleRef.get(PeakHourBatchService) as any).dispatch).toBe(
      dispatch,
    );
  });
});

describe('peak-hour-batch-dispatch dispatchNewOrders (OrderCreatedEvent path)', () => {
  const build = (isActive?: () => Promise<boolean>) => {
    const deps = Array(8).fill({}) as [any, any, any, any, any, any, any, any];
    const batch = isActive
      ? ({ isActive: jest.fn(isActive) } as any)
      : undefined;
    const service = new DispatchService(...deps, undefined, batch);
    const plan = jest
      .spyOn(service, 'planAutoDispatch')
      .mockResolvedValue({ manifests: [] } as never);
    return { service, plan };
  };
  const standard = order('s1');
  const express = order('e1', 'EXPRESS');

  it('without the batch service, dispatches immediately (backward compat)', async () => {
    const { service, plan } = build();
    await service.dispatchNewOrders([standard, express]);
    expect(plan).toHaveBeenCalledWith({ orders: [standard, express] });
  });

  it('off-peak dispatches immediately', async () => {
    const { service, plan } = build(() => Promise.resolve(false));
    await service.dispatchNewOrders([standard]);
    expect(plan).toHaveBeenCalledWith({ orders: [standard] });
  });

  it('peak: leaves STANDARD for the batch, sends EXPRESS now', async () => {
    const { service, plan } = build(() => Promise.resolve(true));
    await service.dispatchNewOrders([standard, express]);
    expect(plan).toHaveBeenCalledWith({ orders: [express] });
  });

  it('peak with only STANDARD does not call planAutoDispatch', async () => {
    const { service, plan } = build(() => Promise.resolve(true));
    await expect(service.dispatchNewOrders([standard])).resolves.toBeNull();
    expect(plan).not.toHaveBeenCalled();
  });

  it('dispatches immediately when the batch state cannot be read', async () => {
    const { service, plan } = build(() =>
      Promise.reject(new Error('ECONNREFUSED')),
    );
    await service.dispatchNewOrders([standard]);
    expect(plan).toHaveBeenCalledWith({ orders: [standard] });
  });
});
