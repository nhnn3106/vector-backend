import { ApiCaller, call, dataOf, getAvailableBalance, messageOf } from '../orders/order-api';
import { foldVietnamese } from '../orders/order-import';
import { parseVndAmount } from './vnd-amount';

/**
 * Lệnh rút tiền do trợ lý soạn. AI chỉ soạn nháp; người dùng phải gõ lại đúng
 * số tiền và bấm nút trên thẻ thì mới gọi `POST /api/v1/wallets/withdrawals`
 * (payment-service kiểm lại mọi điều kiện và khoá chống bấm liên tục).
 *
 * payment-service chưa nhận Idempotency-Key cho lệnh rút, nên chống tạo trùng
 * bằng cách ghi lại các lệnh đã có trước khi gửi: lần gửi chưa rõ kết quả thì
 * lần xác nhận sau tìm lệnh MỚI cùng số tiền, cùng tài khoản trước khi gửi lại.
 * Quy tắc "mỗi lúc chỉ một lệnh chờ duyệt" của payment-service là lớp chặn thứ hai.
 */

const paymentServiceUrl = () => process.env.PAYMENT_SERVICE_URL || 'http://localhost:8084';

/** Giống app.withdrawal.* của payment-service (cùng tên biến môi trường). */
export const withdrawalMinAmount = () => Number(process.env.WITHDRAWAL_MIN_AMOUNT || 50_000);
export const withdrawalFee = () => Number(process.env.WITHDRAWAL_FEE || 5_500);

export class WithdrawalDraftError extends Error {}

export class WithdrawalClarification extends Error {
  constructor(
    readonly question: string,
    readonly options: { bank: string; accountEnding: string; isDefault: boolean }[],
  ) {
    super(question);
  }
}

type BankAccount = {
  id: number;
  bankCode: string;
  bankName: string;
  accountNumber: string;
  accountHolder: string;
  isDefault: boolean;
};

type Withdrawal = {
  id: number;
  requestCode: string;
  amount: number;
  feeAmount: number;
  netAmount: number;
  status: string;
  accountNumber: string;
  bankName: string;
};

export type WithdrawalDraft = {
  amount: number;
  fee: number;
  netAmount: number;
  bankAccount: { id: number; bankCode: string; bankName: string; accountEnding: string; holder: string };
  /** Lần gửi gần nhất: id các lệnh đã có trước khi gửi, để nhận ra lệnh mới nếu kết quả chưa rõ. */
  attempt?: { status: 'SENDING' | 'UNKNOWN'; knownIds: number[]; startedAt: string };
};

export type WithdrawalResult = {
  requestCode: string;
  amount: number;
  feeAmount: number;
  netAmount: number;
  status: string;
};

const ending = (accountNumber: string) => accountNumber.replace(/\s/g, '').slice(-4);

const toBankAccount = (item: any): BankAccount => ({
  id: Number(item.id),
  bankCode: String(item.bankCode ?? ''),
  bankName: String(item.bankName ?? item.bankCode ?? ''),
  accountNumber: String(item.accountNumber ?? ''),
  accountHolder: String(item.accountHolder ?? ''),
  isDefault: !!(item.isDefault ?? item.default),
});

const toWithdrawal = (item: any): Withdrawal => ({
  id: Number(item.id),
  requestCode: String(item.requestCode ?? ''),
  amount: Number(item.amount ?? 0),
  feeAmount: Number(item.feeAmount ?? 0),
  netAmount: Number(item.netAmount ?? 0),
  status: String(item.status ?? ''),
  accountNumber: String(item.accountNumber ?? ''),
  bankName: String(item.bankName ?? ''),
});

async function getBankAccounts(caller: ApiCaller): Promise<BankAccount[] | null> {
  const result = await call(`${paymentServiceUrl()}/api/v1/wallets/bank-accounts`, caller);
  if (result.status !== 200) return null;
  const items = dataOf(result.body);
  return (Array.isArray(items) ? items : []).map(toBankAccount);
}

async function getMyWithdrawals(caller: ApiCaller): Promise<Withdrawal[] | null> {
  const result = await call(`${paymentServiceUrl()}/api/v1/wallets/withdrawals`, caller);
  if (result.status !== 200) return null;
  const items = dataOf(result.body);
  return (Array.isArray(items) ? items : []).map(toWithdrawal);
}

const optionOf = (account: BankAccount) => ({
  bank: account.bankName || account.bankCode,
  accountEnding: ending(account.accountNumber),
  isDefault: account.isDefault,
});

/** Chọn tài khoản nhận theo gợi ý của người dùng ("MB", "đuôi 6789", "Vietcombank"...). */
function pickBankAccount(accounts: BankAccount[], hint: string): BankAccount {
  const query = foldVietnamese(hint).replace(/\s+/g, ' ').trim();
  if (query) {
    const digits = hint.replace(/\D/g, '');
    const matches = accounts.filter((account) => {
      if (digits.length >= 3 && account.accountNumber.replace(/\D/g, '').endsWith(digits)) return true;
      const code = foldVietnamese(account.bankCode);
      const name = foldVietnamese(account.bankName);
      return (!!code && query.split(' ').includes(code)) || (!!name && (name.includes(query) || query.includes(name)));
    });
    if (matches.length === 1) return matches[0];
    throw new WithdrawalClarification(
      matches.length
        ? `Có ${matches.length} tài khoản khớp "${hint}". Bạn muốn nhận tiền vào tài khoản nào?`
        : `Không có tài khoản ngân hàng nào khớp "${hint}". Bạn muốn nhận tiền vào tài khoản nào?`,
      (matches.length ? matches : accounts).map(optionOf),
    );
  }
  if (accounts.length === 1) return accounts[0];
  const preferred = accounts.find((account) => account.isDefault);
  if (preferred) return preferred;
  throw new WithdrawalClarification('Bạn có nhiều tài khoản ngân hàng. Bạn muốn nhận tiền vào tài khoản nào?', accounts.map(optionOf));
}

/** Kiểm tra trước và soạn nháp. Lỗi chắc chắn (dưới mức tối thiểu, đang có lệnh chờ...) thì không soạn thẻ. */
export async function draftWithdrawal(
  caller: ApiCaller,
  input: { amount?: unknown; amountText?: unknown; withdrawAll?: unknown; bankAccountHint?: unknown },
): Promise<WithdrawalDraft> {
  const [available, accounts, withdrawals] = await Promise.all([
    getAvailableBalance(caller),
    getBankAccounts(caller),
    getMyWithdrawals(caller),
  ]);
  if (available === null || accounts === null || withdrawals === null) {
    throw new WithdrawalDraftError('Không đọc được ví hoặc tài khoản ngân hàng, vui lòng thử lại sau.');
  }
  if (!accounts.length) {
    throw new WithdrawalDraftError(
      'Doanh nghiệp chưa có tài khoản ngân hàng nhận tiền. Thêm tài khoản ở trang Ví (/dashboard/wallet) rồi nhờ trợ lý soạn lại.',
    );
  }
  const pending = withdrawals.find((item) => item.status === 'PENDING');
  if (pending) {
    throw new WithdrawalDraftError(
      `Đang có lệnh rút ${pending.requestCode} (${pending.amount.toLocaleString('vi-VN')} ₫) chờ duyệt — mỗi lúc chỉ được một lệnh. Đợi lệnh này xử lý xong rồi rút tiếp.`,
    );
  }

  const fee = withdrawalFee();
  const minAmount = withdrawalMinAmount();
  // Số tiền nguyên văn ("200 nghìn", "1tr5") được quy đổi ở server; chỉ dùng số AI tự đổi khi không đọc được chữ.
  const parsed = typeof input.amountText === 'string' ? parseVndAmount(input.amountText) : null;
  const amount = input.withdrawAll === true ? Math.floor(available) : parsed ?? Number(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) throw new WithdrawalDraftError('Chưa có số tiền cần rút.');
  if (!Number.isInteger(amount)) throw new WithdrawalDraftError('Số tiền rút phải là số nguyên (đồng).');
  if (amount < minAmount) {
    throw new WithdrawalDraftError(`Số tiền rút tối thiểu là ${minAmount.toLocaleString('vi-VN')} ₫.`);
  }
  if (amount <= fee) throw new WithdrawalDraftError(`Số tiền rút phải lớn hơn phí rút ${fee.toLocaleString('vi-VN')} ₫.`);
  if (amount > available) {
    throw new WithdrawalDraftError(
      `Số dư khả dụng chỉ còn ${Math.floor(available).toLocaleString('vi-VN')} ₫, không đủ để rút ${amount.toLocaleString('vi-VN')} ₫.`,
    );
  }

  const account = pickBankAccount(accounts, typeof input.bankAccountHint === 'string' ? input.bankAccountHint : '');
  return {
    amount,
    fee,
    netAmount: amount - fee,
    bankAccount: {
      id: account.id,
      bankCode: account.bankCode,
      bankName: account.bankName,
      accountEnding: ending(account.accountNumber),
      holder: account.accountHolder,
    },
  };
}

export type WithdrawalBlocker = { code: string; message: string };

/** Điều kiện kiểm lại mỗi lần xem thẻ (số dư, lệnh chờ duyệt có thể đổi sau khi soạn). */
export async function withdrawalBlockers(caller: ApiCaller, draft: WithdrawalDraft) {
  const [available, accounts, withdrawals] = await Promise.all([
    getAvailableBalance(caller),
    getBankAccounts(caller),
    getMyWithdrawals(caller),
  ]);
  const blockers: WithdrawalBlocker[] = [];
  if (available !== null && available < draft.amount) {
    blockers.push({
      code: 'INSUFFICIENT_BALANCE',
      message: `Số dư khả dụng ${Math.floor(available).toLocaleString('vi-VN')} ₫ không đủ để rút ${draft.amount.toLocaleString('vi-VN')} ₫.`,
    });
  }
  if (accounts && !accounts.some((account) => account.id === draft.bankAccount.id)) {
    blockers.push({ code: 'BANK_ACCOUNT_GONE', message: 'Tài khoản nhận tiền đã bị xoá — nhờ trợ lý soạn lại.' });
  }
  const pending = withdrawals?.find((item) => item.status === 'PENDING');
  // Lệnh chờ duyệt có thể chính là lệnh của thẻ này (lần gửi chưa rõ kết quả) — khi đó xác nhận lại để đối chiếu, không chặn.
  if (pending && !draft.attempt) {
    blockers.push({ code: 'PENDING_EXISTS', message: `Đang có lệnh rút ${pending.requestCode} chờ duyệt — mỗi lúc chỉ được một lệnh.` });
  }
  return { available, blockers };
}

export async function withdrawalPreview(caller: ApiCaller, draft: WithdrawalDraft, open: boolean) {
  const { available, blockers } = open ? await withdrawalBlockers(caller, draft) : { available: null, blockers: [] };
  return {
    kind: 'WITHDRAWAL' as const,
    amount: draft.amount,
    fee: draft.fee,
    netAmount: draft.netAmount,
    bankAccount: {
      bankCode: draft.bankAccount.bankCode,
      bankName: draft.bankAccount.bankName,
      accountEnding: draft.bankAccount.accountEnding,
      holder: draft.bankAccount.holder,
    },
    walletAvailable: available,
    balanceAfter: available === null ? null : available - draft.amount,
    blockers,
  };
}

/** Phần gửi cho AI: không có tên chủ tài khoản, chỉ 4 số cuối. */
export function withdrawalSummaryForModel(draft: WithdrawalDraft, available: number | null) {
  return {
    amount: draft.amount,
    fee: draft.fee,
    netAmount: draft.netAmount,
    bank: draft.bankAccount.bankName || draft.bankAccount.bankCode,
    accountEnding: draft.bankAccount.accountEnding,
    walletAvailable: available,
    balanceAfter: available === null ? null : available - draft.amount,
  };
}

const resultOf = (withdrawal: Withdrawal): WithdrawalResult => ({
  requestCode: withdrawal.requestCode,
  amount: withdrawal.amount,
  feeAmount: withdrawal.feeAmount,
  netAmount: withdrawal.netAmount,
  status: withdrawal.status,
});

/** Lệnh mới (không có trong danh sách trước khi gửi) cùng số tiền, cùng tài khoản. */
async function findCreated(caller: ApiCaller, draft: WithdrawalDraft): Promise<Withdrawal | null | undefined> {
  const list = await getMyWithdrawals(caller);
  if (!list) return undefined;
  const known = new Set(draft.attempt?.knownIds ?? []);
  return (
    list.find(
      (item) =>
        !known.has(item.id) && item.amount === draft.amount && ending(item.accountNumber) === draft.bankAccount.accountEnding,
    ) ?? null
  );
}

export type WithdrawalOutcome =
  | { status: 'DONE'; result: WithdrawalResult }
  | { status: 'FAILED'; error: string }
  /** Chưa rõ kết quả: giữ thẻ mở, lần xác nhận sau đối chiếu trước khi gửi lại. */
  | { status: 'PENDING'; error: string };

const UNKNOWN_MESSAGE = 'Chưa rõ lệnh rút đã được tạo hay chưa — bấm xác nhận lại để kiểm tra (không tạo trùng).';

export async function executeWithdrawal(
  caller: ApiCaller,
  draft: WithdrawalDraft,
  saveProgress: () => Promise<void>,
): Promise<WithdrawalOutcome> {
  if (draft.attempt) {
    const existing = await findCreated(caller, draft);
    if (existing === undefined) return { status: 'PENDING', error: UNKNOWN_MESSAGE };
    if (existing) {
      draft.attempt = undefined;
      return { status: 'DONE', result: resultOf(existing) };
    }
  }

  const before = await getMyWithdrawals(caller);
  if (!before) return { status: 'PENDING', error: 'Không kiểm tra được lệnh rút hiện có, vui lòng thử lại.' };
  draft.attempt = { status: 'SENDING', knownIds: before.map((item) => item.id), startedAt: new Date().toISOString() };
  await saveProgress();

  const response = await call(
    `${paymentServiceUrl()}/api/v1/wallets/withdrawals`,
    caller,
    { method: 'POST', body: JSON.stringify({ amount: draft.amount, bankAccountId: draft.bankAccount.id }) },
    20_000,
  );
  if (response.status === 200) {
    draft.attempt = undefined;
    return { status: 'DONE', result: resultOf(toWithdrawal(dataOf(response.body))) };
  }
  if (response.status !== null && response.status >= 400 && response.status < 500) {
    draft.attempt = undefined;
    return { status: 'FAILED', error: messageOf(response, 'payment-service từ chối lệnh rút.') };
  }

  // Mất kết nối / 5xx: lệnh có thể đã tạo xong ở payment-service.
  const created = await findCreated(caller, draft);
  if (created) {
    draft.attempt = undefined;
    return { status: 'DONE', result: resultOf(created) };
  }
  draft.attempt = { ...draft.attempt, status: 'UNKNOWN' };
  return { status: 'PENDING', error: UNKNOWN_MESSAGE };
}
