package fit.iuh.se.orderservice.entities;

import jakarta.persistence.*;
import lombok.*;

import java.util.UUID;

@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
@Entity
@Table(name = "order_contacts")
public class OrderContact {
    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @OneToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "order_id", nullable = false)
    @ToString.Exclude
    @EqualsAndHashCode.Exclude
    private Order order;

    // Sender Information

    /**
     * Tên gợi nhớ điểm lấy hàng do doanh nghiệp tự đặt (VD: "Kho Quận 7").
     * Chỉ phục vụ giao diện của chính doanh nghiệp — cố ý KHÔNG đưa vào
     * OrderCreatedEvent/OrderAssignedEvent nên dispatcher, fleet và app tài xế
     * không bao giờ nhìn thấy. Tài xế luôn làm việc trên địa chỉ thật.
     */
    @Column(name = "sender_label", length = 100)
    private String senderLabel;

    @Column(name = "sender_name", length = 50)
    private String senderName;

    @Column(name = "sender_phone", length = 20)
    private String senderPhone;

    @Column(name = "sender_address", columnDefinition = "TEXT")
    private String senderAddress;

    @Column(name = "sender_province")
    private String senderProvince;

    @Column(name = "sender_district")
    private String senderDistrict;

    @Column(name = "sender_ward")
    private String senderWard;

    @Column(name = "sender_lat")
    private Double senderLat;

    @Column(name = "sender_lng")
    private Double senderLng;

    /**
     * Toạ độ lấy hàng gốc lúc tạo đơn. senderLat/Lng có thể bị đổi sang điểm bàn
     * giao khi điều phối lại sau sự cố; chia cước theo km phải đo từ điểm gốc.
     */
    @Column(name = "origin_sender_lat")
    private Double originSenderLat;

    @Column(name = "origin_sender_lng")
    private Double originSenderLng;

    // Receiver Information

    /** Tên gợi nhớ điểm giao hàng — nội bộ doanh nghiệp, xem senderLabel. */
    @Column(name = "receiver_label", length = 100)
    private String receiverLabel;

    @Column(name = "receiver_name", length = 50)
    private String receiverName;

    @Column(name = "receiver_phone", length = 20)
    private String receiverPhone;

    @Column(name = "receiver_address", columnDefinition = "TEXT")
    private String receiverAddress;

    @Column(name = "receiver_province")
    private String receiverProvince;

    @Column(name = "receiver_district")
    private String receiverDistrict;

    @Column(name = "receiver_ward")
    private String receiverWard;

    @Column(name = "receiver_lat")
    private Double receiverLat;

    @Column(name = "receiver_lng")
    private Double receiverLng;

    @PrePersist
    void rememberOriginPickup() {
        rememberOriginPickupIfMissing();
    }

    /** Ghi lại điểm lấy gốc (một lần) trước khi senderLat/Lng bị ghi đè. */
    public void rememberOriginPickupIfMissing() {
        if (originSenderLat == null && originSenderLng == null) {
            originSenderLat = senderLat;
            originSenderLng = senderLng;
        }
    }

    public Double pickupLatForFareSplit() {
        return originSenderLat != null ? originSenderLat : senderLat;
    }

    public Double pickupLngForFareSplit() {
        return originSenderLng != null ? originSenderLng : senderLng;
    }
}
