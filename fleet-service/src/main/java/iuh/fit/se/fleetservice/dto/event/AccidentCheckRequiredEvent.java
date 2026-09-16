package iuh.fit.se.fleetservice.dto.event;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.io.Serializable;
import java.time.LocalDateTime;
import java.util.UUID;

/**
 * Fleet -> Dispatcher: a driver went silent for 5 minutes while BUSY.
 * Dispatcher pushes this down the driver's socket so the app can ask
 * "are you OK?" with a countdown ending at {@code deadline}.
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class AccidentCheckRequiredEvent implements Serializable {
    private UUID incidentId;
    private UUID driverId;
    private LocalDateTime deadline;
    private LocalDateTime timestamp;
}
