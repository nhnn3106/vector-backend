package fit.iuh.se.orderservice.service.feepolicy;

import fit.iuh.se.orderservice.config.TierProperties;
import fit.iuh.se.orderservice.enums.MembershipTier;
import fit.iuh.se.orderservice.exception.BadRequestException;
import fit.iuh.se.orderservice.service.PricingChangeNoticeComposer.Audience;
import fit.iuh.se.orderservice.service.PricingChangeNoticeComposer.Content;
import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.time.OffsetDateTime;
import java.util.EnumMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class FeePolicyTest {

    private static final FeePolicy DEFAULTS =
            new FeePolicyService(null, new TierProperties(), new BigDecimal("0.5"), 30, 7).defaults();

    private static FeePolicy with(String field, MembershipTier tier, String rate) {
        Map<String, Object> json = new LinkedHashMap<>(DEFAULTS.toJson());
        if (tier == null) {
            json.put(field, new BigDecimal(rate));
        } else {
            @SuppressWarnings("unchecked")
            Map<String, Object> tiers = new LinkedHashMap<>((Map<String, Object>) json.get(field));
            tiers.put(tier.name(), new BigDecimal(rate));
            json.put(field, tiers);
        }
        return FeePolicy.fromJson(json);
    }

    @Test
    void defaultsComeFromTierPropertiesAndReturnFeeRate() {
        assertThat(DEFAULTS.discountRate(MembershipTier.VANG)).isEqualByComparingTo("0.05");
        assertThat(DEFAULTS.platformFeeRate(MembershipTier.DONG)).isEqualByComparingTo("0.10");
        assertThat(DEFAULTS.platformFeeRate(MembershipTier.KIM_CUONG)).isEqualByComparingTo("0.07");
        assertThat(DEFAULTS.returnFeeRate()).isEqualByComparingTo("0.5");
        FeePolicyService.validate(DEFAULTS);
    }

    @Test
    void jsonRoundTripsAndDiffListsEveryChange() {
        FeePolicy after = FeePolicy.fromJson(with("driverPlatformFeeRates", MembershipTier.DONG, "0.09").toJson());
        Map<String, Object> json = new LinkedHashMap<>(after.toJson());
        json.put("returnFeeRate", "0.4");
        after = FeePolicy.fromJson(json);

        List<FeePolicy.Change> changes = DEFAULTS.diff(after);

        assertThat(changes).extracting(FeePolicy.Change::field)
                .containsExactly("driverPlatformFeeRates.DONG", "returnFeeRate");
        assertThat(changes.get(0).label()).isEqualTo("Phí nền tảng tài xế hạng Đồng");
        assertThat(changes.get(0).direction()).isNegative();
        assertThat(DEFAULTS.diff(DEFAULTS)).isEmpty();
    }

    @Test
    void missingTierIsRejected() {
        Map<String, Object> json = new LinkedHashMap<>(DEFAULTS.toJson());
        json.put("enterpriseDiscountRates", Map.of("DONG", 0));
        assertThatThrownBy(() -> FeePolicy.fromJson(json)).hasMessageContaining("thiếu hạng Bạc");
    }

    @Test
    void validationKeepsTierOrderAndThePlatformWhole() {
        assertThatThrownBy(() -> FeePolicyService.validate(with("enterpriseDiscountRates", MembershipTier.BAC, "0.31")))
                .isInstanceOf(BadRequestException.class).hasMessageContaining("0% – 30%");
        assertThatThrownBy(() -> FeePolicyService.validate(with("enterpriseDiscountRates", MembershipTier.VANG, "0.01")))
                .hasMessageContaining("Giảm cước hạng Vàng không được thấp hơn hạng Bạc");
        assertThatThrownBy(() -> FeePolicyService.validate(with("driverPlatformFeeRates", MembershipTier.KIM_CUONG, "0.09")))
                .hasMessageContaining("Phí nền tảng hạng Kim cương không được cao hơn hạng Vàng");
        // Ưu đãi vượt phí nền tảng chỉ cảnh báo (bảng mặc định cũng vậy: Kim cương 8% so với 7%).
        assertThat(FeePolicyService.warnings(DEFAULTS)).singleElement().asString().contains("không lỗ");
        assertThat(FeePolicyService.warnings(with("enterpriseDiscountRates", MembershipTier.KIM_CUONG, "0.06"))).isEmpty();
        assertThatThrownBy(() -> FeePolicyService.validate(with("returnFeeRate", null, "1.5")))
                .hasMessageContaining("Phí hoàn hàng");
    }

    private static FeePolicyService.Schedule schedule(FeePolicy after, String cancelReason, UUID replacedBy) {
        return new FeePolicyService.Schedule(UUID.randomUUID(), "UPDATE", after, DEFAULTS,
                OffsetDateTime.parse("2026-11-12T17:00:00Z"), "SCHEDULED", "Điều chỉnh quý 4", null, "Admin",
                OffsetDateTime.parse("2026-10-14T03:00:00Z"), null, replacedBy, null, null, cancelReason, null, Map.of());
    }

    @Test
    void driverSeesTheirOwnTierFeeAndEveryOtherChange() {
        FeePolicy after = with("driverPlatformFeeRates", MembershipTier.DONG, "0.09");
        Map<String, Object> json = new LinkedHashMap<>(after.toJson());
        json.put("returnFeeRate", 0.4);
        after = FeePolicy.fromJson(json);

        Content content = FeePolicyNoticeComposer.compose(schedule(after, null, null), "SCHEDULED",
                Audience.DRIVER, MembershipTier.DONG);

        assertThat(content.title()).isEqualTo("Ưu đãi & phí theo hạng thay đổi từ 13/11/2026");
        assertThat(content.body())
                .startsWith("Hạng Đồng của bạn: phí nền tảng 10% → 9%.")
                .contains("Chuyến cước gốc 30.000đ: bạn nhận ≈ 27.000đ → 27.300đ (tăng 300đ).")
                .contains("(+1 mục khác)");
        assertThat(content.detail())
                .contains("Lý do: Điều chỉnh quý 4")
                .contains("• Phí nền tảng tài xế hạng Đồng: 10% → 9% (giảm)")
                .contains("• Phí hoàn hàng (đơn không giao được): 50% cước → 40% cước (giảm)")
                .contains("phí hoàn trả cho bạn 15.000đ → 12.000đ")
                .contains("Đơn đặt trước đó tính theo mức cũ");
    }

    @Test
    void businessOfAnotherTierSeesTheirRateUnchangedButStillGetsTheFullList() {
        FeePolicy after = with("driverPlatformFeeRates", MembershipTier.DONG, "0.09");

        Content content = FeePolicyNoticeComposer.compose(schedule(after, null, null), "REMINDER",
                Audience.BUSINESS, MembershipTier.VANG);

        assertThat(content.title()).startsWith("Nhắc lại:");
        assertThat(content.body()).startsWith("Mức giảm cước hạng Vàng của bạn giữ nguyên 5%.")
                .contains("bạn trả 28.500đ → 28.500đ (không đổi)").contains("(+1 mục khác)");
        assertThat(content.detail()).contains("Phí nền tảng tài xế hạng Đồng: 10% → 9%");
    }

    @Test
    void cancelNoticeSaysWhatWasWithdrawn() {
        FeePolicy after = with("enterpriseDiscountRates", MembershipTier.BAC, "0.04");
        Content content = FeePolicyNoticeComposer.compose(schedule(after, "Nhập nhầm", UUID.randomUUID()), "CANCELED",
                Audience.BUSINESS, MembershipTier.BAC);

        assertThat(content.title()).isEqualTo("Huỷ thay đổi ưu đãi & phí dự kiến áp dụng 13/11/2026");
        assertThat(content.body()).contains("Lý do: Nhập nhầm.").contains("Thay bằng một thay đổi mới");
        assertThat(content.detail()).contains("Giảm cước doanh nghiệp hạng Bạc: 3% → 4% (tăng) (không áp dụng)");
    }

    @Test
    void tierMapsAreCopiedNotShared() {
        Map<MembershipTier, BigDecimal> rates = new EnumMap<>(MembershipTier.class);
        rates.put(MembershipTier.DONG, BigDecimal.ONE);
        FeePolicy policy = new FeePolicy(rates, rates, BigDecimal.ZERO);
        rates.put(MembershipTier.DONG, BigDecimal.TEN);
        assertThat(policy.discountRate(MembershipTier.DONG)).isEqualByComparingTo("1");
    }
}
