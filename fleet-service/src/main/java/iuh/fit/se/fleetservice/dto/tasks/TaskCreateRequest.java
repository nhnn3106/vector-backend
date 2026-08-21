package iuh.fit.se.fleetservice.dto.tasks;

import java.util.UUID;

import iuh.fit.se.fleetservice.enums.TaskType;
import jakarta.validation.constraints.NotNull;
import lombok.Getter;
import lombok.Setter;

@Getter
@Setter
public class TaskCreateRequest {
    @NotNull(message = "orderId is required")
    private UUID orderId;

    private UUID manifestId;
    private UUID driverId;
    private UUID vehicleId;

    @NotNull(message = "taskType is required")
    private TaskType taskType;

    private String address;
    private Double lat;
    private Double lng;
    private Integer sequenceOrder;
}