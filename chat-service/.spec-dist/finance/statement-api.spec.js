"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = require("node:test");
const assert = require("node:assert/strict");
const statement_api_1 = require("./statement-api");
(0, node_test_1.describe)('formatVietnamTime', () => {
    (0, node_test_1.it)('đổi giờ UTC payment-service trả (hậu tố Z) sang giờ Việt Nam', () => {
        assert.equal((0, statement_api_1.formatVietnamTime)('2026-10-11T15:16:45.925Z'), '2026-10-11 22:16');
        assert.equal((0, statement_api_1.formatVietnamTime)('2026-10-11T18:30:00.000Z'), '2026-10-12 01:30');
    });
    (0, node_test_1.it)('không có giá trị thì trả undefined', () => {
        assert.equal((0, statement_api_1.formatVietnamTime)(null), undefined);
        assert.equal((0, statement_api_1.formatVietnamTime)(undefined), undefined);
    });
});
