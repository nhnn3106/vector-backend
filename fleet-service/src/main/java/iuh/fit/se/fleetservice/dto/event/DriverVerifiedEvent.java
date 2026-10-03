package iuh.fit.se.fleetservice.dto.event;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.util.UUID;

/** Mirrors iam-service's fit.iuh.se.iamservice.dto.event.DriverVerifiedEvent, published on user.driver.verified. */
@Data
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class DriverVerifiedEvent {
    private UUID userId;
    private UUID driverId;
    private String role;
    private String verifyStatus;
    /** Admin xác nhận năng lực lạnh của xe; null = không có gì để xác nhận (xe thường). */
    private Boolean refrigerationVerified;
}
