package iuh.fit.se.fleetservice.dto.drivers;

import jakarta.validation.constraints.NotNull;
import lombok.Getter;
import lombok.Setter;

import java.util.UUID;

@Getter
@Setter
public class DriverCreateRequest {
    @NotNull(message = "userId is required")
    private UUID userId;

    private String licenseNumber;
}