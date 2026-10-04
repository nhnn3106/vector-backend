package fit.iuh.se.orderservice.dto.response;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

import java.math.BigDecimal;

@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class PricingQuoteResponse {
    /** Mã báo giá — gửi kèm khi tạo đơn để giữ đúng giá này tới {@link #quoteExpiresAt}. */
    private java.util.UUID quoteId;
    /** Hạn giữ giá (UTC, ISO-8601). */
    private java.time.Instant quoteExpiresAt;
    /** Cước phải trả — đã trừ ưu đãi hạng doanh nghiệp nếu có. */
    private BigDecimal shippingFee;
    /** Cước theo bảng giá, trước ưu đãi hạng. */
    private BigDecimal baseShippingFee;
    private fit.iuh.se.orderservice.enums.MembershipTier tier;
    private String tierLabel;
    private BigDecimal tierDiscountRate;
    private BigDecimal tierDiscountAmount;
    private java.util.UUID loyaltyVoucherId;
    private String loyaltyVoucherCode;
    private BigDecimal loyaltyVoucherAmount;
    private String currency;
    private Double distanceKm;
    private Double durationMinutes;
    private BigDecimal baseFare;
    private BigDecimal distanceFee;
    private BigDecimal serviceMultiplier;
    private BigDecimal surgeMultiplier;
    private BigDecimal surgeFee;
    private boolean peakTime;
    /** Phần surgeFee do giờ cao điểm. */
    private BigDecimal peakFee;
    /** Phần surgeFee do trời mưa ở điểm lấy/giao. */
    private BigDecimal rainFee;
    /** Cường độ mưa đã dùng (mm/h); null = không có dữ liệu thời tiết, không thu phụ phí mưa. */
    private Double rainMmPerHour;
    /** Phụ phí mưa thực áp dụng (vd 0.1 = +10%), sau khi chạm trần. */
    private BigDecimal rainSurchargeRate;
    /** Phần surgeFee do thiếu tài xế quanh điểm lấy (cung – cầu). */
    private BigDecimal demandFee;
    /** Tỉ lệ cầu/cung đã dùng; null = không có dữ liệu, không thu phụ phí. */
    private Double demandRatio;
    /** Phụ phí cung – cầu thực áp dụng (vd 0.1 = +10%), sau khi chạm trần. */
    private BigDecimal demandSurchargeRate;
    /** Hàng đặc thù: mức nhiệt cả đơn, hệ số và phần giá tăng vì hàng lạnh (trước phụ phí). */
    private fit.iuh.se.orderservice.enums.TemperatureRequirement temperatureRequirement;
    private BigDecimal cargoMultiplier;
    private BigDecimal cargoFee;
    /** Số kiện dễ vỡ và phí thao tác của chúng. */
    private Integer fragileUnits;
    private BigDecimal fragileFee;
    /** Cảnh báo khi chưa có xe lạnh nào phù hợp; null = không có gì cần báo. */
    private String coldChainWarning;
    private Integer packageCount;
    private Double totalWeightKg;
    private Double totalVolumeCbm;
}
