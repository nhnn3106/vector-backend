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
public class IncidentReportedEvent implements Serializable {
    private UUID incidentId;
    private UUID taskId;
    private UUID orderId;
    private UUID driverId;
    private String incidentType;
    private String severity;
    private String description;
    private LocalDateTime timestamp;
}
