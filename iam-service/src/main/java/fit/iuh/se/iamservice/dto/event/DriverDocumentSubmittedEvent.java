package fit.iuh.se.iamservice.dto.event;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.util.UUID;

/**
 * Mirrors a driver's self-declared license/vehicle documents into
 * fleet-service, which is the source of truth ops actually works from
 * (driver/vehicle management pages, dispatch eligibility).
 */
@Data
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class DriverDocumentSubmittedEvent {
    private UUID userId;
    private UUID driverId;
    /** Thông tin định danh hiện tại (có thể vừa sửa khi nộp lại) để fleet đồng bộ. */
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
    /** NONE / CHILLED / FROZEN suy từ vehicleType; fleet ghi vào loại xe, chưa duyệt. */
    private String vehicleRefrigeration;
}
