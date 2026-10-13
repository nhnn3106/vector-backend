import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { formatVietnamTime } from './statement-api';

describe('formatVietnamTime', () => {
  it('đổi giờ UTC payment-service trả (hậu tố Z) sang giờ Việt Nam', () => {
    // Lệnh rút tạo lúc 22:16 giờ VN — trước đây AI đọc thành 15:16.
    assert.equal(formatVietnamTime('2026-10-11T15:16:45.925Z'), '2026-10-11 22:16');
    assert.equal(formatVietnamTime('2026-10-11T18:30:00.000Z'), '2026-10-12 01:30');
  });

  it('không có giá trị thì trả undefined', () => {
    assert.equal(formatVietnamTime(null), undefined);
    assert.equal(formatVietnamTime(undefined), undefined);
  });
});
