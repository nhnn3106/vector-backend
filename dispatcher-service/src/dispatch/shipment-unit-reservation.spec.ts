import { lockShipmentUnitReservations } from './shipment-unit-reservation';

const scope = { orderId: 'order-a', shipmentUnitIds: ['unit-a'] };
function fixture(
  options: {
    parents?: any[];
    active?: any[];
    pending?: any[];
    isolation?: string;
  } = {},
) {
  return {
    queryRunner: { isTransactionActive: true },
    query: jest.fn(async (sql: string) => {
      if (sql === 'SHOW transaction_isolation')
        return [
          { transaction_isolation: options.isolation ?? 'read committed' },
        ];
      if (sql.startsWith('SET LOCAL')) return [];
      if (sql.includes('FOR UPDATE'))
        return (
          options.parents ?? [
            { order_id: 'order-a', dispatch_status: 'PENDING' },
          ]
        );
      if (sql.includes('JOIN public.manifests')) return options.active ?? [];
      return options.pending ?? [];
    }),
  } as any;
}

describe('shipment-unit reservation transaction protocol', () => {
  it('requires a transaction and at least one parent', async () => {
    await expect(
      lockShipmentUnitReservations({} as any, [scope]),
    ).rejects.toThrow('TRANSACTION_REQUIRED');
    await expect(lockShipmentUnitReservations(fixture(), [])).rejects.toThrow(
      'TRANSACTION_REQUIRED',
    );
  });
  it('rejects snapshot isolation which could hide a committed competing claim', async () => {
    await expect(
      lockShipmentUnitReservations(fixture({ isolation: 'repeatable read' }), [
        scope,
      ]),
    ).rejects.toThrow('ISOLATION_REQUIRED');
  });
  it('locks distinct parents in stable order before checking reservations', async () => {
    const manager = fixture({
      parents: [
        { order_id: 'order-a', dispatch_status: 'DISPATCHED' },
        { order_id: 'order-b', dispatch_status: 'WAITING_FOR_DRIVER' },
      ],
    });
    await lockShipmentUnitReservations(manager, [
      { orderId: 'ORDER-B' },
      scope,
      scope,
    ]);
    expect(manager.query.mock.calls[2][1]).toEqual([['order-a', 'order-b']]);
    expect(manager.query.mock.calls[2][0]).toContain(
      'ORDER BY order_id FOR UPDATE',
    );
  });
  it('fails closed for missing or cancelled parents', async () => {
    await expect(
      lockShipmentUnitReservations(fixture({ parents: [] }), [scope]),
    ).rejects.toThrow('PARENT_MISSING');
    await expect(
      lockShipmentUnitReservations(
        fixture({
          parents: [{ order_id: 'order-a', dispatch_status: 'CANCELED' }],
        }),
        [scope],
      ),
    ).rejects.toThrow('ORDER_NOT_ELIGIBLE');
  });
  it.each([null, [], ['unit-a']])(
    'rejects overlapping active unit claims: %j',
    async (units) => {
      await expect(
        lockShipmentUnitReservations(
          fixture({ active: [{ orderId: 'order-a', shipmentUnitIds: units }] }),
          [scope],
        ),
      ).rejects.toThrow('ALREADY_RESERVED');
    },
  );
  it('permits disjoint units belonging to the same order', async () => {
    await expect(
      lockShipmentUnitReservations(
        fixture({
          active: [{ orderId: 'order-a', shipmentUnitIds: ['unit-b'] }],
        }),
        [scope],
      ),
    ).resolves.toBeUndefined();
  });
  it.each([
    { new_order_ids: ['unit-a'], new_order_snapshots: [] },
    { new_order_ids: ['order-a'], new_order_snapshots: [] },
    {
      new_order_ids: [],
      new_order_snapshots: [
        {
          orderId: 'unit-a',
          parentOrderId: 'order-a',
          shipmentUnitId: 'unit-a',
        },
      ],
    },
    { new_order_ids: [], new_order_snapshots: [{ orderId: 'order-a' }] },
  ])(
    'rejects pending add-on claims, including legacy parent-wide claims',
    async (offer) => {
      await expect(
        lockShipmentUnitReservations(fixture({ pending: [offer] }), [scope]),
      ).rejects.toThrow('ALREADY_RESERVED');
    },
  );
  it('excludes only the accepted offer/manifest supplied by the server', async () => {
    const manager = fixture();
    await lockShipmentUnitReservations(manager, [scope], {
      manifestId: 'own-manifest',
      addonOfferId: 'own-offer',
    });
    expect(manager.query.mock.calls[3][1]).toEqual([
      ['order-a'],
      'own-manifest',
    ]);
    expect(manager.query.mock.calls[4][1]).toEqual(['own-offer']);
  });
  it.each(['55P03', '40P01', '40001'])(
    'returns conflict without retry for database error %s',
    async (code) => {
      const manager = fixture();
      manager.query.mockRejectedValueOnce({ code });
      await expect(
        lockShipmentUnitReservations(manager, [scope]),
      ).rejects.toThrow('UNIT_RESERVATION_BUSY');
      expect(manager.query).toHaveBeenCalledTimes(1);
    },
  );
});
