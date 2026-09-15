package fit.iuh.se.paymentservice.dto;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.math.BigDecimal;

/**
 * Trạng thái đối soát khoản thu hộ "VEC GIAO {orderCode}" — app tài xế poll
 * endpoint này sau khi đưa QR cho khách để biết tiền đã thật sự về chưa,
 * thay vì cho hoàn tất giao hàng ngay khi chỉ mới CHỌN phương thức QR.
 */
@Data
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class DeliveryCollectionStatusDto {
    private String orderId;
    /** PENDING (chưa thấy chuyển khoản khớp), SUCCESS (đã khớp và ghi có), hoặc NOT_FOUND (chưa từng tạo QR). */
    private String status;
    private BigDecimal amount;
}
