package fit.iuh.se.orderservice.dto.event;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.io.Serializable;
import java.math.BigDecimal;
import java.util.Map;
import java.util.UUID;

/**
 * Doanh nghiệp đổi cờ "Đã thanh toán" trước khi lấy hàng: dispatcher cập nhật
 * tiền hàng cần thu của từng kiện và của các điểm giao chưa hoàn tất.
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class OrderGoodsPaidChangedEvent implements Serializable {
    private UUID orderId;
    private String orderCode;
    /** shipmentUnitId -> tiền hàng tài xế thu của kiện đó (mọi kiện của đơn). */
    private Map<UUID, BigDecimal> unitCodValues;
    private BigDecimal totalCodValue;
}
