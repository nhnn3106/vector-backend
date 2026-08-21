package iuh.fit.se.fleetservice.dto.tasks;

import java.time.LocalDateTime;
import java.util.UUID;

import iuh.fit.se.fleetservice.enums.TaskStatus;
import iuh.fit.se.fleetservice.enums.TaskType;
import lombok.Builder;
import lombok.Value;

@Value
@Builder
public class TaskResponse {
    UUID id;
    UUID manifestId;
    UUID orderId;
    UUID driverId;
    UUID vehicleId;
    TaskType taskType;
    String address;
    Double lat;
    Double lng;
    Integer sequenceOrder;
    TaskStatus status;
    LocalDateTime createdAt;
    LocalDateTime updatedAt;
}