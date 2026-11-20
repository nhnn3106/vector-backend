import {
  CLOSED_MANIFEST_STATUSES,
  LIVE_MANIFEST_STATUSES,
  ManifestStatus,
  RUNNING_MANIFEST_STATUSES,
  StopStatus,
  TERMINAL_STOP_STATUSES,
  isTerminalStop,
  toSqlInList,
} from './statuses';

describe('statuses', () => {
  it('giá trị chuỗi khớp tên khoá (đang lưu DB)', () => {
    for (const enumObj of [ManifestStatus, StopStatus]) {
      for (const [k, v] of Object.entries(enumObj)) expect(v).toBe(k);
    }
  });

  it('các nhóm trạng thái chuyến', () => {
    expect([...LIVE_MANIFEST_STATUSES]).toEqual([
      'OFFERED',
      'ASSIGNED',
      'IN_PROGRESS',
    ]);
    expect([...RUNNING_MANIFEST_STATUSES]).toEqual(['ASSIGNED', 'IN_PROGRESS']);
    expect([...CLOSED_MANIFEST_STATUSES]).toEqual(['COMPLETED', 'CANCELED']);
  });

  it('isTerminalStop', () => {
    expect([...TERMINAL_STOP_STATUSES]).toEqual([
      'SUCCESS',
      'COMPLETED',
      'FAILED',
      'CANCELED',
    ]);
    for (const s of ['SUCCESS', 'COMPLETED', 'FAILED', 'CANCELED'])
      expect(isTerminalStop(s)).toBe(true);
    for (const s of ['PENDING', 'IN_PROGRESS', 'ARRIVED', '', null, undefined])
      expect(isTerminalStop(s)).toBe(false);
  });
});

describe('toSqlInList', () => {
  it('nối hằng thành danh sách SQL', () => {
    expect(toSqlInList(RUNNING_MANIFEST_STATUSES)).toBe("'ASSIGNED', 'IN_PROGRESS'");
  });
});
