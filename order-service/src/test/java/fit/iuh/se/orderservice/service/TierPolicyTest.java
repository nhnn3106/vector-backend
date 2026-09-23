package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.config.TierProperties;
import fit.iuh.se.orderservice.enums.MembershipTier;
import org.junit.jupiter.api.Test;

import java.math.BigDecimal;

import static org.junit.jupiter.api.Assertions.assertEquals;

class TierPolicyTest {
    private final TierPolicy policy = new TierPolicy(new TierProperties());

    private TierPolicy.DriverEvaluation driver(long sumStars, int ratings, int success, int failed, int onTime, int timed) {
        return policy.evaluateDriver(new TierPolicy.DriverStats(sumStars, ratings, success, failed, onTime, timed));
    }

    @Test
    void aNewDriverStartsAtFiveStarsButStaysBronzeUntilTheyHaveDeliveries() {
        TierPolicy.DriverEvaluation evaluation = driver(0, 0, 0, 0, 0, 0);

        assertEquals(new BigDecimal("5.00"), evaluation.avgRating());
        assertEquals(MembershipTier.DONG, evaluation.tier());
        assertEquals(new BigDecimal("0.10"), evaluation.platformFeeRate());
    }

    @Test
    void oneEarlyOneStarRatingIsCushionedByTheFiveStarDefault() {
        // (1 + 5*5) / (1 + 5) = 4,33 — không rơi thẳng xuống 1 sao.
        assertEquals(new BigDecimal("4.33"), driver(1, 1, 0, 0, 0, 0).avgRating());
    }

    @Test
    void ratesCountAsPerfectUntilThereAreEnoughOutcomes() {
        TierPolicy.DriverEvaluation evaluation = driver(0, 0, 5, 4, 0, 5);

        assertEquals(new BigDecimal("1.0000"), evaluation.successRate());
        assertEquals(new BigDecimal("1.0000"), evaluation.onTimeRate());
    }

    @Test
    void reachesGoldWhenEveryGoldCriterionHolds() {
        // 50 đánh giá 4,8 sao -> (240 + 25) / 55 = 4,82; 60 thành công / 1 thất bại;
        // 57/60 đúng hạn = 95%.
        TierPolicy.DriverEvaluation evaluation = driver(240, 50, 60, 1, 57, 60);

        assertEquals(MembershipTier.VANG, evaluation.tier());
        assertEquals(new BigDecimal("0.08"), evaluation.platformFeeRate());
    }

    @Test
    void aSingleWeakCriterionHoldsTheDriverBack() {
        // Sao và số đơn đủ Kim cương, nhưng chỉ 85% đúng hạn -> Bạc (cần 80%), không phải Vàng (90%).
        TierPolicy.DriverEvaluation evaluation = driver(245, 50, 150, 0, 85, 100);

        assertEquals(MembershipTier.BAC, evaluation.tier());
    }

    @Test
    void reachesDiamondWithEnoughVolumeAndQuality() {
        TierPolicy.DriverEvaluation evaluation = driver(250, 50, 120, 1, 118, 120);

        assertEquals(MembershipTier.KIM_CUONG, evaluation.tier());
        assertEquals(new BigDecimal("0.07"), evaluation.platformFeeRate());
    }

    @Test
    void enterpriseTierFollowsDeliveredOrderThresholds() {
        assertEquals(MembershipTier.DONG, policy.evaluateEnterprise(19).getTier());
        assertEquals(MembershipTier.BAC, policy.evaluateEnterprise(20).getTier());
        assertEquals(MembershipTier.VANG, policy.evaluateEnterprise(100).getTier());
        assertEquals(MembershipTier.KIM_CUONG, policy.evaluateEnterprise(300).getTier());
        assertEquals(new BigDecimal("0.05"), policy.evaluateEnterprise(150).getDiscountRate());
    }

    @Test
    void discountIsRoundedToTheNearestHundredDong() {
        // 34.000 × 3% = 1.020 -> 1.000; 51.000 × 5% = 2.550 -> 2.600.
        assertEquals(0, new BigDecimal("1000").compareTo(TierPolicy.discountAmount(new BigDecimal("34000"), new BigDecimal("0.03"))));
        assertEquals(0, new BigDecimal("2600").compareTo(TierPolicy.discountAmount(new BigDecimal("51000"), new BigDecimal("0.05"))));
        assertEquals(0, BigDecimal.ZERO.compareTo(TierPolicy.discountAmount(new BigDecimal("51000"), BigDecimal.ZERO)));
    }

    @Test
    void nextLevelIsEmptyAtTheTop() {
        assertEquals(MembershipTier.BAC, policy.nextDriverLevel(MembershipTier.DONG).orElseThrow().getTier());
        assertEquals(true, policy.nextEnterpriseLevel(MembershipTier.KIM_CUONG).isEmpty());
    }
}
