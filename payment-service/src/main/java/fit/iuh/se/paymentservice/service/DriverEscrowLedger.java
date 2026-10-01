package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.entity.DriverEscrow;
import fit.iuh.se.paymentservice.entity.PaymentTransaction;
import fit.iuh.se.paymentservice.entity.TransactionStatus;
import fit.iuh.se.paymentservice.entity.TransactionType;
import fit.iuh.se.paymentservice.entity.Wallet;
import fit.iuh.se.paymentservice.repository.DriverEscrowRepository;
import fit.iuh.se.paymentservice.repository.PaymentTransactionRepository;
import fit.iuh.se.paymentservice.repository.WalletRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.Map;
import java.util.List;
import java.util.Optional;

/**
 * Sổ ký quỹ tiền hàng theo từng (đơn × tài xế) — xem {@link DriverEscrow}.
 *
 * <p>{@code wallets.hold_balance} vẫn được cập nhật song song nhưng chỉ đúng
 * bằng số tiền sổ đã di chuyển: không bao giờ trả/chuyển nhiều hơn phần còn
 * lại của chính đơn đó, nên một đơn thiếu ký quỹ không thể lấy nhầm tiền của
 * đơn khác hay của lệnh rút đang chờ.
 *
 * <p>Mọi hàm nhận {@code driverUserId} đã là khoá ví chuẩn (id người dùng IAM)
 * và tự khoá ví rồi khoá dòng sổ — cùng thứ tự ở mọi nơi để không deadlock.
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class DriverEscrowLedger {
    private static final String REVIEW_WALLET = "SYSTEM_UNMATCHED_SEPAY";
    private static final String REFERENCE_TYPE = "DRIVER_ESCROW";

    private final DriverEscrowRepository escrowRepository;
    private final WalletRepository walletRepository;
    private final PaymentTransactionRepository transactionRepository;

    /** Một lần giữ trong {@link #holdBatch}. */
    public record HoldRequest(String orderId, String orderCode, BigDecimal amount, String holdKey) {}

    /**
     * Giữ ký quỹ cho một đơn: balance → hold_balance. Idempotent theo
     * {@code holdKey} (bút toán DRIVER_ESCROW_HOLD mang referenceCode = holdKey).
     *
     * @throws IllegalStateException khi số dư khả dụng không đủ — không giữ gì.
     */
    @Transactional
    public void hold(String driverUserId, String orderId, String orderCode, BigDecimal amount, String holdKey) {
        holdBatch(driverUserId, List.of(new HoldRequest(orderId, orderCode, amount, holdKey)));
    }

    /**
     * Giữ nhiều đơn trong MỘT giao dịch: đủ tiền cho tất cả thì giữ hết, thiếu
     * thì không giữ đơn nào. Lần giữ đã có (cùng holdKey) được bỏ qua và không
     * tính vào số tiền cần.
     */
    @Transactional
    public void holdBatch(String driverUserId, List<HoldRequest> holds) {
        Wallet wallet = lockWallet(driverUserId);
        List<HoldRequest> pending = holds.stream()
                .filter(hold -> hold.amount() != null && hold.amount().signum() > 0)
                .filter(hold -> hold.holdKey() == null
                        || transactionRepository.findByReferenceCode(hold.holdKey()).isEmpty())
                .toList();
        BigDecimal required = pending.stream().map(HoldRequest::amount).reduce(BigDecimal.ZERO, BigDecimal::add);
        if (required.signum() == 0) {
            return;
        }
        if (wallet.getBalance().compareTo(required) < 0) {
            throw new IllegalStateException("Insufficient balance. Available: " + wallet.getBalance()
                    + ", required: " + required);
        }
        for (HoldRequest hold : pending) {
            DriverEscrow escrow = lockEscrow(hold.orderId(), driverUserId, hold.orderCode());
            escrow.setHeldAmount(escrow.getHeldAmount().add(hold.amount()));
            if (escrow.getOrderCode() == null) {
                escrow.setOrderCode(hold.orderCode());
            }
            escrowRepository.save(escrow);
            wallet.setBalance(wallet.getBalance().subtract(hold.amount()));
            wallet.setHoldBalance(wallet.getHoldBalance().add(hold.amount()));
            transactionRepository.save(PaymentTransaction.builder()
                    .wallet(wallet)
                    .amount(hold.amount())
                    .orderId(hold.orderId())
                    .referenceCode(hold.holdKey())
                    .referenceId(driverUserId)
                    .referenceType(REFERENCE_TYPE)
                    .transactionType(TransactionType.DRIVER_ESCROW_HOLD)
                    .status(TransactionStatus.PENDING)
                    .description("Giữ escrow lấy hàng đơn " + ref(hold.orderCode(), hold.orderId()))
                    .build());
        }
        walletRepository.save(wallet);
    }

    /**
     * Huỷ đúng các lần giữ vừa làm — dùng khi nhận chuyến thất bại SAU khi đã
     * giữ (người khác nhận trước, offer hết hạn...). Bút toán giữ được đổi
     * referenceCode sang "…:R{id}" và chuyển CANCELLED, nên holdKey
     * được giải phóng: một offer ghép đơn mới cho cùng chuyến + đơn (cùng
     * holdKey) giữ lại được. Gọi lại lần hai thì không còn gì để huỷ.
     */
    @Transactional
    public void releaseHolds(String driverUserId, List<String> holdKeys) {
        for (String holdKey : holdKeys) {
            Optional<PaymentTransaction> holdTx = transactionRepository.findByReferenceCode(holdKey);
            if (holdTx.isEmpty()) {
                continue;
            }
            PaymentTransaction held = holdTx.get();
            Wallet wallet = lockWallet(driverUserId);
            BigDecimal released = moveOut(wallet, held.getOrderId(), driverUserId, held.getAmount(), true);
            // Giới hạn 100 ký tự: holdKey đã ~85 ký tự nên chỉ thêm hậu tố ngắn.
            held.setReferenceCode(holdKey + ":R" + held.getId());
            held.setStatus(TransactionStatus.CANCELLED);
            transactionRepository.save(held);
            if (released.signum() > 0) {
                transactionRepository.save(PaymentTransaction.builder()
                        .wallet(wallet)
                        .amount(released)
                        .orderId(held.getOrderId())
                        .referenceId(driverUserId)
                        .referenceType(REFERENCE_TYPE)
                        .transactionType(TransactionType.DRIVER_ESCROW_REFUND)
                        .status(TransactionStatus.SUCCESS)
                        .description("Hoàn escrow do nhận chuyến không thành công")
                        .build());
            }
        }
    }

    /**
     * Trả ký quỹ về số dư khả dụng của tài xế, tối đa phần còn lại của đơn.
     * Thiếu thì ghi review (không lấy từ đơn khác). Bên gọi ghi bút toán với
     * đúng số trả về.
     */
    @Transactional
    public BigDecimal release(String driverUserId, String orderId, String orderCode, BigDecimal amount) {
        Wallet wallet = lockWallet(driverUserId);
        BigDecimal released = moveOut(wallet, orderId, driverUserId, amount, true);
        reportShortfall(driverUserId, orderId, orderCode, amount, released, "hoàn ký quỹ");
        return released;
    }

    /**
     * Rút khỏi ký quỹ để chuyển đi nơi khác (COD trả doanh nghiệp, đền hàng):
     * hold_balance giảm, balance KHÔNG tăng. Tối đa phần còn lại của đơn;
     * thiếu thì ghi review. Bên gọi cộng số trả về cho bên nhận.
     */
    @Transactional
    public BigDecimal consume(String driverUserId, String orderId, String orderCode, BigDecimal amount) {
        Wallet wallet = lockWallet(driverUserId);
        BigDecimal consumed = moveOut(wallet, orderId, driverUserId, amount, false);
        reportShortfall(driverUserId, orderId, orderCode, amount, consumed, "chuyển ký quỹ");
        return consumed;
    }

    @Transactional(readOnly = true)
    public BigDecimal available(String driverUserId, String orderId) {
        return escrowRepository.findByOrderIdAndDriverUserId(orderId, driverUserId)
                .map(DriverEscrow::available)
                .orElse(BigDecimal.ZERO);
    }

    /**
     * Báo cáo đối soát (chỉ đọc): ví có hold_balance lệch khỏi ký quỹ còn lại +
     * lệnh rút đang chờ, và ký quỹ còn treo quá {@code staleDays} ngày (đơn có
     * thể đã xong mà chưa trả/chuyển). Không tự sửa gì — vận hành xử lý tay.
     */
    @Transactional(readOnly = true)
    public Map<String, Object> reconciliation(int staleDays) {
        List<Map<String, Object>> stale = escrowRepository.findOpenSince(LocalDateTime.now().minusDays(staleDays))
                .stream()
                .map(escrow -> Map.<String, Object>of(
                        "orderId", escrow.getOrderId(),
                        "orderCode", escrow.getOrderCode() != null ? escrow.getOrderCode() : "",
                        "driverUserId", escrow.getDriverUserId(),
                        "available", escrow.available(),
                        "updatedAt", escrow.getUpdatedAt()))
                .toList();
        return Map.of(
                "holdBalanceMismatches", escrowRepository.findHoldBalanceMismatches(),
                "staleOpenEscrows", stale);
    }

    private BigDecimal moveOut(Wallet wallet, String orderId, String driverUserId, BigDecimal amount, boolean toBalance) {
        if (amount == null || amount.signum() <= 0) {
            return BigDecimal.ZERO;
        }
        Optional<DriverEscrow> found = escrowRepository.findForUpdate(orderId, driverUserId);
        if (found.isEmpty()) {
            return BigDecimal.ZERO;
        }
        DriverEscrow escrow = found.get();
        // hold_balance gộp không bao giờ được xuống âm, kể cả khi dữ liệu cũ lệch.
        BigDecimal moved = amount.min(escrow.available()).min(wallet.getHoldBalance());
        if (moved.signum() <= 0) {
            return BigDecimal.ZERO;
        }
        escrow.setReleasedAmount(escrow.getReleasedAmount().add(moved));
        escrowRepository.save(escrow);
        wallet.setHoldBalance(wallet.getHoldBalance().subtract(moved));
        if (toBalance) {
            wallet.setBalance(wallet.getBalance().add(moved));
        }
        walletRepository.save(wallet);
        return moved;
    }

    private void reportShortfall(String driverUserId, String orderId, String orderCode,
                                 BigDecimal requested, BigDecimal moved, String action) {
        if (requested == null || requested.compareTo(moved) <= 0) {
            return;
        }
        BigDecimal missing = requested.subtract(moved);
        log.warn("Ký quỹ đơn {} của tài xế {} thiếu {} khi {} (yêu cầu {}, có {}).",
                orderId, driverUserId, missing, action, requested, moved);
        if (transactionRepository.existsByOrderIdAndReferenceIdAndTransactionTypeAndStatus(
                orderId, driverUserId, TransactionType.UNMATCHED_SEPAY_TRANSFER, TransactionStatus.NEEDS_REVIEW)) {
            return;
        }
        Wallet reviewWallet = lockWallet(REVIEW_WALLET);
        transactionRepository.save(PaymentTransaction.builder()
                .wallet(reviewWallet)
                .amount(missing)
                .orderId(orderId)
                .referenceId(driverUserId)
                .referenceType(REFERENCE_TYPE)
                .transactionType(TransactionType.UNMATCHED_SEPAY_TRANSFER)
                .status(TransactionStatus.NEEDS_REVIEW)
                .description("Thiếu ký quỹ khi " + action + " đơn " + ref(orderCode, orderId)
                        + ": cần " + requested + ", chỉ có " + moved)
                .build());
    }

    private DriverEscrow lockEscrow(String orderId, String driverUserId, String orderCode) {
        escrowRepository.insertIfAbsent(orderId, driverUserId, orderCode);
        return escrowRepository.findForUpdate(orderId, driverUserId)
                .orElseThrow(() -> new IllegalStateException("Driver escrow row was not created."));
    }

    private Wallet lockWallet(String userId) {
        walletRepository.insertIfAbsent(userId);
        return walletRepository.findByUserIdWithLock(userId)
                .orElseThrow(() -> new IllegalStateException("Wallet could not be locked: " + userId));
    }

    private static String ref(String orderCode, String orderId) {
        return orderCode != null ? orderCode : orderId;
    }
}
