#!/usr/bin/env node
/**
 * Seed dữ liệu test cho các kịch bản đặt đơn -> giao hàng của Vector.
 *
 * Yêu cầu trước khi chạy:
 *  - Backend đang chạy (docker compose up) với SEED_DEMO_DATA=true đã từng
 *    được áp dụng ít nhất 1 lần cho iam-service/fleet-service, để có sẵn:
 *      admin@vector.com / admin
 *      business01..05@vector.test / VectorDemo123!
 *      driver01..05@vector.test / VectorDemo123! (đã có Fleet driver + vehicle)
 *  - api-gateway đang chạy ở GATEWAY_URL (mặc định http://localhost:8080)
 *
 * Chạy: node scripts/seed-test-scenarios.js
 * Kết quả: in ra danh sách order đã tạo + lưu token/ID vào scripts/.seed-output.json
 *          để dùng cho các bước thủ công còn lại (xem TEST_SCENARIOS_GUIDE.md).
 */

const fs = require('fs');
const path = require('path');
const { GATEWAY, login, http, topUpBalance, topUpDeposit } = require('./lib/vectorApi');

function baseContact(overrides = {}) {
  return {
    senderName: 'Kho Vector Q1',
    senderPhone: '0900000001',
    senderAddress: '268 Lý Thường Kiệt, P.14, Q.10, TP.HCM',
    senderLat: 10.7724,
    senderLng: 106.6587,
    receiverName: 'Khách nhận demo',
    receiverPhone: '0900000099',
    receiverAddress: '227 Nguyễn Văn Cừ, P.4, Q.5, TP.HCM',
    receiverLat: 10.7594,
    receiverLng: 106.6822,
    ...overrides,
  };
}

async function createOrder(token, enterpriseId, spec, customerId) {
  const body = {
    enterpriseId,
    // Bắt buộc với MỌI phương thức thanh toán (CreateOrderRequest.customerId
    // là @NotNull) — không chỉ PREPAID như trước đây: COD cũng cần customerId
    // để order-service xác định đúng ví doanh nghiệp nhận remittance lúc giao
    // hàng xong (FleetEventListener#publishDeliveredEvent từ chối publish nếu
    // thiếu, xem "COD order ... has no business wallet owner"). Thiếu trường
    // này thì POST /api/v1/orders trả 400 "Customer IAM user ID is required"
    // ngay từ bước tạo đơn, trước khi kịp chạm tới payment-service.
    customerId,
    paymentMethod: spec.paymentMethod,
    // Không còn codAmount riêng: với đơn COD, số tiền thu hộ = tổng declaredValue
    // của các item bên dưới (gộp codAmount vào declaredValue, 2026-09-03 —
    // xem TEST_SCENARIOS_GUIDE.md).
    serviceType: spec.serviceType || 'STANDARD',
    priorityType: spec.priorityType || 'NORMAL',
    notes: spec.notes,
    contact: baseContact(spec.contactOverrides),
    items: spec.items,
  };
  const res = await http('POST', '/api/v1/orders', { token, body });
  return res.data || res;
}

(async () => {
  console.log(`Gateway: ${GATEWAY}\n`);

  console.log('== 1) Đăng nhập các tài khoản demo ==');
  const admin = await login('admin@vector.com', 'admin');
  const business = await login('business01@vector.test');
  const drivers = {};
  for (const n of [1, 2, 3, 4, 5]) {
    drivers[n] = await login(`driver0${n}@vector.test`);
  }
  const enterpriseId = business.profile.enterpriseProfile?.id;
  if (!enterpriseId) {
    throw new Error('business01 chưa có enterpriseProfile được duyệt (verifyStatus=APPROVED). Kiểm tra lại SEED_DEMO_DATA đã chạy chưa.');
  }
  console.log(`  business01: userId=${business.profile.id} enterpriseId=${enterpriseId}`);
  for (const n of [1, 2, 3, 4, 5]) {
    const d = drivers[n];
    console.log(`  driver0${n}: userId=${d.profile.id} fleetDriverId=${d.profile.driverProfile?.id}`);
  }

  console.log('\n== 2) Nạp ví ==');
  await topUpBalance(business.token, business.profile.id, 8_000_000, 'business01 (giữ tiền PREPAID)');
  for (const n of [1, 3, 4, 5]) {
    const d = drivers[n];
    await topUpDeposit(d.token, d.profile.id, 2_000_000, `driver0${n}`);
    await topUpBalance(d.token, d.profile.id, 3_000_000, `driver0${n}`);
  }
  // driver02: chỉ ký quỹ đủ để KHÔNG bị loại khỏi vòng điều phối, KHÔNG nạp
  // balance -> escrow sẽ fail khi lấy hàng khai giá trị cao (kịch bản 11).
  await topUpDeposit(drivers[2].token, drivers[2].profile.id, 2_000_000, 'driver02 (ký quỹ, KHÔNG nạp balance)');

  console.log('\n== 3) Tạo đơn hàng cho từng kịch bản ==');
  const orders = [];
  const specs = [
    ['1-COD-CASH', {
      paymentMethod: 'COD',
      notes: '[KB1] Giao thành công - COD tiền mặt (tiền thu hộ = tổng declaredValue của item = 400.000đ). Dùng driver-simulator: accept -> lấy hàng -> giao hàng.',
      items: [{ itemName: 'Thùng hàng demo A', length: 30, width: 20, height: 20, weight: 3, quantity: 1, isFragile: false, declaredValue: 400000 }],
    }],
    ['2-COD-QR', {
      paymentMethod: 'COD',
      notes: '[KB2] Giao thành công - COD QR chuyển khoản (tiền thu hộ = tổng declaredValue của item = 400.000đ). Trước khi hoàn tất stop delivery, gọi API tạo QR thu hộ để chuyển sang luồng chuyển khoản thay vì tiền mặt.',
      items: [{ itemName: 'Thùng hàng demo B', length: 30, width: 20, height: 20, weight: 3, quantity: 1, isFragile: false, declaredValue: 400000 }],
    }],
    ['3-PREPAID', {
      paymentMethod: 'PREPAID',
      notes: '[KB3] Giao thành công - Prepaid. Theo dõi paymentStatus HELD -> PAID sau khi giao xong.',
      items: [{ itemName: 'Thùng hàng demo C (trả trước)', length: 25, width: 25, height: 25, weight: 5, quantity: 1, isFragile: false, declaredValue: 600000 }],
    }],
    ['5-CANCEL-BEFORE-PICKUP', {
      paymentMethod: 'PREPAID',
      notes: '[KB5] Hủy TRƯỚC khi lấy hàng. KHÔNG cho tài xế lấy hàng - hủy ngay khi còn CREATED/ASSIGNED để xem hoàn tiền hold.',
      items: [{ itemName: 'Thùng hàng demo D (sẽ hủy sớm)', length: 20, width: 20, height: 20, weight: 2, quantity: 1, isFragile: false, declaredValue: 300000 }],
    }],
    ['6-CANCEL-AFTER-PICKUP', {
      paymentMethod: 'COD',
      notes: '[KB6] Hủy SAU khi lấy hàng. Để tài xế lấy hàng xong (PICKED_UP) rồi mới hủy, quan sát trạng thái chuyển RETURNING.',
      items: [{ itemName: 'Thùng hàng demo E (hủy sau khi lấy)', length: 20, width: 20, height: 20, weight: 2, quantity: 1, isFragile: false, declaredValue: 300000 }],
    }],
    ['7-10-INCIDENT-THEN-CANCEL-BLOCKED', {
      paymentMethod: 'COD',
      notes: '[KB10 rồi KB7] Sau khi tài xế accept + có task, gọi API report-incident (xem hướng dẫn) để đơn chuyển DELAYED, sau đó thử hủy để thấy bị chặn.',
      items: [{ itemName: 'Thùng hàng demo F (sự cố)', length: 20, width: 20, height: 20, weight: 2, quantity: 1, isFragile: false, declaredValue: 300000 }],
    }],
    ['8-REJECT-REDISPATCH', {
      paymentMethod: 'COD',
      notes: '[KB8] Khi manifest được offer cho 1 tài xế trên driver-simulator, bấm Reject để xem hệ thống dispatch lại cho tài xế khác (tối đa 3 lần).',
      items: [{ itemName: 'Thùng hàng demo G', length: 20, width: 20, height: 20, weight: 2, quantity: 1, isFragile: false, declaredValue: 300000 }],
    }],
    ['11-ESCROW-INSUFFICIENT', {
      paymentMethod: 'COD',
      notes: '[KB11] Khai giá trị hàng cao trong khi ví driver02 = 0đ. Cho driver02 accept + lấy đơn này để escrow-hold thất bại (xem order history).',
      items: [{ itemName: 'Thùng hàng demo H (giá trị cao)', length: 40, width: 40, height: 40, weight: 8, quantity: 1, isFragile: true, declaredValue: 3000000 }],
    }],
    ['12A-ADDON-BASE', {
      paymentMethod: 'COD',
      notes: '[KB12 - đơn nền] Cho driver04 accept đơn này trước. Trong lúc đang giao dở, tạo thêm đơn gần đó (xem hướng dẫn KB12B) để kích hoạt add-on offer.',
      items: [{ itemName: 'Thùng hàng demo I', length: 20, width: 20, height: 20, weight: 2, quantity: 1, isFragile: false, declaredValue: 300000 }],
    }],
  ];

  for (const [tag, spec] of specs) {
    // Không có role "customer" riêng trong hệ thống demo -> dùng chính
    // business01 làm người trả tiền PREPAID (ví của họ đã được nạp ở bước 2).
    const order = await createOrder(business.token, enterpriseId, spec, business.profile.id);
    orders.push({ tag, orderCode: order.orderCode, id: order.id });
    console.log(`  [${tag}] orderCode=${order.orderCode}`);
  }

  const output = {
    gateway: GATEWAY,
    admin: { token: admin.token, userId: admin.profile.id },
    business01: { token: business.token, userId: business.profile.id, enterpriseId },
    drivers: Object.fromEntries([1, 2, 3, 4, 5].map((n) => [
      `driver0${n}`,
      { token: drivers[n].token, userId: drivers[n].profile.id, fleetDriverId: drivers[n].profile.driverProfile?.id },
    ])),
    orders,
    generatedAt: new Date().toISOString(),
  };
  const outPath = path.join(__dirname, '.seed-output.json');
  fs.writeFileSync(outPath, JSON.stringify(output, null, 2), 'utf8');

  console.log('\n== HOÀN TẤT ==');
  console.log(`Đã lưu token + ID vào ${outPath} (dùng cho các lệnh thủ công trong TEST_SCENARIOS_GUIDE.md).`);
  console.log('LƯU Ý: access token hết hạn sau ~30 phút, phải chạy lại script nếu hết hạn.');
  console.log('\nCác đơn CHƯA seed sẵn (làm thủ công trực tiếp trong lúc test, xem guide):');
  console.log('  - Kịch bản 4  (đơn nhiều kiện / giao một phần)');
  console.log('  - Kịch bản 9  (không có tài xế nào online)');
  console.log('  - Kịch bản 12B (đơn thứ 2 để kích hoạt add-on offer)');
})().catch((err) => {
  console.error('\n[LỖI]', err.message);
  process.exit(1);
});
