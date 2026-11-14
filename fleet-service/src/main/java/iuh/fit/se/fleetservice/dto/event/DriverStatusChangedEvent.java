package iuh.fit.se.fleetservice.dto.event;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.io.Serializable;
import java.time.LocalDateTime;
import java.util.UUID;

/**
 * Published for two transitions only:
 * <ul>
 *   <li>a driver becoming AVAILABLE from OFFLINE/BUSY - dispatcher retries
 *   waiting orders right away;</li>
 *   <li>fleet-service itself turning an AVAILABLE driver OFFLINE because the
 *   phone stopped sending GPS ({@code reason = LOCATION_TIMEOUT}) - dispatcher
 *   forwards it to the driver app so the toggle doesn't keep showing "online"
 *   while dispatch skips them.</li>
 * </ul>
 * The driver's own toggles to OFFLINE/BUSY are not published.
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class DriverStatusChangedEvent implements Serializable {
    private UUID driverId;
    private String previousStatus;
    private String newStatus;
    private LocalDateTime timestamp;
    /** Only set on server-initiated transitions, e.g. {@code LOCATION_TIMEOUT}. */
    private String reason;
}
