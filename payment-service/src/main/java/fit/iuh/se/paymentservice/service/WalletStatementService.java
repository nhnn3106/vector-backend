package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.dto.WalletStatementRequest;
import fit.iuh.se.paymentservice.dto.WalletStatementResponse;
import fit.iuh.se.paymentservice.entity.Wallet;
import fit.iuh.se.paymentservice.repository.PaymentTransactionRepository;
import fit.iuh.se.paymentservice.repository.WalletRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeParseException;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * Phần "đối soát ví" của bảng kê đối soát doanh nghiệp (order-service gọi nội
 * bộ rồi ghép với phần đơn hàng). Chỉ đọc: không tạo ví, không ghi sổ.
 */
@Service
@RequiredArgsConstructor
public class WalletStatementService {

    /** Đủ cho một năm dương lịch kèm vài ngày lệch múi giờ. */
    static final Duration MAX_PERIOD = Duration.ofDays(370);

    /**
     * createdAt/updatedAt của sổ là LocalDateTime do Hibernate gán theo múi giờ
     * mặc định của JVM (container docker chạy UTC). Đổi mốc kỳ sang đúng múi giờ
     * đó thì so sánh mới khớp, dù service chạy ở đâu.
     */
    private final ZoneId ledgerZone = ZoneId.systemDefault();

    private final WalletRepository walletRepository;
    private final PaymentTransactionRepository transactionRepository;

    /**
     * REPEATABLE READ để số dư ví và sổ giao dịch được đọc trên cùng một bản
     * chụp — một bút toán commit chen giữa hai lần đọc sẽ tạo chênh lệch giả.
     */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public WalletStatementResponse build(WalletStatementRequest request) {
        Instant fromInstant = parseInstant(request.getFrom(), "from");
        Instant toInstant = parseInstant(request.getTo(), "to");
        if (!fromInstant.isBefore(toInstant)) {
            throw new IllegalArgumentException("Đầu kỳ phải trước cuối kỳ.");
        }
        if (Duration.between(fromInstant, toInstant).compareTo(MAX_PERIOD) > 0) {
            throw new IllegalArgumentException("Kỳ đối soát tối đa " + MAX_PERIOD.toDays() + " ngày.");
        }

        Optional<Wallet> wallet = walletRepository.findByUserId(request.getUserId());
        List<WalletStatementCalculator.Entry> entries = wallet
                .map(found -> transactionRepository.findByWalletId(found.getId()).stream()
                        .map(WalletStatementCalculator.Entry::of)
                        .toList())
                .orElse(List.of());
        WalletStatementCalculator.Balances current = wallet
                .map(found -> new WalletStatementCalculator.Balances(nz(found.getBalance()), nz(found.getHoldBalance())))
                .orElse(WalletStatementCalculator.Balances.ZERO);

        WalletStatementCalculator.Result result = WalletStatementCalculator.compute(entries, current,
                toLedgerTime(fromInstant), toLedgerTime(toInstant), request.getOrderIds());

        return WalletStatementResponse.builder()
                .userId(request.getUserId())
                .walletFound(wallet.isPresent())
                .currency(wallet.map(Wallet::getCurrency).orElse("VND"))
                .periodStart(fromInstant.toString())
                .periodEnd(toInstant.toString())
                .generatedAt(Instant.now().toString())
                .opening(balances(result.opening()))
                .closing(balances(result.ledgerClosing()))
                .walletClosing(balances(result.walletClosing()))
                .currentWallet(balances(result.currentWallet()))
                .difference(balances(result.difference()))
                .unrecordedAdjustments(result.unrecordedAdjustments())
                .balanced(result.balanced())
                .categories(result.categories().stream()
                        .map(total -> WalletStatementResponse.CategoryLine.builder()
                                .category(total.category().name())
                                .count(total.count())
                                .amount(total.amount())
                                .availableDelta(total.availableDelta())
                                .heldDelta(total.heldDelta())
                                .totalDelta(total.totalDelta())
                                .build())
                        .toList())
                .movements(result.periodEvents().stream()
                        .map(event -> WalletStatementResponse.Movement.builder()
                                .transactionId(event.transactionId())
                                .category(event.category().name())
                                .at(toInstantString(event.at()))
                                .amount(event.amount())
                                .availableDelta(event.availableDelta())
                                .heldDelta(event.heldDelta())
                                .totalDelta(event.totalDelta())
                                .transactionType(event.transactionType() != null ? event.transactionType().name() : null)
                                .status(event.status() != null ? event.status().name() : null)
                                .orderId(event.orderId())
                                .description(event.description())
                                .referenceCode(event.referenceCode())
                                .build())
                        .toList())
                .orderLedger(orderLedger(result.orderLedger()))
                .build();
    }

    private static Map<String, WalletStatementResponse.OrderLedger> orderLedger(
            Map<String, WalletStatementCalculator.OrderLedger> source) {
        Map<String, WalletStatementResponse.OrderLedger> target = new LinkedHashMap<>();
        source.forEach((orderId, ledger) -> target.put(orderId, WalletStatementResponse.OrderLedger.builder()
                .held(ledger.held())
                .settled(ledger.settled())
                .refunded(ledger.refunded())
                .codCredited(ledger.codCredited())
                .returnFee(ledger.returnFee())
                .failedDeliveryFee(ledger.failedDeliveryFee())
                .build()));
        return target;
    }

    private static WalletStatementResponse.Balances balances(WalletStatementCalculator.Balances value) {
        return WalletStatementResponse.Balances.builder()
                .available(value.available())
                .held(value.held())
                .total(value.total())
                .build();
    }

    private LocalDateTime toLedgerTime(Instant instant) {
        return LocalDateTime.ofInstant(instant, ledgerZone);
    }

    private String toInstantString(LocalDateTime time) {
        return time.atZone(ledgerZone).toInstant().toString();
    }

    private static Instant parseInstant(String value, String field) {
        try {
            return Instant.parse(value);
        } catch (DateTimeParseException | NullPointerException ex) {
            throw new IllegalArgumentException("Mốc thời gian '" + field + "' không hợp lệ (cần ISO-8601, vd. 2026-09-30T17:00:00Z).");
        }
    }

    private static BigDecimal nz(BigDecimal value) {
        return value != null ? value : BigDecimal.ZERO;
    }
}
