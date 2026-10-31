import { DispatchService } from './dispatch.service';
import type { OrderInputDto, VehicleInputDto } from './dto/dispatch.dto';
import { NoSingleVehicleCapacityEventSchema } from '../agent/contracts/agent-events';

jest.mock('uuid', () => ({ v4: () => '00000000-0000-4000-8000-000000000001' }));
jest.mock('amqplib', () => ({ connect: jest.fn() }));

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const savedEnv = { ...process.env };
const location = { lat: 10.8, lng: 106.7 };

function unit(
  n: number,
  parent: number,
  weightKg = 300,
  volumeCbm = 2,
): OrderInputDto {
  return {
    orderId: id(n),
    shipmentUnitId: id(n),
    parentOrderId: id(parent),
    weightKg,
    volumeCbm,
    pickup: location,
    delivery: location,
  };
}
const vehicles = [
  { maxWeightKg: 500, maxVolumeCbm: 4 },
] as unknown as VehicleInputDto[];

function fixture(flags = { agent: 'true', split: 'true' }) {
  process.env.AGENT_ENABLED = flags.agent;
  process.env.AGENT_MULTI_VEHICLE_SPLIT_ENABLED = flags.split;
  const query = jest.fn<Promise<unknown[]>, [string, unknown[]]>(() =>
    Promise.resolve([]),
  );
  const service = new DispatchService(
    { manager: { query } } as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
  );
  const inserted = () =>
    query.mock.calls.map(
      ([, params]) => JSON.parse(String(params[2])) as Record<string, unknown>,
    );
  return { service, query, inserted };
}

describe('dispatch.no_single_vehicle_capacity.v1 emission', () => {
  afterEach(() => {
    process.env = { ...savedEnv };
    jest.useRealTimers();
  });

  it('emits one schema-valid event per oversized parent order with sorted units', async () => {
    const f = fixture();
    await f.service.emitNoSingleVehicleCapacityEvents(
      [unit(12, 1), unit(11, 1), unit(21, 2, 100, 1)],
      vehicles,
    );
    expect(f.inserted()).toHaveLength(1);
    const event = NoSingleVehicleCapacityEventSchema.parse(f.inserted()[0]);
    expect(event).toMatchObject({
      orderId: id(1),
      shipmentUnitIds: [id(11), id(12)],
      totalWeightKg: 600,
      maxFleetWeightKg: 500,
    });
    expect(f.query.mock.calls[0][1]).toEqual([
      event.eventId,
      id(1),
      expect.any(String),
    ]);
  });

  it('suppresses a repeat inside five minutes and emits again after it', async () => {
    jest.useFakeTimers({ now: new Date('2026-10-24T08:00:00Z') });
    const f = fixture();
    const batch = [unit(11, 1), unit(12, 1)];
    await f.service.emitNoSingleVehicleCapacityEvents(batch, vehicles);
    jest.setSystemTime(new Date('2026-10-24T08:01:00Z'));
    await f.service.emitNoSingleVehicleCapacityEvents(batch, vehicles);
    expect(f.inserted()).toHaveLength(1);
    jest.setSystemTime(new Date('2026-10-24T08:06:00Z'));
    await f.service.emitNoSingleVehicleCapacityEvents(batch, vehicles);
    expect(f.inserted()).toHaveLength(2);
  });

  it('does not start the cooldown when the outbox write fails', async () => {
    const f = fixture();
    f.query.mockRejectedValueOnce(new Error('db down'));
    const batch = [unit(11, 1), unit(12, 1)];
    await f.service.emitNoSingleVehicleCapacityEvents(batch, vehicles);
    await f.service.emitNoSingleVehicleCapacityEvents(batch, vehicles);
    expect(f.query).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['volume is unknown', [unit(11, 1, 300, 0), unit(12, 1, 300, 0)]],
    ['only one unit', [unit(11, 1, 900, 6)]],
  ])('skips an event the Agent would reject when %s', async (_name, batch) => {
    const f = fixture();
    await f.service.emitNoSingleVehicleCapacityEvents(batch, vehicles);
    expect(f.query).not.toHaveBeenCalled();
  });

  it('skips orders that fit one vehicle and units without a parent', async () => {
    const f = fixture();
    await f.service.emitNoSingleVehicleCapacityEvents(
      [
        unit(11, 1, 200, 1),
        unit(12, 1, 200, 1),
        { ...unit(13, 2), parentOrderId: undefined },
      ],
      vehicles,
    );
    expect(f.query).not.toHaveBeenCalled();
  });

  it.each([
    { agent: 'false', split: 'true' },
    { agent: 'true', split: 'false' },
  ])('does nothing when the feature gate is off (%p)', async (flags) => {
    const f = fixture(flags);
    await f.service.emitNoSingleVehicleCapacityEvents(
      [unit(11, 1), unit(12, 1)],
      vehicles,
    );
    expect(f.query).not.toHaveBeenCalled();
  });
});
