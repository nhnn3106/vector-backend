package iuh.fit.se.fleetservice.dto.drivers;

import java.util.UUID;

import jakarta.validation.constraints.NotNull;
import lombok.Getter;
import lombok.Setter;

@Getter
@Setter
public class DriverCreateRequest {
    @NotNull(message = "IAM userId is required")
    private UUID userId;

    private String licenseNumber;
}
