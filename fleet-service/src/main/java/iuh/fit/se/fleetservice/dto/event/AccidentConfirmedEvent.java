package iuh.fit.se.fleetservice.dto.event;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.io.Serializable;
import java.time.LocalDateTime;
import java.util.List;
import java.util.UUID;

/**
 * Fleet -> Dispatcher + Order: a driver's accident is confirmed, either
 * reported directly (IncidentsServiceImpl#create) or auto-confirmed after the
 * 30s "are you OK?" window expired unanswered
 * (IncidentsServiceImpl#declareAccident). Carries every order still in
 * progress for this driver so the consumers don't need a follow-up lookup.
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class AccidentConfirmedEvent implements Serializable {
    private UUID incidentId;
    private UUID driverId;
    private UUID vehicleId;
    /** Order ids still in progress for this driver at the moment of the accident. */
    private List<UUID> orderIds;
    private String description;
    private LocalDateTime timestamp;
    /** Where the accident happened, if the driver's report (or last known fix) carried GPS. Null when unavailable. */
    private Double lat;
    private Double lng;
    /**
     * The crashed driver's own name/phone/plate — dispatcher-service puts these on
     * the replacement driver's handoff pickup stop so they can call ahead or spot
     * the right vehicle, instead of a bare "Vi tri xay ra su co" with no way to
     * reach whoever is still standing there with the goods.
     */
    private String driverName;
    private String driverPhone;
    private String vehiclePlateNumber;
}
