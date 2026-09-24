package fit.iuh.se.orderservice.dto.response;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;

/** Số liệu báo cáo của một doanh nghiệp trong khoảng ngày [fromDate, toDate] (tính theo ngày tạo đơn). */
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class CustomerOrderStatsResponse {
    private LocalDate fromDate;
    private LocalDate toDate;

    private long totalOrders;
    private long deliveredOrders;
    private long inProgressOrders;
    private long canceledOrders;
    /** Đơn đang hoàn hoặc đã hoàn về người gửi. */
    private long returnedOrders;

    /** Cước thực trả (sau ưu đãi hạng) của mọi đơn không bị huỷ. */
    private BigDecimal totalShippingFee;
    /** Tiền đã tiết kiệm nhờ ưu đãi hạng thành viên. */
    private BigDecimal totalTierDiscount;
    private long codOrders;
    /** Tổng tiền thu hộ của các đơn COD không bị huỷ. */
    private BigDecimal totalCodValue;
    /** Tổng tiền thu hộ của các đơn COD đã giao xong. */
    private BigDecimal collectedCodValue;
    /** Thời gian trung bình từ lúc tạo đơn tới lúc giao xong; null khi chưa có đơn giao xong. */
    private Double averageDeliveryMinutes;

    private Map<String, Long> statusBreakdown;
    private List<DailyPoint> daily;
    private List<AreaPoint> topDestinations;

    @Getter
    @Setter
    @NoArgsConstructor
    @AllArgsConstructor
    @Builder
    public static class DailyPoint {
        private LocalDate date;
        private long orders;
        private long delivered;
        private long canceled;
        private BigDecimal shippingFee;
    }

    @Getter
    @Setter
    @NoArgsConstructor
    @AllArgsConstructor
    @Builder
    public static class AreaPoint {
        private String area;
        private long orders;
        private BigDecimal shippingFee;
    }
}
