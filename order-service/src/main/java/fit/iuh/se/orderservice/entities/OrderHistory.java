package fit.iuh.se.orderservice.entities;

import fit.iuh.se.orderservice.enums.OrderStatus;
import lombok.*;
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

    /** Stable identity and typed transition metadata from the source event. */
    private UUID sourceEventId;

    private String sourceEventType;

    private UUID taskId;

    private String taskType;

    private String taskStatus;

    private String previousTaskStatus;

    private String description;

    private UUID updatedByUserId;

    private String evidenceImageUrl;

    /**
     * KHÔNG dùng @CreatedDate/Mongo auditing ở đây: entity này tự gán sẵn
     * @Id (Builder.Default) trước khi save, nên cơ chế "isNew()" mà Spring
     * Data auditing dựa vào để quyết định có điền @CreatedDate hay không
     * luôn coi bản ghi là "đã tồn tại" — kết quả là createdAt luôn null dù
     * @EnableMongoAuditing đã bật đúng trên OrderServiceApplication. Toàn bộ
     * getAssignedDriverId() phía admin-web (chọn bản ghi driverId mới nhất
     * theo createdAt) im lặng gãy vì lỗi này: mọi bản ghi hoà mốc thời gian
     * nên mãi mãi kẹt ở tài xế ĐẦU TIÊN, không bao giờ nhận tài xế mới sau
     * khi điều phối lại. Gán mặc định ngay lúc dựng object thay vì trông
     * chờ framework điền hộ — đúng trong mọi trường hợp, không phụ thuộc
     * "entity có được coi là mới hay không".
     */
    @Builder.Default
    private LocalDateTime createdAt = LocalDateTime.now();
}
