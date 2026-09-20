/**
 * Helper dùng chung cho các script seed data của Vector, gọi thẳng qua
 * api-gateway bằng fetch có sẵn của Node (không cần cài thêm gói nào).
 */

const GATEWAY = process.env.GATEWAY_URL || 'http://localhost:8080';
const SEPAY_KEY = process.env.SEPAY_WEBHOOK_API_KEY;
const DEMO_PASSWORD = 'VectorDemo123!';

function vnd(n) {
  return Number(n).toLocaleString('vi-VN') + 'đ';
}

async function http(method, urlPath, { token, body, headers } = {}) {
  const res = await fetch(`${GATEWAY}${urlPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  if (!res.ok) {
    throw new Error(`${method} ${urlPath} -> HTTP ${res.status}: ${typeof json === 'string' ? json : JSON.stringify(json)}`);
  }
  return json;
}

async function login(username, password = DEMO_PASSWORD) {
  const res = await http('POST', '/v1/auth/login', { body: { username, password } });
  const token = res?.data?.accessToken;
  if (!token) throw new Error(`Đăng nhập thất bại cho ${username}: ${JSON.stringify(res)}`);
  const me = await http('GET', '/v1/auth/me', { token });
  return { token, profile: me.data, email: username };
}

function buildSepayWebhookPayload(content, amount, id = `SEED-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`) {
  return {
    id,
    gateway: 'SeedScript',
    transactionDate: new Date().toISOString(),
    accountNumber: '0000000000',
    transferAmount: amount,
    content,
    // Sepay's current contract sends the direction as "in"/"out". A numeric
    // value is accepted by JSON/Jackson as text but is intentionally ignored
    // by SepayWebhookController, so the seed must use the real provider shape.
    transferType: 'in',
    accumulated: 0,
  };
}

function validateSepayWebhookPayload(payload) {
  if (!payload || payload.transferType !== 'in') {
    throw new Error('Sepay fixture requires transferType="in".');
  }
  if (!payload.id || !payload.content || !Number.isFinite(payload.transferAmount) || payload.transferAmount <= 0) {
    throw new Error('Sepay fixture requires id, content, and a positive transferAmount.');
  }
  return payload;
}

function assertSepayWebhookProcessed(result) {
  if (typeof result !== 'string' || !result.endsWith('Processed')) {
    throw new Error(`Sepay webhook was not processed: ${JSON.stringify(result)}`);
  }
  return result;
}

async function sepayWebhook(content, amount) {
  if (!SEPAY_KEY) {
    throw new Error('SEPAY_WEBHOOK_API_KEY is required for the local Sepay fixture.');
  }
  const result = await http('POST', '/api/v1/payments/sepay-webhook', {
    body: validateSepayWebhookPayload(buildSepayWebhookPayload(content, amount)),
    headers: { 'X-Sepay-Api-Key': SEPAY_KEY },
  });
  return assertSepayWebhookProcessed(result);
}

/**
 * Nạp số dư khả dụng (balance) — dùng để giữ tiền PREPAID hoặc rút/chi tiêu.
 *
 * Không tự ghép "VEC NAP {userId}" nữa: webhook giờ tra userId qua mã ngắn do
 * payment-service phát hành (xem WalletService#generateDepositCode), nên phải
 * xin QR thật qua API (cần token của chính user đó hoặc back-office) rồi lấy
 * đúng transferContent từ đấy.
 */
async function topUpBalance(token, userId, amount, label) {
  const qr = await http('GET', `/api/v1/wallets/deposit/qr/${userId}?amount=${amount}`, { token });
  const content = (qr.data || qr).transferContent;
  await sepayWebhook(content, amount);
  console.log(`  [+] balance +${vnd(amount)} cho ${label}`);
}

/** Nạp ký quỹ (depositBalance) — điều kiện để tài xế không bị loại khỏi điều phối. */
async function topUpDeposit(token, userId, amount, label) {
  const qr = await http('GET', `/api/v1/wallets/collateral/qr/${userId}?amount=${amount}`, { token });
  const content = (qr.data || qr).transferContent;
  await sepayWebhook(content, amount);
  console.log(`  [+] depositBalance +${vnd(amount)} cho ${label}`);
}

async function getWallet(token, userId) {
  const res = await http('GET', `/api/v1/wallets/user/${userId}`, { token });
  return res.data || res;
}

module.exports = {
  GATEWAY, DEMO_PASSWORD, vnd, http, login, sepayWebhook,
  buildSepayWebhookPayload, validateSepayWebhookPayload, assertSepayWebhookProcessed,
  topUpBalance, topUpDeposit, getWallet,
};
