package fit.iuh.se.orderservice.dto.response;

import fit.iuh.se.orderservice.entities.OrderContact;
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
    private String senderName;
    private String senderPhone;
    private String senderAddress;
    private String senderProvince;
    private String senderDistrict;
    private String senderWard;
    private Double senderLat;
    private Double senderLng;

    // Receiver Information
    private String receiverName;
    private String receiverPhone;
    private String receiverAddress;
    private String receiverProvince;
    private String receiverDistrict;
    private String receiverWard;
    private Double receiverLat;
    private Double receiverLng;

    public static OrderContactResponse fromEntity(OrderContact entity) {
        if (entity == null) return null;
        return OrderContactResponse.builder()
                .id(entity.getId())
                .senderName(entity.getSenderName())
                .senderPhone(entity.getSenderPhone())
                .senderAddress(entity.getSenderAddress())
                .senderProvince(entity.getSenderProvince())
                .senderDistrict(entity.getSenderDistrict())
                .senderWard(entity.getSenderWard())
                .senderLat(entity.getSenderLat())
                .senderLng(entity.getSenderLng())
                .receiverName(entity.getReceiverName())
                .receiverPhone(entity.getReceiverPhone())
                .receiverAddress(entity.getReceiverAddress())
                .receiverProvince(entity.getReceiverProvince())
                .receiverDistrict(entity.getReceiverDistrict())
                .receiverWard(entity.getReceiverWard())
                .receiverLat(entity.getReceiverLat())
                .receiverLng(entity.getReceiverLng())
                .build();
    }
}
