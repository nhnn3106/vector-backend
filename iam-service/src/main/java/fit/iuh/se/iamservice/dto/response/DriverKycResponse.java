package fit.iuh.se.iamservice.dto.response;

import fit.iuh.se.iamservice.model.VerifyStatus;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.time.Instant;
import java.util.UUID;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class DriverKycResponse {
    private UUID id;
    private UUID userId;
    private String phoneNumber;
    private String email;
    private String fullName;
    /** Ảnh chân dung (selfie khi đăng ký), lưu ở users.avatar_url. */
    private String avatarUrl;
    private String nationalId;
    private String nationalIdFrontUrl;
    private String nationalIdBackUrl;
    private String licenseNumber;
    private String licenseClass;
    private String licenseFrontUrl;
    private String licenseBackUrl;
    private String vehicleImageUrl;
    private String vehiclePlateNumber;
    private String vehicleType;
    private String vehicleBrand;
    private Double vehicleMaxWeightKg;
    private Double vehicleBoxLengthCm;
    private Double vehicleBoxWidthCm;
    private Double vehicleBoxHeightCm;
    private String vehicleInspectionExpiryDate;
    private String vehicleRefrigeration;
    private Boolean refrigerationApproved;
    private String refrigerationRejectReason;
    private VerifyStatus verifyStatus;
    private String rejectReason;
    private Instant verifiedAt;
    private Instant createdAt;
    private Instant updatedAt;
}
