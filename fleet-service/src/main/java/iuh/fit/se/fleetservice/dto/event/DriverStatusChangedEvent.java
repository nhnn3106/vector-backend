package iuh.fit.se.fleetservice.dto.event;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.io.Serializable;
import java.time.LocalDateTime;
import java.util.UUID;

/**
 * Published only for the transition that matters to dispatch: a driver
 * becoming AVAILABLE from OFFLINE/BUSY. Other transitions (e.g. going BUSY,
 * or AVAILABLE -> OFFLINE) don't make the driver more dispatchable, so they
 * are not published here to keep this a meaningful "go check for waiting
 * orders" signal rather than a generic status-change firehose.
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
}
