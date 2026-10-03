package fit.iuh.se.orderservice.dto.event;

import fit.iuh.se.orderservice.enums.DelayAttributionStatus;
import fit.iuh.se.orderservice.enums.DelayFaultParty;
import fit.iuh.se.orderservice.enums.FailedDeliveryReason;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.io.Serializable;
import java.time.LocalDateTime;
import java.util.UUID;
import java.util.List;
import java.util.Map;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class TaskStatusChangedEvent implements Serializable {
    private UUID eventId;
    private String eventType;
    private UUID taskId;
    private UUID orderId;
    private List<UUID> shipmentUnitIds;
    private UUID manifestId;
    private UUID driverId;
    private String taskType;
    private String previousStatus;
    private String newStatus;
    private String evidenceImageUrl;
    private String notes;
    private LocalDateTime timestamp;
    /** ETA đã hứa cho stop này lúc tài xế nhận chuyến (UTC); null nếu dispatcher không tính được. */
    private LocalDateTime plannedEtaAt;
    /** Authoritative pickup-time route estimate. Null keeps legacy events backward compatible. */
    private Long routeEstimateSeconds;
    private String routeEstimateSource;
    private LocalDateTime routeEstimateCalculatedAt;
    /** Optional typed failed-attempt context. Legacy FAILED events default safely to UNDETERMINED. */
    private UUID deliveryCycleId;
    private FailedDeliveryReason failedDeliveryReason;
    private String failedAttemptActorType;
    private UUID failedAttemptActorId;
    private Map<String, Object> gpsContext;
    private Map<String, Object> contextReferences;
    private List<String> evidenceReferences;
    private DelayFaultParty delayFaultParty;
    private DelayAttributionStatus attributionStatus;
    private String failedAttemptIdempotencyKey;
    private String failedAttemptRequestFingerprint;
}
