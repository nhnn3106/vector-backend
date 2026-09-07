package fit.iuh.se.orderservice.dto.response;

import lombok.*;

import java.util.UUID;

@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class OrderContactResponse {
    private UUID id;

    // Sender Information
    private String senderLabel;
    private String senderName;
    private String senderPhone;
    private String senderAddress;
    private String senderProvince;
    private String senderDistrict;
    private String senderWard;
    private Double senderLat;
    private Double senderLng;

    // Receiver Information
    private String receiverLabel;
    private String receiverName;
    private String receiverPhone;
    private String receiverAddress;
    private String receiverProvince;
    private String receiverDistrict;
    private String receiverWard;
    private Double receiverLat;
    private Double receiverLng;
}
