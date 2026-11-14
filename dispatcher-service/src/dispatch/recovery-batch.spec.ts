import { OrderInputDto } from './dto/dispatch.dto';
import { RecoveryAttemptMeta, recoveryBackoffMs, selectRecoveryBatch } from './recovery-batch';

const OPTIONS = { maxOrders: 2, baseBackoffMs: 20_000, maxBackoffMs: 300_000 };
const NOW = new Date('2026-11-10T15:00:00Z');
const point = { lat: 10.78, lng: 106.7 };

function unit(id: string, parent?: string, serviceType: 'STANDARD' | 'EXPRESS' = 'STANDARD'): OrderInputDto {
  return { orderId: id, parentOrderId: parent, pickup: point, delivery: point, serviceType } as OrderInputDto;
}

function meta(attempts: number, secondsAgo: number | null, createdMinutesAgo = 10): RecoveryAttemptMeta {
  return {
    attempts,
    lastAttemptAt: secondsAgo === null ? null : new Date(NOW.getTime() - secondsAgo * 1000),
    createdAt: new Date(NOW.getTime() - createdMinutesAgo * 60_000),
  };
}

describe('recovery batch (giới hạn điều phối lại)', () => {
  it('lùi dần 20 s, 40 s, 80 s ... tới trần 5 phút', () => {
    expect(recoveryBackoffMs(0, OPTIONS)).toBe(0);
    expect(recoveryBackoffMs(1, OPTIONS)).toBe(20_000);
    expect(recoveryBackoffMs(3, OPTIONS)).toBe(80_000);
    expect(recoveryBackoffMs(64_275, OPTIONS)).toBe(300_000);
  });

  it('bỏ qua đơn đang trong khoảng chờ, giữ đơn đã hết khoảng chờ', () => {
    const m = new Map([['a', meta(3, 30)], ['b', meta(3, 90)]]);
    const r = selectRecoveryBatch([unit('a'), unit('b')], m, NOW, OPTIONS);
    expect(r.selected.map((o) => o.orderId)).toEqual(['b']);
    expect(r.deferred).toBe(1);
  });

  it('có tài xế vừa sẵn sàng thì không áp khoảng chờ', () => {
    const m = new Map([['a', meta(10, 5)]]);
    expect(selectRecoveryBatch([unit('a')], m, NOW, OPTIONS, true).selected).toHaveLength(1);
  });

  it('tối đa N đơn cha mỗi lượt, giữ đủ kiện của một đơn, ưu tiên đơn mới rồi EXPRESS rồi đơn cũ', () => {
    const m = new Map([
      ['old', meta(2, 600, 60)],
      ['express', meta(2, 600, 5)],
      ['fresh', meta(0, null, 1)],
    ]);
    const orders = [unit('old'), unit('express', undefined, 'EXPRESS'), unit('f1', 'fresh'), unit('f2', 'fresh')];
    const r = selectRecoveryBatch(orders, m, NOW, OPTIONS);
    expect(r.selected.map((o) => o.orderId)).toEqual(['express', 'f1', 'f2']);
    expect(r.capped).toBe(1);
  });

  it('đơn chưa có bản ghi dispatcher_orders vẫn được điều phối', () => {
    expect(selectRecoveryBatch([unit('x')], new Map(), NOW, OPTIONS).selected).toHaveLength(1);
  });
});
