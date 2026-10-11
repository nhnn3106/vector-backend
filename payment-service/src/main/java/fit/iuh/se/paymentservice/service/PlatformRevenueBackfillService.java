package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.entity.PaymentTransaction;
import fit.iuh.se.paymentservice.entity.PlatformRevenueEntry;
import fit.iuh.se.paymentservice.entity.PlatformRevenueKind;
import fit.iuh.se.paymentservice.entity.TransactionStatus;
import fit.iuh.se.paymentservice.entity.TransactionType;
import fit.iuh.se.paymentservice.entity.WithdrawalRequest;
import fit.iuh.se.paymentservice.entity.WithdrawalStatus;
import fit.iuh.se.paymentservice.repository.PaymentTransactionRepository;
import fit.iuh.se.paymentservice.repository.WithdrawalRequestRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.LocalDateTime;
import java.util.*;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Ghi bù sổ doanh thu nền tảng (phần cước + phí rút đã duyệt) cho các khoản phát sinh trước khi có sổ. Chạy
 * lại bao nhiêu lần cũng được (khoá {@code sourceKey} giống lúc ghi thật).
 *
 * <p>Phần cước lấy từ bút toán chia cước của tài xế. Mô tả của các bút toán đó
 * do CashflowAllocationService viết theo mẫu cố định, chứa đủ cước gộp, tỉ lệ
 * phí, phần nền tảng bù ưu đãi và số trả tài xế — đọc lại được chính xác.
 * Bút toán không khớp mẫu thì ước tính với phí mặc định và đánh dấu
 * {@code estimated}.
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class PlatformRevenueBackfillService {

    private static final BigDecimal DEFAULT_FEE_RATE = new BigDecimal("0.10");
    private static final String MONEY = "([\\d.]+)";

    /** CashflowAllocationService#processTripGrossEarnings — đơn trả trước / COD trả phí qua QR / đơn hoàn. */
    private static final Pattern NET_PAYOUT = Pattern.compile(
            "Thực nhận đơn (.+?) sau cấn trừ \\(cước gộp " + MONEY + " đ, phí nền tảng ([\\d.,]+)% -" + MONEY + " đ"
                    + "(?: \\(nâng phí để không vượt số doanh nghiệp trả " + MONEY + " đ\\))?"
                    + "(?:, gồm " + MONEY + " đ nền tảng bù ưu đãi)?");

    /** CashflowAllocationService#settleCodCashFare — đơn COD tài xế cầm tiền mặt phí ship. */
    private static final Pattern COD_FEE = Pattern.compile(
            "Phí nền tảng đơn COD (\\S+) \\(đã thu tiền mặt phí ship " + MONEY + " đ, phí ([\\d.,]+)%, thực nhận "
                    + MONEY + " đ(?:, gồm " + MONEY + " đ nền tảng bù ưu đãi)?");

    private static final List<TransactionType> TRIP_TYPES = List.of(
            TransactionType.NET_PAYOUT, TransactionType.MARGIN_LOAN_REPAYMENT, TransactionType.PLATFORM_FEE_DEDUCTION);

    private final PaymentTransactionRepository transactionRepository;
    private final WithdrawalRequestRepository withdrawalRequestRepository;
    private final PlatformRevenueLedger ledger;
    private final OrderRevenueContextClient orderContextClient;

    @Transactional
    public Map<String, Object> backfill() {
        Map<String, List<PaymentTransaction>> byOrderAndDriver = new LinkedHashMap<>();
        for (PaymentTransaction tx : transactionRepository.findByTransactionTypeIn(TRIP_TYPES)) {
            if (tx.getOrderId() == null || tx.getWallet() == null || tx.getStatus() != TransactionStatus.SUCCESS) {
                continue;
            }
            byOrderAndDriver.computeIfAbsent(tx.getOrderId() + "|" + tx.getWallet().getUserId(), ignored -> new ArrayList<>())
                    .add(tx);
        }
        Set<String> orderIds = new HashSet<>();
        byOrderAndDriver.values().forEach(list -> orderIds.add(list.get(0).getOrderId()));
        Map<String, OrderRevenueContextClient.OrderContext> contexts = orderContextClient.fetch(orderIds);

        int trips = 0, returns = 0, estimated = 0, missingOrder = 0, skipped = 0;
        for (List<PaymentTransaction> group : byOrderAndDriver.values()) {
            PaymentTransaction first = group.get(0);
            String driverUserId = first.getWallet().getUserId();
            OrderRevenueContextClient.OrderContext context = contexts.get(first.getOrderId());
            if (context == null) missingOrder++;

            Parsed parsed = parse(group);
            if (parsed == null) {
                skipped++;
                continue;
            }
            String paymentMethod = context != null && context.paymentMethod() != null ? context.paymentMethod()
                    : (parsed.cod ? "COD" : null);
            PlatformRevenueEntry entry = PlatformRevenueEntry.builder()
                    .kind(parsed.kind)
                    .sourceKey(PlatformRevenueLedger.tripKey(parsed.kind, first.getOrderId(), driverUserId))
                    .orderId(first.getOrderId())
                    .orderCode(context != null && context.orderCode() != null ? context.orderCode() : parsed.orderCode)
                    .driverUserId(driverUserId)
                    .businessUserId(context != null ? context.businessUserId() : null)
                    .paymentMethod(paymentMethod != null ? paymentMethod.toUpperCase() : null)
                    .serviceType(context != null && context.serviceType() != null ? context.serviceType().toUpperCase() : null)
                    .grossFare(parsed.gross)
                    .paidFare(parsed.paid)
                    .feeRate(parsed.rate)
                    .driverShare(parsed.driver)
                    .promotionSubsidy(parsed.gross.subtract(parsed.paid).max(BigDecimal.ZERO))
                    .platformAmount(parsed.paid.subtract(parsed.driver).max(BigDecimal.ZERO))
                    .estimated(parsed.estimated)
                    .occurredAt(PlatformRevenueLedger.toInstant(earliest(group)))
                    .build();
            if (ledger.saveIfAbsent(entry)) {
                if (parsed.kind == PlatformRevenueKind.RETURN_TRIP_FEE) returns++; else trips++;
                if (parsed.estimated) estimated++;
            }
        }

        int withdrawals = 0;
        for (WithdrawalRequest request : withdrawalRequestRepository.findByStatusOrderByRequestedAtAsc(WithdrawalStatus.APPROVED)) {
            if (ledger.recordWithdrawalFee(request)) withdrawals++;
        }

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("tripEntriesAdded", trips);
        result.put("returnEntriesAdded", returns);
        result.put("estimatedEntriesAdded", estimated);
        result.put("withdrawalFeesAdded", withdrawals);
        result.put("ordersNotFoundInOrderService", missingOrder);
        result.put("skippedGroups", skipped);
        log.info("Ghi bù sổ doanh thu nền tảng: {}", result);
        return result;
    }

    // ── Đọc lại bút toán chia cước ─────────────────────────────────────────

    record Parsed(PlatformRevenueKind kind, String orderCode, boolean cod, BigDecimal gross, BigDecimal paid,
                          BigDecimal rate, BigDecimal driver, boolean estimated) {
    }

    static Parsed parse(List<PaymentTransaction> group) {
        for (PaymentTransaction tx : group) {
            if (tx.getTransactionType() == TransactionType.NET_PAYOUT && tx.getDescription() != null) {
                Matcher m = NET_PAYOUT.matcher(tx.getDescription());
                if (m.find()) {
                    String ref = m.group(1);
                    BigDecimal gross = money(m.group(2));
                    BigDecimal rate = percent(m.group(3));
                    BigDecimal fee = money(m.group(4));
                    BigDecimal cappedPaid = m.group(5) != null ? money(m.group(5)) : null;
                    BigDecimal subsidy = m.group(6) != null ? money(m.group(6)) : BigDecimal.ZERO;
                    BigDecimal paid = cappedPaid != null ? cappedPaid : gross.subtract(subsidy);
                    BigDecimal driver = cappedPaid != null ? cappedPaid : gross.subtract(fee);
                    return new Parsed(kindOf(ref), stripReturn(ref), false, gross, paid, rate, driver, false);
                }
            }
            if (tx.getTransactionType() == TransactionType.PLATFORM_FEE_DEDUCTION && tx.getDescription() != null) {
                Matcher m = COD_FEE.matcher(tx.getDescription());
                if (m.find()) {
                    BigDecimal collected = money(m.group(2));
                    BigDecimal rate = percent(m.group(3));
                    BigDecimal driver = money(m.group(4));
                    BigDecimal subsidy = m.group(5) != null ? money(m.group(5)) : BigDecimal.ZERO;
                    return new Parsed(PlatformRevenueKind.TRIP_FEE, m.group(1), true, collected.add(subsidy), collected,
                            rate, driver, false);
                }
            }
        }
        // Không khớp mẫu: tài xế thực nhận (gồm phần cấn nợ vay) coi như cước × (1 - phí mặc định).
        BigDecimal driver = group.stream()
                .filter(tx -> tx.getTransactionType() != TransactionType.PLATFORM_FEE_DEDUCTION)
                .map(PaymentTransaction::getAmount).filter(Objects::nonNull)
                .reduce(BigDecimal.ZERO, BigDecimal::add);
        if (driver.signum() <= 0) {
            return null;
        }
        BigDecimal paid = driver.divide(BigDecimal.ONE.subtract(DEFAULT_FEE_RATE), 0, RoundingMode.HALF_UP);
        boolean isReturn = group.stream().anyMatch(tx -> tx.getDescription() != null && tx.getDescription().contains("(hoàn hàng)"));
        return new Parsed(isReturn ? PlatformRevenueKind.RETURN_TRIP_FEE : PlatformRevenueKind.TRIP_FEE, null, false,
                paid, paid, DEFAULT_FEE_RATE, driver, true);
    }

    private static PlatformRevenueKind kindOf(String ref) {
        return ref.contains("(hoàn hàng)") ? PlatformRevenueKind.RETURN_TRIP_FEE : PlatformRevenueKind.TRIP_FEE;
    }

    private static String stripReturn(String ref) {
        return ref.replace("(hoàn hàng)", "").trim();
    }

    /** "46.500" → 46500 (định dạng vi-VN, dấu chấm phân cách hàng nghìn). */
    private static BigDecimal money(String text) {
        return new BigDecimal(text.replace(".", ""));
    }

    /** "10" / "7.5" (toPlainString) → 0.10 / 0.075. */
    private static BigDecimal percent(String text) {
        return new BigDecimal(text.replace(",", ".")).divide(BigDecimal.valueOf(100), 4, RoundingMode.HALF_UP);
    }

    private static LocalDateTime earliest(List<PaymentTransaction> group) {
        return group.stream().map(PaymentTransaction::getCreatedAt).filter(Objects::nonNull)
                .min(Comparator.naturalOrder()).orElse(null);
    }
}
