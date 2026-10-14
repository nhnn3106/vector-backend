package fit.iuh.se.iamservice.model;

import jakarta.persistence.*;
import lombok.*;

import java.time.Instant;
import java.util.UUID;

/**
 * Mỗi (lô thông báo, người nhận) gửi email tối đa một lần — RabbitMQ giao lại lô
 * thì dòng đã có chặn gửi trùng. Cũng dùng để đếm hạn mức gửi trong ngày.
 */
@Entity
@Table(
        name = "notification_email_logs",
        uniqueConstraints = @UniqueConstraint(
                name = "uk_notification_email_broadcast_user",
                columnNames = {"broadcast_id", "user_id"}),
        indexes = @Index(name = "idx_notification_email_created", columnList = "created_at"))
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class NotificationEmailLog {

    public enum Status { SENT, FAILED, SKIPPED_NO_EMAIL, SKIPPED_DAILY_LIMIT, SKIPPED_NOT_CONFIGURED }

    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(name = "broadcast_id", nullable = false, length = 150)
    private String broadcastId;

    @Column(name = "user_id", nullable = false)
    private UUID userId;

    @Column(length = 100)
    private String email;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 30)
    private Status status;

    @Column(length = 500)
    private String error;

    @Column(name = "created_at", nullable = false)
    private Instant createdAt;
}
