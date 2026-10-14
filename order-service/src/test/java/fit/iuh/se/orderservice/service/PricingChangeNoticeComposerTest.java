package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.dto.event.PricingChangeNoticeEvent;
import fit.iuh.se.orderservice.dto.event.PricingChangeNoticeEvent.Change;
import fit.iuh.se.orderservice.dto.event.PricingChangeNoticeEvent.Sample;
import fit.iuh.se.orderservice.service.PricingChangeNoticeComposer.Audience;
import fit.iuh.se.orderservice.service.PricingChangeNoticeComposer.Content;
import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

class PricingChangeNoticeComposerTest {

    private static PricingChangeNoticeEvent event(String stage) {
        return PricingChangeNoticeEvent.builder()
                .eventId("s1:" + stage)
                .stage(stage)
                .scheduleId("s1")
                .action("UPDATE")
                .effectiveAt("2026-11-12T17:00:00Z") // 00:00 13/11 giờ VN
                .reason("Giá nhiên liệu tăng")
                .changes(List.of(
                        new Change("ratePerKm", "Đơn giá mỗi km", 2000, 3000),
                        new Change("peakWindows", "Khung giờ cao điểm",
                                List.of(Map.of("startHour", 7, "endHour", 9)),
                                List.of(Map.of("startHour", 7, "endHour", 9), Map.of("startHour", 17, "endHour", 19))),
                        new Change("rainTiers", "Bậc phụ phí mưa",
                                List.of(Map.of("minMmPerHour", 0.5, "surcharge", 0.05)), List.of()),
                        new Change("expressMultiplier", "Hệ số EXPRESS", 1.5, 1.4)))
                .samples(List.of(
                        new Sample("Tuyến 8 km, STANDARD, giờ thường (11h)", 8.0, "STANDARD", 11, 26000L, 34000L),
                        new Sample("Tuyến 8 km, STANDARD, giờ cao điểm (18h)", 8.0, "STANDARD", 18, 39000L, 51000L)))
                .build();
    }

    @Test
    void businessSeesEveryChangeAndPricesAfterTheirTierDiscount() {
        Content content = PricingChangeNoticeComposer.compose(
                event("SCHEDULED"), Audience.BUSINESS, "Vàng", new BigDecimal("0.05"));

        assertThat(content.title()).isEqualTo("Bảng giá cước thay đổi từ 13/11/2026");
        assertThat(content.body())
                .contains("Đơn giá mỗi km 2.000đ → 3.000đ")
                .contains("(+2 mục khác)")
                .contains("Tuyến 8 km của bạn: 24.700đ → 32.300đ (tăng 7.600đ)");
        assertThat(content.detail())
                .contains("áp dụng từ 00:00 ngày 13/11/2026")
                .contains("Lý do: Giá nhiên liệu tăng")
                .contains("• Đơn giá mỗi km: 2.000đ → 3.000đ (tăng)")
                .contains("• Khung giờ cao điểm: 7–9h → 7–9h, 17–19h")
                .contains("• Bậc phụ phí mưa: mưa ≥ 0,5 mm/h: +5% → không áp dụng")
                .contains("• Hệ số EXPRESS: ×1,5 → ×1,4 (giảm)")
                .contains("hạng Vàng, giảm 5% cước")
                .contains("37.000đ → 48.400đ")
                .contains("giữ nguyên giá cũ");
    }

    @Test
    void driverSeesIncomeAfterTheirPlatformFee() {
        Content content = PricingChangeNoticeComposer.compose(
                event("REMINDER"), Audience.DRIVER, "Bạc", new BigDecimal("0.09"));

        assertThat(content.title()).isEqualTo("Nhắc lại: bảng giá cước mới áp dụng từ 13/11/2026");
        assertThat(content.body()).contains("Bạn nhận chuyến 8 km: 23.660đ → 30.940đ (tăng 7.280đ)");
        assertThat(content.detail())
                .contains("hạng Bạc, phí nền tảng 9%")
                .contains("cước 26.000đ → 34.000đ (tăng 8.000đ), bạn nhận ≈ 23.660đ → 30.940đ")
                .contains("vẫn tính theo giá cũ");
    }

    @Test
    void appliedStageSaysItIsInEffect() {
        Content content = PricingChangeNoticeComposer.compose(
                event("APPLIED"), Audience.BUSINESS, "Đồng", BigDecimal.ZERO);

        assertThat(content.title()).isEqualTo("Bảng giá cước mới đã áp dụng từ 13/11/2026");
        assertThat(content.detail()).contains("hạng Đồng):").doesNotContain("giảm 0%");
    }

    @Test
    void cancelNoticeExplainsWhyAndWhatHappensNext() {
        PricingChangeNoticeEvent canceled = event("CANCELED");
        canceled.setCancelReason("Nhập nhầm đơn giá");
        Content content = PricingChangeNoticeComposer.compose(canceled, Audience.DRIVER, "Bạc", new BigDecimal("0.09"));

        assertThat(content.title()).isEqualTo("Huỷ thay đổi bảng giá dự kiến áp dụng 13/11/2026");
        assertThat(content.body()).contains("Lý do: Nhập nhầm đơn giá.").contains("Bảng giá hiện hành giữ nguyên.");
        assertThat(content.detail()).contains("(không áp dụng)");

        canceled.setReplacedBy("s2");
        assertThat(PricingChangeNoticeComposer.compose(canceled, Audience.DRIVER, "Bạc", BigDecimal.TEN).body())
                .contains("Thay bằng một thay đổi mới");
    }
}
