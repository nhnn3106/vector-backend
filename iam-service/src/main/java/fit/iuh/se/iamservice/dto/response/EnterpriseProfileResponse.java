package fit.iuh.se.iamservice.dto.response;

import fit.iuh.se.iamservice.model.VerifyStatus;
import lombok.Builder;
import lombok.Value;

import java.util.UUID;

@Value
@Builder
public class EnterpriseProfileResponse {
    UUID id;
    String companyLegalName;
    String taxCode;
    Double longitude;
    Double latitude;
    String streetAddress;
    VerifyStatus verifyStatus;
    /** Lý do admin từ chối KYC (chỉ có khi verifyStatus = REJECTED). */
    String rejectReason;
}
