package fit.iuh.se.orderservice.service.promotion;

import fit.iuh.se.orderservice.exception.BadRequestException;
import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.Set;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class PromotionCampaignValidationTest {

    private static final LocalDateTime START = LocalDateTime.of(2026, 10, 15, 0, 0);

    @Test
    void aWellFormedMilestoneCampaignPasses() {
        assertDoesNotThrow(() -> PromotionCampaignService.validate(campaign(
                PromotionCampaign.DiscountType.FIXED, "20000", null, 3, START.plusDays(30), null, null)));
    }

    @Test
    void percentNeedsARateUpToOneHundredPercentAndACap() {
        assertMessage("tối đa", campaign(PromotionCampaign.DiscountType.PERCENT, "0.2", null, 3, null, null, null));
        assertMessage("0–100%", campaign(PromotionCampaign.DiscountType.PERCENT, "1.5", "30000", 3, null, null, null));
        assertDoesNotThrow(() -> PromotionCampaignService.validate(
                campaign(PromotionCampaign.DiscountType.PERCENT, "0.2", "30000", 3, null, null, null)));
    }

    @Test
    void milestoneNeedsAPositiveOrderCount() {
        assertMessage("Số đơn", campaign(PromotionCampaign.DiscountType.FIXED, "20000", null, null, null, null, null));
        assertMessage("Số đơn", campaign(PromotionCampaign.DiscountType.FIXED, "20000", null, 0, null, null, null));
    }

    @Test
    void endMustFollowStartAndBudgetMustCoverOneVoucher() {
        assertMessage("Ngày kết thúc", campaign(PromotionCampaign.DiscountType.FIXED, "20000", null, 3,
                START.minusDays(1), null, null));
        assertMessage("Ngân sách", campaign(PromotionCampaign.DiscountType.FIXED, "20000", null, 3, null,
                new BigDecimal("10000"), null));
    }

    @Test
    void unknownTiersAreRejected() {
        assertMessage("Hạng", campaign(PromotionCampaign.DiscountType.FIXED, "20000", null, 3, null, null,
                Set.of("PLATINUM")));
    }

    private static void assertMessage(String fragment, PromotionCampaign campaign) {
        BadRequestException error = assertThrows(BadRequestException.class,
                () -> PromotionCampaignService.validate(campaign));
        assertTrue(error.getMessage().contains(fragment), error.getMessage());
    }

    private static PromotionCampaign campaign(PromotionCampaign.DiscountType type, String value, String cap,
                                              Integer required, LocalDateTime endsAt, BigDecimal budget,
                                              Set<String> tiers) {
        return new PromotionCampaign(UUID.randomUUID(), "Tháng 10", null, PromotionCampaign.Status.DRAFT,
                PromotionCampaign.TriggerType.ORDER_MILESTONE, required, PromotionCampaign.CountingWindow.CAMPAIGN_PERIOD,
                null, BigDecimal.ZERO, false, tiers, false, type, new BigDecimal(value),
                cap == null ? null : new BigDecimal(cap), BigDecimal.ZERO, null, null, 1, budget, 0, BigDecimal.ZERO,
                START, endsAt, 30, null, null, null, null, START, START);
    }
}
