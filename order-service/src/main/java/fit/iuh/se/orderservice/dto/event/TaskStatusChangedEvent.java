package fit.iuh.se.orderservice.dto.event;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.io.Serializable;
import java.time.LocalDateTime;
import java.util.UUID;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class TaskStatusChangedEvent implements Serializable {
    private UUID taskId;
    private UUID orderId;
    private UUID manifestId;
    private UUID driverId;
    private String taskType;
    private String previousStatus;
    private String newStatus;
    private LocalDateTime timestamp;
}
