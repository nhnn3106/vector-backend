import { DataSource } from 'typeorm';
import { StopStatusEventOutboxService } from '../dispatch/stop-status-event-outbox.service';
import { readContractSample, shapeDiff } from './contract-samples';

/**
 * Hợp đồng bên PHÁT của dispatcher-service cho task.status.changed. Chạy chính
 * StopStatusEventOutboxService.transition với DataSource giả, bắt payload ghi vào
 * outbox rồi so với mẫu contracts/events/task.status.changed.json. Bên nhận
 * (order-service) có TaskStatusChangedContractTest đọc cùng mẫu.
 */
const FAILED_INPUT = {
  status: 'FAILED',
  notes: 'Khong lien lac duoc nguoi nhan',
  evidenceImageUrl: 'https://example.test/evidence/1.jpg',
  failureReason: 'RECIPIENT_UNREACHABLE',
};
// missingUnitIds/missingReason chỉ có khi hoàn tất điểm dừng mà thiếu kiện.
const SHORT_DELIVERY_INPUT = {
  status: 'COMPLETED',
  notes: 'Nguoi nhan dem thieu 1 kien',
  evidenceImageUrl: 'https://example.test/evidence/2.jpg',
  missingUnitIds: ['77777777-7777-4777-8777-777777777777'],
  missingReason: 'MISSING_ON_ARRIVAL',
};

describe('task.status.changed contract (publisher)', () => {
  const sample = readContractSample('task.status.changed');

  /** Mẫu gộp 2 tình huống: giao thất bại + giao thiếu kiện (field riêng của từng loại). */
  async function combinedPayload(): Promise<Record<string, any>> {
    const failed = await publishedPayload();
    const short = await publishedPayload(SHORT_DELIVERY_INPUT);
    return { ...failed, missingUnitIds: short.missingUnitIds, missingReason: short.missingReason };
  }

  async function publishedPayload(input: Record<string, any> = FAILED_INPUT): Promise<Record<string, any>> {
    const stop: any = {
      id: '99999999-9999-4999-8999-999999999999',
      orderId: '11111111-1111-4111-8111-111111111111',
      manifestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      shipmentUnitIds: ['66666666-6666-4666-8666-666666666666', '77777777-7777-4777-8777-777777777777'],
      stopType: 'DELIVERY',
      status: 'ARRIVED',
      // Đã chờ quá lâu để qua kiểm tra thời gian chờ tối thiểu trước khi báo giao thất bại.
      actualArrivalAt: new Date(Date.now() - 3_600_000),
      plannedEtaAt: new Date('2026-11-20T09:00:00.000Z'),
    };
    const manifest: any = {
      id: stop.manifestId,
      driverId: '22222222-2222-4222-8222-222222222222',
    };
    const queries: Array<{ sql: string; params: any[] }> = [];
    const manager: any = {
      findOne: jest.fn(async (entity: any) =>
        entity?.name === 'Manifest' ? manifest : stop,
      ),
      save: jest.fn(async (_entity: any, value: any) => value),
      query: jest.fn(async (sql: string, params: any[]) => {
        queries.push({ sql, params });
        return [];
      }),
    };
    const dataSource = {
      transaction: async (work: (m: any) => Promise<unknown>) => work(manager),
    } as unknown as DataSource;
    const service = new StopStatusEventOutboxService(dataSource);
    // Điểm RETURN không thuộc hợp đồng event này; bỏ qua để khỏi dựng thêm dữ liệu.
    jest
      .spyOn(service as any, 'appendReturnStop')
      .mockResolvedValue(undefined);

    await service.transition({ stopId: stop.id, ...input } as any);

    const insert = queries.find((q) =>
      q.sql.includes('INSERT INTO stop_status_event_outbox'),
    );
    expect(insert).toBeDefined();
    return JSON.parse(insert!.params[2]);
  }

  it('phát ra đúng tập field và kiểu như mẫu', async () => {
    const payload = await combinedPayload();

    expect(shapeDiff('task.status.changed', sample, payload)).toEqual([]);
  });

  it('không có field nào của mẫu bị null', async () => {
    const payload = await combinedPayload();

    for (const key of Object.keys(sample)) {
      expect({ key, value: payload[key] }).not.toEqual({ key, value: null });
    }
  });

  it('ghi eventType đúng routing key và thời gian dạng chuỗi ISO', async () => {
    const payload = await publishedPayload();

    expect(payload.eventType).toBe('task.status.changed');
    expect(payload.taskType).toBe('DELIVERY');
    expect(payload.previousStatus).toBe('ARRIVED');
    expect(payload.newStatus).toBe('FAILED');
    expect(typeof payload.timestamp).toBe('string');
    expect(new Date(payload.timestamp).toISOString()).toBe(payload.timestamp);
    expect(payload.plannedEtaAt).toBe('2026-11-20T09:00:00.000Z');
  });

  it('giao thiếu: phát đúng kiện thiếu và lý do', async () => {
    const payload = await publishedPayload(SHORT_DELIVERY_INPUT);

    expect(payload.missingUnitIds).toEqual(['77777777-7777-4777-8777-777777777777']);
    expect(payload.missingReason).toBe('MISSING_ON_ARRIVAL');
  });
});
