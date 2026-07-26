package iuh.fit.se.fleetservice.entity;

import java.util.UUID;

import iuh.fit.se.fleetservice.enums.VehicleStatus;
import iuh.fit.se.fleetservice.enums.VehicleType;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

@Entity
@Table(name = "vehicles")
@Data
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class Vehicles {
    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(name = "plate_number", unique = true, nullable = false)
    private String plateNumber;

    @Column(name = "current_driver_id", unique = true)
    private UUID currentDriverId;

    @Enumerated(EnumType.STRING)
    @Column(name = "vehicle_type")
    private VehicleType vehicleType;

    @Column(name = "max_weight")
    private Double maxWeight;

    @Column(name = "box_length")
    private Double boxLength;

    @Column(name = "box_width")
    private Double boxWidth;

    @Column(name = "box_height")
    private Double boxHeight;

    @Enumerated(EnumType.STRING)
    @Builder.Default
    private VehicleStatus status = VehicleStatus.ACTIVE;
}