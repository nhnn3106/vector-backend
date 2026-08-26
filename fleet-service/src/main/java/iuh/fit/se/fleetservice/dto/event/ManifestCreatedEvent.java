package iuh.fit.se.fleetservice.dto.event;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.io.Serializable;
import java.util.List;
import java.util.UUID;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class ManifestCreatedEvent implements Serializable {
    private static final long serialVersionUID = 1L;

    private UUID manifestId;
    private String manifestCode;
    private UUID driverId;
    private UUID vehicleId;
    private Integer totalOrders;
    private Double totalDistanceKm;
    private Double estimatedDurationMinutes;
    private List<ManifestStopEventDto> stops;

    @Data
    @Builder
    @NoArgsConstructor
    @AllArgsConstructor
    public static class ManifestStopEventDto implements Serializable {
        private static final long serialVersionUID = 1L;

        private UUID orderId;
        private String orderCode;
        private Integer sequenceOrder;
        private String stopType; // PICKUP or DELIVERY
        private String address;
        private Double lat;
        private Double lng;
    }
}
