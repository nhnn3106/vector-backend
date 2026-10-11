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
public class EnterpriseKycResponse {
    private UUID id;
    private UUID userId;
    private String phoneNumber;
    private String email;
    private String companyLegalName;
    private String taxCode;
    private String businessLicenseUrl;
    private Double longitude;
    private Double latitude;
    private String streetAddress;
    private VerifyStatus verifyStatus;
    private String rejectReason;
    private Instant verifiedAt;
    private Instant createdAt;
    private Instant updatedAt;
}
