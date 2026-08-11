package iuh.fit.se.fleetservice.dto.location;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.time.LocalDateTime;
import java.util.UUID;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class DriverLocationResponse {
    private UUID driverId;
    private UUID taskId;
    private Double latitude;
    private Double longitude;
    private Double heading;
    private Double speed;
    private LocalDateTime updatedAt;
}
