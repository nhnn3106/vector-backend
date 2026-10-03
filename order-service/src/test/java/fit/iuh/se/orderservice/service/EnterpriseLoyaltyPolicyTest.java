package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.config.EnterpriseLoyaltyProperties;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

import java.math.BigDecimal;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.*;

class EnterpriseLoyaltyPolicyTest {

    private final EnterpriseLoyaltyProperties properties = new EnterpriseLoyaltyProperties();
    private final EnterpriseLoyaltyPolicy policy = new EnterpriseLoyaltyPolicy(properties);

    @ParameterizedTest(name = "Order count {0} should map to milestone {1} and rate {2}")
    @CsvSource({
            "0, 0, 0",
            "1, 0, 0",
            "19, 0, 0",
            "20, 20, 0.20",
            "49, 20, 0.20",
            "50, 50, 0.30",
            "99, 50, 0.30",
            "100, 100, 0.50",
            "101, 100, 0.50",
            "250, 100, 0.50"
    })
    @DisplayName("Milestone boundaries: 0->none, 19->none, 20->20%, 49->20%, 50->30%, 99->30%, 100->50%, 101+->50%")
    void testMilestoneBoundaries(int count, int expectedMilestone, String expectedRate) {
        BigDecimal average = new BigDecimal("40000");
        Optional<EnterpriseLoyaltyPolicy.Award> award = policy.evaluate(count, average);

        if (expectedMilestone == 0) {
            assertTrue(award.isEmpty(), "Count " + count + " should not qualify for any loyalty milestone");
        } else {
            assertTrue(award.isPresent(), "Count " + count + " should qualify for a loyalty award");
            EnterpriseLoyaltyPolicy.Award a = award.get();
            assertEquals(expectedMilestone, a.milestone());
            assertEquals(0, new BigDecimal(expectedRate).compareTo(a.rate()));
            assertEquals(0, average.compareTo(a.average()));
        }
    }

    @Test
    @DisplayName("Calculations: historical average used, voucher = rate * average, HALF_UP rounding to nearest 1,000 VND")
    void testVoucherCalculationAndRounding() {
        // Count 20 -> 20%. Average 53,400 VND:
        // 53,400 * 0.20 = 10,680 -> rounds HALF_UP to nearest 1,000 -> 11,000 VND.
        BigDecimal average = new BigDecimal("53400");
        EnterpriseLoyaltyPolicy.Award award = policy.evaluate(20, average).orElseThrow();

        assertEquals(0, new BigDecimal("11000").compareTo(award.amount()));
    }

    @Test
    @DisplayName("Calculations: HALF_UP edge rounding 500 rounds up to next 1,000")
    void testHalfUpEdgeRounding() {
        // Count 20 -> 20%. Average 52,500 VND:
        // 52,500 * 0.20 = 10,500 -> 10.5 thousands -> rounds HALF_UP to 11,000 VND.
        BigDecimal average = new BigDecimal("52500");
        EnterpriseLoyaltyPolicy.Award award = policy.evaluate(20, average).orElseThrow();

        assertEquals(0, new BigDecimal("11000").compareTo(award.amount()));

        // Average 52,400 VND: 52,400 * 0.20 = 10,480 -> rounds down to 10,000 VND.
        BigDecimal averageDown = new BigDecimal("52400");
        EnterpriseLoyaltyPolicy.Award awardDown = policy.evaluate(20, averageDown).orElseThrow();

        assertEquals(0, new BigDecimal("10000").compareTo(awardDown.amount()));
    }

    @Test
    @DisplayName("Voucher amount is strictly capped at configured max 50,000 VND")
    void testMaxVoucherCap() {
        // Count 100 -> 50%. Average 120,000 VND:
        // 120,000 * 0.50 = 60,000 VND > max cap 50,000 VND -> capped at 50,000 VND.
        BigDecimal highAverage = new BigDecimal("120000");
        EnterpriseLoyaltyPolicy.Award award = policy.evaluate(100, highAverage).orElseThrow();

        assertEquals(0, new BigDecimal("50000").compareTo(award.amount()));
    }

    @Test
    @DisplayName("Minimum eligible future freight is 80% of historical average, rounded HALF_UP nearest 1,000 VND")
    void testMinimumEligibleFutureFreight() {
        // Average 53,400 VND:
        // 80% * 53,400 = 42,720 -> rounds HALF_UP to nearest 1,000 -> 43,000 VND.
        BigDecimal average = new BigDecimal("53400");
        EnterpriseLoyaltyPolicy.Award award = policy.evaluate(50, average).orElseThrow();

        assertEquals(0, new BigDecimal("43000").compareTo(award.minimum()));

        // Average 100,000 VND:
        // 80% * 100,000 = 80,000 VND -> 80,000 VND.
        BigDecimal cleanAverage = new BigDecimal("100000");
        EnterpriseLoyaltyPolicy.Award cleanAward = policy.evaluate(100, cleanAverage).orElseThrow();

        assertEquals(0, new BigDecimal("80000").compareTo(cleanAward.minimum()));
    }

    @Test
    @DisplayName("Returns empty when properties disabled or input invalid (null, negative, zero)")
    void testInvalidOrDisabledInputs() {
        assertFalse(policy.evaluate(0, new BigDecimal("50000")).isPresent());
        assertFalse(policy.evaluate(-5, new BigDecimal("50000")).isPresent());
        assertFalse(policy.evaluate(50, null).isPresent());
        assertFalse(policy.evaluate(50, new BigDecimal("-100")).isPresent());

        properties.setEnabled(false);
        assertFalse(policy.evaluate(50, new BigDecimal("50000")).isPresent());
    }
}
