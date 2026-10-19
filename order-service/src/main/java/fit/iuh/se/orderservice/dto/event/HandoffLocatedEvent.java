package fit.iuh.se.orderservice.dto.event;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.io.Serializable;
import java.util.UUID;

/**
 * Dispatcher -> Order: điều phối viên đã nhập nơi hàng đang nằm cho một sự cố
 * báo không có GPS. Order-service điền toạ độ này vào các dòng bàn giao còn
 * trống của {@code fromDriverId} để chia cước theo quãng đường như ca có GPS.
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class HandoffLocatedEvent implements Serializable {
    private UUID orderId;
    private UUID fromDriverId;
    private Double lat;
    private Double lng;
    /** MANUAL — điều phối viên nhập. */
    private String source;
    private String timestamp;
}
