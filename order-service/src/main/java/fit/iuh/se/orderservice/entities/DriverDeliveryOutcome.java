package fit.iuh.se.orderservice.entities;

import jakarta.persistence.*;
import lombok.*;

import java.time.LocalDateTime;
import java.util.UUID;

/**
 * Kết quả một điểm giao (stop DELIVERY) của một tài xế — nguồn tính tỉ lệ giao
 * thành công và đúng hạn khi xét hạng. Phải ghi riêng vì trạng thái đơn không
 * giữ được thông tin này: giao thất bại bị gộp vào DELAYED, và đơn chia nhiều
 * xe chỉ còn một trạng thái chung.
 */
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
@Entity
@Table(
        name = "driver_delivery_outcomes",
        uniqueConstraints = @UniqueConstraint(name = "uk_driver_delivery_outcomes_task", columnNames = "task_id"),
        indexes = @Index(name = "idx_driver_delivery_outcomes_driver_completed", columnList = "driver_id, completed_at")
)
public class DriverDeliveryOutcome {
    public static final String SUCCESS = "SUCCESS";
    public static final String FAILED = "FAILED";

    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    /** Id stop bên dispatcher — event gửi lại cũng không ghi hai lần. */
    @Column(name = "task_id", nullable = false)
    private UUID taskId;

    @Column(name = "driver_id", nullable = false)
    private UUID driverId;

    @Column(name = "order_id", nullable = false)
    private UUID orderId;

    /** {@link #SUCCESS} hoặc {@link #FAILED}. */
    @Column(name = "outcome", nullable = false)
    private String outcome;

    @Column(name = "completed_at", nullable = false)
    private LocalDateTime completedAt;

    /** ETA đã hứa lúc tài xế nhận chuyến; null khi dispatcher không tính được. */
    @Column(name = "planned_eta_at")
    private LocalDateTime plannedEtaAt;

    /** Null khi không có ETA để so — không tính vào tỉ lệ đúng hạn. */
    @Column(name = "on_time")
    private Boolean onTime;

    /** Dung sai đã áp dụng (phút): mặc định, cộng thêm khi trời mưa. Null khi không có ETA. */
    @Column(name = "tolerance_minutes")
    private Integer toleranceMinutes;

    /**
     * Cường độ mưa lớn nhất (mm/h) tại điểm giao trong khung trước lúc giao — chỉ
     * tra khi giao sau hạn thường. Null = không tra hoặc không có dữ liệu.
     */
    @Column(name = "rain_mm_per_hour")
    private Double rainMmPerHour;
}
