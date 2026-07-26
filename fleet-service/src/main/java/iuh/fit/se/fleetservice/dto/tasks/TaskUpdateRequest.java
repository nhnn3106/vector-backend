package iuh.fit.se.fleetservice.dto.tasks;

import java.util.UUID;

import iuh.fit.se.fleetservice.enums.TaskType;
import lombok.Getter;
import lombok.Setter;

@Getter
@Setter
public class TaskUpdateRequest {
    private UUID manifestId;
    private TaskType taskType;
    private String address;
    private Double lat;
    private Double lng;
    private Integer sequenceOrder;
}