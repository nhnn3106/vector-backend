package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.dto.*;
import fit.iuh.se.paymentservice.dto.event.OrderDeliveredEvent;
import fit.iuh.se.paymentservice.dto.event.OrderReturnedEvent;
import fit.iuh.se.paymentservice.entity.*;
import fit.iuh.se.paymentservice.repository.CodSettlementRepository;
import fit.iuh.se.paymentservice.repository.PaymentTransactionRepository;
import fit.iuh.se.paymentservice.repository.WalletRepository;
import lombok.RequiredArgsConstructor;
import lombok.Value;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.time.Duration;
import java.time.LocalDateTime;
import java.util.Optional;
import java.util.UUID;

@Service
@RequiredArgsConstructor
@Slf4j
public class CodSettlementService {
    private static final String REFERENCE_TYPE = "COD_SETTLEMENT";
    private static final String SESSION_PREFIX = "delivery-collection:";
    private static final Duration SESSION_TTL = Duration.ofHours(24);
    private static final String SYSTEM_REVIEW_WALLET = "SYSTEM_UNMATCHED_SEPAY";

    private final CodSettlementRepository settlementRepository;
    private final PaymentTransactionRepository transactionRepository;
    private final WalletRepository walletRepository;
    private final StringRedisTemplate redisTemplate;
    private final tools.jackson.databind.ObjectMapper objectMapper;
    private final WalletKeyResolver walletKeyResolver;
    private final DriverEscrowLedger escrowLedger;

    @Value
    public static class QrIntent {
        String collectionCode;
        LocalDateTime expiresAt;
    }

    @Transactional
    public QrIntent prepareQr(CodCollectionContractDto contract) {
        requireEligible(contract);
        CodSettlement settlement = ensureAndLock(contract);
        if (settlement.getState() != CodSettlementState.OPEN) {
            throw new IllegalStateException("COD settlement is already terminal: " + settlement.getState());
        }

        // Phí ship qua QR không đi qua ví doanh nghiệp nên không có bút toán chờ.
        Optional<PaymentTransaction> pending = contract.isShippingFeeCollection() ? Optional.empty()
                : transactionRepository.findFirstByOrderIdAndReferenceIdAndTransactionTypeAndStatus(
                        contract.getOrderId(), contract.getDriverUserId(),
                        TransactionType.COD_REMITTANCE_TO_BUSINESS, TransactionStatus.PENDING);
        if (pending.isEmpty() && !contract.isShippingFeeCollection()) {
            transactionRepository.save(PaymentTransaction.builder()
                    .wallet(lockWallet(contract.getBusinessUserId()))
                    .amount(contract.collectionAmount())
                    .orderId(contract.getOrderId())
                    .referenceId(contract.getDriverUserId())
                    .referenceType(REFERENCE_TYPE)
                    .transactionType(TransactionType.COD_REMITTANCE_TO_BUSINESS)
                    .status(TransactionStatus.PENDING)
                    .description("Chờ khách chuyển khoản tiền hàng đơn " + contract.getOrderCode())
                    .build());
        }

        String code = UUID.randomUUID().toString().replace("-", "").substring(0, 12).toUpperCase();
        DeliveryCollectionSessionDto session = DeliveryCollectionSessionDto.builder()
                .orderId(contract.getOrderId())
                .orderCode(contract.getOrderCode())
                .fleetDriverId(contract.getFleetDriverId())
                .driverUserId(contract.getDriverUserId())
                .businessUserId(contract.getBusinessUserId())
                .declaredValue(contract.getDeclaredValue())
                .collectibleValue(contract.goodsAmount())
                .collectionKind(contract.kind())
                .shippingFee(contract.getShippingFee())
                .build();
        redisTemplate.opsForValue().set(SESSION_PREFIX + code,
                objectMapper.writeValueAsString(session), SESSION_TTL);
        return new QrIntent(code, LocalDateTime.now().plus(SESSION_TTL));
    }

    @Transactional(readOnly = true)
    public DeliveryCollectionStatusDto status(String orderId, String driverUserId) {
        Optional<CodSettlement> settlement = settlementRepository
                .findByOrderIdAndDriverUserId(orderId, driverUserId);
        if (settlement.isEmpty()) {
            return DeliveryCollectionStatusDto.builder().orderId(orderId).status("NOT_FOUND").build();
        }
        String status = switch (settlement.get().getState()) {
            case QR_SETTLED -> "SUCCESS";
            case CASH_SETTLED, CANCELLED -> "CANCELLED";
            case OPEN -> "PENDING";
        };
        return DeliveryCollectionStatusDto.builder()
                .orderId(orderId)
                .status(status)
                .amount(settlement.get().getAmount())
                .build();
    }

    @Transactional
    public void settleCash(OrderDeliveredEvent event) {
        String driverUserId = walletKeyResolver.resolveDriverOwner(event.getDriverId())
                .orElseThrow(() -> new IllegalStateException(
                        "Cannot resolve Fleet driver to IAM wallet owner: " + event.getDriverId()));
        CodCollectionContractDto contract = fromEvent(event, driverUserId);
        CodSettlement settlement = ensureAndLock(contract);
        if (settlement.getState() == CodSettlementState.QR_SETTLED
                || settlement.getState() == CodSettlementState.CASH_SETTLED) {
            return;
        }
        if (settlement.getState() == CodSettlementState.CANCELLED) {
            recordReview(event.getOrderId(), driverUserId, null, event.effectiveCodValue(),
                    "Delivery arrived after COD settlement cancellation", event.getOrderCode());
            return;
        }

        // Chỉ chuyển phần ký quỹ ứng với tiền hàng tài xế đã thu (kiện chưa "Đã
        // thanh toán"); phần còn lại WalletService#settleOrderDelivery hoàn về tài xế.
        // Chỉ chuyển ký quỹ của ĐÚNG đơn này (khoá ví tài xế trước, rồi mới
        // tới ví doanh nghiệp — cùng thứ tự mọi nơi). Thiếu ký quỹ thì doanh
        // nghiệp nhận phần có được và sổ ký quỹ ghi review, KHÔNG ném lỗi: ném
        // lỗi ở đây rollback cả phần trả cước tài xế và message bị gửi lại mãi.
        BigDecimal remitted = escrowLedger.consume(
                driverUserId, event.getOrderId(), event.getOrderCode(), event.effectiveCodValue());
        Wallet driverWallet = lockWallet(driverUserId);
        Wallet businessWallet = lockWallet(event.getBusinessUserId());
        BigDecimal businessBefore = businessWallet.getBalance();

        if (remitted.signum() > 0) {
            businessWallet.setBalance(businessWallet.getBalance().add(remitted));
            transactionRepository.save(PaymentTransaction.builder()
                    .wallet(driverWallet).amount(remitted).orderId(event.getOrderId())
                    .referenceId(driverUserId).referenceType(REFERENCE_TYPE)
                    .transactionType(TransactionType.DRIVER_ESCROW_REMITTED).status(TransactionStatus.SUCCESS)
                    .description("Chuyển tiền hàng thu hộ đơn " + event.getOrderCode() + " cho doanh nghiệp").build());

            PaymentTransaction businessTx = pending(contract).orElseGet(() -> PaymentTransaction.builder()
                    .wallet(businessWallet).orderId(event.getOrderId())
                    .referenceId(driverUserId).referenceType(REFERENCE_TYPE)
                    .transactionType(TransactionType.COD_REMITTANCE_TO_BUSINESS).build());
            businessTx.setWallet(businessWallet);
            businessTx.setAmount(remitted);
            businessTx.setStatus(TransactionStatus.SUCCESS);
            businessTx.setBalanceBefore(businessBefore);
            businessTx.setBalanceAfter(businessWallet.getBalance());
            businessTx.setDescription("Nhận tiền mặt thu hộ đơn " + event.getOrderCode());
            transactionRepository.save(businessTx);
        } else {
            pending(contract).ifPresent(tx -> tx.setStatus(TransactionStatus.CANCELLED));
        }

        settlement.setState(CodSettlementState.CASH_SETTLED);
        settlement.setSettledAt(LocalDateTime.now());
    }

    @Transactional
    public void settleQr(String collectionCode, BigDecimal amount, String referenceCode) {
        DeliveryCollectionSessionDto session = readSession(collectionCode);
        if (session == null) {
            recordReview(null, null, referenceCode, amount,
                    "Không có phiên QR thu hộ hợp lệ", "VEC GIAO " + collectionCode);
            return;
        }
        CodCollectionContractDto contract = fromSession(session);
        CodSettlement settlement = ensureAndLock(contract);

        if (referenceCode != null && referenceCode.equals(settlement.getWinningReferenceCode())) {
            return;
        }
        if (transactionRepository.findByReferenceCode(referenceCode).isPresent()) {
            return;
        }
        if (settlement.getState() != CodSettlementState.OPEN) {
            recordReview(settlement.getOrderId(), settlement.getDriverUserId(), referenceCode, amount,
                    "Webhook đến sau settlement " + settlement.getState(), "VEC GIAO " + collectionCode);
            return;
        }
        if (amount == null || amount.compareTo(settlement.getAmount()) != 0) {
            recordReview(settlement.getOrderId(), settlement.getDriverUserId(), referenceCode, amount,
                    "Số tiền QR không khớp COD cần thu " + settlement.getAmount(), "VEC GIAO " + collectionCode);
            return;
        }

        if (contract.isShippingFeeCollection()) {
            // Phí ship về tài khoản công ty, không thuộc doanh nghiệp và không
            // có ký quỹ nào để hoàn. Tài xế được trả cước lúc giao xong
            // (WalletService#settleOrderDelivery thấy QR_SETTLED nên trả qua
            // waterfall thay vì trừ phí nền tảng như khi thu tiền mặt).
            settlement.setState(CodSettlementState.QR_SETTLED);
            settlement.setWinningReferenceCode(referenceCode);
            settlement.setSettledAt(LocalDateTime.now());
            redisTemplate.delete(SESSION_PREFIX + collectionCode);
            return;
        }

        // Tiền khách chuyển là tiền thật đã về: doanh nghiệp nhận đủ. Ký quỹ
        // của tài xế được trả lại — chỉ trong phạm vi đã giữ cho đơn này.
        BigDecimal refunded = escrowLedger.release(
                settlement.getDriverUserId(), settlement.getOrderId(), settlement.getOrderCode(), amount);
        Wallet driverWallet = lockWallet(settlement.getDriverUserId());
        Wallet businessWallet = lockWallet(settlement.getBusinessUserId());
        BigDecimal businessBefore = businessWallet.getBalance();
        businessWallet.setBalance(businessBefore.add(amount));

        if (refunded.signum() > 0) {
            transactionRepository.save(PaymentTransaction.builder()
                    .wallet(driverWallet).amount(refunded).orderId(settlement.getOrderId())
                    .referenceId(settlement.getDriverUserId()).referenceType(REFERENCE_TYPE)
                    .transactionType(TransactionType.DRIVER_ESCROW_REFUND).status(TransactionStatus.SUCCESS)
                    .description("Hoàn escrow do khách chuyển khoản đơn " + settlement.getOrderCode()).build());
        }

        PaymentTransaction businessTx = pending(contract).orElseGet(() -> PaymentTransaction.builder()
                .wallet(businessWallet).amount(amount).orderId(settlement.getOrderId())
                .referenceId(settlement.getDriverUserId()).referenceType(REFERENCE_TYPE)
                .transactionType(TransactionType.COD_REMITTANCE_TO_BUSINESS).build());
        businessTx.setWallet(businessWallet);
        businessTx.setAmount(amount);
        businessTx.setStatus(TransactionStatus.SUCCESS);
        businessTx.setReferenceCode(referenceCode);
        businessTx.setBalanceBefore(businessBefore);
        businessTx.setBalanceAfter(businessWallet.getBalance());
        businessTx.setDescription("Khách chuyển khoản tiền hàng đơn " + settlement.getOrderCode());
        transactionRepository.save(businessTx);

        settlement.setState(CodSettlementState.QR_SETTLED);
        settlement.setWinningReferenceCode(referenceCode);
        settlement.setSettledAt(LocalDateTime.now());
        redisTemplate.delete(SESSION_PREFIX + collectionCode);
    }

    /**
     * Huỷ một phần đơn COD: nhả ký quỹ của đúng các kiện trong hợp đồng
     * (order-service chỉ định), giữ nguyên phần thu hộ — tài xế có thể đã giao
     * kiện khác của đơn này ở chuyến trước, tiền hàng kiện đó vẫn phải chuyển
     * cho doanh nghiệp lúc tất toán.
     */
    @Transactional
    public void releaseEscrowForUnits(CodCollectionContractDto contract) {
        BigDecimal refunded = escrowLedger.release(
                contract.getDriverUserId(), contract.getOrderId(), contract.getOrderCode(), contract.getDeclaredValue());
        if (refunded.signum() > 0) {
            transactionRepository.save(PaymentTransaction.builder()
                    .wallet(lockWallet(contract.getDriverUserId())).amount(refunded).orderId(contract.getOrderId())
                    .referenceId(contract.getDriverUserId()).referenceType(REFERENCE_TYPE)
                    .transactionType(TransactionType.DRIVER_ESCROW_REFUND).status(TransactionStatus.SUCCESS)
                    .description("Hoàn escrow kiện bị huỷ đơn " + contract.getOrderCode()).build());
        }
    }

    @Transactional
    public void cancel(CodCollectionContractDto contract) {
        CodSettlement settlement = ensureAndLock(contract);
        if (settlement.getState() == CodSettlementState.CANCELLED) return;
        if (settlement.getState() != CodSettlementState.OPEN) {
            recordReview(settlement.getOrderId(), settlement.getDriverUserId(), null, settlement.getAmount(),
                    "Cancellation received after settlement " + settlement.getState(), settlement.getOrderCode());
            return;
        }
        BigDecimal refunded = escrowLedger.release(
                contract.getDriverUserId(), contract.getOrderId(), contract.getOrderCode(), contract.getDeclaredValue());
        if (refunded.signum() > 0) {
            transactionRepository.save(PaymentTransaction.builder()
                    .wallet(lockWallet(contract.getDriverUserId())).amount(refunded).orderId(contract.getOrderId())
                    .referenceId(contract.getDriverUserId()).referenceType(REFERENCE_TYPE)
                    .transactionType(TransactionType.DRIVER_ESCROW_REFUND).status(TransactionStatus.SUCCESS)
                    .description("Hoàn escrow huỷ/hoàn tất trả hàng đơn " + contract.getOrderCode()).build());
        }
        pending(contract).ifPresent(tx -> tx.setStatus(TransactionStatus.CANCELLED));
        settlement.setState(CodSettlementState.CANCELLED);
        settlement.setSettledAt(LocalDateTime.now());
    }

    /**
     * Phí ship của đơn COD khai giá 0 lúc giao xong: true nếu khách đã chuyển
     * khoản qua QR (tài xế không cầm tiền mặt). Còn OPEN thì chốt thành
     * CASH_SETTLED — tài xế đã chọn lại tiền mặt, webhook tới muộn sẽ vào
     * review. Không có dòng nào = thu tiền mặt như trước giờ.
     */
    @Transactional
    public boolean settleShippingFeeOnDelivery(String orderId, String fleetDriverId) {
        return closeShippingFee(orderId, fleetDriverId, CodSettlementState.CASH_SETTLED);
    }

    /** Giao thất bại rồi hoàn: true nếu người nhận đã trả phí ship qua QR trước đó. */
    @Transactional
    public boolean settleShippingFeeOnReturn(String orderId, String fleetDriverId) {
        return closeShippingFee(orderId, fleetDriverId, CodSettlementState.CANCELLED);
    }

    private boolean closeShippingFee(String orderId, String fleetDriverId, CodSettlementState openTarget) {
        Optional<String> driverUserId = walletKeyResolver.resolveDriverOwner(fleetDriverId);
        if (driverUserId.isEmpty()) {
            return false;
        }
        Optional<CodSettlement> found = settlementRepository.findForUpdate(orderId, driverUserId.get());
        if (found.isEmpty() || !CodCollectionContractDto.KIND_SHIPPING_FEE.equals(found.get().getKind())) {
            return false;
        }
        CodSettlement settlement = found.get();
        if (settlement.getState() == CodSettlementState.OPEN) {
            settlement.setState(openTarget);
            settlement.setSettledAt(LocalDateTime.now());
        }
        return settlement.getState() == CodSettlementState.QR_SETTLED;
    }

    private CodSettlement ensureAndLock(CodCollectionContractDto contract) {
        settlementRepository.insertOpenIfAbsent(contract.getOrderId(), contract.getDriverUserId(),
                contract.getFleetDriverId(), contract.getBusinessUserId(), contract.getOrderCode(),
                contract.kind(), contract.collectionAmount());
        CodSettlement settlement = settlementRepository
                .findForUpdate(contract.getOrderId(), contract.getDriverUserId())
                .orElseThrow(() -> new IllegalStateException("COD settlement row was not created."));
        if (!settlement.getFleetDriverId().equals(contract.getFleetDriverId())
                || !settlement.getBusinessUserId().equals(contract.getBusinessUserId())
                || !settlement.getKind().equals(contract.kind())
                || settlement.getAmount().compareTo(contract.collectionAmount()) != 0) {
            throw new IllegalStateException("COD settlement contract does not match its immutable source data.");
        }
        return settlement;
    }

    private Optional<PaymentTransaction> pending(CodCollectionContractDto contract) {
        return transactionRepository.findFirstByOrderIdAndReferenceIdAndTransactionTypeAndStatus(
                contract.getOrderId(), contract.getDriverUserId(),
                TransactionType.COD_REMITTANCE_TO_BUSINESS, TransactionStatus.PENDING);
    }

    private Wallet lockWallet(String userId) {
        walletRepository.insertIfAbsent(userId);
        return walletRepository.findByUserIdWithLock(userId)
                .orElseThrow(() -> new IllegalStateException("Wallet could not be locked: " + userId));
    }

    private void recordReview(String orderId, String driverUserId, String referenceCode,
                              BigDecimal amount, String reason, String content) {
        if (referenceCode != null && transactionRepository.findByReferenceCode(referenceCode).isPresent()) return;
        if (referenceCode == null && orderId != null && driverUserId != null
                && transactionRepository.existsByOrderIdAndReferenceIdAndTransactionTypeAndStatus(
                orderId, driverUserId, TransactionType.UNMATCHED_SEPAY_TRANSFER,
                TransactionStatus.NEEDS_REVIEW)) {
            return;
        }
        Wallet reviewWallet = lockWallet(SYSTEM_REVIEW_WALLET);
        transactionRepository.save(PaymentTransaction.builder()
                .wallet(reviewWallet)
                .amount(amount != null ? amount : BigDecimal.ZERO)
                .orderId(orderId)
                .referenceId(driverUserId)
                .referenceType(REFERENCE_TYPE)
                .transactionType(TransactionType.UNMATCHED_SEPAY_TRANSFER)
                .status(TransactionStatus.NEEDS_REVIEW)
                .referenceCode(referenceCode)
                .description(reason + " — nội dung: " + content)
                .build());
    }

    private DeliveryCollectionSessionDto readSession(String code) {
        String raw = redisTemplate.opsForValue().get(SESSION_PREFIX + code);
        if (raw == null) return null;
        try {
            return objectMapper.readValue(raw, DeliveryCollectionSessionDto.class);
        } catch (Exception ex) {
            return null;
        }
    }

    private void requireEligible(CodCollectionContractDto contract) {
        // COD (người nhận trả ship) hoặc đơn bất kỳ còn tiền hàng phải thu.
        if (contract == null || !contract.isCollectionEligible() || !contract.collectsFromRecipient()) {
            throw new IllegalStateException("Order portion is not eligible for COD collection.");
        }
    }

    private CodCollectionContractDto fromSession(DeliveryCollectionSessionDto session) {
        CodCollectionContractDto contract = new CodCollectionContractDto();
        contract.setOrderId(session.getOrderId());
        contract.setOrderCode(session.getOrderCode());
        contract.setFleetDriverId(session.getFleetDriverId());
        contract.setDriverUserId(session.getDriverUserId());
        contract.setBusinessUserId(session.getBusinessUserId());
        contract.setDeclaredValue(session.getDeclaredValue());
        contract.setCollectibleValue(session.getCollectibleValue());
        contract.setCollectionKind(session.getCollectionKind());
        contract.setShippingFee(session.getShippingFee());
        contract.setPaymentMethod("COD");
        contract.setCollectionEligible(true);
        return contract;
    }

    /**
     * Giao thất bại rồi hoàn hàng: tài xế không thu đồng nào nên ký quỹ COD
     * được nhả về tài xế, đúng như huỷ ({@link #cancel}). Hợp đồng dựng từ
     * event chứ không gọi lại order-service — lúc đó đơn có thể chưa commit
     * trạng thái cuối.
     */
    @Transactional
    public void cancelForReturn(OrderReturnedEvent event) {
        String driverUserId = walletKeyResolver.resolveDriverOwner(event.getDriverId())
                .orElseThrow(() -> new IllegalStateException(
                        "Cannot resolve Fleet driver to IAM wallet owner: " + event.getDriverId()));
        CodCollectionContractDto contract = new CodCollectionContractDto();
        contract.setOrderId(event.getOrderId());
        contract.setOrderCode(event.getOrderCode());
        contract.setFleetDriverId(event.getDriverId());
        contract.setDriverUserId(driverUserId);
        contract.setBusinessUserId(event.getBusinessUserId());
        contract.setDeclaredValue(event.getDeclaredValue());
        contract.setCollectibleValue(event.effectiveCodValue());
        contract.setPaymentMethod(event.getPaymentMethod());
        cancel(contract);
    }

    private CodCollectionContractDto fromEvent(OrderDeliveredEvent event, String driverUserId) {
        CodCollectionContractDto contract = new CodCollectionContractDto();
        contract.setOrderId(event.getOrderId());
        contract.setOrderCode(event.getOrderCode());
        contract.setFleetDriverId(event.getDriverId());
        contract.setDriverUserId(driverUserId);
        contract.setBusinessUserId(event.getBusinessUserId());
        contract.setDeclaredValue(event.getDeclaredValue());
        contract.setCollectibleValue(event.effectiveCodValue());
        contract.setPaymentMethod(event.getPaymentMethod());
        contract.setCollectionEligible(true);
        return contract;
    }
}
