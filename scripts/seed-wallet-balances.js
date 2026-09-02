#!/usr/bin/env node
/**
 * Seed số dư ví (wallets) mẫu cho toàn bộ 5 tài khoản doanh nghiệp
 * (business01..05) và 5 tài khoản tài xế (driver01..05) demo.
 *
 * Khác với seed-test-scenarios.js (tạo ĐƠN HÀNG cho 13 kịch bản), script này
 * chỉ tập trung dựng SỐ DƯ VÍ đa dạng để duyệt/test màn hình ví, đối soát,
 * rút tiền... Có thể chạy độc lập, không phụ thuộc script kia.
 *
 * Yêu cầu trước khi chạy: backend đang chạy, đã có sẵn tài khoản demo
 * (SEED_DEMO_DATA=true đã áp dụng cho iam-service/fleet-service).
 *
 * Chạy: node scripts/seed-wallet-balances.js
 */

const { login, addCodHolding, topUpBalance, topUpDeposit, getWallet, vnd } = require('./lib/vectorApi');

// balance      = số dư khả dụng (doanh nghiệp: giữ tiền PREPAID; tài xế: giữ escrow khi lấy hàng)
// deposit      = tiền ký quỹ (chỉ tài xế; ví depositBalance = 0 sẽ bị loại khỏi điều phối)
// codHolding   = dư nợ COD tài xế đang cầm (chỉ tài xế; >= 5.000.000đ thì tự khoá isCodLocked)
const BUSINESS_WALLETS = {
  business01: { balance: 8_000_000, note: 'số dư khá, đủ giữ tiền PREPAID nhiều đơn' },
  business02: { balance: 3_500_000, note: 'số dư trung bình' },
  business03: { balance: 12_000_000, note: 'số dư cao, khách hàng lớn' },
  business04: { balance: 500_000, note: 'số dư thấp — thử tạo đơn PREPAID giá trị cao để thấy lỗi "không đủ số dư"' },
  business05: { balance: 25_000_000, note: 'số dư rất cao' },
};

const DRIVER_WALLETS = {
  driver01: { balance: 3_000_000, deposit: 2_000_000, note: 'ví bình thường' },
  driver02: { balance: 0, deposit: 2_000_000, note: 'có ký quỹ nhưng balance=0 — dùng để test escrow-hold thất bại khi lấy hàng giá trị cao' },
  driver03: { balance: 3_000_000, deposit: 2_000_000, codHolding: 6_000_000, note: 'bị ép vượt hạn mức COD -> isCodLocked=true, sẽ bị loại khỏi điều phối' },
  driver04: { balance: 5_000_000, deposit: 3_000_000, note: 'ví rủng rỉnh, phù hợp đơn nặng/giá trị cao' },
  driver05: { balance: 1_200_000, deposit: 1_000_000, note: 'ví vừa phải' },
};

(async () => {
  console.log('== Đăng nhập tài khoản demo ==');
  const accounts = {};
  for (const key of Object.keys(BUSINESS_WALLETS)) {
    accounts[key] = await login(`${key}@vector.test`);
  }
  for (const key of Object.keys(DRIVER_WALLETS)) {
    accounts[key] = await login(`${key}@vector.test`);
  }

  console.log('\n== Nạp ví doanh nghiệp ==');
  for (const [key, cfg] of Object.entries(BUSINESS_WALLETS)) {
    const userId = accounts[key].profile.id;
    await topUpBalance(userId, cfg.balance, `${key} (${cfg.note})`);
  }

  console.log('\n== Nạp ví tài xế ==');
  for (const [key, cfg] of Object.entries(DRIVER_WALLETS)) {
    const userId = accounts[key].profile.id;
    if (cfg.deposit) await topUpDeposit(userId, cfg.deposit, `${key}`);
    if (cfg.balance > 0) await topUpBalance(userId, cfg.balance, `${key}`);
    if (cfg.codHolding) await addCodHolding(accounts[key].token, userId, cfg.codHolding, `${key}`);
  }

  console.log('\n== Xác nhận số dư sau khi seed ==');
  console.log('Doanh nghiệp:');
  for (const key of Object.keys(BUSINESS_WALLETS)) {
    const w = await getWallet(accounts[key].token, accounts[key].profile.id);
    console.log(`  ${key}: balance=${vnd(w.balance)}`);
  }
  console.log('Tài xế:');
  for (const key of Object.keys(DRIVER_WALLETS)) {
    const w = await getWallet(accounts[key].token, accounts[key].profile.id);
    console.log(`  ${key}: balance=${vnd(w.balance)} | depositBalance=${vnd(w.depositBalance)} | codHoldingBalance=${vnd(w.codHoldingBalance)} | isCodLocked=${w.isCodLocked}`);
  }

  console.log('\n== HOÀN TẤT ==');
  console.log('Xem lại số dư trên admin-web (http://localhost:3000):');
  console.log('  - Doanh nghiệp: đăng nhập businessNN@vector.test -> /dashboard/wallet');
  console.log('  - Tài xế: đăng nhập admin@vector.com -> /admin/finance -> chọn tài xế tương ứng (driver-app không có trong admin-web vì role DRIVER không được vào /dashboard)');
})().catch((err) => {
  console.error('\n[LỖI]', err.message);
  process.exit(1);
});
