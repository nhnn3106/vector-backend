package iuh.fit.se.fleetservice.dto.vehicles;

import java.time.LocalDate;
import java.util.UUID;

import iuh.fit.se.fleetservice.enums.VehicleStatus;
import iuh.fit.se.fleetservice.enums.Refrigeration;
import iuh.fit.se.fleetservice.enums.VehicleType;
import lombok.Builder;
import lombok.Value;

@Value
@Builder
public class VehicleResponse {
    UUID id;
    String plateNumber;
    VehicleType vehicleType;
    Double maxWeight;
    Double boxLength;
    Double boxWidth;
    Double boxHeight;
    Refrigeration refrigeration;
    Boolean refrigerationVerified;
    String brand;
    String color;
    String registrationCertificateFrontImageUrl;
    String registrationCertificateBackImageUrl;
    LocalDate inspectionExpiryDate;
    String inspectionCertificateImageUrl;
    UUID currentDriverId;
    VehicleStatus status;
}