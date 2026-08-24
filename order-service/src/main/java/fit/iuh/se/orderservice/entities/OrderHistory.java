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
    @Builder.Default
    private UUID id = UUID.randomUUID();

    private UUID orderId;

    private OrderStatus status;

    private Integer locationHubId;

    private UUID driverId;

    private UUID shipmentUnitId;

    private String description;

    private UUID updatedByUserId;

    private String evidenceImageUrl;

    @CreatedDate
    private LocalDateTime createdAt;
}
