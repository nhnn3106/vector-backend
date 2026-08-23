package fit.iuh.se.orderservice.entities;

import fit.iuh.se.orderservice.enums.OrderStatus;
import lombok.*;
import org.springframework.data.annotation.CreatedDate;
import org.springframework.data.annotation.Id;
import org.springframework.data.mongodb.core.mapping.Document;

import java.time.LocalDateTime;
import java.util.UUID;

@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
@Document(collection = "order_histories")
public class OrderHistory {
    @Id
    private UUID id;

    private UUID orderId;

    private OrderStatus status;

    private Integer locationHubId;

    private UUID driverId;

    @Column(name = "shipment_unit_id")
    private UUID shipmentUnitId;

    @Column(name = "description", columnDefinition = "TEXT")
    private String description;

    private UUID updatedByUserId;

    private String evidenceImageUrl;

    @CreatedDate
    private LocalDateTime createdAt;
}
