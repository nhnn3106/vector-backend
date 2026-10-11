import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  confirmedPackageDefaults,
  numbersMentioned,
  packageDefaultProblems,
  packageDefaultsOf,
  unconfirmedPackageValues,
} from './package-defaults';

describe('packageDefaultsOf', () => {
  it('chỉ giữ trường quy cách, bỏ giá trị hàng/COD', () => {
    assert.deepEqual(
      packageDefaultsOf({ quantity: 1, lengthCm: '20', widthCm: 15, heightCm: 10, declaredValue: 500000, codAmount: 1 }),
      { quantity: 1, lengthCm: 20, widthCm: 15, heightCm: 10 },
    );
    assert.equal(packageDefaultsOf({}), undefined);
    assert.equal(packageDefaultsOf(null), undefined);
  });
});

describe('packageDefaultProblems', () => {
  it('kiểm như ô trong file', () => {
    assert.deepEqual(packageDefaultProblems({ quantity: 1, weightKg: 2, lengthCm: 20, widthCm: 15, heightCm: 10 }), []);
    assert.equal(packageDefaultProblems({ quantity: 0 }).length, 1);
    assert.equal(packageDefaultProblems({ quantity: 1.5 }).length, 1);
    assert.equal(packageDefaultProblems({ weightKg: 0.05 }).length, 1);
    assert.equal(packageDefaultProblems({ lengthCm: 20, widthCm: 15 }).length, 1);
    assert.equal(packageDefaultProblems({ lengthCm: 20, widthCm: 15, heightCm: 0 }).length, 1);
    assert.equal(packageDefaultProblems({ quantity: Number.NaN }).length, 1);
  });
});

describe('unconfirmedPackageValues — chống AI tự đặt quy cách', () => {
  it('nhận các số người dùng đã nói', () => {
    assert.deepEqual(unconfirmedPackageValues({ quantity: 1, lengthCm: 20, widthCm: 15, heightCm: 10 }, ['tất cả 1 kiện 20x15x10cm']), []);
    assert.deepEqual(unconfirmedPackageValues({ quantity: 1, weightKg: 1.5 }, ['mỗi đơn một kiện, nặng 1,5kg']), []);
    assert.deepEqual(unconfirmedPackageValues({ weightKg: 0.5 }, ['mỗi kiện 500g']), []);
    assert.deepEqual(unconfirmedPackageValues({ itemName: 'Áo thun' }, ['hàng là ao thun nhé']), []);
  });

  it('từ chối số người dùng chưa nói', () => {
    assert.deepEqual(unconfirmedPackageValues({ quantity: 1, weightKg: 2, lengthCm: 20, widthCm: 15, heightCm: 10 }, ['tất cả 1 kiện 20x15x10cm']), ['cân nặng 2']);
    assert.deepEqual(unconfirmedPackageValues({ lengthCm: 30, widthCm: 20, heightCm: 10 }, ['gửi giúp tôi file này']), ['chiều dài 30', 'chiều rộng 20', 'chiều cao 10']);
    assert.deepEqual(unconfirmedPackageValues({ itemName: 'Mỹ phẩm' }, ['1 kiện 20x15x10']), ['tên hàng "Mỹ phẩm"']);
  });

  it('đọc số dạng chữ và số thập phân', () => {
    const numbers = numbersMentioned(['hai kiện, 1,5 kg', '40×30×30']);
    for (const value of [2, 1.5, 40, 30]) assert.ok(numbers.has(value), String(value));
  });
});

describe('confirmedPackageDefaults', () => {
  it('bỏ riêng giá trị model tự thêm, giữ phần người dùng đã nói', () => {
    const result = confirmedPackageDefaults(
      { quantity: 1, lengthCm: 20, widthCm: 15, heightCm: 10, weightKg: 2, itemName: 'Quần áo' },
      ['Tất cả mỗi đơn 1 kiện, kích thước 20x15x10cm.'],
    );
    assert.deepEqual(result.pkg, { quantity: 1, lengthCm: 20, widthCm: 15, heightCm: 10 });
    assert.deepEqual(result.dropped, ['cân nặng 2', 'tên hàng "Quần áo"']);
  });

  it('số người dùng chưa nói ở bất kỳ đâu thì bỏ', () => {
    assert.deepEqual(confirmedPackageDefaults({ weightKg: 3 }, ['1 kiện 20x15x10']).dropped, ['cân nặng 3']);
  });

  it('kích thước thiếu một chiều đã nói thì bỏ cả bộ', () => {
    const result = confirmedPackageDefaults({ lengthCm: 20, widthCm: 15, heightCm: 12 }, ['20x15x10']);
    assert.equal(result.pkg, undefined);
    assert.deepEqual(result.dropped, ['chiều cao 12']);
  });
});
