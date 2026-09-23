package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.dto.*;
import fit.iuh.se.paymentservice.dto.event.OrderDeliveredEvent;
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

        Optional<PaymentTransaction> pending = transactionRepository
                .findFirstByOrderIdAndReferenceIdAndTransactionTypeAndStatus(
                        contract.getOrderId(), contract.getDriverUserId(),
                        TransactionType.COD_REMITTANCE_TO_BUSINESS, TransactionStatus.PENDING);
        if (pending.isEmpty()) {
            transactionRepository.save(PaymentTransaction.builder()
                    .wallet(lockWallet(contract.getBusinessUserId()))
                    .amount(contract.getDeclaredValue())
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
            recordReview(event.getOrderId(), driverUserId, null, event.getDeclaredValue(),
                    "Delivery arrived after COD settlement cancellation", event.getOrderCode());
            return;
        }

        Wallet driverWallet = lockWallet(driverUserId);
        Wallet businessWallet = lockWallet(event.getBusinessUserId());
        BigDecimal businessBefore = businessWallet.getBalance();
        requireHold(driverWallet, event.getDeclaredValue());
        driverWallet.setHoldBalance(driverWallet.getHoldBalance().subtract(event.getDeclaredValue()));
        businessWallet.setBalance(businessWallet.getBalance().add(event.getDeclaredValue()));

        transactionRepository.save(PaymentTransaction.builder()
                .wallet(driverWallet).amount(event.getDeclaredValue()).orderId(event.getOrderId())
                .referenceId(driverUserId).referenceType(REFERENCE_TYPE)
                .transactionType(TransactionType.DRIVER_ESCROW_REMITTED).status(TransactionStatus.SUCCESS)
                .description("Chuyển tiền hàng thu hộ đơn " + event.getOrderCode() + " cho doanh nghiệp").build());

        PaymentTransaction businessTx = pending(contract).orElseGet(() -> PaymentTransaction.builder()
                .wallet(businessWallet).amount(event.getDeclaredValue()).orderId(event.getOrderId())
                .referenceId(driverUserId).referenceType(REFERENCE_TYPE)
                .transactionType(TransactionType.COD_REMITTANCE_TO_BUSINESS).build());
        businessTx.setWallet(businessWallet);
        businessTx.setStatus(TransactionStatus.SUCCESS);
        businessTx.setBalanceBefore(businessBefore);
        businessTx.setBalanceAfter(businessWallet.getBalance());
        businessTx.setDescription("Nhận tiền mặt thu hộ đơn " + event.getOrderCode());
        transactionRepository.save(businessTx);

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

        Wallet driverWallet = lockWallet(settlement.getDriverUserId());
        Wallet businessWallet = lockWallet(settlement.getBusinessUserId());
        requireHold(driverWallet, amount);
        BigDecimal businessBefore = businessWallet.getBalance();
        driverWallet.setHoldBalance(driverWallet.getHoldBalance().subtract(amount));
        driverWallet.setBalance(driverWallet.getBalance().add(amount));
        businessWallet.setBalance(businessBefore.add(amount));

        transactionRepository.save(PaymentTransaction.builder()
                .wallet(driverWallet).amount(amount).orderId(settlement.getOrderId())
                .referenceId(settlement.getDriverUserId()).referenceType(REFERENCE_TYPE)
                .transactionType(TransactionType.DRIVER_ESCROW_REFUND).status(TransactionStatus.SUCCESS)
                .description("Hoàn escrow do khách chuyển khoản đơn " + settlement.getOrderCode()).build());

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

    @Transactional
    public void cancel(CodCollectionContractDto contract) {
        CodSettlement settlement = ensureAndLock(contract);
        if (settlement.getState() == CodSettlementState.CANCELLED) return;
        if (settlement.getState() != CodSettlementState.OPEN) {
            recordReview(settlement.getOrderId(), settlement.getDriverUserId(), null, settlement.getAmount(),
                    "Cancellation received after settlement " + settlement.getState(), settlement.getOrderCode());
            return;
        }
        Wallet driverWallet = lockWallet(contract.getDriverUserId());
        requireHold(driverWallet, contract.getDeclaredValue());
        driverWallet.setHoldBalance(driverWallet.getHoldBalance().subtract(contract.getDeclaredValue()));
        driverWallet.setBalance(driverWallet.getBalance().add(contract.getDeclaredValue()));
        transactionRepository.save(PaymentTransaction.builder()
                .wallet(driverWallet).amount(contract.getDeclaredValue()).orderId(contract.getOrderId())
                .referenceId(contract.getDriverUserId()).referenceType(REFERENCE_TYPE)
                .transactionType(TransactionType.DRIVER_ESCROW_REFUND).status(TransactionStatus.SUCCESS)
                .description("Hoàn escrow huỷ/hoàn tất trả hàng đơn " + contract.getOrderCode()).build());
        pending(contract).ifPresent(tx -> tx.setStatus(TransactionStatus.CANCELLED));
        settlement.setState(CodSettlementState.CANCELLED);
        settlement.setSettledAt(LocalDateTime.now());
    }

    private CodSettlement ensureAndLock(CodCollectionContractDto contract) {
        settlementRepository.insertOpenIfAbsent(contract.getOrderId(), contract.getDriverUserId(),
                contract.getFleetDriverId(), contract.getBusinessUserId(), contract.getOrderCode(),
                contract.getDeclaredValue());
        CodSettlement settlement = settlementRepository
                .findForUpdate(contract.getOrderId(), contract.getDriverUserId())
                .orElseThrow(() -> new IllegalStateException("COD settlement row was not created."));
        if (!settlement.getFleetDriverId().equals(contract.getFleetDriverId())
                || !settlement.getBusinessUserId().equals(contract.getBusinessUserId())
                || settlement.getAmount().compareTo(contract.getDeclaredValue()) != 0) {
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

    private void requireHold(Wallet driverWallet, BigDecimal amount) {
        if (driverWallet.getHoldBalance().compareTo(amount) < 0) {
            throw new IllegalStateException("Driver escrow is insufficient for atomic COD settlement.");
        }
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
        if (contract == null || !contract.isCollectionEligible()
                || !"COD".equalsIgnoreCase(contract.getPaymentMethod())) {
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
        contract.setPaymentMethod("COD");
        contract.setCollectionEligible(true);
        return contract;
    }

    private CodCollectionContractDto fromEvent(OrderDeliveredEvent event, String driverUserId) {
        CodCollectionContractDto contract = new CodCollectionContractDto();
        contract.setOrderId(event.getOrderId());
        contract.setOrderCode(event.getOrderCode());
        contract.setFleetDriverId(event.getDriverId());
        contract.setDriverUserId(driverUserId);
        contract.setBusinessUserId(event.getBusinessUserId());
        contract.setDeclaredValue(event.getDeclaredValue());
        contract.setPaymentMethod(event.getPaymentMethod());
        contract.setCollectionEligible(true);
        return contract;
    }
}
