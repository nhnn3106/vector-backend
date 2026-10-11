package fit.iuh.se.orderservice.dto.request;

import jakarta.validation.constraints.NotBlank;
import lombok.*;

@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class CreateOrderContactRequest {
    // Sender Information

    /** Tên gợi nhớ do doanh nghiệp đặt — tuỳ chọn, chỉ hiển thị lại cho chính họ. */
    private String senderLabel;

    @NotBlank(message = "Sender name is required")
    private String senderName;

    @NotBlank(message = "Sender phone is required")
    private String senderPhone;

    @NotBlank(message = "Sender address is required")
    private String senderAddress;

    private String senderProvince;
    private String senderDistrict;
    private String senderWard;
    private Double senderLat;
    private Double senderLng;

    // Receiver Information

    /** Tên gợi nhớ do doanh nghiệp đặt — tuỳ chọn, chỉ hiển thị lại cho chính họ. */
    private String receiverLabel;

    @NotBlank(message = "Receiver name is required")
    private String receiverName;

    @NotBlank(message = "Receiver phone is required")
    private String receiverPhone;

    @NotBlank(message = "Receiver address is required")
    private String receiverAddress;

    private String receiverProvince;
    private String receiverDistrict;
    private String receiverWard;
    private Double receiverLat;
    private Double receiverLng;

    @jakarta.validation.constraints.AssertTrue(message = "Both senderLat and senderLng must be provided together, or both absent. Values must be valid coordinates.")
    public boolean isSenderCoordinatesValid() {
        return isValidCoordinatePair(senderLat, senderLng);
    }

    @jakarta.validation.constraints.AssertTrue(message = "Both receiverLat and receiverLng must be provided together, or both absent. Values must be valid coordinates.")
    public boolean isReceiverCoordinatesValid() {
        return isValidCoordinatePair(receiverLat, receiverLng);
    }

    private boolean isValidCoordinatePair(Double lat, Double lng) {
        if (lat == null && lng == null) return true;
        if (lat == null || lng == null) return false;
        if (Double.isNaN(lat) || Double.isInfinite(lat)) return false;
        if (Double.isNaN(lng) || Double.isInfinite(lng)) return false;
        if (lat < -90 || lat > 90) return false;
        if (lng < -180 || lng > 180) return false;
        return true;
    }
}
