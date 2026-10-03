package fit.iuh.se.orderservice.entities;

import fit.iuh.se.orderservice.enums.ServiceType;
import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.CreationTimestamp;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.UUID;

/**
 * Một lần báo giá, giữ nguyên giá trong {@code pricing.quote-ttl-minutes}.
 * Tạo đơn kèm {@code quoteId} còn hạn thì dùng đúng giá đã báo thay vì tính
 * lại — giá có phụ phí cao điểm / cung – cầu đổi theo từng phút, doanh nghiệp
 * không được thấy một giá rồi bị trừ giá khác. Mỗi đơn trỏ về báo giá của nó
 * ({@link Order#getPricingQuoteId()}) nên các yếu tố đã dùng để tính (tỉ lệ
 * cầu/cung, giờ cao điểm) luôn tra lại được khi đối soát.
 *
 * <p>Mọi khoản tiền ở đây là cước theo bảng giá, CHƯA trừ ưu đãi hạng doanh
 * nghiệp — ưu đãi áp lúc báo giá/tạo đơn như trước.
 */
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
@Entity
@Table(name = "pricing_quotes", indexes = @Index(name = "idx_pricing_quotes_customer_created", columnList = "customer_id, created_at"))
public class PricingQuote {
    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    /** Người dùng IAM đã xin báo giá; null với lời gọi nội bộ (không giữ được giá). */
    @Column(name = "customer_id")
    private UUID customerId;

    @Column(name = "pickup_lat", nullable = false)
    private Double pickupLat;

    @Column(name = "pickup_lng", nullable = false)
    private Double pickupLng;

    @Column(name = "dropoff_lat", nullable = false)
    private Double dropoffLat;

    @Column(name = "dropoff_lng", nullable = false)
    private Double dropoffLng;

    @Enumerated(EnumType.STRING)
    @Column(name = "service_type", nullable = false, length = 20)
    private ServiceType serviceType;

    @Column(name = "shipping_fee", nullable = false)
    private BigDecimal shippingFee;

    @Column(name = "distance_km")
    private Double distanceKm;

    @Column(name = "duration_minutes")
    private Double durationMinutes;

    @Column(name = "base_fare")
    private BigDecimal baseFare;

    @Column(name = "distance_fee")
    private BigDecimal distanceFee;

    @Column(name = "service_multiplier", precision = 6, scale = 3)
    private BigDecimal serviceMultiplier;

    @Column(name = "surge_multiplier", precision = 6, scale = 3)
    private BigDecimal surgeMultiplier;

    @Column(name = "surge_fee")
    private BigDecimal surgeFee;

    @Column(name = "peak_time", nullable = false)
    private boolean peakTime;

    @Column(name = "peak_fee")
    private BigDecimal peakFee;

    @Column(name = "demand_fee")
    private BigDecimal demandFee;

    @Column(name = "rain_fee")
    private BigDecimal rainFee;

    /** Null = không lấy được dữ liệu thời tiết lúc báo giá (không thu phụ phí mưa). */
    @Column(name = "rain_mm_per_hour")
    private Double rainMmPerHour;

    @Column(name = "rain_surcharge_rate", precision = 6, scale = 4)
    private BigDecimal rainSurchargeRate;

    /** Null = không lấy được dữ liệu cung – cầu lúc báo giá (không thu phụ phí). */
    @Column(name = "demand_ratio")
    private Double demandRatio;

    @Column(name = "demand_surcharge_rate", precision = 6, scale = 4)
    private BigDecimal demandSurchargeRate;

    /** Cờ hàng đã dùng để tính giá; tạo đơn phải khớp. Null với báo giá cũ = hàng thường. */
    @Enumerated(EnumType.STRING)
    @Column(name = "temperature_requirement", length = 16)
    private fit.iuh.se.orderservice.enums.TemperatureRequirement temperatureRequirement;

    @Column(name = "fragile_units")
    private Integer fragileUnits;

    @Column(name = "cargo_multiplier", precision = 6, scale = 3)
    private BigDecimal cargoMultiplier;

    @Column(name = "cargo_fee")
    private BigDecimal cargoFee;

    @Column(name = "fragile_fee")
    private BigDecimal fragileFee;

    @CreationTimestamp
    @Column(name = "created_at", updatable = false)
    private LocalDateTime createdAt;

    @Column(name = "expires_at", nullable = false)
    private LocalDateTime expiresAt;
}
