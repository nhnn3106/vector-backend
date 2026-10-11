package fit.iuh.se.iamservice.dto.response;

import fit.iuh.se.iamservice.enums.DriverStatus;
import fit.iuh.se.iamservice.model.VerifyStatus;
import lombok.Builder;
import lombok.Value;

import java.util.UUID;

@Value
@Builder
public class DriverProfileResponse {
    UUID id;
    String fullName;
    VerifyStatus verifyStatus;
    /** Lý do admin từ chối KYC (chỉ có khi verifyStatus = REJECTED). */
    String rejectReason;
    DriverStatus driverStatus;
}
