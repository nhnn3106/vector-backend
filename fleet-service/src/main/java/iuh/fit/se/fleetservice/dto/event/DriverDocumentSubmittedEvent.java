package iuh.fit.se.fleetservice.dto.event;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.util.UUID;

/** Mirrors iam-service's event of the same name. See that class for the full contract. */
@Data
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class DriverDocumentSubmittedEvent {
    private UUID userId;
    private UUID driverId;
    private String fullName;
    private String licenseNumber;
    private String licenseClass;
    private String nationalId;
    private String portraitImageUrl;
    private String licenseImageUrl;
    private String vehicleImageUrl;
    private String vehiclePlateNumber;
    private String vehicleType;
    private String vehicleBrand;
    private Double vehicleMaxWeightKg;
    private Double vehicleBoxLengthCm;
    private Double vehicleBoxWidthCm;
    private Double vehicleBoxHeightCm;
    private String vehicleInspectionExpiryDate;
    /** NONE / CHILLED / FROZEN do iam suy từ "Loại phương tiện" trên đăng kiểm. */
    private String vehicleRefrigeration;
}
