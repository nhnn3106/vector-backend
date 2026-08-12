package iuh.fit.se.fleetservice.dto.analytics;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class TaskMetricsDto {
    private long totalTasks;
    private long assignedTasks;
    private long enRouteTasks;
    private long arrivedTasks;
    private long successTasks;
    private long failedTasks;
    private long cancelledTasks;
}
