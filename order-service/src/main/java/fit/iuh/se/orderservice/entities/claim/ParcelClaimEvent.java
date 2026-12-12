package fit.iuh.se.orderservice.entities.claim;

import jakarta.persistence.*;
import lombok.*;

import java.time.LocalDateTime;
import java.util.UUID;

/** Nhật ký hồ sơ: ai đổi trạng thái gì, lúc nào. */
@Entity
@Table(name = "parcel_claim_events")
@Getter
@Setter
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class ParcelClaimEvent {
    @Id
    private UUID id;

    @Column(name = "claim_id", nullable = false)
    private UUID claimId;

    @Column(name = "actor_id")
    private UUID actorId;

    /** SYSTEM / DRIVER / BUSINESS / RECIPIENT / ADMIN. */
    @Column(name = "actor_type", length = 20)
    private String actorType;

    @Column(name = "from_status", length = 20)
    private String fromStatus;

    @Column(name = "to_status", length = 20)
    private String toStatus;

    @Column(name = "note", columnDefinition = "text")
    private String note;

    @Column(name = "created_at", nullable = false)
    private LocalDateTime createdAt;
}
