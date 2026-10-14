package fit.iuh.se.orderservice.service.promotion;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.Set;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;

class PromotionRulesTest {

    @ParameterizedTest(name = "cước {2}, trần {0}, tỉ lệ {1} → giảm {3}")
    @CsvSource({
            // giảm cố định: không quá cước
            "25000, , 40000, 25000",
            "25000, , 18000, 18000",
            // giảm %: làm tròn tới 1.000đ, không quá trần, không quá cước
            "30000, 0.20, 40000, 8000",
            "30000, 0.20, 53400, 11000",
            "30000, 0.50, 100000, 30000",
            "30000, 1.00, 12000, 12000",
    })
    void discountRespectsTheCapTheRateAndTheFare(String cap, String rate, String fee, String expected) {
        BigDecimal discount = PromotionRules.discountFor(new BigDecimal(cap),
                rate == null ? null : new BigDecimal(rate), new BigDecimal(fee));
        assertEquals(0, new BigDecimal(expected).compareTo(discount), () -> "was " + discount);
    }

    @ParameterizedTest(name = "{0} đơn, mốc {1}, lặp {2}, tối đa {3} → {4} voucher")
    @CsvSource({
            "2, 3, false, 1, 0",
            "3, 3, false, 1, 1",
            "9, 3, false, 1, 1",
            "9, 3, true, 5, 3",
            "20, 3, true, 2, 2",
    })
    void entitlementFollowsTheMilestoneAndTheCap(int completed, int required, boolean repeatable, int max, int expected) {
        assertEquals(expected, PromotionRules.entitledVouchers(completed, required, repeatable, max));
    }

    @Test
    void progressCountsTowardTheNextUnissuedVoucher() {
        assertEquals(2, PromotionRules.ordersToNextVoucher(1, 3, 0, false, 1));
        assertEquals(0, PromotionRules.ordersToNextVoucher(3, 3, 0, false, 1));
        assertNull(PromotionRules.ordersToNextVoucher(5, 3, 1, false, 1));
        assertEquals(1, PromotionRules.ordersToNextVoucher(5, 3, 1, true, 3));
    }

    @Test
    void tierAndServiceFiltersTreatEmptyAsEveryone() {
        assertTrue(PromotionRules.tierAllowed(null, "BAC"));
        assertTrue(PromotionRules.tierAllowed(Set.of("DONG"), null));
        assertFalse(PromotionRules.tierAllowed(Set.of("VANG"), "BAC"));
        assertTrue(PromotionRules.serviceAllowed(null, "EXPRESS"));
        assertFalse(PromotionRules.serviceAllowed(Set.of("STANDARD"), "EXPRESS"));
    }

    @Test
    void voucherExpiryNeverPassesTheFixedExpiryDate() {
        LocalDateTime now = LocalDateTime.of(2026, 10, 14, 9, 0);
        assertEquals(now.plusDays(30), PromotionRules.voucherExpiry(campaign(30, null, null, null, 0, "0"), now));
        LocalDateTime fixed = now.plusDays(5);
        assertEquals(fixed, PromotionRules.voucherExpiry(campaign(30, fixed, null, null, 0, "0"), now));
    }

    @Test
    void quotaAndBudgetBlockFurtherIssuing() {
        assertTrue(PromotionRules.canIssue(campaign(30, null, 2, null, 1, "20000"), 1, new BigDecimal("20000")));
        assertFalse(PromotionRules.canIssue(campaign(30, null, 2, null, 2, "40000"), 2, new BigDecimal("40000")));
        // ngân sách 50.000, mỗi voucher tối đa 20.000: phát tới cái thứ 2 (40.000), cái thứ 3 sẽ vượt.
        assertTrue(PromotionRules.canIssue(campaign(30, null, null, "50000", 1, "20000"), 1, new BigDecimal("20000")));
        assertFalse(PromotionRules.canIssue(campaign(30, null, null, "50000", 2, "40000"), 2, new BigDecimal("40000")));
    }

    private static PromotionCampaign campaign(int validDays, LocalDateTime fixedExpiry, Integer quota, String budget,
                                              int issued, String issuedValue) {
        LocalDateTime start = LocalDateTime.of(2026, 10, 1, 0, 0);
        return new PromotionCampaign(UUID.randomUUID(), "KM", null, PromotionCampaign.Status.ACTIVE,
                PromotionCampaign.TriggerType.ORDER_MILESTONE, 3, PromotionCampaign.CountingWindow.LIFETIME, null,
                BigDecimal.ZERO, false, null, false, PromotionCampaign.DiscountType.FIXED, new BigDecimal("20000"),
                null, BigDecimal.ZERO, null, quota, 1, budget == null ? null : new BigDecimal(budget), issued,
                new BigDecimal(issuedValue), start, null, validDays, fixedExpiry, null, null, null, start, start);
    }
}
