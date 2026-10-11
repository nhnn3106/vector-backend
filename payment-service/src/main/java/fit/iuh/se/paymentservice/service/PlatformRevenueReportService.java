package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.entity.PaymentTransaction;
import fit.iuh.se.paymentservice.entity.PlatformRevenueEntry;
import fit.iuh.se.paymentservice.entity.PlatformRevenueKind;
import fit.iuh.se.paymentservice.entity.Wallet;
import fit.iuh.se.paymentservice.entity.WithdrawalRequest;
import fit.iuh.se.paymentservice.entity.WithdrawalStatus;
import fit.iuh.se.paymentservice.repository.DriverEscrowRepository;
import fit.iuh.se.paymentservice.repository.PlatformRevenueEntryRepository;
import fit.iuh.se.paymentservice.repository.WalletRepository;
import fit.iuh.se.paymentservice.repository.WithdrawalRequestRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.*;
import java.util.function.Function;

/**
 * Báo cáo doanh thu nền tảng từ {@link PlatformRevenueEntry}. Ngày tính theo
 * giờ Việt Nam; một khoản thuộc kỳ theo lúc tiền được chia (đơn giao/hoàn
 * xong, lệnh rút được duyệt).
 */
@Service
@RequiredArgsConstructor
public class PlatformRevenueReportService {

    public static final ZoneId VIETNAM = ZoneId.of("Asia/Ho_Chi_Minh");
    private static final int MAX_DAYS = 366;
    private static final int MAX_EXPORT_ROWS = 10_000;
    private static final int TOP_BUSINESSES = 10;

    private final PlatformRevenueEntryRepository entryRepository;
    private final PaymentReviewService paymentReviewService;
    private final WalletRepository walletRepository;
    private final WithdrawalRequestRepository withdrawalRequestRepository;
    private final DriverEscrowRepository driverEscrowRepository;

    @Transactional(readOnly = true)
    public Map<String, Object> report(LocalDate fromDate, LocalDate toDate, String groupBy) {
        LocalDate[] range = normalize(fromDate, toDate);
        boolean byMonth = "month".equalsIgnoreCase(groupBy);
        List<PlatformRevenueEntry> entries = load(range[0], range[1]);

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("fromDate", range[0].toString());
        result.put("toDate", range[1].toString());
        result.put("groupBy", byMonth ? "month" : "day");
        result.put("generatedAt", Instant.now().toString());
        result.put("summary", summary(entries));
        result.put("series", series(entries, range[0], range[1], byMonth));
        Map<String, Object> breakdowns = new LinkedHashMap<>();
        breakdowns.put("byPaymentMethod", breakdown(entries, entry -> orDefault(entry.getPaymentMethod(), "UNKNOWN")));
        breakdowns.put("byServiceType", breakdown(entries, entry -> orDefault(entry.getServiceType(), "UNKNOWN")));
        breakdowns.put("byFeeRate", breakdown(entries, entry -> entry.getFeeRate() == null ? "UNKNOWN"
                : entry.getFeeRate().stripTrailingZeros().toPlainString()));
        breakdowns.put("byOutcome", breakdown(entries,
                entry -> entry.getKind() == PlatformRevenueKind.RETURN_TRIP_FEE ? "RETURNED" : "DELIVERED"));
        result.put("breakdowns", breakdowns);
        result.put("topBusinesses", topBusinesses(entries));
        result.put("reconciliation", reconciliation());
        return result;
    }

    /** Từng khoản trong kỳ — cho file Excel chi tiết. */
    @Transactional(readOnly = true)
    public List<Map<String, Object>> entries(LocalDate fromDate, LocalDate toDate) {
        LocalDate[] range = normalize(fromDate, toDate);
        return load(range[0], range[1]).stream()
                .limit(MAX_EXPORT_ROWS)
                .map(PlatformRevenueReportService::toRow)
                .toList();
    }

    // ── Tổng hợp ───────────────────────────────────────────────────────────

    private Map<String, Object> summary(List<PlatformRevenueEntry> entries) {
        Totals trips = new Totals();
        BigDecimal withdrawalFees = BigDecimal.ZERO;
        int withdrawalCount = 0;
        int estimated = 0;
        Set<String> deliveredOrders = new HashSet<>();
        Set<String> returnedOrders = new HashSet<>();
        for (PlatformRevenueEntry entry : entries) {
            if (entry.isEstimated()) estimated++;
            switch (entry.getKind()) {
                case TRIP_FEE -> { trips.add(entry); deliveredOrders.add(entry.getOrderId()); }
                case RETURN_TRIP_FEE -> { trips.add(entry); returnedOrders.add(entry.getOrderId()); }
                case WITHDRAWAL_FEE -> { withdrawalFees = withdrawalFees.add(entry.getPlatformAmount()); withdrawalCount++; }
            }
        }
        Set<String> allOrders = new HashSet<>(deliveredOrders);
        allOrders.addAll(returnedOrders);

        Map<String, Object> summary = new LinkedHashMap<>();
        summary.put("grossFare", trips.gross);
        summary.put("promotionSubsidy", trips.subsidy);
        summary.put("paidFare", trips.paid);
        summary.put("driverShare", trips.driver);
        summary.put("tripRevenue", trips.revenue);
        summary.put("withdrawalFees", withdrawalFees);
        summary.put("totalRevenue", trips.revenue.add(withdrawalFees));
        summary.put("marginRate", ratio(trips.revenue, trips.paid));
        summary.put("orderCount", allOrders.size());
        summary.put("deliveredOrderCount", deliveredOrders.size());
        summary.put("returnedOrderCount", returnedOrders.size());
        summary.put("tripEntryCount", trips.count);
        summary.put("withdrawalCount", withdrawalCount);
        summary.put("estimatedEntryCount", estimated);
        return summary;
    }

    private List<Map<String, Object>> series(List<PlatformRevenueEntry> entries, LocalDate from, LocalDate to, boolean byMonth) {
        DateTimeFormatter format = DateTimeFormatter.ofPattern(byMonth ? "yyyy-MM" : "yyyy-MM-dd");
        Map<String, SeriesPoint> points = new LinkedHashMap<>();
        for (LocalDate day = byMonth ? from.withDayOfMonth(1) : from; !day.isAfter(to);
             day = byMonth ? day.plusMonths(1) : day.plusDays(1)) {
            points.put(day.format(format), new SeriesPoint());
        }
        for (PlatformRevenueEntry entry : entries) {
            String key = entry.getOccurredAt().atZone(VIETNAM).toLocalDate().format(format);
            SeriesPoint point = points.computeIfAbsent(key, ignored -> new SeriesPoint());
            switch (entry.getKind()) {
                case TRIP_FEE, RETURN_TRIP_FEE -> {
                    point.trips.add(entry);
                    if (entry.getOrderId() != null) point.orders.add(entry.getOrderId());
                }
                case WITHDRAWAL_FEE -> point.withdrawalFees = point.withdrawalFees.add(entry.getPlatformAmount());
            }
        }
        List<Map<String, Object>> rows = new ArrayList<>();
        points.forEach((period, point) -> {
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("period", period);
            row.put("paidFare", point.trips.paid);
            row.put("driverShare", point.trips.driver);
            row.put("tripRevenue", point.trips.revenue);
            row.put("withdrawalFees", point.withdrawalFees);
            row.put("totalRevenue", point.trips.revenue.add(point.withdrawalFees));
            row.put("orderCount", point.orders.size());
            rows.add(row);
        });
        return rows;
    }

    /** Chia nhỏ phần doanh thu cước (phí rút/T0 không gắn với đơn). */
    private List<Map<String, Object>> breakdown(List<PlatformRevenueEntry> entries,
                                                Function<PlatformRevenueEntry, String> keyOf) {
        Map<String, Totals> groups = new TreeMap<>();
        Map<String, Set<String>> orders = new HashMap<>();
        for (PlatformRevenueEntry entry : entries) {
            if (!isTrip(entry)) continue;
            String key = keyOf.apply(entry);
            groups.computeIfAbsent(key, ignored -> new Totals()).add(entry);
            if (entry.getOrderId() != null) orders.computeIfAbsent(key, ignored -> new HashSet<>()).add(entry.getOrderId());
        }
        List<Map<String, Object>> rows = new ArrayList<>();
        groups.forEach((key, totals) -> rows.add(totals.toRow(key, orders.getOrDefault(key, Set.of()).size())));
        rows.sort(Comparator.comparing((Map<String, Object> row) -> (BigDecimal) row.get("revenue")).reversed());
        return rows;
    }

    private List<Map<String, Object>> topBusinesses(List<PlatformRevenueEntry> entries) {
        Map<String, Totals> groups = new HashMap<>();
        Map<String, Set<String>> orders = new HashMap<>();
        for (PlatformRevenueEntry entry : entries) {
            if (!isTrip(entry) || entry.getBusinessUserId() == null) continue;
            groups.computeIfAbsent(entry.getBusinessUserId(), ignored -> new Totals()).add(entry);
            orders.computeIfAbsent(entry.getBusinessUserId(), ignored -> new HashSet<>()).add(entry.getOrderId());
        }
        return groups.entrySet().stream()
                .sorted(Comparator.comparing((Map.Entry<String, Totals> group) -> group.getValue().revenue)
                        .thenComparing(group -> group.getValue().paid).reversed())
                .limit(TOP_BUSINESSES)
                .map(group -> {
                    Map<String, Object> row = group.getValue().toRow(group.getKey(), orders.get(group.getKey()).size());
                    row.put("businessUserId", group.getKey());
                    return row;
                })
                .toList();
    }

    /** Ảnh chụp hiện tại các khoản KHÔNG phải doanh thu nhưng cần biết khi đọc số. */
    private Map<String, Object> reconciliation() {
        List<PaymentTransaction> reviews = paymentReviewService.findPendingReviews();
        List<Wallet> negative = walletRepository.findByBalanceLessThan(BigDecimal.ZERO).stream()
                .filter(wallet -> wallet.getUserId() == null || !wallet.getUserId().startsWith("SYSTEM_"))
                .toList();
        List<WithdrawalRequest> pending = withdrawalRequestRepository.findByStatusOrderByRequestedAtAsc(WithdrawalStatus.PENDING);

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("unmatchedTransferCount", reviews.size());
        result.put("unmatchedTransferAmount", sum(reviews, PaymentTransaction::getAmount));
        result.put("negativeWalletCount", negative.size());
        result.put("negativeWalletAmount", sum(negative, Wallet::getBalance).negate());
        result.put("pendingWithdrawalCount", pending.size());
        result.put("pendingWithdrawalAmount", sum(pending, WithdrawalRequest::getAmount));
        result.put("driverEscrowHeld", nz(driverEscrowRepository.sumOutstanding()));
        return result;
    }

    // ── Hỗ trợ ─────────────────────────────────────────────────────────────

    private List<PlatformRevenueEntry> load(LocalDate from, LocalDate to) {
        Instant start = from.atStartOfDay(VIETNAM).toInstant();
        Instant end = to.plusDays(1).atStartOfDay(VIETNAM).toInstant();
        return entryRepository.findByOccurredAtGreaterThanEqualAndOccurredAtLessThanOrderByOccurredAtAsc(start, end);
    }

    private static LocalDate[] normalize(LocalDate fromDate, LocalDate toDate) {
        LocalDate today = LocalDate.now(VIETNAM);
        LocalDate to = toDate != null ? toDate : today;
        LocalDate from = fromDate != null ? fromDate : to.withDayOfMonth(1);
        if (from.isAfter(to)) {
            throw new IllegalArgumentException("Ngày bắt đầu phải trước ngày kết thúc.");
        }
        if (from.plusDays(MAX_DAYS).isBefore(to)) {
            throw new IllegalArgumentException("Khoảng ngày tối đa là " + MAX_DAYS + " ngày.");
        }
        return new LocalDate[]{from, to};
    }

    private static boolean isTrip(PlatformRevenueEntry entry) {
        return entry.getKind() == PlatformRevenueKind.TRIP_FEE || entry.getKind() == PlatformRevenueKind.RETURN_TRIP_FEE;
    }

    private static Map<String, Object> toRow(PlatformRevenueEntry entry) {
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("occurredAt", entry.getOccurredAt().toString());
        row.put("kind", entry.getKind().name());
        row.put("orderId", entry.getOrderId());
        row.put("orderCode", entry.getOrderCode());
        row.put("referenceCode", entry.getReferenceCode());
        row.put("businessUserId", entry.getBusinessUserId());
        row.put("driverUserId", entry.getDriverUserId());
        row.put("payerUserId", entry.getPayerUserId());
        row.put("paymentMethod", entry.getPaymentMethod());
        row.put("serviceType", entry.getServiceType());
        row.put("grossFare", entry.getGrossFare());
        row.put("promotionSubsidy", entry.getPromotionSubsidy());
        row.put("paidFare", entry.getPaidFare());
        row.put("feeRate", entry.getFeeRate());
        row.put("driverShare", entry.getDriverShare());
        row.put("platformAmount", entry.getPlatformAmount());
        row.put("estimated", entry.isEstimated());
        return row;
    }

    private static BigDecimal ratio(BigDecimal part, BigDecimal whole) {
        return whole.signum() > 0 ? part.divide(whole, 4, RoundingMode.HALF_UP) : BigDecimal.ZERO;
    }

    private static <T> BigDecimal sum(Collection<T> items, Function<T, BigDecimal> value) {
        return items.stream().map(value).map(PlatformRevenueReportService::nz).reduce(BigDecimal.ZERO, BigDecimal::add);
    }

    private static BigDecimal nz(BigDecimal value) {
        return value != null ? value : BigDecimal.ZERO;
    }

    private static String orDefault(String value, String fallback) {
        return value != null && !value.isBlank() ? value : fallback;
    }

    /** Cộng dồn phần cước. */
    private static final class Totals {
        BigDecimal gross = BigDecimal.ZERO;
        BigDecimal subsidy = BigDecimal.ZERO;
        BigDecimal paid = BigDecimal.ZERO;
        BigDecimal driver = BigDecimal.ZERO;
        BigDecimal revenue = BigDecimal.ZERO;
        int count;

        void add(PlatformRevenueEntry entry) {
            gross = gross.add(nz(entry.getGrossFare()));
            subsidy = subsidy.add(nz(entry.getPromotionSubsidy()));
            paid = paid.add(nz(entry.getPaidFare()));
            driver = driver.add(nz(entry.getDriverShare()));
            revenue = revenue.add(nz(entry.getPlatformAmount()));
            count++;
        }

        Map<String, Object> toRow(String key, int orderCount) {
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("key", key);
            row.put("orderCount", orderCount);
            row.put("grossFare", gross);
            row.put("promotionSubsidy", subsidy);
            row.put("paidFare", paid);
            row.put("driverShare", driver);
            row.put("revenue", revenue);
            row.put("marginRate", ratio(revenue, paid));
            return row;
        }
    }

    private static final class SeriesPoint {
        final Totals trips = new Totals();
        final Set<String> orders = new HashSet<>();
        BigDecimal withdrawalFees = BigDecimal.ZERO;
    }
}
