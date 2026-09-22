package fit.iuh.se.orderservice.dto.event;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.io.Serializable;
import java.time.LocalDateTime;
import java.util.UUID;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
@JsonIgnoreProperties(ignoreUnknown = true)
public class DriverAssignedEvent implements Serializable {
    private UUID orderId;
    private String orderCode;
    private UUID driverId;
    private String manifestCode;
    private String assignedAt; // received as ISO string

    // Điểm lấy hàng THẬT của manifest vừa gán (thường trùng merchant gốc,
    // nhưng sau tai nạn/điều phối lại là điểm + người liên hệ bàn giao tại
    // hiện trường) — dùng để đồng bộ lại OrderContact, xem
    // FleetEventListener#applyPickupHandoffIfProvided. Có thể null với các
    // event cũ hoặc khi dispatcher-service không xác định được stop.
    private String pickupAddress;
    private Double pickupLat;
    private Double pickupLng;
    private String pickupContactName;
    private String pickupContactPhone;
}
