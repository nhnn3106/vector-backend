package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.entity.PlatformRevenueEntry;
import fit.iuh.se.paymentservice.entity.PlatformRevenueKind;
import fit.iuh.se.paymentservice.entity.WithdrawalStatus;
import fit.iuh.se.paymentservice.repository.DriverEscrowRepository;
import fit.iuh.se.paymentservice.repository.PlatformRevenueEntryRepository;
import fit.iuh.se.paymentservice.repository.WalletRepository;
import fit.iuh.se.paymentservice.repository.WithdrawalRequestRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;

import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class PlatformRevenueReportServiceTest {
    @Mock private PlatformRevenueEntryRepository entryRepository;
    @Mock private PaymentReviewService paymentReviewService;
    @Mock private WalletRepository walletRepository;
    @Mock private WithdrawalRequestRepository withdrawalRequestRepository;
    @Mock private DriverEscrowRepository driverEscrowRepository;
    @InjectMocks private PlatformRevenueReportService service;

    private static final LocalDate DAY_1 = LocalDate.of(2026, 10, 1);
    private static final LocalDate DAY_3 = LocalDate.of(2026, 10, 3);

    /** 23:30 giờ Việt Nam ngày đó — vẫn thuộc ngày đó dù là 16:30 UTC. */
    private static Instant vnLateEvening(LocalDate day) {
        return LocalDateTime.of(day, java.time.LocalTime.of(23, 30))
                .atZone(PlatformRevenueReportService.VIETNAM).toInstant();
    }

    private static PlatformRevenueEntry trip(PlatformRevenueKind kind, String orderId, String business, String method,
                                             String gross, String paid, String driver, LocalDate day) {
        BigDecimal paidFare = new BigDecimal(paid);
        BigDecimal driverShare = new BigDecimal(driver);
        return PlatformRevenueEntry.builder()
                .kind(kind).orderId(orderId).businessUserId(business).paymentMethod(method).serviceType("STANDARD")
                .grossFare(new BigDecimal(gross)).paidFare(paidFare).driverShare(driverShare)
                .promotionSubsidy(new BigDecimal(gross).subtract(paidFare))
                .feeRate(new BigDecimal("0.10"))
                .platformAmount(paidFare.subtract(driverShare))
                .occurredAt(vnLateEvening(day))
                .build();
    }

    @BeforeEach
    void setUp() {
        when(entryRepository.findByOccurredAtGreaterThanEqualAndOccurredAtLessThanOrderByOccurredAtAsc(any(), any()))
                .thenReturn(List.of(
                        trip(PlatformRevenueKind.TRIP_FEE, "o1", "biz-a", "PREPAID", "20000", "20000", "18000", DAY_1),
                        // Đơn chia 2 tài xế: một đơn, hai dòng.
                        trip(PlatformRevenueKind.TRIP_FEE, "o2", "biz-b", "COD", "10000", "9500", "9000", DAY_3),
                        trip(PlatformRevenueKind.TRIP_FEE, "o2", "biz-b", "COD", "10000", "9500", "9000", DAY_3),
                        trip(PlatformRevenueKind.RETURN_TRIP_FEE, "o3", "biz-a", "PREPAID", "15000", "15000", "13500", DAY_3),
                        PlatformRevenueEntry.builder().kind(PlatformRevenueKind.WITHDRAWAL_FEE)
                                .platformAmount(new BigDecimal("5500")).occurredAt(vnLateEvening(DAY_1)).build()));
        when(paymentReviewService.findPendingReviews()).thenReturn(List.of());
        when(walletRepository.findByBalanceLessThan(any())).thenReturn(List.of());
        when(withdrawalRequestRepository.findByStatusOrderByRequestedAtAsc(WithdrawalStatus.PENDING)).thenReturn(List.of());
        when(driverEscrowRepository.sumOutstanding()).thenReturn(BigDecimal.ZERO);
    }

    @Test
    @SuppressWarnings("unchecked")
    void summaryAddsTripRevenueAndFees() {
        Map<String, Object> report = service.report(DAY_1, DAY_3, "day");
        Map<String, Object> summary = (Map<String, Object>) report.get("summary");

        assertThat((BigDecimal) summary.get("paidFare")).isEqualByComparingTo("54000");
        assertThat((BigDecimal) summary.get("driverShare")).isEqualByComparingTo("49500");
        assertThat((BigDecimal) summary.get("tripRevenue")).isEqualByComparingTo("4500");
        assertThat((BigDecimal) summary.get("promotionSubsidy")).isEqualByComparingTo("1000");
        assertThat((BigDecimal) summary.get("withdrawalFees")).isEqualByComparingTo("5500");
        assertThat((BigDecimal) summary.get("totalRevenue")).isEqualByComparingTo("10000");
        // Cước thực thu = trả tài xế + doanh thu cước.
        assertThat(((BigDecimal) summary.get("driverShare")).add((BigDecimal) summary.get("tripRevenue")))
                .isEqualByComparingTo((BigDecimal) summary.get("paidFare"));
        assertThat(summary.get("orderCount")).isEqualTo(3);
        assertThat(summary.get("returnedOrderCount")).isEqualTo(1);
    }

    @Test
    @SuppressWarnings("unchecked")
    void seriesIsZeroFilledAndUsesVietnamDates() {
        List<Map<String, Object>> series = (List<Map<String, Object>>) service.report(DAY_1, DAY_3, "day").get("series");

        assertThat(series).extracting(row -> row.get("period")).containsExactly("2026-10-01", "2026-10-02", "2026-10-03");
        assertThat((BigDecimal) series.get(0).get("totalRevenue")).isEqualByComparingTo("7500");
        assertThat((BigDecimal) series.get(1).get("totalRevenue")).isEqualByComparingTo("0");
        assertThat((BigDecimal) series.get(2).get("tripRevenue")).isEqualByComparingTo("2500");
        assertThat(series.get(2).get("orderCount")).isEqualTo(2);
    }

    @Test
    @SuppressWarnings("unchecked")
    void topBusinessesAreRankedByRevenue() {
        List<Map<String, Object>> top = (List<Map<String, Object>>) service.report(DAY_1, DAY_3, "day").get("topBusinesses");

        assertThat(top).extracting(row -> row.get("businessUserId")).containsExactly("biz-a", "biz-b");
        assertThat((BigDecimal) top.get(0).get("revenue")).isEqualByComparingTo("3500");
        assertThat(top.get(1).get("orderCount")).isEqualTo(1);
    }

    @Test
    void invalidRangesAreRejected() {
        assertThatThrownBy(() -> service.report(DAY_3, DAY_1, "day")).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> service.report(DAY_1.minusYears(2), DAY_1, "day")).isInstanceOf(IllegalArgumentException.class);
    }
}
