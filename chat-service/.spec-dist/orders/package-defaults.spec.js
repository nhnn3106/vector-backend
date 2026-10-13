"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = require("node:test");
const assert = require("node:assert/strict");
const package_defaults_1 = require("./package-defaults");
(0, node_test_1.describe)('packageDefaultsOf', () => {
    (0, node_test_1.it)('chỉ giữ trường quy cách, bỏ giá trị hàng/COD', () => {
        assert.deepEqual((0, package_defaults_1.packageDefaultsOf)({ quantity: 1, lengthCm: '20', widthCm: 15, heightCm: 10, declaredValue: 500000, codAmount: 1 }), { quantity: 1, lengthCm: 20, widthCm: 15, heightCm: 10 });
        assert.equal((0, package_defaults_1.packageDefaultsOf)({}), undefined);
        assert.equal((0, package_defaults_1.packageDefaultsOf)(null), undefined);
    });
});
(0, node_test_1.describe)('packageDefaultProblems', () => {
    (0, node_test_1.it)('kiểm như ô trong file', () => {
        assert.deepEqual((0, package_defaults_1.packageDefaultProblems)({ quantity: 1, weightKg: 2, lengthCm: 20, widthCm: 15, heightCm: 10 }), []);
        assert.equal((0, package_defaults_1.packageDefaultProblems)({ quantity: 0 }).length, 1);
        assert.equal((0, package_defaults_1.packageDefaultProblems)({ quantity: 1.5 }).length, 1);
        assert.equal((0, package_defaults_1.packageDefaultProblems)({ weightKg: 0.05 }).length, 1);
        assert.equal((0, package_defaults_1.packageDefaultProblems)({ lengthCm: 20, widthCm: 15 }).length, 1);
        assert.equal((0, package_defaults_1.packageDefaultProblems)({ lengthCm: 20, widthCm: 15, heightCm: 0 }).length, 1);
        assert.equal((0, package_defaults_1.packageDefaultProblems)({ quantity: Number.NaN }).length, 1);
    });
});
(0, node_test_1.describe)('unconfirmedPackageValues — chống AI tự đặt quy cách', () => {
    (0, node_test_1.it)('nhận các số người dùng đã nói', () => {
        assert.deepEqual((0, package_defaults_1.unconfirmedPackageValues)({ quantity: 1, lengthCm: 20, widthCm: 15, heightCm: 10 }, ['tất cả 1 kiện 20x15x10cm']), []);
        assert.deepEqual((0, package_defaults_1.unconfirmedPackageValues)({ quantity: 1, weightKg: 1.5 }, ['mỗi đơn một kiện, nặng 1,5kg']), []);
        assert.deepEqual((0, package_defaults_1.unconfirmedPackageValues)({ weightKg: 0.5 }, ['mỗi kiện 500g']), []);
        assert.deepEqual((0, package_defaults_1.unconfirmedPackageValues)({ itemName: 'Áo thun' }, ['hàng là ao thun nhé']), []);
    });
    (0, node_test_1.it)('từ chối số người dùng chưa nói', () => {
        assert.deepEqual((0, package_defaults_1.unconfirmedPackageValues)({ quantity: 1, weightKg: 2, lengthCm: 20, widthCm: 15, heightCm: 10 }, ['tất cả 1 kiện 20x15x10cm']), ['cân nặng 2']);
        assert.deepEqual((0, package_defaults_1.unconfirmedPackageValues)({ lengthCm: 30, widthCm: 20, heightCm: 10 }, ['gửi giúp tôi file này']), ['chiều dài 30', 'chiều rộng 20', 'chiều cao 10']);
        assert.deepEqual((0, package_defaults_1.unconfirmedPackageValues)({ itemName: 'Mỹ phẩm' }, ['1 kiện 20x15x10']), ['tên hàng "Mỹ phẩm"']);
    });
    (0, node_test_1.it)('đọc số dạng chữ và số thập phân', () => {
        const numbers = (0, package_defaults_1.numbersMentioned)(['hai kiện, 1,5 kg', '40×30×30']);
        for (const value of [2, 1.5, 40, 30])
            assert.ok(numbers.has(value), String(value));
    });
});
(0, node_test_1.describe)('confirmedPackageDefaults', () => {
    (0, node_test_1.it)('bỏ riêng giá trị model tự thêm, giữ phần người dùng đã nói', () => {
        const result = (0, package_defaults_1.confirmedPackageDefaults)({ quantity: 1, lengthCm: 20, widthCm: 15, heightCm: 10, weightKg: 2, itemName: 'Quần áo' }, ['Tất cả mỗi đơn 1 kiện, kích thước 20x15x10cm.']);
        assert.deepEqual(result.pkg, { quantity: 1, lengthCm: 20, widthCm: 15, heightCm: 10 });
        assert.deepEqual(result.dropped, ['cân nặng 2', 'tên hàng "Quần áo"']);
    });
    (0, node_test_1.it)('số người dùng chưa nói ở bất kỳ đâu thì bỏ', () => {
        assert.deepEqual((0, package_defaults_1.confirmedPackageDefaults)({ weightKg: 3 }, ['1 kiện 20x15x10']).dropped, ['cân nặng 3']);
    });
    (0, node_test_1.it)('kích thước thiếu một chiều đã nói thì bỏ cả bộ', () => {
        const result = (0, package_defaults_1.confirmedPackageDefaults)({ lengthCm: 20, widthCm: 15, heightCm: 12 }, ['20x15x10']);
        assert.equal(result.pkg, undefined);
        assert.deepEqual(result.dropped, ['chiều cao 12']);
    });
});
