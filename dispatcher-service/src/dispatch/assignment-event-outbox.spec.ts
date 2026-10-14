import { enqueueAssignmentEvents } from './assignment-event-outbox';
import { offlineEscrowStore } from './escrow-acceptance.fixture';
import { Manifest } from '../entities/manifest.entity';

describe('assignment intent transaction (offline transactional double)', () => {
  const manifest: any = {
    id: 'm',
    driverId: 'd',
    manifestCode: 'M',
    stops: [],
  };
  const pickups = [
    {
      orderId: 'parent',
      shipmentUnitIds: ['u1'],
      sequence: 1,
      address: 'new pickup',
    },
    { orderId: 'parent', shipmentUnitIds: ['u2', 'u1'], sequence: 3 },
    { orderId: 'other-parent', shipmentUnitIds: ['u3'], sequence: 2 },
  ];
  it('commits immutable parent events with only supplied addon units and a full Fleet snapshot', async () => {
    const store = offlineEscrowStore([manifest]);
    const snapshot = {
      ...manifest,
      stops: [
        { orderId: 'old-parent', shipmentUnitIds: ['old-unit'] },
        ...pickups,
      ],
    };
    await store.manager.transaction((manager) =>
      enqueueAssignmentEvents(manager, 'op', snapshot, pickups),
    );
    const events = store.rows('assignment_event_outbox');
    expect(events).toHaveLength(3);
    expect(events[0].payload).toMatchObject({
      orderId: 'parent',
      shipmentUnitIds: ['u1', 'u2'],
      pickupAddress: 'new pickup',
    });
    expect(events[1].payload).toMatchObject({
      orderId: 'other-parent',
      shipmentUnitIds: ['u3'],
    });
    expect(events[2].payload.stops).toEqual(snapshot.stops);
    pickups[0].address = 'mutated';
    expect(store.rows('assignment_event_outbox')[0].payload.pickupAddress).toBe(
      'new pickup',
    );
  });
  it('replayed enqueue keeps the same IDs; a different operation receives distinct IDs', async () => {
    const store = offlineEscrowStore([manifest]);
    await store.manager.transaction((manager) =>
      enqueueAssignmentEvents(manager, 'op', manifest, pickups),
    );
    const ids = store.rows('assignment_event_outbox').map((row) => row.id);
    await store.manager.transaction((manager) =>
      enqueueAssignmentEvents(manager, 'op', manifest, pickups),
    );
    expect(store.rows('assignment_event_outbox').map((row) => row.id)).toEqual(
      ids,
    );
    await store.manager.transaction((manager) =>
      enqueueAssignmentEvents(manager, 'next-op', manifest, pickups),
    );
    expect(
      new Set(store.rows('assignment_event_outbox').map((row) => row.id)).size,
    ).toBe(6);
  });
  it('rolls back intent and acceptance together after insertion but before commit', async () => {
    const store = offlineEscrowStore([manifest]);
    await expect(
      store.manager.transaction(async (manager) => {
        await manager
          .getRepository(Manifest)
          .save({ ...manifest, status: 'ASSIGNED' });
        await enqueueAssignmentEvents(manager, 'op', manifest, pickups);
        throw new Error('commit rejected');
      }),
    ).rejects.toThrow('commit rejected');
    expect(store.rows('assignment_event_outbox')).toEqual([]);
    expect(store.rows(Manifest)[0].status).toBeUndefined();
  });
  it('refuses writes outside the acceptance transaction in the fixture', async () => {
    const store = offlineEscrowStore([manifest]);
    await expect(
      enqueueAssignmentEvents(store.manager, 'op', manifest, []),
    ).rejects.toThrow('Unexpected outbox query');
  });
});
