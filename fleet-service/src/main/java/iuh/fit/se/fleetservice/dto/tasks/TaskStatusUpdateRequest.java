package iuh.fit.se.fleetservice.dto.tasks;

import iuh.fit.se.fleetservice.enums.TaskStatus;
import jakarta.validation.constraints.NotNull;
import lombok.Getter;
import lombok.Setter;

@Getter
@Setter
public class TaskStatusUpdateRequest {
    @NotNull(message = "status is required")
    private TaskStatus status;
}