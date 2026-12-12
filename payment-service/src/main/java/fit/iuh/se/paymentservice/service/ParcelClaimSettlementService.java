package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.dto.event.ParcelClaimDecidedEvent;
import fit.iuh.se.paymentservice.entity.PaymentTransaction;
import fit.iuh.se.paymentservice.entity.TransactionStatus;
import fit.iuh.se.paymentservice.entity.TransactionType;
import fit.iuh.se.paymentservice.entity.Wallet;
import fit.iuh.se.paymentservice.repository.PaymentTransactionRepository;
import fit.iuh.se.paymentservice.repository.WalletRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;

/**
 * Tất toán hồ sơ thiếu/mất kiện — xem {@link ParcelClaimDecidedEvent}. Mỗi bút
 * toán khoá trùng theo (orderId, referenceId, loại) với referenceId mang claimId,
 * nên event gửi lại không đền 2 lần.
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class ParcelClaimSettlementService {

    private static final String REF_TYPE = "PARCEL_CLAIM";

    private final WalletService walletService;
    private final WalletRepository walletRepository;
    private final PaymentTransactionRepository transactionRepository;
    private final DriverEscrowLedger driverEscrowLedger;
    private final WalletKeyResolver walletKeyResolver;

    @Transactional
    public void settle(ParcelClaimDecidedEvent event) {
        String liability = event.getLiability() == null ? "NONE" : event.getLiability().toUpperCase();
        String orderId = event.getOrderId();
        String ref = event.getClaimCode() != null ? event.getClaimCode() : event.getClaimId();
        String orderRef = event.getOrderCode() != null ? event.getOrderCode() : orderId;

        BigDecimal totalCompensation = BigDecimal.ZERO;
        BigDecimal totalFareRefund = BigDecimal.ZERO;
        for (ParcelClaimDecidedEvent.DriverPart part : event.getDrivers()) {
            if (part.getDriverId() == null) {
                continue;
            }
            String driverUserId = walletKeyResolver.canonical(part.getDriverId());
            String driverRef = event.getClaimId() + ":" + driverUserId;
            BigDecimal declared = nonNegative(part.getDeclaredValue());
            BigDecimal fare = nonNegative(part.getFareShare());
            BigDecimal held = part.isEscrowStillHeld()
                    ? driverEscrowLedger.available(driverUserId, orderId).min(declared)
                    : BigDecimal.ZERO;

            if ("DRIVER".equals(liability)) {
                if (!alreadyRecorded(orderId, driverRef, TransactionType.PARCEL_CLAIM_DEDUCTION)
                        && !alreadyRecorded(orderId, driverRef, TransactionType.DRIVER_ESCROW_CLAIM_CONSUMED)) {
                    BigDecimal consumed = held.signum() > 0
                            ? driverEscrowLedger.consume(driverUserId, orderId, event.getOrderCode(), held)
                            : BigDecimal.ZERO;
                    if (consumed.signum() > 0) {
                        record(walletService.getOrCreateWallet(driverUserId), consumed, orderId, driverRef,
                                TransactionType.DRIVER_ESCROW_CLAIM_CONSUMED, null,
                                "Ký quỹ đơn " + orderRef + " dùng đền kiện mất (" + ref + ")");
                    }
                    BigDecimal remainder = declared.subtract(consumed);
                    if (remainder.signum() > 0) {
                        debit(driverUserId, remainder, orderId, driverRef, TransactionType.PARCEL_CLAIM_DEDUCTION,
                                "Trừ đền kiện mất đơn " + orderRef + " (" + ref + ")");
                    }
                }
                if (fare.signum() > 0 && !alreadyRecorded(orderId, driverRef, TransactionType.PARCEL_CLAIM_FARE_CLAWBACK)) {
                    debit(driverUserId, fare, orderId, driverRef, TransactionType.PARCEL_CLAIM_FARE_CLAWBACK,
                            "Trừ lại cước kiện mất đơn " + orderRef + " (" + ref + ")");
                }
            } else if (held.signum() > 0) {
                // Nền tảng chịu hoặc bác hồ sơ: tài xế không phải đền, trả ký quỹ còn giữ.
                walletService.refundDriverEscrow(driverUserId, orderId, event.getOrderCode(), held);
            }
            totalCompensation = totalCompensation.add(declared);
            totalFareRefund = totalFareRefund.add(fare);
        }

        if ("NONE".equals(liability) || event.getBusinessUserId() == null) {
            log.info("Hồ sơ {} đơn {}: không đền ({}).", ref, orderRef, liability);
            return;
        }
        String businessRef = event.getClaimId();
        if (totalCompensation.signum() > 0 && !alreadyRecorded(orderId, businessRef, TransactionType.PARCEL_CLAIM_COMPENSATION)) {
            credit(event.getBusinessUserId(), totalCompensation, orderId, businessRef, TransactionType.PARCEL_CLAIM_COMPENSATION,
                    "Đền kiện mất đơn " + orderRef + " (" + ref + ")");
        }
        if (totalFareRefund.signum() > 0 && !alreadyRecorded(orderId, businessRef, TransactionType.PARCEL_CLAIM_FARE_REFUND)) {
            credit(event.getBusinessUserId(), totalFareRefund, orderId, businessRef, TransactionType.PARCEL_CLAIM_FARE_REFUND,
                    "Hoàn cước kiện mất đơn " + orderRef + " (" + ref + ")");
        }
        if ("PLATFORM".equals(liability)) {
            log.info("Hồ sơ {} đơn {}: nền tảng chịu {} đền + {} cước.", ref, orderRef, totalCompensation, totalFareRefund);
        }
    }

    private boolean alreadyRecorded(String orderId, String referenceId, TransactionType type) {
        return transactionRepository.findFirstByOrderIdAndReferenceIdAndTransactionType(orderId, referenceId, type).isPresent();
    }

    private void credit(String rawUserId, BigDecimal amount, String orderId, String referenceId,
                        TransactionType type, String description) {
        Wallet wallet = walletService.getOrCreateWallet(rawUserId);
        BigDecimal before = wallet.getBalance();
        wallet.setBalance(before.add(amount));
        walletRepository.save(wallet);
        record(wallet, amount, orderId, referenceId, type, before, description);
    }

    /** Trừ ví, cho phép âm (như HANDOFF_FARE_TRANSFER): tài xế bị chặn nhận chuyến tới khi nạp đủ. */
    private void debit(String rawUserId, BigDecimal amount, String orderId, String referenceId,
                       TransactionType type, String description) {
        Wallet wallet = walletService.getOrCreateWallet(rawUserId);
        BigDecimal before = wallet.getBalance();
        wallet.setBalance(before.subtract(amount));
        walletRepository.save(wallet);
        record(wallet, amount, orderId, referenceId, type, before, description);
    }

    private void record(Wallet wallet, BigDecimal amount, String orderId, String referenceId, TransactionType type,
                        BigDecimal before, String description) {
        transactionRepository.save(PaymentTransaction.builder()
                .wallet(wallet)
                .amount(amount)
                .orderId(orderId)
                .referenceId(referenceId)
                .referenceType(REF_TYPE)
                .transactionType(type)
                .status(TransactionStatus.SUCCESS)
                .balanceBefore(before)
                .balanceAfter(before == null ? null : wallet.getBalance())
                .description(description)
                .build());
    }

    private static BigDecimal nonNegative(BigDecimal value) {
        return value != null && value.signum() > 0 ? value : BigDecimal.ZERO;
    }
}
