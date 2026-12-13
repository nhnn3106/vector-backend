import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { parseImportRows } from './order-import';

// File thật của lượt test 11/10 (T5 F2): không có cột Số kiện / Dài / Rộng / Cao.
const HEADER_WITHOUT_PACKAGE = ['Tên người nhận', 'SĐT người nhận', 'Địa chỉ giao hàng', 'Tên hàng', 'Cân nặng (kg)', 'Giá trị khai báo', 'Thanh toán'];
const ROWS_WITHOUT_PACKAGE = [
  HEADER_WITHOUT_PACKAGE,
  ['Nguyễn Văn An', '0912345678', '45 Lê Lợi, Quận 1, TP. Hồ Chí Minh', 'Áo thun', '0.5', '150000', 'COD'],
  ['Trần Thị Bình', '0987654321', '12 Nguyễn Huệ, Quận 1, TP. Hồ Chí Minh', 'Quần jean', '0.8', '200000', 'VÍ'],
];

const PACKAGE = { quantity: 1, lengthCm: 20, widthCm: 15, heightCm: 10 };

describe('parseImportRows — quy cách chung (OBS-7)', () => {
  it('không có quy cách chung thì vẫn báo thiếu cột như cũ và nêu các cột kiện cần hỏi', () => {
    const parsed = parseImportRows(ROWS_WITHOUT_PACKAGE);

    assert.equal(parsed.orders.length, 0);
    assert.match(parsed.fileErrors[0], /thiếu cột bắt buộc/);
    assert.deepEqual(parsed.missingPackageFields, ['Số kiện', 'Kích thước']);
  });

  it('có quy cách chung thì file thiếu 4 cột vẫn thành đơn, đúng quy cách và có cảnh báo', () => {
    const parsed = parseImportRows(ROWS_WITHOUT_PACKAGE, { defaults: { package: PACKAGE } });

    assert.deepEqual(parsed.fileErrors, []);
    assert.equal(parsed.orders.length, 2);
    for (const order of parsed.orders) {
      assert.deepEqual(order.errors, []);
      const [item] = order.items;
      assert.equal(item.quantity, 1);
      assert.deepEqual([item.length, item.width, item.height], [20, 15, 10]);
      assert.deepEqual(item.defaulted, ['quantity', 'dimensions']);
      assert.ok(order.warnings.some((warning) => warning.includes('quy cách chung: 1 kiện, 20×15×10 cm')));
    }
    // Cân nặng, tên hàng, giá trị hàng vẫn lấy từ file.
    assert.equal(parsed.orders[0].items[0].weight, 0.5);
    assert.equal(parsed.orders[0].items[0].itemName, 'Áo thun');
    assert.equal(parsed.orders[0].items[0].declaredValue, 150000);
    assert.ok(parsed.notices.some((notice) => notice.includes('Áp quy cách chung cho 2/2 đơn')));
  });

  it('ô trống được bù, ô có giá trị trong file giữ nguyên', () => {
    const rows = [
      ['Tên người nhận', 'SĐT người nhận', 'Địa chỉ giao hàng', 'Tên hàng', 'Số kiện', 'Cân nặng', 'Kích thước', 'Giá trị khai báo', 'Thanh toán'],
      ['Nguyễn Văn An', '0912345678', '45 Lê Lợi, Quận 1', 'Áo', '3', '', '40x30x30', '100000', 'COD'],
      ['Trần Thị Bình', '0987654321', '12 Nguyễn Huệ, Quận 1', 'Quần', '', '1,2', '', '100000', 'COD'],
    ];

    const parsed = parseImportRows(rows, { defaults: { package: { ...PACKAGE, weightKg: 2 } } });

    const [first, second] = parsed.orders.map((order) => order.items[0]);
    assert.equal(first.quantity, 3);
    assert.deepEqual([first.length, first.width, first.height], [40, 30, 30]);
    assert.equal(first.weight, 2);
    assert.deepEqual(first.defaulted, ['weight']);
    assert.equal(second.quantity, 1);
    assert.equal(second.weight, 1.2);
    assert.deepEqual([second.length, second.width, second.height], [20, 15, 10]);
    assert.deepEqual(second.defaulted, ['quantity', 'dimensions']);
    assert.ok(parsed.notices.some((notice) => notice.includes('2/2 đơn')));
  });

  it('không trộn một chiều của file với kích thước chung', () => {
    const rows = [
      ['Tên người nhận', 'SĐT người nhận', 'Địa chỉ giao hàng', 'Tên hàng', 'Số kiện', 'Cân nặng', 'Dài', 'Rộng', 'Cao', 'Thanh toán'],
      ['Nguyễn Văn An', '0912345678', '45 Lê Lợi, Quận 1', 'Áo', '1', '1', '50', '', '', 'COD'],
    ];

    const parsed = parseImportRows(rows, { defaults: { package: PACKAGE } });

    assert.equal(parsed.orders[0].items.length, 0);
    assert.ok(parsed.orders[0].errors.some((message) => message.includes('Chiều rộng')));
  });

  it('dòng đủ dữ liệu thì không bị gắn nhãn quy cách chung', () => {
    const rows = [
      ['Tên người nhận', 'SĐT người nhận', 'Địa chỉ giao hàng', 'Tên hàng', 'Số kiện', 'Cân nặng', 'Kích thước', 'Giá trị khai báo', 'Thanh toán'],
      ['Nguyễn Văn An', '0912345678', '45 Lê Lợi, Quận 1', 'Áo', '2', '1', '30x20x10', '100000', 'COD'],
    ];

    const parsed = parseImportRows(rows, { defaults: { package: PACKAGE } });

    assert.equal(parsed.orders[0].items[0].defaulted, undefined);
    assert.deepEqual(parsed.orders[0].warnings, []);
    assert.ok(!parsed.notices.some((notice) => notice.includes('quy cách chung')));
  });
});

describe('parseImportRows — giá khai bắt buộc + "Đã thanh toán"', () => {
  const HEADER = ['Tên người nhận', 'SĐT người nhận', 'Địa chỉ giao hàng', 'Tên hàng', 'Số kiện', 'Cân nặng', 'Kích thước', 'Giá trị khai báo', 'Đã thanh toán tiền hàng', 'Thanh toán'];
  const row = (declared: string, paid: string) =>
    ['Nguyễn Văn An', '0912345678', '45 Lê Lợi, Quận 1', 'Áo', '2', '1', '30x20x10', declared, paid, 'VÍ'];

  for (const declared of ['', '0', '-5', 'abc']) {
    it(`giá khai "${declared}" bị chặn`, () => {
      const parsed = parseImportRows([HEADER, row(declared, '')]);
      assert.equal(parsed.orders[0].items.length, 0);
      assert.ok(parsed.orders[0].errors.some((message) => message.includes('Giá trị khai báo')));
    });
  }

  it('1đ hợp lệ; mặc định chưa thanh toán (tài xế thu)', () => {
    const parsed = parseImportRows([HEADER, row('1', '')]);
    assert.equal(parsed.orders[0].items[0].declaredValue, 1);
    assert.equal(parsed.orders[0].items[0].goodsPaid, false);
  });

  it('"Có" = đã thanh toán, "Không" = chưa, giá trị lạ bị chặn', () => {
    assert.equal(parseImportRows([HEADER, row('150000', 'Có')]).orders[0].items[0].goodsPaid, true);
    assert.equal(parseImportRows([HEADER, row('150000', 'Không')]).orders[0].items[0].goodsPaid, false);
    const bad = parseImportRows([HEADER, row('150000', 'chắc rồi')]);
    assert.equal(bad.orders[0].items.length, 0);
    assert.ok(bad.orders[0].errors.some((message) => message.includes('Đã thanh toán')));
  });
});
