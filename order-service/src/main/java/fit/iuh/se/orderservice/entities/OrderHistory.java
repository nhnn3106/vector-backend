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
    /** Dispatcher cần điều phối viên can thiệp (không tìm được xe, quá số lần điều phối lại...). */
    public static final String DISPATCH_ATTENTION = "DISPATCH_ATTENTION";
    /** Tài xế xác nhận đã đến điểm dừng (lấy / giao / hoàn) — trạng thái đơn không đổi. */
    public static final String DRIVER_ARRIVED = "DRIVER_ARRIVED";
    /** Không giữ được escrow tiền hàng của tài xế — vận hành cần kiểm tra. */
    public static final String PAYMENT_ATTENTION = "PAYMENT_ATTENTION";
    /** Tài xế báo giao không thành công (kèm lý do + ảnh hiện trường) — hàng đang hoàn về điểm lấy. */
    public static final String DELIVERY_FAILED = "DELIVERY_FAILED";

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
     * Loại dòng lịch sử khi nó KHÔNG phải một lần đổi trạng thái (các hằng số ở
     * trên); null với dòng đổi trạng thái bình thường. Trước đây web tự đoán
     * "dòng trùng trạng thái với dòng trước = cần điều phối thủ công", nên mỗi
     * lần tài xế bấm "đã đến" (trạng thái đơn giữ nguyên) đều hiện nhầm thành
     * cảnh báo điều phối.
     */
    private String eventType;

    /**
     * ETA đã hứa (UTC) của điểm dừng sinh ra dòng này — chép từ
     * TaskStatusChangedEvent#plannedEtaAt. Trang theo dõi công khai lấy giờ
     * dự kiến giao từ dòng DELIVERY mới nhất; null với dữ liệu cũ.
     */
    private LocalDateTime plannedEtaAt;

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
