package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.dto.BankAccountDto;
import fit.iuh.se.paymentservice.dto.WithdrawalCreateDto;
import fit.iuh.se.paymentservice.entity.BankAccount;
import fit.iuh.se.paymentservice.entity.PaymentTransaction;
import fit.iuh.se.paymentservice.entity.TransactionStatus;
import fit.iuh.se.paymentservice.entity.TransactionType;
import fit.iuh.se.paymentservice.entity.Wallet;
import fit.iuh.se.paymentservice.entity.WithdrawalRequest;
import fit.iuh.se.paymentservice.entity.WithdrawalSource;
import fit.iuh.se.paymentservice.entity.WithdrawalStatus;
import fit.iuh.se.paymentservice.repository.BankAccountRepository;
import fit.iuh.se.paymentservice.repository.PaymentTransactionRepository;
import fit.iuh.se.paymentservice.repository.WalletRepository;
import fit.iuh.se.paymentservice.repository.WithdrawalRequestRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.time.Duration;
import java.time.LocalDateTime;
import java.util.List;

/**
 * Vòng đời một lệnh rút tiền.
 *
 * <p>Tiền không rời ví ngay khi tạo lệnh. Nó chuyển từ {@code balance} sang
 * {@code holdBalance} để người dùng không tiêu được hai lần trong lúc chờ kế
 * toán duyệt, rồi mới thực sự trừ khi lệnh được duyệt. Bị từ chối thì trả lại
 * nguyên vẹn.
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class WithdrawalService {

    private final WalletService walletService;
    private final WalletRepository walletRepository;
    private final BankAccountRepository bankAccountRepository;
    private final WithdrawalRequestRepository withdrawalRequestRepository;
    private final PaymentTransactionRepository transactionRepository;
    private final StringRedisTemplate stringRedisTemplate;
    private final WalletKeyResolver walletKeyResolver;
    private final DriverActivityGuard driverActivityGuard;

    @Value("${app.withdrawal.min-amount:50000}")
    private BigDecimal minAmount;

    @Value("${app.withdrawal.fee:5500}")
    private BigDecimal fee;

    // ── Tài khoản ngân hàng ────────────────────────────────────────────────

    public List<BankAccount> getBankAccounts(String rawUserId) {
        return bankAccountRepository.findByUserIdOrderByIsDefaultDescIdAsc(key(rawUserId));
    }

    @Transactional
    public BankAccount addBankAccount(String rawUserId, BankAccountDto dto) {
        String userId = key(rawUserId);
        boolean isFirst = !bankAccountRepository.existsByUserId(userId);
        // Tài khoản đầu tiên luôn là mặc định, nếu không người dùng sẽ không rút
        // được cho tới khi tự bấm chọn mặc định.
        boolean makeDefault = isFirst || Boolean.TRUE.equals(dto.getIsDefault());

        if (makeDefault) {
            clearDefaultFlag(userId);
        }

        BankAccount account = BankAccount.builder()
                .userId(userId)
                .bankCode(dto.getBankCode().trim().toUpperCase())
                .bankName(dto.getBankName().trim())
                .accountNumber(dto.getAccountNumber().replaceAll("\\s", ""))
                .accountHolder(dto.getAccountHolder().trim().toUpperCase())
                .isDefault(makeDefault)
                .build();
        return bankAccountRepository.save(account);
    }

    @Transactional
    public BankAccount setDefaultBankAccount(String rawUserId, Long bankAccountId) {
        String userId = key(rawUserId);
        BankAccount account = bankAccountRepository.findByIdAndUserId(bankAccountId, userId)
                .orElseThrow(() -> new IllegalArgumentException("Không tìm thấy tài khoản ngân hàng."));
        clearDefaultFlag(userId);
        account.setIsDefault(true);
        return bankAccountRepository.save(account);
    }

    @Transactional
    public void deleteBankAccount(String rawUserId, Long bankAccountId) {
        String userId = key(rawUserId);
        BankAccount account = bankAccountRepository.findByIdAndUserId(bankAccountId, userId)
                .orElseThrow(() -> new IllegalArgumentException("Không tìm thấy tài khoản ngân hàng."));
        if (withdrawalRequestRepository.existsByUserIdAndStatus(userId, WithdrawalStatus.PENDING)) {
            throw new IllegalStateException("Đang có lệnh rút chờ duyệt, không thể xoá tài khoản nhận tiền.");
        }
        bankAccountRepository.delete(account);
    }

    private void clearDefaultFlag(String userId) {
        bankAccountRepository.findByUserIdOrderByIsDefaultDescIdAsc(userId).stream()
                .filter(BankAccount::getIsDefault)
                .forEach(existing -> {
                    existing.setIsDefault(false);
                    bankAccountRepository.save(existing);
                });
    }

    // ── Lệnh rút ───────────────────────────────────────────────────────────

    public List<WithdrawalRequest> getWithdrawals(String rawUserId) {
        return withdrawalRequestRepository.findByUserIdOrderByRequestedAtDesc(key(rawUserId));
    }

    public List<WithdrawalRequest> getPendingWithdrawals() {
        List<WithdrawalRequest> pending = withdrawalRequestRepository.findByStatusOrderByRequestedAtAsc(WithdrawalStatus.PENDING);
        pending.forEach(request -> request.setTransferQrUrl(buildTransferQrUrl(request)));
        return pending;
    }

    /**
     * Mã BIN ngân hàng theo chuẩn VietQR, map từ mã viết tắt app lưu (VTB không phải
     * mã VietQR của VietinBank nên phải dùng BIN).
     */
    private static final java.util.Map<String, String> BANK_BINS = java.util.Map.of(
            "MB", "970422", "VCB", "970436", "TCB", "970407", "ACB", "970416",
            "BIDV", "970418", "VTB", "970415", "TPB", "970423", "VPB", "970432");

    /**
     * Chưa tích hợp chi hộ (payout) ngân hàng: kế toán quét mã này bằng app ngân
     * hàng để chuyển đúng số tiền thực nhận tới người rút, rồi bấm Duyệt.
     */
    String buildTransferQrUrl(WithdrawalRequest request) {
        String bank = BANK_BINS.getOrDefault(request.getBankCode(), request.getBankCode());
        String info = java.net.URLEncoder.encode("VECTOR " + request.getRequestCode(), java.nio.charset.StandardCharsets.UTF_8);
        String holder = java.net.URLEncoder.encode(request.getAccountHolder(), java.nio.charset.StandardCharsets.UTF_8);
        return String.format("https://img.vietqr.io/image/%s-%s-compact2.png?amount=%s&addInfo=%s&accountName=%s",
                bank, request.getAccountNumber(), request.getNetAmount().longValue(), info, holder);
    }

    @Transactional
    public WithdrawalRequest requestWithdrawal(String rawUserId, WithdrawalCreateDto dto) {
        String userId = key(rawUserId);
        // Chặn bấm liên tục: hai lệnh song song có thể cùng đọc một số dư.
        String lockKey = "lock:withdrawal:" + userId;
        Boolean acquired = stringRedisTemplate.opsForValue().setIfAbsent(lockKey, "LOCKED", Duration.ofSeconds(10));
        if (Boolean.FALSE.equals(acquired)) {
            throw new IllegalStateException("Yêu cầu rút tiền đang được xử lý, vui lòng không bấm liên tục.");
        }

        try {
            BigDecimal amount = dto.getAmount();
            if (amount == null || amount.compareTo(minAmount) < 0) {
                throw new IllegalArgumentException("Số tiền rút tối thiểu là " + minAmount.longValue() + " đ.");
            }
            if (withdrawalRequestRepository.existsByUserIdAndStatus(userId, WithdrawalStatus.PENDING)) {
                throw new IllegalStateException("Bạn đang có một lệnh rút chờ duyệt. Vui lòng đợi xử lý xong.");
            }

            BankAccount account = resolveBankAccount(userId, dto.getBankAccountId());

            // getOrCreateWallet trước để chắc chắn ví tồn tại, rồi mới khoá dòng.
            walletService.getOrCreateWallet(userId);
            Wallet wallet = walletRepository.findByUserIdWithLock(userId)
                    .orElseThrow(() -> new IllegalStateException("Không tìm thấy ví của người dùng " + userId));

            boolean collateral = dto.getSource() == WithdrawalSource.COLLATERAL;
            BigDecimal requestFee;
            BigDecimal balanceBefore;
            if (collateral) {
                // Hoàn ký quỹ: không được đang chạy chuyến (ký quỹ là bảo đảm cho chuyến đó).
                driverActivityGuard.assertNoActiveTrip(userId);
                if (wallet.getDepositBalance().compareTo(amount) < 0) {
                    throw new IllegalStateException("Tiền ký quỹ không đủ. Hiện có: " + wallet.getDepositBalance().longValue() + " đ.");
                }
                // Phần ký quỹ đến từ khoản vay ký quỹ chưa trả không được rút ra
                // tiền mặt — nếu không, vay xong rút ngay là lấy được tiền vay.
                BigDecimal withdrawableCollateral = wallet.getDepositBalance()
                        .subtract(wallet.getMarginLoanBalance()).max(BigDecimal.ZERO);
                if (withdrawableCollateral.compareTo(amount) < 0) {
                    throw new IllegalStateException("Chỉ rút được " + withdrawableCollateral.longValue()
                            + " đ ký quỹ: còn nợ vay ký quỹ " + wallet.getMarginLoanBalance().longValue()
                            + " đ, sẽ được trừ dần từ cước các đơn tiếp theo.");
                }
                requestFee = BigDecimal.ZERO;
                balanceBefore = wallet.getDepositBalance();
                wallet.setDepositBalance(balanceBefore.subtract(amount));
            } else {
                if (wallet.getBalance().compareTo(amount) < 0) {
                    throw new IllegalStateException("Số dư khả dụng không đủ. Hiện có: " + wallet.getBalance().longValue() + " đ.");
                }
                requestFee = fee;
                balanceBefore = wallet.getBalance();
                wallet.setBalance(balanceBefore.subtract(amount));
            }

            BigDecimal netAmount = amount.subtract(requestFee);
            if (netAmount.compareTo(BigDecimal.ZERO) <= 0) {
                throw new IllegalArgumentException("Số tiền rút phải lớn hơn phí giao dịch " + requestFee.longValue() + " đ.");
            }

            wallet.setHoldBalance(wallet.getHoldBalance().add(amount));
            walletRepository.save(wallet);

            String requestCode = "WDR-" + System.currentTimeMillis() % 100000000;
            WithdrawalRequest request = WithdrawalRequest.builder()
                    .requestCode(requestCode)
                    .userId(userId)
                    .amount(amount)
                    .feeAmount(requestFee)
                    .netAmount(netAmount)
                    .source(collateral ? WithdrawalSource.COLLATERAL : WithdrawalSource.BALANCE)
                    .status(WithdrawalStatus.PENDING)
                    .bankCode(account.getBankCode())
                    .bankName(account.getBankName())
                    .accountNumber(account.getAccountNumber())
                    .accountHolder(account.getAccountHolder())
                    .build();
            withdrawalRequestRepository.save(request);

            transactionRepository.save(PaymentTransaction.builder()
                    .wallet(wallet)
                    .amount(amount)
                    .balanceBefore(balanceBefore)
                    .balanceAfter(collateral ? wallet.getDepositBalance() : wallet.getBalance())
                    .referenceId(requestCode)
                    .referenceType("WITHDRAWAL")
                    .referenceCode(requestCode)
                    .transactionType(collateral ? TransactionType.COLLATERAL_REFUND : TransactionType.WITHDRAWAL)
                    .status(TransactionStatus.PENDING)
                    .description((collateral ? "Yêu cầu hoàn ký quỹ " : "Yêu cầu rút ")
                            + amount.longValue() + " đ về " + account.getBankName())
                    .build());

            log.info("User {} tạo lệnh rút {} ({} đ, phí {} đ).", userId, requestCode, amount, fee);
            return request;
        } finally {
            stringRedisTemplate.delete(lockKey);
        }
    }

    @Transactional
    public WithdrawalRequest approveWithdrawal(Long id, String processedBy) {
        WithdrawalRequest request = loadPending(id);
        Wallet wallet = lockWallet(request.getUserId());

        // Tiền đang nằm ở holdBalance từ lúc tạo lệnh; duyệt là lúc nó rời ví hẳn.
        if (wallet.getHoldBalance().compareTo(request.getAmount()) < 0) {
            throw new IllegalStateException("Số dư đang giữ không khớp với lệnh rút; cần đối soát thủ công.");
        }
        wallet.setHoldBalance(wallet.getHoldBalance().subtract(request.getAmount()));
        walletRepository.save(wallet);

        request.setStatus(WithdrawalStatus.APPROVED);
        request.setProcessedBy(processedBy);
        request.setProcessedAt(LocalDateTime.now());
        withdrawalRequestRepository.save(request);

        settleTransaction(request, TransactionStatus.SUCCESS,
                (request.getSource() == WithdrawalSource.COLLATERAL ? "Đã hoàn ký quỹ " : "Đã chuyển ")
                        + request.getNetAmount().longValue() + " đ tới " + request.getBankName());

        log.info("Lệnh rút {} được duyệt bởi {}.", request.getRequestCode(), processedBy);
        return request;
    }

    @Transactional
    public WithdrawalRequest rejectWithdrawal(Long id, String processedBy, String reason) {
        WithdrawalRequest request = loadPending(id);
        Wallet wallet = lockWallet(request.getUserId());

        // Trả tiền đang giữ về đúng chỗ đã lấy: số dư khả dụng, hoặc ký quỹ.
        wallet.setHoldBalance(wallet.getHoldBalance().subtract(request.getAmount()).max(BigDecimal.ZERO));
        if (request.getSource() == WithdrawalSource.COLLATERAL) {
            wallet.setDepositBalance(wallet.getDepositBalance().add(request.getAmount()));
        } else {
            wallet.setBalance(wallet.getBalance().add(request.getAmount()));
        }
        walletRepository.save(wallet);

        request.setStatus(WithdrawalStatus.REJECTED);
        request.setRejectReason(reason);
        request.setProcessedBy(processedBy);
        request.setProcessedAt(LocalDateTime.now());
        withdrawalRequestRepository.save(request);

        settleTransaction(request, TransactionStatus.CANCELLED,
                "Lệnh rút bị từ chối: " + (reason != null && !reason.isBlank() ? reason : "không nêu lý do"));

        log.info("Lệnh rút {} bị từ chối bởi {} ({}).", request.getRequestCode(), processedBy, reason);
        return request;
    }

    /** Mọi bản ghi ở đây bám theo khoá ví chuẩn, không phải id phía gọi đưa vào. */
    private String key(String rawUserId) {
        return walletKeyResolver.canonical(rawUserId);
    }

    // ── Hỗ trợ ─────────────────────────────────────────────────────────────

    private WithdrawalRequest loadPending(Long id) {
        WithdrawalRequest request = withdrawalRequestRepository.findById(id)
                .orElseThrow(() -> new IllegalArgumentException("Không tìm thấy lệnh rút."));
        if (request.getStatus() != WithdrawalStatus.PENDING) {
            throw new IllegalStateException("Lệnh rút này đã được xử lý (" + request.getStatus() + ").");
        }
        return request;
    }

    private Wallet lockWallet(String userId) {
        return walletRepository.findByUserIdWithLock(userId)
                .orElseThrow(() -> new IllegalStateException("Không tìm thấy ví của người dùng " + userId));
    }

    private BankAccount resolveBankAccount(String userId, Long bankAccountId) {
        if (bankAccountId != null) {
            return bankAccountRepository.findByIdAndUserId(bankAccountId, userId)
                    .orElseThrow(() -> new IllegalArgumentException("Không tìm thấy tài khoản ngân hàng đã chọn."));
        }
        return bankAccountRepository.findFirstByUserIdAndIsDefaultTrue(userId)
                .orElseThrow(() -> new IllegalStateException("Chưa có tài khoản ngân hàng nhận tiền. Vui lòng thêm trước khi rút."));
    }

    /** Cập nhật đúng bút toán đã ghi lúc tạo lệnh thay vì ghi thêm dòng mới. */
    private void settleTransaction(WithdrawalRequest request, TransactionStatus status, String description) {
        transactionRepository.findByReferenceCode(request.getRequestCode()).ifPresentOrElse(
                tx -> {
                    tx.setStatus(status);
                    tx.setDescription(description);
                    transactionRepository.save(tx);
                },
                () -> log.warn("Không tìm thấy bút toán của lệnh rút {} để cập nhật trạng thái.", request.getRequestCode()));
    }
}
