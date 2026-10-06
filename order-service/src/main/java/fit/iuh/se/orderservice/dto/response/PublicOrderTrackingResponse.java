package fit.iuh.se.orderservice.dto.response;

import com.fasterxml.jackson.annotation.JsonFormat;
import fit.iuh.se.orderservice.config.UtcTimestamps;
import fit.iuh.se.orderservice.enums.OrderStatus;
import lombok.*;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.List;

/**
 * Dữ liệu trang theo dõi công khai cho NGƯỜI NHẬN (ai có link là xem được).
 *
 * <p>Danh sách trường là danh sách cho phép — thêm trường mới phải tự hỏi "người
 * cầm link bị chuyển tiếp có nên thấy không?". Cố ý KHÔNG có: id nội bộ (đơn,
 * kiện, tài xế, doanh nghiệp), tên gợi nhớ sổ địa chỉ (sender/receiverLabel),
 * địa chỉ chi tiết + toạ độ, SĐT đầy đủ, giá trị khai báo của đơn trả trước,
 * cước gốc/ưu đãi hạng/voucher, trạng thái ví/escrow, mô tả lịch sử (có ghi chú
 * nội bộ), ảnh bằng chứng giao hàng.
 */
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class PublicOrderTrackingResponse {
    private String orderCode;
    private OrderStatus status;
    /** Nhãn trạng thái tiếng Việt cho người nhận. */
    private String statusLabel;
    /** "Tiêu chuẩn" / "Hoả tốc". */
    private String serviceLabel;

    @JsonFormat(shape = JsonFormat.Shape.STRING, pattern = UtcTimestamps.PATTERN)
    private LocalDateTime createdAt;
    @JsonFormat(shape = JsonFormat.Shape.STRING, pattern = UtcTimestamps.PATTERN)
    private LocalDateTime deliveredAt;
    /** Giờ dự kiến giao đã hứa lúc tài xế nhận chuyến; chỉ có khi hàng đang trên đường giao. */
    @JsonFormat(shape = JsonFormat.Shape.STRING, pattern = UtcTimestamps.PATTERN)
    private LocalDateTime estimatedDeliveryAt;

    /** Quận/huyện + tỉnh — không có số nhà, tên đường. */
    private String pickupArea;
    private String deliveryArea;

    /** Tên người gửi in trên vận đơn (không phải tên gợi nhớ trong sổ địa chỉ). */
    private String senderName;
    /** Tên người nhận đã che: "N. V. An". */
    private String receiverNameMasked;
    /** SĐT người nhận chỉ còn 3 số cuối: "*******567". */
    private String receiverPhoneMasked;

    private int packageCount;
    private int deliveredPackageCount;

    /** Null khi đơn không thu tiền người nhận (trả trước) hoặc đã huỷ/hoàn. */
    private CashOnDelivery cashOnDelivery;

    /** Tài xế đang chở hàng tới người nhận; rỗng ngoài chặng giao. */
    private List<DeliveryDriver> drivers;

    /** Mới nhất trước. */
    private List<TimelineEntry> timeline;

    @Getter
    @Setter
    @NoArgsConstructor
    @AllArgsConstructor
    @Builder
    public static class CashOnDelivery {
        /** Tiền hàng thu hộ. */
        private BigDecimal goodsAmount;
        /** Phí giao hàng người nhận trả cùng lúc. */
        private BigDecimal shippingFee;
        /** Tổng tiền người nhận cần chuẩn bị. */
        private BigDecimal totalAmount;
    }

    @Getter
    @Setter
    @NoArgsConstructor
    @AllArgsConstructor
    @Builder
    public static class DeliveryDriver {
        /** Chỉ tên gọi (từ cuối của họ tên), không có họ đầy đủ. */
        private String name;
        private String plateNumber;
    }

    @Getter
    @Setter
    @NoArgsConstructor
    @AllArgsConstructor
    @Builder
    public static class TimelineEntry {
        private OrderStatus status;
        private String title;
        /** Dòng là sự cố (giao thất bại, chậm trễ, huỷ) — web tô màu cảnh báo. */
        private boolean problem;
        @JsonFormat(shape = JsonFormat.Shape.STRING, pattern = UtcTimestamps.PATTERN)
        private LocalDateTime at;
    }
}
