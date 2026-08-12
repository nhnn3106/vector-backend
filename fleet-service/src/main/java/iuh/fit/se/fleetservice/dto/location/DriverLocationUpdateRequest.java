package iuh.fit.se.fleetservice.dto.location;

import jakarta.validation.constraints.NotNull;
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
public class DriverLocationUpdateRequest {

    @NotNull(message = "driverId is required")
    private UUID driverId;

    private UUID taskId;

    @NotNull(message = "latitude is required")
    private Double latitude;

    @NotNull(message = "longitude is required")
    private Double longitude;

    private Double heading;

    private Double speed;

    private LocalDateTime timestamp;
}
